/**
 * Shared machinery for the Phase 8B real-database suites.
 *
 * Everything here talks to the live Supabase project, so two rules are absolute:
 *
 *   1. No value from a connection string is ever returned, logged or thrown.
 *      `sanitize` strips each URL, password, username and host from any error
 *      before it can reach output.
 *   2. Every record a suite creates carries the `P8B` prefix in its id, so
 *      cleanup can target exactly this phase's rows and never truncate a table.
 */
import { PrismaClient } from '@prisma/client'

/** Unique per run, so parallel or repeated runs cannot collide. */
export const RUN_ID = `P8B_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

/** An id namespaced to this run. */
export function id(label: string): string {
  return `${RUN_ID}_${label}`
}

/**
 * A run-namespaced value that satisfies `Brand_slug_normalized`, which requires
 * `^[a-z0-9]+(-[a-z0-9]+)*$`. The run id uses underscores and an uppercase
 * prefix, so both are folded here rather than at each call site.
 */
export function slug(label: string): string {
  return `${RUN_ID}-${label}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

const SECRETS: string[] = (() => {
  const out: string[] = []
  for (const v of ['DATABASE_URL', 'WORKER_DATABASE_URL', 'DIRECT_URL', 'MIGRATION_DATABASE_URL']) {
    const raw = process.env[v]
    if (!raw) continue
    out.push(raw)
    try {
      const u = new URL(raw)
      if (u.password) out.push(u.password, decodeURIComponent(u.password))
      if (u.hostname) out.push(u.hostname)
      if (u.username) out.push(u.username, decodeURIComponent(u.username))
    } catch {
      /* already covered by the raw string */
    }
  }
  return out.sort((a, b) => b.length - a.length)
})()

/** Removes every credential-derived substring, then anything still DSN-shaped. */
export function sanitize(input: unknown): string {
  let s = String(input ?? '')
  for (const secret of SECRETS) {
    if (secret) s = s.split(secret).join('[REDACTED]')
  }
  s = s.replace(/postgres(ql)?:\/\/\S*/gi, '[REDACTED-DSN]')
  s = s.replace(/[a-z0-9-]+(\.[a-z0-9-]+)*\.supabase\.(com|co|net)/gi, '[REDACTED-HOST]')
  return s.slice(0, 300)
}

export type Identity = 'DATABASE_URL' | 'WORKER_DATABASE_URL' | 'MIGRATION_DATABASE_URL'

/**
 * A fresh client for one identity.
 *
 * Each call is a genuinely separate connection, which is what the concurrency
 * suite needs — two transactions on one client would be serialised by Prisma and
 * would prove nothing about real contention.
 */
export function connect(which: Identity): PrismaClient {
  const url = process.env[which]
  if (!url) throw new Error(`${which} is not set`)
  return new PrismaClient({ datasources: { db: { url } }, log: [] })
}

export async function disconnect(...clients: PrismaClient[]): Promise<void> {
  await Promise.all(clients.map((c) => c.$disconnect().catch(() => {})))
}

/** The SQLSTATE Postgres reported, when Prisma surfaced one. */
export function sqlstate(e: unknown): string {
  const err = e as { meta?: { code?: string }; code?: string } | null
  return String(err?.meta?.code ?? err?.code ?? '')
}

/** True when an error is a permission denial rather than anything else. */
export function isPermissionDenied(e: unknown): boolean {
  const state = sqlstate(e)
  if (state === '42501') return true
  const message = sanitize((e as Error)?.message)
  return /permission denied|must be owner/i.test(message)
}

/**
 * True when the connection itself went away.
 *
 * A transaction pooler will close a client connection that has been open a long
 * time, and these suites hold connections for several minutes. A closed socket
 * proves nothing about privileges either way, so `assertDenied` retries once
 * rather than scoring it as either outcome.
 */
export function isConnectionLost(e: unknown): boolean {
  const state = sqlstate(e)
  if (state === 'P1017' || state === 'P1001' || state === 'P1002') return true
  return /server has closed the connection|connection closed|Closed/i.test(
    sanitize((e as Error)?.message),
  )
}

/** True when an error is the aborted-transaction artefact, which proves nothing. */
export function isAbortedTransaction(e: unknown): boolean {
  return sqlstate(e) === '25P02' || /current transaction is aborted/i.test(sanitize((e as Error)?.message))
}

