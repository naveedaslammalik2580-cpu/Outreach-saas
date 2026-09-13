/**
 * Authorization, batch transitions, imports, retries, replies and
 * notifications — exercised through the real service modules.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createHarness, seedBasics } from './helpers/service-harness'

// ── ownership and tampering ─────────────────────────────────────────────────

test('a member naming another owner is refused, not silently rescoped', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const authz = h.load<typeof import('@/lib/server/authz')>('lib/server/authz.js')

  const member = {
    userId: 'owner1',
    workspaceId: 'ws1',
    role: 'USER',
    email: 'olive@example.com',
    name: 'Olive Owner',
    isAdmin: false,
  } as never

  const result = await authz.resolveTargetOwner(member, 'admin1')
  assert.ok('error' in result, 'a member may only ever act for themselves')
  assert.equal((result as { error: { status: number } }).error.status, 403)
})

test('an admin may act for a member of their own workspace, and only that', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.user.create({
    data: {
      id: 'outsider',
      name: 'Otto Outsider',
      email: 'otto@example.com',
      role: 'ADMIN',
      workspaceId: 'ws2',
    },
  })
  const authz = h.load<typeof import('@/lib/server/authz')>('lib/server/authz.js')

  const admin = {
    userId: 'admin1',
    workspaceId: 'ws1',
    role: 'ADMIN',
    email: 'ada@example.com',
    name: 'Ada Admin',
    isAdmin: true,
  } as never

  const inside = await authz.resolveTargetOwner(admin, 'owner1')
  assert.ok('ownerId' in inside && inside.ownerId === 'owner1')

  const outside = await authz.resolveTargetOwner(admin, 'outsider')
  assert.ok('error' in outside, 'a user in another tenant is out of reach')
  assert.equal(
    (outside as { error: { status: number } }).error.status,
    404,
    'reported as not found so other tenants cannot be probed',
  )
})

test('the actor comes from the database, not from token claims', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const authz = h.load<typeof import('@/lib/server/authz')>('lib/server/authz.js')

  // A token claiming ADMIN in another workspace must not be believed.
  const resolved = await authz.resolveActor({
    userId: 'owner1',
    workspaceId: 'ws-forged',
    email: 'forged@example.com',
  } as never)

  assert.ok('actor' in resolved)
  const actor = (resolved as { actor: { workspaceId: string; role: string; isAdmin: boolean } }).actor
  assert.equal(actor.workspaceId, 'ws1', 'workspace re-read from the user row')
  assert.equal(actor.role, 'USER')
  assert.equal(actor.isAdmin, false)
})

test('a deleted user has no session', async () => {
  const h = createHarness()
  const authz = h.load<typeof import('@/lib/server/authz')>('lib/server/authz.js')
  const resolved = await authz.resolveActor({
    userId: 'ghost',
    workspaceId: 'ws1',
    email: 'ghost@example.com',
  } as never)
  assert.ok('error' in resolved)
  assert.equal((resolved as { error: { status: number } }).error.status, 401)
})

// ── per-user lead uniqueness ────────────────────────────────────────────────

test('two members may each own the same address; one member may not own it twice', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)

  // A second member holding the same address is fine.
  await h.prisma.lead.create({
    data: { brandId: 'brand1',
      id: 'lead-admin',
      email: 'lea.dee@example.com',
      normalizedEmail: 'lea.dee@example.com',
      firstName: 'Lea',
      lastName: 'Dee',
      company: 'Dee Ltd',
      ownerId: 'admin1',
      workspaceId: 'ws1',
    },
  })
  assert.equal(h.prisma.lead.rows.length, 2)

  // The same member holding it twice is not.
  await assert.rejects(
    h.prisma.lead.create({
      data: { brandId: 'brand1',
        id: 'lead-dupe',
        email: 'LEA.DEE@example.com',
        normalizedEmail: 'lea.dee@example.com',
        firstName: 'Lea',
        lastName: 'Dee',
        company: 'Dee Ltd',
        ownerId: 'owner1',
        workspaceId: 'ws1',
      },
    }),
    /Unique constraint/,
  )
})

test('normalization makes casing and spacing irrelevant to the duplicate rule', async () => {
  const h = createHarness()
  const leadEmail = h.load<typeof import('@/lib/server/leadEmail')>('lib/server/leadEmail.js')
  assert.equal(leadEmail.normalizeLeadEmail('  Lea.Dee@Example.COM '), 'lea.dee@example.com')
  assert.equal(leadEmail.isValidEmailSyntax('lea.dee@example.com'), true)
  assert.equal(leadEmail.isValidEmailSyntax('not-an-email'), false)
})

test('a conflicting reassignment is refused with no partial mutation', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.lead.create({
    data: { brandId: 'brand1',
      id: 'lead-admin',
      email: 'lea.dee@example.com',
      normalizedEmail: 'lea.dee@example.com',
      firstName: 'Lea',
      lastName: 'Dee',
      company: 'Dee Ltd',
      ownerId: 'admin1',
      workspaceId: 'ws1',
    },
  })
  const leadEmail = h.load<typeof import('@/lib/server/leadEmail')>('lib/server/leadEmail.js')

  const result = await leadEmail.reassignLeadOwner({
    leadId: 'lead1',
    workspaceId: 'ws1',
    newOwnerId: 'admin1',
  })

  assert.equal(result.ok, false)
  assert.equal((result as { status: number }).status, 409)
  const unchanged = await h.prisma.lead.findFirst({ where: { id: 'lead1' } })
  assert.equal(unchanged?.['ownerId'], 'owner1', 'ownership was not partially moved')
})

test('a non-conflicting reassignment moves ownership but not send history', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.emailLog.create({
    data: { brandId: 'brand1',
      id: 'log1',
      to: 'lea.dee@example.com',
      subject: 'Past message',
      body: 'Body',
      status: 'SENT',
      leadId: 'lead1',
      sentById: 'owner1',
      ownerId: 'owner1',
      workspaceId: 'ws1',
      outcome: 'ACCEPTED',
      idempotencyKey: 'hist1',
    },
  })
  const leadEmail = h.load<typeof import('@/lib/server/leadEmail')>('lib/server/leadEmail.js')

  const result = await leadEmail.reassignLeadOwner({
    leadId: 'lead1',
    workspaceId: 'ws1',
    newOwnerId: 'admin1',
  })
  assert.equal(result.ok, true)

  const lead = await h.prisma.lead.findFirst({ where: { id: 'lead1' } })
  assert.equal(lead?.['ownerId'], 'admin1')

  const log = await h.prisma.emailLog.findFirst({ where: { id: 'log1' } })
  assert.equal(log?.['sentById'], 'owner1', 'past attribution is preserved')
  assert.equal(log?.['ownerId'], 'owner1')
})

// ── retry classification ────────────────────────────────────────────────────

test('permanent refusals are never retried', async () => {
  const h = createHarness()
  const retry = h.load<typeof import('@/lib/server/retryPolicy')>('lib/server/retryPolicy.js')

  for (const reason of [
    'LEAD_UNSUBSCRIBED',
    'LEAD_SUPPRESSED',
    'LEAD_BOUNCED',
    'SENDER_NOT_ASSIGNED',
    'SENDER_INACTIVE',
    'DELIVERY_DISABLED',
  ]) {
    assert.equal(retry.classifyFailure(reason).retryable, false, `${reason} must not retry`)
  }
})

test('transient provider conditions are retried with growing, capped backoff', async () => {
  const h = createHarness()
  const retry = h.load<typeof import('@/lib/server/retryPolicy')>('lib/server/retryPolicy.js')

  const rateLimited = retry.classifyFailure('PROVIDER_REJECTED', 'HTTP 429 rate limit exceeded')
  assert.equal(rateLimited.retryable, true)

  const serverError = retry.classifyFailure('PROVIDER_REJECTED', 'HTTP 503 service unavailable')
  assert.equal(serverError.retryable, true)

  // Backoff grows and stays bounded, jitter included.
  const first = serverError.backoffMs(1)
  const later = serverError.backoffMs(6)
  assert.ok(later > first)
  assert.ok(later <= 60 * 60 * 1000 * 1.25, 'backoff is capped')
})

test('an unrecognised failure is treated as permanent rather than looping', async () => {
  const h = createHarness()
  const retry = h.load<typeof import('@/lib/server/retryPolicy')>('lib/server/retryPolicy.js')
  assert.equal(retry.classifyFailure('SOMETHING_NEW', 'unfamiliar error').retryable, false)
})

// ── notifications ───────────────────────────────────────────────────────────

test('the same event notifies a person once', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const notifications = h.load<typeof import('@/lib/server/notifications')>(
    'lib/server/notifications.js',
  )

  const first = await notifications.notifyUser({
    workspaceId: 'ws1',
    userId: 'owner1',
    type: 'BATCH_APPROVED',
    title: 'Approved',
    message: 'Your batch was approved.',
    dedupeKey: 'approved:b1',
  })
  const second = await notifications.notifyUser({
    workspaceId: 'ws1',
    userId: 'owner1',
    type: 'BATCH_APPROVED',
    title: 'Approved',
    message: 'Your batch was approved.',
    dedupeKey: 'approved:b1',
  })

  assert.equal(first, true, 'the first delivery is created')
  assert.equal(second, false, 'a repeat is suppressed rather than duplicated')
  assert.equal(h.prisma.notification.rows.length, 1)
})

test('an admin copy names the responsible member and has its own read state', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const notifications = h.load<typeof import('@/lib/server/notifications')>(
    'lib/server/notifications.js',
  )

  await notifications.notifyOwnerAndAdmins({
    workspaceId: 'ws1',
    ownerId: 'owner1',
    type: 'SENDER_CHANGE_REQUIRED',
    title: 'Sender change required',
    message: 'A batch paused.',
    dedupeKey: 'sender-change:b1',
  })

  const rows = h.prisma.notification.rows
  assert.equal(rows.length, 2, 'one row for the owner, one for the admin')

  const adminRow = rows.find((r) => r['userId'] === 'admin1')!
  assert.equal(adminRow['actorId'], 'owner1')
  assert.equal(adminRow['actorName'], 'Olive Owner', 'the admin copy identifies the member')

  // Reading one does not read the other.
  await notifications.markRead(String(adminRow['id']), 'admin1')
  assert.equal(await notifications.unreadCount('admin1', 'ws1'), 0)
  assert.equal(await notifications.unreadCount('owner1', 'ws1'), 1)
})

test('marking read cannot touch another user’s notification', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const notifications = h.load<typeof import('@/lib/server/notifications')>(
    'lib/server/notifications.js',
  )

  await notifications.notifyUser({
    workspaceId: 'ws1',
    userId: 'owner1',
    type: 'NEW_REPLY',
    title: 'Reply',
    message: 'Someone replied.',
    dedupeKey: 'reply:1',
  })
  const id = String(h.prisma.notification.rows[0]!['id'])

  const changed = await notifications.markRead(id, 'admin1')
  assert.equal(changed, false, 'guessing an id changes nothing')
  assert.equal(await notifications.unreadCount('owner1', 'ws1'), 1)
})

// ── reply handling ──────────────────────────────────────────────────────────

test('qualification never moves the pipeline stage', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const replies = h.load<typeof import('@/lib/server/replies')>('lib/server/replies.js')

  const result = await replies.setQualification({
    leadId: 'lead1',
    workspaceId: 'ws1',
    qualification: 'QUALIFIED',
  })

  assert.equal(result.ok, true)
  const lead = await h.prisma.lead.findFirst({ where: { id: 'lead1' } })
  assert.equal(lead?.['qualification'], 'QUALIFIED')
  assert.equal(lead?.['stage'], 'NEW', 'qualifying is not booking a meeting')
})

test('qualification rejects values outside the documented set', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const replies = h.load<typeof import('@/lib/server/replies')>('lib/server/replies.js')

  const result = await replies.setQualification({
    leadId: 'lead1',
    workspaceId: 'ws1',
    qualification: 'MEETING',
  })
  assert.equal(result.ok, false)
  assert.equal((result as { status: number }).status, 400)
})

test('marking handled sends nothing and changes nothing else', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.lead.update({
    where: { id: 'lead1' },
    data: { repliedAt: new Date(), replyHandled: false, qualification: 'NOT_ASSESSED' },
  })
  const replies = h.load<typeof import('@/lib/server/replies')>('lib/server/replies.js')

  await replies.markRepliesHandled({ leadId: 'lead1', workspaceId: 'ws1' })

  const lead = await h.prisma.lead.findFirst({ where: { id: 'lead1' } })
  assert.equal(lead?.['replyHandled'], true)
  assert.equal(lead?.['qualification'], 'NOT_ASSESSED', 'qualification untouched')
  assert.equal(lead?.['stage'], 'NEW', 'stage untouched')
  assert.equal(h.provider.calls.length, 0, 'nothing was sent')
  assert.equal(h.prisma.emailLog.rows.length, 0)
})

test('a provider reply is deduplicated on the provider message id', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.emailLog.create({
    data: { brandId: 'brand1',
      id: 'log1',
      to: 'lea.dee@example.com',
      subject: 'Outreach',
      body: 'Body',
      status: 'SENT',
      leadId: 'lead1',
      sentById: 'owner1',
      ownerId: 'owner1',
      workspaceId: 'ws1',
      outcome: 'ACCEPTED',
      providerMessageId: 'msg-1',
      idempotencyKey: 'k1',
    },
  })
  const replies = h.load<typeof import('@/lib/server/replies')>('lib/server/replies.js')

  const args = { brandId: 'brand1',
    workspaceId: 'ws1',
    leadId: 'lead1',
    emailLogId: 'log1',
    providerMessageId: 'inbound-1',
    fromEmail: 'lea.dee@example.com',
    subject: 'Re: Outreach',
    bodyText: 'Sounds good',
    receivedAt: new Date(),
  }

  const first = await replies.recordProviderReply(args)
  const second = await replies.recordProviderReply(args)

  assert.equal(first.created, true)
  assert.equal(second.created, false, 'a redelivered webhook creates nothing further')
  assert.equal(h.prisma.leadReply.rows.length, 1)
})

test('a manual reply is marked MANUAL and names the person who logged it', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const replies = h.load<typeof import('@/lib/server/replies')>('lib/server/replies.js')

  const result = await replies.recordExternalReply({
    workspaceId: 'ws1',
    leadId: 'lead1',
    actorId: 'admin1',
    actorName: 'Ada Admin',
    bodyText: 'They answered on the phone.',
  })

  assert.equal(result.ok, true)
  const row = h.prisma.leadReply.rows[0]!
  assert.equal(row['source'], 'MANUAL', 'never presented as provider-confirmed')
  assert.equal(row['recordedByUserId'], 'admin1')
  assert.equal(row['providerMessageId'], null, 'no provider id is invented')
})

test('a new reply needs attention even after an earlier one was handled', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.emailLog.create({
    data: { brandId: 'brand1',
      id: 'log1',
      to: 'lea.dee@example.com',
      subject: 'Outreach',
      body: 'Body',
      status: 'SENT',
      leadId: 'lead1',
      sentById: 'owner1',
      ownerId: 'owner1',
      workspaceId: 'ws1',
      outcome: 'ACCEPTED',
      idempotencyKey: 'k1',
    },
  })
  const replies = h.load<typeof import('@/lib/server/replies')>('lib/server/replies.js')

  await replies.recordProviderReply({ brandId: 'brand1',
    workspaceId: 'ws1',
    leadId: 'lead1',
    emailLogId: 'log1',
    providerMessageId: 'inbound-1',
    fromEmail: 'lea.dee@example.com',
    subject: null,
    bodyText: 'First',
    receivedAt: new Date(),
  })
  await replies.markRepliesHandled({ leadId: 'lead1', workspaceId: 'ws1' })
  assert.equal((await h.prisma.lead.findFirst({ where: { id: 'lead1' } }))?.['replyHandled'], true)

  await replies.recordProviderReply({ brandId: 'brand1',
    workspaceId: 'ws1',
    leadId: 'lead1',
    emailLogId: 'log1',
    providerMessageId: 'inbound-2',
    fromEmail: 'lea.dee@example.com',
    subject: null,
    bodyText: 'Second',
    receivedAt: new Date(),
  })

  assert.equal(
    (await h.prisma.lead.findFirst({ where: { id: 'lead1' } }))?.['replyHandled'],
    false,
    'the lead is back in the needs-attention queue',
  )
})

// ── metrics ─────────────────────────────────────────────────────────────────

test('reply rate uses unique contacted leads on both sides', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)

  // Two leads contacted; one of them received three emails and replied once.
  await h.prisma.lead.create({
    data: { brandId: 'brand1',
      id: 'lead2',
      email: 'second@example.com',
      normalizedEmail: 'second@example.com',
      firstName: 'Sam',
      lastName: 'Second',
      company: 'Second Ltd',
      ownerId: 'owner1',
      workspaceId: 'ws1',
    },
  })
  for (let i = 0; i < 3; i++) {
    await h.prisma.emailLog.create({
      data: { brandId: 'brand1',
        id: `a${i}`,
        to: 'lea.dee@example.com',
        subject: 'S',
        body: 'B',
        status: 'SENT',
        leadId: 'lead1',
        sentById: 'owner1',
        ownerId: 'owner1',
        workspaceId: 'ws1',
        outcome: 'ACCEPTED',
        source: 'SEQUENCE_INITIAL',
        repliedAt: i === 0 ? new Date() : null,
        idempotencyKey: `a${i}`,
      },
    })
  }
  await h.prisma.emailLog.create({
    data: { brandId: 'brand1',
      id: 'b0',
      to: 'second@example.com',
      subject: 'S',
      body: 'B',
      status: 'SENT',
      leadId: 'lead2',
      sentById: 'owner1',
      ownerId: 'owner1',
      workspaceId: 'ws1',
      outcome: 'ACCEPTED',
      source: 'SEQUENCE_INITIAL',
      repliedAt: null,
      idempotencyKey: 'b0',
    },
  })

  const performance = h.load<typeof import('@/lib/server/performance')>('lib/server/performance.js')
  const row = await performance.performanceForUser('ws1', {
    id: 'owner1',
    name: 'Olive Owner',
    email: 'olive@example.com',
    role: 'USER',
  })

  assert.equal(row.emailsAccepted, 4, 'four messages went out')
  assert.equal(row.uniqueLeadsContacted, 2, 'two people were contacted')
  assert.equal(row.leadsReplied, 1)
  assert.equal(row.replyRate, 50, '1 of 2 contacted leads replied — not 1 of 4 emails')
})

test('a zero denominator yields zero, not NaN', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const performance = h.load<typeof import('@/lib/server/performance')>('lib/server/performance.js')

  const row = await performance.performanceForUser('ws1', {
    id: 'owner1',
    name: 'Olive Owner',
    email: 'olive@example.com',
    role: 'USER',
  })
  assert.equal(row.uniqueLeadsContacted, 0)
  assert.equal(row.replyRate, 0)
})

test('account mail is excluded from outreach metrics', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.emailLog.create({
    data: { brandId: 'brand1',
      id: 'welcome',
      to: 'olive@example.com',
      subject: 'Welcome',
      body: 'B',
      status: 'SENT',
      leadId: 'lead1',
      sentById: 'owner1',
      ownerId: 'owner1',
      workspaceId: 'ws1',
      outcome: 'ACCEPTED',
      source: 'TRANSACTIONAL',
      idempotencyKey: 'welcome',
    },
  })
  const performance = h.load<typeof import('@/lib/server/performance')>('lib/server/performance.js')

  const row = await performance.performanceForUser('ws1', {
    id: 'owner1',
    name: 'Olive Owner',
    email: 'olive@example.com',
    role: 'USER',
  })
  assert.equal(row.emailsAccepted, 0, 'a welcome email is not outreach')
})
