/**
 * The worker's own database connection — `outreach_worker`, never the runtime.
 *
 * Fails closed, and says why
 * --------------------------
 * `WORKER_DATABASE_URL` must be set and must authenticate as `outreach_worker`.
 * If it is missing, unparseable, or points at any other role, this throws. It
 * deliberately does **not** fall back to `DATABASE_URL`: a silent fallback is
 * how the worker ended up running as `outreach_app` in the first place, and a
 * fallback to the schema owner would make every RLS policy inert. A loud
 * failure at the first query is the correct outcome.
 *
 * Construction is lazy. Importing this module must not read a credential, build
 * a client, or open a socket — `tests/unit/*` and `next build` both import the
 * job graph, and neither has a worker credential. The checks run on first
 * property access instead, which is the first time anything actually intends to
 * query as the worker.
 *
 * Every error message names variables and role names only. No message contains a
 * URL, host or password.
 */
import { PrismaClient } from '@prisma/client'

import { databaseRoleOf, WORKER_ROLE, type EnvLike } from '@/lib/config/databaseRoles'

/**
 * Cached on `globalThis` for the same reason the application client is: Next.js
 * re-evaluates modules on hot reload, and a fresh PrismaClient per reload
 * exhausts the connection pool.
 */
const globalForWorkerPrisma = globalThis as unknown as {
  workerPrisma: PrismaClient | undefined
}

/** Thrown when the worker connection is absent or identifies the wrong role. */
export class WorkerDatabaseConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkerDatabaseConfigError'
  }
}

/**
 * Validates the worker connection without returning or logging any part of it.
 * Exported for tests, which assert the failure modes directly.
 *
 * Takes `EnvLike` rather than `NodeJS.ProcessEnv` for the reason that type exists
 * in `databaseRoles.ts`: `process.env` is assignable to it, and a test can pass a
 * plain object literal without a cast.
 */
export function assertWorkerConnectionConfigured(env: EnvLike = process.env): void {
  const url = env.WORKER_DATABASE_URL

  if (!url) {
    throw new WorkerDatabaseConfigError(
      'WORKER_DATABASE_URL is not set. The worker will not fall back to DATABASE_URL, ' +
        `because that connection authenticates as a different role. Set it to the ` +
        `restricted "${WORKER_ROLE}" role.`,
    )
  }

  const role = databaseRoleOf(url)

  if (role === null) {
    throw new WorkerDatabaseConfigError(
      'WORKER_DATABASE_URL could not be parsed, so the role it authenticates as ' +
        'cannot be confirmed. The worker refuses to connect rather than guess.',
    )
  }

  if (role !== WORKER_ROLE) {
    throw new WorkerDatabaseConfigError(
      `WORKER_DATABASE_URL authenticates as "${role}", not the restricted ` +
        `"${WORKER_ROLE}" role. Worker jobs run with deliberately narrow rights — ` +
        `no DELETE, no RefreshToken, no secret User column — and running them on ` +
        `another role defeats that. Point WORKER_DATABASE_URL at "${WORKER_ROLE}".`,
    )
  }
}

function buildWorkerClient(): PrismaClient {
  assertWorkerConnectionConfigured()

  // Non-null: assertWorkerConnectionConfigured threw if it was absent.
  const url = process.env.WORKER_DATABASE_URL as string

  return new PrismaClient({
    datasources: { db: { url } },
    log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
  })
}

/**
 * The worker client, built once on first use.
 *
 * Prefer reaching this through `prisma` in `lib/db/client.ts` while inside a
 * worker context — that is what keeps shared service modules on the right
 * identity. Use this directly only in operator scripts and tests, which must
 * also `$disconnect()` when finished.
 */
export function getWorkerPrisma(): PrismaClient {
  const existing = globalForWorkerPrisma.workerPrisma
  if (existing) return existing

  const client = buildWorkerClient()
  globalForWorkerPrisma.workerPrisma = client
  return client
}

/** True when a worker client has already been built. Used by tests. */
export function isWorkerPrismaInitialized(): boolean {
  return globalForWorkerPrisma.workerPrisma !== undefined
}

/**
 * Disconnects and forgets the worker client.
 *
 * For one-off operator scripts and tests, so a process can exit without a
 * lingering pooled connection. Not for request or job paths, which share the
 * singleton for the life of the process.
 */
export async function disconnectWorkerPrisma(): Promise<void> {
  const client = globalForWorkerPrisma.workerPrisma
  if (!client) return
  globalForWorkerPrisma.workerPrisma = undefined
  await client.$disconnect()
}
