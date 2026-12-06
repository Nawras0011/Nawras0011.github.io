-- Database checks: schedule generation, receipts, termination and org isolation.
-- Run by stack.sh against the local test database. Any failure aborts with an error.
\set ON_ERROR_STOP on

insert into auth.users (id, email, password) values
  ('00000000-0000-0000-0000-00000000000a', 'a@test.local', 'x'),
  ('00000000-0000-0000-0000-00000000000b', 'b@test.local', 'x'),
  ('00000000-0000-0000-0000-00000000000c', 'c@test.local', 'x');

create function pg_temp.act_as(p_user text, p_email text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'email', p_email, 'role', 'authenticated')::text, false);
$$;

set role authenticated;

-- ---- user A builds an org with one contract
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a', 'a@test.local');
select public.create_org('منشأة أ') as org_a \gset

insert into properties (org_id, name) values (:'org_a', 'عمارة النور') returning id as prop_a \gset
insert into units (org_id, property_id, unit_no) values (:'org_a', :'prop_a', '1') returning id as unit_a \gset
insert into tenants (org_id, name) values (:'org_a', 'أحمد') returning id as tenant_a \gset
insert into contracts (org_id, unit_id, tenant_id, start_date, end_date, annual_rent, cycle_months)
values (:'org_a', :'unit_a', :'tenant_a', '2026-01-01', '2026-12-31', 10000, 1) returning id as con_a \gset

do $$
declare n int; s numeric; last numeric;
begin
  select count(*), sum(amount) into n, s from installments;
  select amount into last from installments order by seq desc limit 1;
  assert n = 12, 'monthly contract should have 12 installments, got ' || n;
  assert s = 10000, 'schedule should add up to the annual rent, got ' || s;
  assert last = 833.37, 'last installment should absorb rounding, got ' || last;
end $$;

-- overlapping active contract on the same unit is refused
do $$
declare ok boolean := false;
begin
  begin
    insert into contracts (org_id, unit_id, tenant_id, start_date, end_date, annual_rent)
    select org_id, unit_id, tenant_id, '2026-06-01', '2027-05-31', 5000 from contracts limit 1;
  exception when exclusion_violation then ok := true;
  end;
  assert ok, 'overlapping contract was accepted';
end $$;

-- receipts: numbered per org, spread oldest first, idempotent, never overpaid
select set_config('test.con_a', :'con_a', false);
do $$
declare c uuid := current_setting('test.con_a'); r1 receipts; r2 receipts; r3 receipts; ok boolean := false; n int;
begin
  r1 := record_receipt(c, 1000, '2026-01-05', 'نقد', null, null, 'key-1');
  r2 := record_receipt(c, 1000, '2026-01-05', 'نقد', null, null, 'key-1');   -- same key: same receipt
  assert r1.id = r2.id, 'idempotency key ignored';
  assert r1.receipt_no = 1, 'first receipt should be number 1';
  assert (select paid from v_installments where seq = 1) = 833.33, 'installment 1 not filled first';
  assert (select paid from v_installments where seq = 2) = 166.67, 'rest should spill to installment 2';
  assert (select state from v_installments where seq = 1) = 'paid', 'installment 1 should be paid';

  r3 := record_receipt(c, 100, '2026-02-01');
  assert r3.receipt_no = 2, 'second receipt should be number 2';

  begin
    perform record_receipt(c, 999999);
  exception when others then ok := sqlerrm = 'OVERPAYMENT';
  end;
  assert ok, 'overpayment accepted';

  -- voiding returns the money to unpaid and keeps the receipt on record
  perform void_receipt(r3.id, 'شيك مرتجع');
  assert (select paid from v_installments where seq = 2) = 166.67, 'void did not reverse the allocation';
  select count(*) into n from receipts;
  assert n = 2, 'voided receipt must stay on record';

  -- receipts cannot be edited or deleted directly
  ok := false;
  begin
    update receipts set amount = 1;
  exception when insufficient_privilege then ok := true;
  end;
  assert ok, 'receipts are editable';

  -- contract terms are frozen once money was received
  ok := false;
  begin
    update contracts set annual_rent = 1 where id = c;
  exception when others then ok := sqlerrm = 'CONTRACT_LOCKED';
  end;
  assert ok, 'contract with receipts was edited';
  update contracts set notes = 'ملاحظة' where id = c;   -- non-financial fields stay editable

  ok := false;
  begin
    perform regenerate_installments(c);
  exception when others then ok := sqlerrm = 'HAS_PAYMENTS';
  end;
  assert ok, 'regenerate should be refused when receipts exist';
end $$;

