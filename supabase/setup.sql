-- MP Composite Crafter: database setup
-- Run once in the Supabase SQL Editor of the Composite Crafter project.
-- Safe to run again: it only creates what is missing and replaces the functions and policies.
--
-- What it does:
--   * composites: the composite table. Only a signed-in user with an active license,
--     a verified authenticator code (MFA) and a registered device can read it.
--   * licenses:   one row per licensed user (name, company, end date, device limit, admin flag).
--   * devices:    the devices each license is signed in on. A sign-in on a device past the
--                 limit signs the oldest device out.
-- The composite rows themselves are loaded separately (seed file), so they never live in the repo.

-- ── Tables ──────────────────────────────────────────────────────────────────
create table if not exists public.composites (
  code        text primary key,
  shell       text not null,
  thermal     text not null,
  moisture    text not null,
  tpp         numeric,
  ret         numeric,
  thl         numeric,
  sort_order  integer not null default 0,
  updated_at  timestamptz not null default now()
);

create table if not exists public.licenses (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  email        text not null,
  full_name    text,
  company      text,
  expires_at   timestamptz,               -- null = no end date
  max_devices  integer not null default 2 check (max_devices between 1 and 10),
  active       boolean not null default true,
  is_admin     boolean not null default false,
  notes        text,
  created_at   timestamptz not null default now()
);
create unique index if not exists licenses_email_key on public.licenses (lower(email));

create table if not exists public.devices (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.licenses (user_id) on delete cascade,
  device_id   text not null,               -- random id the app keeps on each device
  label       text,                        -- e.g. "Chrome on Android"
  session_id  uuid,                        -- the sign-in session now using this device
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  revoked     boolean not null default false,
  revoked_at  timestamptz,
  revoked_by  text,                        -- 'limit' (another device signed in) or 'admin'
  unique (user_id, device_id)
);
create index if not exists devices_user_idx on public.devices (user_id);

-- ── Helper checks ──────────────────────────────────────────────────────────
-- Signed in with password AND authenticator code?
create or replace function public.mfa_verified() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;

-- License active and not past its end date?
create or replace function public.license_ok(p_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.licenses l
    where l.user_id = p_uid and l.active
      and (l.expires_at is null or l.expires_at > now())
  );
$$;

-- Admin, with MFA, on an active license?
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.mfa_verified() and exists (
    select 1 from public.licenses l
    where l.user_id = auth.uid() and l.active and l.is_admin
  );
$$;

-- Full access check used by the composites table.
create or replace function public.has_access() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.mfa_verified()
     and public.license_ok(auth.uid())
     and exists (
       select 1 from public.devices d
       where d.user_id = auth.uid() and not d.revoked
         and d.session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid
     );
$$;

-- ── Device check-in (the app calls this every time it opens online) ───────
create or replace function public.register_device(p_device_id text, p_label text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := auth.uid();
  v_sid     uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_lic     public.licenses%rowtype;
  v_dev     public.devices%rowtype;
  v_new     boolean := false;
  v_active  integer;
  v_kicked  text[] := '{}';
  v_label   text;
begin
  if v_uid is null or v_sid is null then
    return jsonb_build_object('ok', false, 'reason', 'signed_out');
  end if;
  if not public.mfa_verified() then
    return jsonb_build_object('ok', false, 'reason', 'mfa_required');
  end if;

  select * into v_lic from public.licenses where user_id = v_uid;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_license');
  end if;
  if not v_lic.active then
    return jsonb_build_object('ok', false, 'reason', 'inactive');
  end if;
  if v_lic.expires_at is not null and v_lic.expires_at <= now() then
    return jsonb_build_object('ok', false, 'reason', 'expired', 'expires_at', v_lic.expires_at);
  end if;
  if p_device_id is null or length(p_device_id) < 16 or length(p_device_id) > 100 then
    return jsonb_build_object('ok', false, 'reason', 'bad_device');
  end if;

  select * into v_dev from public.devices
   where user_id = v_uid and device_id = p_device_id
   for update;

  if found then
    -- This device was signed out (by the limit or by the admin) during this same sign-in.
    -- It has to sign in again with password and authenticator code to come back.
    if v_dev.revoked and v_dev.session_id is not distinct from v_sid then
      return jsonb_build_object('ok', false, 'reason', 'device_signed_out', 'by', v_dev.revoked_by);
    end if;
    v_new := v_dev.revoked;   -- coming back after being signed out counts as a new sign-in
    update public.devices
       set session_id = v_sid, last_seen = now(), revoked = false,
           revoked_at = null, revoked_by = null,
           label = coalesce(nullif(left(p_label, 120), ''), label)
     where id = v_dev.id;
  else
    insert into public.devices (user_id, device_id, label, session_id)
    values (v_uid, p_device_id, nullif(left(p_label, 120), ''), v_sid);
    v_new := true;
  end if;

  -- Enforce the device limit: sign out the least recently used other devices.
  select count(*) into v_active from public.devices where user_id = v_uid and not revoked;
  while v_active > v_lic.max_devices loop
    update public.devices
       set revoked = true, revoked_at = now(), revoked_by = 'limit'
     where id = (
       select id from public.devices
        where user_id = v_uid and not revoked and device_id <> p_device_id
        order by last_seen asc limit 1)
     returning coalesce(label, 'another device') into v_label;
    exit when v_label is null;
    v_kicked := v_kicked || v_label;
    v_active := v_active - 1;
    v_label := null;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'new_device', v_new,
    'signed_out_devices', to_jsonb(v_kicked),
    'expires_at', v_lic.expires_at,
    'is_admin', v_lic.is_admin,
    'full_name', v_lic.full_name
  );
end;
$$;

-- ── Row level security ────────────────────────────────────────────────────
alter table public.composites enable row level security;
alter table public.licenses   enable row level security;
alter table public.devices    enable row level security;

drop policy if exists "licensed users read composites" on public.composites;
create policy "licensed users read composites" on public.composites
  for select to authenticated using (public.has_access());

drop policy if exists "admin manages composites" on public.composites;
create policy "admin manages composites" on public.composites
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "read own license or admin" on public.licenses;
create policy "read own license or admin" on public.licenses
  for select to authenticated using (user_id = auth.uid() or public.is_admin());

drop policy if exists "admin updates licenses" on public.licenses;
create policy "admin updates licenses" on public.licenses
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "read own devices or admin" on public.devices;
create policy "read own devices or admin" on public.devices
  for select to authenticated using (user_id = auth.uid() or public.is_admin());

drop policy if exists "admin updates devices" on public.devices;
create policy "admin updates devices" on public.devices
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- Nothing here is for signed-out visitors.
revoke all on public.composites, public.licenses, public.devices from anon;
revoke execute on function public.register_device(text, text) from anon, public;
grant  execute on function public.register_device(text, text) to authenticated;
grant  select on public.composites, public.licenses, public.devices to authenticated;
grant  update on public.licenses, public.devices to authenticated;
grant  insert, update, delete on public.composites to authenticated;

-- Admin: an admin can't remove their own admin rights or deactivate themselves by mistake.
create or replace function public.protect_self_admin() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.user_id = auth.uid() and (not new.is_admin or not new.active) and old.is_admin then
    raise exception 'You cannot remove your own admin access';
  end if;
  return new;
end;
$$;
drop trigger if exists licenses_protect_self_admin on public.licenses;
create trigger licenses_protect_self_admin before update on public.licenses
  for each row execute function public.protect_self_admin();
