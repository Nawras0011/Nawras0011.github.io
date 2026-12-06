-- Local stand-in for the parts of Supabase the schema relies on.
-- Used only by the test stack; never run this against a Supabase project.

do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end;
$$;

create schema auth;
grant usage on schema auth to anon, authenticated;

create table auth.users (
  id        uuid primary key default gen_random_uuid(),
  email     text not null unique,
  password  text not null
);

create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
$$;

create function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid;
$$;

grant usage on schema public to anon, authenticated;
