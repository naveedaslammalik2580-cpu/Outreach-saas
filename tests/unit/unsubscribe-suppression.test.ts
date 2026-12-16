/**
 * Unsubscribe is a workspace-wide full stop, and the suppression check on
 * the send path fails closed.
 *
 *   - Unsubscribing one lead suppresses the address for the whole
 *     workspace, flags every matching lead (any owner, any brand), stops
 *     pending sequence steps, pending/claimed send work, follow-ups and
 *     pending campaign enrolments, and notifies the affected owners and
 *     admins — once, however many times it is called.
 *   - Another workspace's lead with the same address is untouched.
 *   - An outreach send with no workspace, or whose suppression check hits
 *     a database error, is refused instead of sent unchecked.
 */
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { NextRequest } from 'next/server'

import { createHarness, type Harness } from './helpers/service-harness'

const BUILD = path.resolve(__dirname, '..', '..')
const env = process.env as Record<string, string | undefined>

beforeEach(() => {
  env.EMAIL_DELIVERY_ENABLED = 'true'
  env.BREVO_API_KEY = 'test-brevo-key'
  env.RESEND_API_KEY = 'test-resend-key'
})

async function seed(h: Harness) {
  for (const ws of ['ws1', 'ws2']) {
    await h.prisma.workspace.create({ data: { id: ws, name: ws, timezone: 'UTC', emailProvider: 'auto' } })
  }
  await h.prisma.brand.create({ data: { id: 'brand1', workspaceId: 'ws1', name: 'B1', slug: 'b1', status: 'ACTIVE' } })
  await h.prisma.brand.create({ data: { id: 'brand2', workspaceId: 'ws1', name: 'B2', slug: 'b2', status: 'ACTIVE' } })
  await h.prisma.brand.create({ data: { id: 'brand3', workspaceId: 'ws2', name: 'B3', slug: 'b3', status: 'ACTIVE' } })
  await h.prisma.user.create({ data: { id: 'owner1', name: 'Owner One', email: 'owner1@example.invalid', role: 'USER', workspaceId: 'ws1' } })
  await h.prisma.user.create({ data: { id: 'owner2', name: 'Owner Two', email: 'owner2@example.invalid', role: 'USER', workspaceId: 'ws1' } })
  await h.prisma.user.create({ data: { id: 'admin1', name: 'Admin', email: 'admin@example.invalid', role: 'ADMIN', workspaceId: 'ws1' } })
  await h.prisma.user.create({ data: { id: 'owner3', name: 'Owner Three', email: 'owner3@example.invalid', role: 'USER', workspaceId: 'ws2' } })

  const lead = (id: string, workspaceId: string, brandId: string, ownerId: string, email: string) =>
    h.prisma.lead.create({
      data: {
        id, workspaceId, brandId, ownerId,
        firstName: 'L', lastName: id, email,
        normalizedEmail: email.trim().toLowerCase(), company: 'A',
      },
    })
  // The same address under two owners/brands in ws1, and in another workspace.
  await lead('lead1', 'ws1', 'brand1', 'owner1', 'Shared@Example.invalid')
  await lead('lead2', 'ws1', 'brand2', 'owner2', 'shared@example.invalid')
  await lead('lead3', 'ws2', 'brand3', 'owner3', 'shared@example.invalid')
  await lead('lead4', 'ws1', 'brand1', 'owner1', 'other@example.invalid')

  await h.prisma.outreachBatch.create({ data: { id: 'batch1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', createdById: 'owner1', name: 'Batch 1', state: 'SENDING' } })
  await h.prisma.outreachBatch.create({ data: { id: 'batch2', workspaceId: 'ws1', brandId: 'brand2', ownerId: 'owner2', createdById: 'owner2', name: 'Batch 2', state: 'SENDING' } })
  await h.prisma.batchRecipient.create({ data: { id: 'recipient1', batchId: 'batch1', brandId: 'brand1', leadId: 'lead1', leadName: 'L lead1', leadEmail: 'shared@example.invalid', leadCompany: 'A' } })
  await h.prisma.batchRecipient.create({ data: { id: 'recipient2', batchId: 'batch2', brandId: 'brand2', leadId: 'lead2', leadName: 'L lead2', leadEmail: 'shared@example.invalid', leadCompany: 'A' } })
  await h.prisma.batchRecipientStep.create({ data: { id: 'step-sent', recipientId: 'recipient1', stepNumber: 1, brandId: 'brand1', state: 'SENT' } })
  await h.prisma.batchRecipientStep.create({ data: { id: 'step1', recipientId: 'recipient1', stepNumber: 2, brandId: 'brand1', state: 'PENDING' } })
  await h.prisma.batchRecipientStep.create({ data: { id: 'step2', recipientId: 'recipient2', stepNumber: 1, brandId: 'brand2', state: 'PENDING' } })

  const work = (id: string, workspaceId: string, brandId: string, ownerId: string, leadId: string, state: string) =>
    h.prisma.sendWorkItem.create({
      data: {
        id, workspaceId, brandId, ownerId, leadId, subject: 's', body: 'b', state,
        claimedBy: state === 'CLAIMED' ? 'worker-1' : null,
        leaseExpiresAt: state === 'CLAIMED' ? new Date(Date.now() + 60_000) : null,
      },
    })
  await work('work-pending', 'ws1', 'brand1', 'owner1', 'lead1', 'PENDING')
  await work('work-claimed', 'ws1', 'brand2', 'owner2', 'lead2', 'CLAIMED')
  await work('work-sent', 'ws1', 'brand1', 'owner1', 'lead1', 'SUCCEEDED')
  await work('work-other-ws', 'ws2', 'brand3', 'owner3', 'lead3', 'PENDING')

  await h.prisma.followUp.create({ data: { id: 'follow1', leadId: 'lead1', brandId: 'brand1', userId: 'owner1', scheduledAt: new Date(), done: false } })
  await h.prisma.followUp.create({ data: { id: 'follow2', leadId: 'lead2', brandId: 'brand2', userId: 'owner2', scheduledAt: new Date(), done: false } })
  await h.prisma.followUp.create({ data: { id: 'follow3', leadId: 'lead3', brandId: 'brand3', userId: 'owner3', scheduledAt: new Date(), done: false } })

  await h.prisma.campaignLead.create({ data: { id: 'enrol1', campaignId: 'campaign1', brandId: 'brand1', leadId: 'lead1', status: 'PENDING' } })
  await h.prisma.campaignLead.create({ data: { id: 'enrol2', campaignId: 'campaign2', brandId: 'brand2', leadId: 'lead2', status: 'PENDING' } })
  await h.prisma.campaignLead.create({ data: { id: 'enrol-sent', campaignId: 'campaign3', brandId: 'brand1', leadId: 'lead1', status: 'SENT' } })
  await h.prisma.campaignLead.create({ data: { id: 'enrol-other-ws', campaignId: 'campaign4', brandId: 'brand3', leadId: 'lead3', status: 'PENDING' } })
}

