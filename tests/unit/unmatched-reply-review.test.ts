/**
 * Who may see unmatched inbound mail, and who may not.
 *
 * `UnprocessedInboundEmail` has no `workspaceId` — a row lands there precisely
 * because nothing identified the conversation — so this queue cannot be filtered
 * by the reader's workspace the way every other collection is. Visibility is
 * instead decided by asking whether the *sender* is a lead, and in whose
 * workspace, under two rules:
 *
 *   - the address must resolve to **exactly one** workspace, and it must be the
 *     reader's own;
 *   - anything ambiguous or unclaimed is shown to nobody.
 *
 * The ambiguity rule is the one that matters. This codebase deliberately allows
 * the same address to be a lead in more than one workspace, so "show it to the
 * admin whose workspace has this lead" would show one tenant another tenant's
 * correspondence the moment both know the sender. These tests exist mainly to
 * stop that rule being relaxed later.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { Role } from '@prisma/client'

import { createHarness, type Harness } from './helpers/service-harness'

type ListRoute = typeof import('../../app/api/admin/unmatched-replies/route')
type ItemRoute = typeof import('../../app/api/admin/unmatched-replies/[id]/route')

let actorId = 'adminA'

function installAuth() {
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath, filename: authPath, loaded: true,
    exports: {
      withAuth:
        (handler: (req: NextRequest, ctx: { userId: string; workspaceId: string }) => Promise<Response>) =>
          (req: NextRequest) => handler(req, { userId: actorId, workspaceId: 'forged' }),
    },
  } as NodeJS.Module
}

/**
 * Two workspaces. `sole@a.invalid` is a lead of A only; `shared@x.invalid` is a
 * lead of both; `stranger@nowhere.invalid` is a lead of neither.
 */
async function setup(): Promise<Harness> {
  const h = createHarness()
  for (const ws of ['wsA', 'wsB']) {
    await h.prisma.workspace.create({ data: { id: ws, name: ws, timezone: 'UTC', emailProvider: 'auto' } })
    await h.prisma.brand.create({ data: { id: `brand-${ws}`, workspaceId: ws, name: ws, slug: ws.toLowerCase() } })
  }
  await h.prisma.user.create({ data: { id: 'adminA', name: 'Admin A', email: 'admin-a@example.invalid', role: Role.ADMIN, workspaceId: 'wsA' } })
  await h.prisma.user.create({ data: { id: 'adminB', name: 'Admin B', email: 'admin-b@example.invalid', role: Role.ADMIN, workspaceId: 'wsB' } })
  await h.prisma.user.create({ data: { id: 'memberA', name: 'Member A', email: 'member-a@example.invalid', role: Role.USER, workspaceId: 'wsA' } })

  const lead = async (id: string, ws: string, owner: string, email: string) =>
    h.prisma.lead.create({ data: {
      id, workspaceId: ws, brandId: `brand-${ws}`, ownerId: owner,
      firstName: 'L', lastName: id, email, normalizedEmail: email, company: 'Acme',
    } })
  await lead('lead-sole', 'wsA', 'memberA', 'sole@a.invalid')
  await lead('lead-shared-a', 'wsA', 'memberA', 'shared@x.invalid')
  await lead('lead-shared-b', 'wsB', 'adminB', 'shared@x.invalid')

  const unmatched = async (id: string, from: string, reason = 'no-matching-message') =>
    h.prisma.unprocessedInboundEmail.create({ data: {
      id, provider: 'resend-inbound', providerInboundId: id, eventId: id,
      fromEmail: from, toAddresses: ['replies@inbound.invalid'],
      subject: `Subject ${id}`, bodyText: `Body of ${id}`, bodyHtml: `<b>Body of ${id}</b>`,
      reason, rawPayload: {}, receivedAt: new Date(),
    } })
  await unmatched('u-sole', 'sole@a.invalid')
  await unmatched('u-shared', 'shared@x.invalid')
  await unmatched('u-stranger', 'stranger@nowhere.invalid', 'no-threading-headers')

  installAuth()
  return h
}

const list = async (h: Harness, who: string, query = '') => {
  actorId = who
  const route = h.load<ListRoute>('app/api/admin/unmatched-replies/route.js')
  const res = await route.GET(new NextRequest('http://localhost/api/admin/unmatched-replies' + query))
  const body = await res.json().catch(() => null)
  return { status: res.status, ids: (body?.data?.items ?? []).map((r: { id: string }) => r.id).sort(), body }
}

const mark = async (h: Harness, who: string, id: string) => {
  actorId = who
  const route = h.load<ItemRoute>('app/api/admin/unmatched-replies/[id]/route.js')
  const res = await route.PATCH(new NextRequest('http://localhost/x', { method: 'PATCH' }), { params: Promise.resolve({ id }) })
  return res.status
}

