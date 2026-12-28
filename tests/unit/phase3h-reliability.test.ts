/**
 * Phase 3H — restored Gmail security, manual duplicate prevention,
 * uncertain reconciliation races and automatic daily-limit recovery.
 * Offline only: fake DB, stubbed fetch/provider, no real email.
 */
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'
import { encrypt } from '@/lib/security/encryption'

const env = process.env as Record<string, string | undefined>
const realFetch = globalThis.fetch
const HOUR = 60 * 60 * 1000

beforeEach(() => {
  env.EMAIL_DELIVERY_ENABLED = 'true'
  env.BACKGROUND_JOBS_ENABLED = 'true'
  env.GOOGLE_CLIENT_ID = 'test-client'
  env.GOOGLE_CLIENT_SECRET = 'test-secret'
  env.ENCRYPTION_KEY = 'a'.repeat(64)
  env.JWT_ACCESS_SECRET = 'test-only-access-secret-not-a-real-key'
  env.NEXT_PUBLIC_APP_URL = 'https://app.example.invalid'
  globalThis.fetch = realFetch
})

type Mailbox = typeof import('@/lib/email/mailbox/gmail')
type GmailProvider = typeof import('@/lib/email/providers/gmail')
type Dispatch = typeof import('@/lib/server/dispatch')
type Uncertain = typeof import('@/lib/server/uncertain')
type Worker = typeof import('@/lib/server/worker')

const binding = {
  workspaceId: 'ws1',
  senderAccountId: 'snd1',
  ownerId: 'owner1',
  brandId: 'brand1',
}
const message = {
  to: 'lea.dee@example.com',
  from: 'Owner Sender <owner-sender@example.com>',
  subject: 'Hi',
  html: '<p>x</p>',
  text: 'x',
}

async function seedMailbox(h: Harness) {
  await seedBasics(h.prisma)
  await h.prisma.mailboxConnection.create({
    data: {
      id: 'mc1', senderAccountId: 'snd1', ownerId: 'owner1', workspaceId: 'ws1',
      email: 'owner-sender@example.com', encryptedRefreshToken: encrypt('rt-1'),
      scopes: 'openid email', status: 'CONNECTED',
    },
  })
}

function gmailFetchOk(calls: string[]) {
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url))
    if (String(url).includes('oauth2.googleapis.com')) {
      return Response.json({ access_token: 'at-1' })
    }
    return Response.json({ id: 'gmail-msg-1' })
  }) as typeof fetch
}

// ── Section 1: Gmail binding ────────────────────────────────────────────────

test('3H-1 cross-workspace, wrong owner, wrong brand and missing binding cannot send', async () => {
  const h = createHarness()
  await seedMailbox(h)
  const provider = h.load<GmailProvider>('lib/email/providers/gmail.js')
  const calls: string[] = []
  gmailFetchOk(calls)
  for (const expectedBinding of [
    { ...binding, workspaceId: 'other-ws' },
    { ...binding, ownerId: 'admin1' },
    { ...binding, brandId: 'other-brand' },
    { ...binding, senderAccountId: 'snd2' },
    undefined,
  ]) {
    const out = await provider.sendViaGmail({
      ...message, mailboxConnectionId: 'mc1', expectedBinding,
    })
    assert.equal(out.success, false)
  }
  assert.deepEqual(calls, [], 'no refresh or send call for a mismatched binding')
})

test('3H-2 removed brand membership blocks the send before refresh', async () => {
  const h = createHarness()
  await seedMailbox(h)
  h.prisma.brandMembership.rows.length = 0
  const provider = h.load<GmailProvider>('lib/email/providers/gmail.js')
  const calls: string[] = []
  gmailFetchOk(calls)
  const out = await provider.sendViaGmail({
    ...message, mailboxConnectionId: 'mc1', expectedBinding: binding,
  })
  assert.equal(out.success, false)
  assert.deepEqual(calls, [])
})

test('3H-3 disconnect or reassignment during refresh stops the send call', async () => {
  for (const mutate of [
    async (h: Harness) => {
      await h.prisma.mailboxConnection.updateMany({
        where: { id: 'mc1' }, data: { status: 'REVOKED', encryptedRefreshToken: '' },
      })
    },
    async (h: Harness) => {
      await h.prisma.senderAccount.update({
        where: { id: 'snd1' }, data: { ownerId: 'admin1' },
      })
    },
    async (h: Harness) => {
      await h.prisma.senderAccount.update({
        where: { id: 'snd1' }, data: { isActive: false },
      })
    },
  ]) {
    const h = createHarness()
    await seedMailbox(h)
    const provider = h.load<GmailProvider>('lib/email/providers/gmail.js')
    let sendCalls = 0
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes('oauth2.googleapis.com')) {
        await mutate(h)
        return Response.json({ access_token: 'at-1' })
      }
      sendCalls++
      return Response.json({ id: 'gmail-msg-1' })
    }) as typeof fetch
    const out = await provider.sendViaGmail({
      ...message, mailboxConnectionId: 'mc1', expectedBinding: binding,
    })
    assert.equal(out.success, false)
    assert.equal(sendCalls, 0, 'Gmail send endpoint never reached')
  }
})

