/**
 * Database connection-role safety.
 *
 * The point of these checks is narrow and important: a runtime that connects
 * as the schema owner starts perfectly well and silently disables every
 * row-level-security policy, because the owner bypasses RLS. That is worse
 * than a missing variable, which fails loudly.
 *
 * Every URL below is fabricated and unroutable.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  assertSafeDatabaseRoles,
  databaseRoleOf,
  databaseRoleProblems,
  isOwnerConnection,
  RUNTIME_ROLE,
} from '@/lib/config/databaseRoles'

const POOLED = (role: string) =>
  `postgresql://${role}.abcdefghijklmnop:pw@aws-1-ap-southeast-2.pooler.supabase.com:6543/postgres`
const DIRECT = (role: string) => `postgresql://${role}:pw@db.example.invalid:5432/postgres`

test('the role is read from the username, pooled or direct', () => {
  // Supabase's pooler encodes the tenant as `<role>.<project-ref>`.
  assert.equal(databaseRoleOf(POOLED('outreach_app')), 'outreach_app')
  assert.equal(databaseRoleOf(POOLED('postgres')), 'postgres')
  // A direct connection carries the bare role name.
  assert.equal(databaseRoleOf(DIRECT('outreach_worker')), 'outreach_worker')
  assert.equal(databaseRoleOf(undefined), null)
  assert.equal(databaseRoleOf('not a url'), null)
})

test('owner roles are recognised through the pooler username format', () => {
  assert.equal(isOwnerConnection(POOLED('postgres')), true)
  assert.equal(isOwnerConnection(DIRECT('supabase_admin')), true)
  assert.equal(isOwnerConnection(POOLED('outreach_app')), false)
})

test('a runtime connecting as the owner is refused', () => {
  const problems = databaseRoleProblems({
    strict: true,
    env: { DATABASE_URL: POOLED('postgres') } as NodeJS.ProcessEnv,
  })
  assert.equal(problems.length, 1)
  assert.match(problems[0]!, /schema owner/)
  assert.match(problems[0]!, /bypasses row-level security/)
  // The remedy names the variable and the role, never a value.
  assert.match(problems[0]!, new RegExp(RUNTIME_ROLE))
  assert.ok(!problems[0]!.includes('pw'), 'no password may appear in the message')
  assert.ok(!problems[0]!.includes('pooler.supabase.com'), 'no host may appear either')
})

test('the restricted runtime role passes', () => {
  const problems = databaseRoleProblems({
    strict: true,
    env: { DATABASE_URL: POOLED('outreach_app') } as NodeJS.ProcessEnv,
  })
  assert.deepEqual(problems, [])
})

test('a missing runtime URL is reported', () => {
  const problems = databaseRoleProblems({ strict: true, env: {} as NodeJS.ProcessEnv })
  assert.equal(problems.length, 1)
  assert.match(problems[0]!, /DATABASE_URL is not set/)
})

test('the worker is only checked once background jobs are enabled', () => {
  const base = { DATABASE_URL: POOLED('outreach_app') }

  // Jobs off: no worker connection is needed, so the owner fallback is not yet
  // a finding.
  assert.deepEqual(
    databaseRoleProblems({ strict: true, env: { ...base } as NodeJS.ProcessEnv }),
    [],
  )

  // Jobs on, worker unset: it would fall back to the runtime URL, which is
  // fine here because the runtime is already restricted.
  assert.deepEqual(
    databaseRoleProblems({
      strict: true,
      env: { ...base, BACKGROUND_JOBS_ENABLED: 'true' } as NodeJS.ProcessEnv,
    }),
    [],
  )

  // Jobs on, worker pointed at the owner: refused.
  const problems = databaseRoleProblems({
    strict: true,
    env: {
      ...base,
      BACKGROUND_JOBS_ENABLED: 'true',
      WORKER_DATABASE_URL: POOLED('postgres'),
    } as NodeJS.ProcessEnv,
  })
  assert.equal(problems.length, 1)
  assert.match(problems[0]!, /worker connection authenticates as the schema owner/)
})

test('a database URL exposed through NEXT_PUBLIC_* is refused', () => {
  const problems = databaseRoleProblems({
    strict: true,
    env: {
      DATABASE_URL: POOLED('outreach_app'),
      NEXT_PUBLIC_DB: POOLED('outreach_app'),
    } as NodeJS.ProcessEnv,
  })
  assert.equal(problems.length, 1)
  assert.match(problems[0]!, /NEXT_PUBLIC_DB/)
  assert.match(problems[0]!, /inlined into the browser bundle/)
})

test('seeding is refused in production', () => {
  const problems = databaseRoleProblems({
    strict: true,
    env: {
      DATABASE_URL: POOLED('outreach_app'),
      ALLOW_DATABASE_SEED: 'true',
      NODE_ENV: 'production',
    } as NodeJS.ProcessEnv,
  })
  assert.equal(problems.length, 1)
  assert.match(problems[0]!, /ALLOW_DATABASE_SEED is true in production/)
})

test('production throws, development warns', () => {
  const ownerEnv = { DATABASE_URL: POOLED('postgres') } as NodeJS.ProcessEnv

  assert.throws(
    () => assertSafeDatabaseRoles({ strict: true, env: ownerEnv }),
    /Unsafe database connection configuration/,
  )

  const warnings: unknown[] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => warnings.push(args[0])
  try {
    assertSafeDatabaseRoles({ strict: false, env: ownerEnv })
  } finally {
    console.warn = original
  }
  assert.equal(warnings.length, 1)
  assert.match(String(warnings[0]), /schema owner/)
})
