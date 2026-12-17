/**
 * Atomic pre-send claim (review finding 24) and per-workspace provider caps
 * with atomic reservation (review finding 22).
 *
 * Dispatch runs through the service harness (real dispatch, fake DB/provider);
 * provider caps run the real `sendEmail` with only the provider adapters,
 * recipient validation and the database replaced, as in
 * provider-failover-picker-templates.test.ts.
 *
 * What the fake cannot prove: genuine Postgres row locking. The conditional
 * updates and unique keys exercised here are the same statements production
 * runs, and their atomicity under real concurrency is Postgres's guarantee,
 * not the fake's.
 */
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { createHarness, seedBasics, type Harness } from './helpers/service-harness'

const ROOT = path.resolve(__dirname, '..', '..', '..')
const BUILD = path.resolve(__dirname, '..', '..')
const env = process.env as Record<string, string | undefined>
const today = () => new Date().toISOString().slice(0, 10)
const month = () => new Date().toISOString().slice(0, 7)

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
  const claimAt = source.indexOf('claim = await writeLog(input, {')
  const providerAt = source.indexOf('providerResult = await dispatchToProvider({')
  assert.ok(claimAt !== -1 && providerAt !== -1 && claimAt < providerAt,
    'the EmailLog claim must be created before the provider is called')
  assert.match(source, /status: 'SCHEDULED',\n\s+outcome: SendOutcome\.UNCERTAIN/,
    'the claimed state is SCHEDULED + UNCERTAIN')
  assert.match(source, /where: \{ id: claimId, status: 'SCHEDULED', outcome: SendOutcome\.UNCERTAIN \}/,
    'finalisation only moves a row still in the claimed state')
})

// ── provider caps ───────────────────────────────────────────────────────────

type Outcome = { success: boolean; providerMessageId?: string; error?: string; ambiguous?: boolean }
interface Rig {
  h: Harness
  calls: string[]
  brevo: Outcome
  resend: Outcome
  send: typeof import('@/lib/email/sendEmail')['sendEmail']
  mod: typeof import('@/lib/email/sendEmail')
}

function stub(rel: string, exports: object) {
  const file = path.join(BUILD, rel)
  require.cache[file] = { id: file, filename: file, loaded: true, exports } as NodeJS.Module
}

function rig(): Rig {
  const h = createHarness()
  const calls: string[] = []
  const state = { brevo: { success: true, providerMessageId: 'b-1' } as Outcome, resend: { success: true, providerMessageId: 'r-1' } as Outcome }
  stub('lib/email/providers/brevo.js', { sendViaBrevo: async () => { calls.push('brevo'); return state.brevo } })
  stub('lib/email/providers/resend.js', { sendViaResend: async () => { calls.push('resend'); return state.resend } })
  stub('lib/email/validateEmail.js', { validateEmail: async () => ({ valid: true }) })
  delete require.cache[path.join(BUILD, 'lib/email/sendEmail.js')]
  const mod = h.load<typeof import('@/lib/email/sendEmail')>('lib/email/sendEmail.js')
  return {
    h, calls, mod, send: mod.sendEmail,
    get brevo() { return state.brevo }, set brevo(v) { state.brevo = v },
    get resend() { return state.resend }, set resend(v) { state.resend = v },
  }
}

const message = { to: 'lead@example.invalid', from: 'Me <me@example.invalid>', subject: 's', html: '<p>h</p>', text: 't', workspaceId: 'ws1' }
const usageCount = (h: Harness, workspaceId: string | null, provider: string, periodKey: string) =>
  (h.prisma.emailUsage.rows.find(
    (r) => (r['workspaceId'] ?? null) === workspaceId && r['provider'] === provider && r['periodKey'] === periodKey,
  )?.['count'] as number | undefined) ?? 0

beforeEach(() => {
  env.EMAIL_DELIVERY_ENABLED = 'true'
  env.BREVO_API_KEY = 'brevo-test-key-not-real'
  env.RESEND_API_KEY = 're_test_key_not_real'
  delete env.BREVO_DAILY_LIMIT
  delete env.RESEND_DAILY_LIMIT
  delete env.RESEND_MONTHLY_LIMIT
  delete env.WORKSPACE_BREVO_DAILY_LIMIT
  delete env.WORKSPACE_RESEND_DAILY_LIMIT
  delete env.WORKSPACE_RESEND_MONTHLY_LIMIT
})

