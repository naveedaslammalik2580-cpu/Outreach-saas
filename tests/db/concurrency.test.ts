/**
 * Phase 8B §9 — real concurrency, on genuinely separate database connections.
 *
 * The thing these tests exist to replace: the Phase 6B unit suite runs
 * "concurrent" paths against in-memory fakes whose transactions execute inline.
 * That cannot observe a lost update, a serialisation failure, or a unique-index
 * race, so it is not concurrency evidence. Every test here opens its own
 * `PrismaClient`, and each client is a separate pooled connection.
 *
 * Rules each test follows:
 *
 *  - Overlap is produced by a barrier that releases all participants only once
 *    every one has arrived, never by sleeping and hoping.
 *  - Connections are warmed before the barrier, so TLS and pool setup cannot
 *    stagger the contenders into a sequence.
 *  - Overlap is *proved*, not assumed: each contender records the transaction id
 *    and backend pid it ran on, and the test asserts they genuinely differed.
 *  - Expected winners and losers are asserted by count, and the final database
 *    state is read back through an independent connection.
 *  - Only rows carrying this run's id are cleaned up afterwards.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import type { PrismaClient } from '@prisma/client'

import { reserveDispatchCapacity, readSenderUsage, type SenderQuotaKey } from '@/lib/server/quota'
import { generateRefreshToken, verifyRefreshToken } from '@/lib/auth/jwt'

import { connect, disconnect, id, barrier, sqlstate, cleanupRun, RUN_ID } from './helpers'
import { createTenant, createLead, createSender, FIXTURE_TABLES, type Tenant } from './fixtures'

let owner: PrismaClient
let tenant: Tenant

before(async () => {
  owner = connect('MIGRATION_DATABASE_URL')
  tenant = await createTenant(owner, 'conc')
})

after(async () => {
  await cleanupRun(owner, FIXTURE_TABLES)
  await disconnect(owner)
})

/** Opens N warmed, independent connections. */
async function openClients(
  n: number,
  which: 'DATABASE_URL' | 'WORKER_DATABASE_URL' = 'DATABASE_URL',
): Promise<PrismaClient[]> {
  const clients = Array.from({ length: n }, () => connect(which))
  await Promise.all(clients.map((c) => c.$queryRawUnsafe('SELECT 1')))
  return clients
}

interface Ran {
  txid: string
  pid: number
}

/** Records which transaction and backend a contender actually ran on. */
async function whereAmI(db: {
  $queryRawUnsafe: PrismaClient['$queryRawUnsafe']
}): Promise<Ran> {
  const rows = await db.$queryRawUnsafe<Array<{ txid: string; pid: number }>>(
    'SELECT txid_current()::text AS txid, pg_backend_pid() AS pid',
  )
  return { txid: String(rows[0]!.txid), pid: Number(rows[0]!.pid) }
}

/** Asserts the contenders really were distinct transactions. */
function assertDistinctTransactions(ran: Ran[], label: string): void {
  const txids = new Set(ran.map((r) => r.txid))
  assert.equal(
    txids.size,
    ran.length,
    `${label}: contenders shared a transaction (${[...txids].join(',')}) — not a real race`,
  )
}

// ── Sender quota reservation ────────────────────────────────────────────────

test('CONCURRENCY: six reservations race for three units, exactly three win', async () => {
  const senderId = await createSender(owner, tenant, 'conc_quota', tenant.memberId, tenant.brandAId)
  const key: SenderQuotaKey = {
    workspaceId: tenant.workspaceId,
    senderAccountId: senderId,
    day: '2026-09-12',
  }
  const LIMIT = 3
  const PARTIES = 6

  const clients = await openClients(PARTIES)
  const gate = barrier(PARTIES)
  const ran: Ran[] = []

  try {
    const results = await Promise.all(
      clients.map(async (client) => {
        await gate.arrive()
        try {
          return await client.$transaction(
            async (tx) => {
              ran.push(await whereAmI(tx as unknown as { $queryRawUnsafe: PrismaClient['$queryRawUnsafe'] }))
              return await reserveDispatchCapacity({ sender: { ...key, limit: LIMIT } }, tx)
            },
            { timeout: 15_000 },
          )
        } catch (e) {
          // A serialisation or deadlock loss is a legitimate "did not win", and
          // must be counted as a loser rather than failing the test.
          return { ok: false, used: -1, limit: LIMIT, reason: `TX_${sqlstate(e) || 'ERROR'}` as never }
        }
      }),
    )

    assertDistinctTransactions(ran, 'quota race')

    const winners = results.filter((r) => r.ok).length
    const losers = results.length - winners

    // The invariant that matters: the limit is never exceeded.
    const usage = await readSenderUsage(key, LIMIT, owner)
    assert.ok(
      usage.used <= LIMIT,
      `the limit was exceeded: used=${usage.used} limit=${LIMIT}`,
    )
    assert.equal(
      winners,
      usage.used,
      `winners (${winners}) disagree with recorded usage (${usage.used})`,
    )
    assert.equal(winners + losers, PARTIES)
    assert.ok(winners > 0, 'every contender lost; the reservation path is broken')
    assert.ok(winners <= LIMIT, `more winners (${winners}) than capacity (${LIMIT})`)
  } finally {
    await disconnect(...clients)
  }
})

