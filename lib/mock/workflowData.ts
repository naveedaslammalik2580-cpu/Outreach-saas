/**
 * Seed data for the approval workflow: automation batches, their recipients,
 * notifications and the per-sender daily success counters.
 *
 * Kept beside data.ts rather than inside it so neither file becomes unwieldy.
 * Everything is fabricated; no address outside example.com is used.
 */
import type {
  AppNotification,
  AutomationBatch,
  BatchRecipient,
  BatchStep,
  NotificationType,
} from '@/lib/workflow/types'
import { initialRecipientSteps, sequenceSnapshot } from '@/lib/workflow/sequence'
import { NOTIFICATION_TYPE_META } from '@/lib/workflow/types'
import type { Lead } from '@/lib/client/leads'
import { DEFAULT_WORKSPACE_TIMEZONE, now, workspaceDayFor } from '@/lib/workflow/clock'

/**
 * Successful sends counted per workspace + user + sender + workspace day.
 * The composite key is built by `senderCounterKey`.
 */
export interface SenderDailyCounter {
  key: string
  workspaceId: string
  userId: string
  senderAccountId: string
  /** Workspace calendar day, YYYY-MM-DD. */
  day: string
  successCount: number
}

/**
 * Workspace calendar day for the threshold counter.
 *
 * Goes through the shared clock so tests can pin an instant, and through the
 * workspace timezone so the reset happens at local midnight rather than UTC.
 */
export function workspaceDay(at?: Date, timeZone: string = DEFAULT_WORKSPACE_TIMEZONE): string {
  return workspaceDayFor(at ?? now(), timeZone)
}

export function senderCounterKey(
  workspaceId: string,
  userId: string,
  senderAccountId: string,
  day: string,
): string {
  return `${workspaceId}|${userId}|${senderAccountId}|${day}`
}

interface SeedContext {
  workspaceId: string
  adminId: string
  userId: string
  secondUserId: string
  leads: Lead[]
  daysAgo: (days: number, hourOffset?: number) => string
  daysAhead: (days: number, hourOffset?: number) => string
}

/** One-step sequence: just the initial email. */
function singleStep(id: string, subject: string, body: string, templateId: string | null): BatchStep[] {
  return [{ id: `${id}_s1`, stepNumber: 1, delayDays: 0, templateId, subject, body }]
}

