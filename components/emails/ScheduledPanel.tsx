'use client'

import { LineIcon } from '@/components/ui/LineIcon'
import { LoadError } from '@/components/ui/LoadError'
import Link from 'next/link'
import { useScheduleClock } from '@/lib/client/useScheduleClock'
import { useState } from 'react'
import useSWR from 'swr'
import toast from 'react-hot-toast'
import { apiRequest } from '@/lib/client/api'
import { useBrands } from '@/lib/context/brand-context'
import { useAuth } from '@/lib/context/auth-context'
import { getWorkspace } from '@/lib/client/workspace'
import { formatInZone, resolveScheduleZone, browserTimeZone } from '@/lib/time/zoned'
import { SchedulePicker } from '@/components/batches/SchedulePicker'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'

type Item = {
  id: string; subject: string; runAfter: string; to: string; from: string
  state: 'PENDING' | 'CLAIMED' | 'CANCELLED' | 'FAILED' | 'UNCERTAIN'
  deferred: boolean
  reason: string | null
  overdueMinutes: number
}
const health = {
  disabled: 'Automatic delivery is disabled. Contact your administrator.',
  unknown: 'No worker check recorded. Ask an admin to verify the scheduler.',
  late: 'No worker check in over 10 minutes. Check the scheduler before retrying.',
  failed: 'The last worker run failed. Ask an admin to check the logs.',
  running: 'Worker is processing the queue.',
  completed: 'The last worker run completed.',
  unconfirmed: 'The last worker run did not report completion.',
}
const labels = { PENDING: 'Scheduled', CLAIMED: 'Processing', CANCELLED: 'Cancelled', FAILED: 'Failed', UNCERTAIN: 'Check Gmail Sent before retrying' }

export function ScheduledPanel() {
  const now = useScheduleClock()
  const { user } = useAuth()
  const { selectedId, ready } = useBrands()
  const [page, setPage] = useState(1)
  const [action, setAction] = useState<{ item: Item; method: 'PATCH' | 'DELETE' } | null>(null)
  const [time, setTime] = useState('')
  const [busy, setBusy] = useState(false)
  const { data: workspace } = useSWR('workspace', getWorkspace)
  const zone = resolveScheduleZone(workspace?.data?.timezone, browserTimeZone())
  const { data, mutate, error } = useSWR(ready && user ? ['scheduled', user.id, selectedId, page] : null,
    () => apiRequest<{ items: Item[]; more: boolean; worker: keyof typeof health; lastCheck: string | null }>('GET', '/api/emails/scheduled?page=' + page),
    { refreshInterval: 30000 })
  async function submit() {
    if (!action || busy) return
    setBusy(true)
    try {
      const { error } = await apiRequest(action.method, '/api/emails/scheduled', { id: action.item.id, scheduledAt: time })
      if (error) toast.error(error)
      else toast.success(action.method === 'DELETE' ? 'Email cancelled' : 'New time saved')
      setAction(null)
      await mutate()
    } finally { setBusy(false) }
  }
  return <section className="rounded-2xl border border-border bg-bg2 shadow-sm">
    <header className="px-5 py-5 border-b border-border">
      <h2 className="font-semibold tracking-tight text-lg text-ink">Scheduled emails</h2>
      <p className="text-sm text-muted mt-1">Your individual emails in {zone}. Manage sequences under Batches.</p>
      {data?.data && <p role="status" className={'mt-3 rounded-lg px-3 py-2 text-sm ' +
        (['completed', 'running'].includes(data.data.worker) ? 'bg-bg3 text-muted' : 'bg-amber-50 text-warning font-medium')}>
        {health[data.data.worker]}
        {data.data.lastCheck && ' Last check ' + formatInZone(new Date(data.data.lastCheck), zone) + '.'}
      </p>}
    </header>
    {error ? <LoadError subject="scheduled emails" retry={() => void mutate()} /> : !data ? <p role="status" className="p-6 text-sm text-muted">Loading your schedule...</p> :
      data.error ? <p className="p-6 text-danger" role="alert">{data.error} <button onClick={() => void mutate()}>Retry</button></p> :
      data.data?.items.length ? data.data.items.map(item =>
        <article key={item.id} className="flex flex-wrap gap-4 p-5 border-b border-border last:border-0 items-center">
          <div className="flex-1 min-w-0 basis-56">
            <h3 className="truncate font-semibold text-sm text-ink">{item.subject}</h3>
            <p className="truncate text-sm text-muted mt-1">To {item.to}</p>
            <p className="truncate text-xs text-muted mt-1">From {item.from}</p>
          </div>
          <div className="basis-60 text-sm">
            <p className="font-medium text-ink">{formatInZone(new Date(item.runAfter), zone)}</p>
            <p className={item.state === 'FAILED' ? 'text-danger font-medium' : item.overdueMinutes >= 5 || item.state === 'UNCERTAIN' ? 'text-warning font-medium' : item.state === 'PENDING' ? 'text-accent' : 'text-muted'}>{item.state === 'PENDING' && item.overdueMinutes >= 5 ? 'Overdue by ' + item.overdueMinutes + ' min' : item.deferred && item.state === 'PENDING' ? 'Waiting to retry' : labels[item.state]}</p>
            {item.reason && <p className="mt-1 text-xs text-muted">{item.reason}</p>}
          </div>
          {item.state === 'PENDING' && <div className="flex gap-2">
            {!item.deferred && <Button size="sm" variant="secondary" onClick={() => { setTime(item.runAfter); setAction({ item, method: 'PATCH' }) }}>Reschedule</Button>}
            <Button size="sm" variant="warning" onClick={() => setAction({ item, method: 'DELETE' })}>Cancel</Button>
          </div>}
        </article>) :
        <div className="text-center px-6 py-12">
          <div className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-[#f1eeff] text-accent"><LineIcon name="clock" size={23} /></div>
          <h3 className="text-lg font-semibold text-ink">No scheduled emails</h3>
          <p className="text-sm text-muted mt-2">Open a lead, compose an email and choose Schedule for later.</p>
          <Link className="mt-4 inline-block text-accent font-medium text-sm" href="/leads">Browse leads &rarr;</Link></div>}
    {(page > 1 || data?.data?.more) && <div className="flex gap-3 justify-end p-4">
      <Button disabled={page === 1} variant="ghost" onClick={() => setPage(page - 1)}>Previous</Button>
      <Button disabled={!data?.data?.more} variant="ghost" onClick={() => setPage(page + 1)}>Next</Button>
    </div>}
    <Modal isOpen={action?.method === 'PATCH'} onClose={() => setAction(null)} title="Reschedule email">
      <p className="mb-4 text-sm text-muted">{action?.item.subject}</p>
      <SchedulePicker value={time} timeZone={zone} onChange={setTime} />
      <Button className="w-full mt-5" disabled={!(Date.parse(time) > now)} loading={busy} onClick={() => void submit()}>Save new time</Button>
    </Modal>
    <ConfirmDialog isOpen={action?.method === 'DELETE'} title="Cancel scheduled email?" confirmLabel="Cancel email"
      message={'This will stop the pending message to ' + action?.item.to + '.'} loading={busy}
      onConfirm={() => void submit()} onClose={() => setAction(null)} />
  </section>
}