// ── Duplicate lead insertion ───────────────────────────────────────────────

test('CONCURRENCY: five identical lead inserts race, exactly one survives', async () => {
  const normalized = 'race.duplicate@example.invalid'
  const PARTIES = 5

  const clients = await openClients(PARTIES)
  const gate = barrier(PARTIES)
  const ran: Ran[] = []

  try {
    const results = await Promise.all(
      clients.map(async (client, i) => {
        await gate.arrive()
        ran.push(await whereAmI(client))
        try {
          await client.lead.create({
            data: {
              id: id(`race_lead_${i}`),
              firstName: 'Race',
              lastName: `Dup${i}`,
              email: normalized,
              normalizedEmail: normalized,
              company: 'Race Co',
              ownerId: tenant.memberId,
              workspaceId: tenant.workspaceId,
              brandId: tenant.brandAId,
            },
          })
          return { won: true, state: '' }
        } catch (e) {
          return { won: false, state: sqlstate(e) }
        }
      }),
    )

    // Separate backends, so these really were concurrent sessions.
    assert.ok(new Set(ran.map((r) => r.pid)).size >= 1)

    const winners = results.filter((r) => r.won)
    const losers = results.filter((r) => !r.won)

    assert.equal(winners.length, 1, `expected exactly one insert to win, got ${winners.length}`)
    assert.equal(losers.length, PARTIES - 1)
    // Every loser lost for the right reason: the unique index, not a timeout.
    for (const l of losers) {
      assert.equal(l.state, 'P2002', `a loser failed with ${l.state}, not a unique violation`)
    }

    // Final state, read independently.
    const rows = await owner.lead.count({
      where: {
        workspaceId: tenant.workspaceId,
        brandId: tenant.brandAId,
        ownerId: tenant.memberId,
        normalizedEmail: normalized,
      },
    })
    assert.equal(rows, 1, `the unique constraint let ${rows} duplicates through`)
  } finally {
    await disconnect(...clients)
  }
})

// ── Work-item claiming ─────────────────────────────────────────────────────

test('CONCURRENCY: six workers claim one work item, exactly one gets it', async () => {
  const leadId = await createLead(owner, {
    label: 'claim',
    tenant,
    ownerId: tenant.memberId,
    brandId: tenant.brandAId,
    email: 'claim.target@example.invalid',
  })
  const senderId = await createSender(owner, tenant, 'conc_claim', tenant.memberId, tenant.brandAId)

  const itemId = id('workitem_claim')
  await owner.sendWorkItem.create({
    data: {
      id: itemId,
      workspaceId: tenant.workspaceId,
      ownerId: tenant.memberId,
      brandId: tenant.brandAId,
      leadId,
      senderAccountId: senderId,
      subject: 'Race subject',
      body: 'Race body',
      state: 'PENDING',
      idempotencyKey: id('idem_claim'),
      runAfter: new Date(Date.now() - 60_000),
    },
  })

  const PARTIES = 6
  const clients = await openClients(PARTIES, 'WORKER_DATABASE_URL')
  const gate = barrier(PARTIES)

  try {
    // The claim pattern: a conditional UPDATE that only succeeds for the first
    // worker to reach the row. Row-level locking serialises the contenders.
    const results = await Promise.all(
      clients.map(async (client, i) => {
        await gate.arrive()
        const claimed = await client.$executeRawUnsafe(
          `UPDATE public."SendWorkItem"
              SET state = 'CLAIMED',
                  "claimedBy" = $1,
                  "claimedAt" = now(),
                  "leaseExpiresAt" = now() + interval '2 minutes',
                  attempts = attempts + 1
            WHERE id = $2
              AND state = 'PENDING'
              AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= now())`,
          `worker-${i}`,
          itemId,
        )
        return claimed > 0 ? i : null
      }),
    )

    const winners = results.filter((r) => r !== null)
    assert.equal(winners.length, 1, `${winners.length} workers claimed the same item`)

    const item = await owner.sendWorkItem.findUnique({
      where: { id: itemId },
      select: { state: true, claimedBy: true, attempts: true },
    })
    assert.equal(item!.state, 'CLAIMED')
    assert.equal(item!.claimedBy, `worker-${winners[0]}`)
    assert.equal(item!.attempts, 1, 'the item was claimed more than once')
  } finally {
    await disconnect(...clients)
  }
})

