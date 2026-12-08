-- Integrity hardening after the independent review of 8 December 2026
-- (docs/orchestration/LEDGER.md, review 1). Findings 1, 3, 5, 6, 8.

-- Finding 3: the request that created a sale, so a reused key with a different basket is refused.
alter table sale add column request_hash text not null default '';

-- Finding 1: a return line points at the line it returns.
alter table sale_line add column return_of_line uuid references sale_line;
create index sale_line_return_of_line on sale_line (return_of_line) where return_of_line is not null;
create index sale_return_for on sale (return_for) where return_for is not null;

-- Finding 6: venue_id must agree between a row and everything it points at.
alter table staff_user   add constraint staff_user_venue_key   unique (venue_id, staff_user_id);
alter table tax          add constraint tax_venue_key          unique (venue_id, tax_id);
alter table product_type add constraint product_type_venue_key unique (venue_id, product_type_id);
alter table product      add constraint product_venue_key      unique (venue_id, product_id);
alter table payment_type add constraint payment_type_venue_key unique (venue_id, payment_type_id);
alter table register     add constraint register_venue_key     unique (venue_id, register_id);
alter table sale         add constraint sale_venue_key         unique (venue_id, sale_id);
alter table sale_line    add constraint sale_line_venue_key    unique (venue_id, sale_line_id);

alter table audit_event  add constraint audit_event_actor_same_venue  foreign key (venue_id, actor_id) references staff_user (venue_id, staff_user_id);
alter table product      add constraint product_tax_same_venue        foreign key (venue_id, tax_id) references tax (venue_id, tax_id);
alter table product      add constraint product_type_same_venue       foreign key (venue_id, product_type_id) references product_type (venue_id, product_type_id);
alter table sale         add constraint sale_register_same_venue      foreign key (venue_id, register_id) references register (venue_id, register_id);
alter table sale         add constraint sale_staff_same_venue         foreign key (venue_id, staff_user_id) references staff_user (venue_id, staff_user_id);
alter table sale         add constraint sale_return_same_venue        foreign key (venue_id, return_for) references sale (venue_id, sale_id);
alter table sale_line    add constraint sale_line_sale_same_venue     foreign key (venue_id, sale_id) references sale (venue_id, sale_id);
alter table sale_line    add constraint sale_line_product_same_venue  foreign key (venue_id, product_id) references product (venue_id, product_id);
alter table sale_line    add constraint sale_line_tax_same_venue      foreign key (venue_id, tax_id) references tax (venue_id, tax_id);
alter table sale_line    add constraint sale_line_return_same_venue   foreign key (venue_id, return_of_line) references sale_line (venue_id, sale_line_id);
alter table sale_payment add constraint sale_payment_sale_same_venue  foreign key (venue_id, sale_id) references sale (venue_id, sale_id);
alter table sale_payment add constraint sale_payment_type_same_venue  foreign key (venue_id, payment_type_id) references payment_type (venue_id, payment_type_id);

-- Finding 8: a sale starts SAVED with nothing on it.
create function sale_must_start_saved() returns trigger language plpgsql as $$
begin
  if new.status <> 'SAVED' or new.invoice_number is not null or new.sale_date is not null
     or new.total_price_e5 <> 0 or new.total_tax_e5 <> 0 or new.due_cents <> 0 then
    raise exception 'a sale must be inserted as SAVED with no totals' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger sale_starts_saved before insert on sale
  for each row execute function sale_must_start_saved();

-- Findings 5 and 8: a final sale never changes, and a sale can only be closed
-- when its totals, payments and invoice number agree with what is stored.
create or replace function sale_refuse_change_when_final() returns trigger language plpgsql as $$
declare
  line_count bigint;
  sum_price bigint;
  sum_tax bigint;
  sum_paid bigint;
  incl bigint;
  due bigint;
  current_sequence bigint;
