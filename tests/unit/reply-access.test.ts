import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { createHarness, seedBasics } from './helpers/service-harness'

// Execute the actual reply route, substituting only authentication and database I/O.
test('real reply content route permits owners/admins and hides inaccessible records', async () => {
  const h = createHarness()
  process.env['EMAIL_DELIVERY_ENABLED'] = 'false'
  await seedBasics(h.prisma)
  await h.prisma.lead.create({ data: { brandId: 'brand1', id: 'other-lead', ownerId: 'admin1', workspaceId: 'ws1' } })
  await h.prisma.lead.create({ data: { brandId: 'brand1', id: 'foreign-lead', ownerId: 'foreign', workspaceId: 'ws2' } })
  await h.prisma.emailLog.create({ data: { id: 'original1', leadId: 'lead1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', sentById: 'owner1' } })
  await h.prisma.leadReply.create({ data: { id: 'reply1', emailLogId: 'original1', brandId: 'brand1', providerMessageId: 'provider-1', leadId: 'lead1', workspaceId: 'ws1', bodyText: 'Owner reply', receivedAt: new Date() } })
  await h.prisma.leadReply.create({ data: { id: 'foreign-reply', providerMessageId: 'provider-2', leadId: 'lead1', workspaceId: 'ws2', bodyText: 'Must not leak', receivedAt: new Date() } })
  let actorId = 'owner1'
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath, filename: authPath, loaded: true,
    exports: { withAuth: (handler: (req: unknown, auth: { userId: string; workspaceId: string }) => Promise<Response>) => (request: unknown) => handler(request, { userId: actorId, workspaceId: 'forged-token-workspace' }) },
  } as unknown as NodeJS.Module
  const route = h.load<typeof import('../../app/api/leads/[id]/replies/route')>('app/api/leads/[id]/replies/route.js')
  const read = (id: string) => route.GET({} as never, { params: Promise.resolve({ id }) })
  const own = await read('lead1')
  assert.equal(own.status, 200)
  assert.deepEqual((await own.json()).data.map((reply: { id: string }) => reply.id), ['reply1'])
  assert.equal((await read('other-lead')).status, 404)
  assert.equal((await read('foreign-lead')).status, 404)
  actorId = 'admin1'
  assert.equal((await read('lead1')).status, 200)
  assert.equal((await read('other-lead')).status, 200)
  assert.equal((await read('foreign-lead')).status, 404)
  assert.equal((await read('missing')).status, 404)
  const queue = h.load<typeof import('../../app/api/leads/replies/route')>('app/api/leads/replies/route.js')
  for (const id of ['lead1', 'other-lead', 'foreign-lead']) {
    await h.prisma.lead.update({ where: { id }, data: { repliedAt: new Date(), replyHandled: false } })
  }
  const list = async (query = '') => queue.GET({ url: `http://localhost/api/leads/replies${query}` } as never)
  actorId = 'owner1'
  assert.deepEqual((await (await list()).json()).data.items.map((lead: { id: string }) => lead.id), ['lead1'])
  assert.equal((await list('?ownerId=admin1')).status, 403)
  actorId = 'admin1'
  assert.deepEqual((await (await list()).json()).data.items.map((lead: { id: string }) => lead.id).sort(), ['lead1', 'other-lead'])
  assert.equal((await list('?ownerId=foreign')).status, 404)
  await h.prisma.lead.update({ where: { id: 'lead1' }, data: { replyHandled: true } })
  assert.deepEqual((await (await list('?handled=true')).json()).data.items.map((lead: { id: string }) => lead.id), ['lead1'])
  assert.equal(h.provider.calls.length, 0)
})

test('reply content has no admin-only label or role guard', () => {
  const panel = fs.readFileSync(path.resolve('components/leads/LeadReplyPanel.tsx'), 'utf8')
  const page = fs.readFileSync(path.resolve('app/replies/page.tsx'), 'utf8')
  assert.doesNotMatch(panel, /admin.only/i)
  assert.doesNotMatch(page, /Reply contents are visible to workspace admins/)
  assert.match(page, /<LeadReplyPanel leadId=\{lead.id\}/)
})