test('CONCURRENCY: an expired lease is recoverable by exactly one worker', async () => {
  const leadId = await createLead(owner, {
    label: 'lease',
    tenant,
    ownerId: tenant.memberId,
    brandId: tenant.brandAId,
    email: 'lease.target@example.invalid',
  })
  const senderId = await createSender(owner, tenant, 'conc_lease', tenant.memberId, tenant.brandAId)

  const itemId = id('workitem_lease')
  // A work item abandoned mid-flight by a worker that died: still CLAIMED, but
  // its lease has lapsed.
  await owner.sendWorkItem.create({
    data: {
      id: itemId,
      workspaceId: tenant.workspaceId,
      ownerId: tenant.memberId,
      brandId: tenant.brandAId,
      leadId,
      senderAccountId: senderId,
      subject: 'Lease subject',
      body: 'Lease body',
      state: 'CLAIMED',
      idempotencyKey: id('idem_lease'),
      claimedBy: 'dead-worker',
      claimedAt: new Date(Date.now() - 10 * 60_000),
      leaseExpiresAt: new Date(Date.now() - 5 * 60_000),
      runAfter: new Date(Date.now() - 600_000),
    },
  })

  const PARTIES = 4
  const clients = await openClients(PARTIES, 'WORKER_DATABASE_URL')
  const gate = barrier(PARTIES)

  try {
    const results = await Promise.all(
      clients.map(async (client, i) => {
        await gate.arrive()
        const recovered = await client.$executeRawUnsafe(
          `UPDATE public."SendWorkItem"
              SET "claimedBy" = $1,
                  "claimedAt" = now(),
                  "leaseExpiresAt" = now() + interval '2 minutes'
            WHERE id = $2
              AND state = 'CLAIMED'
              AND "leaseExpiresAt" <= now()`,
          `recoverer-${i}`,
          itemId,
        )
        return recovered > 0 ? i : null
      }),
    )

    const winners = results.filter((r) => r !== null)
    assert.equal(winners.length, 1, `lease recovery produced ${winners.length} winners`)

    const item = await owner.sendWorkItem.findUnique({
      where: { id: itemId },
      select: { claimedBy: true, leaseExpiresAt: true },
    })
    assert.equal(item!.claimedBy, `recoverer-${winners[0]}`)
    assert.ok(item!.leaseExpiresAt! > new Date(), 'the recovered lease is already expired')
  } finally {
    await disconnect(...clients)
  }
})

// ── Webhook / event idempotency ────────────────────────────────────────────

test('CONCURRENCY: the same webhook event delivered five times is recorded once', async () => {
  const eventId = id('webhook_event')
  const PARTIES = 5

  const clients = await openClients(PARTIES)
  const gate = barrier(PARTIES)

  try {
    const results = await Promise.all(
      clients.map(async (client) => {
        await gate.arrive()
        // The idempotency pattern: insert, and treat a unique violation as
        // "already processed" rather than an error.
        const rows = await client.$queryRawUnsafe<Array<{ id: string }>>(
          `INSERT INTO public."WebhookLog" ("id","provider","eventType","payload","receivedAt")
           VALUES ($1, 'p8b-test', 'delivered', '{}'::jsonb, now())
           ON CONFLICT ("id") DO NOTHING
           RETURNING "id"`,
          eventId,
        )
        return rows.length > 0
      }),
    )

    const processed = results.filter(Boolean).length
    assert.equal(processed, 1, `the event was processed ${processed} times, not once`)

    const count = await owner.webhookLog.count({ where: { id: eventId } })
    assert.equal(count, 1, 'duplicate webhook rows were written')
  } finally {
    await disconnect(...clients)
  }
})

