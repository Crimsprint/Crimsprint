import { beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { as, db, newUser, one, rpc, setup } from './harness'

beforeAll(setup, 60_000)

const call = (uid: string, fn: string, ...args: unknown[]) => as(uid, () => rpc(fn, args))
const iso = (t: string) => new Date(t).toISOString()
const unused = '00000000-0000-0000-0000-000000000000'
const endpoints: Record<string, unknown[]> = {
  get_assignment_options: [unused], save_class_assignment_draft: [unused, null, '{"title":"x"}'],
  delete_class_assignment_draft: [unused], publish_class_assignment: [unused], withdraw_class_assignment: [unused],
  list_class_assignments: [unused], get_class_assignment: [unused],
}
async function pilot() {
  const uid = await newUser(randomUUID())
  await db.query('insert into class_private.class_pilot values ($1)', [uid])
  return uid
}
async function classroom(tz = 'America/New_York') {
  const owner = await pilot()
  await call(owner, 'set_teacher_mode', true, true)
  const id = await call(owner, 'create_class', 'SAT prep', tz)
  const { code } = await call(owner, 'get_class', id)
  return { owner, id, code }
}
async function enroll(code: string) {
  const s = await pilot()
  await call(s, 'record_class_eligibility', true, 1)
  await call(s, 'join_class', code)
  return s
}
const practice = (extra: Record<string, unknown> = {}) => ({
  title: 'Linear equations', kind: 'practice', exam: 'sat', work_type: 'homework',
  skills: [{ skill_id: 'math.adv.equiv', tier: 'easy' }, { skill_id: 'math.adv.equiv', tier: 'hard' }],
  question_count: 10, opens_local: '2030-01-10T08:00', due_local: '2030-01-12T23:59', ...extra,
})
const save = (uid: string, cid: string, draft: unknown, aid: string | null = null) =>
  call(uid, 'save_class_assignment_draft', cid, aid, JSON.stringify(draft))

describe('assignment grants', () => {
  it('locks the table and grants only the named entry points', async () => {
    for (const role of ['anon', 'authenticated']) {
      expect(await one("select has_table_privilege($1, 'class_private.class_assignments', 'SELECT,INSERT,UPDATE,DELETE') ok", [role]))
        .toEqual({ ok: false })
      const api = await db.query<{ callable: boolean; pinned: boolean }>(`
        select has_function_privilege($1, oid, 'EXECUTE') callable, prosecdef and proconfig @> array['search_path=""'] pinned
        from pg_proc where pronamespace = 'public'::regnamespace and proname = any($2)`, [role, Object.keys(endpoints)])
      expect(api.rows).toHaveLength(Object.keys(endpoints).length)
      for (const fn of api.rows) expect(fn).toEqual({ callable: role === 'authenticated', pinned: true })
    }
    expect((await db.query("select * from pg_policies where tablename = 'class_assignments'")).rows).toEqual([])
  })

  it('rejects signed-out and anonymous callers on every entry point', async () => {
    const anonymous = await pilot()
    await db.query('update auth.users set is_anonymous = true where id = $1', [anonymous])
    for (const uid of ['', anonymous]) for (const [fn, args] of Object.entries(endpoints)) {
      await expect(call(uid, fn, ...args)).rejects.toThrow('confirmed account required')
    }
  })
})

describe('drafts', () => {
  it('lets only the owner create, edit, read and delete drafts, with the same denial for others', async () => {
    const a = await classroom(), b = await classroom(), s = await enroll(a.code)
    const aid = await save(a.owner, a.id, practice())
    for (const uid of [b.owner, s]) {
      await expect(save(uid, a.id, practice())).rejects.toThrow('class unavailable')
      await expect(save(uid, a.id, practice(), aid)).rejects.toThrow('class unavailable')
      await expect(call(uid, 'get_class_assignment', aid)).rejects.toThrow('assignment unavailable')
      for (const fn of ['publish_class_assignment', 'withdraw_class_assignment', 'delete_class_assignment_draft']) {
        await expect(call(uid, fn, aid)).rejects.toThrow('assignment unavailable')
      }
      await expect(call(uid, 'get_assignment_options', a.id)).rejects.toThrow('class unavailable')
    }
    await expect(save(b.owner, b.id, practice(), aid)).rejects.toThrow('assignment unavailable')
    expect(await call(s, 'list_class_assignments', a.id)).toEqual([])
    const draft = await call(a.owner, 'get_class_assignment', aid)
    expect(draft).toMatchObject({ state: 'draft', role: 'owner', question_count: 10, timezone: 'America/New_York',
      opens_local: '2030-01-10T08:00', due_local: '2030-01-12T23:59', opens_fold: null,
      skills: [{ skill_id: 'math.adv.equiv', tier: 'easy', name: expect.any(String), section: 'math' },
        { skill_id: 'math.adv.equiv', tier: 'hard', name: expect.any(String), section: 'math' }] })
    expect([iso(draft.opens_at), iso(draft.due_at)]).toEqual(['2030-01-10T13:00:00.000Z', '2030-01-13T04:59:00.000Z'])
    expect(await save(a.owner, a.id, { title: 'Renamed' }, aid)).toBe(aid)
    expect(await call(a.owner, 'get_class_assignment', aid)).toMatchObject({ title: 'Renamed', skills: null, opens_at: null })
    await call(a.owner, 'delete_class_assignment_draft', aid)
    await expect(call(a.owner, 'get_class_assignment', aid)).rejects.toThrow('assignment unavailable')
  })

  it('validates every field and keeps drafts incomplete until publish', async () => {
    const { owner, id } = await classroom()
    const bad: [unknown, string][] = [
      [{ title: '  ' }, 'invalid assignment title'],
      [{ title: 'x', extra: 1 }, 'invalid assignment'],
      [{ title: 'x', work_type: 'quiz' }, 'invalid assignment'],
      [{ title: 'x', instructions: 'a\u0007b' }, 'invalid assignment instructions'],
      [{ title: 'x', instructions: 'x'.repeat(2001) }, 'invalid assignment instructions'],
      [practice({ skills: [] }), 'choose 1 to 30 skill levels'],
      [practice({ skills: [{ skill_id: 'nope', tier: 'easy' }] }), 'invalid skill choice'],
      [practice({ skills: [{ skill_id: 'math.adv.equiv', tier: 'easy', x: 1 }] }), 'invalid skill choice'],
      [practice({ skills: [{ skill_id: 'math.adv.equiv', tier: 'easy' }, { skill_id: 'math.adv.equiv', tier: 'easy' }] }),
        'each skill level can be chosen once'],
      [practice({ question_count: 31 }), 'choose 1 to 30 questions'],
      [practice({ question_count: 2.5 }), 'choose 1 to 30 questions'],
      [practice({ question_count: 1 }), 'choose at least one question per skill level'],
      [practice({ section: 'rw' }), 'invalid assignment'],
      [{ title: 'x', kind: 'module', section: 'science' }, 'invalid assignment'],
      [{ title: 'x', kind: 'module', section: 'rw', question_count: 5 }, 'invalid assignment'],
      [practice({ opens_local: '2030-02-30T08:00' }), 'invalid schedule time'],
      [practice({ opens_local: '2030-01-10 08:00' }), 'invalid schedule time'],
      [practice({ due_local: '2030-01-10T08:00' }), 'due time must be after the open time'],
      [practice({ allow_late: 'yes' }), 'invalid assignment'],
    ]
    for (const [draft, message] of bad) await expect(save(owner, id, draft)).rejects.toThrow(message)
    const aid = await save(owner, id, { title: 'Later', instructions: 'Line one\r\nLine two  ' })
    expect(await call(owner, 'get_class_assignment', aid)).toMatchObject({ instructions: 'Line one\nLine two', kind: 'practice' })
    await expect(call(owner, 'publish_class_assignment', aid)).rejects.toThrow('set an open and due time')
    await save(owner, id, practice({ skills: null }), aid)
    await expect(call(owner, 'publish_class_assignment', aid)).rejects.toThrow('choose skill levels and a question count')
  })
})

describe('scheduling', () => {
  it('stores class-zone wall times as instants and makes daylight-saving edges explicit', async () => {
    const { owner, id } = await classroom('America/New_York')
    await expect(save(owner, id, practice({ opens_local: '2030-03-10T02:30' }))).rejects.toThrow('does not exist')
    await expect(save(owner, id, practice({ opens_local: '2030-11-03T01:30', due_local: '2030-11-04T08:00' })))
      .rejects.toThrow('ambiguous schedule time')
    for (const [fold, utc] of [['earlier', '2030-11-03T05:30:00.000Z'], ['later', '2030-11-03T06:30:00.000Z']]) {
      const aid = await save(owner, id, practice({ opens_local: '2030-11-03T01:30', opens_fold: fold, due_local: '2030-11-04T08:00' }))
      const got = await call(owner, 'get_class_assignment', aid)
      expect(got).toMatchObject({ opens_local: '2030-11-03T01:30', opens_fold: fold })
      expect(iso(got.opens_at)).toBe(utc)
    }
    // The class zone decides, not the teacher's profile zone.
    const tokyo = await classroom('Asia/Tokyo')
    const aid = await save(tokyo.owner, tokyo.id, practice())
    expect(iso((await call(tokyo.owner, 'get_class_assignment', aid)).opens_at)).toBe('2030-01-09T23:00:00.000Z')
  })
})

describe('publish and withdraw', () => {
  it('publishes only work the bank can fill, then freezes it', async () => {
    const { owner, id } = await classroom()
    const one7 = (await one<{ n: number }>("select count(*)::int n from public.items where skill_id = 'math.adv.equiv' and tier = 'easy' and status = 'published'")).n
    const exact = await save(owner, id, practice({ skills: [{ skill_id: 'math.adv.equiv', tier: 'easy' }], question_count: one7 + 1 }))
    await expect(call(owner, 'publish_class_assignment', exact)).rejects.toThrow('not enough published questions')
    await save(owner, id, practice({ skills: [{ skill_id: 'math.adv.equiv', tier: 'easy' }], question_count: one7 }), exact)
    expect(await call(owner, 'publish_class_assignment', exact)).toMatchObject({ state: 'scheduled', published_at: expect.any(String) })
    await expect(call(owner, 'publish_class_assignment', exact)).rejects.toThrow('already published')
    await expect(save(owner, id, practice(), exact)).rejects.toThrow('published assignments cannot be edited')
    await expect(call(owner, 'delete_class_assignment_draft', exact)).rejects.toThrow('withdraw instead')

    const past = await save(owner, id, practice({ opens_local: '2021-01-01T08:00', due_local: '2021-01-02T08:00' }))
    await expect(call(owner, 'publish_class_assignment', past)).rejects.toThrow('due time has passed')

    const mod = await save(owner, id, { title: 'R&W module', kind: 'module', section: 'rw', exam: 'psat',
      opens_local: '2030-01-10T08:00', due_local: '2030-01-11T08:00' })
    const options = await call(owner, 'get_assignment_options', id)
    expect(options.modules).toEqual({ rw: { slots: 27, minutes: 32, ready: true }, math: { slots: 22, minutes: 35, ready: true } })
    expect(options.skills.find((s: { id: string }) => s.id === 'math.adv.equiv').counts.easy).toBe(one7)
    await db.query("update public.items set status = 'retired' where skill_id in (select id from public.skills where domain_id = 'rw.eoi')")
    try {
      expect((await call(owner, 'get_assignment_options', id)).modules.rw.ready).toBe(false)
      await expect(call(owner, 'publish_class_assignment', mod)).rejects.toThrow('not enough published questions for a full module')
      const { skill } = await one<{ skill: string }>("select min(id) skill from public.skills where domain_id = 'rw.eoi'")
      const empty = await save(owner, id, practice({ skills: [{ skill_id: skill, tier: 'easy' }, { skill_id: 'math.adv.equiv', tier: 'easy' }] }))
      await expect(call(owner, 'publish_class_assignment', empty)).rejects.toThrow('has no published questions')
    } finally {
      await db.query("update public.items set status = 'published' where status = 'retired' and skill_id in (select id from public.skills where domain_id = 'rw.eoi')")
    }
    expect(await call(owner, 'publish_class_assignment', mod)).toMatchObject({ kind: 'module', section: 'rw', exam: 'psat' })

    await expect(call(owner, 'withdraw_class_assignment', past)).rejects.toThrow('only published')
    await call(owner, 'withdraw_class_assignment', mod)
    await call(owner, 'withdraw_class_assignment', mod)
    expect(await call(owner, 'get_class_assignment', mod)).toMatchObject({ state: 'withdrawn', withdrawn_at: expect.any(String) })
  })

  it('freezes writes in archived classes but keeps them readable', async () => {
    const { owner, id } = await classroom()
    const draft = await save(owner, id, practice())
    const live = await save(owner, id, practice())
    await call(owner, 'publish_class_assignment', live)
    await call(owner, 'archive_class', id)
    await expect(save(owner, id, practice())).rejects.toThrow('class unavailable')
    await expect(call(owner, 'publish_class_assignment', draft)).rejects.toThrow('class unavailable')
    await expect(call(owner, 'withdraw_class_assignment', live)).rejects.toThrow('class unavailable')
    expect((await call(owner, 'list_class_assignments', id)).map((a: { state: string }) => a.state).sort()).toEqual(['archived', 'draft'])
    await call(owner, 'delete_class_assignment_draft', draft)
    await call(owner, 'delete_class', id, true)
    expect(await one('select count(*)::int n from class_private.class_assignments where class_id = $1', [id])).toEqual({ n: 0 })
  })
})

describe('student audience', () => {
  it('shows only published work each enrollment is eligible for', async () => {
    const { owner, id, code } = await classroom()
    const early = await enroll(code)
    const draft = await save(owner, id, practice({ title: 'Draft' }))
    const lateOk = await save(owner, id, practice({ title: 'Late OK', allow_late: true }))
    const strict = await save(owner, id, practice({ title: 'Strict' }))
    const pulled = await save(owner, id, practice({ title: 'Pulled' }))
    for (const aid of [lateOk, strict, pulled]) await call(owner, 'publish_class_assignment', aid)
    await call(owner, 'withdraw_class_assignment', pulled)
    // Move two deadlines into the past as the database owner.
    await db.query("update class_private.class_assignments set opens_at = now() - interval '2 days', due_at = now() - interval '1 day' where id = any($1)", [[lateOk, strict]])
    await db.query("update class_private.class_members set joined_at = now() - interval '3 days' where student_id = $1", [early])
    const later = await enroll(code)

    const titles = async (uid: string) => (await call(uid, 'list_class_assignments', id)).map((a: { title: string }) => a.title).sort()
    expect(await titles(early)).toEqual(['Late OK', 'Pulled', 'Strict'])
    expect(await titles(later)).toEqual(['Late OK'])
    expect(await titles(owner)).toEqual(['Draft', 'Late OK', 'Pulled', 'Strict'])
    const seen = await call(early, 'get_class_assignment', strict)
    expect(seen).toMatchObject({ state: 'closed', role: 'student' })
    expect(seen).not.toHaveProperty('opens_local')
    expect((await call(later, 'get_class_assignment', lateOk)).state).toBe('late')
    for (const aid of [draft, strict, pulled]) await expect(call(later, 'get_class_assignment', aid)).rejects.toThrow('assignment unavailable')
    await call(later, 'leave_class', id)
    await expect(call(later, 'list_class_assignments', id)).rejects.toThrow('class unavailable')
  })

  it('pages by due time with a stable id tie-breaker', async () => {
    const { owner, id } = await classroom()
    const ids = []
    for (let i = 0; i < 5; i++) ids.push(await save(owner, id, practice({ title: `A${i}`, due_local: i < 3 ? '2030-01-12T23:59' : null })))
    const seen: string[] = []
    let after: string | null = null
    for (;;) {
      const page: { id: string }[] = await call(owner, 'list_class_assignments', id, after, 2)
      if (!page.length) break
      seen.push(...page.map((a) => a.id))
      after = page[page.length - 1].id
    }
    expect(seen).toHaveLength(5)
    expect(new Set(seen).size).toBe(5)
    await expect(call(owner, 'list_class_assignments', id, null, 101)).rejects.toThrow('invalid page size')
  })
})
