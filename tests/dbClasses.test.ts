import { beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { as, db, newUser, one, rpc, setup } from './harness'

beforeAll(setup, 60_000)

const call = (uid: string, fn: string, ...args: unknown[]) => as(uid, () => rpc(fn, args))
const deniedCode = { ok: false, error: 'code_unavailable' }
const unused = '00000000-0000-0000-0000-000000000000'
const endpoints: Record<string, unknown[]> = {
  get_class_pilot_status: [], get_teacher_mode: [], set_teacher_mode: [true, true], get_class_eligibility: [],
  record_class_eligibility: [true, 1], list_classes: [], get_class: [unused],
  create_class: ['SAT'], rename_class: [unused, 'Math'], archive_class: [unused],
  rotate_class_code: [unused], delete_class: [unused, true], join_class: ['AAAAAA'],
  leave_class: [unused], remove_class_student: [unused, unused],
}
async function pilot() {
  const uid = await newUser(randomUUID())
  await db.query('insert into class_private.class_pilot values ($1)', [uid])
  return uid
}
async function student() {
  const uid = await pilot()
  await call(uid, 'record_class_eligibility', true, 1)
  return uid
}
async function classroom() {
  const owner = await pilot()
  await call(owner, 'set_teacher_mode', true, true)
  const id = await call(owner, 'create_class', 'SAT prep')
  const { code } = await call(owner, 'get_class', id)
  return { owner, id, code }
}

describe('class access and grants', () => {
  it('locks down every private relation and helper and grants only the named RPCs', async () => {
    const relations = (await db.query<{ relname: string; relrowsecurity: boolean }>(`
      select relname, relrowsecurity from pg_class where relnamespace = 'class_private'::regnamespace
      and relkind = 'r' order by relname`)).rows
    expect(relations.map(r => r.relname)).toEqual([
      'class_age_eligibility', 'class_assignments', 'class_attempts', 'class_invites', 'class_join_limits', 'class_members', 'class_pilot', 'classes', 'teacher_roles',
    ])
    expect(relations.every(r => r.relrowsecurity)).toBe(true)
    expect((await db.query("select * from pg_policies where schemaname = 'class_private'")).rows).toEqual([])
    // acl_probe inherits only PUBLIC grants.
    await db.exec('create role acl_probe')
    for (const role of ['anon', 'authenticated', 'acl_probe']) {
      expect(await one("select has_schema_privilege($1, 'class_private', 'USAGE,CREATE') allowed", [role])).toEqual({ allowed: false })
      for (const { relname } of relations) {
        expect(await one("select has_table_privilege($1, $2, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') allowed",
          [role, 'class_private.' + relname])).toEqual({ allowed: false })
      }
      const allowed = await db.query(`select proname from pg_proc where pronamespace = 'class_private'::regnamespace
        and has_function_privilege($1, oid, 'EXECUTE')`, [role])
      expect(allowed.rows).toEqual([])
      const api = await db.query<{ proname: string; callable: boolean; pinned: boolean }>(`
        select proname, has_function_privilege($1, oid, 'EXECUTE') callable,
        prosecdef and proconfig @> array['search_path=""'] as pinned from pg_proc
        where pronamespace = 'public'::regnamespace and proname = any($2)`, [role, Object.keys(endpoints)])
      expect(api.rows).toHaveLength(Object.keys(endpoints).length)
      for (const fn of api.rows) expect(fn).toMatchObject({ callable: role === 'authenticated', pinned: true })
    }
  })

  it('checks current Auth status on every entry point, even with a pilot profile and stale session', async () => {
    const anonymous = await pilot(), unconfirmed = await pilot(), deleted = await pilot(), missing = await pilot()
    await db.query('update auth.users set is_anonymous = true where id = $1', [anonymous])
    await db.query('update auth.users set email_confirmed_at = null where id = $1', [unconfirmed])
    await db.query('update auth.users set deleted_at = now() where id = $1', [deleted])
    await db.query('delete from auth.users where id = $1', [missing])
    for (const uid of ['', anonymous, unconfirmed, deleted, missing]) {
      for (const [fn, args] of Object.entries(endpoints)) {
        await expect(call(uid, fn, ...args)).rejects.toThrow('confirmed account required')
      }
    }
  })

  it('tells each caller only whether they are in the pilot', async () => {
    expect(await call(await pilot(), 'get_class_pilot_status')).toBe(true)
    expect(await call(await newUser(randomUUID()), 'get_class_pilot_status')).toBe(false)
  })

  it('starts as a student, requires rollout access and explicit attestation, and grants no content privileges', async () => {
    const u = await newUser(randomUUID())
    expect(await call(u, 'get_teacher_mode')).toBe(false)
    await expect(call(u, 'set_teacher_mode', true, true)).rejects.toThrow('classes unavailable')
    await expect(call(u, 'record_class_eligibility', true, 1)).rejects.toThrow('classes unavailable')
    await db.query('insert into class_private.class_pilot values ($1)', [u])
    await expect(call(u, 'create_class', 'SAT')).rejects.toThrow('teacher mode required')
    await expect(call(u, 'set_teacher_mode', true)).rejects.toThrow('self-attestation required')
    await expect(call(u, 'admin_items', 'math.alg.lin1')).rejects.toThrow('admin only')
    expect(await call(u, 'set_teacher_mode', true, true)).toBe(true)
    expect(await call(u, 'get_teacher_mode')).toBe(true)
    await expect(call(u, 'admin_items', 'math.alg.lin1')).rejects.toThrow('admin only')
    await expect(call(u, 'create_class', 'SAT', 'Missing/Zone')).rejects.toThrow('unknown timezone')
    await expect(call(u, 'create_class', '   ')).rejects.toThrow('invalid class title')
    expect(await call(u, 'set_teacher_mode', false)).toBe(false)
  })

  it('requires a current 13+ decision and reserves corrections for review', async () => {
    const { code } = await classroom(), u = await pilot()
    expect(await call(u, 'get_class_eligibility')).toBeNull()
    await expect(call(u, 'join_class', code)).rejects.toThrow('age eligibility required')
    await expect(call(u, 'record_class_eligibility', true, 0)).rejects.toThrow('current age decision required')
    const decision = await call(u, 'record_class_eligibility', false, 1)
    expect(decision).toEqual({ eligible: false, policy_version: 1, decided_at: expect.any(String) })
    expect(await call(u, 'record_class_eligibility', false, 1)).toEqual(decision)
    await expect(call(u, 'record_class_eligibility', true, 1)).rejects.toThrow('requires review')
    await expect(call(u, 'join_class', code)).rejects.toThrow('age eligibility required')
    const other = await student()
    await db.query('delete from class_private.class_pilot where profile_id = $1', [other])
    await expect(call(other, 'join_class', code)).rejects.toThrow('classes unavailable')
  })
})

describe('class lifecycle', () => {
  it('scopes owner, student and roster projections across two teachers sharing a student', async () => {
    const a = await classroom(), b = await classroom(), s = await student()
    expect(await call(b.owner, 'list_classes')).toEqual([{
      id: b.id, title: 'SAT prep', timezone: 'America/Los_Angeles', role: 'owner', archived_at: null,
    }])
    await call(a.owner, 'record_class_eligibility', true, 1)
    expect(await call(a.owner, 'join_class', a.code)).toEqual(deniedCode)
    const membership = await call(s, 'join_class', a.code.toLowerCase(), 'Sam')
    const other = await call(s, 'join_class', b.code, 'Sam')
    expect(membership.roster_id).not.toBe(other.roster_id)
    const peer = await call(a.owner, 'join_class', b.code, 'sam')
    expect(peer.alias).toBe('sam 2')
    const rosterRow = { roster_id: membership.roster_id, alias: 'Sam', joined_at: membership.joined_at }
    expect(await call(s, 'get_class', a.id)).toEqual({ id: a.id, title: 'SAT prep', timezone: 'America/Los_Angeles',
      archived_at: null, role: 'student', membership: rosterRow })
    expect(await call(a.owner, 'get_class', a.id)).toEqual({ id: a.id, title: 'SAT prep', timezone: 'America/Los_Angeles',
      archived_at: null, role: 'owner', code: a.code, roster: [rosterRow] })
    expect((await call(s, 'list_classes')).map((c: { id: string }) => c.id)).toEqual([a.id, b.id].sort())
    const [first] = await call(s, 'list_classes', null, 1)
    expect(await call(s, 'list_classes', first.id, 1)).toHaveLength(1)
    expect(await call(s, 'join_class', a.code, 'changed')).toEqual(membership)
    for (const uid of [s, b.owner]) {
      for (const [fn, args] of [['rename_class', [a.id, 'hijack']], ['rotate_class_code', [a.id]],
        ['archive_class', [a.id]], ['delete_class', [a.id, true]], ['remove_class_student', [a.id, membership.roster_id]]] as const) {
        await expect(call(uid, fn, ...args)).rejects.toThrow('class unavailable')
      }
    }
    await expect(call(b.owner, 'get_class', a.id)).rejects.toThrow('class unavailable')
    await expect(call(b.owner, 'leave_class', a.id)).rejects.toThrow('class unavailable')
    await expect(call(b.owner, 'remove_class_student', b.id, membership.roster_id)).rejects.toThrow('class unavailable')
    expect((await as(b.owner, () => db.query('select id from public.profiles where id = $1', [s]))).rows).toEqual([])
  })

  it('rotates immediately, archives read-only, and deletes only with confirmation', async () => {
    const a = await classroom(), u = await student(), v = await student()
    await call(a.owner, 'rename_class', a.id, 'Algebra')
    const code = await call(a.owner, 'rotate_class_code', a.id)
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/)
    expect(code).not.toBe(a.code)
    expect(await call(u, 'join_class', a.code)).toEqual(deniedCode)
    await expect(call(u, 'join_class', code, 'learner@example.com')).rejects.toThrow('invalid class nickname')
    const initial = await call(u, 'join_class', code)
    expect(initial.alias).toMatch(/^Learner /)
    await call(a.owner, 'remove_class_student', a.id, initial.roster_id)
    expect(await call(u, 'list_classes')).toEqual([])
    const rejoined = await call(u, 'join_class', code)
    expect(rejoined.roster_id).not.toBe(initial.roster_id)
    const leaving = await call(v, 'join_class', code)
    await expect(call(a.owner, 'set_teacher_mode', false)).rejects.toThrow('delete owned classes first')
    await call(a.owner, 'archive_class', a.id)
    expect(await call(a.owner, 'get_class', a.id)).toMatchObject({ title: 'Algebra', archived_at: expect.any(String), code: null })
    expect(await call(u, 'join_class', code)).toEqual(deniedCode)
    await expect(call(a.owner, 'set_teacher_mode', false)).rejects.toThrow('delete owned classes first')
    await expect(call(a.owner, 'rotate_class_code', a.id)).rejects.toThrow('class unavailable')
    await expect(call(a.owner, 'rename_class', a.id, 'Later')).rejects.toThrow('class unavailable')
    expect((await call(v, 'get_class', a.id)).membership.roster_id).toBe(leaving.roster_id)
    await call(v, 'leave_class', a.id)
    await call(a.owner, 'remove_class_student', a.id, rejoined.roster_id)
    expect((await call(a.owner, 'get_class', a.id)).roster).toEqual([])
    await expect(call(a.owner, 'delete_class', a.id, false)).rejects.toThrow('deletion confirmation required')
    await call(a.owner, 'delete_class', a.id, true)
    expect(await call(a.owner, 'list_classes')).toEqual([])
    expect(await call(a.owner, 'set_teacher_mode', false)).toBe(false)
  })

  it('persists five failed guesses per account and bucket, then accepts a valid code in a new window', async () => {
    const a = await classroom(), u = await student(), v = await student()
    for (let i = 0; i < 5; i++) expect(await call(u, 'join_class', '000000')).toEqual(deniedCode)
    expect(await call(u, 'join_class', a.code)).toEqual(deniedCode)
    expect(await one('select failures from class_private.class_join_limits where profile_id = $1', [u])).toEqual({ failures: 5 })
    expect((await call(v, 'join_class', a.code)).ok).toBe(true)
    await db.query("update class_private.class_join_limits set bucket = bucket - interval '15 minutes' where profile_id = $1", [u])
    expect((await call(u, 'join_class', a.code)).ok).toBe(true)
    await db.query("update class_private.class_join_limits set bucket = now() - interval '24 hours' where profile_id = $1", [u])
    await db.exec('select class_private.prune_join_limits()')
    expect(await one('select 1 from class_private.class_join_limits where profile_id = $1', [u])).toBeUndefined()
  })

  it('allows forty members and their retries, and reopens a seat after departure', async () => {
    const a = await classroom()
    let first = '', membership
    for (let i = 0; i < 40; i++) {
      const u = await student()
      const joined = await call(u, 'join_class', a.code, 'Sam')
      expect(joined.ok).toBe(true)
      if (!i) { first = u; membership = joined }
    }
    const waiting = await student()
    expect(await call(waiting, 'join_class', a.code)).toEqual(deniedCode)
    expect(await call(first, 'join_class', a.code)).toEqual(membership)
    await call(first, 'leave_class', a.id)
    expect((await call(waiting, 'join_class', a.code)).ok).toBe(true)
    expect((await call(a.owner, 'get_class', a.id)).roster).toHaveLength(40)
  })

  it('cascades permanent class and account deletion without crossing into other classes', async () => {
    const a = await classroom(), b = await classroom(), u = await student()
    await call(a.owner, 'record_class_eligibility', true, 1)
    await call(a.owner, 'join_class', b.code)
    await call(u, 'join_class', a.code)
    const keep = await call(u, 'join_class', b.code)
    await db.query('delete from auth.users where id = $1', [a.owner])
    expect(await call(u, 'join_class', a.code)).toEqual(deniedCode)
    expect((await call(b.owner, 'get_class', b.id)).roster).toEqual([{ roster_id: keep.roster_id, alias: keep.alias, joined_at: keep.joined_at }])
    expect(await one('select 1 from class_private.classes where id = $1', [a.id])).toBeUndefined()
    await call(b.owner, 'delete_class', b.id, true)
    expect(await call(u, 'list_classes')).toEqual([])
    expect(await call(u, 'join_class', b.code)).toEqual(deniedCode)
    expect((await call(u, 'get_class_eligibility')).eligible).toBe(true)
  })
})