export function buildBatches(ctx: SeedContext): AutomationBatch[] {
  const batches: AutomationBatch[] = [
    {
      id: 'bat_0001',
      name: 'Q3 founders — imported 12 Sep',
      state: 'READY_FOR_REVIEW',
      workspaceId: ctx.workspaceId,
      ownerId: ctx.userId,
      createdById: ctx.userId,
      templateId: null,
      subject: '',
      body: '',
      steps: singleStep('bat_0001', '', '', null),
      approvedSnapshot: null,
      senderAccountId: 'snd_0002',
      scheduledAt: null,
      approvedAt: null,
      approvedById: null,
      pausedReason: null,
      totalRecipients: 6,
      sentCount: 0,
      skippedCount: 0,
      failedCount: 0,
      createdAt: ctx.daysAgo(2),
      updatedAt: ctx.daysAgo(2),
    },
    {
      id: 'bat_0002',
      name: 'Agency partners — wave 2',
      state: 'PAUSED_SENDER_CHANGE_REQUIRED',
      workspaceId: ctx.workspaceId,
      ownerId: ctx.userId,
      createdById: ctx.userId,
      templateId: 'tpl_0002',
      subject: 'Following up, {{firstName}}',
      body:
        'Hi {{firstName}},\n\nBumping this in case it slipped past. Happy to send ' +
        'a two-minute overview instead of a call.\n\nBest,\nUma',
      steps: [
        {
          id: 'bat_0002_s1',
          stepNumber: 1,
          delayDays: 0,
          templateId: 'tpl_0002',
          subject: 'Following up, {{firstName}}',
          body:
            'Hi {{firstName}},\n\nBumping this in case it slipped past. Happy to send ' +
            'a two-minute overview instead of a call.\n\nBest,\nUma',
        },
        {
          id: 'bat_0002_s2',
          stepNumber: 2,
          delayDays: 3,
          templateId: 'tpl_0004',
          subject: 'Still worth a look, {{firstName}}?',
          body: 'Hi {{firstName}},\n\nLast note from me on this.\n\nBest,\nUma',
        },
      ],
      approvedSnapshot: null,
      senderAccountId: 'snd_0002',
      scheduledAt: ctx.daysAgo(1),
      approvedAt: ctx.daysAgo(1, -2),
      approvedById: ctx.userId,
      pausedReason: 'SENDER_THRESHOLD_REACHED',
      totalRecipients: 14,
      sentCount: 10,
      skippedCount: 1,
      failedCount: 0,
      createdAt: ctx.daysAgo(5),
      updatedAt: ctx.daysAgo(1),
    },
    {
      id: 'bat_0003',
      name: 'Enterprise pilot outreach',
      state: 'SCHEDULED',
      workspaceId: ctx.workspaceId,
      ownerId: ctx.adminId,
      createdById: ctx.adminId,
      templateId: 'tpl_0001',
      subject: 'Quick question about {{company}}',
      body:
        'Hi {{firstName}},\n\nI noticed {{company}} is scaling its outreach.\n\n' +
        'Worth a short call next week?\n\nBest,\nAda',
      steps: singleStep(
        'bat_0003',
        'Quick question about {{company}}',
        'Hi {{firstName}},\n\nI noticed {{company}} is scaling its outreach.\n\n' +
          'Worth a short call next week?\n\nBest,\nAda',
        'tpl_0001',
      ),
      approvedSnapshot: null,
      senderAccountId: 'snd_0001',
      scheduledAt: ctx.daysAhead(1, 3),
      approvedAt: ctx.daysAgo(0, -4),
      approvedById: ctx.adminId,
      pausedReason: null,
      totalRecipients: 4,
      sentCount: 0,
      skippedCount: 0,
      failedCount: 0,
      createdAt: ctx.daysAgo(3),
      updatedAt: ctx.daysAgo(0, -4),
    },
    {
      id: 'bat_0004',
      name: 'Dormant revival — March',
      state: 'COMPLETED',
      workspaceId: ctx.workspaceId,
      ownerId: ctx.secondUserId,
      createdById: ctx.adminId,
      templateId: 'tpl_0004',
      subject: 'Still worth a look, {{firstName}}?',
      body: 'Hi {{firstName}},\n\nWe shipped a few things.\n\nBest,\nOwen',
      steps: singleStep(
        'bat_0004',
        'Still worth a look, {{firstName}}?',
        'Hi {{firstName}},\n\nWe shipped a few things.\n\nBest,\nOwen',
        'tpl_0004',
      ),
      approvedSnapshot: null,
      senderAccountId: 'snd_0003',
      scheduledAt: ctx.daysAgo(20),
      approvedAt: ctx.daysAgo(21),
      approvedById: ctx.secondUserId,
      pausedReason: null,
      totalRecipients: 3,
      sentCount: 2,
      skippedCount: 1,
      failedCount: 0,
      createdAt: ctx.daysAgo(24),
      updatedAt: ctx.daysAgo(19),
    },
  ]

  // Approved batches carry the snapshot of what their owner signed off on, so
  // a later edit can be detected and re-approval demanded.
  for (const batch of batches) {
    if (batch.approvedAt) batch.approvedSnapshot = sequenceSnapshot(batch)
  }
  return batches
}

