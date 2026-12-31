/**
 * Fixes from the code-only performance and correctness audit.
 *
 *   - `/api/emails` returns the list columns only (no message bodies, no
 *     internal tokens) and filters by campaign on the server.
 *   - `/api/followups/automated` can no longer have its upcoming steps pushed out
 *     by sent history, and returns the skipped/failed steps its filters offer.
 *   - Address → workspace lookups use the indexed `normalizedEmail`, a batched
 *     form gives identical answers, and a bounce flags every lead with the
 *     address rather than the first one found.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { NextRequest } from 'next/server'

import { createHarness, type Harness } from './helpers/service-harness'

function forgeAuth(userId: () => string) {
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath, filename: authPath, loaded: true,
    exports: {
      withAuth: (handler: (req: NextRequest, ctx: { userId: string; workspaceId: string }) => Promise<Response>) =>
        (req: NextRequest) => handler(req, { userId: userId(), workspaceId: 'forged' }),
    },
  } as NodeJS.Module
}

async function workspace(h: Harness) {
  await h.prisma.workspace.create({ data: { id: 'ws1', name: 'W', timezone: 'UTC', emailProvider: 'auto' } })
  await h.prisma.brand.create({ data: { id: 'brand1', workspaceId: 'ws1', name: 'B', slug: 'b', status: 'ACTIVE' } })
  await h.prisma.user.create({ data: { id: 'admin1', name: 'Admin', email: 'admin@example.invalid', role: 'ADMIN', workspaceId: 'ws1' } })
  await h.prisma.lead.create({ data: { id: 'lead1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'admin1', firstName: 'L', lastName: 'D', email: 'lea@example.invalid', normalizedEmail: 'lea@example.invalid', company: 'A' } })
}

// ── /api/emails ─────────────────────────────────────────────────────────────

test('the email list omits message bodies and internal tokens', async () => {
  const h = createHarness()
  await workspace(h)
  await h.prisma.emailLog.create({ data: {
    id: 'e1', workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1', sentById: 'admin1', ownerId: 'admin1',
    to: 'lea@example.invalid', subject: 'Hello', body: 'A very long rendered message body', status: 'SENT',
    unsubscribeToken: 'unsub-secret', replyToken: 'aaaaaaaaaaaaaaaa', rfcMessageId: 'x@app.invalid', idempotencyKey: 'k1',
  } })
  forgeAuth(() => 'admin1')
  const route = h.load<typeof import('../../app/api/emails/route')>('app/api/emails/route.js')
  const res = await route.GET(new NextRequest('http://localhost/api/emails'))
  const item = (await res.json()).data.items[0]

  assert.equal(item.id, 'e1')
  assert.equal(item.subject, 'Hello')
  assert.equal(item.status, 'SENT')
  for (const hidden of ['body', 'unsubscribeToken', 'replyToken', 'rfcMessageId', 'idempotencyKey']) {
    assert.equal(item[hidden], undefined, `${hidden} must not be sent to the browser in a list`)
  }
})

test('the email list filters by campaign on the server', async () => {
  const h = createHarness()
  await workspace(h)
  for (const [id, campaignId] of [['e1', 'c1'], ['e2', 'c2'], ['e3', null], ['e4', 'c1']] as const) {
    await h.prisma.emailLog.create({ data: {
      id, workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1', sentById: 'admin1', ownerId: 'admin1',
      to: 'x', subject: 's', body: 'b', status: 'SENT', campaignId,
    } })
  }
  forgeAuth(() => 'admin1')
  const route = h.load<typeof import('../../app/api/emails/route')>('app/api/emails/route.js')
  const ids = async (q: string) =>
    ((await (await route.GET(new NextRequest(`http://localhost/api/emails${q}`))).json()).data.items as Array<{ id: string }>)
      .map((e) => e.id).sort()
  assert.deepEqual(await ids('?campaignId=c1'), ['e1', 'e4'])
  assert.deepEqual(await ids(''), ['e1', 'e2', 'e3', 'e4'])
})

// ── /api/followups/automated ────────────────────────────────────────────────

test('upcoming steps are returned even when sent history exceeds the cap', async () => {
  const h = createHarness()
  await workspace(h)
  await h.prisma.outreachBatch.create({ data: { id: 'b1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'admin1', createdById: 'admin1', name: 'Batch', state: 'SENDING' } })
  await h.prisma.batchRecipient.create({ data: { id: 'r1', batchId: 'b1', brandId: 'brand1', leadId: 'lead1', leadName: 'L D', leadEmail: 'lea@example.invalid', leadCompany: 'A' } })
  // The fake ignores `orderBy` and returns rows in insertion order, so the
  // skipped/failed rows go in first to land inside the history cap.
  await h.prisma.batchRecipientStep.create({ data: { id: 'skipped', recipientId: 'r1-s', stepNumber: 1, brandId: 'brand1', state: 'SKIPPED' } })
  await h.prisma.batchRecipientStep.create({ data: { id: 'failed', recipientId: 'r1-f', stepNumber: 1, brandId: 'brand1', state: 'FAILED' } })
  // Then 205 sent steps ahead of the one upcoming step — the shape that used to
  // push upcoming work past the 200-row cap of the single combined query.
  for (let i = 0; i < 205; i++) {
    await h.prisma.batchRecipientStep.create({ data: { id: `sent${i}`, recipientId: `r1-${i}`, stepNumber: 1, brandId: 'brand1', state: 'SENT', dueAt: new Date(2026, 0, 1) } })
  }
  await h.prisma.batchRecipientStep.create({ data: { id: 'upcoming', recipientId: 'r1', stepNumber: 2, brandId: 'brand1', state: 'PENDING', dueAt: new Date(2030, 0, 1) } })

  // The fake does not resolve the nested recipient/batch include, so attach
  // the shape the route reads directly to each row.
  const batch = { id: 'b1', name: 'Batch', state: 'SENDING', ownerId: 'admin1', senderAccount: null, steps: [] }
  for (const row of h.prisma.batchRecipientStep.rows) {
    // The workspace filter joins through recipientId before shaping the include.
    const id = String(row['recipientId'])
    const leadId = id === 'r1' ? 'lead1' : 'lead-' + id
    if (id !== 'r1') {
      await h.prisma.batchRecipient.create({ data: { id, batchId: 'b1', brandId: 'brand1', leadId } })
    }
    row['recipient'] = { leadId, leadName: 'L D', leadEmail: 'lea@example.invalid', leadCompany: 'A', batch }
  }

  const route = h.load<typeof import('../../app/api/followups/automated/route')>('app/api/followups/automated/route.js')
  const serverRoute = path.resolve(__dirname, '../../lib/server/route.js')
  delete require.cache[serverRoute]
  require.cache[serverRoute] = {
    id: serverRoute, filename: serverRoute, loaded: true,
    exports: {
      ...(require(serverRoute) as object),
      withActor: (handler: (req: NextRequest, actor: unknown) => Promise<Response>) => (req: NextRequest) =>
        handler(req, { userId: 'admin1', workspaceId: 'ws1', role: 'ADMIN', isAdmin: true, email: 'admin@example.invalid', name: 'Admin' }),
    },
  } as NodeJS.Module
  delete require.cache[path.resolve(__dirname, '../../app/api/followups/automated/route.js')]
  const fresh = h.load<typeof route>('app/api/followups/automated/route.js')

  const res = await fresh.GET(new NextRequest('http://localhost/api/followups/automated'))
  const items = (await res.json()).data.items as Array<{ id: string; state: string }>
  assert.ok(items.some((s) => s.id === 'upcoming'), 'the upcoming step was crowded out by sent history')
  assert.equal(items[0]!.id, 'upcoming', 'upcoming work is listed first')
  assert.ok(items.some((s) => s.state === 'SKIPPED'), 'the Skipped filter would always be empty')
  assert.ok(items.some((s) => s.state === 'FAILED'), 'the Failed filter would always be empty')
  assert.ok(items.filter((s) => s.state !== 'PENDING').length === 200, 'history keeps its own cap')
})

// ── address → workspace ─────────────────────────────────────────────────────

async function tenants(h: Harness) {
  for (const ws of ['wsA', 'wsB']) {
    await h.prisma.workspace.create({ data: { id: ws, name: ws, timezone: 'UTC', emailProvider: 'auto' } })
  }
  const lead = (id: string, ws: string, owner: string, email: string) => h.prisma.lead.create({ data: {
    id, workspaceId: ws, brandId: `brand-${ws}`, ownerId: owner, firstName: 'L', lastName: id,
    email, normalizedEmail: email.trim().toLowerCase(), company: 'A', emailStatus: 'ok',
  } })
  await lead('a1', 'wsA', 'u1', 'Shared@Example.invalid')
  await lead('a2', 'wsA', 'u2', 'shared@example.invalid')   // same address, another owner
  await lead('b1', 'wsB', 'u3', 'shared@example.invalid')
  await lead('a3', 'wsA', 'u1', 'solo@example.invalid')
}

test('the batched address lookup gives the same answer as the single one', async () => {
  const h = createHarness()
  await tenants(h)
  const s = h.load<typeof import('@/lib/email/suppression')>('lib/email/suppression.js')
  const addresses = ['SHARED@example.invalid', 'solo@example.invalid', 'nobody@example.invalid', ' Solo@Example.invalid ']
  const batched = await s.resolveWorkspacesForEmails(addresses)
  for (const address of addresses) {
    assert.deepEqual([...batched.get(address)!].sort(), [...await s.resolveWorkspacesForEmail(address)].sort(), address)
  }
  assert.deepEqual([...batched.get('SHARED@example.invalid')!].sort(), ['wsA', 'wsB'])
  assert.deepEqual(batched.get('nobody@example.invalid'), [])
})

test('a bounce flags every lead with the address in that workspace, and only there', async () => {
  const h = createHarness()
  await tenants(h)
  const s = h.load<typeof import('@/lib/email/suppression')>('lib/email/suppression.js')
  const result = await s.suppressAddress(' SHARED@example.invalid', 'bounce', 'wsA')

  assert.equal(result.leadUpdated, true)
  const status = (id: string) => h.prisma.lead.rows.find((l) => l['id'] === id)!['emailStatus']
  assert.equal(status('a1'), 'bounced')
  assert.equal(status('a2'), 'bounced', 'the second lead with this address was left unflagged')
  assert.equal(status('b1'), 'ok', 'another workspace’s lead must not change')
  assert.equal(status('a3'), 'ok')
  assert.equal(h.prisma.emailSuppression.rows[0]!['email'], 'shared@example.invalid')
})
