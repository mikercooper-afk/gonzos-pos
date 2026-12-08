-- Core: venue, staff, append-only audit. Parity rows 1 and 2 (foundation only).
-- Money is integer cents. Time is timestamptz in UTC. venue_id on every table.

do $$ begin
  if not exists (select from pg_roles where rolname = 'app_role') then
    create role app_role nologin;
  end if;
end $$;

create table venue (
  venue_id   uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) > 0),
  time_zone  text not null default 'Africa/Johannesburg',
  created_at timestamptz not null default now()
);

create table staff_user (
  staff_user_id uuid primary key default gen_random_uuid(),
  venue_id      uuid not null references venue,
  display_name  text not null check (length(trim(display_name)) > 0),
  role          text not null check (role in ('cashier', 'manager')),
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  unique (venue_id, display_name)
);

create table audit_event (
  audit_event_id bigint generated always as identity primary key,
  venue_id       uuid not null references venue,
  actor_id       uuid references staff_user,
  action         text not null check (length(trim(action)) > 0),
  detail         jsonb not null default '{}'::jsonb,
  occurred_at    timestamptz not null
);

create function audit_event_refuse_change() returns trigger language plpgsql as $$
begin
  raise exception 'audit_event is append-only' using errcode = '42501';
end $$;

create trigger audit_event_no_update_delete
  before update or delete on audit_event
  for each row execute function audit_event_refuse_change();

create trigger audit_event_no_truncate
  before truncate on audit_event
  for each statement execute function audit_event_refuse_change();

grant select, insert on venue, staff_user to app_role;
grant update (display_name, role, active) on staff_user to app_role;
grant select, insert on audit_event to app_role;
