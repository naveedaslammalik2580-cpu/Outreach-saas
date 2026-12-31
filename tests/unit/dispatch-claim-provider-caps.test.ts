/**
 * Atomic pre-send claims with a fake database and provider.
 * What the fake cannot prove: genuine Postgres row locking. The conditional
 * updates and unique keys exercised here are the same statements production
 * runs, and their atomicity under real concurrency is Postgres's guarantee,
 * not the fake's.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { createHarness, seedBasics } from './helpers/service-harness'

const ROOT = path.resolve(__dirname, '..', '..', '..')
// ── dispatch claim ──────────────────────────────────────────────────────────

const dispatchInput = {
  brandId: 'brand1',
  workspaceId: 'ws1',
  ownerId: 'owner1',
  leadId: 'lead1',
  senderAccountId: 'snd1',
  subject: 'Hello',
  body: 'Body',
  source: 'MANUAL' as never,
  idempotencyKey: 'claim-key',
}

test('concurrent same-key dispatches send exactly once', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const [a, b] = await Promise.all([
    dispatch.dispatchOutreach(dispatchInput),
    dispatch.dispatchOutreach(dispatchInput),
  ])

  assert.equal(h.provider.calls.length, 1, 'only the claim winner reaches the provider')
  assert.equal(h.prisma.emailLog.rows.length, 1, 'one log row for one logical send')
  const winner = a.ok ? a : b
  const loser = a.ok ? b : a
  assert.equal(winner.ok, true)
  assert.equal(winner.outcome, 'ACCEPTED')
  // The loser either met the in-flight claim (UNCERTAIN) or arrived after
  // finalisation and replayed the result — never a second send.
  assert.ok(
    loser.outcome === 'UNCERTAIN' || loser.outcome === 'ACCEPTED',
    `loser outcome was ${loser.outcome}`,
  )
  assert.equal(loser.emailLogId, winner.emailLogId, 'both name the same log row')

  const log = h.prisma.emailLog.rows[0]!
  assert.equal(log['status'], 'SENT')
  assert.equal(log['outcome'], 'ACCEPTED')

  const usage = h.prisma.senderAccountDayUsage.rows[0]!
  assert.equal(usage['count'], 1, 'one accepted send; the loser released its reservation')
})

test('a claimed row left by a crash is returned UNCERTAIN and never resent', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  // The state a crash after provider acceptance leaves behind: claimed
  // (SCHEDULED) and unresolved (UNCERTAIN), tokens already recorded.
  await h.prisma.emailLog.create({
    data: {
      id: 'claimed1',
      brandId: 'brand1',
      workspaceId: 'ws1',
      leadId: 'lead1',
      ownerId: 'owner1',
      sentById: 'owner1',
      senderAccountId: 'snd1',
      to: 'lea.dee@example.com',
      from: 'Owner Sender <owner-sender@example.com>',
      subject: 'Hello',
      body: 'Body',
      status: 'SCHEDULED',
      outcome: 'UNCERTAIN',
      uncertainAt: new Date(),
      source: 'MANUAL',
      idempotencyKey: 'claim-key',
      unsubscribeToken: 'token-from-the-claim',
    },
  })
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const result = await dispatch.dispatchOutreach(dispatchInput)

  assert.equal(result.ok, false)
  assert.equal(result.outcome, 'UNCERTAIN')
  assert.equal(result.reason, 'PROVIDER_UNCERTAIN')
  assert.equal(result.emailLogId, 'claimed1')
  assert.equal(h.provider.calls.length, 0, 'a retry must not blindly duplicate')
  assert.equal(h.prisma.senderAccountDayUsage.rows.length, 0, 'no capacity was taken')
})

test('the claim is written before the provider call and finalised conditionally', () => {
  // Normalize CRLF/CR to LF: on Windows checkouts source files carry \r\n, and
  // the multi-line regex below must not depend on that.
  const source = fs.readFileSync(path.join(ROOT, 'lib', 'server', 'dispatch.ts'), 'utf8').replace(/\r\n?/g, '\n')
  const log = fs.readFileSync(path.join(ROOT, 'lib', 'server', 'dispatchLog.ts'), 'utf8').replace(/\r\n?/g, '\n')
  const claimAt = source.indexOf('return writeLog(input, fields, reservedAt, tx)')
  const batchClaimAt = source.indexOf('await writeLog(input, fields, reservedAt, prisma)')
  const providerAt = source.indexOf('providerResult = await dispatchToProvider({')
  assert.ok(claimAt !== -1 && batchClaimAt !== -1 && providerAt !== -1 && Math.max(claimAt, batchClaimAt) < providerAt,
    'the EmailLog claim must be created before the provider is called')
  assert.match(source, /status: 'SCHEDULED',\n\s+outcome: SendOutcome\.UNCERTAIN/,
    'the claimed state is SCHEDULED + UNCERTAIN')
  assert.match(log, /where: \{ id: claimId, status: 'SCHEDULED', outcome: SendOutcome\.UNCERTAIN \}/,
    'finalisation only moves a row still in the claimed state')
})
