#!/bin/sh
# Runs once, when the database volume is first created. Makes the roles and
# schemas that Supabase Auth and PostgREST expect to find.
set -e
psql -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -v auth_pw="$AUTH_DB_PASSWORD" -v rest_pw="$REST_DB_PASSWORD" <<'SQL'
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;

-- PostgREST logs in as authenticator and switches to the role named in the JWT.
create role authenticator login noinherit password :'rest_pw';
grant anon, authenticated, service_role to authenticator;

-- Supabase Auth owns the auth schema and creates its tables there itself.
create role supabase_auth_admin login createrole noinherit password :'auth_pw';
create schema auth authorization supabase_auth_admin;
alter role supabase_auth_admin set search_path = auth;
grant usage on schema auth to anon, authenticated, service_role;

create schema extensions;
grant usage on schema extensions to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
SQL
