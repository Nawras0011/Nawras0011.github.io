#!/usr/bin/env bash
# Installs (or updates) the Amlak backend on a Linux server you own.
#
#   sudo bash install.sh            install or update, apply new migrations, self-test
#   sudo bash install.sh lock       stop new sign-ups (existing accounts keep working)
#   sudo bash install.sh unlock     allow sign-ups again (to add a staff member)
#   sudo bash install.sh backup     write a database dump to /opt/amlak/backups now
#   sudo bash install.sh status     show the containers and the values to put in amlak/config.js
#   sudo bash install.sh reset-password someone@example.com
#                                   give that account a new temporary password (there is no
#                                   mail server, so "forgot password" emails cannot be sent)
#
# Safe to run again: secrets are generated once and kept in /opt/amlak/.env,
# and each migration is applied only once.
set -euo pipefail

REPO="Nawras0011/Nawras0011.github.io"
REF="${AMLAK_REF:-main}"
DIR="${AMLAK_DIR:-/opt/amlak}"
APP_URL="${AMLAK_APP_URL:-https://nawras0011.github.io/amlak/}"
CMD="${1:-install}"

say()  { printf '\n\033[1;32m==>\033[0m %s\n' "$*"; }
die()  { printf '\n\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run this with sudo"

dc()   { docker compose --project-directory "$DIR/src/server" --env-file "$DIR/.env" "$@"; }
psql_() { dc exec -T db psql -v ON_ERROR_STOP=1 -q -U postgres -d postgres "$@"; }
envget() { grep -E "^$1=" "$DIR/.env" | head -1 | cut -d= -f2-; }
setenv() { sed -i "s|^$1=.*|$1=$2|" "$DIR/.env"; }

# ----------------------------------------------------------------- small commands
show_config() {
  cat <<EOF

Put these two values in amlak/config.js (both are safe to publish):

  supabaseUrl: '$(envget PUBLIC_URL)'
  supabaseKey: '$(envget ANON_KEY)'

EOF
}
backup() {
  mkdir -p "$DIR/backups"
  local f="$DIR/backups/amlak-$(date +%F-%H%M).sql.gz"
  dc exec -T db pg_dump -U postgres -d postgres --clean --if-exists | gzip > "$f"
  chmod 600 "$f"
  find "$DIR/backups" -name 'amlak-*.sql.gz' -mtime +14 -delete
  echo "backup written: $f"
}
case "$CMD" in
  lock)    setenv DISABLE_SIGNUP true;  dc up -d auth; echo "sign-ups are now closed"; exit 0 ;;
  unlock)  setenv DISABLE_SIGNUP false; dc up -d auth; echo "sign-ups are now open"; exit 0 ;;
  backup)  backup; exit 0 ;;
  status)  dc ps; show_config; exit 0 ;;
  reset-password)
    mail="${2:-}"; [ -n "$mail" ] || die "usage: install.sh reset-password <email>"
    new="$(openssl rand -base64 12 | tr -d '/+=' | cut -c1-12)"
    psql_ -c "create extension if not exists pgcrypto with schema extensions" >/dev/null
    n="$(psql_ -At -v mail="$mail" -v pw="$new" <<'SQL'
with changed as (
  update auth.users set encrypted_password = extensions.crypt(:'pw', extensions.gen_salt('bf', 10))
   where lower(email) = lower(:'mail') returning 1
) select count(*) from changed;
SQL
)"
    [ "$n" = 1 ] || die "no account with the email $mail"
    echo "Temporary password for $mail: $new"
    echo "Give it to the user privately and ask them to keep it safe."
    exit 0 ;;
  install) ;;
  *)       die "unknown command: $CMD" ;;
esac

# ----------------------------------------------------------------- 1. prerequisites
if [ -z "${AMLAK_SKIP_SYSTEM:-}" ]; then
  if ! command -v docker >/dev/null 2>&1; then
    say "Installing Docker"
    curl -fsSL https://get.docker.com | sh
  fi
  docker compose version >/dev/null 2>&1 || die "Docker Compose is missing. Install the docker-compose-plugin package and run again."
  systemctl enable --now docker >/dev/null 2>&1 || true

  # Oracle Cloud images block every port but SSH on the machine itself. (The
  # Security List in the Oracle console must allow 80 and 443 as well.)
  say "Opening ports 80 and 443 on this machine"
  if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    firewall-cmd --permanent --add-service=http --add-service=https >/dev/null
    firewall-cmd --reload >/dev/null
  elif command -v iptables >/dev/null 2>&1; then
    for p in 80 443; do
      iptables -C INPUT -p tcp --dport "$p" -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport "$p" -j ACCEPT
    done
    command -v netfilter-persistent >/dev/null 2>&1 && netfilter-persistent save >/dev/null 2>&1 || true
  fi
