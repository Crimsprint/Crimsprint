'use client'
import Image from 'next/image'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Avatar } from '@/components/Avatar'
import type { AvatarSource, Outfit } from '@/lib/avatar'
import { EXAM_PROFILES, type Exam } from '@/lib/exams'
import { requireUser, rpc } from '@/lib/supabase'

const AppContext = createContext<{ exam: Exam; setExam: (exam: Exam) => void; updateAvatar: (outfit: Outfit) => void; refreshAvatar: () => void; classPilot: boolean }>({
  exam: 'sat', setExam: () => {}, updateAvatar: () => {}, refreshAvatar: () => {}, classPilot: false,
})
export const useExam = () => useContext(AppContext)
/** Whether this account is in the classes pilot. False until known, so class links never flash for everyone else. */
export const useClassPilot = () => useContext(AppContext).classPilot
export const useUpdateAvatar = () => useContext(AppContext).updateAvatar
export const useRefreshAvatar = () => useContext(AppContext).refreshAvatar

const ICONS = {
  learn: 'M3 11l9-7 9 7v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z',
  practice: 'M6 7v10M3 9.5v5M18 7v10M21 9.5v5M6 12h12',
  leaderboards: 'M8 4h8v5a4 4 0 01-8 0zM8 6H5v1a3 3 0 003 3M16 6h3v1a3 3 0 01-3 3M12 13v4M8 21h8M10 17h4v4h-4z',
  quests: 'M4 10h16v9a1 1 0 01-1 1H5a1 1 0 01-1-1zM4 10l2-5h12l2 5M12 10v4',
  shop: 'M5 8h14l-1 12H6zM9 8V6a3 3 0 016 0v2',
  profile: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
}
type IconName = keyof typeof ICONS

export function NavIcon({ name, className = '' }: { name: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden fill="none" stroke="currentColor"
      strokeWidth={name === 'more' ? 3.5 : 2} strokeLinecap="round" strokeLinejoin="round"><path d={ICONS[name]} /></svg>
  )
}

const NAV: { href: string; label: string; icon: IconName }[] = [
  { href: '/learn', label: 'Learn', icon: 'learn' },
  { href: '/practice', label: 'Practice', icon: 'practice' },
  { href: '/leaderboards', label: 'Leaderboards', icon: 'leaderboards' },
  { href: '/quests', label: 'Quests', icon: 'quests' },
  { href: '/shop', label: 'Shop', icon: 'shop' },
  { href: '/profile', label: 'Profile', icon: 'profile' },
]
export const MORE = [
  { href: '/mock', label: 'Mock test' },
  { href: '/classes', label: 'Classes', pilotOnly: true },
  { href: '/progress', label: 'Progress' },
  { href: '/settings', label: 'Settings' },
  { href: '/account', label: 'Account' },
  { href: '/help', label: 'Help' },
]
// On phones Shop and the More pages live inside Profile, so Profile stays highlighted there.
const MOBILE = NAV.filter((n) => n.href !== '/shop')
const inside = (path: string, href: string) => path === href || path.startsWith(`${href}/`)

const item = (active: boolean) =>
  `flex min-h-12 w-full items-center gap-4 rounded-2xl border-2 px-3 text-sm font-extrabold uppercase tracking-wider md:justify-center lg:justify-start motion-safe:transition-colors ${
    active ? 'border-nav-active-border bg-nav-active' : 'border-transparent text-text-muted hover:bg-nav-active hover:text-text'}`
/** Nav icons pick up the brand color when their page is open. */
const iconTone = (active: boolean) => (active ? 'text-brand' : '')

/** The More pages this account can open (Classes only for the classes pilot). */
export const moreLinks = (classPilot: boolean) => MORE.filter((m) => !('pilotOnly' in m) || classPilot)

