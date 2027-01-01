'use client'

import Link from 'next/link'
import useSWR from 'swr'
import { useState } from 'react'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { LineIcon, type IconName } from '@/components/ui/LineIcon'
import { NewEmail } from '@/components/dashboard/NewEmail'
import { useBrands } from '@/lib/context/brand-context'
import { useAuth } from '@/lib/context/auth-context'
import { apiRequest } from '@/lib/client/api'
import { getRepliesCount } from '@/lib/client/leads'
import { OVERVIEW_POLLING } from '@/lib/client/polling'
import type { getToday } from '@/lib/server/today'

type Today = Awaited<ReturnType<typeof getToday>>
const panel = 'min-w-0 rounded-2xl border border-border bg-bg2 p-5 shadow-sm sm:p-6'
const heading = 'text-lg font-semibold text-ink'
const link = 'text-sm font-semibold text-accent hover:underline'
const row = 'group flex items-center gap-3 py-4 text-sm font-medium hover:text-accent'
const primary = 'inline-flex items-center rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent2'

function Mark({ icon }: { icon: IconName }) {
  const color = icon === 'warning' ? 'bg-amber-50 text-warning' : icon === 'check' ? 'bg-emerald-50 text-success' : 'bg-[#f1eeff] text-accent'
  return <span className={'grid h-9 w-9 shrink-0 place-items-center rounded-xl ' + color}><LineIcon name={icon} /></span>
}

