/**
 * Duplicate detection, ownership and cross-tenant isolation.
 *
 * These call the mock handlers directly, so a rule that is only enforced by
 * hiding a button would fail here.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { req, data, errorOf, reset, getDb, signIn, uploadWorkbook, IDS } from './helpers/mock-api'
import { buildSimpleWorkbook, workbookFile } from '../fixtures/xlsx'

/**
 * Runs the real import flow: build a genuine workbook, upload it for
 * server-side validation, then confirm the returned preview.
 *
 * Deliberately no shortcut. The old parsed-row endpoint is retired, and these
 * tests must exercise the path a user actually takes.
 */
async function importWorkbook(
  rows: Array<{ email: string; firstName?: string; company?: string }>,
  targetUserId?: string,
): Promise<{ status: number; summary: any; previewId?: string }> {
  const bytes = buildSimpleWorkbook(
    ['Email', 'First Name', 'Company'],
    rows.map((r) => [r.email, r.firstName ?? '', r.company ?? '']),
  )
  const form = new FormData()
  form.append('file', workbookFile(bytes))
  if (targetUserId) form.append('targetUserId', targetUserId)

  const preview = await uploadWorkbook('POST', '/api/leads/import/preview', form)
  if (!preview || preview.status >= 400) {
    return { status: preview?.status ?? 500, summary: null }
  }
  const previewId = (preview.payload as any).data.previewId
  const confirmed = req('POST', '/api/leads/import/confirm', { previewId })
  return { status: confirmed.status, summary: data(confirmed), previewId }
}

function leadsOf(userId: string) {
  return getDb().leads.filter((l) => l.ownerId === userId)
}

// ── per-user duplicate rules ────────────────────────────────────────────────

test('duplicate addresses inside one workbook are skipped once', async () => {
  reset('user')
  const { summary } = await importWorkbook([
    { email: 'dupe@example.com', firstName: 'A' },
    { email: 'DUPE@example.com', firstName: 'B' },
    { email: 'dupe@example.com', firstName: 'C' },
  ])
  assert.equal(summary.imported, 1)
  assert.equal(summary.duplicateInFile, 2, 'both repeats counted, only one row created')
})

test('an address the target user already owns is skipped', async () => {
  reset('user')
  const existing = leadsOf(IDS.user)[0]!
  const { summary } = await importWorkbook([{ email: existing.email }])
  assert.equal(summary.imported, 0)
  assert.equal(summary.duplicateForUser, 1)
})

test('the same address owned by another user is allowed', async () => {
  reset('admin')
  const adminLead = leadsOf(IDS.admin)[0]!
  const before = leadsOf(IDS.user).length

  const { summary } = await importWorkbook([{ email: adminLead.email }], IDS.user)

  assert.equal(summary.imported, 1, 'two users may each own the address')
  assert.equal(leadsOf(IDS.user).length, before + 1)
})

test("another user's lead is never deleted, merged or modified by an import", async () => {
  reset('admin')
  const adminLead = leadsOf(IDS.admin)[0]!
  const snapshot = JSON.stringify(adminLead)

  await importWorkbook(
    [{ email: adminLead.email, firstName: 'Overwrite', company: 'Hostile Co' }],
    IDS.user,
  )

  const after = getDb().leads.find((l) => l.id === adminLead.id)
  assert.equal(JSON.stringify(after), snapshot, 'untouched byte for byte')
})

test('admin import checks the selected target user, not the admin', async () => {
  reset('admin')
  const userLead = leadsOf(IDS.user)[0]!

  // The admin does not own this address, but the target user does.
  const forUser = await importWorkbook([{ email: userLead.email }], IDS.user)
  assert.equal(forUser.summary.duplicateForUser, 1)

  // Same address imported for the admin is new to them.
  const forAdmin = await importWorkbook([{ email: userLead.email }])
  assert.equal(forAdmin.summary.imported, 1)
})