test('3H-4 stale OAuth consent cannot overwrite a replacement or resurrect a disconnect', async () => {
  const h = createHarness()
  await seedMailbox(h)
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  const sender = (await mailbox.loadOwnedSender('snd1', 'owner1', 'ws1'))!
  const versionAtConsent = await mailbox.currentMailboxVersion('snd1', 'ws1')
  // A replacement lands while consent is in flight.
  await mailbox.storeGmailConnection({
    sender, connectedEmail: sender.email, refreshToken: 'replacement',
    scope: mailbox.GMAIL_SEND_SCOPE, expectedVersion: versionAtConsent,
  })
  await assert.rejects(
    mailbox.storeGmailConnection({
      sender, connectedEmail: sender.email, refreshToken: 'stale-consent',
      scope: mailbox.GMAIL_SEND_SCOPE, expectedVersion: versionAtConsent,
    }),
    /changed while consent/,
  )
  // Disconnect, then the same stale consent still cannot resurrect it.
  globalThis.fetch = (async () => new Response(null, { status: 200 })) as typeof fetch
  await mailbox.disconnectGmail({
    expectedVersion: await mailbox.currentMailboxVersion('snd1', 'ws1'),
    senderAccountId: 'snd1', workspaceId: 'ws1', ownerId: 'owner1',
  })
  await assert.rejects(
    mailbox.storeGmailConnection({
      sender, connectedEmail: sender.email, refreshToken: 'stale-consent',
      scope: mailbox.GMAIL_SEND_SCOPE, expectedVersion: versionAtConsent,
    }),
    /changed while consent/,
  )
  assert.equal(h.prisma.mailboxConnection.rows[0]!['status'], 'REVOKED')
})

test('3H-5 stale disconnect cannot disconnect a newer replacement', async () => {
  const h = createHarness()
  await seedMailbox(h)
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  const sender = (await mailbox.loadOwnedSender('snd1', 'owner1', 'ws1'))!
  const oldVersion = await mailbox.currentMailboxVersion('snd1', 'ws1')
  await mailbox.storeGmailConnection({
    sender, connectedEmail: sender.email, refreshToken: 'replacement',
    scope: mailbox.GMAIL_SEND_SCOPE, expectedVersion: oldVersion,
  })
  await assert.rejects(
    mailbox.disconnectGmail({
      senderAccountId: 'snd1', workspaceId: 'ws1', ownerId: 'owner1',
      expectedVersion: oldVersion,
    }),
    /changed while consent/,
  )
  assert.equal(h.prisma.mailboxConnection.rows[0]!['status'], 'CONNECTED')
})

test('3H-6 provider errors never carry credentials or raw provider prose', async () => {
  const h = createHarness()
  await seedMailbox(h)
  const provider = h.load<GmailProvider>('lib/email/providers/gmail.js')
  globalThis.fetch = (async (url: string) => {
    if (String(url).includes('oauth2.googleapis.com')) {
      return Response.json({ access_token: 'at-secret' })
    }
    return new Response(
      JSON.stringify({ error: { message: 'raw provider prose rt-1 at-secret' } }),
      { status: 400 },
    )
  }) as typeof fetch
  const out = await provider.sendViaGmail({
    ...message, mailboxConnectionId: 'mc1', expectedBinding: binding,
  })
  assert.equal(out.success, false)
  assert.doesNotMatch(out.error ?? '', /raw provider prose|rt-1|at-secret/)
})

// ── Section 2: manual duplicate prevention ──────────────────────────────────

function manualInput(key: string, subject = 'Hello') {
  return {
    workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', leadId: 'lead1',
    senderAccountId: 'snd1', subject, body: 'Body', source: 'MANUAL' as const,
    idempotencyKey: key,
  }
}

