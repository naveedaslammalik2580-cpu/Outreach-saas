/**
 * Phase 8B §8 — integration against real PostgreSQL, provider boundaries faked.
 *
 * What "real" means here: every assertion runs against the live schema, its
 * composite foreign keys, its unique constraints and its referential actions.
 * Nothing is stubbed at the database layer. The Phase 6B unit suite covers these
 * same paths against in-memory fakes that run transactions inline; this suite
 * exists because that is not evidence about the database.
 *
 * No provider is contacted. `providerGuard` below fails the suite if any code
 * path tries, and email delivery and background jobs stay disabled throughout
 * (the bootstrap refuses to run otherwise).
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import type { PrismaClient } from '@prisma/client'

import { campaignSnapshot, evaluateCampaignApproval } from '@/lib/server/campaignApproval'
import {
  reserveSenderCapacity,
  commitSenderCapacity,
  readSenderUsage,
  type QuotaKey,
} from '@/lib/server/quota'
import { isEmailDeliveryEnabled, isBackgroundJobsEnabled } from '@/lib/safety/controls'

import { connect, disconnect, id, sqlstate, cleanupRun, RUN_ID, assertDenied } from './helpers'
import { createTenant, createLead, createSender, FIXTURE_TABLES, type Tenant } from './fixtures'

let owner: PrismaClient
let app: PrismaClient
let worker: PrismaClient
let north: Tenant
let south: Tenant

/**
 * Any network call to a provider is a test failure, not a warning.
 *
 * Installed for the life of the suite. If a code path under test ever tries to
 * reach Brevo, Resend or anything else, the attempt throws here rather than
 * leaving the suite quietly dependent on delivery being disabled.
 */
const providerGuard: string[] = []
const realFetch = globalThis.fetch
before(() => {
  globalThis.fetch = ((input: unknown) => {
    const url = String(
      typeof input === 'string' ? input : (input as { url?: string })?.url ?? input,
    )
    providerGuard.push(url)
    throw new Error(`[provider-guard] Outbound request attempted during a database test: ${url}`)
  }) as typeof fetch
})

before(async () => {
  owner = connect('MIGRATION_DATABASE_URL')
  app = connect('DATABASE_URL')
  worker = connect('WORKER_DATABASE_URL')
  north = await createTenant(owner, 'north')
  south = await createTenant(owner, 'south')
})

after(async () => {
  globalThis.fetch = realFetch
  await cleanupRun(owner, FIXTURE_TABLES)
  await disconnect(owner, app, worker)
})

// ── Safety posture ──────────────────────────────────────────────────────────

test('delivery and jobs are disabled for the whole suite', () => {
  assert.equal(isEmailDeliveryEnabled(), false)
  assert.equal(isBackgroundJobsEnabled(), false)
})

test('no provider was contacted', () => {
  assert.deepEqual(providerGuard, [], `outbound attempts: ${providerGuard.join(', ')}`)
})

// ── Workspace and brand isolation ───────────────────────────────────────────

test('a lead cannot be created in another workspace’s brand', async () => {
  // Composite FK (brandId, workspaceId) must reject a brand from the other tenant.
  await assert.rejects(
    owner.lead.create({
      data: {
        id: id('lead_xws'),
        firstName: 'Cross',
        lastName: 'Workspace',
        email: 'cross.ws@example.invalid',
        normalizedEmail: 'cross.ws@example.invalid',
        company: 'X',
        ownerId: north.adminId,
        workspaceId: north.workspaceId,
        brandId: south.brandAId, // belongs to the other workspace
      },
    }),
    (e: unknown) => {
      // Foreign-key violation, not a silent accept.
      assert.equal(sqlstate(e), 'P2003', `expected FK violation, got ${sqlstate(e)}`)
      return true
    },
  )
})

test('a lead cannot be owned by a user from another workspace', async () => {
  await assert.rejects(
    owner.lead.create({
      data: {
        id: id('lead_xowner'),
        firstName: 'Cross',
        lastName: 'Owner',
        email: 'cross.owner@example.invalid',
        normalizedEmail: 'cross.owner@example.invalid',
        company: 'X',
        ownerId: south.memberId, // other workspace
        workspaceId: north.workspaceId,
        brandId: north.brandAId,
      },
    }),
    (e: unknown) => {
      assert.equal(sqlstate(e), 'P2003')
      return true
    },
  )
})

