/**
 * Shared domain types for the approval-based outreach workflow.
 *
 * Used by the XLSX importer, the mock API handlers, the client API modules and
 * the UI so every layer agrees on one vocabulary.
 */

// ── Reply qualification ─────────────────────────────────────────────────────

/**
 * Whether a replying lead is a real opportunity.
 *
 * Deliberately separate from the pipeline `stage`. Judging a reply worthwhile
 * is not the same as booking a meeting or closing, so qualifying must never
 * move a lead to MEETING or CLOSED on its own.
 */
export const LEAD_QUALIFICATIONS = ['NOT_ASSESSED', 'QUALIFIED', 'NOT_QUALIFIED'] as const

export type LeadQualification = (typeof LEAD_QUALIFICATIONS)[number]

export const QUALIFICATION_META: Record<
  LeadQualification,
  { label: string; tone: 'neutral' | 'success' | 'danger' }
> = {
  NOT_ASSESSED: { label: 'Not assessed', tone: 'neutral' },
  QUALIFIED: { label: 'Qualified', tone: 'success' },
  NOT_QUALIFIED: { label: 'Not qualified', tone: 'danger' },
}

/** How a reply reached us. */
export const REPLY_SOURCES = ['PROVIDER', 'MANUAL'] as const

export type ReplySource = (typeof REPLY_SOURCES)[number]

export const REPLY_SOURCE_META: Record<ReplySource, { label: string; description: string }> = {
  PROVIDER: {
    label: 'Received',
    description: 'Delivered to the inbound address and matched to the original email.',
  },
  MANUAL: {
    label: 'Recorded manually',
    description:
      'Logged by a person, not confirmed by the email provider. Used when someone replied out of band.',
  },
}

// ── Automation batches ──────────────────────────────────────────────────────

export const BATCH_STATES = [
  'DRAFT',
  'READY_FOR_REVIEW',
  'APPROVED',
  'SCHEDULED',
  'SENDING',
  'PAUSED_SENDER_CHANGE_REQUIRED',
  'PAUSED_BY_USER',
  'COMPLETED',
  'CANCELLED',
] as const

export type BatchState = (typeof BATCH_STATES)[number]

