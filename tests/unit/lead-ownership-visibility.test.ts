/**
 * Who can see which leads, across two workspaces.
 *
 * The reported gap was presentational — an admin could not tell whose lead was
 * whose — but the fix adds an owner column to a list, and a column is only
 * trustworthy if the rows behind it were already scoped correctly. These tests
 * drive the **real lead routes** so the boundary is checked where it is actually
 * enforced, not where it is displayed.
 *
 * The matrix, exactly as specified:
 *
 *   Workspace A: Admin A, User A1, User A2
 *   Workspace B: Admin B, User B1
 *
 *   - Admin A sees A1's and A2's leads, and none of workspace B's
 *   - A1 sees only A1's, A2 sees only A2's, B1 sees only B1's
 *   - a member asking for another member's lead by id is refused
 *   - a member cannot widen their own scope through a query parameter
 *
 * On the refusal status: this project answers **404** rather than 403 for a
 * record the caller may not see, so that the response cannot be used to confirm
 * that a colleague's lead exists. That convention is asserted here rather than
 * assumed.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { Role } from '@prisma/client'

import { createHarness, type Harness } from './helpers/service-harness'

type LeadsRoute = typeof import('../../app/api/leads/route')
type LeadItemRoute = typeof import('../../app/api/leads/[id]/route')

/** Who the forged `withAuth` reports. The workspace it claims is deliberately wrong. */
let actorId = 'a1'

function installAuth() {
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath, filename: authPath, loaded: true,
    exports: {
      withAuth:
        (handler: (req: NextRequest, ctx: { userId: string; workspaceId: string }) => Promise<Response>) =>
          (req: NextRequest) => handler(req, { userId: actorId, workspaceId: 'forged-workspace' }),
    },
  } as NodeJS.Module
}

async function setup(): Promise<Harness> {
  const h = createHarness()
  const mk = async (id: string, name: string, role: Role, workspaceId: string) => {
    await h.prisma.user.create({
      data: { id, name, email: `${id}@example.invalid`, role, workspaceId },
    })
  }
  for (const ws of ['wsA', 'wsB']) {
    await h.prisma.workspace.create({ data: { id: ws, name: ws, timezone: 'UTC', emailProvider: 'auto' } })
    await h.prisma.brand.create({ data: { id: `brand-${ws}`, workspaceId: ws, name: ws, slug: ws.toLowerCase() } })
  }
  await mk('adminA', 'Admin A', Role.ADMIN, 'wsA')
  await mk('a1', 'User A1', Role.USER, 'wsA')
  await mk('a2', 'User A2', Role.USER, 'wsA')
  await mk('adminB', 'Admin B', Role.ADMIN, 'wsB')
  await mk('b1', 'User B1', Role.USER, 'wsB')

  for (const [userId, ws] of [['a1', 'wsA'], ['a2', 'wsA'], ['b1', 'wsB']] as const) {
    await h.prisma.brandMembership.create({ data: { workspaceId: ws, userId, brandId: `brand-${ws}` } })
    await h.prisma.lead.create({
      data: {
        id: `lead-${userId}`, workspaceId: ws, brandId: `brand-${ws}`, ownerId: userId,
        firstName: 'Lead', lastName: userId, email: `${userId}.lead@example.invalid`,
        normalizedEmail: `${userId}.lead@example.invalid`, company: 'Acme',
      },
    })
  }
  installAuth()
  return h
}

const listAs = async (h: Harness, who: string, query = '') => {
  actorId = who
  const route = h.load<LeadsRoute>('app/api/leads/route.js')
  const res = await route.GET(new NextRequest('http://localhost/api/leads' + query))
  assert.equal(res.status, 200, `${who} could not list leads`)
  const body = await res.json()
  return (body.data.items as Array<{ id: string; ownerId: string }>).map((l) => l.id).sort()
}

const getAs = async (h: Harness, who: string, id: string) => {
  actorId = who
  const route = h.load<LeadItemRoute>('app/api/leads/[id]/route.js')
  return (await route.GET(new NextRequest('http://localhost/x'), { params: Promise.resolve({ id }) })).status
}

