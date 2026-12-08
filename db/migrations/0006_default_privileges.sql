-- Fourth independent review, 8 December 2026 (LEDGER.md, review 4): APPROVE
-- WITH FINDINGS. Findings N1 and N6.

-- N1: migration 0005 revoked the default EXECUTE "in schema public". A
-- per-schema default can only add to the built-in default, never take from it,
-- so that statement stored nothing and the next function created would have
-- been executable by everyone. The built-in default is changed for the role
-- itself, with no schema named. It applies to the role running this migration,
-- which is the role that owns the tables and creates every later function.
alter default privileges revoke execute on functions from public;

do $$ begin
  if (select relowner from pg_class where oid = 'public.sale'::regclass)
     <> (select oid from pg_roles where rolname = current_user) then
    raise exception 'migrations must run as the role that owns the tables, so that its default privileges apply';
  end if;
end $$;

-- N6: the two functions that still read public.sale by its bare name. The
-- bodies are otherwise those of migration 0004. create or replace keeps the
-- owner and the revoked EXECUTE; the search_path is stated again because
-- replacing a function without it would clear the setting.
create or replace function sale_must_start_saved() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  original record;
begin
  if new.status <> 'SAVED' or new.invoice_number is not null or new.sale_date is not null
     or new.total_price_e5 <> 0 or new.total_tax_e5 <> 0 or new.due_cents <> 0 then
    raise exception 'a sale must be inserted as SAVED with no totals' using errcode = '42501';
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

create or replace function sale_child_refuse_when_final() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  parent_status text;
  parent_id uuid;
begin
  if tg_op = 'UPDATE' then
    raise exception 'lines and payments cannot be changed, only added or removed while the sale is open' using errcode = '42501';
  end if;
  parent_id := case when tg_op = 'INSERT' then new.sale_id else old.sale_id end;
  select status into parent_status from public.sale where sale_id = parent_id for share;
  if parent_status is distinct from 'SAVED' then
    raise exception 'sale % is % and its lines and payments cannot change', parent_id, coalesce(parent_status, 'missing') using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke execute on function sale_child_refuse_when_final() from public;