function Summary({ data, refresh }: { data: Today; refresh: () => void }) {
  const { activeBrand, brands, selectedId } = useBrands()
  const { isAdmin, user } = useAuth()
  const skipKey = 'today:skip:' + user?.id + ':' + selectedId
  const [skip, setSkip] = useState(() => {
    try { return sessionStorage.getItem(skipKey) === '1' } catch { return false }
  })
  function showDashboard() {
    setSkip(true)
    try { sessionStorage.setItem(skipKey, '1') } catch { /* Storage is optional. */ }
  }
  const { data: inbox, error } = useSWR('replies-count', getRepliesCount, { refreshInterval: 60_000 })
  const count = inbox?.data?.count
  const { mailbox, leads, delayed, drafts, due, upcoming, zone } = data
  const active = selectedId === 'all' ? brands.some(b => b.status === 'ACTIVE') : !!activeBrand
  const action = !active ? (isAdmin
    ? <Link className={primary} href="/settings?tab=brands">Manage brands</Link>
    : <p className="text-sm text-muted">Ask your admin for access to an active brand.</p>)
    : !mailbox ? <Link className={primary} href="/resources?tab=senders">Set up Gmail</Link>
    : !leads ? <Link className={primary} href="/leads">Add a lead</Link>
    : <NewEmail refresh={refresh} />
  if (!skip && data.firstVisit && count === 0) {
    const steps = [
      { label: 'Create your workspace', done: true },
      { label: 'Select an active brand', done: active },
      { label: 'Connect and enable Gmail', done: !!mailbox },
      { label: 'Add your first lead', done: leads > 0 },
      { label: 'Write and send your first email', done: false },
    ]
    return (
      <section className={panel + ' mx-auto mt-4 max-w-xl sm:mt-12'}>
        <p className="text-sm font-medium text-accent">{steps.filter(s => s.done).length} of {steps.length} complete</p>
        <h2 className="mt-2 text-2xl font-semibold">Set up your outreach</h2>
        <p className="mt-2 text-sm text-muted">You’ll review your first email before sending it.</p>
        <ol className="my-5 divide-y divide-border">
          {steps.map(({ label, done }, i) => (
            <li key={label} className={'flex items-center gap-3 py-3 text-sm ' + (done ? 'text-muted' : 'font-medium')}>
              {done ? <><Mark icon="check" /><span className="sr-only">Complete</span></> : <span className="grid h-9 w-9 place-items-center rounded-xl bg-bg3">{i + 1}</span>}
              {label}
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center justify-between gap-4">
          {action}<button className={link} onClick={showDashboard}>View dashboard</button>
        </div>
      </section>
    )
  }
  const format = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone })
  const date = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: zone })
  const clear = !delayed && !due && !drafts && count === 0 && !error && !inbox?.error
  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold">{date.format(new Date(data.asOf))}</h2>
          <p className="mt-1 text-sm text-muted">{activeBrand?.name ?? (selectedId === 'all' ? 'All brands' : 'No active brand')} · {zone}</p>
        </div>
        {action}
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-[1.8fr_1fr]">
        <div className="grid min-w-0 gap-5">
          <section className={panel}>
            <h2 className={heading}>Needs attention</h2>
            <div className="mt-2 divide-y divide-border [&>*:last-child]:pb-0">
              {!!delayed && <Link className={row} href="/outreach?tab=scheduled"><Mark icon="warning" /><span className="flex-1">{delayed} scheduled {delayed === 1 ? 'email is' : 'emails are'} over 5 minutes late</span><LineIcon name="arrow" /></Link>}
              {(error || inbox?.error) ? <Link className={row} href="/replies"><Mark icon="warning" />Couldn’t refresh replies. Open inbox</Link>
                : count === undefined ? <p className="py-4 text-sm text-muted">Checking replies…</p>
                : count > 0 && <Link className={row} href="/replies"><Mark icon="replies" /><span className="flex-1">{count} {isAdmin && 'team '}{count === 1 ? 'reply needs' : 'replies need'} review</span><LineIcon name="arrow" /></Link>}
              {!!due && <Link className={row} href="/dashboard/tasks"><Mark icon="tasks" /><span className="flex-1">{due} {isAdmin && 'team '}{due === 1 ? 'task' : 'tasks'} due</span><LineIcon name="arrow" /></Link>}
              {!!drafts && <Link className={row} href="/outreach?tab=batches"><Mark icon="outreach" /><span className="flex-1">{drafts} {drafts === 1 ? 'batch' : 'batches'} awaiting review</span><LineIcon name="arrow" /></Link>}
              {clear && <p className="flex items-center gap-3 py-4 text-sm text-muted"><Mark icon="check" />You’re caught up. No pending reviews or tasks.</p>}
            </div>
          </section>
          <section className={panel}>
            <div className="flex items-center justify-between gap-2">
              <h2 className={heading}>Coming up</h2>
              <Link className={link} href="/outreach?tab=scheduled">Scheduled emails</Link>
            </div>
            <div className="mt-2 divide-y divide-border [&>*:last-child]:pb-0">
              {upcoming.map(item => (
                <Link key={item.id} className={row} href={item.batch ? '/outreach?tab=batches' : '/outreach?tab=scheduled'}>
                  <Mark icon={item.batch ? 'outreach' : 'clock'} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{item.title || 'Untitled'}</span>
                    <span className="text-xs font-normal text-muted">{item.batch ? 'Batch' : 'Email'} · {format.format(new Date(item.at))}</span>
                  </span>
                  <LineIcon name="arrow" />
                </Link>
              ))}
              {!upcoming.length && <p className="py-4 text-sm leading-6 text-muted">No upcoming emails or batches. Choose a send time when composing an email or approving a batch.</p>}
            </div>
          </section>
        </div>
        <aside className="grid min-w-0 gap-5">
          <section className={panel}>
            <div className="flex items-center justify-between gap-2">
              <h2 className={heading}>My Gmail</h2>
              <Link className={link} href="/resources?tab=senders">Manage</Link>
            </div>
            {mailbox ? <>
              <p className="mt-4 flex items-center gap-2 text-sm"><span className="h-2 w-2 shrink-0 rounded-full bg-success" /><span className="sr-only">Connected</span><span className="truncate">{mailbox.email}</span></p>
              <p className="mt-5 text-sm text-muted"><strong className="mr-1 text-3xl font-semibold tracking-tight text-ink">{Math.max(0, mailbox.limit - mailbox.used)}</strong> sends left today</p>
              <div className="mb-2 mt-4 h-2 overflow-hidden rounded-full bg-bg3"><div className="h-full rounded-full bg-accent" style={{ width: Math.min(100, mailbox.used / Math.max(mailbox.limit, 1) * 100) + '%' }} /></div>
              <p className="text-xs text-muted">{mailbox.used} of {mailbox.limit} used, including reservations</p>
            </> : <p className="mt-4 text-sm text-muted">Connect or enable a Gmail mailbox for this brand to start sending.</p>}
          </section>
          <section className={panel}>
            <h2 className={heading}>My last 7 days</h2>
            <dl className="my-5 grid grid-cols-2 gap-4">
              {[['Emails sent', data.emails], ['Replies', data.replies]].map(([label, value]) => <div key={label}><dt className="text-sm text-muted">{label}</dt><dd className="mt-1 text-2xl font-semibold">{value}</dd></div>)}
            </dl>
            <Link className={link} href="/dashboard/reports">View reports →</Link>
          </section>
        </aside>
      </div>
    </div>
  )
}

export default function DashboardPage() {
  const { data, error, isLoading, mutate } = useSWR(
    'today',
    () => apiRequest<Today>('GET', '/api/dashboard/today'),
    OVERVIEW_POLLING,
  )
  return (
    <DashboardLayout title="Today">
      <PageHeader title="Today" />
      {isLoading && <div role="status" className={panel + ' animate-pulse text-sm text-muted'}>Loading your day…</div>}
      {(error || data?.error) && <p role="alert" className={panel + ' mb-4 text-sm'}>Couldn’t refresh Today. <button className={link} onClick={() => void mutate()}>Retry</button></p>}
      {data?.data && <Summary data={data.data} refresh={() => void mutate()} />}
    </DashboardLayout>
  )
}