const row = (rows: Array<Record<string, unknown>>, id: string) => rows.find((r) => r['id'] === id)!

test('unsubscribe suppresses the address workspace-wide and stops all pending work', async () => {
  const h = createHarness()
  await seed(h)
  const { unsubscribeLead } = h.load<typeof import('@/lib/db/leads')>('lib/db/leads.js')

  const lead = await unsubscribeLead('lead1')
  assert.equal(lead?.id, 'lead1')
  assert.equal(lead?.unsubscribed, true)

  // One workspace suppression row, keyed by the normalised address.
  assert.equal(h.prisma.emailSuppression.rows.length, 1)
  const suppression = h.prisma.emailSuppression.rows[0]!
  assert.equal(suppression['workspaceId'], 'ws1')
  assert.equal(suppression['email'], 'shared@example.invalid')
  assert.equal(suppression['reason'], 'unsubscribe')
  assert.equal(suppression['sourceBrandId'], 'brand1')

  // Every matching lead in ws1 is flagged; the other workspace and other
  // addresses are not.
  assert.equal(row(h.prisma.lead.rows, 'lead1')['unsubscribed'], true)
  assert.equal(row(h.prisma.lead.rows, 'lead2')['unsubscribed'], true, 'same address under another owner/brand must be flagged')
  assert.ok(row(h.prisma.lead.rows, 'lead2')['unsubscribedAt'])
  assert.equal(row(h.prisma.lead.rows, 'lead3')['unsubscribed'], false, 'another workspace must not be touched')
  assert.equal(row(h.prisma.lead.rows, 'lead4')['unsubscribed'], false)

  // Pending steps skipped, sent history untouched, batches settled.
  assert.equal(row(h.prisma.batchRecipientStep.rows, 'step1')['state'], 'SKIPPED')
  assert.equal(row(h.prisma.batchRecipientStep.rows, 'step1')['stopReason'], 'LEAD_UNSUBSCRIBED')
  assert.equal(row(h.prisma.batchRecipientStep.rows, 'step2')['state'], 'SKIPPED')
  assert.equal(row(h.prisma.batchRecipientStep.rows, 'step-sent')['state'], 'SENT')
  assert.equal(row(h.prisma.outreachBatch.rows, 'batch1')['state'], 'COMPLETED')
  assert.equal(row(h.prisma.outreachBatch.rows, 'batch2')['state'], 'COMPLETED')

  // Pending and claimed send work cancelled; accepted work and the other
  // workspace's work are not.
  assert.equal(row(h.prisma.sendWorkItem.rows, 'work-pending')['state'], 'CANCELLED')
  assert.equal(row(h.prisma.sendWorkItem.rows, 'work-claimed')['state'], 'CANCELLED')
  assert.equal(row(h.prisma.sendWorkItem.rows, 'work-claimed')['claimedBy'], null)
  assert.equal(row(h.prisma.sendWorkItem.rows, 'work-sent')['state'], 'SUCCEEDED')
  assert.equal(row(h.prisma.sendWorkItem.rows, 'work-other-ws')['state'], 'PENDING')

  // Follow-ups closed and pending campaign enrolments marked.
  assert.equal(row(h.prisma.followUp.rows, 'follow1')['done'], true)
  assert.equal(row(h.prisma.followUp.rows, 'follow2')['done'], true)
  assert.equal(row(h.prisma.followUp.rows, 'follow3')['done'], false)
  assert.equal(row(h.prisma.campaignLead.rows, 'enrol1')['status'], 'UNSUBSCRIBED')
  assert.equal(row(h.prisma.campaignLead.rows, 'enrol2')['status'], 'UNSUBSCRIBED')
  assert.equal(row(h.prisma.campaignLead.rows, 'enrol-sent')['status'], 'SENT')
  assert.equal(row(h.prisma.campaignLead.rows, 'enrol-other-ws')['status'], 'PENDING')

  // Both affected owners and the admin are notified; nobody else.
  const notices = h.prisma.notification.rows.filter((n) => n['type'] === 'LEAD_UNSUBSCRIBED')
  assert.deepEqual(notices.map((n) => n['userId']).sort(), ['admin1', 'owner1', 'owner2'])

  // A repeat unsubscribe is a no-op: no second suppression, no second
  // round of notifications, original unsubscribe time kept.
  const firstAt = row(h.prisma.lead.rows, 'lead1')['unsubscribedAt']
  const again = await unsubscribeLead('lead2')
  assert.equal(again?.unsubscribed, true)
  assert.equal(h.prisma.emailSuppression.rows.length, 1)
  assert.equal(
    h.prisma.notification.rows.filter((n) => n['type'] === 'LEAD_UNSUBSCRIBED').length,
    3,
    'a repeat unsubscribe must not notify again',
  )
  assert.equal(row(h.prisma.lead.rows, 'lead1')['unsubscribedAt'], firstAt)
})

