import { beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { as, db, newUser, one, rpc, setup } from './harness'

beforeAll(setup, 60_000)

const call = (uid: string, fn: string, ...args: unknown[]) => as(uid, () => rpc(fn, args))
const unused = '00000000-0000-0000-0000-000000000000'
async function pilot() {
  const uid = await newUser(randomUUID())
  await db.query('insert into class_private.class_pilot values ($1)', [uid])
  return uid
}
async function classroom() {
  const owner = await pilot()
  await call(owner, 'set_teacher_mode', true, true)
  const id = await call(owner, 'create_class', 'SAT prep', 'America/New_York')
  const { code } = await call(owner, 'get_class', id)
  return { owner, id, code }
}
async function enroll(code: string) {
  const s = await pilot()
  await call(s, 'record_class_eligibility', true, 1)
  await call(s, 'join_class', code)
  return s
}
const PAIRS = [{ skill_id: 'math.adv.equiv', tier: 'easy' }, { skill_id: 'math.adv.equiv', tier: 'hard' }, { skill_id: 'math.adv.nonlin_eq', tier: 'medium' }]
async function publish(owner: string, cid: string, extra: Record<string, unknown> = {}) {
  const aid = await call(owner, 'save_class_assignment_draft', cid, null, JSON.stringify({
    title: 'Mixed practice', kind: 'practice', skills: PAIRS, question_count: 7,
    opens_local: '2026-01-01T08:00', due_local: '2030-01-12T23:59', ...extra }))
  await call(owner, 'publish_class_assignment', aid)
  return aid as string
}
const setTimes = (aid: string, opens: string, due: string) =>
  db.query(`update class_private.class_assignments set opens_at = now() + $2::interval, due_at = now() + $3::interval where id = $1`, [aid, opens, due])
async function answerAll(uid: string, sid: string, wrong = false) {
  for (;;) {
    const n = await call(uid, 'next_item', sid)
    if (n.done) return
    const { a } = await one<{ a: string }>("select coalesce(answer->>'choice', answer->>'display') a from public.items where id = $1", [n.item.id])
    await call(uid, 'submit_answer', sid, wrong ? 'zzz' : a, 5000)
  }
}

describe('attempt grants', () => {
  it('exposes only the two new entry points, to signed-in callers', async () => {
    const fns = ['start_class_assignment', 'list_assigned_work']
    for (const role of ['anon', 'authenticated']) {
      const api = await db.query(`select has_function_privilege($1, oid, 'EXECUTE') callable from pg_proc
        where pronamespace = 'public'::regnamespace and proname = any($2)`, [role, fns])
      expect(api.rows).toEqual(fns.map(() => ({ callable: role === 'authenticated' })))
      expect(await one("select has_table_privilege($1, 'class_private.class_attempts', 'SELECT,INSERT,UPDATE,DELETE') ok", [role])).toEqual({ ok: false })
    }
    const anonymous = await pilot()
    await db.query('update auth.users set is_anonymous = true where id = $1', [anonymous])
    for (const uid of ['', anonymous]) {
      await expect(call(uid, 'start_class_assignment', unused)).rejects.toThrow('confirmed account required')
      await expect(call(uid, 'list_assigned_work')).rejects.toThrow('confirmed account required')
    }
    await expect(call(await pilot(), 'start_session', 'assignment')).rejects.toThrow()
  })
})

describe('starting and resuming', () => {
  it('builds an exact, balanced queue of the chosen levels and resumes the same attempt', async () => {
    const { owner, id, code } = await classroom()
    const s = await enroll(code)
    const aid = await publish(owner, id)
    const first = await call(s, 'start_class_assignment', aid)
    expect(first).toMatchObject({ kind: 'practice', status: 'in_progress', answered: 0, planned: 7 })
    const session = await one<{ mode: string; queue: string[]; mistakes_left: null; deadline: string; user_id: string }>(
      'select mode, queue, mistakes_left, deadline, user_id from public.sessions where id = $1', [first.session_id])
    expect(session).toMatchObject({ mode: 'assignment', mistakes_left: null, user_id: s })
    expect(new Date(session.deadline).getTime()).toBeGreaterThan(Date.now())
    expect(new Set(session.queue).size).toBe(7)
    const levels = await db.query<{ k: string; n: number }>(`select i.skill_id || '|' || i.tier k, count(*)::int n from public.items i
      where i.id = any($1) group by 1`, [session.queue])
    expect(levels.rows.map((r) => r.k).sort()).toEqual(PAIRS.map((p) => `${p.skill_id}|${p.tier}`).sort())
    expect(levels.rows.map((r) => r.n).sort()).toEqual([2, 2, 3])
    expect(await one('select slot_skills from class_private.class_attempts where session_id = $1', [first.session_id]))
      .toEqual({ slot_skills: expect.arrayContaining(['math.adv.equiv', 'math.adv.nonlin_eq']) })

    const again = await call(s, 'start_class_assignment', aid)
    expect(again).toMatchObject({ attempt_id: first.attempt_id, session_id: first.session_id })
    expect(await one('select count(*)::int n from public.sessions where user_id = $1', [s])).toEqual({ n: 1 })
  })

  it('refuses outsiders, the teacher, modules, early starts and closed work', async () => {
    const { owner, id, code } = await classroom()
    const other = await classroom()
    const s = await enroll(code), outsider = await enroll(other.code)
    const aid = await publish(owner, id)
    for (const uid of [owner, outsider, other.owner]) {
      await expect(call(uid, 'start_class_assignment', aid)).rejects.toThrow('assignment unavailable')
    }
    await expect(call(outsider, 'list_assigned_work', id)).rejects.toThrow('class unavailable')

    await setTimes(aid, '1 hour', '2 hours')
    await expect(call(s, 'start_class_assignment', aid)).rejects.toThrow('not open yet')
    await setTimes(aid, '-2 hours', '-1 hour')
    // Joined after a no-late deadline: the work was never theirs.
    await expect(call(s, 'start_class_assignment', aid)).rejects.toThrow('assignment unavailable')
    await db.query("update class_private.class_members set joined_at = now() - interval '3 hours' where student_id = $1", [s])
    await expect(call(s, 'start_class_assignment', aid)).rejects.toThrow('assignment closed')

    const mod = await call(owner, 'save_class_assignment_draft', id, null, JSON.stringify({ title: 'Module', kind: 'module', section: 'math',
      opens_local: '2026-01-01T08:00', due_local: '2030-01-12T23:59' }))
    await call(owner, 'publish_class_assignment', mod)
    await expect(call(s, 'start_class_assignment', mod)).rejects.toThrow('timed modules are not available yet')

    const thin = await publish(owner, id, { skills: [PAIRS[0]], question_count: 3 })
    await db.query("update public.items set status = 'retired' where skill_id = 'math.adv.equiv' and tier = 'easy'")
    try {
      await expect(call(s, 'start_class_assignment', thin)).rejects.toThrow('not enough questions')
      expect(await one('select count(*)::int n from class_private.class_attempts where assignment_id = $1', [thin])).toEqual({ n: 0 })
    } finally {
      await db.query("update public.items set status = 'published' where skill_id = 'math.adv.equiv' and tier = 'easy' and status = 'retired'")
    }
  })
})

describe('finishing', () => {
  it('plays through the ordinary engine with no reasks and reports done, then late', async () => {
    const { owner, id, code } = await classroom()
    const s = await enroll(code)
    const onTime = await publish(owner, id)
    const late = await publish(owner, id, { allow_late: true })
    const before = (await one<{ p: number }>('select coalesce(sum(points), 0)::int p from public.daily_points where user_id = $1', [s])).p

    const a = await call(s, 'start_class_assignment', onTime)
    await answerAll(s, a.session_id, true)
    expect(await one('select pos, cardinality(queue) n, status from public.sessions where id = $1', [a.session_id]))
      .toEqual({ pos: 7, n: 7, status: 'active' })
    let [w] = (await call(s, 'list_assigned_work', id)).filter((x: { id: string }) => x.id === onTime)
    expect(w.attempt).toMatchObject({ status: 'done', answered: 7, planned: 7, correct: 0 })
    expect(await call(s, 'complete_session', a.session_id)).toMatchObject({ mode: 'assignment', total: 7, correct: 0 })
    const after = (await one<{ p: number }>('select coalesce(sum(points), 0)::int p from public.daily_points where user_id = $1', [s])).p
    expect(after).toBeGreaterThan(before)

    await setTimes(late, '-2 hours', '-1 hour')
    const b = await call(s, 'start_class_assignment', late)
    expect(b.status).toBe('in_progress')
    expect(await one('select deadline from public.sessions where id = $1', [b.session_id])).toEqual({ deadline: null })
    await answerAll(s, b.session_id)
    ;[w] = (await call(s, 'list_assigned_work')).filter((x: { id: string }) => x.id === late)
    expect(w.attempt).toMatchObject({ status: 'late', correct: 7, answered: 7 })
    expect(w.class_title).toBe('SAT prep')
  })

  it('keeps partial work and closes at a hard deadline, withdrawal or archive', async () => {
    const { owner, id, code } = await classroom()
    const s = await enroll(code)
    const aids = [await publish(owner, id), await publish(owner, id), await publish(owner, id)]
    const sessions: string[] = []
    for (const aid of aids) {
      const a = await call(s, 'start_class_assignment', aid)
      sessions.push(a.session_id)
      const n = await call(s, 'next_item', a.session_id)
      await call(s, 'submit_answer', a.session_id, 'zzz', 1000)
      expect(n.done).toBe(false)
    }
    // 1: hard deadline passes (for a student who joined well before it).
    await db.query("update class_private.class_members set joined_at = now() - interval '3 days' where student_id = $1", [s])
    await db.query("update public.sessions set deadline = now() - interval '1 minute' where id = $1", [sessions[0]])
    await setTimes(aids[0], '-2 days', '-1 minute')
    // 2: withdrawn.
    await call(owner, 'withdraw_class_assignment', aids[1])
    for (const sid of sessions.slice(0, 2)) {
      expect(await call(s, 'next_item', sid)).toEqual({ done: true })
      await expect(call(s, 'submit_answer', sid, 'zzz', 1000)).rejects.toThrow()
      expect(await call(s, 'complete_session', sid)).toMatchObject({ total: 1 })
    }
    const status = async () => Object.fromEntries((await call(s, 'list_assigned_work', id))
      .map((x: { id: string; attempt: { status: string; answered: number } }) => [x.id, [x.attempt.status, x.attempt.answered]]))
    expect(await status()).toMatchObject({ [aids[0]]: ['closed', 1], [aids[1]]: ['closed', 1], [aids[2]]: ['in_progress', 1] })
    // 3: archived class.
    await call(owner, 'archive_class', id)
    expect(await call(s, 'next_item', sessions[2])).toEqual({ done: true })
    expect((await status())[aids[2]]).toEqual(['closed', 1])
    await expect(call(s, 'start_class_assignment', aids[2])).resolves.toMatchObject({ status: 'closed' })
  })

  it('removes class answers when the student leaves or the class is deleted, and keeps personal practice', async () => {
    const { owner, id, code } = await classroom()
    const s = await enroll(code), t = await enroll(code)
    const aid = await publish(owner, id)
    const mine = await call(s, 'start_class_assignment', aid)
    const theirs = await call(t, 'start_class_assignment', aid)
    await call(s, 'submit_answer', mine.session_id, 'zzz', 1000)
    await call(t, 'submit_answer', theirs.session_id, 'zzz', 1000)
    const personal = await call(s, 'start_session', 'drill', null, null, null, 'math')
    await call(s, 'leave_class', id)
    expect(await one('select count(*)::int n from public.sessions where id = $1', [mine.session_id])).toEqual({ n: 0 })
    expect(await one('select count(*)::int n from public.responses where session_id = $1', [mine.session_id])).toEqual({ n: 0 })
    expect(await one('select count(*)::int n from public.sessions where id = $1', [personal])).toEqual({ n: 1 })
    expect(await one('select count(*)::int n from public.sessions where id = $1', [theirs.session_id])).toEqual({ n: 1 })
    await call(owner, 'delete_class', id, true)
    expect(await one('select count(*)::int n from public.sessions where id = $1', [theirs.session_id])).toEqual({ n: 0 })
  })
})
