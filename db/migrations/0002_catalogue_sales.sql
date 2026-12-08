-- Catalogue and sales. Parity rows 3, 5, 8, 9, 10 (storage), 24 (invoice sequence).
-- Ex-VAT prices and tax are E5 integers (0.00001 rand); quantities are thousandths;
-- what the customer pays is cents. See docs/reference/2026-12-08-sale-arithmetic.md.

create table tax (
  tax_id     uuid primary key default gen_random_uuid(),
  venue_id   uuid not null references venue,
  name       text not null check (length(trim(name)) > 0),
  rate_e5    bigint not null check (rate_e5 between 0 and 100000),
  is_default boolean not null default false,
  unique (venue_id, name)
);
create unique index tax_one_default_per_venue on tax (venue_id) where is_default;

create table product_type (
  product_type_id uuid primary key default gen_random_uuid(),
  venue_id        uuid not null references venue,
  name            text not null check (length(trim(name)) > 0),
  unique (venue_id, name)
);

create table product (
  product_id      uuid primary key default gen_random_uuid(),
  venue_id        uuid not null references venue,
  sku             text not null check (length(trim(sku)) > 0),
  name            text not null check (length(trim(name)) > 0),
  product_type_id uuid references product_type,
  tax_id          uuid not null references tax,
  price_excl_e5   bigint not null check (price_excl_e5 >= 0),
  supply_price_e5 bigint not null default 0 check (supply_price_e5 >= 0),
  active          boolean not null default true,
  has_inventory   boolean not null default true,
  is_composite    boolean not null default false,
  created_at      timestamptz not null default now(),
  unique (venue_id, sku)
);

create table payment_type (
  payment_type_id uuid primary key default gen_random_uuid(),
  venue_id        uuid not null references venue,
  name            text not null check (length(trim(name)) > 0),
  kind            text not null check (kind in ('cash', 'card', 'store_credit')),
  active          boolean not null default true,
  unique (venue_id, name)
);

create table register (
  register_id      uuid primary key default gen_random_uuid(),
  venue_id         uuid not null references venue,
  name             text not null check (length(trim(name)) > 0),
  invoice_sequence bigint not null default 0 check (invoice_sequence >= 0),
  unique (venue_id, name)
);

create table sale (
  sale_id         uuid primary key default gen_random_uuid(),
  venue_id        uuid not null references venue,
  register_id     uuid not null references register,
  staff_user_id   uuid not null references staff_user,
  idempotency_key uuid not null,
  status          text not null check (status in ('SAVED', 'CLOSED', 'VOIDED')),
  return_for      uuid references sale,
  note            text not null default '',
  invoice_number  bigint,
  created_at      timestamptz not null,
  sale_date       timestamptz,
  total_price_e5  bigint not null default 0,
  total_tax_e5    bigint not null default 0,
  due_cents       bigint not null default 0,
  unique (venue_id, idempotency_key),
  unique (register_id, invoice_number),
  check ((status = 'CLOSED') = (invoice_number is not null and sale_date is not null))
);

create table sale_line (
  sale_line_id     uuid primary key default gen_random_uuid(),
  venue_id         uuid not null references venue,
  sale_id          uuid not null references sale,
  sequence         integer not null check (sequence >= 1),
  product_id       uuid not null references product,
  tax_id           uuid not null references tax,
  quantity_milli   bigint not null check (quantity_milli <> 0),
  unit_price_e5    bigint not null check (unit_price_e5 >= 0),
  unit_discount_e5 bigint not null default 0 check (unit_discount_e5 >= 0),
  price_e5         bigint not null,
  tax_e5           bigint not null,
  unique (sale_id, sequence)
);

create table sale_payment (
  sale_payment_id uuid primary key default gen_random_uuid(),
  venue_id        uuid not null references venue,
  sale_id         uuid not null references sale,
  payment_type_id uuid not null references payment_type,
  amount_cents    bigint not null check (amount_cents <> 0),
  paid_at         timestamptz not null
);

-- A sale that is closed or voided never changes again, and neither do its
-- lines or payments. Enforced for every role, the table owner included.
create function sale_refuse_change_when_final() returns trigger language plpgsql as $$
begin
  if old.status <> 'SAVED' then
    raise exception 'sale % is % and cannot change', old.sale_id, old.status using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

create trigger sale_final_is_immutable
  before update or delete on sale
  for each row execute function sale_refuse_change_when_final();

create function sale_child_refuse_when_final() returns trigger language plpgsql as $$
declare
  parent_status text;
  parent_id uuid;
begin
  parent_id := case when tg_op = 'INSERT' then new.sale_id else old.sale_id end;
  select status into parent_status from sale where sale_id = parent_id;
  if parent_status is distinct from 'SAVED' then
    raise exception 'sale % is % and its lines and payments cannot change', parent_id, coalesce(parent_status, 'missing') using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

create trigger sale_line_parent_open
  before insert or update or delete on sale_line
  for each row execute function sale_child_refuse_when_final();

create trigger sale_payment_parent_open
  before insert or update or delete on sale_payment
  for each row execute function sale_child_refuse_when_final();

grant select, insert on tax, product_type, product, payment_type, register, sale, sale_line, sale_payment to app_role;
grant update (name, product_type_id, tax_id, price_excl_e5, supply_price_e5, active, has_inventory, is_composite) on product to app_role;
grant update (name, active) on payment_type to app_role;
grant update (invoice_sequence) on register to app_role;
grant update (status, note, invoice_number, sale_date, total_price_e5, total_tax_e5, due_cents) on sale to app_role;
