-- Session 4. Students start, resume and finish assigned skill practice through the existing practice player.
-- One attempt per student per assignment, backed by one ordinary `sessions` row in a new 'assignment' mode.
-- The engine functions (next_item, submit_answer, complete_session) are unchanged: an assignment session has
-- no mistake budget and no reasks, and its `deadline` carries the hard cutoff when late work is not accepted.
-- Timed modules start in Session 5. Adds a table, triggers and functions; widens one check constraint.
begin;

alter table public.sessions drop constraint sessions_mode_check;
alter table public.sessions add constraint sessions_mode_check
  check (mode in ('lesson', 'diagnostic', 'review', 'testout', 'weak', 'unit_practice', 'unit_test', 'drill', 'mistakes', 'assignment'));

create table class_private.class_attempts (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references class_private.classes(id) on delete cascade,
  assignment_id uuid not null references class_private.class_assignments(id) on delete cascade,
  roster_id uuid not null references class_private.class_members(roster_id) on delete cascade,
  session_id uuid unique references public.sessions(id) on delete set null,
  -- The skill of each queued question when the attempt started, so later catalog edits can't move totals.
  slot_skills text[] not null,
  started_at timestamptz not null default clock_timestamp(),
  unique (assignment_id, roster_id)
);
create index class_attempts_class_idx on class_private.class_attempts(class_id, assignment_id, roster_id);
create index class_attempts_roster_idx on class_private.class_attempts(roster_id);
alter table class_private.class_attempts enable row level security;
revoke all on class_private.class_attempts from public, anon, authenticated;

-- Leaving, removal, class deletion and account deletion remove the attempt; take its practice answers with it.
create function class_private.purge_attempt_engine() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.session_id is not null then delete from public.sessions where id = old.session_id; end if;
  return old;
end $$;
create trigger purge_attempt_engine after delete on class_private.class_attempts
  for each row execute function class_private.purge_attempt_engine();

-- Withdrawal and archive stop further answers at once: the engine refuses work past a session's deadline
-- (submit_answer allows 5 seconds of network grace, so the deadline is set just beyond it).
create function class_private.close_assignment_sessions() returns trigger
language plpgsql set search_path = '' as $$
begin
  update public.sessions s set deadline = least(coalesce(s.deadline, 'infinity'), now() - interval '6 seconds')
  from class_private.class_attempts t
  where t.session_id = s.id and s.status = 'active'
    and (case tg_table_name when 'class_assignments' then t.assignment_id else t.class_id end) = new.id;
  return new;
end $$;
create trigger close_withdrawn_sessions after update of withdrawn_at on class_private.class_assignments
  for each row when (new.withdrawn_at is not null and old.withdrawn_at is null)
  execute function class_private.close_assignment_sessions();
create trigger close_archived_sessions after update of archived_at on class_private.classes
  for each row when (new.archived_at is not null and old.archived_at is null)
  execute function class_private.close_assignment_sessions();

-- Round-robin over the chosen skill levels, shuffled within each level; exactly question_count distinct items or null.
create function class_private.build_assigned_queue(a class_private.class_assignments) returns uuid[]
language sql volatile set search_path = '' as $$
  select case when count(*) = a.question_count then array_agg(id order by rn, ord) end from (
    select c.id, c.rn, c.ord from (
      select i.id, p.ord, row_number() over (partition by p.ord order by random()) rn
      from jsonb_array_elements(a.practice_pairs) with ordinality p(pair, ord)
      join public.items i on i.skill_id = p.pair->>'skill_id' and i.tier = p.pair->>'tier' and i.status = 'published'
    ) c order by c.rn, c.ord limit a.question_count
  ) x
$$;

-- not_started, in_progress, done (all answered by the due time), late (all answered after it) or closed
-- (stopped by the deadline, withdrawal or archive). Finishing is the time of the last accepted answer.
create function class_private.attempt_json(a class_private.class_assignments, archived_at timestamptz, t class_private.class_attempts)
returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'status', case
      when t.id is null then case when a.withdrawn_at is not null or archived_at is not null then 'closed' else 'not_started' end
      when x.finished_at is not null then case when x.finished_at <= a.due_at then 'done' else 'late' end
      when a.withdrawn_at is not null or archived_at is not null or s.id is null then 'closed'
      when not a.allow_late and now() > a.due_at then 'closed'
      else 'in_progress' end,
    'started_at', t.started_at, 'finished_at', x.finished_at,
    'answered', coalesce(s.pos, 0), 'planned', coalesce(cardinality(s.queue), a.question_count),
    'correct', (select count(*) from public.responses r where r.session_id = s.id and r.correct and not r.is_reask),
    'session_id', s.id)
  from (select 1) one
  left join public.sessions s on s.id = t.session_id
  left join lateral (select case when s.id is not null and cardinality(s.queue) > 0 and s.pos >= cardinality(s.queue)
      then coalesce((select max(r.created_at) from public.responses r where r.session_id = s.id), s.completed_at) end finished_at) x on true
