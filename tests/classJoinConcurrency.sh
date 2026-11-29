#!/usr/bin/env bash
# bash tests/classJoinConcurrency.sh — two real backends, no host volumes or network.
set -euo pipefail
cd "$(dirname "$0")/.."
source tests/localPostgres.sh

owner=00000000-0000-0000-0093-000000000001
learner=00000000-0000-0000-0093-000000000002
other=00000000-0000-0000-0093-000000000003
psql_local -v owner="$owner" <<'SQL'
insert into auth.users(id, email_confirmed_at)
  select ('00000000-0000-0000-0093-' || lpad(i::text, 12, '0'))::uuid, now() from generate_series(1,42) i;
insert into class_private.class_pilot select id from auth.users;
insert into class_private.class_age_eligibility(profile_id, eligible, policy_version) select id, true, 1 from auth.users;
set role authenticated;
select set_config('request.jwt.claim.sub', :'owner', false);
select public.set_teacher_mode(true, true);
select public.create_class('Locking test');
SQL
code=$(psql_local -c 'select code from class_private.class_invites')

race_joins() {
  local second_uid=$1 first_pid second_status=0
  psql_local -v uid="$learner" -v code="$code" >"$logs/first" 2>&1 <<'SQL' &
set application_name = 'first_join';
begin;
set local role authenticated;
set local request.jwt.claim.sub = :'uid';
select public.join_class(:'code', 'Riley');
reset role;
-- Keep both transactions in flight until the second is demonstrably waiting on the first.
do $$
begin
  for i in 1..250 loop
    perform pg_stat_clear_snapshot();
    if exists (select 1 from pg_stat_activity where application_name = 'second_join'
        and pg_backend_pid() = any(pg_blocking_pids(pid))) then return; end if;
    perform pg_sleep(0.04);
  end loop;
  raise exception 'second join did not block';
end $$;
commit;
SQL
  first_pid=$!
  for ((i = 0; i < 100; i++)); do
    if [[ $(psql_local -c "select count(*) from pg_stat_activity where application_name = 'first_join' and wait_event = 'PgSleep'") == 1 ]]; then break; fi
    sleep 0.04
  done
  psql_local -v uid="$second_uid" -v code="$code" >"$logs/second" 2>&1 <<'SQL' || second_status=$?
set application_name = 'second_join';
set statement_timeout = '12s';
set role authenticated;
set request.jwt.claim.sub = :'uid';
select public.join_class(:'code', 'Riley');
SQL
  wait "$first_pid" && [[ $second_status == 0 ]] || { cat "$logs/first" "$logs/second"; return 1; }
}

race_joins "$learner"
grep -q '"ok": true' "$logs/first"
cmp "$logs/first" "$logs/second"
[[ $(psql_local -c 'select count(*) from class_private.class_members') == 1 ]]

# Restore an empty seat race at 39. Distinct accounts contend on the class lock.
psql_local <<'SQL'
delete from class_private.class_members;
insert into class_private.class_members(class_id, student_id, alias)
  select c.id, a.id, 'Seat ' || right(a.id::text, 2) from class_private.classes c cross join auth.users a
  where right(a.id::text, 2)::integer between 4 and 42;
SQL
race_joins "$other"
grep -q '"ok": true' "$logs/first"
grep -q '"error": "code_unavailable"' "$logs/second"
[[ $(psql_local -c 'select count(*) from class_private.class_members') == 40 ]]
echo 'PASS: overlapping repeat joins return one enrollment; competing joins take exactly one last seat.'