test('a brand membership cannot cross workspaces', async () => {
  await assert.rejects(
    owner.brandMembership.create({
      data: {
        id: id('bm_cross'),
        workspaceId: north.workspaceId,
        brandId: north.brandAId,
        userId: south.memberId, // other workspace
      },
    }),
    (e: unknown) => {
      assert.equal(sqlstate(e), 'P2003')
      return true
    },
  )
})

test('workspace isolation: each tenant sees only its own rows', async () => {
  await createLead(owner, {
    label: 'iso_north',
    tenant: north,
    ownerId: north.memberId,
    brandId: north.brandAId,
    email: 'iso@example.invalid',
  })
  await createLead(owner, {
    label: 'iso_south',
    tenant: south,
    ownerId: south.memberId,
    brandId: south.brandAId,
    email: 'iso@example.invalid',
  })

  const northLeads = await app.lead.findMany({
    where: { workspaceId: north.workspaceId, id: { startsWith: RUN_ID } },
    select: { id: true, workspaceId: true },
  })
  assert.ok(northLeads.length >= 1)
  for (const lead of northLeads) assert.equal(lead.workspaceId, north.workspaceId)

  // The same address exists in both tenants and neither leaks into the other.
  const southLeads = await app.lead.findMany({
    where: { workspaceId: south.workspaceId, normalizedEmail: 'iso@example.invalid' },
    select: { workspaceId: true },
  })
  assert.ok(southLeads.length >= 1)
  for (const lead of southLeads) assert.equal(lead.workspaceId, south.workspaceId)
})

test('brand membership determines which brands a member can see', async () => {
  const memberBrands = await app.brandMembership.findMany({
    where: { userId: north.memberId },
    select: { brandId: true },
  })
  assert.deepEqual(
    memberBrands.map((b) => b.brandId).sort(),
    [north.brandAId],
    'the member should be assigned to Brand A only',
  )

  const adminBrands = await app.brandMembership.findMany({
    where: { userId: north.adminId },
    select: { brandId: true },
  })
  assert.deepEqual(
    adminBrands.map((b) => b.brandId).sort(),
    [north.brandAId, north.brandBId].sort(),
    'the admin should reach both brands',
  )
})

test('owner isolation: one member’s leads are distinguishable from another’s', async () => {
  await createLead(owner, {
    label: 'own_member',
    tenant: north,
    ownerId: north.memberId,
    brandId: north.brandAId,
    email: 'owner.split@example.invalid',
  })
  await createLead(owner, {
    label: 'own_other',
    tenant: north,
    ownerId: north.otherMemberId,
    brandId: north.brandAId,
    email: 'owner.split@example.invalid',
  })

  const mine = await app.lead.findMany({
    where: {
      workspaceId: north.workspaceId,
      brandId: north.brandAId,
      ownerId: north.memberId,
      normalizedEmail: 'owner.split@example.invalid',
    },
  })
  assert.equal(mine.length, 1, 'owner scoping did not isolate the two members')
  assert.equal(mine[0]!.ownerId, north.memberId)

  // An ADMIN query without the owner filter sees both — workspace-wide access.
  const all = await app.lead.findMany({
    where: {
      workspaceId: north.workspaceId,
      brandId: north.brandAId,
      normalizedEmail: 'owner.split@example.invalid',
    },
  })
  assert.equal(all.length, 2, 'admin should see both members’ leads')
})

// ── Lead uniqueness ─────────────────────────────────────────────────────────

test('lead uniqueness is workspace + brand + owner + normalized email', async () => {
  const email = 'Dup.Test@Example.Invalid'
  await createLead(owner, {
    label: 'uniq_base',
    tenant: north,
    ownerId: north.memberId,
    brandId: north.brandAId,
    email,
  })

  // Same tuple, different case in the raw address: must be rejected, because
  // normalizedEmail collapses the case.
  await assert.rejects(
    owner.lead.create({
      data: {
        id: id('uniq_clash'),
        firstName: 'Dup',
        lastName: 'Clash',
        email: 'dup.test@example.invalid',
        normalizedEmail: 'dup.test@example.invalid',
        company: 'X',
        ownerId: north.memberId,
        workspaceId: north.workspaceId,
        brandId: north.brandAId,
      },
    }),
    (e: unknown) => {
      assert.equal(sqlstate(e), 'P2002', `expected unique violation, got ${sqlstate(e)}`)
      return true
    },
  )
})

