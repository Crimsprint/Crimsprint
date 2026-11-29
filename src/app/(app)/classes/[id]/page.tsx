'use client'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { useCallback, useEffect, useId, useState } from 'react'
import { ClassAssignments } from '@/components/ClassAssignments'
import { Alert, Button, Screen } from '@/components/ui'
import { CLASS_CAPACITY, formatCode, joinLink, type ClassDetail, type RosterEntry } from '@/lib/classes'
import { requireUser, rpc } from '@/lib/supabase'

const input = 'min-h-12 w-full rounded-xl border-2 border-border bg-surface px-4'
const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

/** Two-step button for actions that can't be undone: the first press asks, the second does it. */
function ConfirmButton({ label, confirm, onConfirm, disabled }: { label: string; confirm: string; onConfirm: () => void; disabled?: boolean }) {
  const [asking, setAsking] = useState(false)
  if (!asking) return <Button variant="secondary" className="w-full" disabled={disabled} onClick={() => setAsking(true)}>{label}</Button>
  return (
    <div role="group" aria-label={label} className="space-y-2 rounded-xl border-2 border-border p-3">
      <p className="text-sm">{confirm}</p>
      <div className="flex gap-2">
        <Button className="flex-1" disabled={disabled} onClick={() => { setAsking(false); onConfirm() }}>Yes, {label.toLowerCase()}</Button>
        <Button variant="secondary" className="flex-1" onClick={() => setAsking(false)}>Cancel</Button>
      </div>
    </div>
  )
}

