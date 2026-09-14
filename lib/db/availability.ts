import { Prisma } from '@prisma/client'

import { DATABASE_OPERATIONS_DISABLED_MESSAGE } from '@/lib/safety/controls'

/**
 * Telling "the database would not answer" apart from "the answer was no".
 *
 * Why this is its own module
 * -------------------------
 * The data helpers in `lib/db/*` mostly end in `catch { return null }`, which
 * collapses two completely different situations into one value. A caller then has
 * to guess, and every caller guessed wrong in the same direction:
 *
 *   - `getUserByEmail` returning null meant both "no such user" and "the database
 *     refused the query", so the login route answered **401 Invalid credentials**
 *     for a database outage. That is the worst possible wording: it tells a person
 *     their password is wrong when it is not, and it hides an operational fault
 *     behind a routine-looking rejection.
 *   - `createWorkspace` returning null meant both "slug taken" and "database
 *     refused", so registration answered **500 Failed to create workspace** when
 *     the Phase 0 capability guard was simply switched off.
 *
 * Registration was fixed by returning a typed outcome from its own service. Login
 * cannot use that type — it is not registering anything — so the shared part is
 * extracted here: one predicate both paths can use to recognise an unavailable
 * database, and answer 503 rather than inventing a domain meaning for it.
 *
 * This module deliberately does not log or re-wrap anything. It answers one
 * question about a thrown value.
 */

/**
 * True when a thrown value means the database could not be reached or was
 * deliberately switched off — not that the requested data was absent.
 *
 * Covers three cases:
 *
 *  - the Phase 0 capability guard in `lib/db/client.ts`, which throws a fixed
 *    message when `DATABASE_OPERATIONS_ENABLED` is not exactly `'true'`;
 *  - Prisma failing to initialise or connect, including a pooler refusing the
 *    connection;
 *  - Prisma's own "cannot reach database server" request error.
 *
 * A constraint violation, a missing row or a validation failure is **not**
 * unavailability: those are real answers and callers must keep handling them.
 */
export function isDatabaseUnavailable(error: unknown): boolean {
  if (error instanceof Error && error.message === DATABASE_OPERATIONS_DISABLED_MESSAGE) {
    return true
  }

  if (error instanceof Prisma.PrismaClientInitializationError) return true

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    // P1001 cannot reach the server, P1002 timed out, P1017 the server closed the
    // connection, P2024 the pool could not hand out a connection in time. All
    // four describe the database being unreachable or saturated rather than a
    // domain outcome — P2024 in particular is what a burst of parallel queries
    // hits when it outruns `connection_limit`, and reporting that as a 500 hides
    // a capacity problem behind what looks like a broken endpoint.
    return (
      error.code === 'P1001' ||
      error.code === 'P1002' ||
      error.code === 'P1017' ||
      error.code === 'P2024'
    )
  }

  return false
}

/** Thrown by helpers that must not collapse unavailability into a null result. */
export class DatabaseUnavailableError extends Error {
  constructor() {
    super('The database is unavailable')
    this.name = 'DatabaseUnavailableError'
  }
}
