// Class rules shared by the class screens (no browser or server APIs except the guarded storage helpers).

/** The six-character join code alphabet: no 0/O, 1/I/L, so codes read aloud cleanly. Matches migration 0016. */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const CLASS_CAPACITY = 40
export const NICKNAME_MAX = 32
export const AGE_POLICY_VERSION = 1

/** "ab c-d2 3" → "ABCD23", or null if it can't be a join code. Spaces and dashes are allowed while typing. */
export function normalizeCode(input: string | null | undefined): string | null {
  const code = (input ?? '').toUpperCase().replace(/[\s-]/g, '')
  return code.length === 6 && [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : null
}

/** Display a code in two groups so it's easy to read out in class: "ABC 234". */
export const formatCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`

/** The join link keeps the code in the fragment, so it never reaches server logs or analytics. */
export const joinLink = (origin: string, code: string) => `${origin}/join#${code}`

/** Why a nickname would be refused (mirrors join_class), or null if it's fine. Empty means "pick one for me". */
export function nicknameProblem(nickname: string): string | null {
  const n = nickname.trim()
  if (!n) return null
  if (n.length > NICKNAME_MAX) return `Keep it to ${NICKNAME_MAX} characters or fewer.`
  if (/@/.test(n)) return 'Use a nickname, not an email address.'
  if (/[\u0000-\u001f\u007f]/.test(n)) return 'Use letters, numbers and spaces.'
  return null
}

export type ClassSummary = { id: string; title: string; timezone: string; archived_at: string | null; role: 'owner' | 'student' }
export type RosterEntry = { roster_id: string; alias: string; joined_at: string }
export type ClassDetail = {
  id: string; title: string; timezone: string; archived_at: string | null
} & ({ role: 'owner'; code: string | null; roster: RosterEntry[] } | { role: 'student'; membership: RosterEntry })
export type Eligibility = { eligible: boolean; policy_version: number; decided_at: string } | null
export type JoinResult = { ok: true; class_id: string; roster_id: string; alias: string; joined_at: string } | { ok: false; error: string }

// A join code waiting while the learner signs in, signs up, verifies and onboards. Kept in this browser only,
// expires after a day, and is cleared on join or sign-out.
const PENDING = 'pending-class-invite'
const PENDING_MAX_AGE = 24 * 60 * 60 * 1000

function store(): Storage | null { try { return localStorage } catch { return null } }

export function savePendingInvite(code: string, now = Date.now()) {
  const c = normalizeCode(code)
  if (!c) return
  try { store()?.setItem(PENDING, JSON.stringify({ code: c, savedAt: now })) } catch {}
}

export function readPendingInvite(now = Date.now()): string | null {
  try {
    const raw = JSON.parse(store()?.getItem(PENDING) ?? 'null')
    const age = now - raw?.savedAt
    if (!Number.isFinite(raw?.savedAt) || age < 0 || age >= PENDING_MAX_AGE) { clearPendingInvite(); return null }
    return normalizeCode(raw.code)
  } catch { return null }
}

export function clearPendingInvite() { try { store()?.removeItem(PENDING) } catch {} }

/** After sign-in or onboarding: a waiting invite goes to the join screen, except while onboarding is unfinished. */
export const withPendingInvite = (destination: string, pending: string | null) =>
  pending && destination !== '/onboarding' ? '/join' : destination

// ---- Assignments (migration 0018) ----

export type Tier = 'easy' | 'medium' | 'hard'
export const TIERS: Tier[] = ['easy', 'medium', 'hard']
export const MAX_QUESTIONS = 30
export type AssignmentState = 'draft' | 'scheduled' | 'open' | 'late' | 'closed' | 'withdrawn' | 'archived'
export type Fold = 'earlier' | 'later' | null
export type Assignment = {
  id: string; class_id: string; title: string; instructions: string | null
  work_type: 'homework' | 'classwork'; exam: 'sat' | 'psat'; kind: 'practice' | 'module'
  question_count: number | null; section: 'rw' | 'math' | null
  skills: { skill_id: string; name: string; section: 'rw' | 'math'; tier: Tier }[] | null
  opens_at: string | null; due_at: string | null; allow_late: boolean; timezone: string
  published_at: string | null; withdrawn_at: string | null; state: AssignmentState
  // Owner only
  updated_at?: string; opens_local?: string | null; opens_fold?: Fold; due_local?: string | null; due_fold?: Fold
  // get_class_assignment only
  class_title?: string; role?: 'owner' | 'student'
}
export type SkillOption = {
  id: string; section: 'rw' | 'math'; domain_id: string; domain_name: string; name: string; counts: Record<Tier, number>
}
export type AssignmentOptions = {
  timezone: string; skills: SkillOption[]
  modules: Record<'rw' | 'math', { slots: number; minutes: number; ready: boolean }>
}

export const STATE_LABEL: Record<AssignmentState, string> = {
  draft: 'Draft', scheduled: 'Scheduled', open: 'Open', late: 'Past due, late work accepted', closed: 'Closed',
  withdrawn: 'Withdrawn', archived: 'Class archived',
}

/** An instant shown in the class time zone, with the zone's short name so it can't be misread. */
export function formatInZone(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  })
    .format(new Date(iso))
}