test('3H-7 same operation sends once; identical repeat needs explicit confirmation', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<Dispatch>('lib/server/dispatch.js')
  assert.equal((await dispatch.dispatchOutreach(manualInput('manual:lead1:owner1:nonce-1'))).ok, true)
  // Same operation replayed (refresh / lost response): no second send.
  assert.equal((await dispatch.dispatchOutreach(manualInput('manual:lead1:owner1:nonce-1'))).ok, true)
  assert.equal(h.provider.calls.length, 1)
  // Reopened dialog with a fresh nonce, identical content: held for confirm.
  const repeat = await dispatch.dispatchOutreach(manualInput('manual:lead1:owner1:nonce-2'))
  assert.equal(repeat.ok, false)
  assert.equal(repeat.reason, 'DUPLICATE_CONFIRMATION_REQUIRED')
  assert.equal(h.provider.calls.length, 1)
  // Explicit confirmation sends exactly one more.
  const confirmed = await dispatch.dispatchOutreach({
    ...manualInput('manual:lead1:owner1:nonce-2'), confirmDuplicate: true,
  })
  assert.equal(confirmed.ok, true)
  assert.equal(h.provider.calls.length, 2)
})

test('3H-8 operation id reused with different content is rejected, nothing sent', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<Dispatch>('lib/server/dispatch.js')
  assert.equal((await dispatch.dispatchOutreach(manualInput('manual:lead1:owner1:nonce-1'))).ok, true)
  const reused = await dispatch.dispatchOutreach(
    manualInput('manual:lead1:owner1:nonce-1', 'Different subject'),
  )
  assert.equal(reused.ok, false)
  assert.equal(reused.reason, 'IDEMPOTENCY_KEY_REUSED')
  assert.equal(h.provider.calls.length, 1)
})

// ── Section 3: uncertain reconciliation ─────────────────────────────────────

async function seedUncertain(
  h: Harness,
  overrides: Record<string, unknown> = {},
) {
  await h.prisma.emailLog.create({
    data: {
      id: 'log-unc', workspaceId: 'ws1', brandId: 'brand1', leadId: 'lead1',
      ownerId: 'owner1', senderAccountId: 'snd1', to: 'lea.dee@example.com',
      subject: 'Hi', body: 'Body', status: 'FAILED', outcome: 'UNCERTAIN',
      source: 'MANUAL', provider: 'gmail', idempotencyKey: 'k-unc',
      uncertainAt: new Date(), createdAt: new Date(),
      ...overrides,
    },
  })
}

test('3H-9 an active sending claim cannot be reconciled; an abandoned one can', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await seedUncertain(h, { status: 'SCHEDULED', createdAt: new Date() })
  const uncertain = h.load<Uncertain>('lib/server/uncertain.js')
  const active = await uncertain.resolveUncertainSend({
    id: 'log-unc', workspaceId: 'ws1', actorUserId: 'admin1',
    resolution: 'NOT_SENT', note: 'Checked Gmail records carefully',
  })
  assert.deepEqual(active, { ok: false, reason: 'ACTIVE_CLAIM' })
  assert.equal(h.prisma.emailLog.rows[0]!['outcome'], 'UNCERTAIN')

  const h2 = createHarness()
  await seedBasics(h2.prisma)
  await seedUncertain(h2, {
    status: 'SCHEDULED', createdAt: new Date(Date.now() - HOUR),
  })
  const uncertain2 = h2.load<Uncertain>('lib/server/uncertain.js')
  const abandoned = await uncertain2.resolveUncertainSend({
    id: 'log-unc', workspaceId: 'ws1', actorUserId: 'admin1',
    resolution: 'ACCEPTED', note: 'Found it in Gmail Sent with message id',
    providerMessageId: 'gmail-msg-9',
  })
  assert.equal(abandoned.ok, true)
  assert.equal(h2.prisma.emailLog.rows[0]!['status'], 'SENT')
  assert.equal(h2.prisma.emailLog.rows[0]!['providerMessageId'], 'gmail-msg-9')
})

test('3H-10 two reconciliations: one wins, quota released exactly once', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await seedUncertain(h)
  await h.prisma.senderAccountDayUsage.create({
    data: {
      id: 'usage1', workspaceId: 'ws1', senderAccountId: 'snd1',
      day: new Date().toISOString().slice(0, 10), count: 1,
    },
  })
  const uncertain = h.load<Uncertain>('lib/server/uncertain.js')
  const input = {
    id: 'log-unc', workspaceId: 'ws1', actorUserId: 'admin1',
    resolution: 'NOT_SENT' as const, note: 'Provider proves it was not accepted',
  }
  const [a, b] = await Promise.all([
    uncertain.resolveUncertainSend(input),
    uncertain.resolveUncertainSend({ ...input, actorUserId: 'admin1' }),
  ])
  assert.equal([a, b].filter((r) => r.ok).length, 1)
  assert.equal(h.prisma.senderAccountDayUsage.rows[0]!['count'], 0)
  assert.equal(h.prisma.activityLog.rows.length, 1, 'one evidence record')
})

