/**
 * Approval snapshots, transition guards and import confirmation.
 *
 * These call the production functions directly. Where a function needs Prisma
 * relation loading that the in-memory fake does not model, the batch object is
 * constructed explicitly and the *rule* is exercised — which is where the risk
 * actually lives.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createHarness, seedBasics } from './helpers/service-harness'

/** A batch shaped like `loadBatch` returns, for the pure rule functions. */
function batchLike(overrides: Record<string, unknown> = {}) {
  return {
    id: 'b1',
    name: 'Q3 outreach',
    state: 'SCHEDULED',
    workspaceId: 'ws1',
    // Every batch belongs to exactly one brand. `seedBasics` creates brand1 and
    // assigns owner1 to it, which is what the approval guard re-checks.
    brandId: 'brand1',
    ownerId: 'owner1',
    createdById: 'owner1',
    senderAccountId: 'snd1',
    scheduledAt: new Date('2026-06-01T09:00:00Z'),
    approvalVersion: 1,
    approvedAt: new Date('2026-05-31T09:00:00Z'),
    approvedById: 'owner1',
    approvedSnapshot: null as string | null,
    pausedReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    steps: [
      { id: 's1', stepNumber: 1, delayDays: 0, templateId: null, subject: 'Hello', body: 'Body' },
      { id: 's2', stepNumber: 2, delayDays: 3, templateId: null, subject: 'Nudge', body: 'More' },
    ],
    recipients: [
      {
        id: 'r1',
        batchId: 'b1',
        leadId: 'lead1',
        leadEmail: 'lea.dee@example.com',
        leadName: 'Lea Dee',
        leadCompany: 'Dee Ltd',
        stopReason: null,
        steps: [
          { stepNumber: 1, state: 'PENDING', stopReason: null, emailLogId: null, sentAt: null, dueAt: null },
          { stepNumber: 2, state: 'PENDING', stopReason: null, emailLogId: null, sentAt: null, dueAt: null },
        ],
      },
    ],
    senderAccount: { id: 'snd1', ownerId: 'owner1', name: 'Owner Sender', email: 'owner-sender@example.com', isActive: true },
    owner: { id: 'owner1', name: 'Olive Owner', defaultSenderAccountId: 'snd1' },
    ...overrides,
  }
}

// ── approval snapshots ──────────────────────────────────────────────────────

test('a legacy shared sender is hidden from the batch and its quota is never read', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const { serializeBatch } = h.load<typeof import('@/lib/server/batchSerializer')>('lib/server/batchSerializer.js')
  const foreign = batchLike({
    senderAccountId: 'snd2',
    senderAccount: { id: 'snd2', ownerId: 'admin1', email: 'private@example.com', name: 'Private', dailyLimit: 99, isActive: true },
    approvedSnapshot: 'snd2',
  })
  const keys: string[] = []
  const result = await serializeBatch(foreign as never, {
    memo(key, compute) { keys.push(key); return compute() },
  }, { approvalCheck: false })
  assert.equal(result.senderAccountId, null)
  assert.equal(result.senderEmail, null)
  assert.equal(result.senderName, null)
  assert.equal(result.senderActive, false)
  assert.equal(result.approvedSnapshot, null)
  assert.ok(!keys.some(key => key.startsWith('usage:')))
  const mine = await serializeBatch(batchLike() as never, undefined, { approvalCheck: false })
  assert.equal(mine.senderEmail, 'owner-sender@example.com')
})

test('an unapproved batch never reports that it needs re-approval', async () => {
  const h = createHarness()
  const batches = h.load<typeof import('@/lib/server/batches')>('lib/server/batches.js')
  assert.equal(batches.batchNeedsReapproval(batchLike({ approvedSnapshot: null }) as never), false)
})

