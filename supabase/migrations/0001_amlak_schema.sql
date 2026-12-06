-- Amlak (أملاك) — property management schema for Supabase / Postgres.
-- Every data row belongs to one org (المنشأة). A user reaches a row only if
-- they are a member of that org; row level security enforces it on every table.

create schema if not exists private;
create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;

-- ---------------------------------------------------------------- orgs

create table public.orgs (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(trim(name)) > 0),
  created_by  uuid not null references auth.users (id),
  created_at  timestamptz not null default now()
);

create table public.org_members (
  org_id      uuid not null references public.orgs (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  email       text not null,
  role        text not null default 'staff' check (role in ('owner', 'staff')),
  created_at  timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index org_members_user_idx on public.org_members (user_id);

-- Membership checks live outside the API-exposed schema. They are security
-- definer so the policies on org_members can call them without recursing.
create function private.is_member(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.org_members m
    where m.org_id = p_org and m.user_id = (select auth.uid())
  );
$$;

create function private.is_owner(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.org_members m
    where m.org_id = p_org and m.user_id = (select auth.uid()) and m.role = 'owner'
  );
$$;

-- ---------------------------------------------------------------- data tables
-- Children carry org_id and reference their parent with (id, org_id), so a row
-- can never point at a parent that belongs to another org.

create table public.owners (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  name        text not null check (length(trim(name)) > 0),
  kind        text not null default 'person' check (kind in ('person', 'company')),
  id_number   text,
  phone       text,
  iban        text,
  -- Management fee as a percentage of collected rent. Stored now, used by owner statements.
  fee_pct     numeric(5, 2) not null default 0 check (fee_pct between 0 and 100),
  notes       text,
  created_at  timestamptz not null default now(),
  unique (id, org_id),
  unique (org_id, name)
);

create table public.properties (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  owner_id    uuid,
  name        text not null check (length(trim(name)) > 0),
  kind        text,
  city        text,
  district    text,
  address     text,
  deed_no     text,
  notes       text,
  created_at  timestamptz not null default now(),
  unique (id, org_id),
  unique (org_id, name),
  foreign key (owner_id, org_id) references public.owners (id, org_id) on delete restrict
);

create table public.units (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  property_id   uuid not null,
  unit_no       text not null check (length(trim(unit_no)) > 0),
  kind          text,
  -- Residential rent is VAT exempt, commercial rent is taxable: the usage decides, not the user.
  usage         text not null default 'residential' check (usage in ('residential', 'commercial')),
  floor         text,
  rooms         integer check (rooms >= 0),
  area          numeric(10, 2) check (area >= 0),
  default_rent  numeric(12, 2) check (default_rent >= 0),
  notes         text,
  created_at    timestamptz not null default now(),
  unique (id, org_id),
  unique (property_id, unit_no),
  foreign key (property_id, org_id) references public.properties (id, org_id) on delete cascade
);
create index units_org_idx on public.units (org_id);

create table public.tenants (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  name        text not null check (length(trim(name)) > 0),
  phone       text,
  id_number   text,
  email       text,
  notes       text,
  created_at  timestamptz not null default now(),
  unique (id, org_id)
);
create index tenants_org_idx on public.tenants (org_id);

create table public.contracts (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  unit_id       uuid not null,
  tenant_id     uuid not null,
  start_date    date not null,
  end_date      date not null,
  annual_rent   numeric(12, 2) not null check (annual_rent >= 0),
  cycle_months  integer not null default 12 check (cycle_months in (1, 3, 6, 12)),
  deposit       numeric(12, 2) not null default 0 check (deposit >= 0),
  brokerage     numeric(12, 2) not null default 0 check (brokerage >= 0),
  status        text not null default 'active' check (status in ('active', 'ended', 'cancelled')),
  ejar_no       text,
  notes         text,
  created_at    timestamptz not null default now(),
  unique (id, org_id),
  check (end_date > start_date),
  foreign key (unit_id, org_id) references public.units (id, org_id) on delete restrict,
  foreign key (tenant_id, org_id) references public.tenants (id, org_id) on delete restrict,
  -- A unit cannot have two active contracts whose dates overlap.
  constraint contracts_no_overlap exclude using gist (
    unit_id with =, daterange(start_date, end_date, '[]') with &&
  ) where (status = 'active')
);
create index contracts_org_idx on public.contracts (org_id);
create index contracts_tenant_idx on public.contracts (tenant_id);

create table public.installments (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  contract_id  uuid not null,
  seq          integer not null,
  due_date     date not null,
  amount       numeric(12, 2) not null check (amount >= 0),
  created_at   timestamptz not null default now(),
  unique (id, org_id),
  unique (contract_id, seq),
  foreign key (contract_id, org_id) references public.contracts (id, org_id) on delete cascade
);
create index installments_org_due_idx on public.installments (org_id, due_date);

-- Per-org running numbers (receipts, maintenance requests). Written only by private.next_no().
create table private.counters (
  org_id  uuid not null references public.orgs (id) on delete cascade,
  name    text not null,
  value   bigint not null,
  primary key (org_id, name)
);

-- A receipt (سند قبض) is money received on a contract. It is never edited or
-- deleted: a mistake is corrected by voiding it with a reason and issuing a new one.
create table public.receipts (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  contract_id  uuid not null,
  receipt_no   bigint not null,
  paid_on      date not null default current_date,
  amount       numeric(12, 2) not null check (amount > 0),
  method       text,
  reference    text,
  notes        text,
  -- Sent by the client so a double click or a retry never records the money twice.
  client_key   text,
  voided_at    timestamptz,
  voided_by    uuid,
  void_reason  text,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  unique (id, org_id),
  unique (org_id, receipt_no),
  unique (org_id, client_key),
  check ((voided_at is null) = (void_reason is null)),
  foreign key (contract_id, org_id) references public.contracts (id, org_id) on delete restrict
);
create index receipts_contract_idx on public.receipts (contract_id);
create index receipts_org_paid_idx on public.receipts (org_id, paid_on);

-- How a receipt is spread over installments (oldest first).
create table public.allocations (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.orgs (id) on delete cascade,
  receipt_id      uuid not null,
  installment_id  uuid not null,
  amount          numeric(12, 2) not null check (amount > 0),
  foreign key (receipt_id, org_id) references public.receipts (id, org_id) on delete cascade,
  foreign key (installment_id, org_id) references public.installments (id, org_id) on delete restrict
);
create index allocations_installment_idx on public.allocations (installment_id);
create index allocations_receipt_idx on public.allocations (receipt_id);

create table public.maintenance (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.orgs (id) on delete cascade,
  request_no     bigint not null,
  property_id    uuid not null,
  unit_id        uuid,
  category       text,
  title          text not null check (length(trim(title)) > 0),
  details        text,
  priority       text not null default 'normal' check (priority in ('urgent', 'normal', 'deferred')),
  status         text not null default 'new'
                 check (status in ('new', 'assigned', 'in_progress', 'waiting', 'done', 'closed', 'rejected')),
  assignee       text,
  -- Who bears the cost. Required before a request can be finished.
  charge_to      text check (charge_to in ('owner', 'tenant', 'office')),
  reject_reason  text,
  reported_on    date not null default current_date,
  closed_on      date,
  created_at     timestamptz not null default now(),
  unique (id, org_id),
  unique (org_id, request_no),
  check (status not in ('done', 'closed') or charge_to is not null),
  check (status <> 'rejected' or length(trim(reject_reason)) > 0),
  foreign key (property_id, org_id) references public.properties (id, org_id) on delete cascade,
  foreign key (unit_id, org_id) references public.units (id, org_id) on delete cascade
);
create index maintenance_org_idx on public.maintenance (org_id);

create table public.expenses (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.orgs (id) on delete cascade,
  property_id     uuid not null,
  unit_id         uuid,
  maintenance_id  uuid,
  spent_on        date not null default current_date,
  category        text,
  amount          numeric(12, 2) not null check (amount > 0),
  charge_to       text not null default 'owner' check (charge_to in ('owner', 'tenant', 'office')),
  vendor          text,
  notes           text,
  created_at      timestamptz not null default now(),
  unique (id, org_id),
  foreign key (property_id, org_id) references public.properties (id, org_id) on delete cascade,
  foreign key (unit_id, org_id) references public.units (id, org_id) on delete cascade,
  foreign key (maintenance_id, org_id) references public.maintenance (id, org_id) on delete cascade
);
create index expenses_org_spent_idx on public.expenses (org_id, spent_on);

-- Change history. Filled by triggers only; national ID numbers are left out.
create table public.audit_log (
  id         bigint generated always as identity primary key,
  org_id     uuid not null,
  user_id    uuid,
  entity     text not null,
  entity_id  uuid,
  action     text not null,
  before     jsonb,
  after      jsonb,
  at         timestamptz not null default now()
);
create index audit_log_org_idx on public.audit_log (org_id, at desc);

-- ---------------------------------------------------------------- reporting view

-- One row per installment with everything a report needs. security_invoker
-- keeps row level security in force for whoever queries it.
create view public.v_installments with (security_invoker = true) as
select
  i.id, i.org_id, i.contract_id, i.seq, i.due_date, i.amount,
  coalesce(pay.paid, 0)              as paid,
  i.amount - coalesce(pay.paid, 0)   as remaining,
  case
    when i.amount - coalesce(pay.paid, 0) <= 0 then 'paid'
    when i.due_date < current_date then 'overdue'
    else 'upcoming'
  end                                as state,
  c.status       as contract_status,
  t.id           as tenant_id,
  t.name         as tenant_name,
  t.phone        as tenant_phone,
  u.id           as unit_id,
  u.unit_no,
  p.id           as property_id,
  p.name         as property_name,
  p.owner_id
from public.installments i
join public.contracts c  on c.id = i.contract_id
join public.tenants t    on t.id = c.tenant_id
join public.units u      on u.id = c.unit_id
join public.properties p on p.id = u.property_id
left join (
  select a.installment_id, sum(a.amount) as paid
    from public.allocations a
    join public.receipts r on r.id = a.receipt_id and r.voided_at is null
   group by a.installment_id
) pay on pay.installment_id = i.id;

-- ---------------------------------------------------------------- installment schedule

-- Builds the payment schedule of a contract: one installment every
-- cycle_months from start_date while the due date is before end_date.
-- Rounding leftovers go on the last installment so the schedule adds up.
create function private.build_installments(p_contract uuid) returns void
language plpgsql set search_path = '' as $$
declare
  c       public.contracts;
  n       integer := 0;
  due     date;
  each    numeric(12, 2);
  total   numeric(12, 2);
begin
  select * into c from public.contracts where id = p_contract;
  if not found then
    raise exception 'CONTRACT_NOT_FOUND';
  end if;

  each := round(c.annual_rent * c.cycle_months / 12.0, 2);
  loop
    due := (c.start_date + make_interval(months => n * c.cycle_months))::date;
    exit when due >= c.end_date;
    n := n + 1;
    insert into public.installments (org_id, contract_id, seq, due_date, amount)
    values (c.org_id, c.id, n, due, each);
  end loop;

  total := round(c.annual_rent * (n * c.cycle_months) / 12.0, 2);
  update public.installments
     set amount = amount + (total - each * n)
   where contract_id = c.id and seq = n;
end;
$$;

create function private.contracts_after_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform private.build_installments(new.id);
  return new;
end;
$$;

create trigger contracts_build_installments
after insert on public.contracts
for each row execute function private.contracts_after_insert();

-- Rebuild the schedule after the rent, dates or cycle of a contract change.
-- Refused once any receipt exists on the contract (see contracts_lock below).
create function public.regenerate_installments(p_contract uuid) returns void
language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.receipts r where r.contract_id = p_contract) then
    raise exception 'HAS_PAYMENTS';
  end if;
  delete from public.installments where contract_id = p_contract;
  perform private.build_installments(p_contract);
end;
$$;

-- End a contract early: mark it ended/cancelled on p_date and drop the
-- installments that fall after that date and have no payments. Earlier unpaid
-- installments stay, because the tenant still owes them.
create function public.terminate_contract(p_contract uuid, p_date date, p_status text default 'ended')
returns void
language plpgsql set search_path = '' as $$
declare
  c public.contracts;
begin
  if p_status not in ('ended', 'cancelled') then
    raise exception 'BAD_STATUS';
  end if;
  select * into c from public.contracts where id = p_contract;
  if not found then
    raise exception 'CONTRACT_NOT_FOUND';
  end if;

  delete from public.installments i
   where i.contract_id = p_contract
     and i.due_date > p_date
     and not exists (select 1 from public.allocations a where a.installment_id = i.id);

  perform set_config('amlak.terminating', '1', true);
  update public.contracts
     set status = p_status,
         end_date = greatest(least(end_date, p_date), start_date + 1)
   where id = p_contract;
  perform set_config('amlak.terminating', '', true);
end;
$$;

-- Once money has been received on a contract its terms are frozen. Changes
-- then go through a new document: renewal (new contract) or early termination.
create function private.contracts_lock() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.unit_id, new.tenant_id, new.start_date, new.annual_rent, new.cycle_months)
       is distinct from
     (old.unit_id, old.tenant_id, old.start_date, old.annual_rent, old.cycle_months)
     or (new.end_date <> old.end_date
         and coalesce(current_setting('amlak.terminating', true), '') <> '1')
  then
    if exists (select 1 from public.receipts r where r.contract_id = old.id) then
      raise exception 'CONTRACT_LOCKED';
    end if;
  end if;
  return new;