export function buildBatchRecipients(ctx: SeedContext): BatchRecipient[] {
  const rows: BatchRecipient[] = []
  let counter = 0

  const stepCounts: Record<string, number> = {
    bat_0001: 1,
    bat_0002: 2,
    bat_0003: 1,
    bat_0004: 1,
  }

  const push = (
    batchId: string,
    lead: Lead,
    state: BatchRecipient['state'],
    stopReason: BatchRecipient['stopReason'],
    sentAt: string | null,
  ) => {
    counter += 1
    const stepTotal = stepCounts[batchId] ?? 1
    const steps = initialRecipientSteps(
      Array.from({ length: stepTotal }, (_, i) => ({
        id: `${batchId}_s${i + 1}`,
        stepNumber: i + 1,
        delayDays: i === 0 ? 0 : 3,
        templateId: null,
        subject: '',
        body: '',
      })),
    )
    // Step 1 mirrors the recipient's seeded outcome; later steps stay pending.
    const first = steps[0]
    if (first) {
      first.state = state
      first.stopReason = stopReason
      first.sentAt = sentAt
    }
    rows.push({
      steps,
      id: `brc_${String(counter).padStart(4, '0')}`,
      batchId,
      leadId: lead.id,
      leadName: `${lead.firstName} ${lead.lastName}`.trim(),
      leadEmail: lead.email,
      leadCompany: lead.company,
      state,
      stopReason,
      emailLogId: null,
      sentAt,
    })
  }

  const ownedBy = (userId: string) => ctx.leads.filter((l) => l.ownerId === userId)

  // Ready for review — nothing processed yet.
  ownedBy(ctx.userId).slice(0, 6).forEach((lead) => {
    push('bat_0001', lead, 'PENDING', null, null)
  })

  // Paused at the sender threshold: 10 sent, 1 skipped, rest still pending.
  const wave = ownedBy(ctx.userId).slice(6, 20)
  wave.forEach((lead, i) => {
    if (i < 10) {
      push('bat_0002', lead, 'SENT', null, ctx.daysAgo(1, i))
    } else if (i === 10) {
      push('bat_0002', lead, 'SKIPPED', 'LEAD_UNSUBSCRIBED', null)
    } else {
      push('bat_0002', lead, 'PENDING', 'BATCH_PAUSED_SENDER_CHANGE', null)
    }
  })

  // Scheduled — waiting for its send time.
  ownedBy(ctx.adminId).slice(0, 4).forEach((lead) => {
    push('bat_0003', lead, 'PENDING', 'NOT_YET_SCHEDULED', null)
  })

  // Completed, including one stop condition.
  ownedBy(ctx.secondUserId).slice(0, 3).forEach((lead, i) => {
    if (i === 2) push('bat_0004', lead, 'SKIPPED', 'LEAD_REPLIED', null)
    else push('bat_0004', lead, 'SENT', null, ctx.daysAgo(20, i))
  })

  return rows
}

export function buildSenderCounters(ctx: SeedContext): SenderDailyCounter[] {
  const today = workspaceDay()
  return [
    {
      key: senderCounterKey(ctx.workspaceId, ctx.userId, 'snd_0002', today),
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      senderAccountId: 'snd_0002',
      day: today,
      // At the threshold, which is why bat_0002 is paused.
      successCount: 10,
    },
    {
      key: senderCounterKey(ctx.workspaceId, ctx.adminId, 'snd_0001', today),
      workspaceId: ctx.workspaceId,
      userId: ctx.adminId,
      senderAccountId: 'snd_0001',
      day: today,
      successCount: 3,
    },
  ]
}

interface NotificationSeed {
  id: string
  userId: string
  type: NotificationType
  title: string
  message: string
  read: boolean
  createdAt: string
  href: string | null
  actorId: string | null
  actorName: string | null
  dedupeKey: string
}

