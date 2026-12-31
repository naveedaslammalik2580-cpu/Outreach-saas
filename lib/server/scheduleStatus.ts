type WorkerTick = { lockedAt: Date; expiresAt: Date; lockedBy: string }

// A recent acquisition alone does not prove a successful pass.
export function workerStatus(tick: WorkerTick | null, now: number) {
  if (!tick) return 'unknown'
  if (tick.expiresAt.getTime() > now) return 'running'
  if (now - tick.lockedAt.getTime() > 10 * 60_000) return 'late'
  if (tick.lockedBy === 'released:completed') return 'completed'
  if (tick.lockedBy === 'released:failed') return 'failed'
  return 'unconfirmed'
}

// Never send raw database or provider exceptions to the browser.
export function scheduledReason(state: string, code: string | null) {
  if (state === 'UNCERTAIN' || state === 'CLAIMED') return null
  switch (code) {
    case 'SENDER_THRESHOLD_REACHED':
    case 'GMAIL_DAILY_LIMIT':
      return 'Daily sending limit reached. The time shown is the next eligible attempt.'
    case 'SENDER_INACTIVE':
    case 'SENDER_MISSING':
    case 'GMAIL_DISCONNECTED':
    case 'SENDER_NOT_FOUND':
    case 'SENDER_NOT_ASSIGNED':
    case 'SENDER_WRONG_BRAND':
      return 'Check the sender and reconnect Gmail in Resources.'
    case 'LEAD_REPLIED':
      return 'The lead has already replied.'
    case 'RECIPIENT_CHANGED_OR_IN_SEQUENCE':
      return 'Check the recipient, recent replies and active batches before scheduling again.'
    case 'SEND_STOPPED':
      return 'Sending stopped after a final eligibility check.'
    default:
      if (state === 'FAILED') return 'Check the mailbox and email history before scheduling again.'
      if (state === 'PENDING' && code) return 'Delivery was deferred. The queue will retry automatically.'
      return null
  }
}