test('editing approved copy invalidates the approval', async () => {
  const h = createHarness()
  const batches = h.load<typeof import('@/lib/server/batches')>('lib/server/batches.js')
  const sequence = h.load<typeof import('@/lib/workflow/sequence')>('lib/workflow/sequence.js')

  const approved = batchLike()
  // Freeze the snapshot exactly as approval does.
  approved.approvedSnapshot = sequence.sequenceSnapshot({
    steps: approved.steps.map((s) => ({ ...s, templateId: null })) as never,
    senderAccountId: approved.senderAccountId,
    scheduledAt: approved.scheduledAt.toISOString(),
    brandId: approved.brandId,
  })

  assert.equal(
    batches.batchNeedsReapproval(approved as never),
    false,
    'untouched content still matches',
  )

  const edited = { ...approved, steps: [{ ...approved.steps[0]!, subject: 'Rewritten' }, approved.steps[1]!] }
  assert.equal(
    batches.batchNeedsReapproval(edited as never),
    true,
    'a copy change requires renewed approval',
  )
})

test('sequence snapshots sanitize C0 controls and preserve allowed whitespace', async () => {
  const h = createHarness()
  const sequence = h.load<typeof import('@/lib/workflow/sequence')>('lib/workflow/sequence.js')
  const snapshot = sequence.sequenceSnapshot({
    steps: [{
      id: 's1',
      stepNumber: 1,
      delayDays: 0,
      templateId: null,
      subject: 'Sub\u0000ject\u0001',
      body: 'Line\u0002 one\r\n\tLine two',
    }],
    senderAccountId: 'snd1',
    scheduledAt: null,
    brandId: 'brand1',
  })

  assert.doesNotMatch(snapshot, /[\x00-\x08\x0B\x0C\x0E-\x1F]/)
  const [steps] = JSON.parse(snapshot) as [Array<[number, number, string, string]>]
  assert.deepEqual(steps[0], [1, 0, 'Subject', 'Line one\r\n\tLine two'])
})

test('moving a batch to another brand invalidates the approval', async () => {
  const h = createHarness()
  const batches = h.load<typeof import('@/lib/server/batches')>('lib/server/batches.js')
  const sequence = h.load<typeof import('@/lib/workflow/sequence')>('lib/workflow/sequence.js')

  const approved = batchLike()
  approved.approvedSnapshot = sequence.sequenceSnapshot({
    steps: approved.steps.map((s) => ({ ...s, templateId: null })) as never,
    senderAccountId: approved.senderAccountId,
    scheduledAt: approved.scheduledAt.toISOString(),
    brandId: approved.brandId,
  })

  assert.equal(batches.batchNeedsReapproval({ ...approved, approvedById: 'admin1' } as never), true)
  // Changing the brand also requires renewed approval.
  // sending it?" are the same question, so a brand change is a content change.
  assert.equal(
    batches.batchNeedsReapproval({ ...approved, brandId: 'brand_other' } as never),
    true,
    'a different business identity requires renewed approval',
  )
})

test('changing the sender or the schedule also invalidates approval', async () => {
  const h = createHarness()
  const batches = h.load<typeof import('@/lib/server/batches')>('lib/server/batches.js')
  const sequence = h.load<typeof import('@/lib/workflow/sequence')>('lib/workflow/sequence.js')

  const approved = batchLike()
  approved.approvedSnapshot = sequence.sequenceSnapshot({
    steps: approved.steps as never,
    senderAccountId: approved.senderAccountId,
    scheduledAt: approved.scheduledAt.toISOString(),
    brandId: approved.brandId,
  })

  assert.equal(
    batches.batchNeedsReapproval({ ...approved, senderAccountId: 'snd2' } as never),
    true,
    'a different sender changes what recipients see in the From line',
  )
  assert.equal(
    batches.batchNeedsReapproval({
      ...approved,
      scheduledAt: new Date('2026-07-01T09:00:00Z'),
    } as never),
    true,
    'a different start time changes when people are contacted',
  )
})

test('the delay of a later step is part of what was approved', async () => {
  const h = createHarness()
  const batches = h.load<typeof import('@/lib/server/batches')>('lib/server/batches.js')
  const sequence = h.load<typeof import('@/lib/workflow/sequence')>('lib/workflow/sequence.js')

  const approved = batchLike()
  approved.approvedSnapshot = sequence.sequenceSnapshot({
    steps: approved.steps as never,
    senderAccountId: approved.senderAccountId,
    scheduledAt: approved.scheduledAt.toISOString(),
    brandId: approved.brandId,
  })

  const retimed = {
    ...approved,
    steps: [approved.steps[0]!, { ...approved.steps[1]!, delayDays: 14 }],
  }
  assert.equal(batches.batchNeedsReapproval(retimed as never), true)
})

