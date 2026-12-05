'use client'
import Link from 'next/link'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { Alert, Button, Screen } from '@/components/ui'
import {
  MAX_QUESTIONS, TIERS, practiceProblem, wallOf, wallTimeMatches,
  type Assignment, type AssignmentOptions, type Fold, type SkillOption, type Tier,
} from '@/lib/classes'
import { requireUser, rpc } from '@/lib/supabase'

const input = 'min-h-12 w-full rounded-xl border-2 border-border bg-surface px-4'
const card = 'space-y-3 rounded-2xl border-2 border-border bg-surface p-4'
const choice = 'flex min-h-12 items-center gap-3 rounded-xl border-2 border-border px-3 has-[:checked]:border-nav-active-border has-[:checked]:bg-nav-active has-[:disabled]:opacity-50'
const SECTION = { rw: 'Reading and Writing', math: 'Math' } as const
const TIER_LABEL: Record<Tier, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' }
const key = (skill: string, tier: Tier) => `${skill}|${tier}`
const sentence = (m: string) => m.charAt(0).toUpperCase() + m.slice(1) + (/[.!?]$/.test(m) ? '' : '.')

type Form = {
  title: string; instructions: string; work_type: 'homework' | 'classwork'; exam: 'sat' | 'psat'
  kind: 'practice' | 'module'; levels: string[]; question_count: number; section: 'rw' | 'math'
  opens_local: string; opens_fold: Fold; due_local: string; due_fold: Fold; allow_late: boolean
}

function Radio({ name, checked, onChange, disabled, children }: { name: string; checked: boolean; onChange: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <label className={choice}>
      <input type="radio" name={name} checked={checked} onChange={onChange} disabled={disabled} className="size-5" />
      <span>{children}</span>
    </label>
  )
}

/** A datetime-local field in the class zone that asks which one when clocks fall back, and refuses times that don't exist. */
function WhenField({ label, value, fold, onChange, onFold, zone }: {
  label: string; value: string; fold: Fold; onChange: (v: string) => void; onFold: (f: Fold) => void; zone: string
}) {
  const id = useId()
  const matches = value ? wallTimeMatches(value, zone) : 1
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="font-semibold">{label}</label>
      <input id={id} type="datetime-local" className={input} value={value} onChange={(e) => onChange(e.target.value)}
        aria-describedby={matches !== 1 ? `${id}-dst` : undefined} />
      {matches === 0 && <p id={`${id}-dst`} className="text-sm font-semibold">⚠ This time is skipped when clocks spring forward in {zone}. Pick another time.</p>}
      {matches === 2 && (
        <fieldset id={`${id}-dst`} className="space-y-2">
          <legend className="text-sm">This time happens twice when clocks fall back in {zone}. Which one?</legend>
          <Radio name={`${id}-fold`} checked={fold === 'earlier'} onChange={() => onFold('earlier')}>The first one (before clocks go back)</Radio>
          <Radio name={`${id}-fold`} checked={fold === 'later'} onChange={() => onFold('later')}>The second one (after clocks go back)</Radio>
        </fieldset>
      )}
    </div>
  )
}

