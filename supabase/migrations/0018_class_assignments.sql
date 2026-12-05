-- Session 3. Assignment definitions: drafts, publish, withdraw and scheduling in the class time zone.
-- No attempts yet (Session 4), so nothing here delivers questions or touches sessions, mocks or rewards.
-- Adds one private table and new functions; no existing function or table changes.
begin;

create table class_private.class_assignments (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references class_private.classes(id) on delete cascade,
  title text not null check (length(title) between 1 and 100 and title = btrim(title) and title !~ '[[:cntrl:]]'),
  -- Plain text. Newlines and tabs are allowed; other control characters are not.
  instructions text check (instructions is null or (length(instructions) between 1 and 2000
    and instructions !~ '[\x01-\x08\x0b-\x1f\x7f]')),
  work_type text not null default 'homework' check (work_type in ('homework', 'classwork')),
  exam text not null default 'sat' check (exam in ('sat', 'psat')),
  kind text not null default 'practice' check (kind in ('practice', 'module')),
  -- Practice: sorted distinct [{"skill_id", "tier"}] pairs and a question count. Module: one section.
  practice_pairs jsonb check (practice_pairs is null or (jsonb_typeof(practice_pairs) = 'array'
    and jsonb_array_length(practice_pairs) between 1 and 30)),
  question_count smallint check (question_count between 1 and 30),
  module_section text check (module_section in ('rw', 'math')),
  opens_at timestamptz,
  due_at timestamptz,
  allow_late boolean not null default false,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  published_at timestamptz,
  withdrawn_at timestamptz,
  check (kind = 'practice' or (practice_pairs is null and question_count is null)),
  check (kind = 'module' or module_section is null),
  check (practice_pairs is null or question_count is null or question_count >= jsonb_array_length(practice_pairs)),
  check (opens_at is null or due_at is null or due_at > opens_at),
  check (withdrawn_at is null or published_at is not null),
  check (published_at is null or (opens_at is not null and due_at is not null and case kind
    when 'practice' then practice_pairs is not null and question_count is not null else module_section is not null end))
);
create index class_assignments_schedule_idx on class_private.class_assignments(class_id, due_at, id);
alter table class_private.class_assignments enable row level security;
revoke all on class_private.class_assignments from public, anon, authenticated;

-- Every instant within three hours whose wall-clock reading in the zone equals `wall`.
-- One match is normal, none is a spring-forward gap, two is a fall-back overlap.
create function class_private.local_matches(wall timestamp, zone text) returns timestamptz[]
language sql stable set search_path = '' as $$
  select coalesce(array_agg(t order by t), '{}') from (
    select distinct (wall at time zone zone) + make_interval(mins => k * 15) t from generate_series(-12, 12) k
  ) c where (t at time zone zone) = wall
$$;

-- "YYYY-MM-DDTHH:MI" in the class zone → instant. An overlap needs an explicit 'earlier' or 'later'.
create function class_private.local_instant(p_local text, zone text, p_fold text) returns timestamptz
language plpgsql stable set search_path = '' as $$
declare wall timestamp; matches timestamptz[];
begin
  if p_local is null then return null; end if;
  if p_local !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$' then raise exception 'invalid schedule time'; end if;
  begin wall := p_local::timestamp;
  exception when others then raise exception 'invalid schedule time';
  end;
  if wall < timestamp '2020-01-01' or wall >= timestamp '2100-01-01' then raise exception 'invalid schedule time'; end if;
  matches := class_private.local_matches(wall, zone);
  if cardinality(matches) = 0 then raise exception 'schedule time does not exist in the class time zone'; end if;
  if cardinality(matches) = 1 then return matches[1]; end if;
  if p_fold = 'earlier' then return matches[1]; end if;
  if p_fold = 'later' then return matches[cardinality(matches)]; end if;
  raise exception 'ambiguous schedule time';
end $$;

-- The fold an instant needs to round-trip through its wall time, or null when the wall time is unambiguous.
create function class_private.local_fold(t timestamptz, zone text) returns text
language sql stable set search_path = '' as $$
  select case when cardinality(m) < 2 then null when t = m[1] then 'earlier' else 'later' end
  from (select class_private.local_matches(t at time zone zone, zone) m) x
$$;