// ── approval preconditions ──────────────────────────────────────────────────

test('a batch without a schedule, content, recipients or sender cannot be approved', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const batches = h.load<typeof import('@/lib/server/batches')>('lib/server/batches.js')

  const noContent = batchLike({
    steps: [{ id: 's1', stepNumber: 1, delayDays: 0, templateId: null, subject: '', body: '' }],
  })
  assert.match((await batches.approvalBlocker(noContent as never)) ?? '', /subject and body/i)

  const noSchedule = batchLike({ scheduledAt: null })
  assert.match((await batches.approvalBlocker(noSchedule as never)) ?? '', /date and time/i)

  const noRecipients = batchLike({ recipients: [] })
  assert.match((await batches.approvalBlocker(noRecipients as never)) ?? '', /no recipients/i)

  const noSender = batchLike({
    senderAccountId: null,
    owner: { id: 'owner1', name: 'Olive Owner', defaultSenderAccountId: null },
  })
  assert.match((await batches.approvalBlocker(noSender as never)) ?? '', /connected Gmail/i)
})

test('another mailbox owner on the same brand blocks approval', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const batches = h.load<typeof import('@/lib/server/batches')>('lib/server/batches.js')

  // snd2 was created by the admin, on the batch's brand.
  assert.match(await batches.approvalBlocker(batchLike({ senderAccountId: 'snd2' }) as never) ?? '', /Gmail owner/)
})

test('a sender from another brand blocks approval', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.brand.create({ data: { id: 'brand2', workspaceId: 'ws1', name: 'Pentium Solution', slug: 'pentium-solution' } })
  await h.prisma.senderAccount.create({ data: { id: 'snd-b2', brandId: 'brand2', name: 'Other', email: 'other@example.com', ownerId: 'admin1', workspaceId: 'ws1', isActive: true, dailySent: 0, dailyLimit: 200 } })
  const batches = h.load<typeof import('@/lib/server/batches')>('lib/server/batches.js')

  const blocker = await batches.approvalBlocker(batchLike({ senderAccountId: 'snd-b2' }) as never)
  assert.match(blocker ?? '', /different brand/i)
})

test('an inactive sender blocks approval', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.senderAccount.update({ where: { id: 'snd1' }, data: { isActive: false } })
  const batches = h.load<typeof import('@/lib/server/batches')>('lib/server/batches.js')

  const blocker = await batches.approvalBlocker(batchLike() as never)
  assert.match(blocker ?? '', /inactive/i)
})

test('a sender already at its daily limit does not block approval', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.senderAccountDayUsage.create({
    data: {
      workspaceId: 'ws1',
      senderAccountId: 'snd1',
      day: new Date().toISOString().slice(0, 10),
      count: 10,
    },
  })
  const batches = h.load<typeof import('@/lib/server/batches')>('lib/server/batches.js')

  // The batch simply pauses when it reaches the limit; it is still approvable.
  assert.equal(await batches.approvalBlocker(batchLike() as never), null)
})

// ── sequence timing rules ───────────────────────────────────────────────────

test('a follow-up is measured from the accepted send, not from approval', async () => {
  const h = createHarness()
  const sequence = h.load<typeof import('@/lib/workflow/sequence')>('lib/workflow/sequence.js')

  const accepted = new Date('2026-06-10T09:00:00Z')
  const due = sequence.dueAfter(accepted, 3)
  assert.equal(new Date(due).toISOString(), '2026-06-13T09:00:00.000Z')
})