export function buildNotifications(ctx: SeedContext): AppNotification[] {
  const seeds: NotificationSeed[] = [
    {
      id: 'ntf_0001',
      userId: ctx.userId,
      type: 'SENDER_CHANGE_REQUIRED',
      title: 'Sender change required',
      message:
        '“Agency partners — wave 2” paused after 10 successful sends from Founder Inbox. Choose another sender assigned to you, or wait for the daily reset.',
      read: false,
      createdAt: ctx.daysAgo(1),
      href: '/batches/bat_0002',
      actorId: null,
      actorName: null,
      dedupeKey: 'sender-change:bat_0002',
    },
    {
      id: 'ntf_0002',
      userId: ctx.userId,
      type: 'SENDER_THRESHOLD_REACHED',
      title: 'Daily sender limit reached',
      message: 'Founder Inbox reached 10 successful sends for today.',
      read: false,
      createdAt: ctx.daysAgo(1, 1),
      href: '/resources?tab=senders',
      actorId: null,
      actorName: null,
      dedupeKey: 'threshold:snd_0002:' + workspaceDay(),
    },
    {
      id: 'ntf_0003',
      userId: ctx.userId,
      type: 'BATCH_READY_FOR_REVIEW',
      title: 'Batch ready for review',
      message: '“Q3 founders — imported 12 Sep” has 6 leads waiting for review and approval.',
      read: false,
      createdAt: ctx.daysAgo(2),
      href: '/batches/bat_0001',
      actorId: null,
      actorName: null,
      dedupeKey: 'ready:bat_0001',
    },
    {
      id: 'ntf_0004',
      userId: ctx.userId,
      type: 'IMPORT_ROWS_REJECTED',
      title: '3 rows were not imported',
      message: '2 rows had an invalid email address and 1 was already in your leads.',
      read: true,
      createdAt: ctx.daysAgo(2, 1),
      href: '/leads',
      actorId: null,
      actorName: null,
      dedupeKey: 'import-rejected:imp_seed_1',
    },
    {
      id: 'ntf_0005',
      userId: ctx.userId,
      type: 'NEW_REPLY',
      title: 'New reply from Leila Mansouri',
      message: 'Zenith Care replied to your outreach.',
      read: false,
      createdAt: ctx.daysAgo(0, -5),
      href: '/replies',
      actorId: null,
      actorName: null,
      dedupeKey: 'reply:rpl_0001',
    },
    {
      id: 'ntf_0006',
      userId: ctx.adminId,
      type: 'BATCH_APPROVED',
      title: 'Batch approved and scheduled',
      message: '“Enterprise pilot outreach” was approved and is scheduled to start tomorrow.',
      read: false,
      createdAt: ctx.daysAgo(0, -4),
      href: '/batches/bat_0003',
      actorId: ctx.adminId,
      actorName: 'Ada Admin',
      dedupeKey: 'approved:bat_0003',
    },
    {
      id: 'ntf_0007',
      userId: ctx.adminId,
      type: 'ADMIN_WARNING',
      title: 'Background jobs are disabled',
      message:
        'The scheduler is off because BACKGROUND_JOBS_ENABLED is false. Scheduled batches will not dispatch until it is enabled.',
      read: false,
      createdAt: ctx.daysAgo(1, 2),
      href: '/settings',
      actorId: null,
      actorName: null,
      dedupeKey: 'admin:jobs-disabled',
    },
    {
      id: 'ntf_0008',
      userId: ctx.adminId,
      type: 'EMAIL_BOUNCED',
      title: 'Email bounced',
      message: 'A message to Anika Sorensen bounced.',
      read: true,
      createdAt: ctx.daysAgo(3),
      href: '/outreach?tab=email-history',
      actorId: ctx.userId,
      actorName: 'Uma User',
      dedupeKey: 'bounce:eml_0005',
    },
    {
      id: 'ntf_0009',
      userId: ctx.secondUserId,
      type: 'BATCH_COMPLETED',
      title: 'Batch completed',
      message: '“Dormant revival — March” finished: 2 sent, 1 skipped.',
      read: true,
      createdAt: ctx.daysAgo(19),
      href: '/batches/bat_0004',
      actorId: null,
      actorName: null,
      dedupeKey: 'completed:bat_0004',
    },
    {
      id: 'ntf_0010',
      userId: ctx.userId,
      type: 'LEAD_UNSUBSCRIBED',
      title: 'Lead unsubscribed',
      message: 'Idris Haddad unsubscribed and will be skipped in future batches.',
      read: true,
      createdAt: ctx.daysAgo(4),
      href: '/leads',
      actorId: null,
      actorName: null,
      dedupeKey: 'unsub:lead_0007',
    },
  ]

  return seeds.map((seed) => ({
    ...seed,
    workspaceId: ctx.workspaceId,
    severity: NOTIFICATION_TYPE_META[seed.type].severity,
    // Fixture rows are marked so genuine events are distinguishable.
    seeded: true,
  }))
}
