'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { ATTEMPT_LABEL, formatInZone, summary, workAction, type AssignedWork } from '@/lib/classes'
import { rpc } from '@/lib/supabase'

const ACTION = { start: 'Start', resume: 'Resume', results: 'See results' } as const

/** A student's assigned work with status and a Start/Resume/Results button. Used on the class page and in Practice. */
export function AssignedWorkList({ items, showClass }: { items: AssignedWork[]; showClass?: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  async function open(w: AssignedWork) {
    setBusy(w.id); setError('')
    try {
      const r = await rpc<{ session_id: string | null }>('start_class_assignment', { p_assignment_id: w.id })
      if (r.session_id) router.push(`/session/${r.session_id}`)
      else { setError('This assignment can’t be opened.'); setBusy(null) }
    } catch (e) {
      const m = (e as Error).message
      setError(m.charAt(0).toUpperCase() + m.slice(1) + '.')
      setBusy(null)
    }
  }

  return (
    <>
      {error && <p role="alert" className="text-sm font-semibold">⚠ {error}</p>}
      <ul className="divide-y divide-border">
        {items.map((w) => {
          const action = workAction(w)
          const { attempt: t } = w
          const overdue = w.state === 'late' && (t.status === 'not_started' || t.status === 'in_progress')
          return (
            <li key={w.id} className="space-y-2 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{w.title}</span>
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${t.status === 'in_progress' || t.status === 'done' ? 'bg-nav-active' : 'bg-locked-bg text-text-muted'}`}>
                  {w.state === 'withdrawn' ? 'Withdrawn' : ATTEMPT_LABEL[t.status]}
                </span>
                {overdue && <span className="rounded-full bg-primary px-2 py-0.5 text-xs font-semibold text-on-primary">Overdue</span>}
              </div>
              {showClass && <p className="text-sm font-semibold text-text-muted">{w.class_title}</p>}
              <p className="text-sm text-text-muted">{summary(w)}</p>
              {w.opens_at && w.due_at && (
                <p className="text-sm">
                  {w.state === 'scheduled' ? `Opens ${formatInZone(w.opens_at, w.timezone)} · ` : ''}Due {formatInZone(w.due_at, w.timezone)}
                  {w.allow_late ? ' · Late work accepted' : ''}
                </p>
              )}
              {t.status !== 'not_started' && <p className="text-sm">{t.answered} of {t.planned} answered{t.status === 'done' || t.status === 'late' ? ` · ${t.correct} correct` : ''}</p>}
              {w.instructions && <p className="whitespace-pre-line text-sm">{w.instructions}</p>}
              {w.kind === 'module' && t.status === 'not_started' && <p className="text-xs text-text-muted">Timed modules open in an upcoming update.</p>}
              {action && (
                <button onClick={() => open(w)} disabled={busy !== null}
                  className={`min-h-11 rounded-xl px-4 text-sm font-semibold uppercase tracking-wide disabled:opacity-50 ${action === 'results' ? 'border-2 border-border' : 'bg-primary text-on-primary'}`}>
                  {busy === w.id ? 'Opening…' : ACTION[action]}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}
