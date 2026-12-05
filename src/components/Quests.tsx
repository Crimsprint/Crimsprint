'use client'
import Link from 'next/link'
import { NavIcon } from '@/components/AppShell'
import { Check, ProgressBar } from '@/components/ui'
import { CURRENCY } from '@/lib/config'

export type Quest = { code: string; title: string; target: number; progress: number; done: boolean }

/** A quest list with a reward chest per quest. `reward` is the Coins each quest pays (bump_quest / bump_weekly). */
export function QuestList({ quests, title = 'Daily quests', reward, headingLevel: H = 'h2', id = 'quests', viewAll = false, note }: {
  quests: Quest[]; title?: string; reward?: number; headingLevel?: 'h1' | 'h2'; id?: string; viewAll?: boolean; note?: string
}) {
  return (
    <section aria-labelledby={id} className="card p-4">
      <div className="flex items-baseline justify-between gap-3">
        <H id={id} className="text-lg font-extrabold">{title}</H>
        {viewAll && <Link href="/quests" className="text-sm font-extrabold uppercase tracking-wide underline decoration-2 underline-offset-4">View all</Link>}
        {note && <p className="text-sm text-text-muted">{note}</p>}
      </div>
      <ul className="mt-3 space-y-4">
        {quests.map((q) => {
          const shown = q.code === 'minutes15' ? [Math.floor(q.progress / 60), 15] : [q.progress, q.target]
          return (
            <li key={q.code} className="flex items-center gap-3">
              <span className={`grid size-7 shrink-0 place-items-center rounded-full ${q.done ? 'bg-success text-on-success' : 'bg-locked-bg text-on-locked'}`}>
                {q.done ? <Check className="size-4" /> : null}
              </span>
              <div className="min-w-0 flex-1">
                <p className="mb-1 text-sm font-bold">{q.title}{q.done && <span className="sr-only"> (done)</span>}</p>
                <ProgressBar tone="honey" value={shown[0]} max={shown[1]} label={`${q.title}: ${shown[0]} of ${shown[1]}`} />
              </div>
              <span className="text-xs font-bold tabular-nums text-text-muted">{shown[0]}/{shown[1]}</span>
              {/* Reward chest: filled once the quest's bonus is paid. */}
              <span className="flex shrink-0 flex-col items-center">
                <span className={`grid size-9 place-items-center rounded-xl ${q.done ? 'bg-honey text-on-honey shadow-[0_3px_0_var(--color-honey-edge)]' : 'bg-locked-bg text-on-locked shadow-[0_3px_0_var(--color-locked-edge)]'}`}>
                  <NavIcon name="quests" className="size-5" />
                </span>
                {reward ? <span className="mt-1 text-xs font-extrabold">+{reward}<span className="sr-only"> {CURRENCY}{q.done ? ', collected' : ''}</span></span>
                  : <span className="sr-only">{q.done ? 'Reward collected' : 'Reward chest'}</span>}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
