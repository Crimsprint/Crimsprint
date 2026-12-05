'use client'
import { useRouter } from 'next/navigation'
import { useEffect, useState, useLayoutEffect } from 'react'
import { Alert, Button, Check, Screen, XIcon } from '@/components/ui'
import { NavIcon, useClassPilot } from '@/components/AppShell'
import { AssignedWorkList } from '@/components/AssignedWorkList'
import { isActionable, type AssignedWork } from '@/lib/classes'
import { requireUser, rpc } from '@/lib/supabase'

type Practice = { due_reviews: number; mistakes: number; timer_passes: number }
// SAT pace (docs/sat-spec.md §2), matching start_session's drill deadline.
const DRILLS = [{ section: 'rw', name: 'Reading and Writing', secs: 71 }, { section: 'math', name: 'Math', secs: 95 }] as const
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`

const Clock = ({ className = '' }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2M9.5 2.5h5" /></svg>
)
const TONES = { primary: 'bg-primary text-on-primary shadow-[0_3px_0_var(--color-primary-edge)]', honey: 'bg-honey text-on-honey shadow-[0_3px_0_var(--color-honey-edge)]',
  success: 'bg-success text-on-success shadow-[0_3px_0_var(--color-success-edge)]' }

/** A practice mode card; the colored icon tile is decorative (the heading names the mode). */
function Card({ title, icon, tone = 'primary', children }: { title: string; icon?: React.ReactNode; tone?: keyof typeof TONES; children: React.ReactNode }) {
  return (
    <section className="space-y-3 card p-4">
      <h2 className="flex items-center gap-3 text-lg font-extrabold">
        {icon && <span aria-hidden className={`grid size-10 shrink-0 place-items-center rounded-xl ${TONES[tone]}`}>{icon}</span>}
        {title}
      </h2>
      {children}
    </section>
  )
}

export default function PracticePage() {
  const router = useRouter()
  const [p, setP] = useState<Practice | null>(null)
  const [pass, setPass] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Next keeps this page alive while a session runs: clear the busy flag when it's hidden, so Start works on return.
  useLayoutEffect(() => () => setBusy(false), [])

  useEffect(() => {
    requireUser().then(() => rpc<Practice>('get_practice')).then(setP).catch((e) => setError(e.message))
  }, [])

  // Class work that still needs doing (pilot accounts only).
  const classPilot = useClassPilot()
  const [assigned, setAssigned] = useState<AssignedWork[]>([])
  useEffect(() => {
    if (!classPilot) return
    rpc<AssignedWork[]>('list_assigned_work', { p_limit: 100 }).then((w) => setAssigned(w.filter(isActionable))).catch(() => {})
  }, [classPilot])

  async function start(args: Record<string, unknown>) {
    setBusy(true)
    setError('')
    try { router.push(`/session/${await rpc<string>('start_session', args)}`) } catch (e) { setError((e as Error).message); setBusy(false) }
  }

  const n = (x: number, one: string) => `${x} ${one}${x === 1 ? '' : 's'}`
  return (
    <Screen wide className="space-y-4">
      <h1 className="text-3xl font-black">Practice</h1>
      {error && <Alert title="Something went wrong">{error}</Alert>}

      {assigned.length > 0 && (
        <Card title="Assigned by your teacher">
          <AssignedWorkList items={assigned} showClass />
        </Card>
      )}

      <Card title="Practice weak skills" icon={<NavIcon name="practice" className="size-6" />}>
        <p className="text-sm text-text-muted">8 questions from your two lowest-mastery skills, pitched at your level.</p>
        <Button className="w-full" disabled={busy} onClick={() => start({ p_mode: 'weak' })}>Start</Button>
      </Card>

      <Card title="Review mistakes" tone="honey" icon={<XIcon className="size-5" />}>
        <p className="text-sm text-text-muted">
          {p === null ? 'Checking…' : p.mistakes ? `${n(p.mistakes, 'question')} you last got wrong. Each one comes back until you get it right (up to 15 per session).`
            : 'No mistakes to review. Anything you miss lands here.'}
        </p>
        <Button className="w-full" variant="secondary" disabled={busy || !p?.mistakes} onClick={() => start({ p_mode: 'mistakes' })}>Review mistakes</Button>
      </Card>

      <Card title="Timed drill" icon={<Clock className="size-6" />}>
        <p className="text-sm text-text-muted">10 medium and hard questions at real SAT pace. The drill ends when the clock runs out.</p>
        {!!p?.timer_passes && (
          <label className="flex min-h-11 items-center gap-3 text-sm font-bold">
            <input type="checkbox" checked={pass} onChange={(e) => setPass(e.target.checked)} />
            Use a timer pass for +50% time ({p.timer_passes} left)
          </label>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {DRILLS.map((d) => (
            <Button key={d.section} disabled={busy} onClick={() => start({ p_mode: 'drill', p_section: d.section, p_pass: pass })}>
              {d.name} · {mmss(10 * d.secs * (pass ? 1.5 : 1))}
            </Button>
          ))}
        </div>
      </Card>

      <Card title="Spaced review" tone="success" icon={<Check className="size-5" />}>
        <p className="text-sm text-text-muted">{p === null ? 'Checking…' : p.due_reviews ? `${n(p.due_reviews, 'question')} due for another look.` : 'Nothing due right now.'}</p>
        <Button className="w-full" variant="secondary" disabled={busy || !p?.due_reviews} onClick={() => start({ p_mode: 'review' })}>Review {p?.due_reviews || ''} due</Button>
      </Card>
    </Screen>
  )
}
