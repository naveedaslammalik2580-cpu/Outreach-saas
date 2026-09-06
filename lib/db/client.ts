import { PrismaClient } from '@prisma/client'
import { assertDatabaseOperationsEnabled } from '@/lib/safety/controls'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

const rawPrisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log:
      process.env.NODE_ENV === 'development'
        ? ['query', 'error', 'warn']
        : ['error'],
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
 * Blocks Prisma model operations, raw queries, transactions, and explicit
 * connections before the Prisma engine can open a database connection.
 * PrismaClient construction and `$disconnect` remain safe in disabled mode.
 */
export const prisma = new Proxy(rawPrisma, {
  get(target, property, receiver) {
    const value: unknown = Reflect.get(target, property, receiver)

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