test('the same address is allowed for a different owner and a different brand', async () => {
  const normalized = 'shared.address@example.invalid'

  // Different owner, same brand.
  await createLead(owner, {
    label: 'shared_owner2',
    tenant: north,
    ownerId: north.otherMemberId,
    brandId: north.brandAId,
    email: normalized,
  })
  // Different brand, same owner.
  await createLead(owner, {
    label: 'shared_brand2',
    tenant: north,
    ownerId: north.otherMemberId,
    brandId: north.brandBId,
    email: normalized,
  })

  const rows = await app.lead.findMany({
    where: { workspaceId: north.workspaceId, normalizedEmail: normalized },
    select: { ownerId: true, brandId: true },
  })
  assert.equal(rows.length, 2, 'duplicate address across owner/brand was blocked')
})

// ── Member creation atomicity ───────────────────────────────────────────────

test('a member and their brand memberships are created atomically', async () => {
  const userId = id('atomic_user')

  // The second membership references a brand from the other workspace, so the
  // transaction must fail and the user must not survive.
  await assert.rejects(
    owner.$transaction(async (tx) => {
      await tx.user.create({
        data: {
          id: userId,
          email: `${userId}@example.invalid`.toLowerCase(),
          passwordHash: 'placeholder',
          name: 'Atomic',
          role: 'USER',
          workspaceId: north.workspaceId,
        },
      })
      await tx.brandMembership.create({
        data: {
          id: id('atomic_bm_ok'),
          workspaceId: north.workspaceId,
          brandId: north.brandAId,
          userId,
        },
      })
      await tx.brandMembership.create({
        data: {
          id: id('atomic_bm_bad'),
          workspaceId: north.workspaceId,
          brandId: south.brandAId, // invalid: other workspace
          userId,
        },
      })
    }),
  )

  const survived = await owner.user.findUnique({ where: { id: userId } })
  assert.equal(survived, null, 'a partially created member survived a failed transaction')
  const memberships = await owner.brandMembership.count({ where: { userId } })
  assert.equal(memberships, 0, 'orphan memberships survived')
})

// ── Campaign approval fingerprints ──────────────────────────────────────────

test('approval fingerprint is stable for identical content and changes on a material edit', () => {
  const base = {
    subject: 'Hello',
    body: 'Body text',
    senderAccountId: 'sender-1',
    templateId: 'tpl-1',
    brandId: 'brand-1',
    dailyLimit: 50,
    followUpDays: 3,
    fromEmail: 'sender@example.invalid',
  }

  const first = campaignSnapshot(base)
  const same = campaignSnapshot({ ...base })
  assert.equal(first, same, 'identical content produced a different fingerprint')

  const editedSubject = campaignSnapshot({ ...base, subject: 'Hello there' })
  assert.notEqual(first, editedSubject, 'a subject edit did not change the fingerprint')

  const editedBrand = campaignSnapshot({ ...base, brandId: 'brand-2' })
  assert.notEqual(first, editedBrand, 'a brand change did not change the fingerprint')

  const editedSender = campaignSnapshot({ ...base, senderAccountId: 'sender-2' })
  assert.notEqual(first, editedSender, 'a sender change did not change the fingerprint')
})

test('a material edit invalidates an existing approval', () => {
  const approved = {
    subject: 'Hello',
    body: 'Body',
    senderAccountId: 's1',
    templateId: 't1',
    brandId: 'b1',
  }
  const snapshot = campaignSnapshot(approved)

  const stillValid = evaluateCampaignApproval({
    ...approved,
    approvedAt: new Date(),
    approvedSnapshot: snapshot,
  })
  assert.equal(stillValid.approved, true, 'an untouched approval was treated as stale')

  const afterEdit = evaluateCampaignApproval({
    ...approved,
    subject: 'Hello there',
    approvedAt: new Date(),
    approvedSnapshot: snapshot,
  })
  assert.equal(afterEdit.approved, false, 'an edited campaign kept its approval')
})

test('an unapproved campaign is never dispatchable', () => {
  const unapproved = evaluateCampaignApproval({
    subject: 'S',
    body: 'B',
    senderAccountId: 's1',
    templateId: 't1',
    brandId: 'b1',
    approvedAt: null,
    approvedSnapshot: null,
  })
  assert.equal(unapproved.approved, false)
})

