import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearPendingInvite, formatCode, joinLink, nicknameProblem, normalizeCode, readPendingInvite, savePendingInvite, withPendingInvite,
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