end;
$$;

create trigger contracts_lock
before update on public.contracts
for each row execute function private.contracts_lock();

-- ---------------------------------------------------------------- running numbers

create function private.next_no(p_org uuid, p_name text) returns bigint
language sql security definer set search_path = '' as $$
  insert into private.counters as c (org_id, name, value) values (p_org, p_name, 1)
  on conflict (org_id, name) do update set value = c.value + 1
  returning value;
$$;

create function private.set_running_no() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'receipts' then
    new.receipt_no := private.next_no(new.org_id, 'receipt');
  else
    new.request_no := private.next_no(new.org_id, 'maintenance');
  end if;
  return new;
end;
$$;

create trigger receipts_no before insert on public.receipts
for each row execute function private.set_running_no();
create trigger maintenance_no before insert on public.maintenance
for each row execute function private.set_running_no();

-- ---------------------------------------------------------------- receipts (RPC)

-- Records money received on a contract and spreads it over the unpaid
-- installments, oldest first. If p_installment is given, that installment is
-- filled first. Paying more than the whole contract still owes is refused.
-- Calling again with the same p_key returns the receipt already saved.
create function public.record_receipt(
  p_contract     uuid,
  p_amount       numeric,
  p_paid_on      date    default current_date,
  p_method       text    default null,
  p_reference    text    default null,
  p_notes        text    default null,
  p_key          text    default null,
  p_installment  uuid    default null
) returns public.receipts
language plpgsql security definer set search_path = '' as $$
declare
  c          public.contracts;
  r          public.receipts;
  i          record;
  v_left     numeric(12, 2) := round(p_amount, 2);
  v_take     numeric(12, 2);
  v_owed     numeric(12, 2);