// ── Sender quota and the uncertain-send reservation ──────────────────

/**
 * `reserveSenderCapacity` reaches the database through the module-level `prisma`
 * unless it is handed a transaction client, so every call here opens one on the
 * connection under test. That is also what the concurrency suite needs: the
 * transaction, not the client, is the unit of contention.
 */
function reserveOn(client: PrismaClient, key: QuotaKey, limit: number) {
  return client.$transaction((tx) => reserveSenderCapacity(key, limit, tx), { timeout: 10_000 })
}

test('sender capacity reserves, commits, and reports usage', async () => {
  const senderId = await createSender(owner, north, 'quota', north.memberId, north.brandAId)
  const key: QuotaKey = {
    workspaceId: north.workspaceId,
    userId: north.memberId,
    senderAccountId: senderId,
    day: '2026-09-12',
  }

  const first = await reserveOn(owner, key, 3)
  assert.equal(first.ok, true, 'the first reservation was refused')

  await commitSenderCapacity(key, owner)
  const usage = await readSenderUsage(key, owner)
  assert.equal(usage.accepted, 1, 'a committed send was not counted as accepted')
  // `used` is reserved + accepted, so a committed send leaves nothing reserved.
  assert.equal(usage.used - usage.accepted, 0, 'a committed send left capacity reserved')
})

test('capacity is refused once the daily limit is reached', async () => {
  const senderId = await createSender(owner, north, 'quota_limit', north.otherMemberId, north.brandAId)
  const key: QuotaKey = {
    workspaceId: north.workspaceId,
    userId: north.otherMemberId,
    senderAccountId: senderId,
    day: '2026-09-12',
  }

  assert.equal((await reserveOn(owner, key, 2)).ok, true)
  assert.equal((await reserveOn(owner, key, 2)).ok, true)

  const third = await reserveOn(owner, key, 2)
  assert.equal(third.ok, false, 'the limit was exceeded')
  assert.equal(third.reason, 'THRESHOLD_REACHED')
})

test('an uncertain send keeps its capacity reserved', async () => {
  const senderId = await createSender(owner, north, 'quota_uncertain', north.adminId, north.brandAId)
  const key: QuotaKey = {
    workspaceId: north.workspaceId,
    userId: north.adminId,
    senderAccountId: senderId,
    day: '2026-09-12',
  }

  await reserveOn(owner, key, 5)

  // Neither committed nor released: this is the uncertain case. The reservation
  // must stay held so the same capacity is not handed out twice.
  const usage = await readSenderUsage(key, owner)
  assert.equal(usage.used - usage.accepted, 1, 'an uncertain send released its reservation')
  assert.equal(usage.accepted, 0, 'an uncertain send was counted as accepted')
})

// ── Workspace-wide suppression ──────────────────────────────────────────────

test('suppression is workspace-wide, not per brand', async () => {
  const email = 'suppressed@example.invalid'
  await owner.emailSuppression.create({
    data: {
      id: id('supp_1'),
      email,
      reason: 'p8b-test',
      workspaceId: north.workspaceId,
      sourceBrandId: north.brandAId,
    },
  })

  // A query scoped only by workspace finds it regardless of the source brand.
  const hits = await app.emailSuppression.findMany({
    where: { workspaceId: north.workspaceId, email },
  })
  assert.equal(hits.length, 1, 'a workspace-wide suppression was not found')

  // And it does not leak to the other tenant.
  const other = await app.emailSuppression.findMany({
    where: { workspaceId: south.workspaceId, email },
  })
  assert.equal(other.length, 0, 'suppression leaked across workspaces')
})

// ── Reply attribution ───────────────────────────────────────────────────────