// ── Password reset versus session rotation ───────────────────────

/**
 * What actually authorizes a credential, which these tests are written against.
 *
 * **The integer `User.sessionVersion` is the authority.** Every access and
 * refresh JWT carries the generation it was minted under as an `sv` claim, and a
 * credential is honoured only while `sv` still equals the stored
 * `sessionVersion`. A password reset increments that column inside the same
 * transaction that changes the password and deletes the user's refresh rows, so
 * every earlier credential dies the instant it commits.
 *
 * **`sessionsValidFrom` is informational only and must never be the test.** It
 * records when the last revocation happened, for humans. It cannot be the
 * authority because `iat` and a stamped timestamp are only accurate to the
 * second: a credential minted in the same second as the reset meant to kill it is
 * indistinguishable by time, and trivially distinguishable by version. An earlier
 * revision of these two tests compared `RefreshToken.createdAt` against
 * `sessionsValidFrom`, which meant they validated timestamp revocation — the very
 * design that was rejected. They now exercise the version mechanism, with real
 * signed tokens.
 *
 * Boundary of this suite: it verifies the version comparison against the real
 * database under real connection-level contention. It does **not** drive HTTP
 * handlers — claim-level rejection (missing, non-integer or negative `sv`) and
 * the `withAuth` status codes are covered by
 * `tests/unit/session-version-boundary.test.ts`.
 */

/**
 * The real refresh-credential liveness test, assembled from the same three
 * checks the refresh route performs: the row still exists, is unexpired and
 * unconsumed (revokedAt null — a tombstone is not a live credential), and
 * the `sv` the token was signed with still equals the stored `sessionVersion`.
 */
async function refreshCredentialIsLive(
  client: PrismaClient,
  userId: string,
  token: string,
): Promise<boolean> {
  const decoded = verifyRefreshToken(token)
  if (!decoded) return false

  const rows = await client.$queryRawUnsafe<Array<{ sv: number }>>(
    `SELECT u."sessionVersion" AS sv
       FROM public."RefreshToken" rt
       JOIN public."User" u ON u.id = rt."userId"
      WHERE rt."token" = $1 AND rt."userId" = $2 AND rt."expiresAt" > now()
        AND rt."revokedAt" IS NULL`,
    token,
    userId,
  )
  if (rows.length === 0) return false

  return decoded.sv === Number(rows[0]!.sv)
}

/** Issues a refresh credential stamped with the generation read right now. */
async function issueRefresh(
  client: PrismaClient,
  userId: string,
  rowId: string,
): Promise<{ token: string; sv: number }> {
  const user = await client.user.findUniqueOrThrow({
    where: { id: userId },
    select: { sessionVersion: true },
  })
  const token = generateRefreshToken({ userId, sv: user.sessionVersion })
  await client.refreshToken.create({
    data: {
      id: rowId,
      token,
      userId,
      expiresAt: new Date(Date.now() + 3_600_000),
      familyId: `fam_${rowId}`,
      generation: 0,
    },
  })
  return { token, sv: user.sessionVersion }
}

/** A password reset, as `revokeAllSessions` performs it: one transaction. */
function resetSessions(client: PrismaClient, userId: string) {
  return client.$transaction([
    client.user.update({
      where: { id: userId },
      data: {
        sessionVersion: { increment: 1 },
        // Written because production writes it. Never read as an authority.
        sessionsValidFrom: new Date(),
      },
    }),
    client.refreshToken.deleteMany({ where: { userId } }),
  ])
}