test('a later step never runs before the previous one is accepted', async () => {
  const h = createHarness()
  const sequence = h.load<typeof import('@/lib/workflow/sequence')>('lib/workflow/sequence.js')

  const recipient = {
    steps: [
      { stepNumber: 1, state: 'PENDING', stopReason: null, emailLogId: null, sentAt: null, dueAt: null },
      { stepNumber: 2, state: 'PENDING', stopReason: null, emailLogId: null, sentAt: null, dueAt: null },
    ],
  }
  const decision = sequence.nextDueStep(recipient as never, new Date())
  assert.equal(decision.step?.stepNumber, 1, 'step 1 is the only candidate')

  const blocked = {
    steps: [
      { stepNumber: 1, state: 'FAILED', stopReason: 'x', emailLogId: null, sentAt: null, dueAt: null },
      { stepNumber: 2, state: 'PENDING', stopReason: null, emailLogId: null, sentAt: null, dueAt: null },
    ],
  }
  const after = sequence.nextDueStep(blocked as never, new Date())
  assert.equal(after.step, null)
  assert.equal(after.reason, 'PREVIOUS_STEP_UNRESOLVED', 'a failed step does not advance the sequence')
})

test('a step that is not yet due is not sent', async () => {
  const h = createHarness()
  const sequence = h.load<typeof import('@/lib/workflow/sequence')>('lib/workflow/sequence.js')

  const recipient = {
    steps: [
      { stepNumber: 1, state: 'SENT', stopReason: null, emailLogId: 'e1', sentAt: new Date().toISOString(), dueAt: null },
      {
        stepNumber: 2,
        state: 'PENDING',
        stopReason: null,
        emailLogId: null,
        sentAt: null,
        dueAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
    ],
  }
  const decision = sequence.nextDueStep(recipient as never, new Date())
  assert.equal(decision.step, null)
  assert.equal(decision.reason, 'FOLLOW_UP_NOT_DUE')
})

test('a reply stops every unsent step but leaves sent history alone', async () => {
  const h = createHarness()
  const sequence = h.load<typeof import('@/lib/workflow/sequence')>('lib/workflow/sequence.js')

  const recipient = {
    state: 'PENDING',
    stopReason: null,
    steps: [
      { stepNumber: 1, state: 'SENT', stopReason: null, emailLogId: 'e1', sentAt: 'x', dueAt: null },
      { stepNumber: 2, state: 'PENDING', stopReason: null, emailLogId: null, sentAt: null, dueAt: null },
      { stepNumber: 3, state: 'PENDING', stopReason: null, emailLogId: null, sentAt: null, dueAt: null },
    ],
  }
  const stopped = sequence.stopRemainingSteps(recipient as never, 'LEAD_REPLIED' as never)

  assert.equal(stopped, 2)
  assert.equal(recipient.steps[0]!.state, 'SENT', 'what already went out is untouched')
  assert.equal(recipient.steps[1]!.state, 'SKIPPED')
  assert.equal(recipient.steps[2]!.stopReason, 'LEAD_REPLIED')
})

test('a recipient is complete only when every step is terminal', async () => {
  const h = createHarness()
  const sequence = h.load<typeof import('@/lib/workflow/sequence')>('lib/workflow/sequence.js')

  const partial = {
    steps: [
      { stepNumber: 1, state: 'SENT' },
      { stepNumber: 2, state: 'PENDING' },
    ],
  }
  assert.equal(
    sequence.isRecipientComplete(partial as never),
    false,
    'an outstanding follow-up means the work is not finished',
  )

  const done = {
    steps: [
      { stepNumber: 1, state: 'SENT' },
      { stepNumber: 2, state: 'SKIPPED' },
    ],
  }
  assert.equal(sequence.isRecipientComplete(done as never), true)
})

// ── import confirmation ─────────────────────────────────────────────────────

async function seedPreview(h: ReturnType<typeof createHarness>, rows: unknown[]) {
  await h.prisma.leadImportPreview.create({
    data: { brandId: 'brand1',
      id: 'prev1',
      workspaceId: 'ws1',
      createdById: 'owner1',
      targetOwnerId: 'owner1',
      fileName: 'leads.xlsx',
      worksheetName: 'Sheet1',
      fileHash: 'hash',
      mappingJson: ['email'],
      rowsJson: rows,
      summaryJson: {
        totalRows: rows.length,
        valid: rows.length,
        invalid: 0,
        duplicateInFile: 0,
        duplicateForUser: 0,
        imported: 0,
        skipped: 0,
      },
      expiresAt: new Date(Date.now() + 600_000),
      confirmedAt: null,
      importedCount: 0,
    },
  })
}

test('confirming an import twice does not create the leads twice', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await seedPreview(h, [
    { rowNumber: 2, email: 'new.one@example.com', firstName: 'New', lastName: 'One', company: 'C', phone: '', linkedinUrl: '', notes: '', errors: [], warning: null },
  ])
  const leadImport = h.load<typeof import('@/lib/server/leadImport')>('lib/server/leadImport.js')

  const first = await leadImport.confirmPreview({
    previewId: 'prev1',
    workspaceId: 'ws1',
    actorId: 'owner1',
  })
  const second = await leadImport.confirmPreview({
    previewId: 'prev1',
    workspaceId: 'ws1',
    actorId: 'owner1',
  })

  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal((first as { value: { imported: number } }).value.imported, 1)
  assert.equal(
    (second as { value: { imported: number } }).value.imported,
    1,
    'the second confirmation replays the first result',
  )
  assert.equal(
    h.prisma.lead.rows.filter((r) => r['normalizedEmail'] === 'new.one@example.com').length,
    1,
  )
})