/** Short label and tone for rendering a batch state consistently. */
export const BATCH_STATE_META: Record<
  BatchState,
  { label: string; tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger'; description: string }
> = {
  DRAFT: {
    label: 'Draft',
    tone: 'neutral',
    description: 'Leads imported. Open the review wizard to prepare this batch.',
  },
  READY_FOR_REVIEW: {
    label: 'Ready for review',
    tone: 'info',
    description: 'Waiting for a template, sender confirmation and a schedule.',
  },
  APPROVED: {
    label: 'Approved',
    tone: 'success',
    description: 'Approved by the owner and waiting to be scheduled.',
  },
  SCHEDULED: {
    label: 'Scheduled',
    tone: 'success',
    description: 'Approved and queued for its scheduled send time.',
  },
  SENDING: {
    label: 'Sending',
    tone: 'info',
    description: 'Simulated sending is in progress.',
  },
  PAUSED_SENDER_CHANGE_REQUIRED: {
    label: 'Sender change required',
    tone: 'warning',
    description:
      'The daily limit for this sender was reached. Choose another sender assigned to you, or wait for the daily reset.',
  },
  PAUSED_BY_USER: {
    label: 'Paused',
    tone: 'warning',
    description: 'Paused manually. Resume when you are ready to continue.',
  },
  COMPLETED: {
    label: 'Completed',
    tone: 'success',
    description: 'Every eligible lead in this batch has been processed.',
  },
  CANCELLED: {
    label: 'Cancelled',
    tone: 'danger',
    description: 'Cancelled. No further sends will be attempted.',
  },
}

/** States in which the batch is finished and cannot be resumed. */
export const TERMINAL_BATCH_STATES: readonly BatchState[] = ['COMPLETED', 'CANCELLED']

/** States a user may pause from. */
export const PAUSABLE_BATCH_STATES: readonly BatchState[] = [
  'APPROVED',
  'SCHEDULED',
  'SENDING',
]

// ── Per-recipient outcome inside a batch ────────────────────────────────────

export const BATCH_RECIPIENT_STATES = [
  'PENDING',
  'SENT',
  'SKIPPED',
  'FAILED',
] as const

export type BatchRecipientState = (typeof BATCH_RECIPIENT_STATES)[number]

/**
 * Why a recipient was not sent to. Mirrors the stop conditions the real
 * dispatcher will need to honour.
 */
export const STOP_REASONS = [
  'LEAD_REPLIED',
  'LEAD_UNSUBSCRIBED',
  'LEAD_BOUNCED',
  'LEAD_COMPLAINED',
  'LEAD_INVALID',
  'LEAD_SUPPRESSED',
  'DUPLICATE_STEP',
  'BATCH_PAUSED_BY_USER',
  'BATCH_PAUSED_SENDER_CHANGE',
  'SENDER_INACTIVE',
  'SENDER_MISSING',
  'SENDER_THRESHOLD_REACHED',
  'NOT_YET_SCHEDULED',
  'FOLLOW_UP_NOT_DUE',
  'PREVIOUS_STEP_UNRESOLVED',
  'SEQUENCE_EDITED_NEEDS_APPROVAL',
  'LEAD_DELETED',
] as const

export type StopReason = (typeof STOP_REASONS)[number]

export const STOP_REASON_LABELS: Record<StopReason, string> = {
  LEAD_REPLIED: 'Lead already replied — no further outreach sent',
  LEAD_UNSUBSCRIBED: 'Lead unsubscribed',
  LEAD_BOUNCED: 'Previous email bounced',
  LEAD_COMPLAINED: 'Lead marked a previous email as spam',
  LEAD_INVALID: 'Lead email address is not valid',
  LEAD_SUPPRESSED: 'Lead is on the suppression list',
  DUPLICATE_STEP: 'This sequence step was already sent to the lead',
  BATCH_PAUSED_BY_USER: 'Batch was paused by its owner',
  BATCH_PAUSED_SENDER_CHANGE: 'Batch paused — a manual sender change is required',
  SENDER_INACTIVE: 'Assigned sender account is inactive',
  SENDER_MISSING: 'No default sender account is assigned',
  SENDER_THRESHOLD_REACHED: 'Daily limit for this sender was reached',
  NOT_YET_SCHEDULED: 'Scheduled send time has not arrived yet',
  FOLLOW_UP_NOT_DUE: 'Follow-up is not due yet',
  PREVIOUS_STEP_UNRESOLVED: 'Waiting for the previous step to be sent',
  SEQUENCE_EDITED_NEEDS_APPROVAL: 'Sequence was edited — approve it again to continue',
  LEAD_DELETED: 'Lead was deleted',
}

/**
 * One email in a batch's sequence.
 *
 * Step 1 is the initial email and always has `delayDays: 0`. Later steps wait
 * `delayDays` after the *previous accepted send* for that recipient — not after
 * import — so a lead contacted late still gets the intended gap.
 */
export interface BatchStep {
  id: string
  stepNumber: number
  /** Days after the previous accepted send. Ignored for step 1. */
  delayDays: number
  templateId: string | null
  subject: string
  body: string
}

/** Per-recipient progress through one step. */
export interface RecipientStep {
  stepNumber: number
  state: BatchRecipientState
  stopReason: StopReason | null
  emailLogId: string | null
  sentAt: string | null
  /** When this step becomes eligible; null until the previous step lands. */
  dueAt: string | null
}

export interface BatchRecipient {
  brandId?: string
  brand?: { id: string; name: string }
  id: string
  batchId: string
  leadId: string
  leadName: string
  leadEmail: string
  leadCompany: string
  state: BatchRecipientState
  stopReason: StopReason | null
  emailLogId: string | null
  sentAt: string | null
  /** Progress for every step in the batch's sequence. */
  steps: RecipientStep[]
}

export interface AutomationBatch {
  brandId?: string
  brand?: { id: string; name: string }
  id: string
  name: string
  state: BatchState
  workspaceId: string
  /** The user whose leads these are and who must approve the batch. */
  ownerId: string
  /** Admin who created the batch on the owner's behalf, when applicable. */
  createdById: string
  templateId: string | null
  /** Subject/body of step 1, copied from the template; editing never edits it. */
  subject: string
  body: string
  /** The full sequence: step 1 plus any follow-ups. */
  steps: BatchStep[]
  /**
   * Fingerprint of the content approved by the owner.
   *
   * Set at approval. If the sequence is edited afterwards this no longer
   * matches, and unsent steps are blocked until the batch is approved again.
   */
  approvedSnapshot: string | null
  senderAccountId: string | null
  scheduledAt: string | null
  approvedAt: string | null
  approvedById: string | null
  /** Set when the batch pauses for a sender change. */
  pausedReason: StopReason | null
  totalRecipients: number
  sentCount: number
  skippedCount: number
  failedCount: number
  createdAt: string
  updatedAt: string
}

// ── XLSX import ─────────────────────────────────────────────────────────────

/** Fields an uploaded workbook column can be mapped onto. */
export const IMPORT_FIELDS = [
  'email',
  // A single full-name column. Split into first/last name for any row whose
  // First Name and Last Name cells are empty. Optional, like everything but Email.
  'name',
  'firstName',
  'lastName',
  'company',
  'phone',
  'linkedinUrl',
  'notes',
] as const

export type ImportField = (typeof IMPORT_FIELDS)[number]

export const IMPORT_FIELD_LABELS: Record<ImportField, string> = {
  email: 'Email',
  name: 'Name (full)',
  firstName: 'First Name',
  lastName: 'Last Name',
  company: 'Company',
  phone: 'Phone',
  linkedinUrl: 'LinkedIn URL',
  notes: 'Notes',
}

/** Only Email is required; everything else is optional. */
export const REQUIRED_IMPORT_FIELDS: readonly ImportField[] = ['email']

export const ROW_ERROR_CODES = [
  'EMAIL_MISSING',
  'EMAIL_INVALID',
  'EMAIL_FORMULA',
  'DUPLICATE_IN_FILE',
  'DUPLICATE_FOR_USER',
] as const

export type RowErrorCode = (typeof ROW_ERROR_CODES)[number]

export const ROW_ERROR_LABELS: Record<RowErrorCode, string> = {
  EMAIL_MISSING: 'Email is missing',
  EMAIL_INVALID: 'Email format is not valid',
  EMAIL_FORMULA: 'Cell contains a formula instead of a plain value',
  DUPLICATE_IN_FILE: 'Duplicate of an earlier row in this workbook',
  DUPLICATE_FOR_USER: 'This user already owns a lead with this email',
}

/** A single parsed and validated workbook row. */
export interface ImportRow {
  /** 1-based row number in the worksheet, including the header row. */
  rowNumber: number
  email: string
  firstName: string
  lastName: string
  company: string
  phone: string
  linkedinUrl: string
  notes: string
  errors: RowErrorCode[]
  /** Non-blocking note, e.g. another workspace user owns the same email. */
  warning: string | null
}

export interface ImportSummary {
  totalRows: number
  valid: number
  invalid: number
  duplicateInFile: number
  duplicateForUser: number
  imported: number
  skipped: number
}

export const EMPTY_IMPORT_SUMMARY: ImportSummary = {
  totalRows: 0,
  valid: 0,
  invalid: 0,
  duplicateInFile: 0,
  duplicateForUser: 0,
  imported: 0,
  skipped: 0,
}

// ── Notifications ───────────────────────────────────────────────────────────

export const NOTIFICATION_TYPES = [
  'IMPORT_COMPLETED',
  'IMPORT_ROWS_REJECTED',
  'BATCH_READY_FOR_REVIEW',
  'BATCH_APPROVED',
  'BATCH_SENDING_STARTED',
  'SENDER_THRESHOLD_REACHED',
  'SENDER_CHANGE_REQUIRED',
  'SENDER_CHANGED',
  'EMAIL_FAILED',
  'NEW_REPLY',
  'EMAIL_BOUNCED',
  'LEAD_UNSUBSCRIBED',
  'BATCH_COMPLETED',
  'ADMIN_WARNING',
  'EXTERNAL_REPLY_RECORDED',
  'SEQUENCE_STOPPED_BY_REPLY',
  'FOLLOW_UP_FAILED',
  'SEQUENCE_COMPLETED',
  // Emitted for a manual one-off send (lib/server/dispatch.ts). Added to the
  // server without a matching entry here, which crashed /notifications for any
  // user holding one — see `notificationTypeMeta` below.
  'EMAIL_SENT',
  // Present in stored data without an entry here. Listed so they render with a
  // real label rather than the generic fallback.
  'BATCH_PAUSED',
  'SENDER_WARMUP',
  'LEAD_REPLIED',
  // Raised on the first recorded open of a message (lib/db/emails.ts), whether
  // the tracking pixel or a provider webhook reported it.
  'EMAIL_OPENED',
] as const

export type NotificationType = (typeof NOTIFICATION_TYPES)[number]

export const NOTIFICATION_SEVERITIES = ['INFO', 'SUCCESS', 'WARNING', 'CRITICAL'] as const

export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number]