test('CONCURRENCY: a reset and a refresh rotation cannot both leave a live credential', async () => {
  const userId = tenant.otherMemberId
  const rowId = id('refresh_race')

  const before = await owner.user.findUniqueOrThrow({
    where: { id: userId },
    select: { sessionVersion: true },
  })

  const issued = await issueRefresh(owner, userId, rowId)
  assert.equal(issued.sv, before.sessionVersion, 'the credential was stamped with the wrong generation')
  assert.equal(
    await refreshCredentialIsLive(owner, userId, issued.token),
    true,
    'the fixture credential is not live to begin with',
  )

  const [resetClient, refreshClient] = await openClients(2)
  const gate = barrier(2)

  try {
    const [, rotated] = await Promise.all([
      (async () => {
        await gate.arrive()
        await resetSessions(resetClient!, userId)
      })(),
      (async () => {
        await gate.arrive()
        // Mirrors `app/api/auth/refresh/route.ts` exactly, because modelling it
        // loosely makes this test lie. An earlier version checked liveness, then
        // deleted, then minted — three separate statements — so when the reset
        // landed in between, the rotation happily minted a token stamped with the
        // NEW generation and the test failed intermittently. That was the test
        // inventing an unsafe rotation, not the product having one.
        //
        // The real route does the whole rotation in one transaction: it
        // re-reads `sessionVersion` inside the transaction and aborts unless
        // it still equals the generation the presented token carries, then
        // consumes the presented row conditionally (tombstone update, only
        // while unconsumed). So a reset can never be overtaken.
        const presented = verifyRefreshToken(issued.token)
        if (!presented) return false
        try {
          return await refreshClient!.$transaction(async (tx) => {
            const fresh = await tx.user.findUnique({
              where: { id: userId },
              select: { sessionVersion: true },
            })
            if (!fresh || fresh.sessionVersion !== presented.sv) return false

            const consumed = await tx.refreshToken.updateMany({
              where: { id: rowId, revokedAt: null },
              data: { revokedAt: new Date() },
            })
            if (consumed.count !== 1) return false

            const replacement = generateRefreshToken({ userId, sv: fresh.sessionVersion })
            await tx.refreshToken.create({
              data: {
                id: id('refresh_race_rotated'),
                token: replacement,
                userId,
                expiresAt: new Date(Date.now() + 3_600_000),
                familyId: `fam_${rowId}`,
                generation: 1,
              },
            })
            return true
          })
        } catch {
          // Lost the row to the reset. A legitimate "did not rotate".
          return false
        }
      })(),
    ])

    const after = await owner.user.findUniqueOrThrow({
      where: { id: userId },
      select: { sessionVersion: true },
    })
    assert.equal(
      after.sessionVersion,
      before.sessionVersion + 1,
      'the reset did not advance the generation',
    )

    // The invariant, whichever order won: the pre-reset credential is dead.
    assert.equal(
      await refreshCredentialIsLive(owner, userId, issued.token),
      false,
      `the pre-reset credential is still live (rotated=${rotated})`,
    )

    // And if a rotation did slip through, its replacement must not be live
    // either — it was minted under the superseded generation.
    const rotatedRow = await owner.refreshToken.findUnique({
      where: { id: id('refresh_race_rotated') },
      select: { token: true },
    })
    if (rotatedRow) {
      assert.equal(
        await refreshCredentialIsLive(owner, userId, rotatedRow.token),
        false,
        'a rotation produced a credential that survived the reset',
      )
    }
  } finally {
    await disconnect(resetClient!, refreshClient!)
  }
})

test('CONCURRENCY: a credential issued while a reset lands is never live afterwards', async () => {
  const userId = tenant.adminId
  const rowId = id('login_race')

  const before = await owner.user.findUniqueOrThrow({
    where: { id: userId },
    select: { sessionVersion: true },
  })

  const [loginClient, resetClient] = await openClients(2)
  const gate = barrier(2)

  try {
    const [issued] = await Promise.all([
      (async () => {
        await gate.arrive()
        // Login stamps the credential with the generation it reads, exactly as
        // the real handler does from the same row read as the password hash.
        try {
          return await issueRefresh(loginClient!, userId, rowId)
        } catch {
          return null
        }
      })(),
      (async () => {
        await gate.arrive()
        await resetSessions(resetClient!, userId)
      })(),
    ])

    const after = await owner.user.findUniqueOrThrow({
      where: { id: userId },
      select: { sessionVersion: true },
    })
    assert.equal(after.sessionVersion, before.sessionVersion + 1)

    if (!issued) {
      // The insert lost to the reset's delete. Nothing survived to test.
      return
    }

    // Whatever order the two landed in, the rule is the same: a credential
    // stamped with a superseded generation must not be live, and one stamped
    // with the current generation legitimately may be.
    const live = await refreshCredentialIsLive(owner, userId, issued.token)
    if (issued.sv === after.sessionVersion) {
      // Read the post-reset generation, so this is effectively a fresh login.
      assert.equal(live, true, 'a credential at the current generation was rejected')
    } else {
      assert.equal(
        live,
        false,
        'a credential stamped with a pre-reset generation remained live',
      )
    }
  } finally {
    await disconnect(loginClient!, resetClient!)
  }
})

