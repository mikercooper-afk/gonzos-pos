-- Backlog V2c: review 3 finding R3-5 with review 4 findings N3 and N4.
-- The database refuses, for every role, what closeSale refuses: a sale for
-- inactive staff, a line for an inactive product, a payment by an inactive
-- payment type, payments of the wrong sign, totals on a sale that is not
-- closed, and dates out of order. It also writes the audit event of a closed
-- or voided sale itself, so no route to a final sale leaves one out.
--
-- Not covered here, and recorded in docs/quality/defects.json: no date is
-- compared with the database clock (a sale can still be dated in the past or
-- the future, as long as its own dates are in order); staff, product and
-- payment type are read without a lock, so a sale that races a deactivation
-- is stored as if it came just before it; closing is still an UPDATE by the
-- application login and not a definer function.
--
-- Every function body is restated in full. create or replace keeps the owner
-- and the revoked EXECUTE; the search_path is stated again because replacing a
-- function without it would clear the setting.

-- R3-5: a sale cannot be opened for inactive staff. The rest is migration 0006.
create or replace function sale_must_start_saved() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  original record;
  staff_active boolean;
begin
  if new.status <> 'SAVED' or new.invoice_number is not null or new.sale_date is not null
     or new.total_price_e5 <> 0 or new.total_tax_e5 <> 0 or new.due_cents <> 0 then
    raise exception 'a sale must be inserted as SAVED with no totals' using errcode = '42501';
  end if;
  select active into staff_active from public.staff_user where staff_user_id = new.staff_user_id;
  if staff_active is false then
    raise exception 'staff % is inactive and cannot open a sale', new.staff_user_id using errcode = '23514';
  end if;
  if new.return_for is not null then
    select status, return_for into original from public.sale where sale_id = new.return_for;
    if original.status is distinct from 'CLOSED' or original.return_for is not null then
      raise exception 'a return must name a closed sale that is not itself a return' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
revoke execute on function sale_must_start_saved() from public;

-- R3-5: a line that is not a return needs an active product. A return line
-- does not: what was sold can be returned after the product is retired, as
-- closeSale already allows. The rest is migration 0005.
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
    select price_excl_e5, tax_id, active into p from public.product where product_id = new.product_id;
    if p is null or new.unit_price_e5 + new.unit_discount_e5 <> p.price_excl_e5 or new.tax_id <> p.tax_id then
      raise exception 'line price, discount or tax does not agree with the product' using errcode = '23514';
    end if;
    if not p.active then
      raise exception 'product % is inactive and cannot be sold', new.product_id using errcode = '23514';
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

-- R3-5 and N4: a payment needs an active payment type and cannot be dated
-- before its sale was opened. Runs after sale_payment_parent_open (triggers
-- fire in name order), which has already locked the sale and found it open.
create function sale_payment_rules() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  type_active boolean;
  opened_at timestamptz;
begin
  select active into type_active from public.payment_type where payment_type_id = new.payment_type_id;
  if type_active is false then
    raise exception 'payment type % is inactive', new.payment_type_id using errcode = '23514';
  end if;
  select created_at into opened_at from public.sale where sale_id = new.sale_id;
  if new.paid_at < opened_at then
    raise exception 'payment is dated before the sale was opened' using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function sale_payment_rules() from public;

create trigger sale_payment_rules before insert on sale_payment
  for each row execute function sale_payment_rules();

-- R3-5, N3 and N4 at the change of a sale. Added to the body of migration
-- 0005: no totals on an open or voided sale; at close, the sign of each
-- payment (on a refund every payment is negative; otherwise a negative
-- payment is change or cash back and is cash, as closeSale settles it) and
-- the sale date not before the opening or any payment.
create or replace function sale_refuse_change_when_final() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  line_count bigint;
  sum_price numeric;
  sum_tax numeric;
  sum_paid numeric;
  last_paid timestamptz;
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
  select coalesce(sum(amount_cents), 0), max(paid_at) into sum_paid, last_paid
    from public.sale_payment where sale_id = new.sale_id;

  if new.status = 'VOIDED' then
    if exists (select from public.sale_payment where sale_id = new.sale_id) then
      raise exception 'sale % has payments and cannot be voided', new.sale_id using errcode = '23514';
    end if;
    if new.total_price_e5 <> 0 or new.total_tax_e5 <> 0 or new.due_cents <> 0 then
      raise exception 'a voided sale has no totals' using errcode = '23514';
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
    if new.due_cents < 0 then
      if exists (select from public.sale_payment where sale_id = new.sale_id and amount_cents > 0) then
        raise exception 'sale % is a refund and has a positive payment', new.sale_id using errcode = '23514';
      end if;
    elsif exists (select from public.sale_payment sp join public.payment_type pt on pt.payment_type_id = sp.payment_type_id
                   where sp.sale_id = new.sale_id and sp.amount_cents < 0 and pt.kind <> 'cash') then
      raise exception 'sale % has a negative payment that is not cash', new.sale_id using errcode = '23514';
    end if;
    if new.sale_date is null then
      raise exception 'sale % needs a sale date to close', new.sale_id using errcode = '23514';
    end if;
    if new.sale_date < new.created_at or new.sale_date < last_paid then
      raise exception 'sale % sale date is before the sale was opened or before a payment', new.sale_id using errcode = '23514';
    end if;
    update public.register set invoice_sequence = invoice_sequence + 1
      where register_id = new.register_id returning invoice_sequence into new.invoice_number;
  else
    if new.invoice_number is not null or new.sale_date is not null then
      raise exception 'an open sale has no invoice number or sale date' using errcode = '23514';
    end if;
    if new.total_price_e5 <> 0 or new.total_tax_e5 <> 0 or new.due_cents <> 0 then
      raise exception 'an open sale has no totals' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
revoke execute on function sale_refuse_change_when_final() from public;

-- R3-5: the audit event of a closed or voided sale is written by the database,
-- after the change has passed every rule, in the same statement. closeSale no
-- longer writes it. Runs as the caller, who may insert into audit_event. A
-- closed sale is dated by its sale date; a void has no sale date and is dated
-- by the database clock. Counts and amounts only.
create function sale_audit_final() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  line_count bigint;
  payment_count bigint;
begin
  select count(*) into line_count from public.sale_line where sale_id = new.sale_id;
  if new.status = 'CLOSED' then
    select count(*) into payment_count from public.sale_payment where sale_id = new.sale_id;
    insert into public.audit_event (venue_id, actor_id, action, detail, occurred_at)
    values (new.venue_id, new.staff_user_id,
            case when new.return_for is null then 'sale.closed' else 'sale.returned' end,
            jsonb_build_object('lines', line_count, 'payments', payment_count, 'due_cents', new.due_cents, 'invoice_number', new.invoice_number),
            new.sale_date);
  else
    insert into public.audit_event (venue_id, actor_id, action, detail, occurred_at)
    values (new.venue_id, new.staff_user_id, 'sale.voided', jsonb_build_object('lines', line_count), now());
  end if;
  return null;
end $$;
revoke execute on function sale_audit_final() from public;

create trigger sale_final_is_audited after update on sale
  for each row when (old.status = 'SAVED' and new.status <> 'SAVED')
  execute function sale_audit_final();