function More({ active }: { active: boolean }) {
  const classPilot = useClassPilot()
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <div className="relative"
      onKeyDown={(e) => { if (e.key === 'Escape' && open) { setOpen(false); button.current?.focus() } }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}>
      <button ref={button} aria-expanded={open} aria-controls="more-menu" title="More" onClick={() => setOpen(!open)} className={item(active)}>
        <NavIcon name="more" className={`size-7 shrink-0 ${iconTone(active)}`} />
        <span className="md:sr-only lg:not-sr-only">More</span>
      </button>
      {open && (
        <ul id="more-menu" className="card absolute bottom-0 left-full z-30 ml-2 w-56 space-y-1 p-2 shadow-lg motion-safe:animate-rise">
          {moreLinks(classPilot).map((m) => (
            <li key={m.href}>
              <Link href={m.href} onClick={() => setOpen(false)} className="flex min-h-11 items-center rounded-xl px-3 font-bold hover:bg-nav-active">{m.label}</Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Signed-in layout: sidebar on desktop (icons only on tablets), bottom tab bar on phones. */
export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname()
  const [exam, setExam] = useState<Exam>('sat')
  const [avatar, setAvatar] = useState<AvatarSource>()
  const [avatarVersion, setAvatarVersion] = useState(0)
  const [classPilot, setClassPilot] = useState(false)
  useEffect(() => {
    let active = true
    // Accounts outside the pilot (or a database without 0017 yet) simply don't see class links.
    requireUser().then(() => rpc<boolean>('get_class_pilot_status')).then((on) => { if (active) setClassPilot(on === true) }).catch(() => {})
    return () => { active = false }
  }, [])
  useEffect(() => {
    let active = true
    requireUser().then(() => rpc<AvatarSource & { exam_target: Exam }>('get_my_avatar'))
      .then((data) => {
        if (active && data) {
          setExam(data.exam_target)
          setAvatar((current) => ({ ...data, outfit: current?.outfit ?? data.outfit }))
        }
      }).catch(() => {})
    return () => { active = false }
  }, [avatarVersion])
  const inDressingRoom = inside(path, '/dressing-room')
  const inMore = MORE.some((m) => inside(path, m.href))
  return (
    <AppContext.Provider value={{
      exam, setExam, updateAvatar: (outfit) => setAvatar((current) => ({ ...current, outfit })),
      refreshAvatar: () => setAvatarVersion((version) => version + 1), classPilot,
    }}>
      <nav aria-label="Main" className="fixed inset-y-0 left-0 z-20 hidden w-20 flex-col gap-1 border-r-2 border-border bg-sidebar px-2 py-6 md:flex lg:w-60 lg:px-4">
        <Link href="/learn" className="mb-6 flex items-center gap-3 rounded-xl px-2 md:justify-center lg:justify-start">
          <Image src="/mascot/raccoon-head.png" alt="Crimsprint raccoon mascot" width={44} height={44} priority className="size-11" />
          <span aria-hidden className="hidden text-[1.7rem] font-black tracking-tight lg:inline">Crimsprint</span>
        </Link>
        <ul className="space-y-1">
          {NAV.map((n) => {
            const active = inside(path, n.href) || (n.href === '/profile' && inDressingRoom)
            return (
              <li key={n.href}>
                <Link href={n.href} aria-current={active ? 'page' : undefined} title={n.label} className={item(active)}>
                  <NavIcon name={n.icon} className={`size-7 shrink-0 ${iconTone(active)}`} />
                  <span className="md:sr-only lg:not-sr-only">{n.label}</span>
                </Link>
              </li>
            )
          })}
          <li><More active={inMore} /></li>
        </ul>
      </nav>

      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-20 border-t-2 border-border bg-sidebar pb-[env(safe-area-inset-bottom)] md:hidden">
        <ul className="grid grid-cols-5">
          {MOBILE.map((n) => {
            const active = inside(path, n.href) || (n.href === '/profile' && (inMore || inDressingRoom || inside(path, '/shop')))
            return (
              <li key={n.href}>
                <Link href={n.href} aria-current={active ? 'page' : undefined}
                  className={`flex min-h-16 flex-col items-center justify-center gap-0.5 text-[11px] ${active ? 'font-extrabold' : 'font-bold text-text-muted'}`}>
                  {/* The open tab's icon sits in a tinted pill with a brand-colored outline. */}
                  <span className={`grid h-8 w-14 place-items-center rounded-full border-2 ${active ? 'border-nav-active-border bg-nav-active' : 'border-transparent'}`}>
                    <NavIcon name={n.icon} className={`size-6 ${iconTone(active)}`} />
                  </span>
                  {n.label}
                </Link>
              </li>
            )
          })}
        </ul>
      </nav>

      <div className="flex flex-1 flex-col pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-0 md:pl-20 lg:pl-60">
        <header className="flex min-h-14 items-center justify-between gap-3 border-b-2 border-border bg-surface px-4 md:px-6">
          <span className="text-xs font-extrabold uppercase tracking-wider text-text-muted">{exam === 'psat' ? EXAM_PROFILES[exam].label : ''}</span>
          <Link href="/dressing-room" aria-label="Open dressing room" className="flex min-h-11 items-center gap-2 rounded-full py-1 pl-1 pr-3 text-xs font-extrabold hover:bg-nav-active">
            <Avatar {...avatar} size={32} />
            <span className="hidden sm:inline">Dressing room</span>
          </Link>
        </header>
        {children}
      </div>
    </AppContext.Provider>
  )
}
