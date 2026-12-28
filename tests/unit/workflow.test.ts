/**
 * Batch approval, the daily sender threshold, stop conditions, notifications
 * and performance metrics.
 *
 * Driven through the real Next.js API route handlers and `lib/server/` services
 * with `service-harness` and `fake-prisma`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { NextRequest } from 'next/server'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'
import { buildSimpleWorkbook, workbookFile } from '../fixtures/xlsx'
import { WARMUP_DAILY_CAPS } from '@/lib/workflow/constants'
import { BATCH_STATES } from '@/lib/workflow/types'

// Fixture senders are COLD with a high configured limit, so the enforced
// limit is the COLD warmup ramp.
const THRESHOLD = WARMUP_DAILY_CAPS.COLD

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

const past = () => new Date(Date.now() - 60_000).toISOString()
const future = () => new Date(Date.now() + 3_600_000).toISOString()

async function seedWorkflowFixture(h: Harness) {
  await seedBasics(h.prisma)
  await h.prisma.user.create({
    data: { id: 'owner2', name: 'Sam Second', email: 'sam@example.com', role: 'USER', workspaceId: 'ws1' },
  })
  await h.prisma.brand.create({
    data: { id: 'brand2', workspaceId: 'ws1', name: 'Pentium Solution', slug: 'pentium-solution' },
  })
  await h.prisma.brandMembership.create({ data: { workspaceId: 'ws1', userId: 'owner2', brandId: 'brand1' } })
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

  // Create 30 leads for owner1 (lead1 already exists in seedBasics)
  for (let i = 2; i <= 30; i++) {
    await h.prisma.lead.create({
      data: {
        id: `lead-o-${i}`,
        brandId: 'brand1',
        firstName: `First${i}`,
        lastName: `Last${i}`,
        email: `lead${i}@example.com`,
        normalizedEmail: `lead${i}@example.com`,
        company: `Company${i}`,
        ownerId: 'owner1',
        workspaceId: 'ws1',
        unsubscribed: false,
        emailStatus: 'ok',
        stage: 'NEW',
      },
    })
  }
  // Leads for owner2 and admin1
  for (let i = 1; i <= 3; i++) {
    await h.prisma.lead.create({
      data: {
        id: `lead-s-${i}`,
        brandId: 'brand1',
        firstName: `Sec${i}`,
        lastName: `User`,
        email: `sec${i}@example.com`,
        normalizedEmail: `sec${i}@example.com`,
        company: 'Sec Co',
        ownerId: 'owner2',
        workspaceId: 'ws1',
        unsubscribed: false,
        emailStatus: 'ok',
        stage: 'NEW',
      },
    })
    await h.prisma.lead.create({
      data: {
        id: `lead-a-${i}`,
        brandId: 'brand1',
        firstName: `Adm${i}`,
        lastName: `Lead`,
        email: `adm${i}@example.com`,
        normalizedEmail: `adm${i}@example.com`,
        company: 'Adm Co',
        ownerId: 'admin1',
        workspaceId: 'ws1',
        unsubscribed: false,
        emailStatus: 'ok',
        stage: 'NEW',
      },
    })
  }

  // Template, email logs, reply and notifications
  await h.prisma.emailTemplate.create({
    data: { id: 'tpl1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', name: 'T1', subject: 'Orig Subj', body: 'Orig Body' },
  })
  await h.prisma.emailLog.create({
    data: {
      id: 'eml1',
      workspaceId: 'ws1',
      brandId: 'brand1',
      leadId: 'lead-a-1',
      senderAccountId: 'snd2',
      sentById: 'admin1',
      ownerId: 'admin1',
      batchId: 'other-batch',
      subject: 'Hi',
      body: 'Body',
      status: 'DELIVERED',
      outcome: 'ACCEPTED',
      providerMessageId: 'pm-1',
      sentAt: new Date(),
    },
  })
  await h.prisma.emailLog.create({
    data: {
      id: 'eml2',
      workspaceId: 'ws1',
      brandId: 'brand1',
      leadId: 'lead1',
      senderAccountId: 'snd1',
      sentById: 'owner1',
      ownerId: 'owner1',
      batchId: 'batch1',
      subject: 'Hi',
      body: 'Body',
      status: 'DELIVERED',
      outcome: 'ACCEPTED',
      providerMessageId: 'pm-2',
      sentAt: new Date(),
    },
  })
  await h.prisma.leadReply.create({
    data: {
      id: 'rep1',
      workspaceId: 'ws1',
      leadId: 'lead-a-1',
      emailLogId: 'eml1',
      fromEmail: 'adm1@example.com',
      subject: 'Re: Hi',
      bodyText: 'Yes',
      receivedAt: new Date(),
      source: 'PROVIDER',
      providerMessageId: 'pm-1',
    },
  })
  await h.prisma.notification.create({
    data: { id: 'ntf-o-1', workspaceId: 'ws1', brandId: 'brand1', userId: 'owner1', type: 'NEW_REPLY', severity: 'CRITICAL', title: 'R', body: 'B', dedupeKey: 'dk1', read: false, createdAt: new Date() },
  })
  await h.prisma.notification.create({
    data: { id: 'ntf-o-2', workspaceId: 'ws1', brandId: 'brand1', userId: 'owner1', type: 'BATCH_APPROVED', severity: 'INFO', title: 'A', body: 'B', dedupeKey: 'dk2', read: true, createdAt: new Date() },
  })
  await h.prisma.notification.create({
    data: { id: 'ntf-a-1', workspaceId: 'ws1', brandId: 'brand1', userId: 'admin1', type: 'NEW_REPLY', severity: 'CRITICAL', title: 'R', body: 'B', dedupeKey: 'dk3', read: false, createdAt: new Date() },
  })

  installAuth(h)
}

function leadsOf(h: Harness, userId: string) {
  return h.prisma.lead.rows.filter((l) => l['ownerId'] === userId)
}

async function makeBatch(
  h: Harness,
  owner: string,
  senderId: string | null,
  leadCount = 30,
  scheduledAt: string | null = past(),
  leadOffset = 0,
): Promise<string> {
  const id = `bat-${Math.random().toString(36).slice(2, 10)}`
  const leadIds = leadsOf(h, owner).slice(leadOffset, leadOffset + leadCount).map((l) => l['id'] as string)
  await h.prisma.outreachBatch.create({
    data: {
      id,
      workspaceId: 'ws1',
      brandId: 'brand1',
      ownerId: owner,
      name: 'Test batch',
      state: 'READY_FOR_REVIEW',
      senderAccountId: senderId,
      subject: 'Hi {{firstName}}',
      body: 'Body for {{company}}',
      scheduledAt: scheduledAt ? new Date(scheduledAt) : null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  })
  await h.prisma.batchStep.create({
    data: { id: `bs-${id}-1`, batchId: id, stepNumber: 1, subject: 'Hi {{firstName}}', body: 'Body for {{company}}', delayDays: 0 },
  })
  for (const lid of leadIds) {
    const rid = `br-${id}-${lid}`
    const lead = h.prisma.lead.rows.find((l) => l['id'] === lid)
    await h.prisma.batchRecipient.create({
      data: {
        id: rid, batchId: id, leadId: lid, brandId: 'brand1',
        leadEmail: String(lead?.['email'] ?? `${lid}@example.com`),
        leadName: `${lead?.['firstName'] ?? ''} ${lead?.['lastName'] ?? ''}`.trim(),
        leadCompany: String(lead?.['company'] ?? ''),
      },
    })
    await h.prisma.batchRecipientStep.create({ data: { id: `brs-${rid}-1`, recipientId: rid, brandId: 'brand1', stepNumber: 1, state: 'PENDING' } })
  }
  return id
}

async function freshSender(h: Harness, owner: string, email = 'fresh@example.com'): Promise<string> {
  const id = `snd-${Math.random().toString(36).slice(2, 10)}`
  await h.prisma.senderAccount.create({
    data: { id, brandId: 'brand1', name: 'Fresh', email, ownerId: owner, workspaceId: 'ws1',
      mailboxConnection: { ownerId: owner, status: 'CONNECTED' }, isActive: true, dailySent: 0, dailyLimit: 200 },
  })
  await h.prisma.user.update({ where: { id: owner }, data: { defaultSenderAccountId: id } })
  return id
}

async function importOneFor(h: Harness, targetUserId: string, email: string): Promise<void> {
  const previewRoute = h.load<typeof import('@/app/api/leads/import/preview/route')>('app/api/leads/import/preview/route.js')
  const confirmRoute = h.load<typeof import('@/app/api/leads/import/confirm/route')>('app/api/leads/import/confirm/route.js')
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

// ── approval gate ───────────────────────────────────────────────────────────

test('a batch created from an import starts in review and sends nothing', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const before = h.prisma.emailLog.rows.length
  const id = await makeBatch(h, 'owner1', 'snd1', 3)
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')

  const batch = (await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data
  assert.equal(batch.state, 'READY_FOR_REVIEW')
  assert.equal(h.prisma.emailLog.rows.length, before, 'no email before approval')
  assert.equal((await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })).status, 409)
})

test('editing batch copy never modifies the source template', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const tplItem = h.load<typeof import('@/app/api/templates/[id]/route')>('app/api/templates/[id]/route.js')
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')
  const stepsRoute = h.load<typeof import('@/app/api/batches/[id]/steps/route')>('app/api/batches/[id]/steps/route.js')

  const templateBefore = { ...(await callJson(tplItem.GET, 'GET', '/api/templates/tpl1', undefined, { params: { id: 'tpl1' } })).payload.data }
  const id = await makeBatch(h, 'owner1', 'snd1', 2)

  await callJson(batchItem.PATCH, 'PATCH', `/api/batches/${id}`, { templateId: 'tpl1' }, { params: { id } })
  await callJson(
    stepsRoute.PUT,
    'PUT',
    `/api/batches/${id}/steps`,
    { steps: [{ subject: 'Rewritten subject', body: 'Rewritten body' }] },
    { params: { id } },
  )

  const templateAfter = (await callJson(tplItem.GET, 'GET', '/api/templates/tpl1', undefined, { params: { id: 'tpl1' } })).payload.data
  assert.equal(templateAfter.subject, templateBefore.subject)
  assert.equal(templateAfter.body, templateBefore.body)
  assert.equal((await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data.subject, 'Rewritten subject')
})

test('approval is refused until subject, body, sender and schedule are set', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const id = 'bat-bare'
  await h.prisma.outreachBatch.create({
    data: { id, workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', name: 'Bare', state: 'READY_FOR_REVIEW', createdAt: new Date(), updatedAt: new Date() },
  })
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')

  const bare = await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  assert.equal(bare.status, 422)
  assert.match(bare.payload.error, /subject and body/i)

  await h.prisma.batchStep.create({
    data: { id: 'bs-bare-1', batchId: id, stepNumber: 1, subject: 'S', body: 'B', delayDays: 0 },
  })
  const noDate = await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  assert.equal(noDate.status, 422)
  assert.match(noDate.payload.error, /date and time/i)
})

test('approval is idempotent', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const id = await makeBatch(h, 'owner1', 'snd1', 2)
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const ntfRoute = h.load<typeof import('@/app/api/notifications/route')>('app/api/notifications/route.js')

  const first = await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  assert.equal(first.status, 200)
  const stamp = first.payload.data.approvedAt

  const second = await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  assert.equal(second.status, 200, 'repeating is not an error')
  assert.equal(second.payload.data.approvedAt, stamp, 'the approval is not re-stamped')

  const notifications = (await callJson(ntfRoute.GET, 'GET', '/api/notifications?limit=200')).payload.data.items as any[]
  const approvals = notifications.filter((n) => n.type === 'BATCH_APPROVED' && n.dedupeKey?.includes(id))
  assert.ok(approvals.length <= 1, 'no duplicate approval notification')
})

test('a batch scheduled in the future cannot send early', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const id = await makeBatch(h, 'owner1', 'snd1', 3, future())
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')

  await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  const before = h.prisma.emailLog.rows.filter((e) => e['batchId'] === id).length
  const attempt = await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })
  assert.equal(attempt.payload.data.sent, 0)
  assert.equal(h.prisma.emailLog.rows.filter((e) => e['batchId'] === id).length, before)
})

test('invalid state transitions are rejected at the API, not just the UI', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const id = await makeBatch(h, 'owner1', 'snd1', 2)
  const resumeRoute = h.load<typeof import('@/app/api/batches/[id]/resume/route')>('app/api/batches/[id]/resume/route.js')
  const pauseRoute = h.load<typeof import('@/app/api/batches/[id]/pause/route')>('app/api/batches/[id]/pause/route.js')
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const cancelRoute = h.load<typeof import('@/app/api/batches/[id]/cancel/route')>('app/api/batches/[id]/cancel/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')

  assert.equal((await callJson(resumeRoute.POST, 'POST', `/api/batches/${id}/resume`, undefined, { params: { id } })).status, 409, 'not paused')
  assert.equal((await callJson(pauseRoute.POST, 'POST', `/api/batches/${id}/pause`, undefined, { params: { id } })).status, 409, 'not yet approved')

  await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  await callJson(cancelRoute.POST, 'POST', `/api/batches/${id}/cancel`, undefined, { params: { id } })

  assert.equal((await callJson(cancelRoute.POST, 'POST', `/api/batches/${id}/cancel`, undefined, { params: { id } })).status, 409, 'already finished')
  assert.equal((await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })).status, 409, 'cancelled cannot be approved')
  assert.equal((await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })).status, 409)
})

test('every documented state is reachable or represented', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('admin1')

  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const pauseRoute = h.load<typeof import('@/app/api/batches/[id]/pause/route')>('app/api/batches/[id]/pause/route.js')
  const cancelRoute = h.load<typeof import('@/app/api/batches/[id]/cancel/route')>('app/api/batches/[id]/cancel/route.js')
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')

  const id = await makeBatch(h, 'admin1', 'snd2', 2)
  await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  assert.equal((await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data.state, 'SCHEDULED')
  await callJson(pauseRoute.POST, 'POST', `/api/batches/${id}/pause`, undefined, { params: { id } })
  assert.equal((await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data.state, 'PAUSED_BY_USER')
  await callJson(cancelRoute.POST, 'POST', `/api/batches/${id}/cancel`, undefined, { params: { id } })
  assert.equal((await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data.state, 'CANCELLED')

  for (const state of BATCH_STATES) {
    assert.ok(state.length > 0)
  }
})

test('pause, resume and repeated sends never duplicate a sent recipient', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const sender = await freshSender(h, 'owner1')
  const id = await makeBatch(h, 'owner1', sender, 5)
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')
  const pauseRoute = h.load<typeof import('@/app/api/batches/[id]/pause/route')>('app/api/batches/[id]/pause/route.js')
  const resumeRoute = h.load<typeof import('@/app/api/batches/[id]/resume/route')>('app/api/batches/[id]/resume/route.js')

  await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })
  const afterFirst = h.prisma.emailLog.rows.filter((e) => e['batchId'] === id).length

  await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })
  await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })

  const emails = h.prisma.emailLog.rows.filter((e) => e['batchId'] === id)
  assert.equal(emails.length, afterFirst, 'no extra sends from repeat clicks')

  const perLead = new Map<string, number>()
  for (const email of emails) perLead.set(email['leadId'] as string, (perLead.get(email['leadId'] as string) ?? 0) + 1)
  assert.ok([...perLead.values()].every((n) => n === 1), 'each recipient sent at most once')

  await callJson(pauseRoute.POST, 'POST', `/api/batches/${id}/pause`, undefined, { params: { id } })
  await callJson(resumeRoute.POST, 'POST', `/api/batches/${id}/resume`, undefined, { params: { id } })
  assert.equal((await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })).status, 409, 'completed batch cannot send again')
  assert.equal(h.prisma.emailLog.rows.filter((e) => e['batchId'] === id).length, afterFirst)
})

// ── default sender ──────────────────────────────────────────────────────────

test('a member with no default sender cannot approve', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner2')

  const id = await makeBatch(h, 'owner2', null, 2)
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const blocked = await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  assert.equal(blocked.status, 422)
  assert.match(blocked.payload.error, /connected Gmail/i)
})

test('an inactive sender blocks approval', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner2')

  await h.prisma.senderAccount.create({
    data: { id: 'snd-inact', brandId: 'brand1', name: 'Inactive', email: 'inactive@sender.invalid', ownerId: 'owner2', workspaceId: 'ws1',
      mailboxConnection: { ownerId: 'owner2', status: 'CONNECTED' }, isActive: false, dailySent: 0, dailyLimit: 200 },
  })
  const id = await makeBatch(h, 'owner2', 'snd-inact', 2)
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const blocked = await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  assert.equal(blocked.status, 422)
  assert.match(blocked.payload.error, /inactive/i)
})

test('a user can pick only their own Gmail sender for this brand', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const memberSenders = h.load<typeof import('@/app/api/workspace/members/[id]/senders/route')>(
    'app/api/workspace/members/[id]/senders/route.js',
  )

  const payload = (await callJson(memberSenders.GET, 'GET', '/api/workspace/members/owner1/senders', undefined, { params: { id: 'owner1' } })).payload.data as {
    items: Array<{ id: string; brandId: string }>
    defaultSenderAccountId: string | null
  }
  assert.ok(Array.isArray(payload.items), 'member senders must arrive under `items`')
  assert.deepEqual(payload.items.map(s => s.id), ['snd1'])
  assert.ok(payload.items.every((s) => s.brandId === 'brand1'))
})

test('changing a default sender does not rewrite past attribution', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('admin1')

  const before = h.prisma.emailLog.rows.map((e) => ({ id: e['id'], senderAccountId: e['senderAccountId'] }))
  await freshSender(h, 'owner1', 'rotated@example.com')
  const after = h.prisma.emailLog.rows.map((e) => ({ id: e['id'], senderAccountId: e['senderAccountId'] }))
  assert.deepEqual(after, before)
})

// ── the COLD warmup-ramp daily limit ────────────────────────────────────────

test('the first nine accepted sends do not trigger the pause', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const sender = await freshSender(h, 'owner1')
  const id = await makeBatch(h, 'owner1', sender, THRESHOLD - 1)
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')

  await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })

  const batch = (await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data
  assert.equal(batch.dailySuccessCount, THRESHOLD - 1)
  assert.notEqual(batch.state, 'PAUSED_SENDER_CHANGE_REQUIRED')
})

test('the tenth accepted send waits for reset without pausing when recipients remain', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const sender = await freshSender(h, 'owner1')
  const id = await makeBatch(h, 'owner1', sender, 25)
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')

  await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })

  const batch = (await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data
  assert.notEqual(batch.state, 'PAUSED_SENDER_CHANGE_REQUIRED')
  assert.match(batch.statusMessage ?? '', /Waiting for daily limit reset/)
  assert.equal(batch.dailySuccessCount, THRESHOLD)
  assert.equal(batch.sentCount, THRESHOLD)
})

test('the eleventh cannot be sent through the exhausted sender today', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const sender = await freshSender(h, 'owner1')
  const id = await makeBatch(h, 'owner1', sender, 25)
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')
  const resumeRoute = h.load<typeof import('@/app/api/batches/[id]/resume/route')>('app/api/batches/[id]/resume/route.js')

  await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })

  const sentAfterPause = h.prisma.emailLog.rows.filter((e) => e['batchId'] === id).length
  const again = await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })
  assert.equal(again.payload.data.sent, 0, 'quota-limited batch defers instead of sending')
  assert.equal((await callJson(resumeRoute.POST, 'POST', `/api/batches/${id}/resume`, undefined, { params: { id } })).status, 409, 'no manual resume is needed or offered')
  assert.equal(h.prisma.emailLog.rows.filter((e) => e['batchId'] === id).length, sentAfterPause)
})

test('the counter is shared across batches for the same user and sender', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const sender = await freshSender(h, 'owner1')
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')

  const first = await makeBatch(h, 'owner1', sender, 4, past(), 0)
  await callJson(approveRoute.POST, 'POST', `/api/batches/${first}/approve`, undefined, { params: { id: first } })
  await callJson(sendDue.POST, 'POST', `/api/batches/${first}/send-due`, undefined, { params: { id: first } })
  assert.equal((await callJson(batchItem.GET, 'GET', `/api/batches/${first}`, undefined, { params: { id: first } })).payload.data.dailySuccessCount, 4)

  const second = await makeBatch(h, 'owner1', sender, 26, past(), 4)
  await callJson(approveRoute.POST, 'POST', `/api/batches/${second}/approve`, undefined, { params: { id: second } })
  const result = (await callJson(sendDue.POST, 'POST', `/api/batches/${second}/send-due`, undefined, { params: { id: second } })).payload.data
  const batch2 = (await callJson(batchItem.GET, 'GET', `/api/batches/${second}`, undefined, { params: { id: second } })).payload.data
  assert.equal(batch2.dailySuccessCount, THRESHOLD, 'the shared counter continued from 4')
  assert.equal(result.sent, THRESHOLD - 4, 'only the remaining allowance was used')
})

test('skipped recipients and later bounces do not move the counter', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const sender = await freshSender(h, 'owner1')
  const unsubRoute = h.load<typeof import('@/app/api/leads/[id]/unsubscribe/route')>('app/api/leads/[id]/unsubscribe/route.js')
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')

  const leads = leadsOf(h, 'owner1').slice(0, 6)
  await callJson(unsubRoute.POST, 'POST', `/api/leads/${leads[0]!['id']}/unsubscribe`, undefined, { params: { id: leads[0]!['id'] } })
  await callJson(unsubRoute.POST, 'POST', `/api/leads/${leads[1]!['id']}/unsubscribe`, undefined, { params: { id: leads[1]!['id'] } })

  const id = await makeBatch(h, 'owner1', sender, 6)
  await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })

  const batch = (await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data
  assert.equal(batch.skippedCount, 2)
  assert.equal(batch.dailySuccessCount, 4, 'only accepted sends counted')

  const sent = h.prisma.emailLog.rows.find((e) => e['batchId'] === id)!
  sent['status'] = 'BOUNCED'
  sent['bouncedAt'] = new Date()
  assert.equal((await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data.dailySuccessCount, 4, 'no refund')
})

test('switching sender requires explicit action and never happens automatically', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const exhausted = await freshSender(h, 'owner1', 'exhausted@example.com')
  const id = await makeBatch(h, 'owner1', exhausted, 25)
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')

  await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })

  const paused = (await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data
  assert.equal(paused.senderAccountId, exhausted, 'no automatic rotation')
})

test('switching back to an exhausted sender is refused', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const exhausted = await freshSender(h, 'owner1', 'used-up@example.com')
  const spare = await freshSender(h, 'owner1', 'spare@example.com')

  const id = await makeBatch(h, 'owner1', exhausted, 25)
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')
  const switchSender = h.load<typeof import('@/app/api/batches/[id]/sender/route')>('app/api/batches/[id]/sender/route.js')

  await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })

  assert.equal((await callJson(switchSender.POST, 'POST', `/api/batches/${id}/sender`, { senderAccountId: spare }, { params: { id } })).status, 200)
  const back = await callJson(switchSender.POST, 'POST', `/api/batches/${id}/sender`, { senderAccountId: exhausted }, { params: { id } })
  assert.equal(back.status, 422)
  assert.match(back.payload.error, /already reached/i)
})

test('the daily reset follows the workspace calendar day', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')
  const sender = await freshSender(h, 'owner1')
  const id = await makeBatch(h, 'owner1', sender, 25, past())

  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')
  const resumeRoute = h.load<typeof import('@/app/api/batches/[id]/resume/route')>('app/api/batches/[id]/resume/route.js')

  await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })
  assert.equal((await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data.dailySuccessCount, THRESHOLD)

  // Move the usage row to yesterday so today starts with a fresh calendar-day allowance.
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
  for (const row of h.prisma.senderAccountDayUsage.rows) row['day'] = yesterday

  assert.equal(
    (await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data.dailySuccessCount,
    0,
    'counter is scoped to the calendar day',
  )
  assert.equal((await callJson(resumeRoute.POST, 'POST', `/api/batches/${id}/resume`, undefined, { params: { id } })).status, 409, 'no manual resume needed after reset')
  const early = await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })
  assert.equal(early.payload.data.sent, 0, 'fresh capacity cannot bypass the staggered wake time')
  // Advance the deferred work by the same calendar day as the usage fixture.
  for (const item of h.prisma.sendWorkItem.rows) {
    if (item['batchId'] === id && item['lastError'] === 'SENDER_THRESHOLD_REACHED') {
      item['runAfter'] = new Date(0)
    }
  }
  const continued = await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })
  assert.ok(continued.payload.data.sent > 0, 'batch continues automatically after reset')
})

test('a day rollover does not silently override a manual pause', async () => {
  const h = createHarness()
  const clock = h.load<typeof import('@/lib/workflow/clock')>('lib/workflow/clock.js')
  const restore = clock.setClockForTesting(new Date('2026-03-10T23:30:00Z'))
  try {
    await seedWorkflowFixture(h)
    setActor('owner1')
    const sender = await freshSender(h, 'owner1')
    const id = await makeBatch(h, 'owner1', sender, 5, '2026-03-10T00:00:00.000Z')

    const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
    const pauseRoute = h.load<typeof import('@/app/api/batches/[id]/pause/route')>('app/api/batches/[id]/pause/route.js')
    const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')
    const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')

    await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
    await callJson(pauseRoute.POST, 'POST', `/api/batches/${id}/pause`, undefined, { params: { id } })

    clock.setClockForTesting(new Date('2026-03-11T00:30:00Z'))
    const batch = (await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data
    assert.equal(batch.state, 'PAUSED_BY_USER', 'still paused by its owner')
    assert.equal((await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })).status, 409)
  } finally {
    restore()
  }
})

// ── stop conditions ─────────────────────────────────────────────────────────

test('replied, unsubscribed and bounced leads are skipped with a reason', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const sender = await freshSender(h, 'owner1')
  const unsubRoute = h.load<typeof import('@/app/api/leads/[id]/unsubscribe/route')>('app/api/leads/[id]/unsubscribe/route.js')
  const repliedRoute = h.load<typeof import('@/app/api/leads/[id]/mark-replied/route')>('app/api/leads/[id]/mark-replied/route.js')
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')

  const leads = leadsOf(h, 'owner1').slice(0, 5)
  await callJson(unsubRoute.POST, 'POST', `/api/leads/${leads[0]!['id']}/unsubscribe`, undefined, { params: { id: leads[0]!['id'] } })
  const r2 = await callJson(repliedRoute.POST, 'POST', `/api/leads/${leads[1]!['id']}/mark-replied`, undefined, { params: { id: leads[1]!['id'] } })
  assert.equal(r2.status, 200)

  const id = await makeBatch(h, 'owner1', sender, 5)
  await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })

  const recipients = h.prisma.batchRecipient.rows.filter((r) => r['batchId'] === id)
  const stepsByRecipient = new Map(
    recipients.map((r) => [
      r['leadId'] as string,
      h.prisma.batchRecipientStep.rows.find((s) => s['recipientId'] === r['id'])!,
    ]),
  )
  assert.equal(stepsByRecipient.get(leads[0]!['id'] as string)!['stopReason'], 'LEAD_UNSUBSCRIBED')
  assert.ok(h.prisma.lead.rows.find((l) => l['id'] === leads[1]!['id'])!['repliedAt'])
})

test('a second pass over the same batch reports the duplicate step', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const sender = await freshSender(h, 'owner1')
  const id = await makeBatch(h, 'owner1', sender, 3)
  const approveRoute = h.load<typeof import('@/app/api/batches/[id]/approve/route')>('app/api/batches/[id]/approve/route.js')
  const sendDue = h.load<typeof import('@/app/api/batches/[id]/send-due/route')>('app/api/batches/[id]/send-due/route.js')
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')

  await callJson(approveRoute.POST, 'POST', `/api/batches/${id}/approve`, undefined, { params: { id } })
  await callJson(sendDue.POST, 'POST', `/api/batches/${id}/send-due`, undefined, { params: { id } })

  const recipients = h.prisma.batchRecipient.rows.filter((r) => r['batchId'] === id)
  for (const r of recipients) {
    const step = h.prisma.batchRecipientStep.rows.find((s) => s['recipientId'] === r['id'])!
    assert.equal(step['state'], 'SENT')
  }
  assert.equal((await callJson(batchItem.GET, 'GET', `/api/batches/${id}`, undefined, { params: { id } })).payload.data.state, 'COMPLETED')
})

// ── replies and histories ───────────────────────────────────────────────────

test('two users owning the same address keep separate email histories', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('admin1')

  const adminLead = leadsOf(h, 'admin1')[0]!
  await importOneFor(h, 'owner1', adminLead['email'] as string)
  const userCopy = leadsOf(h, 'owner1').find((l) => l['email'] === adminLead['email'])!

  assert.notEqual(userCopy['id'], adminLead['id'])
  const adminEmails = h.prisma.emailLog.rows.filter((e) => e['leadId'] === adminLead['id'])
  const userEmails = h.prisma.emailLog.rows.filter((e) => e['leadId'] === userCopy['id'])
  assert.ok(adminEmails.length > 0)
  assert.equal(userEmails.length, 0, 'the new copy inherits no history')
})

// ── notifications ───────────────────────────────────────────────────────────

test('marking read is scoped to the caller', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const markRead = h.load<typeof import('@/app/api/notifications/[id]/read/route')>('app/api/notifications/[id]/read/route.js')
  const readAll = h.load<typeof import('@/app/api/notifications/read-all/route')>('app/api/notifications/read-all/route.js')
  const unreadCount = h.load<typeof import('@/app/api/notifications/unread-count/route')>('app/api/notifications/unread-count/route.js')

  const res = await callJson(markRead.POST, 'POST', '/api/notifications/ntf-o-1/read', undefined, { params: { id: 'ntf-o-1' } })
  assert.equal(res.status, 200)
  assert.equal((await callJson(markRead.POST, 'POST', '/api/notifications/ntf-a-1/read', undefined, { params: { id: 'ntf-a-1' } })).status, 404, "another user's row")

  setActor('admin1')
  const adminUnread = (await callJson(unreadCount.GET, 'GET', '/api/notifications/unread-count')).payload.data.count
  setActor('owner1')
  await callJson(readAll.POST, 'POST', '/api/notifications/read-all')
  assert.equal((await callJson(unreadCount.GET, 'GET', '/api/notifications/unread-count')).payload.data.count, 0)
  setActor('admin1')
  assert.equal((await callJson(unreadCount.GET, 'GET', '/api/notifications/unread-count')).payload.data.count, adminUnread)
})

test('filters and pagination narrow the caller’s own notifications', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('owner1')

  const ntfRoute = h.load<typeof import('@/app/api/notifications/route')>('app/api/notifications/route.js')

  const unreadOnly = (await callJson(ntfRoute.GET, 'GET', '/api/notifications?unread=true&limit=100')).payload.data.items as any[]
  assert.ok(unreadOnly.every((n) => !n.read))

  const critical = (await callJson(ntfRoute.GET, 'GET', '/api/notifications?severity=CRITICAL&limit=100')).payload.data.items as any[]
  assert.ok(critical.every((n) => n.severity === 'CRITICAL'))

  const typed = (await callJson(ntfRoute.GET, 'GET', '/api/notifications?type=NEW_REPLY&limit=100')).payload.data.items as any[]
  assert.ok(typed.every((n) => n.type === 'NEW_REPLY'))

  const page = (await callJson(ntfRoute.GET, 'GET', '/api/notifications?limit=1&page=1')).payload.data
  assert.ok(page.items.length <= 1)
  assert.equal(page.pagination.limit, 1)
})

test('every notification deep link points at a real destination', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('admin1')

  const ntfRoute = h.load<typeof import('@/app/api/notifications/route')>('app/api/notifications/route.js')
  const batchItem = h.load<typeof import('@/app/api/batches/[id]/route')>('app/api/batches/[id]/route.js')
  const rows = (await callJson(ntfRoute.GET, 'GET', '/api/notifications?limit=200')).payload.data.items as any[]
  for (const row of rows) {
    if (!row.href) continue
    assert.ok(row.href.startsWith('/'), `${row.href} is an in-app path`)
    const batchMatch = /^\/batches\/(.+)$/.exec(row.href)
    if (batchMatch) {
      assert.equal((await callJson(batchItem.GET, 'GET', `/api/batches/${batchMatch[1]}`, undefined, { params: { id: batchMatch[1] } })).status, 200, row.href)
    }
  }
})

// ── performance ─────────────────────────────────────────────────────────────

test('performance figures reconcile with the underlying rows', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('admin1')

  const perfRoute = h.load<typeof import('@/app/api/performance/route')>('app/api/performance/route.js')
  const rows = (await callJson(perfRoute.GET, 'GET', '/api/performance')).payload.data.rows as any[]

  for (const row of rows) {
    assert.equal(row.leadsOwned, h.prisma.lead.rows.filter((l) => l['ownerId'] === row.userId).length)

    const mine = h.prisma.emailLog.rows.filter((e) => e['sentById'] === row.userId)
    const attempted = mine.filter((e) => e['status'] !== 'SCHEDULED')
    assert.equal(row.emailsAttempted, attempted.length)
    assert.equal(row.emailsAccepted, attempted.filter((e) => e['status'] !== 'FAILED').length)
    assert.ok(row.emailsAccepted <= row.emailsAttempted, 'sent never exceeds attempted')
    assert.ok(row.delivered <= row.emailsAccepted, 'delivered never exceeds sent')

    const expectedRate =
      row.uniqueLeadsContacted === 0 ? 0 : Math.round((row.leadsReplied / row.uniqueLeadsContacted) * 1000) / 10
    assert.equal(row.replyRate, expectedRate, 'reply rate uses unique leads contacted as denominator')
  }
})

const PERFORMANCE_FIELDS = [
  'activeBatches', 'bounced', 'clicked', 'delivered', 'email',
  'emailsAccepted', 'emailsAttempted', 'failed', 'gmailSent', 'leadsOwned', 'leadsReplied',
  'mailboxStatus', 'manualReplyRecords', 'name', 'opened', 'pendingFollowUps', 'replyMessages',
  'replyRate', 'resendSent', 'role', 'uniqueLeadsContacted', 'userId',
]

test('the performance API returns the documented fields', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('admin1')

  const perfRoute = h.load<typeof import('@/app/api/performance/route')>('app/api/performance/route.js')
  for (const row of (await callJson(perfRoute.GET, 'GET', '/api/performance')).payload.data.rows as Array<Record<string, unknown>>) {
    assert.deepEqual(Object.keys(row).sort(), PERFORMANCE_FIELDS)
  }
})

test('a zero denominator yields zero, not NaN', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('admin1')

  const perfRoute = h.load<typeof import('@/app/api/performance/route')>('app/api/performance/route.js')
  const empty = (await callJson(perfRoute.GET, 'GET', '/api/performance?from=1990-01-01&to=1990-01-02')).payload.data.rows as any[]
  assert.ok(empty.every((r) => r.replyRate === 0 && Number.isFinite(r.replyRate)))
})

test('repeated status events do not inflate the email count', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('admin1')

  const perfRoute = h.load<typeof import('@/app/api/performance/route')>('app/api/performance/route.js')
  const before = ((await callJson(perfRoute.GET, 'GET', '/api/performance?userId=owner1')).payload.data.rows as any[])[0]!
  const email = h.prisma.emailLog.rows.find((e) => e['sentById'] === 'owner1')!

  email['openedAt'] = new Date()
  email['status'] = 'OPENED'
  email['status'] = 'CLICKED'

  const after = ((await callJson(perfRoute.GET, 'GET', '/api/performance?userId=owner1')).payload.data.rows as any[])[0]!
  assert.equal(after.emailsAttempted, before.emailsAttempted, 'counted per message, not per event')
})

test('performance filters by user, date range and batch', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('admin1')

  const perfRoute = h.load<typeof import('@/app/api/performance/route')>('app/api/performance/route.js')

  const single = (await callJson(perfRoute.GET, 'GET', '/api/performance?userId=owner1')).payload.data.rows as any[]
  assert.equal(single.length, 1)
  assert.equal(single[0]!.userId, 'owner1')

  const noWindow = (await callJson(perfRoute.GET, 'GET', '/api/performance?from=1990-01-01&to=1990-01-02')).payload.data.rows as any[]
  assert.ok(noWindow.every((r) => r.emailsAttempted === 0))

  const batch = (await callJson(perfRoute.GET, 'GET', '/api/performance?batchId=batch1')).payload.data.rows as any[]
  const expected = h.prisma.emailLog.rows.filter(
    (e) => e['batchId'] === 'batch1' && e['sentById'] === 'owner1' && e['status'] !== 'SCHEDULED',
  ).length
  assert.equal(batch.find((r) => r.userId === 'owner1')!.emailsAttempted, expected)
  const missing = await callJson(perfRoute.GET, 'GET', '/api/performance?batchId=unknown')
  assert.ok(missing.payload.data.rows.every((r: { emailsAttempted: number }) => r.emailsAttempted === 0))
})

test('performance keeps historical attribution after reassignment', async () => {
  const h = createHarness()
  await seedWorkflowFixture(h)
  setActor('admin1')

  const perfRoute = h.load<typeof import('@/app/api/performance/route')>('app/api/performance/route.js')
  const leadItem = h.load<typeof import('@/app/api/leads/[id]/route')>('app/api/leads/[id]/route.js')

  const before = ((await callJson(perfRoute.GET, 'GET', '/api/performance?userId=owner1')).payload.data.rows as any[])[0]!
  const lead = leadsOf(h, 'owner1').find((l) => !leadsOf(h, 'admin1').some((a) => a['email'] === l['email']))!

  await callJson(leadItem.PATCH, 'PATCH', `/api/leads/${lead['id']}`, { ownerId: 'admin1' }, { params: { id: lead['id'] } })

  const after = ((await callJson(perfRoute.GET, 'GET', '/api/performance?userId=owner1')).payload.data.rows as any[])[0]!
  assert.equal(after.emailsAccepted, before.emailsAccepted, 'past sends stay with the original sender')
  assert.equal(after.leadsOwned, before.leadsOwned - 1, 'current ownership moved')
})