begin
  select * into c from public.contracts where id = p_contract for update;
  if not found or not private.is_member(c.org_id) then
    raise exception 'NOT_ALLOWED';
  end if;
  if v_left is null or v_left <= 0 then
    raise exception 'BAD_AMOUNT';
  end if;

  if p_key is not null then
    select * into r from public.receipts where org_id = c.org_id and client_key = p_key;
    if found then
      return r;
    end if;
  end if;

  select coalesce(sum(remaining), 0) into v_owed
    from public.v_installments where contract_id = p_contract;
  if v_left > v_owed then
    raise exception 'OVERPAYMENT';
  end if;

  insert into public.receipts
    (org_id, contract_id, receipt_no, paid_on, amount, method, reference, notes, client_key, created_by)
  values
    (c.org_id, c.id, 0, coalesce(p_paid_on, current_date), v_left, p_method, p_reference, p_notes,
     p_key, (select auth.uid()))
  returning * into r;

  for i in
    select v.id, v.remaining from public.v_installments v
     where v.contract_id = p_contract and v.remaining > 0
     order by (v.id = p_installment) desc nulls last, v.due_date, v.seq
  loop
    v_take := least(v_left, i.remaining);
    insert into public.allocations (org_id, receipt_id, installment_id, amount)
    values (c.org_id, r.id, i.id, v_take);
    v_left := v_left - v_take;
    exit when v_left <= 0;
  end loop;

  return r;