export interface NotificationTypeMeta {
  label: string
  severity: NotificationSeverity
  icon: string
}

export const NOTIFICATION_TYPE_META: Record<NotificationType, NotificationTypeMeta> = {
  EMAIL_SENT: { label: 'Email sent', severity: 'SUCCESS', icon: '📤' },
  EMAIL_OPENED: { label: 'Email opened', severity: 'SUCCESS', icon: '👀' },
  BATCH_PAUSED: { label: 'Batch paused', severity: 'WARNING', icon: '⏸' },
  SENDER_WARMUP: { label: 'Sender warm-up', severity: 'INFO', icon: '🌡' },
  LEAD_REPLIED: { label: 'Lead replied', severity: 'SUCCESS', icon: '💬' },
  IMPORT_COMPLETED: { label: 'Import completed', severity: 'SUCCESS', icon: '📥' },
  IMPORT_ROWS_REJECTED: { label: 'Rows rejected', severity: 'WARNING', icon: '⚠' },
  BATCH_READY_FOR_REVIEW: { label: 'Ready for review', severity: 'INFO', icon: '📋' },
  BATCH_APPROVED: { label: 'Batch approved', severity: 'SUCCESS', icon: '✓' },
  BATCH_SENDING_STARTED: { label: 'Sending started', severity: 'INFO', icon: '🚀' },
  SENDER_THRESHOLD_REACHED: { label: 'Daily limit reached', severity: 'WARNING', icon: '🛑' },
  SENDER_CHANGE_REQUIRED: { label: 'Sender change required', severity: 'CRITICAL', icon: '🔁' },
  SENDER_CHANGED: { label: 'Sender changed', severity: 'SUCCESS', icon: '📧' },
  EMAIL_FAILED: { label: 'Email failed', severity: 'CRITICAL', icon: '✕' },
  NEW_REPLY: { label: 'New reply', severity: 'SUCCESS', icon: '💬' },
  EMAIL_BOUNCED: { label: 'Email bounced', severity: 'WARNING', icon: '↩' },
  LEAD_UNSUBSCRIBED: { label: 'Lead unsubscribed', severity: 'WARNING', icon: '🚫' },
  BATCH_COMPLETED: { label: 'Batch completed', severity: 'SUCCESS', icon: '🏁' },
  ADMIN_WARNING: { label: 'Admin warning', severity: 'CRITICAL', icon: '🛡' },
  EXTERNAL_REPLY_RECORDED: { label: 'External reply recorded', severity: 'INFO', icon: '📝' },
  SEQUENCE_STOPPED_BY_REPLY: { label: 'Sequence stopped', severity: 'SUCCESS', icon: '🛑' },
  FOLLOW_UP_FAILED: { label: 'Follow-up failed', severity: 'CRITICAL', icon: '✕' },
  SEQUENCE_COMPLETED: { label: 'Sequence completed', severity: 'SUCCESS', icon: '🏁' },
}