-- Standalone module slots per domain, matching mock_assemble / mock_assemble_v2.
create function class_private.module_plan(section text) returns jsonb
language sql immutable set search_path = '' as $$
  select case section
    when 'rw' then '[{"domain_id":"rw.cs","slots":8},{"domain_id":"rw.ii","slots":7},{"domain_id":"rw.sec","slots":7},{"domain_id":"rw.eoi","slots":5}]'::jsonb
    when 'math' then '[{"domain_id":"math.alg","slots":8},{"domain_id":"math.adv","slots":8},{"domain_id":"math.psda","slots":3},{"domain_id":"math.geo","slots":3}]'::jsonb
  end
$$;

-- Validates a draft payload into a row (id, class and lifecycle columns left for the caller).
-- Drafts may be incomplete; whatever is present must be valid.
create function class_private.parse_assignment(d jsonb, zone text) returns class_private.class_assignments
language plpgsql stable set search_path = '' as $$
declare
  a class_private.class_assignments;
  allowed constant text[] := array['title', 'instructions', 'work_type', 'exam', 'kind', 'skills', 'question_count',
    'section', 'opens_local', 'opens_fold', 'due_local', 'due_fold', 'allow_late'];
  p jsonb;
  n integer;
begin
  if d is null or jsonb_typeof(d) <> 'object' or octet_length(d::text) > 8000 then raise exception 'invalid assignment'; end if;
  if exists (select 1 from jsonb_object_keys(d) k where k <> all (allowed)) then raise exception 'invalid assignment'; end if;
  if exists (select 1 from jsonb_each(d) e where e.key <> 'skills' and e.key <> 'question_count' and e.key <> 'allow_late'
      and jsonb_typeof(e.value) not in ('string', 'null')) then raise exception 'invalid assignment'; end if;

  a.title := btrim(d->>'title');
  if a.title is null or length(a.title) not between 1 and 100 or a.title ~ '[[:cntrl:]]' then
    raise exception 'invalid assignment title';
  end if;
  a.instructions := nullif(btrim(replace(d->>'instructions', E'\r\n', E'\n')), '');
  if length(a.instructions) > 2000 or a.instructions ~ '[\x01-\x08\x0b-\x1f\x7f]' then
    raise exception 'invalid assignment instructions';
  end if;
  a.work_type := coalesce(d->>'work_type', 'homework');
  a.exam := coalesce(d->>'exam', 'sat');
  a.kind := coalesce(d->>'kind', 'practice');
  if a.work_type not in ('homework', 'classwork') or a.exam not in ('sat', 'psat') or a.kind not in ('practice', 'module') then
    raise exception 'invalid assignment';
  end if;
  if jsonb_typeof(d->'allow_late') not in ('boolean', 'null') then raise exception 'invalid assignment'; end if;
  a.allow_late := coalesce((d->>'allow_late')::boolean, false);

  if a.kind = 'practice' then
    if d ? 'section' and d->'section' <> 'null' then raise exception 'invalid assignment'; end if;
    if d->'skills' is not null and d->'skills' <> 'null' then
      if jsonb_typeof(d->'skills') <> 'array' or jsonb_array_length(d->'skills') not between 1 and 30 then
        raise exception 'choose 1 to 30 skill levels';
      end if;
      for p in select * from jsonb_array_elements(d->'skills') loop
        if jsonb_typeof(p) <> 'object' or (select count(*) from jsonb_object_keys(p)) <> 2
            or jsonb_typeof(p->'skill_id') <> 'string' or coalesce(p->>'tier', '') not in ('easy', 'medium', 'hard')
            or not exists (select 1 from public.skills s where s.id = p->>'skill_id') then
          raise exception 'invalid skill choice';
        end if;
      end loop;
      select jsonb_agg(jsonb_build_object('skill_id', s, 'tier', t)
          order by s, array_position(array['easy', 'medium', 'hard'], t)), count(*)
        into a.practice_pairs, n
        from (select distinct x->>'skill_id' s, x->>'tier' t from jsonb_array_elements(d->'skills') x) y;
      if n <> jsonb_array_length(d->'skills') then raise exception 'each skill level can be chosen once'; end if;
    end if;
    if d->'question_count' is not null and d->'question_count' <> 'null' then
      if jsonb_typeof(d->'question_count') <> 'number' or (d->>'question_count') !~ '^\d{1,2}$'
          or (d->>'question_count')::integer not between 1 and 30 then
        raise exception 'choose 1 to 30 questions';
      end if;
      a.question_count := (d->>'question_count')::smallint;
      if a.question_count < jsonb_array_length(a.practice_pairs) then
        raise exception 'choose at least one question per skill level';
      end if;
    end if;
  else
    if (d ? 'skills' and d->'skills' <> 'null') or (d ? 'question_count' and d->'question_count' <> 'null') then
      raise exception 'invalid assignment';
    end if;
    a.module_section := d->>'section';
    if a.module_section not in ('rw', 'math') then raise exception 'invalid assignment'; end if;
  end if;

  a.opens_at := class_private.local_instant(nullif(d->>'opens_local', ''), zone, d->>'opens_fold');
  a.due_at := class_private.local_instant(nullif(d->>'due_local', ''), zone, d->>'due_fold');
  if a.due_at <= a.opens_at then raise exception 'due time must be after the open time'; end if;
  return a;
