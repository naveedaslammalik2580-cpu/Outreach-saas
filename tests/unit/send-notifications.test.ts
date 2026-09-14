/**
 * Which sends put something in the bell, and which deliberately do not.
 *
 * The reported problem was that sending an email produced no notification at
 * all: the dispatcher never called the notification service, so only batch and
 * sequence events ever reached the bell. The fix has to add entries without
 * recreating the opposite problem — a sequence running over a few hundred leads
 * would bury every other notice if each send announced itself.
 *
 * So the rule these tests pin down is:
 *
 *   - a **failure** notifies, on every path, because someone must act on it;
 *   - a **manual one-off send** notifies the person who sent it, because it is
 *     a single deliberate act and the confirmation is useful;
 *   - an **automated success** (sequence, campaign) notifies nobody, because the
 *     batch notifications and the email log already cover it.
 *
 * Notifications must also never be able to fail a send that actually went out.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EmailSource } from '@prisma/client'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'

type Dispatch = typeof import('@/lib/server/dispatch')

async function setup(): Promise<Harness> {
  process.env.EMAIL_DELIVERY_ENABLED = 'true'
  const h = createHarness()
  await seedBasics(h.prisma)
  return h
}

const base = {
  workspaceId: 'ws1',
  brandId: 'brand1',
  ownerId: 'owner1',
  leadId: 'lead1',
  senderAccountId: 'snd1',
  subject: 'Subject',
  body: 'Body text',
}

const notesOfType = (h: Harness, type: string) =>
  h.prisma.notification.rows.filter((n) => n['type'] === type)

test('a manual one-off send notifies the sender, and only the sender', async () => {
  const h = await setup()
  const dispatch = h.load<Dispatch>('lib/server/dispatch.js')

  const result = await dispatch.dispatchOutreach({
    ...base, source: EmailSource.MANUAL, idempotencyKey: 'manual-1',
  })
  assert.equal(result.ok, true, 'the send itself must succeed')

  const sent = notesOfType(h, 'EMAIL_SENT')
  assert.equal(sent.length, 1, 'a manual send raised no notification — the reported bug')
  assert.equal(sent[0]!['userId'], 'owner1', 'it must go to the person who sent it')
  assert.equal(sent[0]!['workspaceId'], 'ws1')
  assert.equal(sent[0]!['read'], false)
  assert.equal(sent[0]!['severity'], 'SUCCESS')
})

test('an automated send stays silent, so a sequence cannot flood the bell', async () => {
  const h = await setup()
  const dispatch = h.load<Dispatch>('lib/server/dispatch.js')

  for (const [i, source] of [EmailSource.SEQUENCE_INITIAL, EmailSource.CAMPAIGN].entries()) {
    await dispatch.dispatchOutreach({
      ...base,
      source,
      ...(source === EmailSource.CAMPAIGN ? { campaignId: 'camp1' } : {}),
      idempotencyKey: `auto-${i}`,
    })
  }
  assert.equal(notesOfType(h, 'EMAIL_SENT').length, 0, 'automated successes must not notify per message')
})

test('a rejected send notifies the owner and the admins, whatever the path', async () => {
  const h = await setup()
  const dispatch = h.load<Dispatch>('lib/server/dispatch.js')
  h.provider.behaviour = 'reject'

  const result = await dispatch.dispatchOutreach({
    ...base, source: EmailSource.SEQUENCE_INITIAL, idempotencyKey: 'fails-1',
  })
  assert.equal(result.ok, false)

  const failed = notesOfType(h, 'EMAIL_FAILED')
  assert.ok(failed.length >= 1, 'a failed send must be reported')
  const recipients = failed.map((n) => n['userId']).sort()
  assert.deepEqual(recipients, ['admin1', 'owner1'], 'owner and admin each get their own copy')
  for (const note of failed) {
    assert.equal(note['workspaceId'], 'ws1', 'a notification escaped its workspace')
    assert.equal(note['severity'], 'WARNING')
    assert.equal(note['read'], false)
  }
})

test('replaying the same dispatch does not notify twice', async () => {
  const h = await setup()
  const dispatch = h.load<Dispatch>('lib/server/dispatch.js')

  await dispatch.dispatchOutreach({ ...base, source: EmailSource.MANUAL, idempotencyKey: 'same-key' })
  const after = h.prisma.notification.rows.length
  await dispatch.dispatchOutreach({ ...base, source: EmailSource.MANUAL, idempotencyKey: 'same-key' })

  assert.equal(h.prisma.notification.rows.length, after, 'an idempotent replay notified again')
})

test('a notification failure never turns a delivered email into a failed one', async () => {
  const h = await setup()
  const dispatch = h.load<Dispatch>('lib/server/dispatch.js')
  // The email is already with the provider by this point; a bookkeeping error
  // afterwards must not be reported to the caller as a failed send.
  h.prisma.notification.create = async () => { throw new Error('notification store down') }

  const result = await dispatch.dispatchOutreach({
    ...base, source: EmailSource.MANUAL, idempotencyKey: 'notify-down',
  })
  assert.equal(result.ok, true, 'a notification error must not fail the send')
  assert.equal(h.provider.calls.length, 1, 'the message was still handed to the provider')
})
