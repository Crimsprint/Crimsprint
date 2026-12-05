'use client' // reads the public Supabase config, which lives in a client module
import Link from 'next/link'
import { ThemeToggle } from '@/components/ThemeToggle'
import { Mascot } from '@/components/Mascot'
import { Check, Screen } from '@/components/ui'
import { configured } from '@/lib/supabase'


// Signed-in learners never see this page: src/proxy.ts sends them to /learn. Nothing here touches Supabase.
export default function Landing() {
  return (
    <Screen wide className="flex flex-col justify-center gap-8">
      <div className="flex items-center justify-end gap-3">
        <ThemeToggle />
        <Link href="/login" className="btn btn-secondary min-h-11 text-sm">Sign in</Link>
      </div>
      <div className="relative overflow-hidden rounded-[1.75rem] bg-primary p-8 pb-36 text-on-primary sm:pr-48 sm:pb-8 shadow-[0_6px_0_var(--color-primary-edge)]">
        <p className="text-sm font-extrabold uppercase tracking-widest">Crimsprint</p>
        <h1 className="mt-3 max-w-[14ch] text-4xl font-black leading-tight sm:text-5xl">Ten minutes a day to a higher SAT score.</h1>
        <p className="mt-4 max-w-[34ch] text-lg font-bold">Short adaptive lessons, instant explanations, and a full mock test that mirrors the digital SAT.</p>
        {/* The raccoon peeks in from the corner (decorative; the brand name is in the text above). */}
        <span className="pointer-events-none absolute right-3 bottom-3 sm:right-6 sm:bottom-6"><Mascot size={120} priority /></span>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2">
        {['A 25-minute diagnostic finds your weak skills', '8-question lessons on one skill at a time',
          'Every answer explained, including why the wrong ones are wrong', 'PSAT/NMSQT practice is also available'].map((t) => (
          <li key={t} className="card flex items-start gap-3 p-4 font-bold">
            <span className="grid size-7 shrink-0 place-items-center rounded-full bg-success text-on-success"><Check className="size-4" /></span>{t}
          </li>
        ))}
      </ul>
      {configured ? (
        <div className="space-y-3">
          <Link href="/onboarding" className="btn btn-primary w-full">Get started</Link>
          <Link href="/login" className="btn btn-secondary w-full">I already have an account</Link>
        </div>
      ) : (
        <p role="alert" className="card p-4">
          Supabase isn’t configured yet. Copy <code>.env.example</code> to <code>.env.local</code>, fill in your project URL and publishable key, then restart the dev server.
        </p>
      )}
      <p className="text-xs text-text-muted">Not affiliated with College Board, the SAT, or any university. SAT is a trademark of College Board.</p>
    </Screen>
  )
}