test('a member cannot import into another owner to bypass scope', async () => {
  reset('user')
  const attempt = await importWorkbook([{ email: 'x@example.com' }], IDS.admin)
  assert.equal(attempt.status, 403)
  assert.equal(leadsOf(IDS.admin).some((l) => l.email === 'x@example.com'), false)
})

test('import context exposes cross-user hints to admins only, as addresses', () => {
  reset('admin')
  const asAdmin = data(req('POST', '/api/leads/import/context', { targetUserId: IDS.user }))
  assert.ok(asAdmin.otherUserEmails.length > 0)
  assert.ok(
    asAdmin.otherUserEmails.every((e: string) => typeof e === 'string'),
    'addresses only — no lead records',
  )

  reset('user')
  const asUser = data(req('POST', '/api/leads/import/context', {}))
  assert.deepEqual(asUser.otherUserEmails, [], 'members get no cross-user hint at all')
})

test('confirm-time duplicate checks see state that changed since preview', async () => {
  reset('user')
  const email = 'racy@example.com'

  // Preview would have said "new"; another import lands first.
  assert.equal((await importWorkbook([{ email }])).summary.imported, 1)

  // The confirm re-checks rather than trusting the earlier classification.
  const second = await importWorkbook([{ email }])
  assert.equal(second.summary.imported, 0)
  assert.equal(second.summary.duplicateForUser, 1)
  assert.equal(getDb().leads.filter((l) => l.ownerId === IDS.user && l.email === email).length, 1)
})

test('import creates no outbound email', async () => {
  reset('user')
  const before = getDb().emails.length
  await importWorkbook([{ email: 'quiet@example.com' }])
  assert.equal(getDb().emails.length, before, 'importing never queues a message')
})

// ── reassignment ────────────────────────────────────────────────────────────

test('conflicting reassignment returns 409 with no partial mutation', async () => {
  reset('admin')
  const userLead = leadsOf(IDS.user)[0]!
  // Give the admin the same address so a move would collide.
  await importWorkbook([{ email: userLead.email }])

  const before = JSON.stringify(getDb().leads.find((l) => l.id === userLead.id))
  const result = req('PATCH', `/api/leads/${userLead.id}`, { ownerId: IDS.admin })

  assert.equal(result.status, 409)
  assert.match(errorOf(result), /already owns a lead/i)
  assert.equal(JSON.stringify(getDb().leads.find((l) => l.id === userLead.id)), before)
})

test('non-conflicting reassignment moves ownership without rewriting history', () => {
  reset('admin')
  const lead = leadsOf(IDS.user).find((l) => !leadsOf(IDS.admin).some((a) => a.email === l.email))!
  const historic = getDb().emails.filter((e) => e.leadId === lead.id)
  const before = historic.map((e) => ({ id: e.id, sentById: e.sentById, ownerId: e.ownerId }))

  const result = req('PATCH', `/api/leads/${lead.id}`, { ownerId: IDS.admin })
  assert.equal(result.status, 200)
  assert.equal(getDb().leads.find((l) => l.id === lead.id)!.ownerId, IDS.admin)

  const after = getDb()
    .emails.filter((e) => before.some((b) => b.id === e.id))
    .map((e) => ({ id: e.id, sentById: e.sentById, ownerId: e.ownerId }))
  assert.deepEqual(after, before, 'historical send attribution is preserved')
})

test('a member cannot reassign a lead at all', () => {
  reset('user')
  const lead = leadsOf(IDS.user)[0]!
  assert.equal(req('PATCH', `/api/leads/${lead.id}`, { ownerId: IDS.admin }).status, 403)
})

// ── collection scoping across every resource ────────────────────────────────

const MEMBER_SCOPED: Array<{ path: string; owner: (row: any) => string }> = [
  { path: '/api/leads?limit=500', owner: (r) => r.ownerId },
  { path: '/api/campaigns?limit=100', owner: (r) => r.ownerId },
  { path: '/api/templates?limit=100', owner: (r) => r.ownerId },
  { path: '/api/batches?limit=100', owner: (r) => r.ownerId },
]