export interface AppNotification {
  brandId?: string
  brand?: { id: string; name: string }
  id: string
  workspaceId: string
  /** The user this notification belongs to. Admin rows are workspace-wide. */
  userId: string
  type: NotificationType
  severity: NotificationSeverity
  title: string
  message: string
  read: boolean
  createdAt: string
  /** In-app destination, already scoped to the reader's permissions. */
  href: string | null
  /** Populated for admin rows so the responsible user is identifiable. */
  actorId: string | null
  actorName: string | null
  /** Stable key used to suppress duplicate notifications for one event. */
  dedupeKey: string
  /**
   * True for demo fixture rows, false for notifications raised by a real
   * action. Lets tests and the UI tell staged data from genuine events.
   */
  seeded?: boolean
}

// ── Admin per-user performance ──────────────────────────────────────────────

/**
 * One row of `GET /api/performance`.
 *
 * The single definition of the response: the server builds it
 * (`lib/server/performance.ts` aliases it as `UserPerformanceRow`), the mock
 * API returns it and the Performance tab reads it. It used to be declared
 * twice with different field names, and the tab read `emailsSent` and
 * `replied`, which the real API never sent.
 */
export interface UserPerformance {
  userId: string
  name: string
  email: string
  role: string
  leadsOwned: number
  /** Every send attempt, including ones the provider rejected. */
  emailsAttempted: number
  /** Provider-accepted messages. A 3-step sequence to one lead counts 3. */
  emailsAccepted: number
  /** Distinct leads that received at least one delivered (accepted, not bounced) message. */
  uniqueLeadsContacted: number
  delivered: number
  opened: number
  /** Delivered emails with a recorded click. */
  clicked: number
  /** Distinct contacted leads that replied. The reply-rate numerator. */
  leadsReplied: number
  /** Total provider-confirmed reply messages. Never the numerator. */
  replyMessages: number
  /** Replies a person logged by hand. Reported apart from confirmed replies. */
  manualReplyRecords: number
  /** leadsReplied / uniqueLeadsContacted, as a percentage to one decimal. */
  replyRate: number
  bounced: number
  failed: number
  pendingFollowUps: number
  activeBatches: number
  activeCampaigns: number
  /** Accepted sends by provider. Gmail sends count in emailsAccepted too. */
  gmailSent?: number
  brevoSent?: number
  resendSent?: number
  /** CONNECTED | EXPIRED | NOT_CONNECTED across the user's sender mailboxes. */
  mailboxStatus?: string
}

