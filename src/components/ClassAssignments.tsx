'use client'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { STATE_LABEL, formatInZone, type Assignment } from '@/lib/classes'
import { rpc } from '@/lib/supabase'

const PAGE = 50
const SECTION = { rw: 'Reading and Writing', math: 'Math' } as const

export function summary(a: Assignment) {
  const what = a.kind === 'module'
    ? `Timed ${a.section ? SECTION[a.section] : ''} module`
    : `${a.question_count ?? '?'} questions${a.skills?.length ? ` · ${[...new Set(a.skills.map((s) => s.name))].join(', ')}` : ''}`
  return `${a.work_type === 'homework' ? 'Homework' : 'Classwork'} · ${a.exam.toUpperCase()} · ${what}`
}

function Badge({ a }: { a: Assignment }) {
  const strong = a.state === 'open' || a.state === 'late'
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${strong ? 'bg-nav-active' : 'bg-locked-bg text-text-muted'}`}>{STATE_LABEL[a.state]}</span>
}

function Withdraw({ title, onConfirm, disabled }: { title: string; onConfirm: () => void; disabled: boolean }) {
  const [asking, setAsking] = useState(false)
  if (!asking) return <button className="min-h-11 px-2 text-sm font-semibold underline" disabled={disabled} onClick={() => setAsking(true)} aria-label={`Withdraw ${title}`}>Withdraw</button>
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      Stop all further work on it? Results so far are kept.
      <button className="min-h-11 px-2 font-semibold underline" disabled={disabled} onClick={() => { setAsking(false); onConfirm() }}>Withdraw</button>
      <button className="min-h-11 px-2" onClick={() => setAsking(false)}>Cancel</button>
    </span>
  )
}

export function ClassAssignments({ classId, owner, archived }: { classId: string; owner: boolean; archived: boolean }) {
  const [items, setItems] = useState<Assignment[] | null>(null)
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const page = useCallback((after: string | null) =>
    rpc<Assignment[]>('list_class_assignments', { p_class_id: classId, p_after: after, p_limit: PAGE }), [classId])

  useEffect(() => {
    page(null).then((rows) => { setItems(rows); setMore(rows.length === PAGE) }).catch((e) => setError((e as Error).message))
  }, [page])

  async function loadMore() {
    if (!items?.length) return
    setBusy(true)
    try { const rows = await page(items[items.length - 1].id); setItems([...items, ...rows]); setMore(rows.length === PAGE) }
    catch (e) { setError((e as Error).message) }
    setBusy(false)
  }

  async function withdraw(a: Assignment) {
    setBusy(true); setError('')
    try {
      await rpc('withdraw_class_assignment', { p_assignment_id: a.id })
      setItems((list) => list?.map((x) => x.id === a.id ? { ...x, state: 'withdrawn', withdrawn_at: new Date().toISOString() } : x) ?? null)
    } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }

  return (
    <section className="space-y-3 rounded-2xl border-2 border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Assignments</h2>
        {owner && !archived && (
          <Link href={`/classes/${classId}/assign`} className="flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-semibold uppercase tracking-wide text-on-primary">New assignment</Link>
        )}
      </div>
      {error && <p role="alert" className="text-sm font-semibold">⚠ {error}</p>}
      {items === null ? <p aria-live="polite">Loading…</p> : items.length === 0 ? (
        <p className="text-text-muted">{owner ? 'No assignments yet. Create one to get started.' : 'Your teacher hasn’t assigned anything yet.'}</p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((a) => (
            <li key={a.id} className="space-y-1 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{a.title}</span>
                <Badge a={a} />
              </div>
              <p className="text-sm text-text-muted">{summary(a)}</p>
              {a.opens_at && a.due_at && (
                <p className="text-sm">
                  Opens {formatInZone(a.opens_at, a.timezone)} · Due {formatInZone(a.due_at, a.timezone)}
                  {a.allow_late ? ' · Late work accepted' : ''}
                </p>
              )}
              {a.instructions && !owner && <p className="whitespace-pre-line text-sm">{a.instructions}</p>}
              {owner && (
                <div className="flex flex-wrap gap-2">
                  {a.state === 'draft' && !archived && <Link href={`/classes/${classId}/assign?a=${a.id}`} className="flex min-h-11 items-center px-2 text-sm font-semibold underline">Edit draft</Link>}
                  {a.published_at && !a.withdrawn_at && !archived && <Withdraw title={a.title} disabled={busy} onConfirm={() => withdraw(a)} />}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {more && <button className="min-h-11 text-sm font-semibold underline" disabled={busy} onClick={loadMore}>Show more</button>}
      {!owner && items && items.length > 0 && <p className="text-xs text-text-muted">Starting assignments arrives in the next update.</p>}
    </section>
  )
}