for (const resource of MEMBER_SCOPED) {
  test(`a member sees only their own rows from ${resource.path.split('?')[0]}`, () => {
    reset('user')
    const rows = data(req('GET', resource.path)).items as any[]
    assert.ok(rows.length > 0, 'fixture has rows to check')
    assert.ok(rows.every((row) => resource.owner(row) === IDS.user))
  })
}

test('a member sees every sender on their brands, whoever created it, and none elsewhere', () => {
  reset('user')
  const rows = data(req('GET', '/api/sender-accounts?limit=100')).items as any[]
  const myBrands = getDb().brandMemberships.filter((m) => m.userId === IDS.user).map((m) => m.brandId)
  assert.ok(rows.some((row) => row.ownerId !== IDS.user), 'an admin-created sender is visible')
  assert.ok(rows.every((row) => myBrands.includes(row.brandId)))
})

test('member-scoped list endpoints for follow-ups, emails and notifications', () => {
  reset('user')
  assert.ok(data(req('GET', '/api/followups')).every((f: any) => f.userId === IDS.user))
  assert.ok(
    data(req('GET', '/api/emails?limit=500')).items.every((e: any) => e.ownerId === IDS.user),
  )
  assert.ok(data(req('GET', '/api/notifications')).items.every((n: any) => n.userId === IDS.user))
})

test('counts, search and filters stay within the caller’s own rows', () => {
  reset('user')
  const replies = data(req('GET', '/api/leads/replies'))
  assert.ok(replies.items.every((l: any) => l.ownerId === IDS.user))
  assert.equal(data(req('GET', '/api/leads/replies/count')).count, replies.pagination.total)

  const searched = data(req('GET', '/api/leads?q=a&limit=500')).items as any[]
  assert.ok(searched.every((l: any) => l.ownerId === IDS.user))

  const staged = data(req('GET', '/api/leads?stage=NEW&limit=500')).items as any[]
  assert.ok(staged.every((l: any) => l.ownerId === IDS.user && l.stage === 'NEW'))
})

test('a member cannot filter any collection by another user', () => {
  reset('user')
  assert.equal(req('GET', `/api/leads?ownerId=${IDS.admin}`).status, 403)
  assert.equal(req('GET', `/api/batches?userId=${IDS.admin}`).status, 403)
  assert.equal(req('GET', `/api/emails?sentById=${IDS.admin}`).status, 403)
  assert.equal(req('GET', `/api/performance?userId=${IDS.admin}`).status, 403)
})

test("another user's records read as 404, not 403, so existence stays private", () => {
  reset('user')
  const adminLead = leadsOf(IDS.admin)[0]!
  assert.equal(req('GET', `/api/leads/${adminLead.id}`).status, 404)
  assert.equal(req('GET', '/api/batches/bat_0003').status, 404)
  assert.equal(req('GET', '/api/sender-accounts/snd_0001').status, 404)
  assert.equal(req('PATCH', '/api/sender-accounts/snd_0001', { name: 'Hijack' }).status, 404)
  assert.equal(req('DELETE', '/api/sender-accounts/snd_0001').status, 404)
})

test('admin-only endpoints answer 403 for members', () => {
  reset('user')
  assert.equal(req('PATCH', '/api/workspace/plan', { plan: 'FREE' }).status, 403)
  assert.equal(
    req('POST', '/api/workspace/members', { name: 'x', email: 'x@example.com', password: 'password123' }).status,
    403,
  )
  assert.equal(req('PATCH', `/api/workspace/members/${IDS.second}/sender`, { senderAccountId: 'snd_0001' }).status, 403)
})

// ── cross-workspace isolation ───────────────────────────────────────────────

test('an admin never sees another workspace’s records', () => {
  reset('admin')
  const leads = data(req('GET', '/api/leads?limit=500')).items as any[]
  assert.ok(
    leads.every((l) => l.workspaceId === 'ws_demo_0001'),
    'no lead from the second tenant leaks in',
  )
  assert.equal(
    leads.some((l) => l.id === 'lead_other_0001'),
    false,
  )
  assert.equal(req('GET', '/api/leads/lead_other_0001').status, 404)
})

