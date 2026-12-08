-- Third independent review, 8 December 2026 (LEDGER.md, review 3): REJECT.
-- Findings 1 to 4 and 6. The application login could shadow tables with
-- temporary objects, read stale snapshots, and attach the definer function to
-- its own tables.

-- Findings 1 and 2: temporary objects must never be found before the real
-- tables. pg_temp is listed last on every function, and the application login
-- loses the right to create temporary objects at all.
alter function audit_event_refuse_change()       set search_path = pg_catalog, public, pg_temp;
alter function sale_refuse_change_when_final()   set search_path = pg_catalog, public, pg_temp;
alter function sale_child_refuse_when_final()    set search_path = pg_catalog, public, pg_temp;
alter function sale_must_start_saved()           set search_path = pg_catalog, public, pg_temp;
alter function sale_tables_refuse_truncate()     set search_path = pg_catalog, public, pg_temp;
alter function register_sequence_forward_only()  set search_path = pg_catalog, public, pg_temp;
alter function sale_line_rules()                 set search_path = pg_catalog, public, pg_temp;
alter function div_round(numeric, bigint)        set search_path = pg_catalog, public, pg_temp;

do $$ begin
  execute format('revoke temporary on database %I from public', current_database());
end $$;

-- Finding 4: nobody but the owner may attach or call these functions.
revoke execute on all functions in schema public from public;
alter default privileges in schema public revoke execute on functions from public;
grant execute on function div_round(numeric, bigint) to app_role;

-- Finding 3: the rules read other rows, so they are only sound when each
-- statement sees committed data. Any other isolation level is refused.
create function refuse_unless_read_committed() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'sales can only be written at read committed isolation' using errcode = '25001';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke execute on function refuse_unless_read_committed() from public;

create trigger a_isolation_guard before insert or update or delete on sale
  for each row execute function refuse_unless_read_committed();
create trigger a_isolation_guard before insert or update or delete on sale_line
  for each row execute function refuse_unless_read_committed();
create trigger a_isolation_guard before insert or update or delete on sale_payment
  for each row execute function refuse_unless_read_committed();

-- Finding 4: the definer function only ever runs for public.sale.
-- Finding 6: a voided return no longer counts against the original.
create or replace function sale_refuse_change_when_final() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  line_count bigint;
  sum_price numeric;
  sum_tax numeric;
  sum_paid numeric;
begin
  if tg_relid <> 'public.sale'::regclass then
    raise exception 'this function only guards public.sale' using errcode = '42501';
  end if;
  if old.status <> 'SAVED' then
    raise exception 'sale % is % and cannot change', old.sale_id, old.status using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;

  if new.sale_id <> old.sale_id or new.venue_id <> old.venue_id or new.register_id <> old.register_id
     or new.staff_user_id <> old.staff_user_id
     or new.idempotency_key <> old.idempotency_key or new.request_hash <> old.request_hash
     or new.created_at <> old.created_at or new.return_for is distinct from old.return_for then
    raise exception 'sale % identity columns cannot change', old.sale_id using errcode = '42501';
  end if;

  select count(*), coalesce(sum(price_e5), 0), coalesce(sum(tax_e5), 0)
    into line_count, sum_price, sum_tax from public.sale_line where sale_id = new.sale_id;
  select coalesce(sum(amount_cents), 0) into sum_paid from public.sale_payment where sale_id = new.sale_id;

  if new.status = 'VOIDED' then
    if exists (select from public.sale_payment where sale_id = new.sale_id) then
      raise exception 'sale % has payments and cannot be voided', new.sale_id using errcode = '23514';
    end if;
    new.invoice_number := null;
    new.sale_date := null;
  elsif new.status = 'CLOSED' then
    if line_count = 0 then
      raise exception 'sale % has no lines', new.sale_id using errcode = '23514';
    end if;
    if new.total_price_e5 <> sum_price or new.total_tax_e5 <> sum_tax
       or new.due_cents <> public.div_round(sum_price + sum_tax, 1000) then
      raise exception 'sale % totals do not agree with its lines', new.sale_id using errcode = '23514';
    end if;
    if sum_paid <> new.due_cents then
      raise exception 'sale % payments do not equal the amount due', new.sale_id using errcode = '23514';
    end if;
    if new.sale_date is null then
      raise exception 'sale % needs a sale date to close', new.sale_id using errcode = '23514';
    end if;
    update public.register set invoice_sequence = invoice_sequence + 1
      where register_id = new.register_id returning invoice_sequence into new.invoice_number;
  else
    if new.invoice_number is not null or new.sale_date is not null then
      raise exception 'an open sale has no invoice number or sale date' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
revoke execute on function sale_refuse_change_when_final() from public;

create or replace function sale_line_rules() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_return_for uuid;
  p record;
  o record;
  v_rate bigint;
  v_returned bigint;
  v_price bigint;
begin
  select return_for into v_return_for from public.sale where sale_id = new.sale_id;
  if v_return_for is null then
    if new.quantity_milli <= 0 or new.return_of_line is not null then
      raise exception 'a sale line must have a positive quantity and no original line' using errcode = '23514';
    end if;
    select price_excl_e5, tax_id into p from public.product where product_id = new.product_id;
    if p is null or new.unit_price_e5 + new.unit_discount_e5 <> p.price_excl_e5 or new.tax_id <> p.tax_id then
      raise exception 'line price, discount or tax does not agree with the product' using errcode = '23514';
    end if;
    select rate_e5 into v_rate from public.tax where tax_id = new.tax_id;
    if new.tax_rate_e5 is distinct from v_rate then
      raise exception 'line tax rate does not agree with the tax' using errcode = '23514';
    end if;
  else
    if new.quantity_milli >= 0 or new.return_of_line is null then
      raise exception 'a return line must have a negative quantity and name the line it returns' using errcode = '23514';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(new.return_of_line::text, 0));
    select sale_id, product_id, tax_id, quantity_milli, unit_price_e5, unit_discount_e5, tax_rate_e5 into o
      from public.sale_line where sale_line_id = new.return_of_line;
    if o is null or o.sale_id <> v_return_for or o.product_id <> new.product_id or o.tax_id <> new.tax_id
       or o.unit_price_e5 <> new.unit_price_e5 or o.unit_discount_e5 <> new.unit_discount_e5 or o.tax_rate_e5 <> new.tax_rate_e5 then
      raise exception 'a return line must match the line it returns on the original sale' using errcode = '23514';
    end if;
    -- Lines on a voided return were never refunded and do not count.
    select coalesce(-sum(r.quantity_milli), 0) into v_returned
      from public.sale_line r join public.sale rs on rs.sale_id = r.sale_id
     where r.return_of_line = new.return_of_line and rs.status <> 'VOIDED';
    if v_returned - new.quantity_milli > o.quantity_milli then
      raise exception 'return exceeds what was sold on the original line' using errcode = '23514';
    end if;
  end if;
  v_price := public.div_round(new.unit_price_e5::numeric * new.quantity_milli, 1000);
  if new.price_e5 <> v_price or new.tax_e5 <> public.div_round(v_price::numeric * new.tax_rate_e5, 100000) then
    raise exception 'line price or tax does not agree with quantity, unit price and rate' using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function sale_line_rules() from public;
