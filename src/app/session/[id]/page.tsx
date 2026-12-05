'use client'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { Suspense, useEffect, useId, useRef, useState } from 'react'
import { Alert, Button, Check, ProgressBar, Screen, XIcon } from '@/components/ui'
import { Tex } from '@/components/Tex'
import { MathTools } from '@/components/MathTools'
import { Avatar } from '@/components/Avatar'
import { Mascot } from '@/components/Mascot'
import { ReportItem } from '@/components/ReportItem'
import { ACHIEVEMENTS } from '@/lib/achievements'
import type { AvatarSource } from '@/lib/avatar'
import { rpc, supabase } from '@/lib/supabase'

type Item = {
  id: string; kind: 'mcq' | 'spr'; passage: string | null; stem: string; tier: string; skill: string; section: 'rw' | 'math'
  choices: { id: string; text: string }[] | null
}
type Next = { done: true } | {
  done: false; index: number; total: number; mode: string; mistakes_left: number | null; item: Item
  deadline: string | null; server_now: string  // timed drills only
}
type Feedback = { done: boolean; correct?: boolean; correct_answer?: string; explanation?: string; rationale?: string | null; mistakes_left?: number | null }
type Summary = {
  mode: string; status: string; passed: boolean; points: number; correct: number; total: number; planned: number; ms: number; skill: string | null
  mastery_before: number; mastery_after: number | null; missed: number; streak: number; today_points: number; daily_goal: number
  domains: { domain: string; mastery: number }[] | null
}
const LETTERS = ['A', 'B', 'C', 'D']
// SAT grid-in characters; length is checked by the server (5, or 6 with a minus sign).
const SPR_CHARS = /^-?[0-9./]*$/

/** Drill clock. `skew` corrects for the device clock differing from the server's. */
function Countdown({ deadline, skew, onExpire }: { deadline: number; skew: number; onExpire: () => void }) {
  const left = () => Math.max(0, Math.ceil((deadline - (Date.now() + skew)) / 1000))
  const [secs, setSecs] = useState(left)
  useEffect(() => {
    const t = setInterval(() => {
      const s = left()
      setSecs(s)
      if (s === 0) { clearInterval(t); onExpire() }
    }, 1000)
    return () => clearInterval(t)
  })
  return (
    <span role="timer" aria-label={`${Math.floor(secs / 60)} minutes ${secs % 60} seconds left`}
      className={`shrink-0 rounded-lg px-2 py-1 text-sm tabular-nums ${secs < 60 ? 'bg-primary font-bold text-on-primary' : 'font-bold'}`}>
      {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}{secs < 60 && <span className="sr-only"> (under a minute)</span>}
    </span>
  )
}

