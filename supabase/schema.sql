-- Trimaco Route — database schema (phase A: capture the daily schedule).
-- Paste into Supabase → SQL Editor → Run. Safe to run again: every
-- statement is idempotent.
--
-- Access model (Nave's choice, 2026-09-28: no passwords, no approval): each
-- phone or computer signs in anonymously with the person's name ("Allow
-- anonymous sign-ins" must be on in Auth) and is in right away as a
-- 'planner'. The very first device becomes 'admin'. Admins see every device
-- in the app and can block one ('blocked' sees nothing). Setting new devices
-- to 'pending' instead would bring back approval.
-- The project was created with "Automatically expose new tables" OFF, so the
-- API reaches only what is granted below; logged-out visitors get nothing.

-- ============ tables ============

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique,
  display_name text not null,
  role text not null default 'planner',
  created_at timestamptz not null default now()
);
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('admin', 'planner', 'driver', 'pending', 'blocked'));

create table if not exists public.workers (
  id text primary key,                          -- short latin id, e.g. 'aviv'
  name text not null unique,                    -- as Adi writes it
  aliases text[] not null default '{}',
  can_drive boolean not null default true,
  can_lift boolean not null default false,      -- סבלות (20 kg+)
  can_assemble boolean not null default false,  -- הרכבת הזמנות
  is_technical boolean not null default false,  -- service technician, not in the delivery pool
  work_days smallint[] not null default '{0,1,2,3,4}', -- 0 = Sunday
  active boolean not null default true,
  sort_order int not null default 100
);

create table if not exists public.places (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  aliases text[] not null default '{}',
  region text not null default 'unknown'
    check (region in ('center', 'tlv', 'sharon', 'jerusalem', 'south', 'north', 'unknown')),
  kind text not null default 'customer'
    check (kind in ('hospital', 'clinic', 'customer', 'city', 'depot', 'other')),
  city text,
  address text,
  lat double precision,
  lng double precision,
  notes text,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.days (
  date date primary key,
  raw_text text not null,                       -- the WhatsApp message as sent
  intro text,
  vehicle_notes text[] not null default '{}',   -- "סידור רכב"
  notes text[] not null default '{}',
  source text not null default 'paste' check (source in ('paste', 'whatsapp_export')),
  message_sent_at timestamptz,
  saved_by uuid default auth.uid() references auth.users (id) on delete set null,
  saved_at timestamptz not null default now(),
  version int not null default 1
);

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  date date not null references public.days (date) on delete cascade,
  worker_id text references public.workers (id) on delete set null,
  worker_label text not null,
  seq int not null,
  place_id uuid references public.places (id) on delete set null,
  location_text text,                           -- the place as written
  description text,
  task_types text[] not null default '{}',
  is_field boolean not null default true,       -- false = warehouse / orders prep
  window_start time,
  window_end time,
  address text,
  flags text[] not null default '{}',
  raw_line text not null
);
create index if not exists tasks_date_idx on public.tasks (date);
create index if not exists tasks_place_idx on public.tasks (place_id);
create index if not exists tasks_worker_idx on public.tasks (worker_id);

-- Every save of a day, so later corrections to a schedule are kept.
create table if not exists public.day_versions (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  raw_text text not null,
  saved_by uuid default auth.uid() references auth.users (id) on delete set null,
  saved_at timestamptz not null default now()
);
create index if not exists day_versions_date_idx on public.day_versions (date);

-- Phase B: suggestions shown on the paste screen and what the planner did with
-- each ('ignored' = the day was saved without an answer). One row per day,
-- stop and pair of drivers; a later answer replaces an earlier one.
create table if not exists public.advice_decisions (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  place_id uuid not null,                       -- no foreign key: kept when places are merged
  place_name text not null,
  from_worker text not null,
  to_worker text not null,
  saved_min int not null default 0,             -- estimated driving saved, no traffic
  saved_km int not null default 0,
  decision text not null check (decision in ('accepted', 'declined', 'ignored')),
  decided_by uuid default auth.uid() references auth.users (id) on delete set null,
  decided_at timestamptz not null default now(),
  unique (date, place_id, from_worker, to_worker)
);

-- ============ helpers ============

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('admin', 'planner'));
$$;

