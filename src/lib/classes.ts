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
