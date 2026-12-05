'use client'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { moreLinks, useClassPilot } from '@/components/AppShell'
import { Avatar } from '@/components/Avatar'
import { CrownBadge, CrownCount } from '@/components/Crown'
import { Alert, Button, Screen } from '@/components/ui'
import { ACHIEVEMENTS } from '@/lib/achievements'
import { requireUser, rpc, type ProfileWithCrown } from '@/lib/supabase'

const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{1,18}[A-Za-z0-9]$/ // same rule as the profiles.display_name check

export default function ProfilePage() {
  const classPilot = useClassPilot()
  const [p, setP] = useState<ProfileWithCrown | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    requireUser().then(() => rpc<ProfileWithCrown>('get_profile_v2')).then((x) => {
      setP(x)
      setName(x.display_name ?? '')
    }).catch((e) => setError(e.message))
  }, [])

  const nameOk = !name.trim() || NAME.test(name.trim())

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const displayName = await rpc<string>('set_display_name', { p_name: name })
      setName(displayName)
      setP((x) => x && { ...x, display_name: displayName })
      setSaved(true)
    } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }

  if (!p) return <Screen wide>{error ? <Alert title="Couldn’t load your profile">{error}</Alert> : <p aria-live="polite">Loading…</p>}</Screen>

  const earned = new Set(p.achievements.map((a) => a.code))
  return (
    <Screen wide className="space-y-8">
      <header className="flex items-center gap-4">
        <Avatar {...p} size={96} alt="Your avatar" />
        <div className="min-w-0">
          <h1 className="truncate text-3xl font-black">{p.display_name ?? p.handle}</h1>
          <p className="text-text-muted">Joined {new Date(p.joined).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</p>
          <CrownBadge expiresAt={p.crown_expires_at} />
          <Link href="/dressing-room" className="inline-flex min-h-11 items-center font-bold underline underline-offset-4">Customize avatar</Link>
        </div>
      </header>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[['Total points', p.total_points], ['Current streak', `${p.streak} day${p.streak === 1 ? '' : 's'}`],
          ['Longest streak', `${p.longest_streak} day${p.longest_streak === 1 ? '' : 's'}`], ['League', p.league ?? 'Off']].map(([k, v]) => (
          <div key={k} className="card p-4">
            <dt className="text-xs font-extrabold uppercase tracking-wider text-text-muted">{k}</dt><dd className="text-xl font-black">{v}</dd>
          </div>
        ))}
        <CrownCount count={p.crowns_won} />
      </dl>

      <form onSubmit={save} className="space-y-4 card p-4">
        <h2 className="text-xl font-extrabold">Edit profile</h2>
        <label className="block">
          <span className="mb-1 block font-extrabold">Display name</span>
          <input value={name} onChange={(e) => { setName(e.target.value); setSaved(false) }} maxLength={20} placeholder="e.g. Raccoon Fan"
            aria-invalid={!nameOk} aria-describedby="name-help" className="min-h-12 w-full field px-4" />
          <span id="name-help" className="mt-1 block text-sm text-text-muted">
            {nameOk ? 'Shown on leaderboards instead of your email. Use a nickname, not your full name. Leave blank for a random “Learner” name.'
              : '3–20 letters or numbers; spaces, dots, dashes and underscores allowed in the middle.'}
          </span>
        </label>
        {error && <Alert title="Couldn’t save">{error}</Alert>}
        {saved && <p role="status" className="font-bold">Saved.</p>}
        <Button type="submit" className="w-full" disabled={busy || !nameOk}>Save profile</Button>
      </form>

      <section aria-labelledby="ach" className="space-y-3">
        <h2 id="ach" className="text-xl font-extrabold">Achievements</h2>
        <ul className="grid grid-cols-2 gap-3">
          {Object.entries(ACHIEVEMENTS).map(([code, a]) => (
            <li key={code} className={`rounded-2xl p-3 ${earned.has(code) ? 'bg-accent text-on-accent shadow-[0_4px_0_rgb(0_0_0/0.3)]' : 'border-2 border-dashed border-border text-text-muted'}`}>
              <p className="font-extrabold">{a.title}{earned.has(code) ? '' : ' (locked)'}</p>
              <p className="text-sm">{a.how}</p>
            </li>
          ))}
        </ul>
      </section>

      <nav aria-label="Profile">
        <ul className="divide-y-2 divide-border overflow-hidden card">
          {[{ href: '/shop', label: 'Shop' }, ...moreLinks(classPilot)].map((m) => (
            <li key={m.href}><Link href={m.href} className="flex min-h-12 items-center justify-between px-4 font-bold hover:bg-nav-active">{m.label}<span aria-hidden>›</span></Link></li>
          ))}
        </ul>
      </nav>
    </Screen>
  )
}