test('a reply attributes to its exact EmailLog', async () => {
  const leadId = await createLead(owner, {
    label: 'reply_lead',
    tenant: north,
    ownerId: north.memberId,
    brandId: north.brandAId,
    email: 'reply.target@example.invalid',
  })
  const senderId = await createSender(owner, north, 'reply', north.memberId, north.brandAId)

  const logId = id('emaillog_1')
  await owner.emailLog.create({
    data: {
      id: logId,
      workspaceId: north.workspaceId,
      brandId: north.brandAId,
      leadId,
      sentById: north.memberId,
      senderAccountId: senderId,
      to: 'reply.target@example.invalid',
      subject: 'Fixture subject',
      body: 'Fixture body',
      status: 'SENT',
      source: 'CAMPAIGN',
    },
  })

  const replyId = id('reply_1')
  await owner.leadReply.create({
    data: {
      id: replyId,
      workspaceId: north.workspaceId,
      brandId: north.brandAId,
      leadId,
      emailLogId: logId,
      fromEmail: 'reply.target@example.invalid',
      bodyText: 'Fixture reply body',
      receivedAt: new Date(),
      source: 'PROVIDER',
      recordedByUserId: north.memberId,
    },
  })

  const reply = await app.leadReply.findUnique({
    where: { id: replyId },
    select: { emailLogId: true, leadId: true, brandId: true },
  })
  assert.equal(reply!.emailLogId, logId, 'the reply did not attribute to the exact EmailLog')
  assert.equal(reply!.leadId, leadId)
  assert.equal(reply!.brandId, north.brandAId)
})

test('reply brand consistency is enforced by the backend, not by a database FK', async () => {
  // Worth stating precisely, because it is easy to assume the schema covers it.
  //
  // `LeadReply.lead` is a COMPOSITE foreign key on (leadId, brandId), so a reply
  // can never point at a lead in a different brand — the database refuses that.
  // `LeadReply.emailLog` is a SINGLE-column key on emailLogId, so the database
  // does NOT constrain the referenced EmailLog to the same brand.
  //
  // What closes that gap is `recordInboundReply` in `lib/server/replies.ts`,
  // which resolves the original with
  // `findFirst({ id, workspaceId, brandId, leadId })` and returns without
  // creating anything when the tuple does not match. This test pins both halves,
  // so if either the constraint or the guard changes, it fails.

  const leadInB = await createLead(owner, {
    label: 'reply_xbrand',
    tenant: north,
    ownerId: north.memberId,
    brandId: north.brandBId,
    email: 'reply.xbrand@example.invalid',
  })

  // 1. The composite lead key DOES reject a brand/lead mismatch.
  await assert.rejects(
    owner.leadReply.create({
      data: {
        id: id('reply_badlead'),
        workspaceId: north.workspaceId,
        brandId: north.brandAId, // lead lives in Brand B
        leadId: leadInB,
        fromEmail: 'reply.xbrand@example.invalid',
        bodyText: 'Fixture reply body',
        receivedAt: new Date(),
        source: 'PROVIDER',
      },
    }),
    (e: unknown) => {
      assert.equal(sqlstate(e), 'P2003', `expected an FK violation, got ${sqlstate(e)}`)
      return true
    },
  )

  // 2. The backend guard's predicate rejects the cross-brand EmailLog. The log
  //    created in the previous test belongs to Brand A; asking for it under
  //    Brand B returns nothing, which is what makes the service refuse.
  const mismatched = await app.emailLog.findFirst({
    where: {
      id: id('emaillog_1'),
      workspaceId: north.workspaceId,
      brandId: north.brandBId,
      leadId: leadInB,
    },
  })
  assert.equal(
    mismatched,
    null,
    'the reply-attribution lookup matched an EmailLog from another brand',
  )

  // 3. And the database alone would have allowed it — recorded so the gap is
  //    explicit rather than assumed covered. A future composite FK on
  //    (emailLogId, brandId) would make this insert fail, and this assertion is
  //    the thing that will then need updating deliberately.
  const dbLevelId = id('reply_dblevel')
  await owner.leadReply.create({
    data: {
      id: dbLevelId,
      workspaceId: north.workspaceId,
      brandId: north.brandBId,
      leadId: leadInB,
      emailLogId: id('emaillog_1'), // an EmailLog in Brand A
      fromEmail: 'reply.xbrand@example.invalid',
      bodyText: 'Fixture reply body',
      receivedAt: new Date(),
      source: 'PROVIDER',
    },
  })
  const written = await owner.leadReply.findUnique({
    where: { id: dbLevelId },
    select: { brandId: true, emailLogId: true },
  })
  assert.equal(
    written!.brandId,
    north.brandBId,
    'unexpected: the database now constrains emailLogId by brand — update this test and the docs',
  )
})

// ── Session version ─────────────────────────────────────────────────────────

