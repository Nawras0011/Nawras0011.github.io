# Repository notes

GitHub Pages site. Two things live here:

- `qatif/` — a standalone 3D game page (single large HTML file). Unrelated to the rest.
- `amlak/` — «أملاك», an Arabic property-management app (static frontend + self-hosted
  Supabase-compatible backend in `server/`, running on the user's own server).
  Schema in `supabase/migrations/`, local test stack in `dev/`, docs in `docs/amlak/`.

Before touching `amlak/`, `supabase/`, `server/` or `dev/`, load the `amlak-dev` skill
(`.claude/skills/amlak-dev/SKILL.md`). For questions about live data, load `amlak-reports`.

Run before pushing any change to the app:

    cd dev && npm install && bash stack.sh --check
    bash stack.sh &          # wait until http://localhost:8787/amlak/ answers, then:
    NODE_PATH=$(npm root -g) node e2e.mjs

Do not merge to the default branch (that deploys) or apply migrations to the
real server unless the user asks.
