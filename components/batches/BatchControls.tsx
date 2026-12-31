'use client'

/**
 * Lifecycle controls for an approved batch: pause, resume, cancel, the manual
 * sender change required after the daily threshold, and sending due steps now.
 *
 * The sender is never rotated automatically — the user must pick another
 * sender on the batch's brand, or wait for the daily reset.
 */
import { ReplyTrackingNotice } from '@/components/replies/ReplyTrackingNotice'
import { windowLabel } from '@/lib/time/sendWindow'
import { useCallback, useState } from 'react'
import { useAuth } from '@/lib/context/auth-context'
import useSWR from 'swr'
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { senderLabel } from '@/lib/names/senderName'
import {
  approveBatch,
  cancelBatch,
  changeBatchSender,
  pauseBatch,
  resumeBatch,
  sendDueSteps,
  describeSendDue,
  type BatchView,
} from '@/lib/client/batches'
import { getMemberSenders, type MemberSender } from '@/lib/client/workspace'
import { readItems } from '@/lib/client/shape'
import { PAUSABLE_BATCH_STATES, TERMINAL_BATCH_STATES } from '@/lib/workflow/types'

const SELECT_STYLE: React.CSSProperties = {
  background: 'rgb(var(--color-bg2))',
  border: '1px solid rgb(var(--color-border))',
  color: 'rgb(var(--color-ink))',
  borderRadius: '0.5rem',
  padding: '0.45rem 0.6rem',
  fontSize: '14px',
  width: '100%',
  cursor: 'pointer',
  minHeight: '2.25rem',
}

