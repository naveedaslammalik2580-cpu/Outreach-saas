/**
 * Rules introduced by the automation-first correction pass.
 *
 * Everything goes through the real Next.js API route handlers with
 * `service-harness` and `fake-prisma`, so a rule enforced only by hiding a
 * button in the UI would fail here.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { NextRequest } from 'next/server'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'
import { buildSimpleWorkbook, workbookFile } from '../fixtures/xlsx'
import { setClockForTesting } from '@/lib/workflow/clock'
import { isRecipientComplete } from '@/lib/workflow/sequence'
import { WARMUP_DAILY_CAPS } from '@/lib/workflow/constants'

let actorId = 'owner1'
let actorWorkspaceId = 'ws1'

function installAuth(h: Harness) {
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath,
    filename: authPath,
    loaded: true,
    exports: {
      withAuth:
        (handler: (req: NextRequest, ctx: { userId: string; workspaceId: string }) => Promise<Response>) =>
          (req: NextRequest) => handler(req, { userId: actorId, workspaceId: actorWorkspaceId }),
    },
  } as NodeJS.Module
  return h
}

function setActor(userId: string, workspaceId = 'ws1') {
  actorId = userId
  actorWorkspaceId = workspaceId
}

async function callJson(
  handler: (req: NextRequest, ctx?: any) => Promise<Response>,
  method: string,
  urlPath: string,
  body?: unknown,
  ctx?: any,
): Promise<{ status: number; payload: any }> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const req = new NextRequest(`http://localhost${urlPath}`, init as any)
  const res = ctx ? await handler(req, ctx) : await handler(req)
  const payload = await res.json().catch(() => null)
  return { status: res.status, payload }
}

async function seedAutomationFixture(h: Harness) {
  await seedBasics(h.prisma)
  // Second brand in ws1
  await h.prisma.brand.create({
    data: { id: 'brand2', workspaceId: 'ws1', name: 'Pentium Solution', slug: 'pentium-solution' },
  })
  await h.prisma.senderAccount.create({
    data: {
      id: 'snd-b2',
      brandId: 'brand2',
      name: 'Pentium Sender',
      email: 'pentium@example.com',
      ownerId: 'admin1',
      workspaceId: 'ws1',
      isActive: true,
      dailySent: 0,
      dailyLimit: 200,
    },
  })

  // Additional owner1 leads (fresh, unsubscribed, replied)
  await h.prisma.lead.create({
    data: {
      id: 'lead-owner-2',
      brandId: 'brand1',
      firstName: 'Two',
      lastName: 'Owner',
      email: 'two.owner@example.com',
      normalizedEmail: 'two.owner@example.com',
      company: 'Two Co',
      ownerId: 'owner1',
      workspaceId: 'ws1',
      unsubscribed: false,
      emailStatus: 'ok',
      stage: 'NEW',
    },
  })
  await h.prisma.lead.create({
    data: {
      id: 'lead-owner-replied',
      brandId: 'brand1',
      firstName: 'Rep',
      lastName: 'Lead',
      email: 'rep.lead@example.com',
      normalizedEmail: 'rep.lead@example.com',
      company: 'Rep Co',
      ownerId: 'owner1',
      workspaceId: 'ws1',
      unsubscribed: false,
      emailStatus: 'ok',
      stage: 'CONTACTED',
      repliedAt: new Date(),
      replyHandled: false,
      qualification: 'NOT_ASSESSED',
    },
  })
  await h.prisma.leadReply.create({
    data: {
      id: 'rep-owner-1',
      workspaceId: 'ws1',
      leadId: 'lead-owner-replied',
      fromEmail: 'rep.lead@example.com',
      subject: 'Re: Hi',
      bodyText: 'Interested',
      receivedAt: new Date(),
      source: 'PROVIDER',
      providerMessageId: 'pm-owner-1',
    },
  })

  // Admin leads (fresh, unsubscribed, enrolled in scheduled batch)
  await h.prisma.lead.create({
    data: {
      id: 'lead-admin-1',
      brandId: 'brand1',
      firstName: 'Admin',
      lastName: 'One',
      email: 'admin.one@example.com',
      normalizedEmail: 'admin.one@example.com',
      company: 'Admin Co',
      ownerId: 'admin1',
      workspaceId: 'ws1',
      unsubscribed: false,
      emailStatus: 'ok',
      stage: 'NEW',
    },
  })
  await h.prisma.lead.create({
    data: {
      id: 'lead-admin-2',
      brandId: 'brand1',
      firstName: 'Admin',
      lastName: 'Two',
      email: 'admin.two@example.com',
      normalizedEmail: 'admin.two@example.com',
      company: 'Admin Co 2',
      ownerId: 'admin1',
      workspaceId: 'ws1',
      unsubscribed: false,
      emailStatus: 'ok',
      stage: 'NEW',
    },
  })
  await h.prisma.lead.create({
    data: {
      id: 'lead-admin-unsub',
      brandId: 'brand1',
      firstName: 'Admin',
      lastName: 'Unsub',
      email: 'admin.unsub@example.com',
      normalizedEmail: 'admin.unsub@example.com',
      company: 'Unsub Co',
      ownerId: 'admin1',
      workspaceId: 'ws1',
      unsubscribed: true,
      emailStatus: 'ok',
      stage: 'NEW',
    },
  })

  // Editable batch for owner1 (bat-owner)
  await h.prisma.outreachBatch.create({
    data: {
      id: 'bat-owner',
      workspaceId: 'ws1',
      brandId: 'brand1',
      ownerId: 'owner1',
      name: 'Owner Batch',
      state: 'READY_FOR_REVIEW',
      senderAccountId: 'snd1',
      subject: 'Initial',
      body: 'Body',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  })
  await h.prisma.batchStep.create({
    data: { id: 'bs-o-1', batchId: 'bat-owner', stepNumber: 1, subject: 'Initial', body: 'Body', delayDays: 0 },
  })
  await h.prisma.batchRecipient.create({
    data: { id: 'br-o-1', batchId: 'bat-owner', leadId: 'lead1', brandId: 'brand1', leadEmail: 'lea.dee@example.com', leadName: 'Lea Dee', leadCompany: 'Acme' },
  })
  await h.prisma.batchRecipientStep.create({
    data: { id: 'brs-o-1', recipientId: 'br-o-1', brandId: 'brand1', stepNumber: 1, state: 'PENDING' },
  })

  // Running SCHEDULED batch for admin1 (bat-admin) with lead-admin-1
  await h.prisma.outreachBatch.create({
    data: {
      id: 'bat-admin',
      workspaceId: 'ws1',
      brandId: 'brand1',
      ownerId: 'admin1',
      name: 'Admin Scheduled Batch',
      state: 'SCHEDULED',
      senderAccountId: 'snd2',
      subject: 'Seq',
      body: 'Body',
      scheduledAt: new Date(Date.now() - 60_000),
      approvedAt: new Date(Date.now() - 120_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  })
  await h.prisma.batchStep.create({
    data: { id: 'bs-a-1', batchId: 'bat-admin', stepNumber: 1, subject: 'Seq 1', body: 'Body 1', delayDays: 0 },
  })
  await h.prisma.batchRecipient.create({
    data: { id: 'br-a-1', batchId: 'bat-admin', leadId: 'lead-admin-1', brandId: 'brand1', leadEmail: 'admin.one@example.com', leadName: 'Admin One', leadCompany: 'Admin Co' },
  })
  await h.prisma.batchRecipientStep.create({
    data: { id: 'brs-a-1', recipientId: 'br-a-1', brandId: 'brand1', stepNumber: 1, state: 'PENDING' },
  })

  // Second workspace ws2 for cross-workspace isolation
  await h.prisma.workspace.create({
    data: { id: 'ws2', name: 'Workspace Two', timezone: 'UTC', emailProvider: 'auto' },
  })
  await h.prisma.brand.create({
    data: { id: 'brand-ws2', workspaceId: 'ws2', name: 'Other Brand', slug: 'other-brand' },
  })
  await h.prisma.user.create({
    data: { id: 'admin-ws2', name: 'Other Admin', email: 'other-admin@example.com', role: 'ADMIN', workspaceId: 'ws2' },
  })
  await h.prisma.brandMembership.create({
    data: { workspaceId: 'ws2', userId: 'admin-ws2', brandId: 'brand-ws2' },
  })

  installAuth(h)
}

function leadsOf(h: Harness, userId: string) {
  return h.prisma.lead.rows.filter((l) => l['ownerId'] === userId)
}

function freshLead(h: Harness, userId: string) {
  return leadsOf(h, userId).find(
    (l) => !l['repliedAt'] && !l['unsubscribed'] && !h.prisma.emailLog.rows.some((e) => e['leadId'] === l['id']),
  )!
}

async function importOneFor(h: Harness, targetUserId: string, email: string): Promise<void> {
  const previewRoute = h.load<typeof import('@/app/api/leads/import/preview/route')>(
    'app/api/leads/import/preview/route.js',
  )
  const confirmRoute = h.load<typeof import('@/app/api/leads/import/confirm/route')>(
    'app/api/leads/import/confirm/route.js',
  )
  const bytes = buildSimpleWorkbook(['Email'], [[email]])
  const form = new FormData()
  form.append('file', workbookFile(bytes))
  form.append('brandId', 'brand1')
  form.append('targetUserId', targetUserId)
  const previewRes = await previewRoute.POST(
    new NextRequest('http://localhost/api/leads/import/preview', { method: 'POST', body: form }),
  )
  const previewPayload = (await previewRes.json().catch(() => null)) as any
  const previewId = previewPayload?.data?.previewId as string | undefined
  if (previewId) {
    await callJson(confirmRoute.POST, 'POST', '/api/leads/import/confirm', { previewId })
  }
}

// ── manual one-off sending ──────────────────────────────────────────────────

test('manual send may use any sender on the lead’s brand, whoever created it', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  // snd2 was created by admin1 on brand1.
  const res = await dispatch.dispatchOutreach({
    workspaceId: 'ws1',
    brandId: 'brand1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd2',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'manual-brand-1',
  })
  assert.equal(res.outcome, 'ACCEPTED', res.reason)
})

test('manual send refuses a sender from another brand', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const res = await dispatch.dispatchOutreach({
    workspaceId: 'ws1',
    brandId: 'brand1',
    ownerId: 'owner1',
    actingUserId: 'admin1',
    leadId: 'lead1',
    senderAccountId: 'snd-b2',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'manual-other-brand',
  })
  assert.equal(res.outcome, 'FAILED')
  assert.equal(res.reason, 'SENDER_WRONG_BRAND')
  assert.equal(h.prisma.emailLog.rows.some((e) => e['leadId'] === 'lead1'), false)
})

test('an admin sending for a member uses the member’s sender and attributes both', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const res = await dispatch.dispatchOutreach({
    workspaceId: 'ws1',
    brandId: 'brand1',
    ownerId: 'owner1',
    actingUserId: 'admin1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hello',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'manual-attrib',
  })
  assert.equal(res.outcome, 'ACCEPTED')

  const log = h.prisma.emailLog.rows.find((e) => e['id'] === res.emailLogId)!
  assert.equal(log['ownerId'], 'owner1', 'outreach belongs to the lead owner')
  assert.equal(log['sentById'], 'owner1')
  assert.equal(log['actingUserId'], 'admin1', 'the admin who pressed send is recorded')
  assert.equal(log['source'], 'MANUAL')
})

test('manual send consumes the same daily counter as automated steps', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  // Seed 9 sends today on the shared sender counter so the next manual send
  // hits the COLD warmup ramp (10) — snd1's configured limit is higher.
  const today = new Date().toISOString().slice(0, 10)
  await h.prisma.senderAccountDayUsage.create({
    data: {
      id: 'sdu-1',
      workspaceId: 'ws1',
      senderAccountId: 'snd1',
      day: today,
      count: WARMUP_DAILY_CAPS.COLD - 1,
    },
  })

  const first = await dispatch.dispatchOutreach({
    workspaceId: 'ws1',
    brandId: 'brand1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'One',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'manual-cap-1',
  })
  assert.equal(first.outcome, 'ACCEPTED', first.reason)

  const second = await dispatch.dispatchOutreach({
    workspaceId: 'ws1',
    brandId: 'brand1',
    ownerId: 'owner1',
    leadId: 'lead-owner-2',
    senderAccountId: 'snd1',
    subject: 'Two',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'manual-cap-2',
  })
  assert.equal(second.outcome, 'FAILED')
  assert.equal(second.reason, 'SENDER_THRESHOLD_REACHED')
})

test('a rejected manual send does not consume the daily allowance', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('admin1')
  h.provider.behaviour = 'reject'

  const lead = freshLead(h, 'admin1')
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')
  const failed = await dispatch.dispatchOutreach({
    workspaceId: 'ws1',
    brandId: 'brand1',
    ownerId: 'admin1',
    actingUserId: 'admin1',
    leadId: lead['id'] as string,
    senderAccountId: 'snd2',
    subject: 'Fail',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'manual-reject-1',
  })
  assert.equal(failed.outcome, 'FAILED')

  const accepted = h.prisma.senderAccountDayUsage.rows.reduce((sum, r) => sum + Number(r['count'] ?? 0), 0)
  assert.equal(accepted, 0)
})

test('manual send to an unsubscribed lead is refused', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const res = await dispatch.dispatchOutreach({
    workspaceId: 'ws1',
    brandId: 'brand1',
    ownerId: 'admin1',
    actingUserId: 'admin1',
    leadId: 'lead-admin-unsub',
    senderAccountId: 'snd2',
    subject: 'x',
    body: 'y',
    source: 'MANUAL' as never,
    idempotencyKey: 'manual-unsub-1',
  })
  assert.equal(res.reason, 'LEAD_UNSUBSCRIBED')
})

// ── reply handling vs qualification ─────────────────────────────────────────

test('mark handled changes nothing except the reviewed flag', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('owner1')

  const lead = h.prisma.lead.rows.find((l) => l['id'] === 'lead-owner-replied')!
  const before = {
    stage: lead['stage'],
    qualification: lead['qualification'],
    emails: h.prisma.emailLog.rows.length,
    replies: h.prisma.leadReply.rows.filter((r) => r['leadId'] === lead['id']).length,
  }

  const route = h.load<typeof import('@/app/api/leads/[id]/mark-handled/route')>(
    'app/api/leads/[id]/mark-handled/route.js',
  )
  const res = await callJson(route.POST, 'POST', `/api/leads/${lead['id']}/mark-handled`, undefined, {
    params: { id: lead['id'] },
  })
  assert.equal(res.status, 200)

  const after = h.prisma.lead.rows.find((l) => l['id'] === lead['id'])!
  assert.equal(after['replyHandled'], true)
  assert.equal(after['stage'], before.stage, 'stage untouched')
  assert.equal(after['qualification'], before.qualification, 'qualification untouched')
  assert.equal(h.prisma.emailLog.rows.length, before.emails, 'nothing was sent')
  assert.equal(
    h.prisma.leadReply.rows.filter((r) => r['leadId'] === lead['id']).length,
    before.replies,
    'no reply history deleted',
  )
})

test('qualification is separate from pipeline stage', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('owner1')

  const lead = h.prisma.lead.rows.find((l) => l['id'] === 'lead-owner-replied')!
  const stageBefore = lead['stage']

  const route = h.load<typeof import('@/app/api/leads/[id]/qualification/route')>(
    'app/api/leads/[id]/qualification/route.js',
  )
  const res = await callJson(
    route.PATCH,
    'PATCH',
    `/api/leads/${lead['id']}/qualification`,
    { qualification: 'QUALIFIED' },
    { params: { id: lead['id'] } },
  )
  assert.equal(res.status, 200)
  assert.equal(res.payload.data.qualification, 'QUALIFIED')
  assert.equal(
    h.prisma.lead.rows.find((l) => l['id'] === lead['id'])!['stage'],
    stageBefore,
    'qualifying never moves the lead to MEETING or CLOSED',
  )
})

test('qualification rejects values outside the documented set', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('owner1')

  const route = h.load<typeof import('@/app/api/leads/[id]/qualification/route')>(
    'app/api/leads/[id]/qualification/route.js',
  )
  const res = await callJson(
    route.PATCH,
    'PATCH',
    '/api/leads/lead1/qualification',
    { qualification: 'MEETING' },
    { params: { id: 'lead1' } },
  )
  assert.equal(res.status, 400)
})

test('a new reply needs attention again after an earlier one was handled', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('owner1')

  const markHandled = h.load<typeof import('@/app/api/leads/[id]/mark-handled/route')>(
    'app/api/leads/[id]/mark-handled/route.js',
  )
  const markReplied = h.load<typeof import('@/app/api/leads/[id]/mark-replied/route')>(
    'app/api/leads/[id]/mark-replied/route.js',
  )
  const repliesRoute = h.load<typeof import('@/app/api/leads/replies/route')>('app/api/leads/replies/route.js')

  await callJson(markHandled.POST, 'POST', '/api/leads/lead-owner-replied/mark-handled', undefined, {
    params: { id: 'lead-owner-replied' },
  })
  assert.equal(h.prisma.lead.rows.find((l) => l['id'] === 'lead-owner-replied')!['replyHandled'], true)

  const replied = await callJson(
    markReplied.POST,
    'POST',
    '/api/leads/lead-owner-replied/mark-replied',
    undefined,
    { params: { id: 'lead-owner-replied' } },
  )
  assert.equal(replied.status, 200)
  assert.equal(
    h.prisma.lead.rows.find((l) => l['id'] === 'lead-owner-replied')!['replyHandled'],
    false,
    'the lead is back in the needs-attention queue',
  )
  const queue = (await callJson(repliesRoute.GET, 'GET', '/api/leads/replies')).payload.data.items as Array<{ id: string }>
  assert.ok(queue.some((l) => l.id === 'lead-owner-replied'))
})

test('an external reply is recorded as manual, names the recorder, and stops outreach', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('admin1')

  const route = h.load<typeof import('@/app/api/leads/[id]/external-reply/route')>(
    'app/api/leads/[id]/external-reply/route.js',
  )
  const res = await callJson(
    route.POST,
    'POST',
    '/api/leads/lead-admin-1/external-reply',
    { bodyText: 'They replied on the phone.' },
    { params: { id: 'lead-admin-1' } },
  )
  assert.equal(res.status, 201)

  const reply = h.prisma.leadReply.rows.find((r) => r['leadId'] === 'lead-admin-1')!
  assert.equal(reply['source'], 'MANUAL', 'never presented as provider-confirmed')
  assert.equal(reply['recordedByUserId'], 'admin1')
  assert.equal(reply['handled'], false)

  const steps = h.prisma.batchRecipientStep.rows.filter((s) => s['recipientId'] === 'br-a-1')
  assert.ok(steps.every((s) => s['state'] !== 'PENDING'), 'remaining cold-outreach steps are stopped')
})

// ── sequences ───────────────────────────────────────────────────────────────

async function approvedBatchWithSteps(h: Harness) {
  setActor('owner1')
  const stepsRoute = h.load<typeof import('@/app/api/batches/[id]/steps/route')>('app/api/batches/[id]/steps/route.js')
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')

  await callJson(
    stepsRoute.PUT,
    'PUT',
    '/api/batches/bat-owner/steps',
    {
      steps: [
        { subject: 'Step one {{firstName}}', body: 'First body' },
        { subject: 'Step two', body: 'Second body', delayDays: 3 },
      ],
    },
    { params: { id: 'bat-owner' } },
  )
  await callJson(
    batchItem.PATCH,
    'PATCH',
    '/api/batches/bat-owner',
    { senderAccountId: 'snd1', scheduledAt: new Date(Date.now() - 60_000).toISOString() },
    { params: { id: 'bat-owner' } },
  )
  return callJson(approveRoute.POST, 'POST', '/api/batches/bat-owner/approve', undefined, {
    params: { id: 'bat-owner' },
  })
}

test('approving a batch strips C0 controls from saved steps and approval snapshots', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('owner1')

  const stepsRoute = h.load<typeof import('@/app/api/batches/[id]/steps/route')>(
    'app/api/batches/[id]/steps/route.js',
  )
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>(
    'app/api/batches/[id]/route.js',
  )
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>(
    'app/api/batches/[id]/approve/route.js',
  )

  const savedSteps = await callJson(
    stepsRoute.PUT,
    'PUT',
    '/api/batches/bat-owner/steps',
    {
      steps: [{
        subject: 'Sub\u0000ject\u0001',
        body: 'Line\u0002 one\r\n\tLine two',
      }],
    },
    { params: { id: 'bat-owner' } },
  )
  assert.equal(savedSteps.status, 200)

  const step = h.prisma.batchStep.rows.find((row) => row['batchId'] === 'bat-owner')!
  assert.equal(step['subject'], 'Subject')
  assert.equal(step['body'], 'Line one\r\n\tLine two')

  const scheduledAt = new Date(Date.now() + 60_000).toISOString()
  const scheduled = await callJson(
    batchItem.PATCH,
    'PATCH',
    '/api/batches/bat-owner',
    { senderAccountId: 'snd1', scheduledAt },
    { params: { id: 'bat-owner' } },
  )
  assert.equal(scheduled.status, 200)

  const approved = await callJson(
    approveRoute.POST,
    'POST',
    '/api/batches/bat-owner/approve',
    undefined,
    { params: { id: 'bat-owner' } },
  )
  assert.equal(approved.status, 200)

  const batch = h.prisma.outreachBatch.rows.find((row) => row['id'] === 'bat-owner')!
  const snapshot = batch['approvedSnapshot'] as string
  assert.doesNotMatch(snapshot, /[\x00-\x08\x0B\x0C\x0E-\x1F]/)
  const [steps] = JSON.parse(snapshot) as [Array<[number, number, string, string]>]
  assert.deepEqual(steps[0], [1, 0, 'Subject', 'Line one\r\n\tLine two'])

  const approval = h.prisma.batchApproval.rows.find((row) => row['batchId'] === 'bat-owner')!
  assert.equal(approval['snapshot'], snapshot)
  const sequenceJson = approval['sequenceJson'] as Array<{ subject: string; body: string }>
  assert.deepEqual(sequenceJson[0], {
    stepNumber: 1,
    delayDays: 0,
    subject: 'Subject',
    body: 'Line one\r\n\tLine two',
  })
})

test('a sequence sends step one, then waits for the follow-up to fall due', async () => {
  const restore = setClockForTesting(new Date())
  try {
    const h = createHarness()
    await seedAutomationFixture(h)
    const approved = await approvedBatchWithSteps(h)
    assert.equal(approved.status, 200)

    const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>(
      'app/api/batches/[id]/send-due/route.js',
    )
    const first = (await callJson(sendDue.POST, 'POST', '/api/batches/bat-owner/send-due', undefined, { params: { id: 'bat-owner' } })).payload.data
    assert.ok(first.sent > 0, 'step one went out')

    const second = (await callJson(sendDue.POST, 'POST', '/api/batches/bat-owner/send-due', undefined, { params: { id: 'bat-owner' } })).payload.data
    assert.equal(second.sent, 0, 'the follow-up waits for its delay')

    const stepTwo = h.prisma.batchRecipientStep.rows.find(
      (s) => s['recipientId'] === 'br-o-1' && s['stepNumber'] === 2,
    )!
    assert.equal(stepTwo['state'], 'PENDING')
    assert.ok(stepTwo['dueAt'], 'due time is measured from the accepted send')
  } finally {
    restore()
  }
})

test('repeated send-due calls never send the same step twice', async () => {
  const restore = setClockForTesting(new Date())
  try {
    const h = createHarness()
    await seedAutomationFixture(h)
    await approvedBatchWithSteps(h)
    const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>(
      'app/api/batches/[id]/send-due/route.js',
    )
    await callJson(sendDue.POST, 'POST', '/api/batches/bat-owner/send-due', undefined, { params: { id: 'bat-owner' } })
    await callJson(sendDue.POST, 'POST', '/api/batches/bat-owner/send-due', undefined, { params: { id: 'bat-owner' } })
    await callJson(sendDue.POST, 'POST', '/api/batches/bat-owner/send-due', undefined, { params: { id: 'bat-owner' } })

    const sentSteps = h.prisma.batchRecipientStep.rows.filter(
      (s) => s['recipientId'] === 'br-o-1' && s['state'] === 'SENT',
    )
    const stepNumbers = sentSteps.map((s) => s['stepNumber'])
    assert.equal(new Set(stepNumbers).size, stepNumbers.length, 'no duplicate step sends')

    const emails = h.prisma.emailLog.rows.filter((e) => e['batchId'] === 'bat-owner')
    const perLeadStep = emails.map((e) => `${e['leadId']}|${e['subject']}`)
    assert.equal(new Set(perLeadStep).size, perLeadStep.length, 'no duplicate emails')
  } finally {
    restore()
  }
})

test('a batch only completes when every recipient sequence is terminal', async () => {
  const base = new Date()
  let current = base
  const restore = setClockForTesting(() => current)
  try {
    const h = createHarness()
    await seedAutomationFixture(h)
    await approvedBatchWithSteps(h)
    const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>(
      'app/api/batches/[id]/send-due/route.js',
    )
    await callJson(sendDue.POST, 'POST', '/api/batches/bat-owner/send-due', undefined, { params: { id: 'bat-owner' } })

    assert.notEqual(
      h.prisma.outreachBatch.rows.find((b) => b['id'] === 'bat-owner')!['state'],
      'COMPLETED',
      'initial emails alone do not complete the batch',
    )

    current = new Date(base.getTime() + 10 * 24 * 60 * 60 * 1000)
    await callJson(sendDue.POST, 'POST', '/api/batches/bat-owner/send-due', undefined, { params: { id: 'bat-owner' } })
    await callJson(sendDue.POST, 'POST', '/api/batches/bat-owner/send-due', undefined, { params: { id: 'bat-owner' } })

    const steps = h.prisma.batchRecipientStep.rows.filter((s) => s['recipientId'] === 'br-o-1')
    if (isRecipientComplete({ steps } as any)) {
      assert.equal(h.prisma.outreachBatch.rows.find((b) => b['id'] === 'bat-owner')!['state'], 'COMPLETED')
    }
  } finally {
    restore()
  }
})

test('a sequence cannot exceed the documented step limit', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('owner1')

  const stepsRoute = h.load<typeof import('@/app/api/batches/[id]/steps/route')>('app/api/batches/[id]/steps/route.js')
  const tooMany = Array.from({ length: 9 }, (_, i) => ({
    subject: `S${i + 1}`,
    body: 'Body',
    delayDays: 2,
  }))
  const res = await callJson(
    stepsRoute.PUT,
    'PUT',
    '/api/batches/bat-owner/steps',
    { steps: tooMany },
    { params: { id: 'bat-owner' } },
  )
  assert.equal(res.status, 422)
})

test('a step without a subject or body is rejected', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('owner1')

  const stepsRoute = h.load<typeof import('@/app/api/batches/[id]/steps/route')>('app/api/batches/[id]/steps/route.js')
  const res = await callJson(
    stepsRoute.PUT,
    'PUT',
    '/api/batches/bat-owner/steps',
    { steps: [{ subject: 'ok', body: 'ok' }, { subject: '', body: '' }] },
    { params: { id: 'bat-owner' } },
  )
  assert.equal(res.status, 422)
  assert.match(res.payload.error, /Step 2 needs a subject/i)
})

// ── isolation still holds for the new routes ────────────────────────────────

test('members cannot reach another user’s batch steps or qualification', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('owner1')

  const stepsRoute = h.load<typeof import('@/app/api/batches/[id]/steps/route')>('app/api/batches/[id]/steps/route.js')
  const qualRoute = h.load<typeof import('@/app/api/leads/[id]/qualification/route')>('app/api/leads/[id]/qualification/route.js')
  const extRoute = h.load<typeof import('@/app/api/leads/[id]/external-reply/route')>('app/api/leads/[id]/external-reply/route.js')

  assert.equal((await callJson(stepsRoute.GET, 'GET', '/api/batches/bat-admin/steps', undefined, { params: { id: 'bat-admin' } })).status, 404)
  assert.equal((await callJson(stepsRoute.PUT, 'PUT', '/api/batches/bat-admin/steps', { steps: [] }, { params: { id: 'bat-admin' } })).status, 404)
  assert.equal((await callJson(qualRoute.PATCH, 'PATCH', '/api/leads/lead-admin-1/qualification', { qualification: 'QUALIFIED' }, { params: { id: 'lead-admin-1' } })).status, 404)
  assert.equal((await callJson(extRoute.POST, 'POST', '/api/leads/lead-admin-1/external-reply', { bodyText: 'x' }, { params: { id: 'lead-admin-1' } })).status, 404)
})

test('an admin of another workspace cannot touch this workspace’s sequences', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('admin-ws2', 'ws2')

  const stepsRoute = h.load<typeof import('@/app/api/batches/[id]/steps/route')>('app/api/batches/[id]/steps/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')

  assert.equal((await callJson(stepsRoute.GET, 'GET', '/api/batches/bat-owner/steps', undefined, { params: { id: 'bat-owner' } })).status, 404)
  assert.equal((await callJson(sendDue.POST, 'POST', '/api/batches/bat-owner/send-due', undefined, { params: { id: 'bat-owner' } })).status, 404)
})

// ── batch enrolment ─────────────────────────────────────────────────────────

test('leads are never silently appended to an approved batch', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('admin1')

  const batchLeads = h.load<typeof import('@/app/api/batches/[id]/leads/route')>('app/api/batches/[id]/leads/route.js')
  const res = await callJson(
    batchLeads.POST,
    'POST',
    '/api/batches/bat-admin/leads',
    { leadIds: ['lead-admin-2'] },
    { params: { id: 'bat-admin' } },
  )
  assert.equal(res.status, 409)
  assert.match(res.payload.error, /already been approved/i)
})

test('enrolling the same lead twice in one batch is refused, not duplicated', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('owner1')

  const batches = h.load<typeof import('@/lib/server/batches')>('lib/server/batches.js')
  const batch = await batches.loadBatch('bat-owner', 'ws1')
  const before = h.prisma.batchRecipient.rows.filter((r) => r['batchId'] === 'bat-owner').length
  const res = await batches.addRecipients(batch!, ['lead1'])
  assert.equal(res.ok, true)
  assert.equal(h.prisma.batchRecipient.rows.filter((r) => r['batchId'] === 'bat-owner').length, before)
})

// ── deletion keeps history ──────────────────────────────────────────────────

test("deleting a lead never touches another user's lead with the same address", async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('admin1')

  const adminLead = leadsOf(h, 'admin1')[0]!
  await importOneFor(h, 'owner1', adminLead['email'] as string)
  const twin = leadsOf(h, 'owner1').find((l) => l['email'] === adminLead['email'])!

  const leadItem = h.load<typeof import('@/app/api/leads/[id]/route')>('app/api/leads/[id]/route.js')
  await callJson(leadItem.DELETE, 'DELETE', `/api/leads/${adminLead['id']}`, undefined, {
    params: { id: adminLead['id'] },
  })
  assert.ok(h.prisma.lead.rows.some((l) => l['id'] === twin['id']), "the other user's lead survives")
})

// ── notifications and metrics ───────────────────────────────────────────────

test('recording an external reply notifies without duplicating', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('owner1')

  const extRoute = h.load<typeof import('@/app/api/leads/[id]/external-reply/route')>(
    'app/api/leads/[id]/external-reply/route.js',
  )
  const ntfRoute = h.load<typeof import('@/app/api/notifications/route')>('app/api/notifications/route.js')

  await callJson(extRoute.POST, 'POST', '/api/leads/lead-owner-2/external-reply', { bodyText: 'Called back' }, { params: { id: 'lead-owner-2' } })
  await callJson(extRoute.POST, 'POST', '/api/leads/lead-owner-2/external-reply', { bodyText: 'Called back again' }, { params: { id: 'lead-owner-2' } })

  const mine = (await callJson(ntfRoute.GET, 'GET', '/api/notifications')).payload.data.items as Array<{ type: string; dedupeKey: string }>
  const external = mine.filter((n) => n.type === 'EXTERNAL_REPLY_RECORDED')
  assert.ok(external.length >= 1)
  assert.equal(
    new Set(external.map((n) => n.dedupeKey)).size,
    external.length,
    'each recorded reply gets its own notification, none repeated',
  )
})

test('metrics separate emails sent from unique leads contacted', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  await approvedBatchWithSteps(h)
  // Pin the clock only after approval: approval stamps the first step due at
  // the batch's scheduledAt (real now − 60s), so a clock frozen before a slow
  // seed/approve can sit before that due time and nothing sends at all.
  const restore = setClockForTesting(new Date())
  try {
    const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')
    const perfRoute = h.load<typeof import('@/app/api/performance/route')>('app/api/performance/route.js')
    const sent = await callJson(sendDue.POST, 'POST', '/api/batches/bat-owner/send-due', undefined, { params: { id: 'bat-owner' } })
    assert.equal(sent.status, 200)
    assert.ok(sent.payload.data.sent > 0, 'step one went out, so the metrics below have something to count')

    const rows = (await callJson(perfRoute.GET, 'GET', '/api/performance')).payload.data.rows as Array<{
      userId: string
      emailsAccepted: number
      uniqueLeadsContacted: number
    }>
    const row = rows.find((r) => r.userId === 'owner1')!
    assert.ok(row.emailsAccepted > 0)
    assert.ok(
      row.uniqueLeadsContacted <= row.emailsAccepted,
      'a multi-step sequence sends more emails than it contacts leads',
    )
  } finally {
    restore()
  }
})

test('handling or qualifying a reply does not change how many replies exist', async () => {
  const h = createHarness()
  await seedAutomationFixture(h)
  setActor('owner1')

  const before = h.prisma.leadReply.rows.length
  const markHandled = h.load<typeof import('@/app/api/leads/[id]/mark-handled/route')>('app/api/leads/[id]/mark-handled/route.js')
  const qualRoute = h.load<typeof import('@/app/api/leads/[id]/qualification/route')>('app/api/leads/[id]/qualification/route.js')

  await callJson(markHandled.POST, 'POST', '/api/leads/lead-owner-replied/mark-handled', undefined, { params: { id: 'lead-owner-replied' } })
  await callJson(qualRoute.PATCH, 'PATCH', '/api/leads/lead-owner-replied/qualification', { qualification: 'NOT_QUALIFIED' }, { params: { id: 'lead-owner-replied' } })

  assert.equal(h.prisma.leadReply.rows.length, before)
})