test('an admin of another workspace sees only their own tenant', () => {
  reset('otherWorkspaceAdmin')
  const leads = data(req('GET', '/api/leads?limit=500')).items as any[]
  assert.equal(leads.length, 1)
  assert.equal(leads[0]!.id, 'lead_other_0001')

  // And cannot reach into the primary workspace.
  reset('admin')
  const primaryLead = leadsOf(IDS.user)[0]!
  signIn(IDS.otherWorkspaceAdmin)
  assert.equal(req('GET', `/api/leads/${primaryLead.id}`).status, 404)
})

test('an admin cannot target a user outside their workspace', async () => {
  reset('admin')
  const attempt = await importWorkbook([{ email: 'cross@example.com' }], IDS.otherWorkspaceAdmin)
  assert.equal(attempt.status, 404, 'the foreign user is simply not there')
})

test('performance never reaches across workspaces', () => {
  reset('admin')
  const rows = data(req('GET', '/api/performance')).rows as any[]
  assert.equal(
    rows.some((r) => r.userId === IDS.otherWorkspaceAdmin),
    false,
  )
})

// ── signed-out access ───────────────────────────────────────────────────────

test('every protected collection refuses an anonymous caller', () => {
  reset('user')
  req('POST', '/api/auth/logout')
  for (const path of [
    '/api/leads',
    '/api/batches',
    '/api/notifications',
    '/api/performance',
    '/api/emails',
    '/api/followups',
    '/api/templates',
    '/api/sender-accounts',
  ]) {
    assert.equal(req('GET', path).status, 401, path)
  }
})


test('reply bodies are readable by their owner, private to other users, and workspace-scoped for admins', () => {
  reset('user')
  const own = leadsOf(IDS.user).find((lead) => getDb().replies.some((reply) => reply.leadId === lead.id))!
  assert.ok(own, 'fixture includes a member reply')
  const bodies = data(req('GET', `/api/leads/${own.id}/replies`)) as any[]
  assert.ok(bodies.length > 0)
  assert.ok(bodies.every((reply) => reply.leadId === own.id))
  const other = leadsOf(IDS.admin)[0]!
  assert.equal(req('GET', `/api/leads/${other.id}/replies`).status, 404)
  assert.equal(req('GET', '/api/leads/lead_other_0001/replies').status, 404)
  assert.equal(req('GET', `/api/leads/replies?ownerId=${IDS.admin}`).status, 403)
  reset('admin')
  assert.equal(req('GET', `/api/leads/${own.id}/replies`).status, 200)
  assert.equal(req('GET', '/api/leads/lead_other_0001/replies').status, 404)
  const queue = data(req('GET', '/api/leads/replies?limit=50')).items as any[]
  assert.ok(queue.some((lead) => lead.ownerId === IDS.user))
  assert.ok(queue.every((lead) => lead.workspaceId === own.workspaceId && lead.owner.name))
  const filtered = data(req('GET', `/api/leads/replies?ownerId=${IDS.user}`)).items as any[]
  assert.ok(filtered.length > 0 && filtered.every((lead) => lead.ownerId === IDS.user))
})

test('handled replies remain owner-scoped and can be reopened without sending', () => {
  reset('user')
  const lead = leadsOf(IDS.user).find((item) => item.repliedAt)!
  const sentBefore = getDb().emails.length
  assert.equal(req('POST', `/api/leads/${lead.id}/mark-handled`).status, 200)
  const handled = data(req('GET', '/api/leads/replies?handled=true')).items as any[]
  assert.ok(handled.some((item) => item.id === lead.id))
  assert.ok(handled.every((item) => item.ownerId === IDS.user))
  assert.equal(req('POST', `/api/leads/${lead.id}/reopen`).status, 200)
  assert.ok(data(req('GET', '/api/leads/replies')).items.some((item: any) => item.id === lead.id))
  assert.equal(getDb().emails.length, sentBefore)
})