end $$;

-- The reason a published bank can't fill this assignment, or null when it can.
create function class_private.assignment_shortfall(a class_private.class_assignments) returns text
language plpgsql stable set search_path = '' as $$
declare missing boolean; total bigint; short text;
begin
  if a.kind = 'practice' then
    select bool_or(n = 0), coalesce(sum(n), 0) into missing, total from (
      select (select count(*) from public.items i where i.skill_id = p->>'skill_id' and i.tier = p->>'tier' and i.status = 'published') n
      from jsonb_array_elements(a.practice_pairs) p) x;
    if missing then return 'a chosen skill level has no published questions'; end if;
    if total < a.question_count then return 'not enough published questions for the chosen skill levels'; end if;
  else
    select string_agg(p->>'domain_id', ', ') into short from jsonb_array_elements(class_private.module_plan(a.module_section)) p
    where (select count(*) from public.items i join public.skills s on s.id = i.skill_id
      where s.domain_id = p->>'domain_id' and i.status = 'published') < (p->>'slots')::integer;
    if short is not null then return 'not enough published questions for a full module'; end if;
  end if;
  return null;
end $$;

create function class_private.assignment_state(a class_private.class_assignments, archived_at timestamptz) returns text
language sql stable set search_path = '' as $$
  select case
    when a.published_at is null then 'draft'
    when a.withdrawn_at is not null then 'withdrawn'
    when archived_at is not null then 'archived'
    when now() < a.opens_at then 'scheduled'
    when now() <= a.due_at then 'open'
    when a.allow_late then 'late'
    else 'closed' end
$$;

-- Explicit field list. Owners also get the wall-clock fields needed to edit a draft.
create function class_private.assignment_json(a class_private.class_assignments, zone text, archived_at timestamptz, for_owner boolean)
returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', a.id, 'class_id', a.class_id, 'title', a.title, 'instructions', a.instructions, 'work_type', a.work_type,
    'exam', a.exam, 'kind', a.kind, 'question_count', a.question_count, 'section', a.module_section,
    'skills', (select jsonb_agg(jsonb_build_object('skill_id', s.id, 'name', s.name, 'section', s.section, 'tier', p->>'tier') order by ord)
      from jsonb_array_elements(a.practice_pairs) with ordinality e(p, ord) join public.skills s on s.id = p->>'skill_id'),
    'opens_at', a.opens_at, 'due_at', a.due_at, 'allow_late', a.allow_late, 'timezone', zone,
    'published_at', a.published_at, 'withdrawn_at', a.withdrawn_at,
    'state', class_private.assignment_state(a, archived_at))
  || case when for_owner then jsonb_build_object(
    'updated_at', a.updated_at,
    'opens_local', to_char(a.opens_at at time zone zone, 'YYYY-MM-DD"T"HH24:MI'),
    'opens_fold', class_private.local_fold(a.opens_at, zone),
    'due_local', to_char(a.due_at at time zone zone, 'YYYY-MM-DD"T"HH24:MI'),
    'due_fold', class_private.local_fold(a.due_at, zone)) else '{}'::jsonb end
$$;

-- An enrollment sees published work it was eligible for: joined by the earliest of archive,
-- withdrawal and, for late-disabled work, the due time.
create function class_private.member_eligible(a class_private.class_assignments, archived_at timestamptz, joined_at timestamptz)
returns boolean
language sql stable set search_path = '' as $$
  select a.published_at is not null
    and joined_at <= coalesce(least(archived_at, a.withdrawn_at, case when not a.allow_late then a.due_at end), 'infinity')
$$;