// ── the boundary ────────────────────────────────────────────────────────────

test('an admin sees only mail whose sender is unambiguously their own lead', async () => {
  const h = await setup()
  assert.deepEqual((await list(h, 'adminA')).ids, ['u-sole'])
})

test('mail from an address two workspaces both know is shown to neither', async () => {
  const h = await setup()
  // The whole point. `shared@x.invalid` is a lead of A *and* B; showing it to
  // either admin would disclose a third party's mail to someone with no claim.
  assert.ok(!(await list(h, 'adminA')).ids.includes('u-shared'))
  assert.ok(!(await list(h, 'adminB')).ids.includes('u-shared'))
})

test('mail from an address nobody knows is shown to nobody', async () => {
  const h = await setup()
  // There is no system-level admin in this role model, so these stay retained
  // in the table and invisible in the UI rather than being shown to a
  // workspace admin who has no relationship to the sender.
  for (const who of ['adminA', 'adminB']) {
    assert.ok(!(await list(h, who)).ids.includes('u-stranger'))
  }
})

test('the other workspace’s admin sees none of workspace A’s mail', async () => {
  const h = await setup()
  assert.deepEqual((await list(h, 'adminB')).ids, [])
})

test('a member is refused outright', async () => {
  const h = await setup()
  // 403, not 404: reviewing inbound mail is an operation no member may perform,
  // so refusing it reveals nothing about what exists.
  const res = await list(h, 'memberA')
  assert.equal(res.status, 403)
})

// ── the HTML body never leaves the server ───────────────────────────────────

test('the stored HTML part is never returned to the browser', async () => {
  const h = await setup()
  const res = await list(h, 'adminA')
  const row = res.body.data.items[0]
  assert.equal(row.bodyText, 'Body of u-sole')
  assert.equal(row.bodyHtml, undefined, 'the HTML part must not be serialised to the client')
  assert.equal(row.rawPayload, undefined, 'the raw payload must not be serialised to the client')
  assert.equal(row.toAddresses, undefined)
})

// ── marking reviewed ────────────────────────────────────────────────────────

test('an admin can mark their own visible message reviewed', async () => {
  const h = await setup()
  assert.equal(await mark(h, 'adminA', 'u-sole'), 200)

  const row = h.prisma.unprocessedInboundEmail.rows.find((r) => r['id'] === 'u-sole')!
  assert.equal(row['reviewed'], true)
  assert.ok(row['reviewedAt'])
  assert.equal(row['reviewedById'], 'adminA')
})

test('marking does not attribute the message or touch any lead', async () => {
  const h = await setup()
  await mark(h, 'adminA', 'u-sole')
  assert.equal(h.prisma.leadReply.rows.length, 0, 'reviewing created a reply')
  assert.ok(!h.prisma.lead.rows.some((l) => l['repliedAt']), 'reviewing modified a lead')
  assert.equal(h.prisma.notification.rows.length, 0, 'reviewing raised a notification')
})

test('an admin cannot mark a message they may not see', async () => {
  const h = await setup()
  // 404, not 403: the response must not confirm that the row exists.
  assert.equal(await mark(h, 'adminB', 'u-sole'), 404)
  assert.equal(await mark(h, 'adminA', 'u-shared'), 404, 'ambiguous mail must not be markable either')
  assert.equal(await mark(h, 'adminA', 'u-stranger'), 404)
  assert.equal(await mark(h, 'adminA', 'does-not-exist'), 404)

  assert.equal(h.prisma.unprocessedInboundEmail.rows.find((r) => r['id'] === 'u-sole')!['reviewed'], false)
})

test('a member cannot mark anything reviewed', async () => {
  const h = await setup()
  assert.equal(await mark(h, 'memberA', 'u-sole'), 403)
})

test('re-marking keeps the original reviewer and time', async () => {
  const h = await setup()
  await mark(h, 'adminA', 'u-sole')
  const first = h.prisma.unprocessedInboundEmail.rows.find((r) => r['id'] === 'u-sole')!['reviewedAt']

  await mark(h, 'adminA', 'u-sole')
  const row = h.prisma.unprocessedInboundEmail.rows.find((r) => r['id'] === 'u-sole')!
  assert.equal(row['reviewedAt']?.toString(), first?.toString(), 'the original review time was overwritten')
  assert.equal(row['reviewedById'], 'adminA')
})

// ── listing behaviour ───────────────────────────────────────────────────────

test('reviewed rows are hidden by default and returned on request', async () => {
  const h = await setup()
  await mark(h, 'adminA', 'u-sole')
  assert.deepEqual((await list(h, 'adminA')).ids, [], 'reviewed mail should drop out of the default view')
  assert.deepEqual((await list(h, 'adminA', '?includeReviewed=true')).ids, ['u-sole'])
})