function Roster({ roster, onRemove, busy }: { roster: RosterEntry[]; onRemove: (r: RosterEntry) => void; busy: boolean }) {
  return (
    <section className="space-y-2 rounded-2xl border-2 border-border bg-surface p-4">
      <h2 className="font-semibold">Students <span className="text-text-muted">({roster.length} / {CLASS_CAPACITY} max)</span></h2>
      {roster.length === 0 ? <p className="text-text-muted">No one has joined yet. Share the code above.</p> : (
        <ul className="divide-y divide-border">
          {roster.map((r) => (
            <li key={r.roster_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span><span className="font-semibold">{r.alias}</span> <span className="text-sm text-text-muted">· joined {date(r.joined_at)}</span></span>
              <RemoveButton name={r.alias} disabled={busy} onConfirm={() => onRemove(r)} />
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-text-muted">You see only class nicknames, never students’ emails.</p>
    </section>
  )
}

function RemoveButton({ name, onConfirm, disabled }: { name: string; onConfirm: () => void; disabled: boolean }) {
  const [asking, setAsking] = useState(false)
  return asking ? (
    <span className="flex items-center gap-2 text-sm">
      Remove {name}?
      <button className="min-h-11 rounded-lg px-3 font-semibold underline" disabled={disabled} onClick={() => { setAsking(false); onConfirm() }}>Remove</button>
      <button className="min-h-11 rounded-lg px-3" onClick={() => setAsking(false)}>Cancel</button>
    </span>
  ) : <button className="min-h-11 rounded-lg px-3 text-sm font-semibold underline" disabled={disabled} onClick={() => setAsking(true)} aria-label={`Remove ${name}`}>Remove</button>
}

export default function ClassPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const renameId = useId()
  const [c, setC] = useState<ClassDetail | null>(null)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(() => typeof location !== 'undefined' && new URLSearchParams(location.search).has('published') ? 'Assignment published.' : '')

  const load = useCallback(() => rpc<ClassDetail>('get_class', { p_class_id: id }).then((x) => { setC(x); setTitle(x.title) }), [id])
  useEffect(() => { requireUser().then(load).catch(() => setError('This class isn’t available. It may have been deleted, or you may have left it.')) }, [load])

  async function act(fn: () => Promise<unknown>, done?: string) {
    setBusy(true)
    setError('')
    setNotice('')
    try { await fn(); if (done) setNotice(done) } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }

  async function copy(text: string, what: string) {
    try { await navigator.clipboard.writeText(text); setNotice(`${what} copied.`) } catch { setNotice(`Copy didn’t work. Select the ${what.toLowerCase()} and copy it.`) }
  }

  if (!c) return <Screen wide>{error ? <Alert title="Class unavailable">{error}</Alert> : <p aria-live="polite">Loading…</p>}</Screen>

  const archived = !!c.archived_at
  return (
    <Screen wide className="space-y-6">
      <div>
        <Link href="/classes" className="text-sm font-semibold underline">← All classes</Link>
        <h1 className="mt-2 text-2xl font-bold">{c.title}</h1>
        {archived && <p className="text-sm font-semibold text-text-muted">Archived {date(c.archived_at!)} · read-only</p>}
      </div>
      {notice && <p role="status" className="font-semibold">{notice}</p>}
      {error && <Alert title="Something went wrong">{error}</Alert>}

      {c.role === 'owner' ? (
        <>
          {!archived && c.code && (
            <section className="space-y-3 rounded-2xl border-2 border-border bg-surface p-4">
              <h2 className="font-semibold">Join code</h2>
              <p className="font-mono text-4xl font-bold tracking-[0.2em]" aria-label={`Join code ${c.code.split('').join(' ')}`}>{formatCode(c.code)}</p>
              <p className="text-sm text-text-muted">Students enter this code under Classes → Join a class, or open the link.</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button variant="secondary" className="flex-1" onClick={() => copy(c.code!, 'Code')}>Copy code</Button>
                <Button variant="secondary" className="flex-1" onClick={() => copy(joinLink(location.origin, c.code!), 'Join link')}>Copy join link</Button>
              </div>
              <ConfirmButton label="New code" disabled={busy}
                confirm="The current code and link stop working right away. Students already in the class stay in it."
                onConfirm={() => act(async () => { const code = await rpc<string>('rotate_class_code', { p_class_id: c.id }); setC({ ...c, code }) }, 'New code ready.')} />
            </section>
          )}

          <ClassAssignments classId={c.id} owner archived={archived} />

          <Roster roster={c.roster} busy={busy}
            onRemove={(r) => act(async () => { await rpc('remove_class_student', { p_class_id: c.id, p_roster_id: r.roster_id }); await load() }, `${r.alias} was removed.`)} />

          <section className="space-y-3 rounded-2xl border-2 border-border bg-surface p-4">
            <h2 className="font-semibold">Manage class</h2>
            {!archived && (
              <form className="flex flex-col gap-2 sm:flex-row"
                onSubmit={(e) => { e.preventDefault(); act(async () => { await rpc('rename_class', { p_class_id: c.id, p_title: title.trim() }); await load() }, 'Renamed.') }}>
                <label htmlFor={renameId} className="sr-only">Class name</label>
                <input id={renameId} className={input} maxLength={100} value={title} onChange={(e) => setTitle(e.target.value)} />
                <Button type="submit" variant="secondary" className="shrink-0" disabled={busy || !title.trim() || title.trim() === c.title}>Rename</Button>
              </form>
            )}
            {!archived && (
              <ConfirmButton label="Archive class" disabled={busy}
                confirm="The join code stops working and the class becomes read-only. Students stay listed until they leave or you remove them."
                onConfirm={() => act(async () => { await rpc('archive_class', { p_class_id: c.id }); await load() }, 'Class archived.')} />
            )}
            <ConfirmButton label="Delete class" disabled={busy}
              confirm="This permanently deletes the class, its code and its roster. It can’t be undone. Students keep their own points and progress."
              onConfirm={() => act(async () => { await rpc('delete_class', { p_class_id: c.id, p_confirm: true }); router.push('/classes') })} />
          </section>
        </>
      ) : (
        <section className="space-y-3 rounded-2xl border-2 border-border bg-surface p-4">
          <h2 className="font-semibold">You’re in this class</h2>
          <p>Your class nickname is <b>{c.membership.alias}</b>. Your teacher and classmates see only this nickname, never your email.</p>
          <p className="text-sm text-text-muted">Joined {date(c.membership.joined_at)}.</p>
          <ConfirmButton label="Leave class" disabled={busy}
            confirm="You’ll be removed from this class. To come back, you’ll need the join code again."
            onConfirm={() => act(async () => { await rpc('leave_class', { p_class_id: c.id }); router.push('/classes') })} />
        </section>
      )}
      {c.role === 'student' && <ClassAssignments classId={c.id} owner={false} archived={archived} />}
    </Screen>
  )
}