begin
  if old.status <> 'SAVED' then
    raise exception 'sale % is % and cannot change', old.sale_id, old.status using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;

  if new.sale_id <> old.sale_id or new.venue_id <> old.venue_id or new.register_id <> old.register_id
     or new.idempotency_key <> old.idempotency_key or new.request_hash <> old.request_hash
     or new.created_at <> old.created_at or new.return_for is distinct from old.return_for then
    raise exception 'sale % identity columns cannot change', old.sale_id using errcode = '42501';
  end if;

  if new.status = 'CLOSED' then
    select count(*), coalesce(sum(price_e5), 0), coalesce(sum(tax_e5), 0)
      into line_count, sum_price, sum_tax from sale_line where sale_id = new.sale_id;
    select coalesce(sum(amount_cents), 0) into sum_paid from sale_payment where sale_id = new.sale_id;
    select invoice_sequence into current_sequence from register where register_id = new.register_id;
    incl := sum_price + sum_tax;
    due := sign(incl) * ((abs(incl) * 2 + 1000) / 2000);
    if line_count = 0 then
      raise exception 'sale % has no lines', new.sale_id using errcode = '23514';
    end if;
    if new.total_price_e5 <> sum_price or new.total_tax_e5 <> sum_tax or new.due_cents <> due then
      raise exception 'sale % totals do not agree with its lines', new.sale_id using errcode = '23514';
    end if;
    if sum_paid <> new.due_cents then
      raise exception 'sale % payments do not equal the amount due', new.sale_id using errcode = '23514';
    end if;
    if new.invoice_number is distinct from current_sequence then
      raise exception 'sale % invoice number is not the register sequence', new.sale_id using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

create or replace function sale_child_refuse_when_final() returns trigger language plpgsql as $$
declare
  parent_status text;
begin
  if tg_op = 'UPDATE' and (new.sale_id <> old.sale_id or new.venue_id <> old.venue_id) then
    raise exception 'a line or payment cannot move to another sale' using errcode = '42501';
  end if;
  if tg_op <> 'INSERT' then
    select status into parent_status from sale where sale_id = old.sale_id;
    if parent_status is distinct from 'SAVED' then
      raise exception 'sale % is % and its lines and payments cannot change', old.sale_id, coalesce(parent_status, 'missing') using errcode = '42501';
    end if;
  end if;
  if tg_op <> 'DELETE' then
    select status into parent_status from sale where sale_id = new.sale_id;
    if parent_status is distinct from 'SAVED' then
      raise exception 'sale % is % and its lines and payments cannot change', new.sale_id, coalesce(parent_status, 'missing') using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

create function sale_tables_refuse_truncate() returns trigger language plpgsql as $$
begin
  raise exception '% cannot be truncated', tg_table_name using errcode = '42501';
end $$;

create trigger sale_no_truncate         before truncate on sale         for each statement execute function sale_tables_refuse_truncate();
create trigger sale_line_no_truncate    before truncate on sale_line    for each statement execute function sale_tables_refuse_truncate();
create trigger sale_payment_no_truncate before truncate on sale_payment for each statement execute function sale_tables_refuse_truncate();

-- Finding 8: the invoice sequence only moves forward, one at a time.
create function register_sequence_forward_only() returns trigger language plpgsql as $$
begin
  if new.invoice_sequence not in (old.invoice_sequence, old.invoice_sequence + 1) then
    raise exception 'register % invoice sequence can only advance by one', old.register_id using errcode = '42501';
  end if;
  return new;
end $$;

create trigger register_sequence_guard before update on register
  for each row execute function register_sequence_forward_only();

-- Finding 8: the app role does not create venues or staff. Staff management arrives with its own slice.
revoke insert on venue from app_role;
revoke insert, update on staff_user from app_role;
-- The app role may insert a sale only through these columns: never a status, total or invoice number of its choosing.
revoke insert on sale from app_role;
grant insert (venue_id, register_id, staff_user_id, idempotency_key, request_hash, status, return_for, note, created_at) on sale to app_role;