-- Locks account → class → assignment and returns the assignment owned by the caller.
create function class_private.lock_owned_assignment(u uuid, aid uuid, active_only boolean)
returns class_private.class_assignments
language plpgsql set search_path = '' as $$
declare cid uuid; a class_private.class_assignments;
begin
  perform class_private.lock_account(u, true);
  select x.class_id into cid from class_private.class_assignments x join class_private.classes c on c.id = x.class_id
    where x.id = aid and c.owner_id = u;
  if not found then raise exception 'assignment unavailable'; end if;
  perform class_private.lock_owned(u, cid, active_only);
  select * into a from class_private.class_assignments where id = aid and class_id = cid for update;
  if not found then raise exception 'assignment unavailable'; end if;
  return a;
end $$;

create function public.get_assignment_options(p_class_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := class_private.actor();
begin
  if not exists (select 1 from class_private.classes where id = p_class_id and owner_id = u) then
    raise exception 'class unavailable';
  end if;
  return jsonb_build_object(
    'timezone', (select timezone from class_private.classes where id = p_class_id),
    'skills', (select jsonb_agg(jsonb_build_object('id', s.id, 'section', s.section, 'domain_id', s.domain_id,
        'domain_name', s.domain_name, 'name', s.name, 'counts', n.counts)
        order by s.section desc, s.domain_id, s.sort, s.id)
      from public.skills s cross join lateral (select jsonb_build_object(
          'easy', count(*) filter (where i.tier = 'easy'), 'medium', count(*) filter (where i.tier = 'medium'),
          'hard', count(*) filter (where i.tier = 'hard')) counts
        from public.items i where i.skill_id = s.id and i.status = 'published') n),
    'modules', (select jsonb_object_agg(section, jsonb_build_object(
        'slots', (select sum((p->>'slots')::integer) from jsonb_array_elements(class_private.module_plan(section)) p),
        'minutes', case section when 'rw' then 32 else 35 end,
        'ready', class_private.assignment_shortfall(row(null, null, 'x', null, 'homework', 'sat', 'module', null, null,
          section, null, null, false, null, null, null, null)::class_private.class_assignments) is null))
      from unnest(array['rw', 'math']) section));
end $$;

create function public.save_class_assignment_draft(p_class_id uuid, p_assignment_id uuid, p_draft jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare u uuid := class_private.actor(); zone text; a class_private.class_assignments; aid uuid;
begin
  perform class_private.lock_account(u, true);
  perform class_private.lock_owned(u, p_class_id, true);
  select timezone into zone from class_private.classes where id = p_class_id;
  a := class_private.parse_assignment(p_draft, zone);
  if p_assignment_id is null then
    if (select count(*) from class_private.class_assignments where class_id = p_class_id) >= 1000 then
      raise exception 'assignment limit reached';
    end if;
    insert into class_private.class_assignments(class_id, title, instructions, work_type, exam, kind, practice_pairs,
      question_count, module_section, opens_at, due_at, allow_late)
    values (p_class_id, a.title, a.instructions, a.work_type, a.exam, a.kind, a.practice_pairs,
      a.question_count, a.module_section, a.opens_at, a.due_at, a.allow_late)
    returning id into aid;
    return aid;
  end if;
  perform 1 from class_private.class_assignments where id = p_assignment_id and class_id = p_class_id for update;
  if not found then raise exception 'assignment unavailable'; end if;
  update class_private.class_assignments set title = a.title, instructions = a.instructions, work_type = a.work_type,
    exam = a.exam, kind = a.kind, practice_pairs = a.practice_pairs, question_count = a.question_count,
    module_section = a.module_section, opens_at = a.opens_at, due_at = a.due_at, allow_late = a.allow_late,
    updated_at = clock_timestamp()
  where id = p_assignment_id and class_id = p_class_id and published_at is null;
  if not found then raise exception 'published assignments cannot be edited'; end if;
  return p_assignment_id;
end $$;

create function public.delete_class_assignment_draft(p_assignment_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid := class_private.actor(); a class_private.class_assignments;
begin
  a := class_private.lock_owned_assignment(u, p_assignment_id, false);
  if a.published_at is not null then raise exception 'published assignments cannot be deleted; withdraw instead'; end if;
  delete from class_private.class_assignments where id = a.id;
end $$;

create function public.publish_class_assignment(p_assignment_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := class_private.actor(); a class_private.class_assignments; zone text; problem text;
begin
  a := class_private.lock_owned_assignment(u, p_assignment_id, true);
  if a.published_at is not null then raise exception 'assignment already published'; end if;
  if a.opens_at is null or a.due_at is null then raise exception 'set an open and due time'; end if;
  if a.kind = 'practice' and (a.practice_pairs is null or a.question_count is null) then
    raise exception 'choose skill levels and a question count';
  end if;
  if a.due_at <= clock_timestamp() then raise exception 'due time has passed'; end if;
  problem := class_private.assignment_shortfall(a);
  if problem is not null then raise exception '%', problem; end if;
  update class_private.class_assignments set published_at = clock_timestamp(), updated_at = clock_timestamp()
    where id = a.id returning * into a;
  select timezone into zone from class_private.classes where id = a.class_id;
  return class_private.assignment_json(a, zone, null, true);
end $$;

-- Stops further work. Definitions and (from Session 4) existing results stay.
create function public.withdraw_class_assignment(p_assignment_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid := class_private.actor(); a class_private.class_assignments;
begin
  a := class_private.lock_owned_assignment(u, p_assignment_id, true);
  if a.published_at is null then raise exception 'only published assignments can be withdrawn'; end if;
  if a.withdrawn_at is not null then return; end if;
  update class_private.class_assignments set withdrawn_at = clock_timestamp(), updated_at = clock_timestamp() where id = a.id;
end $$;

-- Owner: drafts and published work. Student: published work their enrollment is eligible for.
-- Ordered by due time (undated drafts last) with the ID as a stable keyset tie-breaker.
create function public.list_class_assignments(p_class_id uuid, p_after uuid default null, p_limit integer default 50)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := class_private.actor(); c class_private.classes; joined timestamptz; after_key timestamptz;
begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'invalid page size'; end if;
  select * into c from class_private.classes where id = p_class_id;
  select m.joined_at into joined from class_private.class_members m where m.class_id = p_class_id and m.student_id = u;
  if c.id is null or (c.owner_id <> u and joined is null) then raise exception 'class unavailable'; end if;
  if p_after is not null then
    select coalesce(due_at, 'infinity') into after_key from class_private.class_assignments where id = p_after and class_id = c.id;
    if not found then raise exception 'invalid cursor'; end if;
  end if;
  return (select coalesce(jsonb_agg(class_private.assignment_json(a, c.timezone, c.archived_at, c.owner_id = u)
      order by coalesce(a.due_at, 'infinity'), a.id), '[]'::jsonb)
    from (select x.* from class_private.class_assignments x
      where x.class_id = c.id and (c.owner_id = u or class_private.member_eligible(x, c.archived_at, joined))
        and (p_after is null or (coalesce(x.due_at, 'infinity'), x.id) > (after_key, p_after))
      order by coalesce(x.due_at, 'infinity'), x.id limit p_limit) a);
end $$;

create function public.get_class_assignment(p_assignment_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := class_private.actor(); result jsonb;
begin
  select class_private.assignment_json(a, c.timezone, c.archived_at, c.owner_id = u)
      || jsonb_build_object('class_title', c.title, 'role', case when c.owner_id = u then 'owner' else 'student' end)
    into result
  from class_private.class_assignments a join class_private.classes c on c.id = a.class_id
  left join class_private.class_members m on m.class_id = c.id and m.student_id = u
  where a.id = p_assignment_id
    and (c.owner_id = u or (m.student_id = u and class_private.member_eligible(a, c.archived_at, m.joined_at)));
  if result is null then raise exception 'assignment unavailable'; end if;
  return result;
end $$;

revoke execute on all functions in schema class_private from public, anon, authenticated;
revoke execute on function public.get_assignment_options(uuid), public.save_class_assignment_draft(uuid, uuid, jsonb),
  public.delete_class_assignment_draft(uuid), public.publish_class_assignment(uuid), public.withdraw_class_assignment(uuid),
  public.list_class_assignments(uuid, uuid, integer), public.get_class_assignment(uuid)
  from public, anon, authenticated;
grant execute on function public.get_assignment_options(uuid), public.save_class_assignment_draft(uuid, uuid, jsonb),
  public.delete_class_assignment_draft(uuid), public.publish_class_assignment(uuid), public.withdraw_class_assignment(uuid),
  public.list_class_assignments(uuid, uuid, integer), public.get_class_assignment(uuid)
  to authenticated;
commit;
