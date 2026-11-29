'use client'
import { useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useId, useState, type ReactNode } from 'react'
import { Alert, Button, ProgressBar, Screen } from '@/components/ui'
import { EXAM_OPTIONS, EXAM_PROFILES, scoreOptions, scoreRangeNote, type Exam } from '@/lib/exams'
import { DAILY_GOALS as GOALS } from '@/lib/goals'
import { readPendingInvite, withPendingInvite } from '@/lib/classes'
import { saveDraft, type Draft } from '@/lib/onboardingDraft'
import { rpc, supabase, type Home } from '@/lib/supabase'

const STEPS = ['exam', 'goal', 'date', 'scores', 'daily'] as const
type Step = (typeof STEPS)[number]

function Options<T extends string | number>({ name, legend, value, onChange, options }: {
  name: string; legend: string; value: T | null; onChange: (v: T) => void; options: { value: T; label: ReactNode }[]
}) {
  const uid = useId()
  return (
    <fieldset className="space-y-3">
      <legend className="sr-only">{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className="flex min-h-14 cursor-pointer items-center gap-3 rounded-xl border-2 border-border bg-surface px-4 has-[:checked]:border-text has-[:checked]:bg-surface-muted">
          {/* Explicit name and value: some screen readers announced these as "on". */}
          <input type="radio" name={name} value={String(o.value)} aria-labelledby={`${uid}-${o.value}`} className="size-5 accent-[var(--color-text)]"
            checked={value === o.value} onChange={() => onChange(o.value)} />
          <span id={`${uid}-${o.value}`} className="flex flex-1">{o.label}</span>
        </label>
      ))}
    </fieldset>
  )
}

function Onboarding() {
  const router = useRouter()
  const params = useSearchParams()
  const asked = (STEPS.includes(params.get('step') as Step) ? params.get('step') : 'exam') as Step

  const [exam, setExam] = useState<Exam | null>(null)
  const examLabel = EXAM_PROFILES[exam ?? 'sat'].label
  const [goal, setGoal] = useState<'first' | 'retake' | null>(null)
  const [date, setDate] = useState('')
  const [noDate, setNoDate] = useState(false)
  const [current, setCurrent] = useState('')
  const [target, setTarget] = useState('')
  const [daily, setDaily] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const answered: Record<Step, boolean> = {
    exam: exam !== null,
    goal: goal !== null,
    date: noDate || date !== '',
    scores: target !== '',
    daily: daily !== null,
  }
  // After a refresh the answers are gone: fall back to the first unanswered step.
  const step = STEPS.find((s, k) => k < STEPS.indexOf(asked) && !answered[s]) ?? asked
  const i = STEPS.indexOf(step)
  const canContinue = answered[step]

  async function finish() {
    setBusy(true)
    const draft: Draft = {
      p_exam_target: exam!, p_goal: goal!, p_test_date: noDate ? null : date, p_current: current ? Number(current) : null,
      p_target: Number(target), p_daily_goal: daily!, p_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }
    try {
      // Reading the session makes no network request; guests reach Supabase only when they create their account.
      const { data } = await supabase().auth.getSession()
      if (data.session) {
        // Onboarding runs once per account; an onboarded learner who comes back here just returns to the path.
        if ((await rpc<Home>('get_home')).profile.onboarded) return router.push(withPendingInvite('/learn', readPendingInvite()))
        await rpc('save_onboarding_v2', draft)
        router.push(withPendingInvite('/start', readPendingInvite()))
      }
      else { saveDraft(draft); router.push('/signup') }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  const go = (to: Step) => router.push(`/onboarding?step=${to}`)

  return (
    <Screen className="flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <button aria-label="Back" disabled={i === 0} onClick={() => router.back()} className="grid size-10 place-items-center rounded-full disabled:invisible">←</button>
        <ProgressBar value={i + 1} max={STEPS.length} label="Onboarding progress" />
      </div>

      {step === 'exam' && <>
        <h1 className="text-2xl font-bold">Which test are you preparing for?</h1>
        <Options name="exam" legend="Which test are you preparing for?" value={exam} options={EXAM_OPTIONS}
          onChange={(value) => {
            if (value !== exam) { setCurrent(''); setTarget('') }
            setExam(value)
          }} />
      </>}

      {step === 'goal' && <>
        <h1 className="text-2xl font-bold">Is this your first {examLabel}?</h1>
        <Options name="goal" legend={`Is this your first ${examLabel}?`} value={goal} onChange={setGoal} options={[{ value: 'first', label: 'Yes, it’s my first time' }, { value: 'retake', label: 'No, I’m retaking it' }]} />
      </>}

      {step === 'date' && <>
        <h1 className="text-2xl font-bold">When is your test?</h1>
        <label className="block">
          <span className="mb-2 block text-text-muted">Test date</span>
          <input type="date" value={date} disabled={noDate} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setDate(e.target.value)}
            className="min-h-12 w-full rounded-xl border-2 border-border bg-surface px-4" />
        </label>
        <label className="flex items-center gap-3">
          <input type="checkbox" value="no-date" aria-labelledby="no-date" className="size-5" checked={noDate} onChange={(e) => setNoDate(e.target.checked)} />
          <span id="no-date">I haven’t booked a date yet</span>
        </label>
      </>}

      {step === 'scores' && <>
        <h1 className="text-2xl font-bold">What score are you aiming for?</h1>
        {[['Current or recent score (optional)', current, setCurrent], ['Target score', target, setTarget]].map(([label, v, set]) => (
          <label key={label as string} className="block">
            <span className="mb-2 block text-text-muted">{label as string}</span>
            <select value={v as string} onChange={(e) => (set as (s: string) => void)(e.target.value)} className="min-h-12 w-full rounded-xl border-2 border-border bg-surface px-4">
              <option value="">Select…</option>
              {scoreOptions(exam ?? 'sat').map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
        ))}
        <p className="text-sm text-text-muted">{scoreRangeNote(exam ?? 'sat')}</p>
      </>}

      {step === 'daily' && <>
        <h1 className="text-2xl font-bold">Pick a daily goal</h1>
        <Options name="daily" legend="Daily goal" value={daily} onChange={setDaily} options={GOALS.map((g) => ({
          value: g.pts, label: <span className="flex w-full justify-between"><b>{g.min} min / day</b>{' '}<span className="text-text-muted">{g.label}</span></span>,
        }))} />
      </>}

      {error && <Alert title="Couldn’t save">{error}</Alert>}
      <Button className="mt-auto" disabled={!canContinue || busy} onClick={() => (i < STEPS.length - 1 ? go(STEPS[i + 1]) : finish())}>Continue</Button>
    </Screen>
  )
}

export default function Page() {
  return <Suspense><Onboarding /></Suspense>
}
