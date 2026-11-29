'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useState } from 'react'
import { useClassPilot } from '@/components/AppShell'
import { Alert, Button, Screen } from '@/components/ui'
import { CLASS_CAPACITY, type ClassSummary } from '@/lib/classes'
import { requireUser, rpc } from '@/lib/supabase'

const input = 'min-h-12 w-full rounded-xl border-2 border-border bg-surface px-4'

function ClassList({ title, classes, empty }: { title: string; classes: ClassSummary[]; empty: string }) {
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      {classes.length === 0 ? <p className="text-text-muted">{empty}</p> : (
        <ul className="space-y-2">
          {classes.map((c) => (
            <li key={c.id}>
              <Link href={`/classes/${c.id}`} className="flex min-h-14 items-center justify-between gap-3 rounded-xl border-2 border-border bg-surface px-4 hover:bg-nav-active">
                <span className="font-semibold">{c.title}</span>
                {c.archived_at && <span className="rounded-full bg-locked-bg px-2 py-0.5 text-xs font-semibold text-text-muted">Archived</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export default function ClassesPage() {
  const router = useRouter()
  const classPilot = useClassPilot()
  const titleId = useId()
  const [classes, setClasses] = useState<ClassSummary[] | null>(null)
  const [teacher, setTeacher] = useState(false)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    requireUser()
      .then(() => Promise.all([rpc<ClassSummary[]>('list_classes', { p_limit: 100 }), rpc<boolean>('get_teacher_mode')]))
      .then(([list, isTeacher]) => { setClasses(list); setTeacher(isTeacher) })
      .catch((e) => setError(e.message))
  }, [])

  async function create(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try { router.push(`/classes/${await rpc<string>('create_class', { p_title: title.trim() })}`) }
    catch (err) { setError((err as Error).message); setBusy(false) }
  }

  const owned = classes?.filter((c) => c.role === 'owner') ?? []
  const joined = classes?.filter((c) => c.role === 'student') ?? []

  return (
    <Screen wide className="space-y-6">
      <h1 className="text-2xl font-bold">Classes</h1>
      {!classPilot && classes === null && !error && <p aria-live="polite">Loading…</p>}
      {error && <Alert title="Something went wrong">{error}</Alert>}

      {classes && (
        <>
          {teacher && (
            <section className="space-y-3 rounded-2xl border-2 border-border bg-surface p-4">
              <h2 className="font-semibold">Create a class</h2>
              <form onSubmit={create} className="flex flex-col gap-2 sm:flex-row">
                <label htmlFor={titleId} className="sr-only">Class name</label>
                <input id={titleId} className={input} placeholder="Class name, e.g. Period 3 SAT Prep" maxLength={100}
                  value={title} onChange={(e) => setTitle(e.target.value)} />
                <Button type="submit" disabled={busy || !title.trim()} className="shrink-0">Create</Button>
              </form>
              <p className="text-sm text-text-muted">Up to {CLASS_CAPACITY} students per class. You’ll get a join code to share.</p>
            </section>
          )}
          {teacher && <ClassList title="Classes you teach" classes={owned} empty="You haven’t created a class yet." />}
          <ClassList title="Classes you’re in" classes={joined} empty="You haven’t joined a class yet." />
          <div className="flex flex-col gap-2 sm:flex-row">
            <Link href="/join" className="flex min-h-12 flex-1 items-center justify-center rounded-xl bg-primary px-5 font-semibold uppercase tracking-wide text-on-primary">Join a class</Link>
            {!teacher && <Link href="/settings" className="flex min-h-12 flex-1 items-center justify-center rounded-xl border-2 border-border bg-surface px-5 font-semibold uppercase tracking-wide">I’m a teacher</Link>}
          </div>
        </>
      )}
    </Screen>
  )
}
