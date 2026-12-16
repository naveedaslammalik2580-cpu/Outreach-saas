import { PrismaClient } from '@prisma/client'
import { assertDatabaseOperationsEnabled } from '@/lib/safety/controls'
import { currentDatabaseIdentity } from '@/lib/db/context'
import { getWorkerPrisma } from '@/lib/db/workerClient'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

const rawPrisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    // Query logging is opt-in even in development: printing every query
    // floods the terminal (hiding real errors) and adds per-query overhead
    // on top of an already remote database. Set PRISMA_QUERY_LOG=true to
    // turn it back on while debugging.
    log:
      process.env.PRISMA_QUERY_LOG === 'true'
        ? ['query', 'error', 'warn']
        : ['error', 'warn'],
  })

// C-04: always cache on globalThis regardless of environment.
// The previous guard `if (NODE_ENV !== 'production')` created a new PrismaClient
// on every module import in production, exhausting the Supabase connection pool.
globalForPrisma.prisma = rawPrisma

const delegateCache = new WeakMap<object, object>()

function guardDelegate<T extends object>(delegate: T): T {
  const cached = delegateCache.get(delegate)
  if (cached) return cached as T

  const guarded = new Proxy(delegate, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver)
      if (typeof value !== 'function') return value

      return (...args: unknown[]) => {
        assertDatabaseOperationsEnabled()
        return Reflect.apply(value, target, args)
      }
    },
  })

  delegateCache.set(delegate, guarded)
  return guarded
}

/**
 * The client for the identity in force right now.
 *
 * Inside a worker context (entered by `runJob`) this is the `outreach_worker`
 * client; everywhere else — every request path, and anything running outside a
 * job — it is the `outreach_app` client. Resolving per access rather than per
 * import is what lets shared modules in `lib/db/*`, `lib/server/*` and
 * `lib/email/*` be used by both jobs and requests while each gets the right
 * credential. See `lib/db/context.ts` for why identity is ambient.
 *
 * The worker client is built lazily and fails closed, so a request path can
 * never accidentally construct it: nothing resolves to it without an active
 * worker context.
 */
function activeClient(): PrismaClient {
  return currentDatabaseIdentity() === 'worker' ? getWorkerPrisma() : rawPrisma
}

/**
 * Blocks Prisma model operations, raw queries, transactions, and explicit
 * connections before the Prisma engine can open a database connection.
 * PrismaClient construction and `$disconnect` remain safe in disabled mode.
 */
export const prisma = new Proxy(rawPrisma, {
  get(_target, property, _receiver) {
    // Resolved per access so the ambient identity is always current, even when
    // a module captured `prisma` at import time.
    const target = activeClient()
    const value: unknown = Reflect.get(target, property, target)

    if (typeof value === 'function') {
      if (property === '$disconnect') return value.bind(target)

      return (...args: unknown[]) => {
        assertDatabaseOperationsEnabled()
        return Reflect.apply(value, target, args)
      }
    }

    if (typeof value === 'object' && value !== null) {
      return guardDelegate(value)
    }

    return value
  },
}) as PrismaClient

/**
 * The application client, bypassing context resolution.
 *
 * Only for code that must use the application identity regardless of context —
 * currently nothing. Prefer `prisma`.
 */
export const applicationPrisma = rawPrisma
