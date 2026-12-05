import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearPendingInvite, formatCode, joinLink, nicknameProblem, normalizeCode, formatInZone, practiceProblem, readPendingInvite, savePendingInvite,
  wallTimeMatches, withPendingInvite, workAction, isActionable, type AssignedWork,
} from '../src/lib/classes'

// The node test runner has no browser storage; a Map stands in for it.
const stored = new Map<string, string>()
globalThis.localStorage = {
  getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k), clear: () => stored.clear(), key: () => null, get length() { return stored.size },
} as Storage

describe('join codes', () => {
  it('accepts typed codes with spaces, dashes and lower case, and rejects look-alike or wrong-length codes', () => {
    expect(normalizeCode(' ab c-23 4')).toBe('ABC234')
    expect(normalizeCode('ABC23')).toBeNull()
    expect(normalizeCode('ABC2345')).toBeNull()
    expect(normalizeCode('ABC10O')).toBeNull() // 0, 1 and O are never issued
    expect(normalizeCode(null)).toBeNull()
  })
  it('formats for reading aloud and keeps the code out of the query string', () => {
    expect(formatCode('ABC234')).toBe('ABC 234')
    expect(joinLink('https://x.test', 'ABC234')).toBe('https://x.test/join#ABC234')
  })
  it('mirrors the server nickname rules', () => {
    expect(nicknameProblem('')).toBeNull()
    expect(nicknameProblem('Raccoon 7')).toBeNull()
    expect(nicknameProblem('me@school.org')).toMatch(/email/)
    expect(nicknameProblem('x'.repeat(33))).toMatch(/32/)
  })
})

describe('pending invite', () => {
  beforeEach(() => clearPendingInvite())
  it('keeps a valid code for a day, then forgets it', () => {
    savePendingInvite('abc-234', 1_000)
    expect(readPendingInvite(1_000 + 60_000)).toBe('ABC234')
    expect(readPendingInvite(1_000 + 24 * 60 * 60 * 1000)).toBeNull()
    expect(readPendingInvite(1_000)).toBeNull() // cleared once expired
  })
  it('ignores invalid codes and clock skew', () => {
    savePendingInvite('nope')
    expect(readPendingInvite()).toBeNull()
    savePendingInvite('ABC234', 10_000)
    expect(readPendingInvite(5_000)).toBeNull()
  })
  it('routes to /join after sign-in only when an invite waits and onboarding is done', () => {
    expect(withPendingInvite('/learn', 'ABC234')).toBe('/join')
    expect(withPendingInvite('/onboarding', 'ABC234')).toBe('/onboarding')
    expect(withPendingInvite('/learn', null)).toBe('/learn')
  })
})

describe('assignment helpers', () => {
  it('finds daylight-saving gaps and overlaps like the database does', () => {
    expect(wallTimeMatches('2030-01-10T08:00', 'America/New_York')).toBe(1)
    expect(wallTimeMatches('2030-03-10T02:30', 'America/New_York')).toBe(0)
    expect(wallTimeMatches('2030-11-03T01:30', 'America/New_York')).toBe(2)
    expect(wallTimeMatches('2030-11-03T01:30', 'Asia/Tokyo')).toBe(1)
    expect(wallTimeMatches('nope', 'Asia/Tokyo')).toBe(0)
  })
  it('formats instants in the class zone with its name', () => {
    expect(formatInZone('2030-11-03T05:30:00Z', 'America/New_York')).toMatch(/1:30.*EDT/)
    expect(formatInZone('2030-11-03T06:30:00Z', 'America/New_York')).toMatch(/1:30.*EST/)
  })
  it('mirrors the publish feasibility rules', () => {
    const skills = [{ id: 'a', section: 'math', domain_id: 'd', domain_name: 'D', name: 'A', counts: { easy: 3, medium: 0, hard: 5 } }] as const
    const s = skills as unknown as Parameters<typeof practiceProblem>[2]
    expect(practiceProblem([], 5, s)).toMatch(/at least one/)
    expect(practiceProblem([{ skill_id: 'a', tier: 'easy' }], 4, s)).toMatch(/Only 3/)
    expect(practiceProblem([{ skill_id: 'a', tier: 'medium' }], 1, s)).toMatch(/no questions/)
    expect(practiceProblem([{ skill_id: 'a', tier: 'easy' }, { skill_id: 'a', tier: 'hard' }], 1, s)).toMatch(/per skill level/)
    expect(practiceProblem([{ skill_id: 'a', tier: 'easy' }, { skill_id: 'a', tier: 'hard' }], 8, s)).toBeNull()
    expect(practiceProblem([{ skill_id: 'a', tier: 'easy' }], 31, s)).toMatch(/1 to 30/)
  })
})

describe('assigned work actions', () => {
  const base = { kind: 'practice', state: 'open', attempt: { status: 'not_started', session_id: null } }
  const w = (x: Record<string, unknown>) => ({ ...base, ...x, attempt: { ...base.attempt, ...(x.attempt as object) } }) as unknown as AssignedWork
  it('offers the right next step', () => {
    expect(workAction(w({}))).toBe('start')
    expect(workAction(w({ state: 'scheduled' }))).toBeNull()
    expect(workAction(w({ kind: 'module' }))).toBeNull()
    expect(workAction(w({ state: 'late' }))).toBe('start')
    expect(workAction(w({ state: 'closed' }))).toBeNull()
    expect(workAction(w({ attempt: { status: 'in_progress', session_id: 's' } }))).toBe('resume')
    expect(workAction(w({ attempt: { status: 'late', session_id: 's' } }))).toBe('results')
    expect(workAction(w({ attempt: { status: 'closed', session_id: 's' } }))).toBe('results')
    expect(isActionable(w({}))).toBe(true)
    expect(isActionable(w({ attempt: { status: 'done', session_id: 's' } }))).toBe(false)
  })
})