-- The name typed on the welcome screen travels as sign-in metadata.
create or replace function public.profile_name(p_meta jsonb, p_email text) returns text
language sql immutable as $$
  select coalesce(
    nullif(trim(p_meta ->> 'name'), ''),
    nullif(split_part(coalesce(p_email, ''), '@', 1), ''),
    'מכשיר חדש');
$$;

-- New device → a profile that is in right away; the very first one is the admin.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(7242);  -- two first devices at once: only one becomes admin
  insert into public.profiles (id, username, display_name, role)
  values (
    new.id,
    'u-' || left(new.id::text, 8),
    public.profile_name(new.raw_user_meta_data, new.email),
    case when exists (select 1 from public.profiles where role = 'admin') then 'planner' else 'admin' end)
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Devices that signed in before this script ran (the earliest becomes admin if there is none).
insert into public.profiles (id, username, display_name, role)
select
  u.id,
  'u-' || left(u.id::text, 8),
  public.profile_name(u.raw_user_meta_data, u.email),
  case
    when row_number() over (order by u.created_at) = 1
      and not exists (select 1 from public.profiles where role = 'admin') then 'admin'
    else 'planner'
  end
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id)
on conflict (id) do nothing;

-- Earlier drafts of this file had an approval step.
drop function if exists public.claim_first_admin();
drop function if exists public.has_admin();

-- A daily call from .github/workflows/keepalive.yml, so the free project is
-- never a week without database activity. Returns nothing but "1".
-- The daily keep-alive (.github/workflows/keepalive.yml). It writes a row:
-- Supabase didn't count a bare "select 1" as activity and warned it would
-- pause the project (2026-10-10).
create table if not exists public.keepalive (
  id int primary key default 1,
  pinged_at timestamptz not null default now(),
  pings bigint not null default 0
);
revoke all on public.keepalive from anon, authenticated;
alter table public.keepalive enable row level security;

create or replace function public.ping() returns int
language sql volatile security definer set search_path = public as $$
  insert into public.keepalive (id, pinged_at, pings) values (1, now(), 1)
  on conflict (id) do update set pinged_at = now(), pings = keepalive.pings + 1;
  select 1;
$$;

-- ============ write operations ============

-- Replaces one day's schedule in a single transaction.
create or replace function public.save_day(p_date date, p_day jsonb, p_tasks jsonb) returns void
language plpgsql set search_path = public as $$
begin
  insert into public.days (date, raw_text, intro, vehicle_notes, notes, source, message_sent_at)
  values (
    p_date,
    p_day ->> 'raw_text',
    p_day ->> 'intro',
    array(select jsonb_array_elements_text(coalesce(p_day -> 'vehicle_notes', '[]'))),
    array(select jsonb_array_elements_text(coalesce(p_day -> 'notes', '[]'))),
    coalesce(p_day ->> 'source', 'paste'),
    (p_day ->> 'message_sent_at')::timestamptz
  )
  on conflict (date) do update set
    raw_text = excluded.raw_text,
    intro = excluded.intro,
    vehicle_notes = excluded.vehicle_notes,
    notes = excluded.notes,
    source = excluded.source,
    message_sent_at = excluded.message_sent_at,
    saved_by = auth.uid(),
    saved_at = now(),
    version = days.version + 1;

  delete from public.tasks where date = p_date;

  insert into public.tasks (date, worker_id, worker_label, seq, place_id, location_text, description,
                            task_types, is_field, window_start, window_end, address, flags, raw_line)
  select
    p_date,
    t ->> 'worker_id',
    t ->> 'worker_label',
    (t ->> 'seq')::int,
    nullif(t ->> 'place_id', '')::uuid,
    t ->> 'location_text',
    t ->> 'description',
    array(select jsonb_array_elements_text(coalesce(t -> 'task_types', '[]'))),
    coalesce((t ->> 'is_field')::boolean, true),
    nullif(t ->> 'window_start', '')::time,
    nullif(t ->> 'window_end', '')::time,
    t ->> 'address',
    array(select jsonb_array_elements_text(coalesce(t -> 'flags', '[]'))),
    t ->> 'raw_line'
  from jsonb_array_elements(p_tasks) as t;

  insert into public.day_versions (date, raw_text) values (p_date, p_day ->> 'raw_text');
end $$;