fi

# ----------------------------------------------------------------- 2. source files
mkdir -p "$DIR"
chmod 700 "$DIR"
if [ -n "${AMLAK_SRC:-}" ]; then
  say "Using source files from $AMLAK_SRC"
  rm -rf "$DIR/src"; mkdir -p "$DIR/src"
  cp -r "$AMLAK_SRC/server" "$AMLAK_SRC/supabase" "$DIR/src/"
else
  say "Downloading the server files ($REPO @ $REF)"
  rm -rf "$DIR/src.new"; mkdir -p "$DIR/src.new"
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" \
    | tar -xz -C "$DIR/src.new" --strip-components=1 --wildcards '*/server' '*/supabase'
  rm -rf "$DIR/src"; mv "$DIR/src.new" "$DIR/src"
fi

# ----------------------------------------------------------------- 3. settings and secrets
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
if [ ! -f "$DIR/.env" ]; then
  say "Generating secrets (kept in $DIR/.env, never printed)"
  HOST="${AMLAK_HOST:-}"
  if [ -z "$HOST" ]; then
    IP="$(curl -fsS -m 10 https://api.ipify.org || curl -fsS -m 10 https://ifconfig.me || true)"
    echo "$IP" | grep -Eq '^[0-9]+(\.[0-9]+){3}$' || die "could not find this server's public IP. Run again with AMLAK_HOST=<your domain>."
    HOST="$(echo "$IP" | tr . -).sslip.io"     # a free hostname that points at this IP
  fi
  JWT_SECRET="$(openssl rand -hex 32)"
  # The public key the app sends before anyone signs in: a token for the anon role.
  now="$(date +%s)"
  head="$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)"
  body="$(printf '{"role":"anon","iss":"amlak","iat":%s,"exp":%s}' "$now" "$((now + 315360000))" | b64url)"
  sig="$(printf '%s.%s' "$head" "$body" | openssl dgst -sha256 -hmac "$JWT_SECRET" -binary | b64url)"
  umask 077
  cat > "$DIR/.env" <<EOF