$$;

-- Starts the caller's attempt, or returns it when it already exists (resume and replays are safe).
create function public.start_class_assignment(p_assignment_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := class_private.actor();
  a class_private.class_assignments; c class_private.classes; m class_private.class_members; t class_private.class_attempts;
  q uuid[]; sid uuid;
begin
  perform class_private.lock_account(u, true);
  select x.* into a from class_private.class_assignments x where x.id = p_assignment_id;
  if not found then raise exception 'assignment unavailable'; end if;
  select * into c from class_private.classes where id = a.class_id for update;
  select * into m from class_private.class_members where class_id = c.id and student_id = u for update;
  if not found then raise exception 'assignment unavailable'; end if;
  select * into a from class_private.class_assignments where id = p_assignment_id for share;
  if not class_private.member_eligible(a, c.archived_at, m.joined_at) then raise exception 'assignment unavailable'; end if;

  select * into t from class_private.class_attempts where assignment_id = a.id and roster_id = m.roster_id for update;
  if found then
    return jsonb_build_object('attempt_id', t.id, 'kind', a.kind, 'session_id', t.session_id)
      || class_private.attempt_json(a, c.archived_at, t);
  end if;

  if a.withdrawn_at is not null or c.archived_at is not null then raise exception 'assignment closed'; end if;
  if now() < a.opens_at then raise exception 'assignment not open yet'; end if;
  if now() > a.due_at and not a.allow_late then raise exception 'assignment closed'; end if;
  if a.kind <> 'practice' then raise exception 'timed modules are not available yet'; end if;

  q := class_private.build_assigned_queue(a);
  if q is null then raise exception 'not enough questions available for this assignment'; end if;
  insert into public.sessions (user_id, mode, queue, mistakes_left, deadline)
  values (u, 'assignment', q, null, case when not a.allow_late then a.due_at end)
  returning id into sid;
  insert into class_private.class_attempts (class_id, assignment_id, roster_id, session_id, slot_skills)
  values (c.id, a.id, m.roster_id, sid,
    (select array_agg(i.skill_id order by o) from unnest(q) with ordinality z(item, o) join public.items i on i.id = z.item))
  returning * into t;
  return jsonb_build_object('attempt_id', t.id, 'kind', a.kind, 'session_id', sid)
    || class_private.attempt_json(a, c.archived_at, t);
end $$;

-- The caller's eligible published work in their classes (or one class), each with their own attempt status.
-- Same order and keyset cursor as list_class_assignments.
create function public.list_assigned_work(p_class_id uuid default null, p_after uuid default null, p_limit integer default 50)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := class_private.actor(); after_key timestamptz;
begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'invalid page size'; end if;
  if p_class_id is not null and not exists (select 1 from class_private.class_members where class_id = p_class_id and student_id = u) then
    raise exception 'class unavailable';
  end if;
  if p_after is not null then
    select x.due_at into after_key from class_private.class_assignments x
      join class_private.class_members m on m.class_id = x.class_id and m.student_id = u where x.id = p_after;
    if not found then raise exception 'invalid cursor'; end if;
  end if;
  return (select coalesce(jsonb_agg(w.j order by w.due_at, w.id), '[]'::jsonb) from (
    select a.id, a.due_at,
      class_private.assignment_json(a, c.timezone, c.archived_at, false)
        || jsonb_build_object('class_title', c.title, 'attempt', class_private.attempt_json(a, c.archived_at, t)) j
    from class_private.class_members m
    join class_private.classes c on c.id = m.class_id
    join class_private.class_assignments a on a.class_id = c.id
    left join class_private.class_attempts t on t.assignment_id = a.id and t.roster_id = m.roster_id
    where m.student_id = u and (p_class_id is null or m.class_id = p_class_id)
      and class_private.member_eligible(a, c.archived_at, m.joined_at)
      and (p_after is null or (a.due_at, a.id) > (after_key, p_after))
    order by a.due_at, a.id limit p_limit) w);
end $$;

revoke execute on all functions in schema class_private from public, anon, authenticated;
revoke execute on function public.start_class_assignment(uuid), public.list_assigned_work(uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.start_class_assignment(uuid), public.list_assigned_work(uuid, uuid, integer) to authenticated;
commit;