-- Remembers another way a place is written ("סוריה" → סורוקה).
create or replace function public.add_place_alias(p_place uuid, p_alias text) returns void
language sql set search_path = public as $$
  update public.places
  set aliases = array(
    select distinct a from unnest(aliases || array[trim(p_alias)]) as a
    where a <> '' and a <> name)
  where id = p_place;
$$;

-- Points saved tasks written as p_text (and still without a place) at p_place.
create or replace function public.resolve_location_text(p_text text, p_place uuid) returns void
language plpgsql set search_path = public as $$
begin
  update public.tasks set place_id = p_place where place_id is null and location_text = p_text;
  perform public.add_place_alias(p_place, p_text);
end $$;

-- Folds a duplicate place into another one (admins only).
create or replace function public.merge_places(p_source uuid, p_target uuid) returns void
language plpgsql set search_path = public as $$
declare
  src public.places;
begin
  if not public.is_admin() then
    raise exception 'admins only';
  end if;
  if p_source = p_target then
    return;
  end if;
  select * into src from public.places where id = p_source;
  if not found then
    raise exception 'place not found';
  end if;
  update public.tasks set place_id = p_target where place_id = p_source;
  update public.places
  set aliases = array(
    select distinct a from unnest(aliases || src.aliases || array[src.name]) as a
    where a <> '' and a <> name)
  where id = p_target;
  delete from public.places where id = p_source;
end $$;

-- ============ access ============

grant usage on schema public to authenticated;
grant select, insert, update, delete on
  public.profiles, public.workers, public.places, public.days, public.tasks, public.day_versions
  to authenticated;
revoke all on
  public.profiles, public.workers, public.places, public.days, public.tasks, public.day_versions
  from anon;

revoke execute on function
  public.is_admin(), public.is_member(), public.handle_new_user(), public.save_day(date, jsonb, jsonb),
  public.add_place_alias(uuid, text), public.resolve_location_text(text, uuid), public.merge_places(uuid, uuid)
  from public, anon;
grant execute on function
  public.is_admin(), public.is_member(), public.save_day(date, jsonb, jsonb), public.add_place_alias(uuid, text),
  public.resolve_location_text(text, uuid), public.merge_places(uuid, uuid)
  to authenticated;
grant execute on function public.ping() to anon, authenticated;
grant select, insert, update on public.advice_decisions to authenticated;
revoke all on public.advice_decisions from anon;

alter table public.profiles enable row level security;
alter table public.workers enable row level security;
alter table public.places enable row level security;
alter table public.days enable row level security;
alter table public.tasks enable row level security;
alter table public.day_versions enable row level security;
alter table public.advice_decisions enable row level security;

-- profiles: see yourself; admins see and edit everyone
drop policy if exists "profiles read" on public.profiles;
create policy "profiles read" on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());
drop policy if exists "profiles admin update" on public.profiles;
create policy "profiles admin update" on public.profiles for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- workers: members read, admins edit
drop policy if exists "workers read" on public.workers;
create policy "workers read" on public.workers for select to authenticated using (public.is_member());
drop policy if exists "workers admin insert" on public.workers;
create policy "workers admin insert" on public.workers for insert to authenticated with check (public.is_admin());
drop policy if exists "workers admin update" on public.workers;
create policy "workers admin update" on public.workers for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists "workers admin delete" on public.workers;
create policy "workers admin delete" on public.workers for delete to authenticated using (public.is_admin());

-- places: members read and add (Adi confirms new places); only admins delete
drop policy if exists "places read" on public.places;
create policy "places read" on public.places for select to authenticated using (public.is_member());
drop policy if exists "places insert" on public.places;
create policy "places insert" on public.places for insert to authenticated with check (public.is_member());
drop policy if exists "places update" on public.places;
create policy "places update" on public.places for update to authenticated
  using (public.is_member()) with check (public.is_member());
drop policy if exists "places admin delete" on public.places;
create policy "places admin delete" on public.places for delete to authenticated using (public.is_admin());

-- days: members read and save; only admins delete a whole day
drop policy if exists "days read" on public.days;
create policy "days read" on public.days for select to authenticated using (public.is_member());
drop policy if exists "days insert" on public.days;
create policy "days insert" on public.days for insert to authenticated with check (public.is_member());
drop policy if exists "days update" on public.days;
create policy "days update" on public.days for update to authenticated
  using (public.is_member()) with check (public.is_member());
drop policy if exists "days admin delete" on public.days;
create policy "days admin delete" on public.days for delete to authenticated using (public.is_admin());

