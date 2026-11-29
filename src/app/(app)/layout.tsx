import { Suspense } from 'react'
import { AppShell } from '@/components/AppShell'

// The boundary lets routes with an id in the address (/classes/[id]) render the shell at request time;
// pages with a fixed address still prerender as before.
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <Suspense><AppShell>{children}</AppShell></Suspense>
}
