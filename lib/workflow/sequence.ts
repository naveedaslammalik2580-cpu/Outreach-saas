/** Shared batch approval and follow-up timing rules. */
import type {
  BatchRecipient,
  BatchStep,
  RecipientStep,
  StopReason,
} from './types'
import { stripC0Controls } from '@/lib/security/sanitiser'

/** Sequence steps a lead is still eligible to receive. */
export const MAX_SEQUENCE_STEPS = 5

/**
 * Fingerprint of the content a batch owner approved.
 *
 * Covers everything that changes what a recipient receives — the sequence, the
 * sender, and the start time. A change to any of it invalidates approval, so
 * unsent steps stop until the owner approves again. Cosmetic fields such as the
 * batch name are deliberately excluded.
 */
export function sequenceSnapshot(input: {
  steps: BatchStep[]
  senderAccountId: string | null
  scheduledAt: string | null
  /** The brand the sequence was approved to send as. */
  brandId?: string | null
}): string {
  const steps = [...input.steps]
    .sort((a, b) => a.stepNumber - b.stepNumber)
    .map((s) => [
      s.stepNumber,
      s.delayDays,
      stripC0Controls(s.subject),
      stripC0Controls(s.body),
    ])
  // JSON preserves field boundaries without embedding PostgreSQL-invalid
  // control-character delimiters. The brand remains part of the approval.
  return JSON.stringify([
    steps,
    input.senderAccountId === null ? '' : stripC0Controls(input.senderAccountId),
    input.scheduledAt ?? '',
    input.brandId == null ? '' : stripC0Controls(input.brandId),
  ])
}

/** Terminal states for one step — nothing further will happen to it. */
export function isStepResolved(step: RecipientStep): boolean {
  return step.state !== 'PENDING'
}

/** A recipient is done when every step has reached a terminal state. */
export function isRecipientComplete(recipient: BatchRecipient): boolean {
  return recipient.steps.length > 0 && recipient.steps.every(isStepResolved)
}

/**
 * Stops every step a lead has not yet received.
 *
 * Used when a lead replies, unsubscribes, bounces or complains: cold outreach
 * must not continue, but already-sent history is left untouched.
 */
export function stopRemainingSteps(recipient: BatchRecipient, reason: StopReason): number {
  let stopped = 0
  for (const step of recipient.steps) {
    if (step.state === 'PENDING') {
      step.state = 'SKIPPED'
      step.stopReason = reason
      stopped += 1
    }
  }
  if (recipient.state === 'PENDING') {
    recipient.state = 'SKIPPED'
    recipient.stopReason = reason
  }
  return stopped
}

export interface NextStepDecision {
  /** The step to send now, or null when nothing is due. */
  step: RecipientStep | null
  /** Why nothing is due, when `step` is null and the recipient is unfinished. */
  reason: StopReason | null
}

/**
 * Decides what, if anything, to send to one recipient right now.
 *
 * Enforces in order: the first unresolved step only; the previous step must
 * have been accepted; and the step's own due time must have arrived.
 */
export function nextDueStep(recipient: BatchRecipient, at: Date): NextStepDecision {
  const ordered = [...recipient.steps].sort((a, b) => a.stepNumber - b.stepNumber)

  for (let i = 0; i < ordered.length; i++) {
    const step = ordered[i] as RecipientStep
    if (isStepResolved(step)) continue

    // Never run ahead of an unresolved earlier step.
    const previous = i > 0 ? (ordered[i - 1] as RecipientStep) : null
    if (previous && previous.state !== 'SENT') {
      return { step: null, reason: 'PREVIOUS_STEP_UNRESOLVED' }
    }

    if (step.dueAt && new Date(step.dueAt).getTime() > at.getTime()) {
      return { step: null, reason: step.stepNumber === 1 ? 'NOT_YET_SCHEDULED' : 'FOLLOW_UP_NOT_DUE' }
    }

    return { step, reason: null }
  }

  return { step: null, reason: null }
}

/**
 * Due time for the step after one that was just accepted.
 *
 * Measured from the accepted send, which is what makes "3 days after the last
 * email" mean what a user expects.
 */
export function dueAfter(acceptedAt: Date, delayDays: number): string {
  return new Date(acceptedAt.getTime() + delayDays * 24 * 60 * 60 * 1000).toISOString()
}