-- tasks: rewritten on every save of their day
drop policy if exists "tasks read" on public.tasks;
create policy "tasks read" on public.tasks for select to authenticated using (public.is_member());
drop policy if exists "tasks insert" on public.tasks;
create policy "tasks insert" on public.tasks for insert to authenticated with check (public.is_member());
drop policy if exists "tasks update" on public.tasks;
create policy "tasks update" on public.tasks for update to authenticated
  using (public.is_member()) with check (public.is_member());
drop policy if exists "tasks delete" on public.tasks;
create policy "tasks delete" on public.tasks for delete to authenticated using (public.is_member());

-- day_versions: append-only history
drop policy if exists "versions read" on public.day_versions;
create policy "versions read" on public.day_versions for select to authenticated using (public.is_member());
drop policy if exists "versions insert" on public.day_versions;
create policy "versions insert" on public.day_versions for insert to authenticated with check (public.is_member());

-- advice_decisions: members record their own answers; the dashboard reads them
drop policy if exists "advice read" on public.advice_decisions;
create policy "advice read" on public.advice_decisions for select to authenticated using (public.is_member());
drop policy if exists "advice insert" on public.advice_decisions;
create policy "advice insert" on public.advice_decisions for insert to authenticated
  with check (public.is_member() and decided_by = auth.uid());
drop policy if exists "advice update" on public.advice_decisions;
create policy "advice update" on public.advice_decisions for update to authenticated
  using (public.is_member()) with check (public.is_member() and decided_by = auth.uid());

-- ============ Trimaco Imports (stage A: the carrier tool for Adi) ============
-- Admins see it, and devices an admin turns it on for (Adi). Supplier names and
-- costs live only here, never in the public repo.

alter table public.profiles add column if not exists imports boolean not null default false;

create or replace function public.can_imports() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and (role = 'admin' or (role = 'planner' and imports)));
$$;

-- Past air and sea shipments with their costs (from Liraz's 2026 analysis), and later new ones.
create table if not exists public.import_shipments (
  id uuid primary key default gen_random_uuid(),
  source text not null default 'history_2026',
  carrier text not null,
  month text,                                   -- '2026-08'
  invoice_no text,
  declaration_no text,
  supplier text not null,
  country text not null,
  origin text,
  mode text not null check (mode in ('air', 'sea')),
  incoterms text,
  weight_kg double precision,
  cbm double precision,
  chargeable_kg double precision,
  goods_value double precision,
  taxes double precision,
  freight double precision not null default 0,  -- ₪ without VAT and taxes
  inland double precision not null default 0,
  fees double precision not null default 0,
  freight_billed boolean not null default true,
  in_comparison boolean not null default false,
  excluded boolean not null default false,
  notes text,
  created_at timestamptz not null default now()
);

-- Every carrier choice Adi records on the recommendation screen (to measure the trial).
create table if not exists public.import_requests (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  reference text,                               -- Adi's number for the shipment
  supplier text,
  country text not null,
  weight_kg double precision not null,
  cbm double precision,
  incoterms text,
  goods_value double precision,
  chargeable_kg double precision not null,
  kind text not null,
  recommended text,
  recommended_cost double precision,
  confidence text,
  chosen text not null,
  chosen_cost double precision,
  notes text
);

alter table public.import_requests add column if not exists reference text;

grant execute on function public.can_imports() to authenticated;
revoke execute on function public.can_imports() from public, anon;
grant select, insert, update, delete on public.import_shipments to authenticated;
grant select, insert on public.import_requests to authenticated;
revoke all on public.import_shipments, public.import_requests from anon;
alter table public.import_shipments enable row level security;
alter table public.import_requests enable row level security;

drop policy if exists "imports shipments read" on public.import_shipments;
create policy "imports shipments read" on public.import_shipments for select to authenticated using (public.can_imports());
drop policy if exists "imports shipments admin write" on public.import_shipments;
create policy "imports shipments admin write" on public.import_shipments for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists "imports requests read" on public.import_requests;
create policy "imports requests read" on public.import_requests for select to authenticated using (public.can_imports());
drop policy if exists "imports requests insert" on public.import_requests;
create policy "imports requests insert" on public.import_requests for insert to authenticated
  with check (public.can_imports() and created_by = auth.uid());

-- ============ Trimaco Imports: carrier invoices and their check ============
-- The 2026 invoices (read from the carriers' PDFs) are the yardstick; every
-- invoice Adi checks is kept with what was found.
create table if not exists public.import_invoices (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  source text not null default 'upload' check (source in ('history', 'upload')),
  carrier text not null,
  invoice_no text not null,
  invoice_date date,
  declaration_no text,
  supplier text,
  country text,
  mode text not null default 'air' check (mode in ('air', 'sea')),
  incoterms text,
  weight_kg double precision,
  chargeable_kg double precision,
  cbm double precision,
  goods_value double precision,
  lines jsonb not null default '[]',            -- [{item, label, amount, code?}]
  subtotal double precision,
  total double precision,
  findings jsonb not null default '[]',         -- [{status, text, diff}]
  overcharge double precision not null default 0,
  status text not null default 'ok' check (status in ('ok', 'flagged')),
  unique (carrier, invoice_no)
);

grant select, insert, update on public.import_invoices to authenticated;
revoke all on public.import_invoices from anon;
alter table public.import_invoices enable row level security;
drop policy if exists "imports invoices read" on public.import_invoices;
create policy "imports invoices read" on public.import_invoices for select to authenticated using (public.can_imports());
drop policy if exists "imports invoices insert" on public.import_invoices;
create policy "imports invoices insert" on public.import_invoices for insert to authenticated
  with check (public.can_imports() and source = 'upload');
drop policy if exists "imports invoices update" on public.import_invoices;
create policy "imports invoices update" on public.import_invoices for update to authenticated
  using (public.can_imports() and source = 'upload') with check (public.can_imports() and source = 'upload');

-- ============ Drivers and photos on tasks ============
-- A driver (Yoav) sees the schedules, read only, and adds a photo to a task
-- once it's done. Admins and planners see the photos.

alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('admin', 'planner', 'driver', 'pending', 'blocked'));

create or replace function public.is_driver() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'driver');
$$;
revoke execute on function public.is_driver() from public, anon;
grant execute on function public.is_driver() to authenticated;

