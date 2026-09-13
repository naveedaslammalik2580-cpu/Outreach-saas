/**
 * Deletion and retention.
 *
 * Every relation that hangs off `User` cascades in the database, so a plain
 * `user.delete` is silent destruction of that member's outreach history: their
 * email logs, their leads, their batches, their audit trail. The database
 * cannot distinguish "remove a member who never did anything" from "remove a
 * member whose sends are the record of what was said to whom", and a cascade
 * is not a decision — it is the absence of one.
 *
 * `deleteUser` therefore refuses rather than warns. These tests hold that line:
 * the refusal is what makes the cascade safe to leave in place.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createHarness, seedBasics } from './helpers/service-harness'

type UsersModule = typeof import('@/lib/db/users')

test('a member who owns nothing can be removed', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.user.create({
    data: {
      id: 'fresh1',
      name: 'Fresh Start',
      email: 'fresh@example.com',
      role: 'USER',
      workspaceId: 'ws1',
    },
  })
  const users = h.load<UsersModule>('lib/db/users.js')

  const removed = await users.deleteUser('fresh1')

  assert.ok(removed, 'a member with no history should be removable')
  assert.equal(await h.prisma.user.count({ where: { id: 'fresh1' } }), 0)
})

test('a member who sent email cannot be silently removed', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.emailLog.create({
    data: {
      id: 'log1',
      to: 'lea.dee@example.com',
      subject: 'Hello',
      body: 'Body',
      status: 'SENT',
      outcome: 'ACCEPTED',
      leadId: 'lead1',
      sentById: 'owner1',
      ownerId: 'owner1',
      workspaceId: 'ws1',
      idempotencyKey: 'manual:lead1:owner1:one',
    },
  })
  const users = h.load<UsersModule>('lib/db/users.js')

  await assert.rejects(
    () => users.deleteUser('owner1'),
    (error: unknown) => {
      assert.equal((error as Error).name, 'UserHasHistoryError')
      // The counts are part of the refusal: an operator has to be told what
      // would have been destroyed, not merely that something would have been.
      assert.equal((error as { counts: Record<string, number> }).counts.emailLogs, 1)
      return true
    },
  )

  assert.equal(await h.prisma.user.count({ where: { id: 'owner1' } }), 1)
  assert.equal(await h.prisma.emailLog.count({ where: { id: 'log1' } }), 1)
})

test('owning leads alone is enough to block removal', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const users = h.load<UsersModule>('lib/db/users.js')

  // seedBasics gives owner1 a lead and no email history, which is exactly the
  // case a "has this person sent anything?" check would wave through.
  assert.ok(await h.prisma.lead.count({ where: { ownerId: 'owner1' } }) > 0)

  await assert.rejects(() => users.deleteUser('owner1'), { name: 'UserHasHistoryError' })
  assert.equal(await h.prisma.user.count({ where: { id: 'owner1' } }), 1)
})
