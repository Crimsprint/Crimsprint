# Classes database handoff

Migration `0016_class_lifecycle.sql` adds the class RPCs after the crown migrations. All public entry points require a confirmed, non-anonymous account with a live Auth row and profile. The database operator controls pilot access through `class_private.class_pilot(profile_id)`, initially empty. Pilot access is required for enabling Teacher mode, recording age eligibility, creating a class and joining. Removing pilot access still allows existing owners and members to read and manage their classes or leave.

| Public RPC and parameters | Additional caller requirement | Result |
| --- | --- | --- |
| `get_teacher_mode()` | Self | Boolean |
| `set_teacher_mode(p_enabled, p_self_attested = false)` | Self. Enable requires pilot access and true attestation. Disable requires zero owned classes, including archives. | Resulting boolean |
| `get_class_eligibility()` | Self | Decision or null |
| `record_class_eligibility(p_is_13_or_older, p_policy_version)` | Pilot, self, version 1 | Decision with eligible, policy_version and decided_at. Repeating a decision returns the original timestamp. Changes require review. |
| `create_class(p_title, p_timezone = null)` | Pilot teacher | Class UUID. Omitted zone uses the owner's profile zone. |
| `list_classes(p_after = null, p_limit = 50)` | Self | Array of owned and enrolled class summaries ordered by UUID. Cursor is the last ID. Page size is 1–100. |
| `get_class(p_class_id)` | Owner or current member | Summary with id, title, timezone, archived_at and role. Owner also gets code (null on archive) and roster. Member also gets their own membership. |
| `rename_class(p_class_id, p_title)` | Active class owner | Void |
| `archive_class(p_class_id)` | Owner | Void. Revokes the invite and retains current memberships. |
| `delete_class(p_class_id, p_confirm)` | Owner, explicit true | Void. Deletes class, invite and memberships atomically. |
| `rotate_class_code(p_class_id)` | Active class owner | New six-character code |
| `join_class(p_code, p_alias = null)` | Eligible 13+ pilot account, active class, caller differs from owner | Success returns ok, class_id, roster_id, alias and joined_at. An existing member gets the same enrollment. An unusable code returns `{"ok":false,"error":"code_unavailable"}`. |
| `leave_class(p_class_id)` | Current member, including archives | Void |
| `remove_class_student(p_class_id, p_roster_id)` | Owner, including archives | Void |

A roster entry contains only roster_id, alias and joined_at. Use the class-local roster ID for removal. A rejoin issues a new ID. The client should check the join result's `ok` field before treating the call as successful. Invalid code outcomes commit their own counter. Five failures block further guesses for that account until the next 15-minute UTC bucket. Old buckets are pruned on join. Where pg_cron is installed, migration 0016 also schedules cleanup every 15 minutes. Other deployments need an equivalent scheduler for 24-hour physical retention during idle periods.

Session 2 owns the pre-email age gate and explicit join flow. Public-league suppression on joining **any** class belongs in Session 5/6, including existing public rows and retained archived memberships. Class leagues are outside v1. Attach future assigned-engine purges to the membership and class deletion paths so Auth/profile cascades reach them too.

Run `npm test` for PGlite coverage and `bash tests/classJoinConcurrency.sh` for overlapping transactions in a disposable local PostgreSQL container.
