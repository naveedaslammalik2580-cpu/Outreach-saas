import Link from 'next/link'
import type { Route } from 'next'
import { formatDistanceToNow } from 'date-fns'
import type { BatchView } from '@/lib/client/batches'

export type BatchRow = Pick<BatchView, 'id' | 'name' | 'state' | 'stateLabel' | 'statusMessage' |
  'needsReapproval' | 'totalRecipients' | 'sentCount' | 'failedCount' | 'senderEmail' | 'senderName' |
  'ownerName' | 'dailyRemaining' | 'dailyThreshold' | 'updatedAt'> & { steps: { length: number } }

export function BatchRows({ batches, isAdmin, onPreview }: {
  batches: BatchRow[]
  isAdmin: boolean
  onPreview?: (id: string) => void
}) {
  return (
    <div>
      <div className="outreach-line outreach-head" aria-hidden="true">
        <span>Batch</span><span>Delivery</span><span>Leads emailed</span><span>Mailbox</span><span />
      </div>
      {batches.map(b => {
        const percent = b.totalRecipients ? Math.min(100, Math.round(b.sentCount * 100 / b.totalRecipients)) : 0
        const waiting = b.stateLabel === 'Waiting for daily limit reset' || b.statusMessage?.startsWith('Next sending window')
        const attention = b.needsReapproval || b.statusMessage === 'Gmail reconnection required'
        const caption = waiting ? 'Waiting' : attention ? 'Review needed' : b.stateLabel
        const content = <>
          <div className="flex items-center gap-3 min-w-0">
            <span className="outreach-mark" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" strokeLinecap="round"><path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/></svg>
            </span>
            <div className="min-w-0"><strong className="truncate block" title={b.name}>{b.name}</strong>
              <small>{isAdmin && b.ownerName + ' / '}{b.steps.length} {b.steps.length === 1 ? 'step' : 'steps'} &middot; {onPreview ? b.updatedAt : formatDistanceToNow(new Date(b.updatedAt), { addSuffix: true })}</small>
            </div>
          </div>
          <div className="min-w-0">
            <span className="outreach-tag" data-tone={attention ? 'warning' : waiting ? 'idle' : b.state}>{caption}</span>
            {b.statusMessage && b.statusMessage !== caption && <small>{b.statusMessage}</small>}
          </div>
          <div>
            <div className="flex justify-between text-xs tabular-nums"><span>{b.sentCount} of {b.totalRecipients}</span><span className="text-muted">{percent}%</span></div>
            <div className="outreach-meter"><div style={{ width: percent + '%' }} /></div>
            {b.failedCount > 0 && <small className="text-danger">{b.failedCount} with failures</small>}
          </div>
          <div className="min-w-0"><span className="block truncate text-sm" title={b.senderEmail ?? ''}>{b.senderName || b.senderEmail || 'Choose a mailbox'}</span>
            {b.senderEmail && <small>{b.dailyRemaining} of {b.dailyThreshold} left today</small>}
          </div>
          <svg className="outreach-arrow" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true"><path d="m7 4 6 6-6 6"/></svg>
        </>
        return onPreview
          ? <button key={b.id} type="button" className="outreach-line outreach-entry w-full text-left" onClick={() => onPreview(b.id)}>{content}</button>
          : <Link key={b.id} href={`/batches/${b.id}` as Route} className="outreach-line outreach-entry">{content}</Link>
      })}
    </div>
  )
}