test('confirmation re-checks duplicates against state as it stands', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await seedPreview(h, [
    // Preview said this was new, but the owner already holds it by now.
    { rowNumber: 2, email: 'lea.dee@example.com', firstName: 'Lea', lastName: 'Dee', company: 'C', phone: '', linkedinUrl: '', notes: '', errors: [], warning: null },
  ])
  const leadImport = h.load<typeof import('@/lib/server/leadImport')>('lib/server/leadImport.js')

  const result = await leadImport.confirmPreview({
    previewId: 'prev1',
    workspaceId: 'ws1',
    actorId: 'owner1',
  })

  assert.equal(result.ok, true)
  assert.equal((result as { value: { imported: number } }).value.imported, 0)
  assert.equal(h.prisma.lead.rows.length, 1, 'no duplicate was created')
})

test('only the uploader may confirm their own preview', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await seedPreview(h, [])
  const leadImport = h.load<typeof import('@/lib/server/leadImport')>('lib/server/leadImport.js')

  const result = await leadImport.confirmPreview({
    previewId: 'prev1',
    workspaceId: 'ws1',
    actorId: 'admin1',
  })
  assert.equal(result.ok, false)
  assert.equal((result as { status: number }).status, 404, 'existence is not confirmed to others')
})

test('a preview from another workspace is invisible', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await seedPreview(h, [])
  const leadImport = h.load<typeof import('@/lib/server/leadImport')>('lib/server/leadImport.js')

  const result = await leadImport.confirmPreview({
    previewId: 'prev1',
    workspaceId: 'ws-other',
    actorId: 'owner1',
  })
  assert.equal(result.ok, false)
  assert.equal((result as { status: number }).status, 404)
})

test('an expired preview cannot be confirmed', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await seedPreview(h, [])
  await h.prisma.leadImportPreview.update({
    where: { id: 'prev1' },
    data: { expiresAt: new Date(Date.now() - 1000) },
  })
  const leadImport = h.load<typeof import('@/lib/server/leadImport')>('lib/server/leadImport.js')

  const result = await leadImport.confirmPreview({
    previewId: 'prev1',
    workspaceId: 'ws1',
    actorId: 'owner1',
  })
  assert.equal(result.ok, false)
  assert.equal((result as { status: number }).status, 410)
})

test('rows the server marked invalid are never imported', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await seedPreview(h, [
    { rowNumber: 2, email: 'bad', firstName: '', lastName: '', company: '', phone: '', linkedinUrl: '', notes: '', errors: ['EMAIL_INVALID'], warning: null },
    { rowNumber: 3, email: 'good.row@example.com', firstName: 'G', lastName: 'R', company: 'C', phone: '', linkedinUrl: '', notes: '', errors: [], warning: null },
  ])
  const leadImport = h.load<typeof import('@/lib/server/leadImport')>('lib/server/leadImport.js')

  const result = await leadImport.confirmPreview({
    previewId: 'prev1',
    workspaceId: 'ws1',
    actorId: 'owner1',
  })
  assert.equal((result as { value: { imported: number } }).value.imported, 1)
  assert.equal(h.prisma.lead.rows.some((r) => r['normalizedEmail'] === 'bad'), false)
})