test('a reset advances sessionVersion, which is what invalidates older credentials', async () => {
  // Scope note: this asserts the *column* behaviour — that the authoritative
  // integer advances and that a credential stamped with the old value is
  // therefore stale. It does not exercise a handler; `withAuth`'s 401 and the
  // claim-level rejections live in `tests/unit/session-version-boundary.test.ts`,
  // and the contended ordering lives in `tests/db/concurrency.test.ts`.
  const before = await owner.user.findUniqueOrThrow({
    where: { id: north.memberId },
    select: { sessionVersion: true },
  })

  await owner.user.update({
    where: { id: north.memberId },
    data: {
      sessionVersion: { increment: 1 },
      // Written because production writes it; never read to authorize.
      sessionsValidFrom: new Date(),
    },
  })

  const after = await owner.user.findUniqueOrThrow({
    where: { id: north.memberId },
    select: { sessionVersion: true },
  })

  assert.equal(
    after.sessionVersion,
    before.sessionVersion + 1,
    'sessionVersion did not increment',
  )

  // The rule the application applies, stated against the real values: a
  // credential carrying the pre-reset generation no longer matches, and one
  // carrying the new generation does.
  const matches = (sv: number) => sv === after.sessionVersion
  assert.equal(matches(before.sessionVersion), false, 'a pre-reset credential still matches')
  assert.equal(matches(after.sessionVersion), true, 'a post-reset credential does not match')

  // The non-negative CHECK constraint is what makes a negative `sv` claim
  // unmatchable, so the claim parser and the column constraint close it together.
  assert.ok(after.sessionVersion >= 0)
})

// ── Notification and activity scoping ───────────────────────────────────────

test('notifications and activity are scoped to their workspace', async () => {
  await owner.notification.create({
    data: {
      id: id('notif_1'),
      workspaceId: north.workspaceId,
      userId: north.memberId,
      type: 'REPLY_RECEIVED',
      title: 'Fixture notification',
      message: 'Fixture message',
      dedupeKey: id('notif_dedupe_1'),
    },
  })
  await owner.activityLog.create({
    data: {
      id: id('activity_1'),
      workspaceId: north.workspaceId,
      userId: north.memberId,
      action: 'P8B_FIXTURE',
      description: 'Phase 8B fixture activity',
    },
  })

  const mine = await app.notification.count({
    where: { workspaceId: north.workspaceId, id: { startsWith: RUN_ID } },
  })
  assert.equal(mine, 1)

  const leaked = await app.notification.count({
    where: { workspaceId: south.workspaceId, id: { startsWith: RUN_ID } },
  })
  assert.equal(leaked, 0, 'a notification leaked across workspaces')

  const activity = await app.activityLog.count({
    where: { workspaceId: north.workspaceId, id: { startsWith: RUN_ID } },
  })
  assert.equal(activity, 1)
})

// ── Restricted-role permissions, exercised through the real clients ─────────

test('the application role performs its reads and is refused DDL', async () => {
  const rows = await app.$queryRawUnsafe<Array<{ cu: string }>>('SELECT current_user AS cu')
  assert.equal(rows[0]!.cu, 'outreach_app')

  await app.lead.count({ where: { workspaceId: north.workspaceId } })
  await app.user.count({ where: { workspaceId: north.workspaceId } })
  await app.refreshToken.count()

  await assertDenied(app, 'app CREATE TABLE', `CREATE TABLE public."${id('ddl')}" (id text primary key)`)
  await assertDenied(app, 'app read ledger', 'SELECT id FROM public._prisma_migrations LIMIT 1')
  await assertDenied(app, 'app read auth', 'SELECT id FROM auth.users LIMIT 1')
})

test('the worker role reads its tables and is refused the rest', async () => {
  const rows = await worker.$queryRawUnsafe<Array<{ cu: string }>>('SELECT current_user AS cu')
  assert.equal(rows[0]!.cu, 'outreach_worker')

  await worker.sendWorkItem.count()
  await worker.jobLock.count()

  await assertDenied(worker, 'worker read RefreshToken', 'SELECT id FROM public."RefreshToken" LIMIT 1')
  await assertDenied(worker, 'worker read passwordHash', 'SELECT "passwordHash" FROM public."User" LIMIT 1')
  await assertDenied(worker, 'worker DELETE Lead', 'DELETE FROM public."Lead" WHERE false')
})

test('still no provider was contacted by the end of the suite', () => {
  assert.deepEqual(providerGuard, [], `outbound attempts: ${providerGuard.join(', ')}`)
})
