'use client'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useRefreshAvatar } from '@/components/AppShell'
import { Avatar } from '@/components/Avatar'
import { CrownBadge, CrownIcon, useCrownTimeLeft } from '@/components/Crown'
import { Alert, Button, Screen } from '@/components/ui'
import type { AvatarSource } from '@/lib/avatar'
import { crownBanner, type CrownRules } from '@/lib/crownBanner'
import { EXAM_PROFILES, type Exam } from '@/lib/exams'
import { timeLeft, utcDate } from '@/lib/dates'
import { requireUser, rpc } from '@/lib/supabase'

type Champion = { profile_key: string; name: string; crown_expires_at: string }
type Member = AvatarSource & { profile_key: string; exam_target: Exam; name: string; points: number; me: boolean }
type RankedLeague = {
  opted_out: false; tier: number; tier_name: string; week_end: string; promote: number; demote: number; members: Member[]
  previous_champion: Champion | null; crown_rules: CrownRules
}
type League = { opted_out: true } | RankedLeague

// Visual only: each row also says its zone in screen-reader text.
function Divider({ up }: { up: boolean }) {
  return (
    <div aria-hidden className="flex items-center gap-3 px-4 py-2">
      <span className={`h-0.5 flex-1 ${up ? 'bg-zone-up' : 'bg-zone-down'}`} />
      <span className={`rounded-full px-3 py-0.5 text-xs font-extrabold uppercase tracking-wide ${up ? 'bg-success text-on-success' : 'bg-locked-bg text-on-locked'}`}>
        {up ? '▲ Promotion zone' : '▼ Demotion zone'}
      </span>
      <span className={`h-0.5 flex-1 ${up ? 'bg-zone-up' : 'bg-zone-down'}`} />
    </div>
  )
}

function CrownRace({ members, previous_champion: previous, week_end, crown_rules }: RankedLeague) {
  const left = useCrownTimeLeft(previous?.crown_expires_at)
  const { title, detail } = crownBanner(week_end, crown_rules, members)
  return <section aria-labelledby="crown-race" className="flex items-start gap-3 card p-4">
    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-honey text-on-honey shadow-[0_3px_0_var(--color-honey-edge)]"><CrownIcon className="size-5" /></span>
    <div>
      <h2 id="crown-race" className="font-extrabold">{title}</h2>
      {detail && <p className="text-sm text-text-muted">{detail}</p>}
      {previous && left && !members.some((member) => member.profile_key === previous.profile_key) && (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm">
          <CrownIcon className="size-4" /> Last week’s champion
          <Link className="font-bold underline underline-offset-2" href={`/leaderboards/profile?learner=${encodeURIComponent(previous.profile_key)}`}>{previous.name}</Link>
        </p>
      )}
    </div>
  </section>
}

export default function Leaderboards() {
  const [league, setLeague] = useState<League | null>(null)
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const refreshAvatar = useRefreshAvatar()

  useEffect(() => {
    requireUser().then(() => rpc<League>('get_league_v3_with_crown_rules')).then(setLeague).catch((e) => setError(e.message))
  }, [version])

  async function optOut(v: boolean) {
    try {
      await rpc('set_leagues_opt_out', { p_opt_out: v })
      refreshAvatar()
      setLeague(null)
      setVersion((v) => v + 1)
    } catch (e) { setError((e as Error).message) }
  }

  if (error) return <Screen wide><Alert title="Couldn’t load leagues">{error}</Alert></Screen>
  if (!league) return <Screen wide><p aria-live="polite">Loading…</p></Screen>

  if (league.opted_out) return (
    <Screen wide className="space-y-4">
      <h1 className="text-3xl font-black">Leagues are off</h1>
      <p className="text-text-muted">You won’t appear on weekly leaderboards.</p>
      <Button onClick={() => optOut(false)}>Join leagues</Button>
    </Screen>
  )

  const n = league.members.length
  // Same zones as join_league: the top 7 with points move up, the bottom 5 (below rank 7) move down.
  const upTo = Math.min(league.promote, league.members.filter((m) => m.points > 0).length)
  const downFrom = league.demote ? Math.max(7, n - league.demote) : n
  return (
    <Screen wide className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-3xl font-black">{league.tier_name} League</h1>
        <p className="rounded-full bg-honey px-3 py-1 text-sm font-extrabold text-on-honey">{timeLeft(utcDate(league.week_end))} left this week</p>
      </div>
      <p className="text-text-muted">
        Ranked by points this week.{league.promote > 0 && ` Top ${league.promote} move up.`}{league.demote > 0 && ` Bottom ${league.demote} move down.`}
      </p>
      <CrownRace {...league} />
      <ol className="overflow-hidden card">
        {league.members.map((m, i) => (
          <li key={m.profile_key}>
            {i === downFrom && i > 0 && <Divider up={false} />}
            <Link href={m.me ? '/profile' : `/leaderboards/profile?learner=${encodeURIComponent(m.profile_key)}`}
              className={`flex min-h-14 items-center gap-2 px-3 py-3 hover:bg-nav-active focus-visible:-outline-offset-4 sm:gap-3 sm:px-4 ${m.me ? 'bg-brand-tint font-extrabold' : 'font-bold'}`}>
              <span className={`grid size-7 shrink-0 place-items-center rounded-full text-sm font-extrabold tabular-nums ${['bg-honey text-on-honey', 'bg-locked-bg text-on-locked', 'bg-surface-muted text-text'][i] ?? ''}`}>{i + 1}</span>
              <Avatar {...m} size={32} />
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span className="truncate">{m.name}{m.me && ' (you)'}</span>
                <CrownBadge expiresAt={m.crown_expires_at} compact />
                <span className="shrink-0 rounded-md border-2 border-border px-1 text-[10px] font-extrabold text-text-muted">{EXAM_PROFILES[m.exam_target ?? 'sat'].tag}</span>
                {i < upTo && <span className="sr-only">, promotion zone</span>}
                {i >= downFrom && <span className="sr-only">, demotion zone</span>}
              </span>
              <span className="shrink-0 font-extrabold tabular-nums">{m.points} pts</span>
            </Link>
            {i === upTo - 1 && i < n - 1 && <Divider up />}
          </li>
        ))}
      </ol>
      <button onClick={() => optOut(true)} className="min-h-11 text-sm font-bold underline decoration-2 underline-offset-4">Leave leagues</button>
    </Screen>
  )
}
