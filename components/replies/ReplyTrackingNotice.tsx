'use client'

import useSWR from 'swr'
import { useAuth } from '@/lib/context/auth-context'
import { apiRequest } from '@/lib/client/api'
import type { replyTrackingStatus } from '@/lib/server/replyTracking'

type Status = Awaited<ReturnType<typeof replyTrackingStatus>>

async function loadTracking() {
  const { data, error } = await apiRequest<Status>('GET', '/api/replies/tracking')
  if (error || !data) throw new Error('Reply status unavailable')
  return data
}

export function ReplyTrackingNotice({ senderId, detailed = false }: { senderId?: string | null; detailed?: boolean }) {
  const { user, isAdmin } = useAuth()
  const { data, error, mutate } = useSWR(user ? ['reply-tracking', user.id] : null, loadTracking, {
    refreshInterval: 60000, dedupingInterval: 5000, errorRetryCount: 1,
  })
  if (error) return (
    <p role="alert" className="rounded-xl bg-bg3 p-3 text-xs text-warning">
      Reply tracking could not be checked. Follow-ups may continue after a reply.{' '}
      <button className="underline" onClick={() => void mutate()} type="button">Retry</button>
    </p>
  )
  if (!data) return <p role="status" className="text-xs text-muted">Checking reply tracking before sending…</p>

  const warning = !data.configured || data.processingFailed || data.contentFailed
  const copy = senderId && data.copySenders.includes(senderId)
  const heading = !data.configured ? 'Reply setup incomplete'
    : data.processingFailed ? 'Reply processing failed'
    : data.contentFailed ? 'Reply content unavailable'
    : 'Reply tracking configured'
  return (
    <section aria-label="Reply tracking" role={warning ? 'alert' : 'status'}
      className={'rounded-xl border px-4 py-3 text-xs leading-relaxed space-y-1 ' +
        (warning ? 'border-warning/40 bg-warning/5' : 'border-border bg-bg3') + (detailed ? ' mb-5' : '')}>
      <h3 className={'font-semibold text-sm ' + (warning ? 'text-warning' : 'text-ink')}>{heading}</h3>
      {warning && <p className="text-ink">Follow-ups may continue after a reply. Pause affected batches and record verified replies on the lead.</p>}
      {!data.configured && <p>{isAdmin ? 'Check ' + [
        !data.address && 'the receiving address', !data.signed && 'the webhook signing secret',
        !data.readable && 'the receiving API key',
      ].filter(Boolean).join(', ') + '.' : 'Ask your workspace admin to check inbound email settings.'}</p>}
      {(data.processingFailed || data.contentFailed) && <p>Inbound errors occurred in the last 24 hours. {isAdmin
        ? 'Check Resend webhook deliveries and email read permissions.' : 'Contact your workspace admin.'}</p>}
      <p className="text-muted">{data.address
        ? 'Replies go to the receiving address. Matched messages appear in Replies.'
        : 'Without a working reply address, check your Gmail inbox and the sender settings.'}{' '}
        Mail sent directly to Gmail must be recorded manually.</p>
      {copy && <p>Plain-text copies are enabled for this sender. Respond from Replies.</p>}
      {detailed && <p className="text-muted">
        {data.lastReceived ? 'Last matched reply for your senders on ' + new Date(data.lastReceived).toLocaleString() + '.'
          : 'No matched replies for your senders yet. Test with a controlled recipient before launching.'}
        {' '}Configuration alone cannot verify DNS or webhook delivery.
        {' '}Gmail copies are opt-in{data.copySenders.length ? ' for ' + data.copySenders.length + ' of your senders' : ''}.
      </p>}
      {data.copyFailed && <p className="text-warning">A Gmail copy failed in the last 24 hours. The original reply is saved here.</p>}
    </section>
  )
}