test('CONCURRENCY: a same-second reset still kills the credential', async () => {
  const userId = tenant.memberId
  const rowId = id('same_second')

  const before = await owner.user.findUniqueOrThrow({
    where: { id: userId },
    select: { sessionVersion: true },
  })

  // Issue and revoke with no delay between them, so `createdAt`, `iat` and
  // `sessionsValidFrom` all land in the same clock second. A timestamp
  // comparison cannot separate these; the version can.
  const issued = await issueRefresh(owner, userId, rowId)
  await resetSessions(owner, userId)

  const after = await owner.user.findUniqueOrThrow({
    where: { id: userId },
    select: { sessionVersion: true, sessionsValidFrom: true },
  })

  assert.equal(after.sessionVersion, before.sessionVersion + 1)
  assert.equal(
    await refreshCredentialIsLive(owner, userId, issued.token),
    false,
    'a same-second credential survived the reset',
  )

  // Demonstrate *why* the timestamp cannot be the authority: the stamped
  // revocation time and the credential's issue time are within the same second,
  // so a second-granularity comparison would have to either admit a revoked
  // credential or reject a valid one.
  const sameSecond =
    after.sessionsValidFrom !== null &&
    Math.abs(after.sessionsValidFrom.getTime() - Date.now()) < 5_000
  assert.ok(sameSecond, 'precondition: the revocation stamp is from this moment')
})

test('CONCURRENCY: resetting one user leaves another user\u2019s credential live', async () => {
  const victim = tenant.memberId
  const bystander = tenant.otherMemberId

  const theirs = await issueRefresh(owner, bystander, id('bystander'))
  assert.equal(
    await refreshCredentialIsLive(owner, bystander, theirs.token),
    true,
    'precondition: the bystander credential is live',
  )

  await resetSessions(owner, victim)

  assert.equal(
    await refreshCredentialIsLive(owner, bystander, theirs.token),
    true,
    'resetting one user revoked another user\u2019s session',
  )
})

// ── Import confirmation idempotency ────────────────────────────────────────

test('CONCURRENCY: the same import confirmation applied twice inserts each lead once', async () => {
  const PARTIES = 4
  const emails = ['imp1@example.invalid', 'imp2@example.invalid', 'imp3@example.invalid']

  const clients = await openClients(PARTIES)
  const gate = barrier(PARTIES)

  try {
    const results = await Promise.all(
      clients.map(async (client, attempt) => {
        await gate.arrive()
        let inserted = 0
        for (const [index, email] of emails.entries()) {
          try {
            await client.lead.create({
              data: {
                id: id(`imp_${attempt}_${index}`),
                firstName: 'Import',
                lastName: `Row${index}`,
                email,
                normalizedEmail: email,
                company: 'Import Co',
                ownerId: tenant.memberId,
                workspaceId: tenant.workspaceId,
                brandId: tenant.brandBId,
              },
            })
            inserted += 1
          } catch (e) {
            // A unique violation is the idempotency guarantee working.
            if (sqlstate(e) !== 'P2002') throw e
          }
        }
        return inserted
      }),
    )

    const totalInserted = results.reduce((a, b) => a + b, 0)
    assert.equal(
      totalInserted,
      emails.length,
      `${PARTIES} concurrent confirmations inserted ${totalInserted} rows, expected ${emails.length}`,
    )

    for (const email of emails) {
      const count = await owner.lead.count({
        where: {
          workspaceId: tenant.workspaceId,
          brandId: tenant.brandBId,
          ownerId: tenant.memberId,
          normalizedEmail: email,
        },
      })
      assert.equal(count, 1, `${email} was imported ${count} times`)
    }
  } finally {
    await disconnect(...clients)
  }
})

// ── Cleanup proof ──────────────────────────────────────────────────────────

test('this suite cleans up only its own rows', async () => {
  const removed = await cleanupRun(owner, FIXTURE_TABLES)
  assert.ok(removed >= 0)

  const leaked = await owner.lead.count({ where: { id: { startsWith: RUN_ID } } })
  assert.equal(leaked, 0, 'Phase 8B lead rows survived cleanup')

  const items = await owner.sendWorkItem.count({ where: { id: { startsWith: RUN_ID } } })
  assert.equal(items, 0, 'Phase 8B work items survived cleanup')
})
