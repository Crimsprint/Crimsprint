-- Session 1. Empty pilot allowlist at installation. Only the database operator
-- provisions access. Removing access stops new activations, classes and joins.
begin;
create schema class_private;
revoke all on schema class_private from public, anon, authenticated;

create table class_private.class_pilot (
  profile_id uuid primary key references public.profiles(id) on delete cascade
);
create table class_private.teacher_roles (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  self_attested boolean not null check (self_attested),
  activated_at timestamptz not null default clock_timestamp()
);
create table class_private.class_age_eligibility (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  eligible boolean not null,
  policy_version integer not null,
  decided_at timestamptz not null default clock_timestamp()
);
create table class_private.classes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references class_private.teacher_roles(profile_id) on delete cascade,
  title text not null check (length(title) between 1 and 100 and title = btrim(title) and title !~ '[[:cntrl:]]'),
  timezone text not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  archived_at timestamptz
);
create index classes_owner_idx on class_private.classes(owner_id, id);
create table class_private.class_invites (
  class_id uuid primary key references class_private.classes(id) on delete cascade,
  -- Canonical uppercase makes the unique constraint case-insensitive for all accepted codes.
  code text collate "C" not null unique check (code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  issued_at timestamptz not null default clock_timestamp()
);
create table class_private.class_members (
  class_id uuid not null references class_private.classes(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  roster_id uuid not null unique default gen_random_uuid(),
  alias text not null check (length(alias) between 1 and 40 and alias = btrim(alias) and alias !~ '[@[:cntrl:]]'),
  joined_at timestamptz not null default clock_timestamp(),
  primary key (class_id, student_id)
);
create unique index class_members_alias_idx on class_private.class_members(class_id, lower(alias));
create index class_members_student_idx on class_private.class_members(student_id, class_id);
create table class_private.class_join_limits (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  bucket timestamptz not null,
  failures smallint not null check (failures between 1 and 5),
  primary key (profile_id, bucket)
);
create index class_join_limits_expiry_idx on class_private.class_join_limits(bucket);

alter table class_private.class_pilot enable row level security;
alter table class_private.teacher_roles enable row level security;
alter table class_private.class_age_eligibility enable row level security;
alter table class_private.classes enable row level security;
alter table class_private.class_invites enable row level security;
alter table class_private.class_members enable row level security;
alter table class_private.class_join_limits enable row level security;
revoke all on all tables in schema class_private from public, anon, authenticated;

-- Only the account-status check touches auth.users. No Auth data is projected.
create function class_private.actor() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := auth.uid();
begin
  if not exists (select 1 from auth.users a join public.profiles p on p.id = a.id
      where a.id = u and not a.is_anonymous and a.email_confirmed_at is not null and a.deleted_at is null) then
    raise exception 'confirmed account required';
  end if;
  return u;
end $$;

-- Account lock comes before class locks. Serializes mode changes with creation,
-- and all guesses (including concurrent ones against different codes) per account.
create function class_private.lock_account(u uuid, require_pilot boolean) returns void
language plpgsql set search_path = '' as $$
begin
  perform 1 from public.profiles where id = u for update;
  if not found or (require_pilot and not exists
      (select 1 from class_private.class_pilot where profile_id = u)) then
    raise exception 'classes unavailable';
  end if;
end $$;

create function public.get_teacher_mode() returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := class_private.actor();
begin
  return exists (select 1 from class_private.teacher_roles where profile_id = u);
end $$;

create function public.set_teacher_mode(p_enabled boolean, p_self_attested boolean default false) returns boolean
language plpgsql security definer set search_path = '' as $$
declare u uuid := class_private.actor();
begin
  perform class_private.lock_account(u, p_enabled);
  if p_enabled is null then raise exception 'mode required'; end if;
  if p_enabled then
    if p_self_attested is not true then raise exception 'self-attestation required'; end if;
    insert into class_private.teacher_roles(profile_id, self_attested) values (u, true) on conflict do nothing;
  else
    if exists (select 1 from class_private.classes where owner_id = u) then
      raise exception 'delete owned classes first';
    end if;
    delete from class_private.teacher_roles where profile_id = u;
  end if;
  return p_enabled;
end $$;

create function public.get_class_eligibility() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := class_private.actor();
begin
  return (select jsonb_build_object('eligible', eligible, 'policy_version', policy_version, 'decided_at', decided_at)
    from class_private.class_age_eligibility where profile_id = u);
end $$;

create function public.record_class_eligibility(p_is_13_or_older boolean, p_policy_version integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := class_private.actor();
begin
  perform class_private.lock_account(u, true);
  if p_is_13_or_older is null or p_policy_version is distinct from 1 then raise exception 'current age decision required'; end if;
  insert into class_private.class_age_eligibility(profile_id, eligible, policy_version)
    values (u, p_is_13_or_older, p_policy_version) on conflict do nothing;
  if not exists (select 1 from class_private.class_age_eligibility where profile_id = u
      and eligible = p_is_13_or_older and policy_version = p_policy_version) then
    raise exception 'eligibility decision requires review';
  end if;
  return public.get_class_eligibility();
end $$;

create function class_private.lock_owned(u uuid, cid uuid, active_only boolean) returns void
language plpgsql set search_path = '' as $$
begin
  perform 1 from class_private.classes where id = cid and owner_id = u and (not active_only or archived_at is null) for update;
  if not found then raise exception 'class unavailable'; end if;
end $$;

-- Caller holds the class lock (or has just created it). Six independent random
-- bytes before the UUIDv4 version bits each select one of exactly 32 symbols.
create function class_private.issue_code(cid uuid) returns text
language plpgsql set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  entropy bytea;
  candidate text;
  previous text;
begin
  select code into previous from class_private.class_invites where class_id = cid;
  loop
    entropy := uuid_send(gen_random_uuid());
    select string_agg(substr(alphabet, 1 + (get_byte(entropy, i) % 32), 1), '' order by i)
      into candidate from generate_series(0, 5) i;
    if candidate is distinct from previous then
      begin
        insert into class_private.class_invites(class_id, code) values (cid, candidate)
          on conflict (class_id) do update set code = excluded.code, issued_at = excluded.issued_at;
        return candidate;
      exception when unique_violation then null; -- another class owns this code
      end;
    end if;
  end loop;
end $$;

create function class_private.class_title(input text) returns text
language plpgsql immutable set search_path = '' as $$
declare title text := btrim(input);
begin
  if title is null or length(title) not between 1 and 100 or title ~ '[[:cntrl:]]' then
    raise exception 'invalid class title';
  end if;
  return title;
end $$;

create function public.create_class(p_title text, p_timezone text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare u uuid := class_private.actor(); zone_name text; cid uuid;
begin
  perform class_private.lock_account(u, true);
  if not exists (select 1 from class_private.teacher_roles where profile_id = u) then raise exception 'teacher mode required'; end if;
  select coalesce(p_timezone, timezone) into zone_name from public.profiles where id = u;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = zone_name) then raise exception 'unknown timezone'; end if;
  insert into class_private.classes(owner_id, title, timezone) values (u, class_private.class_title(p_title), zone_name) returning id into cid;
  perform class_private.issue_code(cid);
  return cid;
end $$;

create function public.list_classes(p_after uuid default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := class_private.actor();
begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'invalid page size'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(page) order by id), '[]'::jsonb) from (
    select c.id, c.title, c.timezone, c.archived_at, case when c.owner_id = u then 'owner' else 'student' end as role
    from class_private.classes c left join class_private.class_members m on m.class_id = c.id and m.student_id = u
    where (c.owner_id = u or m.student_id = u) and (p_after is null or c.id > p_after)
    order by c.id limit p_limit
  ) page);
end $$;

create function public.get_class(p_class_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := class_private.actor(); result jsonb;
begin
  select jsonb_build_object('id', c.id, 'title', c.title, 'timezone', c.timezone, 'archived_at', c.archived_at)
    || case when c.owner_id = u then jsonb_build_object('role', 'owner', 'code',
      (select i.code from class_private.class_invites i where i.class_id = c.id), 'roster',
      (select coalesce(jsonb_agg(jsonb_build_object('roster_id', r.roster_id, 'alias', r.alias, 'joined_at', r.joined_at)
        order by r.joined_at, r.roster_id), '[]'::jsonb) from class_private.class_members r where r.class_id = c.id))
    else jsonb_build_object('role', 'student', 'membership',
      jsonb_build_object('roster_id', m.roster_id, 'alias', m.alias, 'joined_at', m.joined_at)) end
    into result from class_private.classes c
    left join class_private.class_members m on m.class_id = c.id and m.student_id = u
    where c.id = p_class_id and (c.owner_id = u or m.student_id = u);
  if result is null then raise exception 'class unavailable'; end if;
  return result;
end $$;

create function public.rename_class(p_class_id uuid, p_title text) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid := class_private.actor();
begin
  perform class_private.lock_owned(u, p_class_id, true);
  update class_private.classes set title = class_private.class_title(p_title), updated_at = clock_timestamp() where id = p_class_id and owner_id = u;
end $$;

create function public.rotate_class_code(p_class_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare u uuid := class_private.actor();
begin
  perform class_private.lock_owned(u, p_class_id, true);
  return class_private.issue_code(p_class_id);
end $$;

create function public.archive_class(p_class_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid := class_private.actor();
begin
  perform class_private.lock_owned(u, p_class_id, false);
  update class_private.classes set archived_at = clock_timestamp(), updated_at = clock_timestamp()
    where id = p_class_id and owner_id = u and archived_at is null;
  delete from class_private.class_invites where class_id = p_class_id;
end $$;

-- Class and enrollment deletion are the shared cascade paths for explicit
-- deletion and profile/Auth deletion. Later engine purge hooks belong on these rows.
create function public.delete_class(p_class_id uuid, p_confirm boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid := class_private.actor();
begin
  perform class_private.lock_owned(u, p_class_id, false);
  if p_confirm is not true then raise exception 'deletion confirmation required'; end if;
  delete from class_private.classes where id = p_class_id and owner_id = u;
end $$;

create function class_private.prune_join_limits() returns void
language sql set search_path = '' as $$
  delete from class_private.class_join_limits where bucket <= clock_timestamp() - interval '23 hours';
$$;

-- Counters stop affecting admission at the next bucket boundary. In installations
-- with pg_cron, also physically expire idle accounts' counters within a day.
do $$
begin
  if exists (select 1 from pg_catalog.pg_extension where extname = 'pg_cron') then
    perform cron.schedule('classes-prune-join-limits', '*/15 * * * *', 'select class_private.prune_join_limits()');
  end if;
end $$;

create function public.join_class(p_code text, p_alias text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := class_private.actor();
  unavailable constant jsonb := '{"ok":false,"error":"code_unavailable"}';
  cid uuid;
  slot timestamptz;
  code_input text;
  base_alias text;
  chosen_alias text;
  suffix integer := 1;
  member class_private.class_members%rowtype;
begin
  perform class_private.lock_account(u, true);
  if not exists (select 1 from class_private.class_age_eligibility where profile_id = u and eligible and policy_version = 1) then
    raise exception 'age eligibility required';
  end if;
  perform class_private.prune_join_limits();
  slot := date_bin(interval '15 minutes', clock_timestamp(), timestamptz '2000-01-01 00:00:00+00');
  if exists (select 1 from class_private.class_join_limits where profile_id = u and bucket = slot and failures >= 5) then
    return unavailable;
  end if;
  if octet_length(p_code) <= 32 then code_input := upper(btrim(p_code) collate "C"); end if;
  select i.class_id into cid from class_private.class_invites i where i.code = code_input;
  if found then
    perform 1 from class_private.classes where id = cid and archived_at is null and owner_id <> u for update;
    -- A rotation or archive may have committed while this call waited for the class.
    if found and exists (select 1 from class_private.class_invites where class_id = cid and code = code_input) then
      select * into member from class_private.class_members where class_id = cid and student_id = u;
      if not found and (select count(*) from class_private.class_members where class_id = cid) < 40 then
        base_alias := nullif(btrim(p_alias), '');
        if base_alias is null then base_alias := 'Learner ' || substr(gen_random_uuid()::text, 1, 6); end if;
        if length(base_alias) > 32 or base_alias ~ '[@[:cntrl:]]' then raise exception 'invalid class nickname'; end if;
        chosen_alias := base_alias;
        while exists (select 1 from class_private.class_members where class_id = cid and lower(alias) = lower(chosen_alias)) loop
          suffix := suffix + 1;
          chosen_alias := base_alias || ' ' || suffix::text;
        end loop;
        insert into class_private.class_members(class_id, student_id, alias) values (cid, u, chosen_alias) returning * into member;
      end if;
      if member.roster_id is not null then
        return jsonb_build_object('ok', true, 'class_id', cid, 'roster_id', member.roster_id, 'alias', member.alias, 'joined_at', member.joined_at);
      end if;
    end if;
  end if;
  -- A normal return commits failed guesses through the Data API; raising would undo the counter.
  insert into class_private.class_join_limits(profile_id, bucket, failures) values (u, slot, 1)
    on conflict (profile_id, bucket) do update set failures = class_private.class_join_limits.failures + 1;
  return unavailable;
end $$;

create function public.leave_class(p_class_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid := class_private.actor();
begin
  perform class_private.lock_account(u, false);
  perform 1 from class_private.classes c where c.id = p_class_id
    and exists (select 1 from class_private.class_members m where m.class_id = c.id and m.student_id = u) for update;
  delete from class_private.class_members where class_id = p_class_id and student_id = u;
  if not found then raise exception 'class unavailable'; end if;
end $$;

create function public.remove_class_student(p_class_id uuid, p_roster_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid := class_private.actor();
begin
  perform class_private.lock_owned(u, p_class_id, false);
  delete from class_private.class_members where class_id = p_class_id and roster_id = p_roster_id;
  if not found then raise exception 'class unavailable'; end if;
end $$;

revoke execute on all functions in schema class_private from public, anon, authenticated;
revoke execute on function public.get_teacher_mode(), public.set_teacher_mode(boolean, boolean),
  public.get_class_eligibility(), public.record_class_eligibility(boolean, integer),
  public.create_class(text, text), public.list_classes(uuid, integer), public.get_class(uuid),
  public.rename_class(uuid, text), public.rotate_class_code(uuid), public.archive_class(uuid),
  public.delete_class(uuid, boolean), public.join_class(text, text), public.leave_class(uuid),
  public.remove_class_student(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.get_teacher_mode(), public.set_teacher_mode(boolean, boolean),
  public.get_class_eligibility(), public.record_class_eligibility(boolean, integer),
  public.create_class(text, text), public.list_classes(uuid, integer), public.get_class(uuid),
  public.rename_class(uuid, text), public.rotate_class_code(uuid), public.archive_class(uuid),
  public.delete_class(uuid, boolean), public.join_class(text, text), public.leave_class(uuid),
  public.remove_class_student(uuid, uuid)
  to authenticated;
commit;
