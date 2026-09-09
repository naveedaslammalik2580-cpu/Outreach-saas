/**
 * Regression cover for the Phase 5 completion pass.
 *
 * Import bypass closure, legacy dispatch paths, uncertain-send handling and
 * password-reset revocation — all through the real modules with I/O replaced.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createHarness, seedBasics } from './helpers/service-harness'
import { req, reset, getDb, uploadWorkbook, IDS } from './helpers/mock-api'
import { buildSimpleWorkbook, workbookFile } from '../fixtures/xlsx'

// ── import bypass is closed ─────────────────────────────────────────────────

test('the parsed-row import endpoint refuses rather than accepting them', () => {
  reset('user')
  const result = req('POST', '/api/leads/import', {
    leads: [{ email: 'smuggled@example.com', firstName: 'S' }],
  })

  assert.equal(result.status, 410, 'the bypass is explicitly retired, not merely missing')
  assert.equal(
    getDb().leads.some((l) => l.email === 'smuggled@example.com'),
    false,
    'nothing was created',
  )
})

test('the client sends a workbook as multipart, not JSON', async () => {
  const h = createHarness()
  const api = h.load<typeof import('@/lib/client/api')>('lib/client/api.js')

  // Capture what the transport actually hands to fetch.
  let captured: RequestInit | undefined
  const original = globalThis.fetch
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    captured = init
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 })
  }) as typeof fetch

  try {
    const form = new FormData()
    form.append('file', workbookFile(buildSimpleWorkbook(['Email'], [['a@example.com']])))
    await api.apiRequest('POST', '/api/leads/import/preview', form)
  } finally {
    globalThis.fetch = original
  }

  assert.ok(captured, 'the request reached the transport')
  const headers = (captured?.headers ?? {}) as Record<string, string>
  assert.equal(
    headers['Content-Type'],
    undefined,
    'no forced JSON content type — the browser must set the multipart boundary',
  )
  assert.ok(captured?.body instanceof FormData, 'the FormData body is passed through intact')
})

test('a JSON request still carries a JSON content type', async () => {
  const h = createHarness()
  const api = h.load<typeof import('@/lib/client/api')>('lib/client/api.js')

  let captured: RequestInit | undefined
  const original = globalThis.fetch
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    captured = init
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 })
  }) as typeof fetch

  try {
    await api.apiRequest('POST', '/api/leads', { email: 'a@example.com' })
  } finally {
    globalThis.fetch = original
  }

  const headers = (captured?.headers ?? {}) as Record<string, string>
  assert.equal(headers['Content-Type'], 'application/json')
})

// ── preview / confirm lifecycle ─────────────────────────────────────────────

async function preview(rows: string[][], targetUserId?: string) {
  const form = new FormData()
  form.append('file', workbookFile(buildSimpleWorkbook(['Email', 'First Name'], rows)))
  if (targetUserId) form.append('targetUserId', targetUserId)
  return uploadWorkbook('POST', '/api/leads/import/preview', form)
}

test('confirming the same preview twice creates the leads once', async () => {
  reset('user')
  const result = await preview([['once@example.com', 'Once']])
  const previewId = (result?.payload as any).data.previewId

  const first = req('POST', '/api/leads/import/confirm', { previewId })
  const second = req('POST', '/api/leads/import/confirm', { previewId })

  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.equal((first.payload as any).data.imported, 1)
  assert.equal(
    (second.payload as any).data.imported,
    1,
    'the repeat replays the first outcome rather than importing again',
  )
  assert.equal(getDb().leads.filter((l) => l.email === 'once@example.com').length, 1)
})

test('another user cannot confirm somebody else’s preview', async () => {
  reset('user')
  const result = await preview([['mine@example.com', 'Mine']])
  const previewId = (result?.payload as any).data.previewId

  // Switch to the admin and try to confirm the member's preview.
  reset('admin')
  const stolen = req('POST', '/api/leads/import/confirm', { previewId })
  assert.equal(stolen.status, 404, 'reported missing rather than forbidden')
})

test('an expired preview is refused', async () => {
  reset('user')
  const result = await preview([['late@example.com', 'Late']])
  const previewId = (result?.payload as any).data.previewId

  const stored = getDb().importPreviews.find((p) => p.id === previewId)!
  stored.expiresAt = new Date(Date.now() - 1000).toISOString()

  const confirmed = req('POST', '/api/leads/import/confirm', { previewId })
  assert.equal(confirmed.status, 410)
})

test('a preview built for one workbook does not import another', async () => {
  reset('user')
  const first = await preview([['first@example.com', 'First']])
  const second = await preview([['second@example.com', 'Second']])

  const firstId = (first?.payload as any).data.previewId
  const secondId = (second?.payload as any).data.previewId
  assert.notEqual(firstId, secondId, 'each upload gets its own preview')

  req('POST', '/api/leads/import/confirm', { previewId: secondId })
  assert.equal(
    getDb().leads.some((l) => l.email === 'first@example.com'),
    false,
    'confirming one preview never imports the other workbook',
  )
})

test('a member cannot preview for another owner', async () => {
  reset('user')
  const result = await preview([['x@example.com', 'X']], IDS.admin)
  assert.equal(result?.status, 403)
})

test('a workbook with no valid rows imports nothing', async () => {
  reset('user')
  const result = await preview([['not-an-email', 'Bad']])
  const previewId = (result?.payload as any).data.previewId

  const confirmed = req('POST', '/api/leads/import/confirm', { previewId })
  assert.equal(confirmed.status, 200)
  assert.equal((confirmed.payload as any).data.imported, 0)
})

test('every imported lead carries a normalized address', async () => {
  reset('user')
  const result = await preview([['  MiXeD.Case@Example.COM ', 'Mixed']])
  const previewId = (result?.payload as any).data.previewId
  req('POST', '/api/leads/import/confirm', { previewId })

  const created = getDb().leads.find((l) => l.email.includes('mixed.case'))
  assert.ok(created, 'the lead was created')
  assert.equal(created!.email, 'mixed.case@example.com', 'stored lowercased and trimmed')
})

// ── legacy dispatch paths go through the shared service ─────────────────────

test('the legacy sender adapter refuses a sender not assigned to the lead owner', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const sender = h.load<typeof import('@/lib/email/sender')>('lib/email/sender.js')

  // snd2 belongs to the admin; lead1 belongs to owner1.
  const result = await sender.sendEmail({
    to: 'lea.dee@example.com',
    senderAccountId: 'snd2',
    subject: 'Hi',
    body: 'Body',
    leadId: 'lead1',
    sentById: 'admin1',
  })

  assert.equal(result.success, false)
  assert.equal(result.reason, 'SENDER_NOT_ASSIGNED')
  assert.equal(h.provider.calls.length, 0, 'nothing reached the provider')
})

test('the legacy adapter attributes outreach to the lead owner, not the caller', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const sender = h.load<typeof import('@/lib/email/sender')>('lib/email/sender.js')

  await sender.sendEmail({
    to: 'lea.dee@example.com',
    senderAccountId: 'snd1',
    subject: 'Hi',
    body: 'Body',
    leadId: 'lead1',
    // An admin is operating, but the outreach belongs to the member.
    sentById: 'admin1',
    idempotencyKey: 'legacy-attrib',
  })

  const log = h.prisma.emailLog.rows[0]!
  assert.equal(log['ownerId'], 'owner1')
  assert.equal(log['sentById'], 'owner1')
  assert.equal(log['actingUserId'], 'admin1')
})

test('the legacy adapter consumes the same daily allowance', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const sender = h.load<typeof import('@/lib/email/sender')>('lib/email/sender.js')

  for (let i = 0; i < 10; i++) {
    const r = await sender.sendEmail({
      to: 'lea.dee@example.com',
      senderAccountId: 'snd1',
      subject: `M${i}`,
      body: 'Body',
      leadId: 'lead1',
      sentById: 'owner1',
      idempotencyKey: `legacy-${i}`,
    })
    assert.equal(r.success, true)
  }

  const eleventh = await sender.sendEmail({
    to: 'lea.dee@example.com',
    senderAccountId: 'snd1',
    subject: 'One too many',
    body: 'Body',
    leadId: 'lead1',
    sentById: 'owner1',
    idempotencyKey: 'legacy-extra',
  })
  assert.equal(eleventh.success, false)
  assert.equal(eleventh.reason, 'SENDER_THRESHOLD_REACHED')
})

test('the legacy adapter honours suppression', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.lead.update({ where: { id: 'lead1' }, data: { unsubscribed: true } })
  const sender = h.load<typeof import('@/lib/email/sender')>('lib/email/sender.js')

  const result = await sender.sendEmail({
    to: 'lea.dee@example.com',
    senderAccountId: 'snd1',
    subject: 'Hi',
    body: 'Body',
    leadId: 'lead1',
    sentById: 'owner1',
  })
  assert.equal(result.reason, 'LEAD_UNSUBSCRIBED')
  assert.equal(h.provider.calls.length, 0)
})

test('an unapproved campaign is blocked rather than sent', async () => {
  const h = createHarness()
  const approval = h.load<typeof import('@/lib/server/campaignApproval')>(
    'lib/server/campaignApproval.js',
  )

  const state = approval.evaluateCampaignApproval({
    subject: 'Hello',
    body: 'Body',
    senderAccountId: 'snd1',
    approvedAt: null,
    approvedSnapshot: null,
  })
  assert.equal(state.approved, false)
  assert.match(state.blockedReason ?? '', /not been approved/i)
})

test('editing an approved campaign requires a fresh approval', async () => {
  const h = createHarness()
  const approval = h.load<typeof import('@/lib/server/campaignApproval')>(
    'lib/server/campaignApproval.js',
  )

  const original = { subject: 'Hello', body: 'Body', senderAccountId: 'snd1' }
  const snapshot = approval.campaignSnapshot(original)

  assert.equal(
    approval.evaluateCampaignApproval({ ...original, approvedAt: new Date(), approvedSnapshot: snapshot })
      .approved,
    true,
  )

  const edited = approval.evaluateCampaignApproval({
    ...original,
    body: 'Rewritten body',
    approvedAt: new Date(),
    approvedSnapshot: snapshot,
  })
  assert.equal(edited.approved, false)
  assert.equal(edited.needsReapproval, true)
})

// ── uncertain outcomes ──────────────────────────────────────────────────────

test('an uncertain send is never retried by the classifier', async () => {
  const h = createHarness()
  const retry = h.load<typeof import('@/lib/server/retryPolicy')>('lib/server/retryPolicy.js')
  // PROVIDER_UNCERTAIN is not in the transient set, so it is not retryable.
  assert.equal(retry.classifyFailure('PROVIDER_UNCERTAIN', 'timeout').retryable, false)
})

test('an uncertain outcome keeps its reservation and is surfaced', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  h.provider.behaviour = 'timeout'
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  await dispatch.dispatchOutreach({
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hi',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'uncertain-1',
  })

  assert.equal(h.prisma.senderDayUsage.rows[0]!['reserved'], 1, 'capacity is not given back')
  const pending = await dispatch.listUncertainSends('ws1')
  assert.equal(pending.length, 1, 'the operator can see what needs reconciling')
})

test('replaying an uncertain send returns the existing attempt, not a new one', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  h.provider.behaviour = 'timeout'
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const input = {
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hi',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'uncertain-replay',
  }
  const first = await dispatch.dispatchOutreach(input)

  // A second attempt with the same key must not reach the provider again.
  h.provider.behaviour = 'accept'
  const second = await dispatch.dispatchOutreach(input)

  assert.equal(second.emailLogId, first.emailLogId)
  assert.equal(second.outcome, 'UNCERTAIN')
  assert.equal(h.provider.calls.length, 1, 'no second submission')
})

test('a lease expiring does not make an uncertain item claimable', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.sendWorkItem.create({
    data: {
      id: 'wi1',
      workspaceId: 'ws1',
      ownerId: 'owner1',
      leadId: 'lead1',
      senderAccountId: 'snd1',
      subject: 'S',
      body: 'B',
      state: 'UNCERTAIN',
      runAfter: new Date(Date.now() - 60_000),
      // A lease that expired long ago must still not resurrect it.
      leaseExpiresAt: new Date(Date.now() - 60_000),
      idempotencyKey: 'wi1',
    },
  })

  process.env['BACKGROUND_JOBS_ENABLED'] = 'true'
  const worker = h.load<typeof import('@/lib/server/worker')>('lib/server/worker.js')
  const result = await worker.runSendWorker({ workerId: 'w1' })
  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'

  assert.equal(result.claimed, 0, 'an uncertain item is never reclaimed as ordinary work')
  assert.equal(h.prisma.sendWorkItem.rows[0]!['state'], 'UNCERTAIN')
  assert.equal(h.provider.calls.length, 0)
})

test('the worker refuses to run while background jobs are disabled', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  process.env['BACKGROUND_JOBS_ENABLED'] = 'false'
  const worker = h.load<typeof import('@/lib/server/worker')>('lib/server/worker.js')

  const result = await worker.runSendWorker({ workerId: 'w1' })
  assert.equal(result.claimed, 0)
  assert.match(result.message ?? '', /disabled/i)
})

// ── password-reset revocation ───────────────────────────────────────────────

test('a credential issued before a reset is refused; one issued after is not', async () => {
  const h = createHarness()
  const session = h.load<typeof import('@/lib/auth/session')>('lib/auth/session.js')

  const resetAt = new Date('2026-06-01T12:00:00.000Z')
  const before = new Date('2026-06-01T11:59:59.000Z')
  const after = new Date('2026-06-01T12:00:01.000Z')

  assert.equal(session.isIssuedBeforeRevocation(before, resetAt), true)
  assert.equal(session.isIssuedBeforeRevocation(after, resetAt), false)
  assert.equal(
    session.isIssuedBeforeRevocation(resetAt, resetAt),
    false,
    'a credential obtained at the reset instant is the new one',
  )
})

test('a user who never reset keeps every session', async () => {
  const h = createHarness()
  const session = h.load<typeof import('@/lib/auth/session')>('lib/auth/session.js')
  assert.equal(session.isIssuedBeforeRevocation(new Date('2020-01-01'), null), false)
})

test('a credential with no issue time cannot be proven current', async () => {
  const h = createHarness()
  const session = h.load<typeof import('@/lib/auth/session')>('lib/auth/session.js')
  assert.equal(session.isIssuedBeforeRevocation(null, new Date()), true)
})

test('a JWT iat in the same second as the reset is treated as current', async () => {
  const h = createHarness()
  const session = h.load<typeof import('@/lib/auth/session')>('lib/auth/session.js')

  // jsonwebtoken truncates iat to whole seconds, so a token minted 400ms after
  // the reset carries the same second. Rounding up keeps it valid.
  const resetAt = new Date('2026-06-01T12:00:00.400Z')
  const iat = Math.floor(resetAt.getTime() / 1000)
  const issued = session.issuedAtFromClaim(iat)

  assert.equal(session.isIssuedBeforeRevocation(issued, resetAt), false)
  // A token from the previous second is still rejected.
  assert.equal(
    session.isIssuedBeforeRevocation(session.issuedAtFromClaim(iat - 1), resetAt),
    true,
  )
})

test('a malformed iat claim is not accepted as an issue time', async () => {
  const h = createHarness()
  const session = h.load<typeof import('@/lib/auth/session')>('lib/auth/session.js')
  assert.equal(session.issuedAtFromClaim(undefined), null)
  assert.equal(session.issuedAtFromClaim(Number.NaN), null)
})