test('3H-11 accepted reconciliation restores follow-ups skipped as uncertain', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.outreachBatch.create({
    data: {
      id: 'b1', workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1',
      createdById: 'owner1', name: 'B', state: 'COMPLETED',
      senderAccountId: 'snd1', senderBrandId: 'brand1', approvalVersion: 1,
      approvedAt: new Date(), approvedById: 'owner1',
      createdAt: new Date(), updatedAt: new Date(),
    },
  })
  await h.prisma.batchStep.create({ data: { id: 'bs1', batchId: 'b1', stepNumber: 1, delayDays: 0, subject: 'Hi', body: 'One' } })
  await h.prisma.batchStep.create({ data: { id: 'bs2', batchId: 'b1', stepNumber: 2, delayDays: 3, subject: 'Again', body: 'Two' } })
  await h.prisma.batchRecipient.create({
    data: { id: 'r1', brandId: 'brand1', batchId: 'b1', leadId: 'lead1', leadEmail: 'lea.dee@example.com', leadName: 'Lea Dee' },
  })
  await h.prisma.batchRecipientStep.create({
    data: { id: 'rs1', brandId: 'brand1', recipientId: 'r1', stepNumber: 1, state: 'FAILED', stopReason: 'UNCERTAIN: timeout', dueAt: new Date() },
  })
  await h.prisma.batchRecipientStep.create({
    data: { id: 'rs2', brandId: 'brand1', recipientId: 'r1', stepNumber: 2, state: 'SKIPPED', stopReason: 'PREVIOUS_STEP_FAILED' },
  })
  await seedUncertain(h, { batchId: 'b1', batchStepNumber: 1, source: 'SEQUENCE_INITIAL' })
  const uncertain = h.load<Uncertain>('lib/server/uncertain.js')
  const result = await uncertain.resolveUncertainSend({
    id: 'log-unc', workspaceId: 'ws1', actorUserId: 'admin1',
    resolution: 'ACCEPTED', note: 'Gmail Sent proves acceptance',
  })
  assert.equal(result.ok, true)
  const steps = Object.fromEntries(
    h.prisma.batchRecipientStep.rows.map((r) => [r['id'], r]),
  )
  assert.equal(steps['rs1']!['state'], 'SENT')
  assert.equal(steps['rs2']!['state'], 'PENDING', 'follow-up restored, not lost')
  assert.ok(steps['rs2']!['dueAt'], 'follow-up rescheduled from acceptance')
  assert.equal(h.prisma.outreachBatch.rows[0]!['state'], 'SCHEDULED')
})

// ── Section 4: automatic daily-limit recovery ───────────────────────────────

test('3H-12 only legacy threshold pauses auto-resume; user pause/cancel/reapproval never do', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const mk = (id: string, state: string, pausedReason: string | null) =>
    h.prisma.outreachBatch.create({
      data: {
        id, workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1',
        createdById: 'owner1', name: id, state, pausedReason,
        senderAccountId: 'snd1', senderBrandId: 'brand1', approvalVersion: 1,
        createdAt: new Date(), updatedAt: new Date(),
      },
    })
  await mk('b-threshold', 'PAUSED_SENDER_CHANGE_REQUIRED', 'SENDER_THRESHOLD_REACHED')
  await mk('b-user', 'PAUSED_BY_USER', 'BATCH_PAUSED_BY_USER')
  await mk('b-cancelled', 'CANCELLED', null)
  await mk('b-reapproval', 'PAUSED_SENDER_CHANGE_REQUIRED', 'SENDER_CHANGED_REAPPROVAL_REQUIRED')
  const worker = h.load<Worker>('lib/server/worker.js')
  assert.equal(await worker.resumeThresholdPausedBatches(), 1)
  const states = Object.fromEntries(
    h.prisma.outreachBatch.rows.map((r) => [r['id'], r['state']]),
  )
  assert.equal(states['b-threshold'], 'SCHEDULED')
  assert.equal(states['b-user'], 'PAUSED_BY_USER')
  assert.equal(states['b-cancelled'], 'CANCELLED')
  assert.equal(states['b-reapproval'], 'PAUSED_SENDER_CHANGE_REQUIRED')
})