test('per-workspace cap isolates tenants: one workspace at its cap does not block another', async () => {
  const r = rig()
  env.BREVO_DAILY_LIMIT = '10'
  env.WORKSPACE_BREVO_DAILY_LIMIT = '1'

  const first = await r.send({ ...message, workspaceId: 'ws1', forceProvider: 'brevo' })
  assert.equal(first.success, true)

  const capped = await r.send({ ...message, workspaceId: 'ws1', forceProvider: 'brevo' })
  assert.equal(capped.success, false)
  assert.equal(capped.reason, 'quota_exhausted')
  assert.match(capped.error!, /Brevo workspace daily limit reached \(1\/1\)/)

  const other = await r.send({ ...message, workspaceId: 'ws2', forceProvider: 'brevo' })
  assert.equal(other.success, true, 'ws2 still has its own allowance')
  assert.deepEqual(r.calls, ['brevo', 'brevo'], 'the capped send never reached the provider')

  assert.equal(usageCount(r.h, 'ws1', 'brevo', today()), 1)
  assert.equal(usageCount(r.h, 'ws2', 'brevo', today()), 1)
  assert.equal(usageCount(r.h, null, 'brevo', today()), 2, 'the global row counts both tenants')
})

test('the global cap remains a second guard across all workspaces', async () => {
  const r = rig()
  env.BREVO_DAILY_LIMIT = '2'
  env.WORKSPACE_BREVO_DAILY_LIMIT = '10'
  r.h.prisma.emailUsage.rows.push({ id: 'g1', workspaceId: null, provider: 'brevo', periodKey: today(), count: 2 })

  const out = await r.send({ ...message, workspaceId: 'ws1', forceProvider: 'brevo' })
  assert.equal(out.success, false)
  assert.equal(out.reason, 'quota_exhausted')
  assert.match(out.error!, /Brevo daily limit reached \(2\/2\)/)
  assert.deepEqual(r.calls, [])
})

test('concurrent reservations cannot overshoot the workspace cap', async () => {
  const r = rig()
  env.BREVO_DAILY_LIMIT = '10'
  env.WORKSPACE_BREVO_DAILY_LIMIT = '2'

  const results = await Promise.all(
    Array.from({ length: 5 }, () => r.send({ ...message, workspaceId: 'ws1', forceProvider: 'brevo' as const })),
  )

  assert.equal(results.filter((x) => x.success).length, 2, 'exactly the cap succeeds')
  assert.equal(results.filter((x) => !x.success && x.reason === 'quota_exhausted').length, 3)
  assert.equal(r.calls.length, 2, 'only reserved sends reach the provider')
  assert.equal(usageCount(r.h, 'ws1', 'brevo', today()), 2)
  assert.equal(usageCount(r.h, null, 'brevo', today()), 2, 'global and workspace rows move together')
})

test('a usage read failure fails closed instead of counting as zero', async () => {
  const r = rig()
  r.h.prisma.emailUsage.findFirst = async () => { throw new Error('database unavailable') }

  const out = await r.send(message)
  assert.equal(out.success, false)
  assert.equal(out.reason, 'usage_check_failed')
  assert.match(out.error!, /usage could not be verified/)
  assert.deepEqual(r.calls, [], 'nothing is sent when usage cannot be verified')
})

test('a definite rejection releases the reservation; an ambiguous outcome keeps it', async () => {
  const r = rig()
  r.brevo = { success: false, error: 'Sender not verified' }
  const out = await r.send(message)
  assert.equal(out.provider, 'resend')
  assert.equal(usageCount(r.h, 'ws1', 'brevo', today()), 0, 'rejected Brevo send does not count for the workspace')
  assert.equal(usageCount(r.h, null, 'brevo', today()), 0, 'nor globally')
  assert.equal(usageCount(r.h, 'ws1', 'resend', today()), 1)
  assert.equal(usageCount(r.h, 'ws1', 'resend', month()), 1)
  assert.equal(usageCount(r.h, null, 'resend', today()), 1)
  assert.equal(usageCount(r.h, null, 'resend', month()), 1)

  const r2 = rig()
  r2.brevo = { success: false, error: 'socket hang up', ambiguous: true }
  const out2 = await r2.send(message)
  assert.equal(out2.ambiguous, true)
  assert.equal(usageCount(r2.h, 'ws1', 'brevo', today()), 1,
    'the message may have been accepted, so the reservation is kept')
  assert.equal(usageCount(r2.h, null, 'brevo', today()), 1)
})

test('account email usage is recorded against the global row only', async () => {
  const r = rig()
  await r.mod.recordProviderUsage('resend')
  assert.equal(usageCount(r.h, null, 'resend', today()), 1)
  assert.equal(usageCount(r.h, null, 'resend', month()), 1)
  assert.ok(r.h.prisma.emailUsage.rows.every((row) => (row['workspaceId'] ?? null) === null),
    'no workspace row is created for account email')
})

test('workspace caps default to the global caps', async () => {
  const r = rig()
  assert.equal(r.mod.workspaceBrevoDailyLimit(), 300)
  assert.equal(r.mod.workspaceResendDailyLimit(), 100)
  assert.equal(r.mod.workspaceResendMonthlyLimit(), 3000)
  env.BREVO_DAILY_LIMIT = '42'
  assert.equal(r.mod.workspaceBrevoDailyLimit(), 42, 'unset workspace cap follows the global cap')
  env.WORKSPACE_BREVO_DAILY_LIMIT = '7'
  assert.equal(r.mod.workspaceBrevoDailyLimit(), 7)
})