export function BatchControls({
  batch,
  onUpdated,
}: {
  batch: BatchView
  onUpdated: () => void
}) {
  const { user } = useAuth()
  const isOwner = user?.id === batch.ownerId
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [confirmSend, setConfirmSend] = useState(false)
  const dueCount = batch.dueStepCount ?? 0
  const [newSenderId, setNewSenderId] = useState('')

  // A daily-limit wait is not a sender-change problem: it resumes
  // automatically. Only a reapproval park offers the sender switch.
  const needsSenderChange =
    batch.state === 'PAUSED_SENDER_CHANGE_REQUIRED' &&
    batch.pausedReason !== 'SENDER_THRESHOLD_REACHED'

  const { data: sendersRes } = useSWR(`controls-senders-${batch.ownerId}-${batch.brandId}`, () =>
    getMemberSenders(batch.ownerId, batch.brandId),
  )
  // `readItems` rather than `?? []`: the payload is an envelope, and a shape
  // this build does not understand must render as empty, never throw.
  const senders = readItems<MemberSender>(sendersRes?.data)
  // Only senders below the daily threshold are usable right now.
  const available = senders.filter((s) => s.isActive && s.id !== batch.senderAccountId)

  const run = useCallback(
    async (key: string, fn: () => Promise<{ error: string | null }>, success: string) => {
      setBusy(key)
      const { error } = await fn()
      setBusy(null)
      if (error) {
        toast.error(error)
        return
      }
      toast.success(success)
      onUpdated()
    },
    [onUpdated],
  )

  const sendDue = useCallback(async () => {
    setBusy('send')
    const { data, error } = await sendDueSteps(batch.id)
    setBusy(null)
    if (error || !data) {
      toast.error(error ?? 'Sending failed')
    } else if (data.failed > 0) {
      toast.error(describeSendDue(data))
    } else {
      toast.success(describeSendDue(data))
    }
    // Refresh even after a partial failure: some steps may have been sent.
    onUpdated()
  }, [batch.id, onUpdated])

  const terminal = TERMINAL_BATCH_STATES.includes(batch.state)

  return (
    <div className="rounded-2xl border border-border bg-bg2 shadow-sm p-5 space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-ink">Sending controls</h2>
        <p className="text-xs text-muted mt-1 leading-relaxed">
          {batch.statusMessage ?? batch.stateDescription}
        </p>
        {batch.sendWindow && <p className="mt-3 rounded-lg px-3 py-2 bg-bg3 text-xs text-accent font-medium leading-relaxed">{windowLabel(batch.sendWindow)}</p>}
        {typeof batch.remainingCount === 'number' && batch.remainingCount > 0 && (
          <p className="text-xs text-muted mt-1">
            {batch.remainingCount} email{batch.remainingCount === 1 ? '' : 's'} remaining
            {typeof batch.dailyRemaining === 'number'
              ? ` · ${batch.dailyRemaining} of today's limit left`
              : ''}
          </p>
        )}
      </div>

      {!terminal && isOwner && <ReplyTrackingNotice senderId={batch.senderAccountId} />}
      {!terminal && !isOwner && <p className="text-sm text-muted">Only {batch.ownerName} can approve or send from their Gmail mailbox.</p>}
      {!terminal && isOwner && batch.needsReapproval && (
        <div className="space-y-2">
          <p className="text-sm text-muted">Review the sender and sequence before approving the remaining emails.</p>
          {batch.approvalBlocker && <p className="text-sm text-danger">{batch.approvalBlocker}</p>}
          <Button disabled={!!batch.approvalBlocker} loading={busy === 'approve'}
            onClick={() => void run('approve', () => approveBatch(batch.id), 'Batch approved and scheduled')}>
            Approve and schedule remaining emails
          </Button>
        </div>
      )}
      {/* Daily sender usage */}
      {batch.senderAccountId && (
        <div className="rounded-lg border border-border p-3">
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="text-muted">
              {batch.senderName ?? 'Sender'} · today
            </span>
            <span
              className={
                batch.dailySuccessCount >= batch.dailyThreshold
                  ? 'text-danger font-semibold'
                  : 'text-ink'
              }
            >
              {batch.dailySuccessCount} / {batch.dailyThreshold}
            </span>
          </div>
          <div
            className="h-1.5 rounded-full overflow-hidden"
            style={{ background: 'rgb(var(--color-border))' }}
            role="progressbar"
            aria-valuenow={batch.dailySuccessCount}
            aria-valuemin={0}
            aria-valuemax={batch.dailyThreshold}
            aria-label="Successful sends from this sender today"
          >
            <div
              style={{
                width: `${Math.min(100, (batch.dailySuccessCount / batch.dailyThreshold) * 100)}%`,
                height: '100%',
                background:
                  batch.dailySuccessCount >= batch.dailyThreshold ? 'rgb(var(--color-danger))' : 'rgb(var(--color-accent))',
              }}
            />
          </div>
          <p className="text-[10px] text-muted mt-1.5">
            Sending capacity used today, including accepted, in-flight and
            unconfirmed sends from this mailbox.
          </p>
        </div>
      )}

      {/* Manual sender change */}
      {isOwner && needsSenderChange && (
        <div
          className="rounded-lg p-3 space-y-2"
          style={{
            background: 'rgba(245,158,11,0.08)',
            border: '1px solid rgba(245,158,11,0.28)',
          }}
        >
          <p className="text-xs font-semibold text-warning">
            Manual sender change required
          </p>
          <p className="text-xs text-muted leading-relaxed">
            This batch needs a sender decision before it can continue.
            Choose another sender on this brand. Senders are never switched automatically.
          </p>

          {available.length === 0 ? (
            <p className="text-xs text-muted">
              You have no other active sender available. Connect another Gmail
              mailbox for this brand.
            </p>
          ) : (
            <div className="flex flex-col sm:flex-row gap-2">
              <select
                aria-label="New sender account"
                value={newSenderId}
                onChange={(e) => setNewSenderId(e.target.value)}
                style={SELECT_STYLE}
              >
                <option value="">— Select a sender —</option>
                {available.map((s) => (
                  <option key={s.id} value={s.id}>
                    {senderLabel(s)}
                  </option>
                ))}
              </select>
              <Button
                onClick={() =>
                  void run(
                    'sender',
                    () => changeBatchSender(batch.id, newSenderId),
                    'Sender updated. Check the batch status before sending.',
                  )
                }
                loading={busy === 'sender'}
                disabled={!newSenderId}
              >
                Switch sender
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Lifecycle actions */}
      <div className="flex flex-wrap gap-2">
        {PAUSABLE_BATCH_STATES.includes(batch.state) && (
          <Button
            variant="secondary"
            onClick={() => void run('pause', () => pauseBatch(batch.id), 'Batch paused')}
            loading={busy === 'pause'}
          >
            Pause
          </Button>
        )}

        {isOwner && !batch.needsReapproval && (batch.state === 'PAUSED_BY_USER' || needsSenderChange) && (
          <Button
            variant="secondary"
            onClick={() => void run('resume', () => resumeBatch(batch.id), 'Batch resumed')}
            loading={busy === 'resume'}
          >
            Resume
          </Button>
        )}

        {isOwner && !batch.needsReapproval && (batch.state === 'SCHEDULED' || batch.state === 'SENDING') && dueCount > 0 && (
          <Button onClick={() => setConfirmSend(true)} loading={busy === 'send'}>
            Send due follow-ups ({dueCount})
          </Button>
        )}

        {!terminal && (
          <Button variant="danger" onClick={() => setConfirmCancel(true)}>
            Cancel batch
          </Button>
        )}
      </div>

      <p className="text-[10px] text-muted">
        Approved batches send automatically on schedule; this button sends due
        steps now. Every send re-checks the sender, brand, suppression, replies
        and today&apos;s limit.
      </p>

      <ConfirmDialog
        isOpen={confirmSend}
        onClose={() => setConfirmSend(false)}
        onConfirm={() => {
          setConfirmSend(false)
          void sendDue()
        }}
        title="Send due follow-ups?"
        message={`Send ${dueCount} due follow-up${dueCount === 1 ? '' : 's'} now?`}
        confirmLabel="Send now"
      />

      <ConfirmDialog
        isOpen={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        onConfirm={() => {
          setConfirmCancel(false)
          void run('cancel', () => cancelBatch(batch.id), 'Batch cancelled')
        }}
        title="Cancel this batch?"
        message="Remaining recipients will not be contacted. This cannot be undone."
        confirmLabel="Cancel batch"
      />
    </div>
  )
}