/**
 * The signed-in user's own figures, for the dashboard's "My Performance".
 * Counts follow `UserPerformance`; rates are percentages to one decimal.
 */
export interface MyPerformance {
  /** Provider-accepted emails. */
  emailsSent: number
  opened: number
  /** Opened over delivered. */
  openRate: number
  clicked: number
  /** Clicked over delivered. */
  clickRate: number
  /** Distinct contacted leads that replied. */
  replied: number
  /** Distinct leads replied over distinct leads contacted, as in the team table. */
  replyRate: number
  /** Accepted emails from a sequence step after the first. */
  followUpsSent: number
  bounced: number
  /** Bounced over emails sent. */
  bounceRate: number
}

/** What an unrecognised notification renders as. */
const UNKNOWN_NOTIFICATION_META: NotificationTypeMeta = {
  label: 'Notification',
  severity: 'INFO',
  icon: '🔔',
}

/**
 * Display metadata for a notification type, **never** `undefined`.
 *
 * `NOTIFICATION_TYPE_META` is typed `Record<NotificationType, …>`, so TypeScript
 * believes every lookup succeeds. That belief is false at runtime: `type` comes
 * from a `String` database column, and the server can store a type that has no
 * entry here — which is exactly what happened when `EMAIL_SENT` was added to the
 * dispatcher without a matching row, and what the stored `BATCH_PAUSED`,
 * `SENDER_WARMUP` and `LEAD_REPLIED` rows already were. The render path did
 * `NOTIFICATION_TYPE_META[n.type].icon`, got `undefined`, and threw inside a
 * `.map`, so React replaced the whole page with "Application error: a
 * client-side exception has occurred" for every user holding one such row.
 *
 * Read data-driven types through this function. A missing entry now degrades
 * to a generic bell and label instead of taking the page down, so the next
 * type added server-side cannot repeat the outage even if this table is not
 * updated in the same change.
 */
export function notificationTypeMeta(type: string): NotificationTypeMeta {
  // An own-property check, not a plain index. On an ordinary object literal,
  // `table['constructor']`, `table['toString']` and `table['__proto__']` resolve
  // to inherited `Object.prototype` members rather than `undefined`, so a `??`
  // fallback would never fire for them and the caller would get a function back
  // where it expected `{ icon, label }`. The type string is stored data, so it
  // is not ours to assume will never be one of those names.
  return Object.prototype.hasOwnProperty.call(NOTIFICATION_TYPE_META, type)
    ? NOTIFICATION_TYPE_META[type as NotificationType]
    : UNKNOWN_NOTIFICATION_META
}
