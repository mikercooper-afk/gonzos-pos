-- Second independent review, 8 December 2026 (LEDGER.md, review 2).
-- The database now enforces the sale rules itself, so a direct insert by the
-- application login cannot post what closeSale would refuse.

-- Integer rounding, half away from zero. Numeric inside, so it cannot overflow.
create function div_round(n numeric, d bigint) returns bigint immutable language sql as $$
  select (case when n >= 0 then div(n * 2 + d, d * 2::numeric) else -div(-n * 2 + d, d * 2::numeric) end)::bigint
$$;

-- Review 2 finding 1: the tax rate is fixed on the line at the time of sale.
alter table sale_line add column tax_rate_e5 bigint;
alter table sale_line disable trigger sale_line_parent_open;
update sale_line l set tax_rate_e5 = t.rate_e5 from tax t where t.tax_id = l.tax_id;
alter table sale_line enable trigger sale_line_parent_open;
alter table sale_line alter column tax_rate_e5 set not null;
alter table sale_line add constraint sale_line_tax_rate_range check (tax_rate_e5 between 0 and 100000);

-- A return sale must name a closed sale that is not itself a return.
create or replace function sale_must_start_saved() returns trigger language plpgsql as $$
declare
  original record;
begin
  if new.status <> 'SAVED' or new.invoice_number is not null or new.sale_date is not null
     or new.total_price_e5 <> 0 or new.total_tax_e5 <> 0 or new.due_cents <> 0 then
    raise exception 'a sale must be inserted as SAVED with no totals' using errcode = '42501';
  end if;
  if new.return_for is not null then
    select status, return_for into original from sale where sale_id = new.return_for;
    if original.status is distinct from 'CLOSED' or original.return_for is not null then
      raise exception 'a return must name a closed sale that is not itself a return' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

-- Finding 4: lock the parent while checking it, so a close in flight cannot be
-- raced. Lines and payments are insert-only; they can be removed while the
-- sale is still SAVED, never changed.
create or replace function sale_child_refuse_when_final() returns trigger language plpgsql as $$
declare
  parent_status text;
  parent_id uuid;
begin
  if tg_op = 'UPDATE' then
    raise exception 'lines and payments cannot be changed, only added or removed while the sale is open' using errcode = '42501';
  end if;
  parent_id := case when tg_op = 'INSERT' then new.sale_id else old.sale_id end;
  select status into parent_status from sale where sale_id = parent_id for share;
  if parent_status is distinct from 'SAVED' then
    raise exception 'sale % is % and its lines and payments cannot change', parent_id, coalesce(parent_status, 'missing') using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

-- Finding 5: every line is checked against the catalogue or the original sale.
create function sale_line_rules() returns trigger language plpgsql as $$
declare
  v_return_for uuid;
  p record;
  o record;
  v_rate bigint;
  v_returned bigint;
  v_price bigint;
begin
  select return_for into v_return_for from sale where sale_id = new.sale_id;
  if v_return_for is null then
    if new.quantity_milli <= 0 or new.return_of_line is not null then
      raise exception 'a sale line must have a positive quantity and no original line' using errcode = '23514';
    end if;
    select price_excl_e5, tax_id into p from product where product_id = new.product_id;
    if p is null or new.unit_price_e5 + new.unit_discount_e5 <> p.price_excl_e5 or new.tax_id <> p.tax_id then
      raise exception 'line price, discount or tax does not agree with the product' using errcode = '23514';
    end if;
    select rate_e5 into v_rate from tax where tax_id = new.tax_id;
    if new.tax_rate_e5 is distinct from v_rate then
      raise exception 'line tax rate does not agree with the tax' using errcode = '23514';
    end if;
  else
    if new.quantity_milli >= 0 or new.return_of_line is null then
      raise exception 'a return line must have a negative quantity and name the line it returns' using errcode = '23514';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(new.return_of_line::text, 0));
    select sale_id, product_id, tax_id, quantity_milli, unit_price_e5, unit_discount_e5, tax_rate_e5 into o
      from sale_line where sale_line_id = new.return_of_line;
    if o is null or o.sale_id <> v_return_for or o.product_id <> new.product_id or o.tax_id <> new.tax_id
       or o.unit_price_e5 <> new.unit_price_e5 or o.unit_discount_e5 <> new.unit_discount_e5 or o.tax_rate_e5 <> new.tax_rate_e5 then
      raise exception 'a return line must match the line it returns on the original sale' using errcode = '23514';
    end if;
    select coalesce(-sum(quantity_milli), 0) into v_returned from sale_line where return_of_line = new.return_of_line;
    if v_returned - new.quantity_milli > o.quantity_milli then
      raise exception 'return exceeds what was sold on the original line' using errcode = '23514';
    end if;
  end if;
  v_price := div_round(new.unit_price_e5::numeric * new.quantity_milli, 1000);
  if new.price_e5 <> v_price or new.tax_e5 <> div_round(v_price::numeric * new.tax_rate_e5, 100000) then
    raise exception 'line price or tax does not agree with quantity, unit price and rate' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger sale_line_rules before insert on sale_line
  for each row execute function sale_line_rules();

-- Findings 7, 8 and 9: closing takes the next invoice number itself, in
-- integers, and a sale with payments cannot be voided.
create or replace function sale_refuse_change_when_final() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  line_count bigint;
  sum_price numeric;
  sum_tax numeric;
  sum_paid numeric;
begin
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
    into line_count, sum_price, sum_tax from sale_line where sale_id = new.sale_id;
  select coalesce(sum(amount_cents), 0) into sum_paid from sale_payment where sale_id = new.sale_id;

  if new.status = 'VOIDED' then
    if sum_paid <> 0 or exists (select from sale_payment where sale_id = new.sale_id) then
      raise exception 'sale % has payments and cannot be voided', new.sale_id using errcode = '23514';
    end if;
    new.invoice_number := null;
    new.sale_date := null;
  elsif new.status = 'CLOSED' then
    if line_count = 0 then
      raise exception 'sale % has no lines', new.sale_id using errcode = '23514';
    end if;
    if new.total_price_e5 <> sum_price or new.total_tax_e5 <> sum_tax
       or new.due_cents <> div_round(sum_price + sum_tax, 1000) then
      raise exception 'sale % totals do not agree with its lines', new.sale_id using errcode = '23514';
    end if;
    if sum_paid <> new.due_cents then
      raise exception 'sale % payments do not equal the amount due', new.sale_id using errcode = '23514';
    end if;
    if new.sale_date is null then
      raise exception 'sale % needs a sale date to close', new.sale_id using errcode = '23514';
    end if;
    -- The invoice number is never chosen by the caller.
    update register set invoice_sequence = invoice_sequence + 1
      where register_id = new.register_id returning invoice_sequence into new.invoice_number;
  else
    if new.invoice_number is not null or new.sale_date is not null then
      raise exception 'an open sale has no invoice number or sale date' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

-- Finding 6: the application login gets only what closing a sale needs.
-- Catalogue, register and staff management arrive with their own slices.
revoke insert, update on product, tax, product_type, payment_type, register from app_role;
revoke update on sale from app_role;
grant update (status, sale_date, total_price_e5, total_tax_e5, due_cents) on sale to app_role;