function SkillPicker({ skills, levels, onToggle }: { skills: SkillOption[]; levels: Set<string>; onToggle: (k: string) => void }) {
  const domains = useMemo(() => {
    const out: { section: 'rw' | 'math'; id: string; name: string; skills: SkillOption[] }[] = []
    for (const s of skills) {
      const last = out[out.length - 1]
      if (last?.id === s.domain_id) last.skills.push(s)
      else out.push({ section: s.section, id: s.domain_id, name: s.domain_name, skills: [s] })
    }
    return out
  }, [skills])
  return (
    <div className="space-y-2">
      {domains.map((d, i) => {
        const chosen = d.skills.reduce((n, s) => n + TIERS.filter((t) => levels.has(key(s.id, t))).length, 0)
        return (
          <div key={d.id}>
            {(i === 0 || domains[i - 1].section !== d.section) && <h3 className="mt-3 mb-2 font-semibold">{SECTION[d.section]}</h3>}
            <details className="rounded-xl border-2 border-border" open={chosen > 0}>
              <summary className="flex min-h-12 cursor-pointer items-center justify-between gap-2 px-3 font-semibold">
                {d.name}{chosen > 0 && <span className="text-sm text-text-muted">{chosen} chosen</span>}
              </summary>
              <ul className="divide-y divide-border border-t-2 border-border">
                {d.skills.map((s) => (
                  <li key={s.id} className="space-y-2 p-3">
                    <p>{s.name}</p>
                    <div className="flex flex-wrap gap-2" role="group" aria-label={`${s.name} difficulty`}>
                      {TIERS.map((t) => {
                        const on = levels.has(key(s.id, t)), n = s.counts[t]
                        return (
                          <button key={t} type="button" aria-pressed={on} disabled={!n && !on} onClick={() => onToggle(key(s.id, t))}
                            className={`min-h-11 rounded-lg border-2 px-3 text-sm font-semibold disabled:opacity-40 ${on ? 'border-nav-active-border bg-nav-active' : 'border-border'}`}>
                            {on && '✓ '}{TIER_LABEL[t]} <span className="font-normal text-text-muted">({n})</span>
                          </button>
                        )
                      })}
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          </div>
        )
      })}
    </div>
  )
}

function Composer() {
  const { id: classId } = useParams<{ id: string }>()
  const params = useSearchParams()
  const router = useRouter()
  const titleId = useId(), notesId = useId(), countId = useId()
  const [initial] = useState<string | null>(() => params.get('a'))
  const [aid, setAid] = useState<string | null>(initial)
  const [options, setOptions] = useState<AssignmentOptions | null>(null)
  const [form, setForm] = useState<Form | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    requireUser().then(async () => {
      const opts = await rpc<AssignmentOptions>('get_assignment_options', { p_class_id: classId })
      const zone = opts.timezone
      let f: Form
      if (initial) {
        const a = await rpc<Assignment>('get_class_assignment', { p_assignment_id: initial })
        if (a.state !== 'draft' || a.class_id !== classId) { router.replace(`/classes/${classId}`); return }
        f = {
          title: a.title, instructions: a.instructions ?? '', work_type: a.work_type, exam: a.exam, kind: a.kind,
          levels: (a.skills ?? []).map((s) => key(s.skill_id, s.tier)), question_count: a.question_count ?? 10,
          section: a.section ?? 'rw', opens_local: a.opens_local ?? '', opens_fold: a.opens_fold ?? null,
          due_local: a.due_local ?? '', due_fold: a.due_fold ?? null, allow_late: a.allow_late,
        }
      } else {
        const hour = Math.ceil(Date.now() / 3_600_000) * 3_600_000
        f = {
          title: '', instructions: '', work_type: 'homework', exam: 'sat', kind: 'practice', levels: [], question_count: 10,
          section: 'rw', opens_local: wallOf(hour, zone), opens_fold: null,
          due_local: `${wallOf(hour + 7 * 86_400_000, zone).slice(0, 10)}T23:59`, due_fold: null, allow_late: false,
        }
      }
      setOptions(opts)
      setForm(f)
    }).catch((e) => setError(sentence((e as Error).message)))
  }, [classId, initial, router])

  if (!options || !form) return <Screen wide>{error ? <Alert title="Can’t open the composer">{error}</Alert> : <p aria-live="polite">Loading…</p>}</Screen>

  const zone = options.timezone
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm({ ...form, [k]: v })
  const levels = new Set(form.levels)
  const levelList = form.levels.map((k) => { const [skill_id, tier] = k.split('|'); return { skill_id, tier: tier as Tier } })
  const content = form.kind === 'practice'
    ? practiceProblem(levelList, form.question_count, options.skills)
    : options.modules[form.section].ready ? null : 'There aren’t enough questions for a full module in this section yet.'
  const schedule = !form.opens_local || !form.due_local ? 'Set an open and due time.'
    : [form.opens_local, form.due_local].some((v) => wallTimeMatches(v, zone) === 0) ? 'Pick times that exist in the class time zone.'
    : (wallTimeMatches(form.opens_local, zone) === 2 && !form.opens_fold) || (wallTimeMatches(form.due_local, zone) === 2 && !form.due_fold)
      ? 'Choose which repeated time you mean.'
    : form.due_local <= form.opens_local ? 'The due time must be after the open time.' : null
  const publishProblem = !form.title.trim() ? 'Add a title.' : content ?? schedule

  const payload = () => ({
    title: form.title, instructions: form.instructions || null, work_type: form.work_type, exam: form.exam, kind: form.kind,
    ...(form.kind === 'practice' ? { skills: levelList.length ? levelList : null, question_count: form.question_count } : { section: form.section }),
    opens_local: form.opens_local || null, opens_fold: wallTimeMatches(form.opens_local, zone) === 2 ? form.opens_fold : null,
    due_local: form.due_local || null, due_fold: wallTimeMatches(form.due_local, zone) === 2 ? form.due_fold : null,
    allow_late: form.allow_late,
  })

  async function save(): Promise<string> {
    const id = await rpc<string>('save_class_assignment_draft', { p_class_id: classId, p_assignment_id: aid, p_draft: payload() })
    if (!aid) { setAid(id); router.replace(`/classes/${classId}/assign?a=${id}`) }
    return id
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('')
    try { await fn() } catch (e) { setError(sentence((e as Error).message)) }
    setBusy(false)
  }

  return (
    <Screen wide className="space-y-6">
      <div>
        <Link href={`/classes/${classId}`} className="text-sm font-semibold underline">← Back to class</Link>
        <h1 className="mt-2 text-2xl font-bold">{aid ? 'Edit draft' : 'New assignment'}</h1>
        <p className="text-sm text-text-muted">Times are in the class time zone, {zone}.</p>
      </div>
      {notice && <p role="status" className="font-semibold">{notice}</p>}
      {error && <Alert title="Couldn’t save">{error}</Alert>}

      <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); run(async () => { await save(); setNotice('Draft saved.') }) }}>
        <section className={card}>
          <label htmlFor={titleId} className="font-semibold">Title</label>
          <input id={titleId} className={input} maxLength={100} value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="e.g. Linear equations warm-up" />
          <label htmlFor={notesId} className="block font-semibold">Instructions <span className="font-normal text-text-muted">(optional)</span></label>
          <textarea id={notesId} className={`${input} min-h-24 py-3`} maxLength={2000} value={form.instructions} onChange={(e) => set('instructions', e.target.value)} />
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="mb-2 font-semibold">Type</legend>
            <Radio name="work" checked={form.work_type === 'homework'} onChange={() => set('work_type', 'homework')}>Homework</Radio>
            <Radio name="work" checked={form.work_type === 'classwork'} onChange={() => set('work_type', 'classwork')}>Classwork</Radio>
          </fieldset>
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="mb-2 font-semibold">Exam</legend>
            <Radio name="exam" checked={form.exam === 'sat'} onChange={() => set('exam', 'sat')}>SAT</Radio>
            <Radio name="exam" checked={form.exam === 'psat'} onChange={() => set('exam', 'psat')}>PSAT</Radio>
          </fieldset>
          {form.exam === 'psat' && <p className="text-sm text-text-muted">PSAT work uses the same question bank as the SAT, which includes a few topics the PSAT doesn’t test. Check the skills you choose.</p>}
        </section>

        <section className={card}>
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="mb-2 font-semibold">Content</legend>
            <Radio name="kind" checked={form.kind === 'practice'} onChange={() => set('kind', 'practice')}>Skill practice</Radio>
            <Radio name="kind" checked={form.kind === 'module'} onChange={() => set('kind', 'module')}>Timed module</Radio>
          </fieldset>
          {form.kind === 'practice' ? (
            <>
              <p className="text-sm text-text-muted">Choose skills and difficulty levels. Numbers show how many questions are available. Questions are spread evenly across your choices.</p>
              <SkillPicker skills={options.skills} levels={levels}
                onToggle={(k) => set('levels', levels.has(k) ? form.levels.filter((x) => x !== k) : [...form.levels, k])} />
              <label htmlFor={countId} className="block font-semibold">Number of questions</label>
              <input id={countId} type="number" inputMode="numeric" min={1} max={MAX_QUESTIONS} className={`${input} max-w-32`}
                value={form.question_count} onChange={(e) => set('question_count', Math.trunc(Number(e.target.value)))} />
            </>
          ) : (
            <fieldset className="space-y-2">
              <legend className="sr-only">Section</legend>
              {(['rw', 'math'] as const).map((s) => (
                <Radio key={s} name="section" checked={form.section === s} onChange={() => set('section', s)} disabled={!options.modules[s].ready}>
                  {SECTION[s]}: {options.modules[s].slots} questions, {options.modules[s].minutes} minutes{!options.modules[s].ready && ' (not enough questions yet)'}
                </Radio>
              ))}
              <p className="text-sm text-text-muted">One full first module with the usual mix of difficulties and the normal time limit.</p>
            </fieldset>
          )}
          {content && <p className="text-sm font-semibold">⚠ {content}</p>}
        </section>

        <section className={card}>
          <h2 className="font-semibold">Schedule</h2>
          <WhenField label="Opens" zone={zone} value={form.opens_local} fold={form.opens_fold}
            onChange={(v) => setForm({ ...form, opens_local: v, opens_fold: null })} onFold={(f) => set('opens_fold', f)} />
          <WhenField label="Due" zone={zone} value={form.due_local} fold={form.due_fold}
            onChange={(v) => setForm({ ...form, due_local: v, due_fold: null })} onFold={(f) => set('due_fold', f)} />
          <label className={choice}>
            <input type="checkbox" checked={form.allow_late} onChange={(e) => set('allow_late', e.target.checked)} className="size-5" />
            <span>Accept late work after the due time</span>
          </label>
          {schedule && <p className="text-sm font-semibold">⚠ {schedule}</p>}
        </section>

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="submit" variant="secondary" className="flex-1" disabled={busy || !form.title.trim()}>Save draft</Button>
          <Button type="button" className="flex-1" disabled={busy || !!publishProblem} onClick={() => setConfirming(true)}>Publish…</Button>
        </div>
        {publishProblem && <p className="text-sm text-text-muted">To publish: {publishProblem}</p>}
      </form>

      {confirming && !publishProblem && (
        <div role="group" aria-label="Publish" className={card}>
          <p>Students in this class will see <b>{form.title.trim()}</b> right away. Its content and schedule can’t be changed after publishing; you can withdraw it to stop further work.</p>
          <div className="flex gap-2">
            <Button className="flex-1" disabled={busy} onClick={() => run(async () => {
              const id = await save()
              await rpc('publish_class_assignment', { p_assignment_id: id })
              router.push(`/classes/${classId}?published=1`)
            })}>Yes, publish</Button>
            <Button variant="secondary" className="flex-1" onClick={() => setConfirming(false)}>Cancel</Button>
          </div>
        </div>
      )}

      {aid && (
        <DeleteDraft disabled={busy} onConfirm={() => run(async () => {
          await rpc('delete_class_assignment_draft', { p_assignment_id: aid })
          router.push(`/classes/${classId}`)
        })} />
      )}
    </Screen>
  )
}

function DeleteDraft({ onConfirm, disabled }: { onConfirm: () => void; disabled: boolean }) {
  const [asking, setAsking] = useState(false)
  if (!asking) return <button type="button" className="min-h-11 text-sm font-semibold underline" disabled={disabled} onClick={() => setAsking(true)}>Delete draft</button>
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm">
      Delete this draft? This can’t be undone.
      <button type="button" className="min-h-11 px-2 font-semibold underline" disabled={disabled} onClick={onConfirm}>Delete</button>
      <button type="button" className="min-h-11 px-2" onClick={() => setAsking(false)}>Cancel</button>
    </p>
  )
}

export default function AssignPage() {
  return <Suspense><Composer /></Suspense>
}