/**
 * Asserts a statement is refused for lack of privilege, on a connection proven
 * healthy afterwards.
 *
 * Runs in auto-commit, so no aborted transaction can exist, and rejects a 25P02
 * explicitly rather than counting it as a pass. The liveness probe distinguishes
 * a permission decision from a dropped connection.
 */
export async function assertDenied(
  client: PrismaClient,
  label: string,
  sql: string,
): Promise<void> {
  // One retry, and only for a lost connection. Every other outcome is decided on
  // the first attempt, so a retry can never turn a real failure into a pass.
  for (let attempt = 0; attempt < 2; attempt++) {
    let succeeded = false
    try {
      await client.$queryRawUnsafe(sql)
      succeeded = true
    } catch (e) {
      if (isConnectionLost(e)) {
        if (attempt === 0) {
          // Re-establish and try once more.
          await client.$connect().catch(() => {})
          continue
        }
        throw new Error(`${label}: the connection was lost twice, so nothing was proven`)
      }
      if (isAbortedTransaction(e)) {
        throw new Error(`${label}: got 25P02 (aborted transaction), which proves nothing`)
      }
      if (!isPermissionDenied(e)) {
        throw new Error(
          `${label}: failed for the wrong reason (${sqlstate(e)}) ${sanitize((e as Error).message)}`,
        )
      }
      // Prove the session still works, so the denial was a decision not a drop.
      const probe = await client.$queryRawUnsafe<Array<{ ok: number }>>('SELECT 1 AS ok')
      if (probe.length !== 1) throw new Error(`${label}: session unusable after denial`)
      return
    }
    if (succeeded) throw new Error(`${label}: SUCCEEDED but should have been denied`)
  }
}

/** A barrier that releases all participants only once every one has arrived. */
export function barrier(parties: number): { arrive: () => Promise<void> } {
  let arrived = 0
  let release: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  return {
    arrive: async () => {
      arrived += 1
      if (arrived >= parties) release!()
      await gate
    },
  }
}

/**
 * Every application table, ordered child-before-parent so foreign keys never
 * block a delete.
 */
export const CLEANUP_ORDER = [
  'SendWorkItem', 'BatchRecipientStep', 'BatchRecipient', 'BatchStep', 'BatchApproval',
  'EmailDeadLetter', 'EmailRetry', 'EmailLog', 'LeadReply', 'Notification', 'ActivityLog',
  'CampaignLead', 'FollowUp', 'FollowUpSequence', 'Campaign', 'OutreachBatch',
  'LeadImportPreview', 'Lead', 'EmailSuppression', 'SenderAccountDayUsage', 'CampaignDayUsage', 'SenderDayUsage', 'SenderAccount',
  'EmailTemplate', 'RefreshToken', 'BrandMembership', 'Brand', 'User', 'Workspace',
  'JobLock', 'RateLimit', 'WebhookLog', 'EmailUsage',
] as const

/** The key column to match a run id against, per table. */
function keyColumn(table: string): string {
  if (table === 'JobLock') return 'name'
  if (table === 'RateLimit') return 'key'
  if (table === 'EmailUsage') return 'provider'
  return 'id'
}

/**
 * Removes only rows this run created.
 *
 * Scoped by the `P8B_<run>` id prefix, so it can never touch seeded or
 * pre-existing data, and it never truncates. Pass `tables` to clean only what a
 * suite actually touched — each table costs a round trip against a remote
 * database, so cleaning all 31 when one was used makes a suite an order of
 * magnitude slower.
 *
 * Uses the owner connection: the worker role holds no DELETE at all.
 */
export async function cleanupRun(
  owner: PrismaClient,
  tables: readonly string[] = CLEANUP_ORDER,
  runId: string = RUN_ID,
): Promise<number> {
  const like = `${runId}%`
  let removed = 0
  for (const table of tables) {
    try {
      removed += await owner.$executeRawUnsafe(
        `DELETE FROM public."${table}" WHERE "${keyColumn(table)}"::text LIKE $1`,
        like,
      )
    } catch {
      // Table without that column, or nothing to remove. Never fatal.
    }
  }
  return removed
}
