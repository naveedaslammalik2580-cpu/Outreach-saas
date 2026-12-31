/**
 * Regression cover for the Phase 5 completion pass.
 *
 * Import bypass closure, legacy dispatch paths, uncertain-send handling and
 * password-reset revocation — all through the real modules with I/O replaced.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import path from 'node:path'
import { NextRequest } from 'next/server'
import { createHarness, seedBasics } from './helpers/service-harness'
import { buildSimpleWorkbook, workbookFile } from '../fixtures/xlsx'

let actorId = 'owner1'

function installAuth() {
  const authPath = path.resolve(__dirname, '../../lib/auth/withAuth.js')
  require.cache[authPath] = {
    id: authPath,
    filename: authPath,
    loaded: true,
    exports: {
      withAuth:
        (handler: (req: NextRequest, ctx: { userId: string; workspaceId: string }) => Promise<Response>) =>
          (req: NextRequest) => handler(req, { userId: actorId, workspaceId: 'ws1' }),
    },
  } as NodeJS.Module
}

// ── import bypass is closed ─────────────────────────────────────────────────

test('the parsed-row import endpoint refuses rather than accepting them', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  actorId = 'owner1'
  installAuth()
  const route = h.load<typeof import('@/app/api/leads/import/route')>('app/api/leads/import/route.js')

  const res = await route.POST(
    new NextRequest('http://localhost/api/leads/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leads: [{ email: 'smuggled@example.com', firstName: 'S' }] }),
    }),
  )

  assert.equal(res.status, 410, 'the bypass is explicitly retired, not merely missing')
  assert.equal(
    h.prisma.lead.rows.some((l) => l['email'] === 'smuggled@example.com'),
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

async function preview(
  h: ReturnType<typeof createHarness>,
  rows: string[][],
  targetUserId?: string,
) {
  const route = h.load<typeof import('@/app/api/leads/import/preview/route')>(
    'app/api/leads/import/preview/route.js',
  )
  const form = new FormData()
  form.append('file', workbookFile(buildSimpleWorkbook(['Email', 'First Name'], rows)))
  form.append('brandId', 'brand1')
  if (targetUserId) form.append('targetUserId', targetUserId)
  const res = await route.POST(
    new NextRequest('http://localhost/api/leads/import/preview', { method: 'POST', body: form }),
  )
  return { status: res.status, payload: (await res.json()) as any }
}

async function confirm(h: ReturnType<typeof createHarness>, previewId: string) {
  const route = h.load<typeof import('@/app/api/leads/import/confirm/route')>(
    'app/api/leads/import/confirm/route.js',
  )
  const res = await route.POST(
    new NextRequest('http://localhost/api/leads/import/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ previewId }),
    }),
  )
  return { status: res.status, payload: (await res.json()) as any }
}

test('confirming the same preview twice creates the leads once', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  actorId = 'owner1'
  installAuth()
  const result = await preview(h, [['once@example.com', 'Once']])
  const previewId = result.payload.data.previewId as string

  const first = await confirm(h, previewId)
  const second = await confirm(h, previewId)

  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.equal(first.payload.data.imported, 1)
  assert.equal(
    second.payload.data.imported,
    1,
    'the repeat replays the first outcome rather than importing again',
  )
  assert.equal(h.prisma.lead.rows.filter((l) => l['email'] === 'once@example.com').length, 1)
})

test('another user cannot confirm somebody else’s preview', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  actorId = 'owner1'
  installAuth()
  const result = await preview(h, [['mine@example.com', 'Mine']])
  const previewId = result.payload.data.previewId as string

  // Switch to the admin and try to confirm the member's preview.
  actorId = 'admin1'
  const stolen = await confirm(h, previewId)
  assert.equal(stolen.status, 404, 'reported missing rather than forbidden')
})

test('a new preview prunes only old unconfirmed previews for this uploader, brand and workspace', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  actorId = 'owner1'
  installAuth()
  const base = {
    workspaceId: 'ws1', brandId: 'brand1', createdById: actorId, confirmedAt: null,
    expiresAt: new Date(Date.now() - 2 * 86_400_000),
  }
  const keep = [
    { id: 'confirmed', confirmedAt: new Date() },
    { id: 'fresh', expiresAt: new Date(Date.now() + 60_000) },
    { id: 'recent', expiresAt: new Date(Date.now() - 60_000) },
    { id: 'other-owner', createdById: 'owner2' },
    { id: 'other-brand', brandId: 'brand2' },
    { id: 'other-workspace', workspaceId: 'ws2' },
  ]
  const rows = h.prisma.leadImportPreview.rows
  for (const item of keep) rows.push({ ...base, ...item })
  for (let i = 0; i < 21; i++) rows.push({ ...base, id: 'old-' + i })
  const result = await preview(h, [['fresh@example.invalid', 'Fresh']])
  const ids = h.prisma.leadImportPreview.rows.map(r => r['id'])
  assert.ok(ids.includes(result.payload.data.previewId))
  for (const item of keep) assert.ok(ids.includes(item.id), item.id)
  assert.equal(ids.filter(id => String(id).startsWith('old-')).length, 1)
})

test('an expired preview is refused', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  actorId = 'owner1'
  installAuth()
  const result = await preview(h, [['late@example.com', 'Late']])
  const previewId = result.payload.data.previewId as string

  const stored = h.prisma.leadImportPreview.rows.find((p) => p['id'] === previewId)!
  stored['expiresAt'] = new Date(Date.now() - 1000)

  const confirmed = await confirm(h, previewId)
  assert.equal(confirmed.status, 410)
})

test('a preview built for one workbook does not import another', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  actorId = 'owner1'
  installAuth()
  const first = await preview(h, [['first@example.com', 'First']])
  const second = await preview(h, [['second@example.com', 'Second']])

  const firstId = first.payload.data.previewId as string
  const secondId = second.payload.data.previewId as string
  assert.notEqual(firstId, secondId, 'each upload gets its own preview')

  await confirm(h, secondId)
  assert.equal(
    h.prisma.lead.rows.some((l) => l['email'] === 'first@example.com'),
    false,
    'confirming one preview never imports the other workbook',
  )
})

test('a member cannot preview for another owner', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  actorId = 'owner1'
  installAuth()
  const result = await preview(h, [['x@example.com', 'X']], 'admin1')
  assert.equal(result.status, 403)
})

test('a workbook with no valid rows imports nothing', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  actorId = 'owner1'
  installAuth()
  const result = await preview(h, [['not-an-email', 'Bad']])
  const previewId = result.payload.data.previewId as string

  const confirmed = await confirm(h, previewId)
  assert.equal(confirmed.status, 200)
  assert.equal(confirmed.payload.data.imported, 0)
})

test('every imported lead carries a normalized address', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  actorId = 'owner1'
  installAuth()
  const result = await preview(h, [['  MiXeD.Case@Example.COM ', 'Mixed']])
  const previewId = result.payload.data.previewId as string
  await confirm(h, previewId)

  const created = h.prisma.lead.rows.find((l) => String(l['email']).includes('mixed.case'))
  assert.ok(created, 'the lead was created')
  assert.equal(created!['email'], 'mixed.case@example.com', 'stored lowercased and trimmed')
})

// ── legacy dispatch paths go through the shared service ─────────────────────

test('the legacy sender adapter refuses a sender from outside the lead’s brand', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  await h.prisma.brand.create({ data: { id: 'brand2', workspaceId: 'ws1', name: 'Pentium Solution', slug: 'pentium-solution' } })
  await h.prisma.senderAccount.create({ data: { id: 'snd-b2', brandId: 'brand2', name: 'Other', email: 'other@example.com', ownerId: 'admin1', workspaceId: 'ws1', isActive: true, dailySent: 0, dailyLimit: 200 } })
  const sender = h.load<typeof import('@/lib/email/sender')>('lib/email/sender.js')

  // snd-b2 is on brand2; lead1 belongs to brand1.
  const result = await sender.sendEmail({
    to: 'lea.dee@example.com',
    senderAccountId: 'snd-b2',
    subject: 'Hi',
    body: 'Body',
    leadId: 'lead1',
    sentById: 'admin1',
  })

  assert.equal(result.success, false)
  assert.equal(result.reason, 'SENDER_WRONG_BRAND')
  assert.equal(h.provider.calls.length, 0, 'nothing reached the provider')
})

test('the legacy adapter refuses an admin using a member mailbox', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const sender = h.load<typeof import('@/lib/email/sender')>('lib/email/sender.js')

  const result = await sender.sendEmail({
    to: 'lea.dee@example.com',
    senderAccountId: 'snd1',
    subject: 'Hi',
    body: 'Body',
    leadId: 'lead1',
    // An admin is operating, but the outreach belongs to the member.
    sentById: 'admin1',
    idempotencyKey: 'legacy-attrib',
  })

  assert.equal(result.success, false)
  assert.equal(h.provider.calls.length, 0)
  assert.equal(h.prisma.emailLog.rows.length, 0)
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

test('legacy campaign sources and stale campaign IDs cannot dispatch or reserve capacity', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  const { dispatchOutreach } = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')
  for (const marker of [{ source: 'CAMPAIGN' }, { source: 'MANUAL', campaignId: 'old' }] as const) {
    const result = await dispatchOutreach({
      workspaceId: 'ws1', brandId: 'brand1', ownerId: 'owner1', leadId: 'lead1',
      senderAccountId: 'snd1', subject: 'Test', body: 'Body', idempotencyKey: 'retired', ...marker,
    })
    assert.equal(result.reason, 'CAMPAIGN_RETIRED')
  }
  assert.equal(h.prisma.senderAccountDayUsage.rows.length, 0)
  assert.equal(h.prisma.emailLog.rows.length, 0)
  assert.equal(h.provider.calls.length, 0)
})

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

  await dispatch.dispatchOutreach({ brandId: 'brand1',
    workspaceId: 'ws1',
    ownerId: 'owner1',
    leadId: 'lead1',
    senderAccountId: 'snd1',
    subject: 'Hi',
    body: 'Body',
    source: 'MANUAL' as never,
    idempotencyKey: 'uncertain-1',
  })

  assert.equal(h.prisma.senderAccountDayUsage.rows[0]!['count'], 1, 'capacity is not given back')
  const pending = await dispatch.listUncertainSends('ws1')
  assert.equal(pending.length, 1, 'the operator can see what needs reconciling')
})

test('replaying an uncertain send returns the existing attempt, not a new one', async () => {
  const h = createHarness()
  await seedBasics(h.prisma)
  h.provider.behaviour = 'timeout'
  const dispatch = h.load<typeof import('@/lib/server/dispatch')>('lib/server/dispatch.js')

  const input = { brandId: 'brand1',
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