HOST=$HOST
PUBLIC_URL=${AMLAK_PUBLIC_URL:-https://$HOST}
SITE_ADDRESS=${AMLAK_SITE_ADDRESS:-$HOST}
HTTP_PORT=${AMLAK_HTTP_PORT:-80}
HTTPS_PORT=${AMLAK_HTTPS_PORT:-443}
APP_URL=$APP_URL
APP_ORIGIN=$(echo "$APP_URL" | sed -E 's|^(https?://[^/]+).*|\1|')
DISABLE_SIGNUP=false
POSTGRES_PASSWORD=$(openssl rand -hex 24)
AUTH_DB_PASSWORD=$(openssl rand -hex 24)
REST_DB_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$JWT_SECRET
ANON_KEY=$head.$body.$sig
EOF
fi
chmod 600 "$DIR/.env"
PUBLIC_URL="$(envget PUBLIC_URL)"; HOST="$(envget HOST)"; ANON_KEY="$(envget ANON_KEY)"

# ----------------------------------------------------------------- 4. start
say "Starting the services"
dc pull -q
dc up -d --remove-orphans

say "Waiting for the sign-in service to prepare its tables"
for i in $(seq 60); do
  ready="$(psql_ -At -c "select (to_regclass('auth.users') is not null and to_regprocedure('auth.jwt()') is not null)::int" 2>/dev/null || echo 0)"
  [ "$ready" = 1 ] && break
  [ "$i" = 60 ] && { dc logs --tail 30 auth; die "the sign-in service did not start"; }
  sleep 2
done

# ----------------------------------------------------------------- 5. database schema
say "Applying database migrations"
psql_ -c "create schema if not exists private" \
      -c "create table if not exists private.applied_migrations (name text primary key, applied_at timestamptz not null default now())"
for f in "$DIR"/src/supabase/migrations/*.sql; do
  name="$(basename "$f")"
  if [ "$(psql_ -At -c "select count(*) from private.applied_migrations where name = '$name'")" = 0 ]; then
    echo "  applying $name"
    # One transaction per file: a failing migration leaves nothing half-applied.
    { cat "$f"; echo "insert into private.applied_migrations (name) values ('$name');"; } | psql_ -1 -o /dev/null
  else
    echo "  already applied: $name"
  fi
done
psql_ -c "notify pgrst, 'reload schema'"

# ----------------------------------------------------------------- 6. self-test
# Talks to the public address but connects to this machine, so the result does
# not depend on the cloud firewall. Signs up a throwaway user, checks that it
# can create and read its own data and that a signed-out caller cannot, then
# removes everything it created.
say "Testing the installation"
curl_() { curl -sS -m 20 ${AMLAK_CURL_OPTS:---resolve "$HOST:443:127.0.0.1"} "$@"; }
for i in $(seq 60); do
  curl_ -o /dev/null "$PUBLIC_URL/" 2>/dev/null && break
  if [ "$i" = 60 ]; then
    dc logs --tail 15 caddy || true
    cat <<EOF

The services are running, but no HTTPS certificate could be obtained for $HOST.
Almost always this means ports 80 and 443 are closed in the Oracle Cloud console:
  Networking > Virtual Cloud Networks > your VCN > Security Lists > Default >
  Add Ingress Rules: source 0.0.0.0/0, TCP, destination ports 80 and 443.
Open them, wait a minute, then run this script again.
EOF
    exit 1
  fi
  sleep 3
done

# The sign-in service may still be (re)starting; wait until it answers.
for i in $(seq 40); do
  [ "$(curl_ -o /dev/null -w '%{http_code}' "$PUBLIC_URL/auth/v1/health" 2>/dev/null || true)" = 200 ] && break
  [ "$i" = 40 ] && { dc logs --tail 30 auth; die "the sign-in service is not answering"; }
  sleep 2
done

field() { grep -o "\"$1\":\"[^\"]*\"" | head -1 | cut -d'"' -f4; }
mail="selftest-$(openssl rand -hex 6)@amlak.invalid"
pass="$(openssl rand -hex 16)"
cleanup() {
  psql_ -c "delete from public.audit_log where org_id in (select id from public.orgs where name = 'selftest')" \
        -c "delete from public.orgs where name = 'selftest'" \
        -c "delete from auth.users where email = '$mail'" >/dev/null 2>&1 || true
}
trap cleanup EXIT

signup="$(curl_ -X POST "$PUBLIC_URL/auth/v1/signup" -H "apikey: $ANON_KEY" -H 'content-type: application/json' \
  -d "{\"email\":\"$mail\",\"password\":\"$pass\"}" || true)"
token="$(echo "$signup" | field access_token || true)"
if [ -z "$token" ] && [ "$(envget DISABLE_SIGNUP)" = true ]; then
  echo "  sign-ups are locked, so the sign-up test was skipped (services respond)."
else
  [ -n "$token" ] || die "sign-up failed: $signup"
  api() { curl_ -H "apikey: $ANON_KEY" -H "authorization: Bearer $token" -H 'content-type: application/json' "$@"; }
  org="$(api -X POST "$PUBLIC_URL/rest/v1/rpc/create_org" -d '{"p_name":"selftest"}' | tr -d '"')"
  echo "$org" | grep -Eq '^[0-9a-f-]{36}$' || die "creating an org failed: $org"
  api -X POST "$PUBLIC_URL/rest/v1/properties" -d "{\"org_id\":\"$org\",\"name\":\"selftest-property\"}" >/dev/null
  api "$PUBLIC_URL/rest/v1/properties?select=name" | grep -q selftest-property || die "a signed-in user cannot read its own data"
  anon="$(curl_ -H "apikey: $ANON_KEY" -H "authorization: Bearer $ANON_KEY" "$PUBLIC_URL/rest/v1/properties?select=name")"
  echo "$anon" | grep -q selftest-property && die "a signed-out caller can read data"
  echo "  sign-up, own data and signed-out refusal: all correct."
fi
cleanup; trap - EXIT

# ----------------------------------------------------------------- 7. nightly backup
if [ -z "${AMLAK_SKIP_SYSTEM:-}" ] && [ -d /etc/cron.d ]; then
  cp "$DIR/src/server/install.sh" "$DIR/install.sh"; chmod 700 "$DIR/install.sh"
  echo "15 3 * * * root AMLAK_DIR=$DIR bash $DIR/install.sh backup >/dev/null 2>&1" > /etc/cron.d/amlak-backup
  echo "  nightly backup at 03:15 into $DIR/backups (14 days kept)"
fi

say "Done. The Amlak backend is running at $PUBLIC_URL"
show_config