function SessionPlayer() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const [cur, setCur] = useState<Extract<Next, { done: false }> | null>(null)
  const [answer, setAnswer] = useState('')
  const [fb, setFb] = useState<Feedback | null>(null)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const shownAt = useRef(0)
  const [skew, setSkew] = useState(0)
  const [expired, setExpired] = useState(false)
  const continueRef = useRef<HTMLButtonElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const answers = useRef<HTMLDivElement>(null)
  const question = useRef<HTMLParagraphElement>(null)
  const [sheetH, setSheetH] = useState(0)
  const uid = useId()

  // Bumped to fetch the next item.
  const [step, setStep] = useState(0)
  const next = () => setStep((n) => n + 1)

  useEffect(() => {
    let live = true
    rpc<Next>('next_item', { p_session: id }).then(async (n) => {
      if (!live) return
      setFb(null)
      setAnswer('')
      if (n.done) {
        setCur(null)
        const sm = await rpc<Summary>('complete_session', { p_session: id })
        if (live) setSummary(sm)
      } else {
        setCur(n)
        setSkew(Date.parse(n.server_now) - Date.now())
        shownAt.current = Date.now()
      }
    }).catch((e) => live && setError(e instanceof Error ? e.message : String(e)))
    return () => { live = false }
  }, [id, step])
  useEffect(() => { if (fb) continueRef.current?.focus() }, [fb])
  // Each new question takes focus, so keyboard and screen-reader users start from it rather than a removed button.
  useEffect(() => { if (cur) question.current?.focus() }, [cur])
  // The bottom sheet grows with feedback; the page pads itself by the sheet's real height.
  useEffect(() => {
    const el = sheet.current
    if (!el) return
    const ro = new ResizeObserver(() => setSheetH(el.offsetHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [cur])
  // When feedback opens, scroll so the answer choices sit above the sheet (top first if they can't all fit).
  useEffect(() => {
    const box = answers.current?.getBoundingClientRect()
    if (!fb || !box) return
    const over = Math.min(box.bottom - (innerHeight - sheetH) + 16, box.top - 16)
    if (over > 0) scrollBy({ top: over, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [fb, sheetH])
  // A drill whose clock ran out ends here, with whatever was answered in time.
  useEffect(() => {
    if (!expired) return
    rpc<Summary>('complete_session', { p_session: id }).then((sm) => { setCur(null); setSummary(sm) })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }, [expired, id])

  async function submit() {
    if (!cur || !answer || busy) return
    setBusy(true)
    try {
      const r = await rpc<Feedback>('submit_answer', { p_session: id, p_response: answer, p_ms: Date.now() - shownAt.current })
      if (cur.mode === 'diagnostic') next()  // no feedback during the diagnostic
      else setFb(r)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (/time is up/.test(msg)) setExpired(true)
      else setError(msg)
    } finally {
      setBusy(false)
    }
  }

  if (error) return <Screen><Alert title="Something went wrong">{error}</Alert><Link href="/learn" className="mt-4 inline-block underline">Back to your path</Link></Screen>
  if (summary) return <Completion s={summary} sessionId={id} onDone={() => router.push(summary.mode === 'assignment' ? '/classes' : '/learn')} />
  if (!cur) return <Screen><p aria-live="polite">Loading…</p></Screen>

  const { item } = cur
  const letterOf = (choiceId: string) => LETTERS[item.choices?.findIndex((c) => c.id === choiceId) ?? -1]
  const keyText = fb?.correct_answer && item.choices
    ? `${letterOf(fb.correct_answer)}) ${item.choices.find((c) => c.id === fb.correct_answer)?.text}` : fb?.correct_answer

  return (
    <div className="flex min-h-dvh flex-col">
      <Screen className="flex flex-col gap-5">
        <div className="flex items-center gap-3">
          <Link href={cur.mode === 'assignment' ? '/classes' : '/learn'} aria-label={cur.mode === 'assignment' ? 'Leave for now (your answers are saved)' : 'Quit session'} className="grid size-10 shrink-0 place-items-center rounded-full"><XIcon className="size-5" /></Link>
          <ProgressBar value={cur.index + (fb ? 1 : 0)} max={cur.total} label={`Question ${cur.index + 1} of ${cur.total}`} />
          {cur.deadline && cur.mode !== 'assignment' && <Countdown deadline={Date.parse(cur.deadline)} skew={skew} onExpire={() => setExpired(true)} />}
          {cur.mistakes_left != null && (() => {
            const left = fb?.mistakes_left ?? cur.mistakes_left
            return <span className="shrink-0 rounded-full bg-brand-tint px-2.5 py-1 text-sm font-extrabold" aria-label={`${left} mistakes left`}>{left} ✕ left</span>
          })()}
        </div>
        <p ref={question} tabIndex={-1} className="text-xs font-extrabold uppercase tracking-widest text-text-muted">{cur.mode === 'diagnostic' ? `Diagnostic · ${cur.index + 1} of ${cur.total}` : item.skill} · <span className="capitalize">{item.tier}</span></p>

        {item.passage && <Tex text={item.passage} className="card p-4 leading-relaxed" />}
        <Tex text={item.stem} className="text-xl font-extrabold leading-snug" />
        {item.section === 'math' && <MathTools />}

        <div ref={answers}>
          {item.kind === 'mcq' ? (
            <fieldset disabled={!!fb} className="space-y-3">
              <legend className="sr-only">Answer choices</legend>
              {item.choices!.map((c, i) => {
                const isKey = fb && c.id === fb.correct_answer
                const isWrongPick = fb && !fb.correct && c.id === answer
                return (
                  <label key={c.id} className={`flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border-2 border-b-4 px-4 py-3 font-bold has-[:focus-visible]:outline-[3px] has-[:focus-visible]:outline-solid has-[:focus-visible]:outline-focus motion-safe:transition-colors ${
                    isKey ? 'border-success bg-success-tint text-on-success-tint' : isWrongPick ? 'border-on-danger-tint bg-danger-tint text-on-danger-tint'
                      : 'border-border bg-surface hover:bg-nav-active has-[:checked]:border-nav-active-border has-[:checked]:bg-nav-active'}`}>
                    {/* Named by the letter shown on screen; the shuffled choice's id is only used for grading. */}
                    <input type="radio" name="choice" value={LETTERS[i]} checked={answer === c.id} onChange={() => setAnswer(c.id)} className="sr-only"
                      aria-labelledby={`${uid}-l${i} ${uid}-t${i}`} />
                    <span id={`${uid}-l${i}`} className="grid size-8 shrink-0 place-items-center rounded-xl border-2 border-current text-sm font-extrabold">{LETTERS[i]}</span>
                    <Tex id={`${uid}-t${i}`} text={c.text} className="flex-1" />
                    {isKey && <><Check className="size-5" /><span className="sr-only">Correct answer</span></>}
                    {isWrongPick && <><XIcon className="size-5" /><span className="sr-only">Your answer</span></>}
                  </label>
                )
              })}
            </fieldset>
          ) : (
            <label className="block">
              <span className="mb-2 block text-sm text-text-muted">Enter your answer (up to 5 characters, 6 if negative; fractions like 2/3 or decimals like .6667)</span>
              <input inputMode="decimal" autoComplete="off" maxLength={6} value={answer} disabled={!!fb}
                onChange={(e) => SPR_CHARS.test(e.target.value) && setAnswer(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && submit()}
                className="min-h-14 w-40 field px-4 text-xl font-bold" />
            </label>
          )}
        </div>
        <div aria-hidden style={{ height: sheetH }} />
      </Screen>

      <div ref={sheet} className="fixed inset-x-0 bottom-0 border-t-2 border-border bg-surface">
        <div className="mx-auto max-h-[65dvh] max-w-xl overflow-y-auto px-4 py-4" aria-live="polite">
          {fb ? (
            <div className={`-mx-4 -my-4 px-4 py-5 motion-safe:animate-rise ${fb.correct ? 'bg-success-tint text-on-success-tint' : 'bg-danger-tint text-on-danger-tint'}`}>
              <div className="flex items-center gap-3">
                <span className={`grid size-10 shrink-0 place-items-center rounded-full ${fb.correct ? 'bg-success text-on-success' : 'bg-danger text-on-danger'}`}>
                  {fb.correct ? <Check className="size-5" /> : <XIcon className="size-5" />}
                </span>
                <p className="text-2xl font-black">{fb.correct ? 'Correct' : 'Incorrect'}</p>
                {!fb.correct && <>
                  <p className="text-sm">{fb.mistakes_left === 0 ? 'That was the last mistake. You can try again right away.' : 'Not quite. You’ll get the next one.'}</p>
                  <Mascot pose="encouraging" size={48} className="ml-auto" />
                </>}
              </div>
              {!fb.correct && <div className="mt-2"><span className="font-bold">Correct answer:</span><Tex text={keyText ?? ''} /></div>}
              {!fb.correct && fb.rationale && <p className="mt-2"><span className="font-bold">Why your choice is wrong: </span>{fb.rationale}</p>}
              <details className="mt-2" open={!fb.correct}>
                <summary className="cursor-pointer font-extrabold">Explanation</summary>
                <Tex text={fb.explanation ?? ''} className="mt-1 max-h-40 overflow-y-auto" />
              </details>
              <div className="mt-2"><ReportItem itemId={item.id} /></div>
              <Button ref={continueRef} variant={fb.correct ? 'success' : 'primary'} className="mt-4 w-full" onClick={next}>Continue</Button>
            </div>
          ) : (
            <Button className="w-full" disabled={!answer || busy} onClick={submit}>{busy ? 'Checking…' : 'Check'}</Button>
          )}
        </div>
      </div>
    </div>
  )
}

export default function SessionPage() {
  return <Suspense><SessionPlayer /></Suspense>
}

function Completion({ s, sessionId, onDone }: { s: Summary; sessionId: string; onDone: () => void }) {
  const [earned, setEarned] = useState<string[]>([])
  const [avatar, setAvatar] = useState<AvatarSource>()
  useEffect(() => {
    let active = true
    rpc<AvatarSource>('get_my_avatar').then((value) => { if (active) setAvatar(value) }).catch(() => {})
    return () => { active = false }
  }, [])
  useEffect(() => {
    // Achievements the triggers awarded during this session.
    supabase().from('sessions').select('created_at').eq('id', sessionId).single()
      .then(({ data }) => data && supabase().from('achievements').select('code').gte('earned_at', data.created_at))
      .then((r) => r?.data && setEarned(r.data.map((a) => a.code)))
  }, [sessionId])
  const mins = Math.floor(s.ms / 60000), secs = Math.round((s.ms % 60000) / 1000)
  const pct = (x: number) => `${Math.round(x * 100)}%`
  const title = s.mode === 'diagnostic' ? 'Diagnostic complete'
    : s.status === 'failed' ? 'Out of mistakes for this lesson'
    : s.mode === 'unit_test' ? (s.passed ? 'Unit test passed!' : 'Not quite: 8 of 10 passes the unit test')
    : s.mode === 'unit_practice' ? 'Practice complete'
    : s.mode === 'drill' ? (s.total < s.planned ? 'Time’s up!' : 'Drill complete')
    : s.mode === 'mistakes' ? 'Mistakes reviewed'
    : s.mode === 'assignment' ? (s.total < s.planned ? 'Assignment closed' : 'Assignment complete!')
    : s.passed ? 'Level complete!' : 'Lesson complete'
  const cheer = (s.status === 'completed' && (s.passed || !['lesson', 'unit_test'].includes(s.mode))) || earned.some((c) => c.startsWith('streak_'))
  return (
    <Screen className="space-y-6">
      <div className="flex items-center gap-4">
        <span className={`shrink-0 rounded-full bg-brand-tint p-1.5 ${cheer ? 'motion-safe:animate-cheer' : ''}`}><Avatar {...avatar} size={88} alt="Your avatar" /></span>
        <div>
          <h1 className="text-3xl font-black leading-tight">{title}</h1>
          {!cheer && <p className="text-text-muted">Every miss is a question you’ll get right next time.</p>}
        </div>
      </div>
      {s.mode === 'drill' && <p>You answered {s.total} of {s.planned} questions in time.</p>}
      {s.mode === 'assignment' && <p>You answered {s.total} of {s.planned} questions. Your teacher sees your class results.</p>}
      {s.status === 'failed' && <p>No lockout: take a short break, then try the lesson again. Every miss is in your review queue.</p>}
      <dl className="grid grid-cols-2 gap-3">
        {/* Each stat is a tile with a colored label band. */}
        {([
          ['Points', `+${s.points}`, 'bg-honey text-on-honey border-honey'],
          ['Accuracy', `${s.correct}/${s.total}`, 'bg-success text-on-success border-success'],
          ['Time', `${mins}m ${secs}s`, 'bg-primary text-on-primary border-primary'],
          ['Avg per question', s.total ? `${Math.round(s.ms / s.total / 1000)}s` : '–', 'bg-locked-bg text-on-locked border-border'],
          ['Streak', `${s.streak} day${s.streak === 1 ? '' : 's'}`, 'bg-honey text-on-honey border-honey'],
          ['Today', `${s.today_points}/${s.daily_goal} pts`, 'bg-locked-bg text-on-locked border-border'],
        ] as const).map(([k, v, tone], i) => (
          <div key={k} className={`overflow-hidden rounded-2xl border-2 border-b-4 bg-surface motion-safe:animate-rise ${tone.split(' ')[2]}`} style={{ animationDelay: `${i * 60}ms` }}>
            <dt className={`px-3 py-1 text-xs font-extrabold uppercase tracking-wider ${tone.split(' ').slice(0, 2).join(' ')}`}>{k}</dt>
            <dd className="bg-surface px-3 py-3 text-2xl font-black">{v}</dd>
          </div>
        ))}
      </dl>
      {s.skill && s.mastery_after != null && (
        <p className="card p-4"><span className="font-extrabold">{s.skill}:</span> mastery {pct(s.mastery_before)} → {pct(s.mastery_after)}</p>
      )}
      {s.domains && (
        <section className="space-y-3">
          <h2 className="font-extrabold">Starting mastery by domain</h2>
          {s.domains.map((d) => (
            <div key={d.domain}>
              <div className="flex justify-between text-sm"><span>{d.domain}</span><span>{pct(d.mastery)}</span></div>
              <ProgressBar value={Math.round(d.mastery * 100)} max={100} label={`${d.domain} mastery`} />
            </div>
          ))}
        </section>
      )}
      {earned.map((c) => ACHIEVEMENTS[c] && (
        <div key={c} role="status" className="rounded-2xl bg-accent p-4 text-on-accent shadow-[0_4px_0_rgb(0_0_0/0.35)] motion-safe:animate-rise">
          <p className="text-sm uppercase tracking-wide">Achievement unlocked</p>
          <p className="text-xl font-black">{ACHIEVEMENTS[c].title}</p>
          <p>{ACHIEVEMENTS[c].how}</p>
        </div>
      ))}
      {s.missed > 0 && <p className="text-text-muted">{s.missed} missed question{s.missed > 1 ? 's' : ''} added to your review queue for tomorrow.</p>}
      <Button className="w-full" onClick={onDone} autoFocus>Continue</Button>
    </Screen>
  )
}
