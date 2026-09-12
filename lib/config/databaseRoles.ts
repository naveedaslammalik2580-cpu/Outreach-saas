/**
 * Which database role each connection authenticates as, and what is unsafe.
 *
 * The schema is owned by the migration role (`postgres` on Supabase). That role
 * owns every table and holds `BYPASSRLS`, so a runtime connecting as the owner
 * silently defeats the entire row-level-security layer configured in Phase 7 —
 * every policy still exists, and none of them applies.
 *
 * Separating the connections is what makes that layer load-bearing:
 *
 *   MIGRATION  owner. DDL only, never serves a request.
 *   RUNTIME    `outreach_app`. Full DML on application tables, no DDL,
 *              not the owner, subject to RLS.
 *   WORKER     `outreach_worker`. Narrower still: no DELETE anywhere, no
 *              access to RefreshToken or to any secret User column.
 *   SEED       an explicitly privileged connection, used only behind the
 *              seed's two capability guards.
 *
 * Nothing in this module reads or logs a password. It parses the *username*
 * out of a connection URL and nothing else, and every error message it
 * produces names variables rather than values.
 */

/** Roles that own the schema and must never serve application traffic. */
const OWNER_ROLES = new Set(['postgres', 'supabase_admin'])

/** The role the application runtime is expected to authenticate as. */
export const RUNTIME_ROLE = 'outreach_app'

/** The role the sending worker is expected to authenticate as. */
export const WORKER_ROLE = 'outreach_worker'

/**
 * The role a connection string authenticates as, or null if it cannot be read.
 *
 * Supabase's pooler encodes the tenant in the username as `<role>.<project-ref>`,
 * so the role is the part before the first dot. A direct (non-pooled) connection
 * carries the bare role name. Both are handled.
 *
 * Never returns, logs or throws any other part of the URL.
 */
export function databaseRoleOf(url: string | undefined): string | null {
  if (!url) return null
  try {
    const username = new URL(url).username
    if (!username) return null
    return decodeURIComponent(username).split('.')[0] ?? null
  } catch {
    // A malformed URL is reported by the caller as "unreadable", never echoed.
    return null
  }
}

/** True when this connection authenticates as a schema-owning role. */
export function isOwnerConnection(url: string | undefined): boolean {
  const role = databaseRoleOf(url)
  return role !== null && OWNER_ROLES.has(role)
}

/**
 * The subset of the environment these checks need.
 *
 * Deliberately `Record<string, string | undefined>` rather than
 * `NodeJS.ProcessEnv`: `process.env` is assignable to it, and a caller — a test
 * especially — can pass a plain object literal without a cast. Casting to
 * `ProcessEnv` to satisfy a type this code never uses would be noise.
 */
export type EnvLike = Record<string, string | undefined>

export interface RoleCheckOptions {
  /** Treat findings as fatal. True in production. */
  strict: boolean
  env?: EnvLike
}

/**
 * Problems with the configured database connections, worst first.
 *
 * Returns messages rather than throwing, so a caller can decide whether to
 * refuse startup or warn. No message contains a URL, a password or a host.
 */
export function databaseRoleProblems(options: RoleCheckOptions): string[] {
  const env = options.env ?? process.env
  const problems: string[] = []

  const runtimeUrl = env.DATABASE_URL
  if (!runtimeUrl) {
    problems.push('DATABASE_URL is not set. The application has no database connection.')
  } else if (isOwnerConnection(runtimeUrl)) {
    problems.push(
      `DATABASE_URL authenticates as the schema owner ("${databaseRoleOf(runtimeUrl)}"). ` +
        `The owner bypasses row-level security, so every policy is inert. ` +
        `Point DATABASE_URL at the restricted "${RUNTIME_ROLE}" role and keep the owner ` +
        `credential for MIGRATION_DATABASE_URL only.`,
    )
  } else if (databaseRoleOf(runtimeUrl) === WORKER_ROLE) {
    // Not an RLS hole — the opposite. The worker role is deliberately narrower
    // than the runtime: no DELETE anywhere, no RefreshToken, no secret User
    // column. A runtime on it starts and then fails obscurely deep inside the
    // auth flow, because refresh-token rotation cannot read its own table.
    problems.push(
      `DATABASE_URL authenticates as the restricted worker role ("${WORKER_ROLE}"), ` +
        `which has no access to RefreshToken and cannot DELETE. The application ` +
        `would start and then fail inside authentication. Point DATABASE_URL at ` +
        `"${RUNTIME_ROLE}" and keep the worker credential for WORKER_DATABASE_URL.`,
    )
  } else if (databaseRoleOf(runtimeUrl) === null) {
    problems.push('DATABASE_URL could not be parsed, so its database role cannot be confirmed.')
  }

  // The worker only needs its own connection when background jobs are on.
  if (env.BACKGROUND_JOBS_ENABLED === 'true') {
    const workerUrl = env.WORKER_DATABASE_URL ?? runtimeUrl
    if (isOwnerConnection(workerUrl)) {
      problems.push(
        `The worker connection authenticates as the schema owner. Set WORKER_DATABASE_URL ` +
          `to the restricted "${WORKER_ROLE}" role before enabling BACKGROUND_JOBS_ENABLED.`,
      )
    }
  }

  // A database URL must never reach the browser bundle. Next.js inlines every
  // NEXT_PUBLIC_* value at build time, so this would ship the credential.
  for (const key of Object.keys(env)) {
    if (!key.startsWith('NEXT_PUBLIC_')) continue
    const value = env[key]
    if (value && /^postgres(ql)?:\/\//i.test(value)) {
      problems.push(
        `${key} contains a database connection string. Every NEXT_PUBLIC_* value is ` +
          `inlined into the browser bundle. Rename it so it is server-only.`,
      )
    }
  }

  // The seed must never run against the runtime connection by accident.
  if (env.ALLOW_DATABASE_SEED === 'true' && env.NODE_ENV === 'production') {
    problems.push('ALLOW_DATABASE_SEED is true in production. The seed writes fictional data.')
  }

  return problems
}

/**
 * Refuses to start when the database connections are configured unsafely.
 *
 * Fatal in production; a warning elsewhere, so a developer pointing at a local
 * Postgres as `postgres` is told once rather than blocked.
 */
export function assertSafeDatabaseRoles(options?: Partial<RoleCheckOptions>): void {
  const env = options?.env ?? process.env
  const strict = options?.strict ?? env.NODE_ENV === 'production'
  const problems = databaseRoleProblems({ strict, env })
  if (problems.length === 0) return

  const message =
    '[database-roles] Unsafe database connection configuration:\n' +
    problems.map((p) => `  • ${p}`).join('\n')

  if (strict) throw new Error(message)
  console.warn(message)
}