test('3H-13 quota deferrals stagger after midnight instead of bursting', () => {
  const h = createHarness()
  const worker = h.load<Worker>('lib/server/worker.js')
  const midnight = new Date('2026-12-27T00:00:00Z')
  const times = Array.from({ length: 50 }, (_, i) =>
    worker.quotaDeferralTime(`item-${i}`, midnight).getTime(),
  )
  assert.ok(times.every((t) => t >= midnight.getTime()))
  assert.ok(times.every((t) => t < midnight.getTime() + 2 * HOUR))
  assert.ok(new Set(times).size > 10, 'wake times are spread, not one burst')
  assert.equal(
    worker.quotaDeferralTime('item-1', midnight).getTime(),
    worker.quotaDeferralTime('item-1', midnight).getTime(),
    'deterministic per item',
  )
})

test('3H-14 lease renewal is capped so a hung send cannot hold work forever', () => {
  const h = createHarness()
  const worker = h.load<Worker>('lib/server/worker.js')
  assert.equal(worker.MAX_LEASE_RENEWAL_MS, 10 * 60 * 1000)
  assert.ok(worker.MAX_LEASE_RENEWAL_MS > worker.LEASE_MS)
})

test('two tabs with different operation ids cannot dispatch an identical message concurrently', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<Dispatch>('lib/server/dispatch.js')
  const results = await Promise.all(['tab-a', 'tab-b'].map(key => dispatch.dispatchOutreach(manualInput(key))))
  assert.equal(results.filter(result => result.ok).length, 1)
  assert.equal(h.provider.calls.length, 1)
  assert.equal(h.prisma.senderAccountDayUsage.rows[0]!['count'], 1)
  assert.equal(h.prisma.emailLog.rows.length, 1)
})

test('confirmation cannot override unresolved delivery, even after the repeat window', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<Dispatch>('lib/server/dispatch.js')
  h.provider.behaviour = 'timeout'
  await dispatch.dispatchOutreach(manualInput('original'))
  h.prisma.emailLog.rows[0]!['createdAt'] = new Date(0)
  const result = await dispatch.dispatchOutreach({ ...manualInput('second-tab'), confirmDuplicate: true })
  assert.equal(result.outcome, 'UNCERTAIN')
  assert.equal(h.provider.calls.length, 1)
})

test('an unresolved log with a live batch worker lease cannot be reconciled', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await seedUncertain(h, { batchId: 'b1', batchStepNumber: 1 })
  await h.prisma.sendWorkItem.create({ data: {
    workspaceId: 'ws1', batchId: 'b1', leadId: 'lead1', batchStepNumber: 1,
    state: 'CLAIMED', leaseExpiresAt: new Date(Date.now() + HOUR),
  } })
  const uncertain = h.load<Uncertain>('lib/server/uncertain.js')
  assert.deepEqual(await uncertain.resolveUncertainSend({
    id: 'log-unc', workspaceId: 'ws1', actorUserId: 'admin1',
    resolution: 'NOT_SENT', note: 'Attempt during processing',
  }), { ok: false, reason: 'ACTIVE_CLAIM' })
  assert.equal(h.prisma.emailLog.rows[0]!['outcome'], 'UNCERTAIN')
})

test('a rejected consent cannot revoke an active replacement grant', async () => {
  const h = createHarness()
  await seedMailbox(h)
  const mailbox = h.load<Mailbox>('lib/email/mailbox/gmail.js')
  const calls: string[] = []
  gmailFetchOk(calls)
  const result = await mailbox.revokeGrantIfNotStored({
    senderAccountId: 'snd1', ownerId: 'owner1', workspaceId: 'ws1', refreshToken: 'older-token',
  })
  assert.equal(result.revoked, false)
  assert.deepEqual(calls, [])
})

test('a failed audit write rolls back both reconciliation and quota release', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await seedUncertain(h)
  await h.prisma.senderAccountDayUsage.create({ data: {
    workspaceId: 'ws1', senderAccountId: 'snd1', day: new Date().toISOString().slice(0, 10), count: 1,
  } })
  const uncertain = h.load<Uncertain>('lib/server/uncertain.js')
  h.prisma.activityLog.create = async () => { throw new Error('simulated audit failure') }
  await assert.rejects(uncertain.resolveUncertainSend({
    id: 'log-unc', workspaceId: 'ws1', actorUserId: 'admin1',
    resolution: 'NOT_SENT', note: 'Checked the mailbox history',
  }), /simulated audit failure/)
  assert.equal(h.prisma.emailLog.rows[0]!['outcome'], 'UNCERTAIN')
  assert.equal(h.prisma.senderAccountDayUsage.rows[0]!['count'], 1)
})