test('unsubscribing an unknown lead returns null and writes nothing', async () => {
  const h = createHarness()
  await seed(h)
  const { unsubscribeLead } = h.load<typeof import('@/lib/db/leads')>('lib/db/leads.js')
  assert.equal(await unsubscribeLead('no-such-lead'), null)
  assert.equal(h.prisma.emailSuppression.rows.length, 0)
  assert.equal(h.prisma.notification.rows.length, 0)
})

test('one-click POST unsubscribes workspace-wide and a repeat is still 200', async () => {
  const h = createHarness()
  await seed(h)
  await h.prisma.emailLog.create({
    data: {
      id: 'log1', workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1',
      sentById: 'owner1', ownerId: 'owner1', to: 'shared@example.invalid',
      subject: 's', body: 'b', status: 'SENT', unsubscribeToken: 'token-1',
    },
  })
  const route = h.load<typeof import('../../app/api/unsubscribe/route')>('app/api/unsubscribe/route.js')
  const post = () => route.POST(new NextRequest('http://localhost/api/unsubscribe?token=token-1', { method: 'POST' }))

  assert.equal((await post()).status, 200)
  assert.equal(h.prisma.emailSuppression.rows.length, 1)
  assert.equal(row(h.prisma.lead.rows, 'lead2')['unsubscribed'], true)
  assert.equal((await post()).status, 200, 'idempotent: the provider may retry')
  assert.equal(h.prisma.emailSuppression.rows.length, 1)
})