-- drivers read the schedules; they change nothing in them
drop policy if exists "days driver read" on public.days;
create policy "days driver read" on public.days for select to authenticated using (public.is_driver());
drop policy if exists "tasks driver read" on public.tasks;
create policy "tasks driver read" on public.tasks for select to authenticated using (public.is_driver());
drop policy if exists "places driver read" on public.places;
create policy "places driver read" on public.places for select to authenticated using (public.is_driver());
drop policy if exists "workers driver read" on public.workers;
create policy "workers driver read" on public.workers for select to authenticated using (public.is_driver());

-- A day's tasks are rewritten on every save, so a photo points at the driver
-- and the line as written (src/lib/photos.ts), not at the task's id.
create table if not exists public.task_photos (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  task_key text not null,
  path text not null unique,                    -- in the task-photos bucket
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists task_photos_date_idx on public.task_photos (date);

grant select, insert, delete on public.task_photos to authenticated;
revoke all on public.task_photos from anon;
alter table public.task_photos enable row level security;
drop policy if exists "photos read" on public.task_photos;
create policy "photos read" on public.task_photos for select to authenticated
  using (public.is_member() or public.is_driver());
drop policy if exists "photos insert" on public.task_photos;
create policy "photos insert" on public.task_photos for insert to authenticated
  with check ((public.is_driver() or public.is_admin()) and created_by = auth.uid());
drop policy if exists "photos delete" on public.task_photos;
create policy "photos delete" on public.task_photos for delete to authenticated
  using (created_by = auth.uid() or public.is_admin());

-- The images: a private bucket, opened through links that expire.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('task-photos', 'task-photos', false, 5242880, array['image/jpeg'])
on conflict (id) do nothing;

drop policy if exists "task photos read" on storage.objects;
create policy "task photos read" on storage.objects for select to authenticated
  using (bucket_id = 'task-photos' and (public.is_member() or public.is_driver()));
drop policy if exists "task photos upload" on storage.objects;
create policy "task photos upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'task-photos' and (public.is_driver() or public.is_admin()));
drop policy if exists "task photos delete" on storage.objects;
create policy "task photos delete" on storage.objects for delete to authenticated
  using (bucket_id = 'task-photos' and (owner_id = auth.uid()::text or public.is_admin()));
