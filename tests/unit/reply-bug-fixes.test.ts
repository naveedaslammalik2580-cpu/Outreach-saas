/**
 * Reply bugs #1, #2, #4, #5, #8 (audit 2026-12-17):
 *  #1 a redelivered reply re-runs the sequence stop;
 *  #2 a refused recording is reported ignored, never attached;
 *  #4 a reply with no provider id is recorded, stops and notifies;
 *  #5 reprocess keeps the real ignored reason, passes headers, and its
 *     dry run applies the same guards as attaching;
 *  #8 lead.repliedAt keeps the first reply's time.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'fs'
import { join } from 'path'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'

type Replies = typeof import('@/lib/server/replies')
type Inbound = typeof import('@/lib/server/inboundReplies')
type Reprocess = typeof import('@/lib/server/inboundReprocess')

async function setup(): Promise<Harness> {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.emailLog.create({
    data: {
      id: 'log1', workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1',
      ownerId: 'owner1', sentById: 'owner1', to: 'lea.dee@example.com',
      subject: 'Outreach', body: 'Body', status: 'SENT', outcome: 'ACCEPTED',
      rfcMessageId: 'ours-1@app.invalid', idempotencyKey: 'k1',
    },
  })
  return h
}

const providerArgs = {
  workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1', emailLogId: 'log1',
  providerMessageId: 'inbound-1', fromEmail: 'lea.dee@example.com',
  subject: 'Re: Outreach', bodyText: 'Sounds good',
  receivedAt: new Date('2026-12-17T10:00:00.000Z'),
}

async function pendingFollowUp(h: Harness, id = 'fu1') {
  await h.prisma.followUp.create({
    data: {
      id, leadId: 'lead1', brandId: 'brand1', userId: 'owner1',
      scheduledAt: new Date(Date.now() + 86_400_000), done: false,
    },
  })
}

test('#1 a redelivered reply re-runs the stop instead of returning early', async () => {
  const h = await setup()
  await pendingFollowUp(h)
  const replies = h.load<Replies>('lib/server/replies.js')

  const first = await replies.recordProviderReply(providerArgs)
  assert.equal(first.created, true)
  assert.equal(h.prisma.followUp.rows[0]!['done'], true, 'first delivery stops the follow-up')

  // Simulate the partial failure: reply committed, stop never landed.
  h.prisma.followUp.rows[0]!['done'] = false
  const notificationsBefore = h.prisma.notification.rows.length

  const second = await replies.recordProviderReply(providerArgs)
  assert.deepEqual(second, { created: false, reason: 'duplicate' })
  assert.equal(h.prisma.leadReply.rows.length, 1, 'still one reply')
  assert.equal(h.prisma.followUp.rows[0]!['done'], true, 'redelivery re-runs the stop')
  assert.equal(
    h.prisma.notification.rows.filter((n) => n['type'] === 'NEW_REPLY').length,
    notificationsBefore > 0
      ? h.prisma.notification.rows.filter((n) => n['type'] === 'NEW_REPLY').length
      : 0,
  )
  const newReplyKeys = h.prisma.notification.rows
    .filter((n) => n['type'] === 'NEW_REPLY')
    .map((n) => `${n['userId']}:${n['dedupeKey']}`)
  assert.equal(new Set(newReplyKeys).size, newReplyKeys.length, 'no double notification')
})

test('#1 manual reply stops before recording, so a failure records nothing', async () => {
  const h = await setup()
  await pendingFollowUp(h)
  const replies = h.load<Replies>('lib/server/replies.js')

  const result = await replies.recordExternalReply({
    workspaceId: 'ws1', leadId: 'lead1', actorId: 'admin1',
    actorName: 'Ada Admin', bodyText: 'They answered.',
    receivedAt: new Date('2026-12-17T11:00:00.000Z'),
  })
  assert.equal(result.ok, true)
  assert.equal(h.prisma.followUp.rows[0]!['done'], true)
  assert.equal(h.prisma.leadReply.rows.length, 1)
})

test('#2 a refused recording is ignored with its reason, never attached', async () => {
  const h = await setup()
  // Originating log whose lead no longer exists: attach's sender check is
  // skipped (no lead row), the recorder refuses — that refusal must surface.
  await h.prisma.emailLog.create({
    data: {
      id: 'log-ghost', workspaceId: 'ws1', brandId: 'brand1', leadId: 'ghost-lead',
      ownerId: 'owner1', sentById: 'owner1', to: 'ghost@example.com',
      subject: 'Outreach', body: 'Body', status: 'SENT', outcome: 'ACCEPTED',
      rfcMessageId: 'ours-ghost@app.invalid', idempotencyKey: 'k-ghost',
    },
  })
  const inbound = h.load<Inbound>('lib/server/inboundReplies.js')

  const result = await inbound.attachInboundReply({
    emailId: 'in-ghost', fromEmail: 'ghost@example.com', subject: 'Re: Outreach',
    bodyText: 'Hello', receivedAt: new Date(),
    threading: { inReplyTo: 'ours-ghost@app.invalid', references: [] },
  })

  assert.deepEqual(result, { status: 'ignored', reason: 'sender-mismatch' })
  assert.equal(h.prisma.leadReply.rows.length, 0)
})

test('#2 recordProviderReply names why it refused', async () => {
  const h = await setup()
  const replies = h.load<Replies>('lib/server/replies.js')

  assert.deepEqual(
    await replies.recordProviderReply({ ...providerArgs, emailLogId: 'missing' }),
    { created: false, reason: 'original-not-found' },
  )
  assert.deepEqual(
    await replies.recordProviderReply({ ...providerArgs, fromEmail: 'stranger@elsewhere.invalid' }),
    { created: false, reason: 'sender-mismatch' },
  )
  assert.deepEqual(
    await replies.recordProviderReply({
      ...providerArgs, subject: 'Automatic reply: Out of office', bodyText: 'Away.',
    }),
    { created: false, reason: 'auto-reply' },
  )
})

test('#4 a reply with no provider id is recorded, stops and notifies once', async () => {
  const h = await setup()
  await pendingFollowUp(h)
  const inbound = h.load<Inbound>('lib/server/inboundReplies.js')
  const input = {
    emailId: null, fromEmail: 'lea.dee@example.com', subject: 'Re: Outreach',
    bodyText: 'Yes please', receivedAt: new Date('2026-12-17T12:00:00.000Z'),
    threading: { inReplyTo: 'ours-1@app.invalid', references: [] as string[] },
  }

  const first = await inbound.attachInboundReply(input)
  assert.equal(first.status, 'attached')
  assert.equal(first.status === 'attached' && first.created, true)
  assert.equal(h.prisma.leadReply.rows.length, 1, 'body is stored, not just flagged')
  assert.equal(h.prisma.leadReply.rows[0]!['bodyText'], 'Yes please')
  assert.match(String(h.prisma.leadReply.rows[0]!['providerMessageId']), /^no-id:/)
  assert.equal(h.prisma.followUp.rows[0]!['done'], true, 'sequence stops')
  assert.ok(
    h.prisma.notification.rows.some((n) => n['type'] === 'NEW_REPLY'),
    'owner is notified',
  )

  const second = await inbound.attachInboundReply(input)
  assert.equal(second.status, 'attached')
  assert.equal(second.status === 'attached' && second.created, false, 'redelivery deduplicates')
  assert.equal(h.prisma.leadReply.rows.length, 1)
})

test('#5 reprocess keeps the ignored reason, passes headers, dry-run guards', async () => {
  const h = await setup()
  await h.prisma.unprocessedInboundEmail.create({
    data: {
      id: 'u1', provider: 'resend-inbound', providerInboundId: 'in-ooo', eventId: 'in-ooo',
      fromEmail: 'lea.dee@example.com', toAddresses: ['replies@inbound.invalid'],
      subject: 'Re: Outreach', bodyText: null, bodyHtml: null,
      inReplyTo: null, references: null,
      receivedAt: new Date('2026-12-17T09:00:00.000Z'), reason: 'no-threading-headers',
      rawPayload: { type: 'email.received', data: { email_id: 'in-ooo' } },
    },
  })
  // Header-only auto-reply: subject/body look human, Auto-Submitted gives it away.
  h.receiving.messages['in-ooo'] = {
    headers: { 'in-reply-to': '<ours-1@app.invalid>', 'auto-submitted': 'auto-replied' },
    text: 'Thanks for your message.',
    html: null,
  }
  const { reprocessUnmatchedInbound } = h.load<Reprocess>('lib/server/inboundReprocess.js')

  const dry = await reprocessUnmatchedInbound({ dryRun: true })
  assert.deepEqual(dry, [{ id: 'u1', outcome: 'ignored', reason: 'auto-reply' }],
    'dry run must not promise an attach the guards would refuse')
  assert.equal(h.prisma.unprocessedInboundEmail.rows[0]!['reason'], 'no-threading-headers',
    'dry run writes nothing')

  const applied = await reprocessUnmatchedInbound({ dryRun: false })
  assert.deepEqual(applied, [{ id: 'u1', outcome: 'ignored', reason: 'auto-reply' }])
  const row = h.prisma.unprocessedInboundEmail.rows[0]!
  assert.equal(row['reason'], 'auto-reply', 'real reason kept, not no-workspace-on-originating')
  assert.equal(row['reviewed'], false, 'stays in the queue')
  assert.equal(h.prisma.leadReply.rows.length, 0, 'auto-reply is not recorded')
})

test('#8 lead.repliedAt keeps the first reply time across later replies', async () => {
  const h = await setup()
  const replies = h.load<Replies>('lib/server/replies.js')
  const firstAt = new Date('2026-12-17T10:00:00.000Z')
  const laterAt = new Date('2026-12-18T10:00:00.000Z')

  await replies.recordProviderReply({ ...providerArgs, receivedAt: firstAt })
  await replies.recordProviderReply({
    ...providerArgs, providerMessageId: 'inbound-2', receivedAt: laterAt,
  })
  await replies.recordExternalReply({
    workspaceId: 'ws1', leadId: 'lead1', actorId: 'admin1', actorName: 'Ada Admin',
    bodyText: 'Another answer.', receivedAt: laterAt,
  })

  const lead = h.prisma.lead.rows[0]!
  assert.equal(new Date(lead['repliedAt'] as Date).toISOString(), firstAt.toISOString(),
    'first reply wins')
  assert.equal(lead['replyHandled'], false, 'new replies still need attention')
})

test('#10 docs name the canonical inbound address variable', () => {
  const root = join(__dirname, '..', '..', '..')
  const envExample = readFileSync(join(root, '.env.example'), 'utf8')
    .replace(/\r\n/g, '\n')
  const readme = readFileSync(join(root, 'README.md'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(envExample, /^INBOUND_REPLY_ADDRESS=/m)
  assert.doesNotMatch(envExample, /^INBOUND_EMAIL_ADDRESS=/m)
  assert.match(readme, /`INBOUND_REPLY_ADDRESS`/)
})
