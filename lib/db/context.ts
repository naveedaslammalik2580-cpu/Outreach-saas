/**
 * Which database identity the current execution context runs as.
 *
 * The problem this solves
 * ----------------------
 * Phase 8A proved `WORKER_DATABASE_URL` authenticates as `outreach_worker`, and
 * that the role's grants are correctly narrow: no `DELETE` anywhere, no
 * `RefreshToken`, no secret `User` column. But every `lib/jobs/*` module reached
 * the database through the single `prisma` singleton built from `DATABASE_URL`,
 * so the worker credential was verified and then never used. Jobs ran as
 * `outreach_app`, and the narrower grant surface protected nothing.
 *
 * The obvious fix — import a different client in each job module — does not
 * actually work. Jobs do almost no direct querying; they call into
 * `lib/server/*`, `lib/db/*` and `lib/email/*`, and *those* modules import
 * `prisma` directly. Threading a client parameter through every one of them is a
 * large refactor of code that request paths also use, and a single missed call
 * site silently restores the broad credential.
 *
 * So the identity is ambient instead of passed. `runJob` enters a worker
 * context; `lib/db/client.ts` resolves `prisma` to the worker client whenever a
 * worker context is active, and to the application client otherwise. Every
 * downstream service follows automatically, with no call-site changes and no
 * way to forget one.
 *
 * `AsyncLocalStorage` is the right primitive: the context follows the async call
 * tree, so a job's `await` chain stays in worker identity while a concurrent
 * HTTP request on the same process does not. Nothing here opens a connection or
 * reads a credential — it only records which identity applies.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

/** The database identity a piece of work runs as. */
export type DatabaseIdentity = 'application' | 'worker'

interface DatabaseContext {
  identity: DatabaseIdentity
  /** For diagnostics only: what entered this context. Never a credential. */
  reason: string
}

const storage = new AsyncLocalStorage<DatabaseContext>()

/**
 * The identity in force right now. `application` unless a worker context is
 * active, so the safe default applies to every request path and to any code
 * that runs outside a job.
 */
export function currentDatabaseIdentity(): DatabaseIdentity {
  return storage.getStore()?.identity ?? 'application'
}

/** Diagnostic label for the active context, or null outside one. */
export function currentDatabaseContextReason(): string | null {
  return storage.getStore()?.reason ?? null
}

/**
 * Run `fn` as the worker database identity.
 *
 * Everything `fn` awaits — however deep, including shared service modules —
 * resolves `prisma` to the worker client. The context unwinds when `fn`
 * settles, so a thrown job cannot leak worker identity into later work on the
 * same process.
 */
export function runAsWorker<T>(reason: string, fn: () => Promise<T>): Promise<T> {
  return storage.run({ identity: 'worker', reason }, fn)
}

/**
 * Run `fn` as the application identity, even inside a worker context.
 *
 * Deliberately narrow: a job that must touch something the worker role cannot
 * reach has to say so explicitly and locally, rather than the whole job running
 * with broader rights. Nothing uses this yet; it exists so that the need, when
 * it arises, is visible in a diff instead of solved by widening a grant.
 */
export function runAsApplication<T>(reason: string, fn: () => Promise<T>): Promise<T> {
  return storage.run({ identity: 'application', reason }, fn)
}