// ── suppression check fails closed ──────────────────────────────────────────

function sendRig() {
  const h = createHarness()
  const calls: string[] = []
  const stub = (rel: string, exports: object) => {
    const file = path.join(BUILD, rel)
    require.cache[file] = { id: file, filename: file, loaded: true, exports } as NodeJS.Module
  }
  stub('lib/email/providers/brevo.js', {
    sendViaBrevo: async () => { calls.push('brevo'); return { success: true, providerMessageId: 'b-1' } },
  })
  stub('lib/email/providers/resend.js', {
    sendViaResend: async () => { calls.push('resend'); return { success: true, providerMessageId: 'r-1' } },
  })
  stub('lib/email/validateEmail.js', { validateEmail: async () => ({ valid: true }) })
  delete require.cache[path.join(BUILD, 'lib/email/sendEmail.js')]
  const mod = h.load<typeof import('@/lib/email/sendEmail')>('lib/email/sendEmail.js')
  return { h, calls, send: mod.sendEmail }
}

const message = {
  to: 'lead@example.invalid', from: 'Me <me@example.invalid>',
  subject: 's', html: '<p>h</p>', text: 't', workspaceId: 'ws1',
}

test('a suppressed address is not sent to', async () => {
  const r = sendRig()
  await r.h.prisma.emailSuppression.create({
    data: { workspaceId: 'ws1', email: 'lead@example.invalid', reason: 'unsubscribe' },
  })
  const out = await r.send(message)
  assert.equal(out.success, false)
  assert.equal(out.error, 'suppressed')
  assert.deepEqual(r.calls, [])
})

test('a database error checking suppression refuses the send', async () => {
  const r = sendRig()
  const model = r.h.prisma.emailSuppression as unknown as { findUnique: () => Promise<never> }
  model.findUnique = async () => { throw new Error('database unavailable') }
  const out = await r.send(message)
  assert.equal(out.success, false)
  assert.equal(out.error, 'suppression_check_failed')
  assert.deepEqual(r.calls, [], 'no provider may be called when suppression cannot be verified')
})

test('an outreach send without a workspace is refused', async () => {
  const r = sendRig()
  const out = await r.send({ ...message, workspaceId: undefined as unknown as string })
  assert.equal(out.success, false)
  assert.equal(out.error, 'missing_workspace_context')
  assert.deepEqual(r.calls, [])

  const blank = await r.send({ ...message, workspaceId: '  ' })
  assert.equal(blank.success, false)
  assert.equal(blank.error, 'missing_workspace_context')
  assert.deepEqual(r.calls, [])
})

test('an unsuppressed address with a workspace still sends', async () => {
  const r = sendRig()
  const out = await r.send(message)
  assert.equal(out.success, true)
  assert.deepEqual(r.calls, ['brevo'])
})