test('an admin sees every member’s leads in their own workspace, and no others', async () => {
  const h = await setup()
  assert.deepEqual(await listAs(h, 'adminA'), ['lead-a1', 'lead-a2'])
  assert.deepEqual(await listAs(h, 'adminB'), ['lead-b1'])
})

test('a member sees only their own leads', async () => {
  const h = await setup()
  assert.deepEqual(await listAs(h, 'a1'), ['lead-a1'])
  assert.deepEqual(await listAs(h, 'a2'), ['lead-a2'])
  assert.deepEqual(await listAs(h, 'b1'), ['lead-b1'])
})

test('a member cannot widen their scope with a query parameter', async () => {
  const h = await setup()
  // Asking for a colleague's leads by owner must not return them. The list is
  // narrowed server-side by the actor's own id, so the parameter cannot widen it.
  assert.deepEqual(await listAs(h, 'a1', '?ownerId=a2'), ['lead-a1'])
  assert.deepEqual(await listAs(h, 'a1', '?brandId=brand-wsB'), [])
})

test('a member asking for a colleague’s lead by id is refused as not-found', async () => {
  const h = await setup()
  assert.equal(await getAs(h, 'a1', 'lead-a1'), 200, 'their own lead must be readable')
  // 404 rather than 403: the response must not confirm that the lead exists.
  assert.equal(await getAs(h, 'a1', 'lead-a2'), 404)
  assert.equal(await getAs(h, 'a1', 'lead-b1'), 404)
})

test('nobody reaches across the workspace boundary, admins included', async () => {
  const h = await setup()
  assert.equal(await getAs(h, 'adminA', 'lead-b1'), 404, 'an admin reached another tenant')
  assert.equal(await getAs(h, 'adminB', 'lead-a1'), 404)
  assert.equal(await getAs(h, 'b1', 'lead-a1'), 404)
  // ...while each admin can still read their own workspace's rows.
  assert.equal(await getAs(h, 'adminA', 'lead-a2'), 200)
  assert.equal(await getAs(h, 'adminB', 'lead-b1'), 200)
})

test('a lead created through the API is owned by its creator', async () => {
  const h = await setup()
  actorId = 'a1'
  const route = h.load<LeadsRoute>('app/api/leads/route.js')
  const res = await route.POST(new NextRequest('http://localhost/api/leads', {
    method: 'POST',
    body: JSON.stringify({
      brandId: 'brand-wsA', firstName: 'New', lastName: 'Lead',
      email: 'new.lead@example.invalid', company: 'Acme',
    }),
    headers: { 'content-type': 'application/json' },
  }))
  assert.equal(res.status, 201)
  const created = (await res.json()).data
  assert.equal(created.ownerId, 'a1', 'ownership must come from the actor, never the request body')
  assert.equal(created.workspaceId, 'wsA', 'the forged workspace in the token must be ignored')

  // And it is immediately visible to its owner and to the admin, to nobody else.
  assert.ok((await listAs(h, 'a1')).includes(created.id))
  assert.ok((await listAs(h, 'adminA')).includes(created.id))
  assert.ok(!(await listAs(h, 'a2')).includes(created.id))
})

test('ownership cannot be forged through the create body', async () => {
  const h = await setup()
  actorId = 'a1'
  const route = h.load<LeadsRoute>('app/api/leads/route.js')
  const res = await route.POST(new NextRequest('http://localhost/api/leads', {
    method: 'POST',
    body: JSON.stringify({
      brandId: 'brand-wsA', firstName: 'Forged', lastName: 'Owner',
      email: 'forged@example.invalid', company: 'Acme',
      // A member trying to plant a lead on somebody else.
      ownerId: 'a2', workspaceId: 'wsB',
    }),
    headers: { 'content-type': 'application/json' },
  }))
  assert.equal(res.status, 201)
  const created = (await res.json()).data
  assert.equal(created.ownerId, 'a1', 'a caller-supplied ownerId was honoured')
  assert.equal(created.workspaceId, 'wsA', 'a caller-supplied workspaceId was honoured')
})