end;
$$;

-- Cancels a receipt (wrong entry, bounced cheque …). The receipt stays on
-- record with the reason; its installments go back to unpaid.
create function public.void_receipt(p_receipt uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  r public.receipts;
begin
  select * into r from public.receipts where id = p_receipt for update;
  if not found or not private.is_member(r.org_id) then
    raise exception 'NOT_ALLOWED';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'REASON_REQUIRED';
  end if;
  if r.voided_at is not null then
    return;
  end if;
  update public.receipts
     set voided_at = now(), voided_by = (select auth.uid()), void_reason = trim(p_reason)
   where id = p_receipt;
end;
$$;

-- ---------------------------------------------------------------- audit log

create function private.audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - 'id_number' end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - 'id_number' end;
begin
  insert into public.audit_log (org_id, user_id, entity, entity_id, action, before, after)
  values (
    (coalesce(v_new, v_old) ->> 'org_id')::uuid, (select auth.uid()), tg_table_name,
    (coalesce(v_new, v_old) ->> 'id')::uuid, lower(tg_op), v_old, v_new
  );
  return null;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array['owners', 'properties', 'units', 'tenants', 'contracts',
                           'installments', 'receipts', 'maintenance', 'expenses']
  loop
    execute format(
      'create trigger %I after insert or update or delete on public.%I
         for each row execute function private.audit()', t || '_audit', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------- org management (RPC)

-- Creates an org and makes the caller its owner.
create function public.create_org(p_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid  uuid := (select auth.uid());
  v_org  uuid;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED';
  end if;
  insert into public.orgs (name, created_by) values (trim(p_name), v_uid) returning id into v_org;
  insert into public.org_members (org_id, user_id, email, role)
  values (v_org, v_uid, coalesce((select auth.jwt()) ->> 'email', ''), 'owner');
  return v_org;
end;
$$;

-- Adds an already-registered user to the org as staff. Owner only.
create function public.add_member(p_org uuid, p_email text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid;
  v_mail text;
begin
  if not private.is_owner(p_org) then
    raise exception 'NOT_OWNER';
  end if;
  select u.id, u.email into v_user, v_mail
    from auth.users u where lower(u.email) = lower(trim(p_email));
  if v_user is null then
    raise exception 'USER_NOT_FOUND';
  end if;
  insert into public.org_members (org_id, user_id, email, role)
  values (p_org, v_user, v_mail, 'staff')
  on conflict (org_id, user_id) do nothing;
end;
$$;

-- ---------------------------------------------------------------- row level security

alter table public.orgs         enable row level security;
alter table public.org_members  enable row level security;
alter table public.properties   enable row level security;
alter table public.units        enable row level security;
alter table public.tenants      enable row level security;
alter table public.contracts    enable row level security;
alter table public.installments enable row level security;
alter table public.owners       enable row level security;
alter table public.receipts     enable row level security;
alter table public.allocations  enable row level security;
alter table public.audit_log    enable row level security;
alter table private.counters    enable row level security;
alter table public.maintenance  enable row level security;
alter table public.expenses     enable row level security;

-- Orgs are created through create_org() and members through add_member(),
-- so neither table has an insert policy.
create policy orgs_select on public.orgs for select to authenticated
  using (private.is_member(id));
create policy orgs_update on public.orgs for update to authenticated
  using (private.is_owner(id)) with check (private.is_owner(id));

create policy members_select on public.org_members for select to authenticated
  using (private.is_member(org_id));
create policy members_delete on public.org_members for delete to authenticated
  using (private.is_owner(org_id) and role <> 'owner');

do $$
declare
  t text;
begin
  foreach t in array array['owners', 'properties', 'units', 'tenants', 'contracts',
                           'installments', 'maintenance', 'expenses']
  loop
    execute format(
      'create policy %I on public.%I for all to authenticated
         using (private.is_member(org_id)) with check (private.is_member(org_id))',
      t || '_member', t);
  end loop;
end;
$$;

-- Receipts and their allocations are read-only for users; they are written
-- only by record_receipt() and void_receipt().
create policy receipts_select on public.receipts for select to authenticated
  using (private.is_member(org_id));
create policy allocations_select on public.allocations for select to authenticated
  using (private.is_member(org_id));
create policy audit_select on public.audit_log for select to authenticated
  using (private.is_owner(org_id));

-- ---------------------------------------------------------------- grants

revoke all on all tables in schema public from anon, public;
revoke all on all functions in schema public from anon, public;
revoke all on all functions in schema private from anon, public;
revoke all on all tables in schema private from anon, authenticated, public;

grant usage on schema private to authenticated;
grant execute on all functions in schema private to authenticated;
grant execute on all functions in schema public to authenticated;

grant select, update on public.orgs to authenticated;
grant select, delete on public.org_members to authenticated;
grant select, insert, update, delete on
  public.owners, public.properties, public.units, public.tenants, public.contracts,
  public.installments, public.maintenance, public.expenses
  to authenticated;
grant select on public.receipts, public.allocations, public.audit_log, public.v_installments
  to authenticated;
