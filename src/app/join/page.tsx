'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { AuthCard, Field } from '@/components/AuthCard'
import { Alert, Button } from '@/components/ui'
import {
  AGE_POLICY_VERSION, NICKNAME_MAX, clearPendingInvite, formatCode, nicknameProblem, normalizeCode,
  readPendingInvite, savePendingInvite, type Eligibility, type JoinResult,
} from '@/lib/classes'
import { rpc, supabase } from '@/lib/supabase'

type Step = 'loading' | 'signed-out' | 'not-pilot' | 'age' | 'under-13' | 'join'

export default function JoinPage() {
  const router = useRouter()
  const [step, setStep] = useState<Step>('loading')
  const [code, setCode] = useState('')
  const [nickname, setNickname] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    // A join link carries the code after "#". Keep it for this browser in case sign-in comes first, then drop it
    // from the address bar so it isn't left in history or shared by accident.
    const fromLink = normalizeCode(decodeURIComponent(location.hash.slice(1)))
    if (fromLink) savePendingInvite(fromLink)
    if (location.hash) history.replaceState(null, '', location.pathname)
    const pending = fromLink ?? readPendingInvite()

    ;(async () => {
      const { data } = await supabase().auth.getSession()
      if (pending) setCode(formatCode(pending))
      const user = data.session?.user
      if (!user || user.is_anonymous) return setStep('signed-out')
      if (!(await rpc<boolean>('get_class_pilot_status').catch(() => false))) return setStep('not-pilot')
      const e = await rpc<Eligibility>('get_class_eligibility')
      setStep(!e ? 'age' : e.eligible && e.policy_version === AGE_POLICY_VERSION ? 'join' : 'under-13')
    })().catch((e) => { setError((e as Error).message); setStep('join') })
  }, [])

  async function answerAge(isOldEnough: boolean) {
    setBusy(true)
    setError('')
    try {
      const e = await rpc<Eligibility>('record_class_eligibility', { p_is_13_or_older: isOldEnough, p_policy_version: AGE_POLICY_VERSION })
      if (e?.eligible) setStep('join')
      else { clearPendingInvite(); setStep('under-13') }
    } catch (err) { setError((err as Error).message) }
    setBusy(false)
  }

  const normalized = normalizeCode(code)
  const nickProblem = nicknameProblem(nickname)

  async function join(e: React.FormEvent) {
    e.preventDefault()
    if (!normalized || nickProblem) return
    setBusy(true)
    setError('')
    try {
      const r = await rpc<JoinResult>('join_class', { p_code: normalized, p_alias: nickname.trim() || null })
      if (r.ok) { clearPendingInvite(); router.replace(`/classes/${r.class_id}`); return }
      setError('That code didn’t work. Check it with your teacher. Codes change when a teacher makes a new one, and a full class (40 students) can’t take more. After several wrong tries, wait 15 minutes.')
    } catch (err) {
      const m = (err as Error).message
      setError(m === 'invalid class nickname' ? 'Pick a different nickname: no @ sign, up to 32 characters.' : m)
    }
    setBusy(false)
  }

  if (step === 'loading') return <AuthCard title="Join a class"><p aria-live="polite" className="text-center">Loading…</p></AuthCard>

  if (step === 'signed-out') return (
    <AuthCard title="Join a class">
      <p className="text-center">Sign in or create a free account first. {code && <>We’ll keep your code <b className="font-mono">{code}</b> ready on this device for a day.</>}</p>
      <Link href="/login?next=/join" className="flex min-h-12 items-center justify-center rounded-xl bg-primary px-5 font-semibold uppercase tracking-wide text-on-primary">Sign in</Link>
      <Link href="/signup" className="flex min-h-12 items-center justify-center rounded-xl border-2 border-border bg-surface px-5 font-semibold uppercase tracking-wide">Create account</Link>
    </AuthCard>
  )

  if (step === 'not-pilot') return (
    <AuthCard title="Classes are coming soon" links={<Link href="/learn" className="font-semibold underline">Back to learning</Link>}>
      <p className="text-center">Classes are in a small test right now and aren’t open for your account yet.</p>
    </AuthCard>
  )

  if (step === 'under-13') return (
    <AuthCard title="Classes aren’t available" links={<Link href="/learn" className="font-semibold underline">Back to learning</Link>}>
      <p className="text-center">Joining a class is for learners 13 and older. You can keep practicing on your own.</p>
    </AuthCard>
  )

  if (step === 'age') return (
    <AuthCard title="One quick question">
      {error && <Alert title="Something went wrong">{error}</Alert>}
      <p className="text-center">How old are you? Your answer is saved for your account and can’t be changed here.</p>
      <div className="flex flex-col gap-2">
        <Button variant="secondary" disabled={busy} onClick={() => answerAge(true)}>13 or older</Button>
        <Button variant="secondary" disabled={busy} onClick={() => answerAge(false)}>Under 13</Button>
      </div>
    </AuthCard>
  )

  return (
    <AuthCard title="Join a class" links={<Link href="/classes" className="font-semibold underline">My classes</Link>}>
      {error && <Alert title="Couldn’t join">{error}</Alert>}
      <form onSubmit={join} className="flex flex-col gap-3">
        <Field label="Class code" value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="characters"
          autoComplete="off" spellCheck={false} maxLength={9} className="min-h-12 w-full rounded-xl border-2 border-border bg-surface px-4 font-mono text-xl tracking-[0.2em] uppercase"
          error={code && !normalized && code.replace(/[\s-]/g, '').length >= 6 ? 'Codes are 6 letters and numbers.' : undefined} />
        <Field label="Class nickname (optional)" value={nickname} onChange={(e) => setNickname(e.target.value)}
          maxLength={NICKNAME_MAX + 8} autoComplete="off" error={nickProblem ?? undefined} />
        <p className="text-sm text-text-muted">Your teacher and classmates see only this nickname, never your email. Leave it blank and we’ll make one up. Use a nickname, not your full name.</p>
        <Button type="submit" disabled={busy || !normalized || !!nickProblem}>Join class</Button>
      </form>
    </AuthCard>
  )
}