/** The "YYYY-MM-DDTHH:MM" wall time of an instant in a zone (the format datetime-local inputs use). */
export const wallOf = (ms: number, timeZone: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`
}

/**
 * How many instants show this "YYYY-MM-DDTHH:MM" wall time in the zone: 1 normally, 0 inside a
 * spring-forward gap, 2 in a fall-back overlap. Mirrors class_private.local_matches.
 */
export function wallTimeMatches(local: string, timeZone: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local)
  if (!m) return 0
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])
  let n = 0
  for (let k = -15 * 4; k <= 15 * 4; k++) if (wallOf(asUtc + k * 15 * 60_000, timeZone) === local) n++
  return n
}

/** What the composer needs before publishing practice: each level has questions and enough exist in total. */
export function practiceProblem(levels: { skill_id: string; tier: Tier }[], count: number, skills: SkillOption[]): string | null {
  if (!levels.length) return 'Choose at least one skill level.'
  if (levels.length > MAX_QUESTIONS) return `Choose ${MAX_QUESTIONS} skill levels or fewer.`
  if (!Number.isInteger(count) || count < 1 || count > MAX_QUESTIONS) return `Choose 1 to ${MAX_QUESTIONS} questions.`
  if (count < levels.length) return 'Choose at least one question per skill level.'
  const byId = new Map(skills.map((s) => [s.id, s]))
  const available = levels.reduce((n, l) => n + (byId.get(l.skill_id)?.counts[l.tier] ?? 0), 0)
  if (levels.some((l) => !byId.get(l.skill_id)?.counts[l.tier])) return 'A chosen skill level has no questions yet.'
  if (available < count) return `Only ${available} questions are available for these skill levels.`
  return null
}

// ---- Attempts (migration 0019) ----

export type AttemptStatus = 'not_started' | 'in_progress' | 'done' | 'late' | 'closed'
export type Attempt = {
  status: AttemptStatus; started_at: string | null; finished_at: string | null
  answered: number; planned: number; correct: number; session_id: string | null
}
export type AssignedWork = Assignment & { class_title: string; attempt: Attempt }

export const ATTEMPT_LABEL: Record<AttemptStatus, string> = {
  not_started: 'Not started', in_progress: 'In progress', done: 'Done', late: 'Done late', closed: 'Closed',
}

/** What the student can do next with a piece of assigned work, or null when there's nothing to press. */
export function workAction(w: AssignedWork): 'start' | 'resume' | 'results' | null {
  const { status, session_id } = w.attempt
  if (status === 'done' || status === 'late' || (status === 'closed' && session_id)) return 'results'
  if (status === 'in_progress') return 'resume'
  if (status === 'not_started' && (w.state === 'open' || w.state === 'late') && w.kind === 'practice') return 'start'
  return null
}

/** Work that still needs the student: open or late-accepting, and not finished. */
export const isActionable = (w: AssignedWork) => w.attempt.status === 'in_progress' || (w.attempt.status === 'not_started' && workAction(w) === 'start')

const SECTION_NAME = { rw: 'Reading and Writing', math: 'Math' } as const

/** "Homework · SAT · 10 questions · Skill A, Skill B" */
export function summary(a: Assignment) {
  const what = a.kind === 'module'
    ? `Timed ${a.section ? SECTION_NAME[a.section] : ''} module`
    : `${a.question_count ?? '?'} questions${a.skills?.length ? ` · ${[...new Set(a.skills.map((s) => s.name))].join(', ')}` : ''}`
  return `${a.work_type === 'homework' ? 'Homework' : 'Classwork'} · ${a.exam.toUpperCase()} · ${what}`
}