-- schedule adds up for every cycle, including a mid-month start
do $$
declare cyc int; o uuid; u uuid; t uuid; c uuid; s numeric; n int;
begin
  select org_id, tenant_id into o, t from contracts limit 1;
  foreach cyc in array array[1, 3, 6, 12] loop
    insert into units (org_id, property_id, unit_no)
    select o, id, 'c' || cyc from properties limit 1 returning id into u;
    insert into contracts (org_id, unit_id, tenant_id, start_date, end_date, annual_rent, cycle_months)
    values (o, u, t, '2026-03-17', '2027-03-16', 25000, cyc) returning id into c;
    select sum(amount), count(*) into s, n from installments where contract_id = c;
    assert s = 25000 and n = 12 / cyc, format('cycle %s: %s installments totalling %s', cyc, n, s);
    delete from contracts where id = c;
  end loop;
end $$;

-- maintenance: numbered per org, cannot be finished without saying who pays
do $$
declare o uuid; p uuid; m maintenance; ok boolean := false;
begin
  select org_id, id into o, p from properties limit 1;
  insert into maintenance (org_id, property_id, title, request_no) values (o, p, 'تسريب', 0) returning * into m;
  assert m.request_no = 1, 'maintenance request number wrong';
  begin
    update maintenance set status = 'done' where id = m.id;
  exception when check_violation then ok := true;
  end;
  assert ok, 'request finished without charge_to';
end $$;

-- early termination drops later unpaid installments, keeps earlier ones
select public.terminate_contract(:'con_a', '2026-03-15');
do $$
declare n int; st text; e date;
begin
  select count(*) into n from installments;
  select status, end_date into st, e from contracts limit 1;
  assert n = 3, 'after ending on 15 March 3 installments should remain, got ' || n;
  assert st = 'ended' and e = '2026-03-15', 'contract not ended correctly';
end $$;

-- ---- user B has a separate org and must see nothing of A
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b', 'b@test.local');
select public.create_org('منشأة ب') as org_b \gset

do $$
declare n int;
begin
  select (select count(*) from properties) + (select count(*) from units)
       + (select count(*) from tenants) + (select count(*) from contracts)
       + (select count(*) from installments) + (select count(*) from receipts)
       + (select count(*) from allocations) + (select count(*) from maintenance)
       + (select count(*) from v_installments) + (select count(*) from audit_log) into n;
  assert n = 0, 'user B can read rows of org A';
  select count(*) into n from orgs;
  assert n = 1, 'user B should see exactly one org, sees ' || n;
end $$;

-- B cannot write into A's org, and cannot add members to it
select set_config('test.org_a', :'org_a', false);
do $$
declare ok boolean := false; a uuid := current_setting('test.org_a');
begin
  begin
    insert into properties (org_id, name) values (a, 'تسلل');
  exception when insufficient_privilege then ok := true;
  end;
  assert ok, 'user B inserted into org A';

  ok := false;
  begin
    perform record_receipt(current_setting('test.con_a')::uuid, 10);
  exception when others then ok := sqlerrm = 'NOT_ALLOWED';
  end;
  assert ok, 'user B recorded a receipt on a contract of org A';

  ok := false;
  begin
    perform add_member(a, 'b@test.local');
  exception when others then ok := sqlerrm = 'NOT_OWNER';
  end;
  assert ok, 'user B added themself to org A';
end $$;

-- ---- owner A adds C as staff; C then sees the data but cannot manage members
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a', 'a@test.local');
select public.add_member(:'org_a', 'C@test.local');
do $$
declare ok boolean := false; a uuid := current_setting('test.org_a');
begin
  begin
    perform add_member(a, 'nobody@test.local');
  exception when others then ok := sqlerrm = 'USER_NOT_FOUND';
  end;
  assert ok, 'unknown email should raise USER_NOT_FOUND';
end $$;

do $$
declare n int;
begin
  select count(*) into n from audit_log where entity = 'receipts';
  assert n = 3, 'audit log should hold 2 receipt inserts + 1 void, has ' || n;
  assert not exists (select 1 from audit_log where before ? 'id_number' or after ? 'id_number'),
    'ID numbers leaked into the audit log';
end $$;

select pg_temp.act_as('00000000-0000-0000-0000-00000000000c', 'c@test.local');
do $$
declare n int; a uuid := current_setting('test.org_a');
begin
  select count(*) into n from properties;
  assert n = 1, 'staff member should see the org property';
  delete from org_members where org_id = a;
  select count(*) into n from org_members;
  assert n = 2, 'staff must not be able to remove members, left ' || n;
  update orgs set name = 'x' where id = a;
  assert (select name from orgs where id = a) <> 'x', 'staff renamed the org';
  select count(*) into n from audit_log;
  assert n = 0, 'staff can read the audit log';
end $$;

-- ---- signed-out callers get nothing
reset role;
set role anon;
select set_config('request.jwt.claims', '', false);
do $$
declare ok boolean := false;
begin
  begin
    perform count(*) from public.properties;
  exception when insufficient_privilege then ok := true;
  end;
  assert ok, 'anon can read properties';
end $$;
reset role;

\echo DATABASE CHECKS PASSED
