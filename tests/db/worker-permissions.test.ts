/**
 * Phase 8B §6 — the worker role's real permission boundary, re-verified after
 * the worker-client and JobLock changes.
 *
 * Every expected denial runs in auto-commit on a connection that is probed
 * afterwards, so a `25P02` can never be mistaken for a successful permission
 * test (`assertDenied` rejects that SQLSTATE explicitly).
 *
 * Writes that are *supposed* to succeed happen inside a transaction that is
 * always rolled back, so the suite leaves no row behind.
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import type { PrismaClient } from '@prisma/client'

import { connect, disconnect, assertDenied, id, sanitize, cleanupRun } from './helpers'

let worker: PrismaClient
let app: PrismaClient
let owner: PrismaClient

before(() => {
  worker = connect('WORKER_DATABASE_URL')
  app = connect('DATABASE_URL')
  owner = connect('MIGRATION_DATABASE_URL')
})

after(async () => {
  // The INSERT/UPDATE test rolls back, but a refused statement or an aborted run
  // can still leave a namespaced lock row behind. Clean the one table this suite
  // writes to, scoped to this run's ids.
  await cleanupRun(owner, ['JobLock'])
  await disconnect(worker, app, owner)
})

test('the worker client authenticates as outreach_worker', async () => {
  const rows = await worker.$queryRawUnsafe<Array<{ cu: string; su: string }>>(
    'SELECT current_user AS cu, session_user AS su',
  )
  assert.equal(rows[0]!.cu, 'outreach_worker')
  assert.equal(rows[0]!.su, 'outreach_worker')
})

test('the application client still authenticates as outreach_app', async () => {
  const rows = await app.$queryRawUnsafe<Array<{ cu: string }>>('SELECT current_user AS cu')
  assert.equal(rows[0]!.cu, 'outreach_app')
})

test('worker: required operational reads succeed', async () => {
  // Shapes taken from the real job queries, not invented.
  await worker.$queryRawUnsafe(
    'SELECT id, state, "leadId", "brandId", "claimedBy", "leaseExpiresAt", attempts ' +
      'FROM public."SendWorkItem" WHERE state = \'PENDING\'',
  )
  await worker.$queryRawUnsafe('SELECT name, "expiresAt", "lockedBy" FROM public."JobLock"')
  await worker.$queryRawUnsafe('SELECT count(*) FROM public."Campaign"')
  await worker.$queryRawUnsafe('SELECT count(*) FROM public."Workspace"')
  await worker.$queryRawUnsafe('SELECT count(*) FROM public."SenderAccount"')
  await worker.$queryRawUnsafe('SELECT count(*) FROM public."EmailUsage"')
  await worker.$queryRawUnsafe('SELECT count(*) FROM public."EmailSuppression"')
  await worker.$queryRawUnsafe('SELECT id, email, name, role, "workspaceId" FROM public."User" LIMIT 1')
})

test('worker: required INSERT and UPDATE succeed in a rolled-back transaction', async () => {
  const lockName = id('perm_probe_lock')

  await assert.rejects(
    worker.$transaction(async (tx) => {
      // INSERT on an operational table.
      const inserted = await tx.$executeRawUnsafe(
        `INSERT INTO public."JobLock" ("name","lockedAt","expiresAt","lockedBy")
         VALUES ($1, now(), now() + interval '60 seconds', $2)`,
        lockName,
        'probe',
      )
      assert.equal(inserted, 1, 'worker could not INSERT')

      // UPDATE on the same table.
      const updated = await tx.$executeRawUnsafe(
        `UPDATE public."JobLock" SET "expiresAt" = now() + interval '120 seconds' WHERE "name" = $1`,
        lockName,
      )
      assert.equal(updated, 1, 'worker could not UPDATE')

      throw new Error('ROLLBACK_SENTINEL')
    }),
    /ROLLBACK_SENTINEL/,
  )

  // Prove the rollback really happened.
  const left = await owner.$queryRawUnsafe<Array<{ c: bigint }>>(
    `SELECT count(*) AS c FROM public."JobLock" WHERE name = $1`,
    lockName,
  )
  assert.equal(Number(left[0]!.c), 0, 'rolled-back row survived')
})

test('worker: DELETE is denied on every table it can otherwise write', async () => {
  for (const table of ['JobLock', 'SendWorkItem', 'EmailLog', 'Lead', 'Notification', 'ActivityLog']) {
    await assertDenied(worker, `worker DELETE ${table}`, `DELETE FROM public."${table}" WHERE false`)
  }
})

test('worker: RefreshToken is unreachable', async () => {
  await assertDenied(worker, 'worker read RefreshToken', 'SELECT id FROM public."RefreshToken" LIMIT 1')
  // Uses a column that actually exists, so a failure here is a privilege
  // decision rather than an undefined-column error (42703).
  await assertDenied(
    worker,
    'worker write RefreshToken',
    `UPDATE public."RefreshToken" SET "token" = "token" WHERE false`,
  )
})

test('worker: LeadImportPreview is unreachable, and no worker path needs it', async () => {
  await assertDenied(
    worker,
    'worker read LeadImportPreview',
    'SELECT id FROM public."LeadImportPreview" LIMIT 1',
  )
})

test('worker: every secret User column is denied', async () => {
  const secretColumns = [
    'passwordHash',
    'resetToken',
    'resetTokenExpiry',
    'verifyToken',
    'verifyTokenExpiry',
    'sessionVersion',
    'sessionsValidFrom',
  ]
  for (const column of secretColumns) {
    await assertDenied(worker, `worker read User.${column}`, `SELECT "${column}" FROM public."User" LIMIT 1`)
  }
  // `SELECT *` would include them, so it must fail as a whole.
  await assertDenied(worker, 'worker SELECT * on User', 'SELECT * FROM public."User" LIMIT 1')
})

test('worker: DDL, roles, policies and RLS are denied', async () => {
  const unique = id('ddl')
  await assertDenied(worker, 'worker CREATE TABLE', `CREATE TABLE public."${unique}" (id text primary key)`)
  await assertDenied(worker, 'worker CREATE SCHEMA', `CREATE SCHEMA "${unique}_schema"`)
  await assertDenied(worker, 'worker ALTER TABLE', `ALTER TABLE public."JobLock" ADD COLUMN "${unique}_c" text`)
  await assertDenied(worker, 'worker DROP TABLE', `DROP TABLE public."JobLock"`)
  await assertDenied(worker, 'worker ALTER ROLE', `ALTER ROLE outreach_worker WITH BYPASSRLS`)
  await assertDenied(worker, 'worker CREATE ROLE', `CREATE ROLE "${unique}_role"`)
  await assertDenied(worker, 'worker CREATE POLICY', `CREATE POLICY "${unique}_p" ON public."JobLock" USING (true)`)
  await assertDenied(
    worker,
    'worker DISABLE RLS',
    `ALTER TABLE public."SendWorkItem" DISABLE ROW LEVEL SECURITY`,
  )

  // Nothing may survive a refused DDL statement.
  const leftovers = await owner.$queryRawUnsafe<Array<{ c: bigint }>>(
    `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE $1)
          + (SELECT count(*) FROM pg_namespace WHERE nspname LIKE $1)
          + (SELECT count(*) FROM pg_roles WHERE rolname LIKE $1) AS c`,
    `${unique}%`,
  )
  assert.equal(Number(leftovers[0]!.c), 0, 'a refused DDL statement left an object behind')
})

test('worker: Supabase-managed schemas are denied', async () => {
  await assertDenied(worker, 'worker read auth.users', 'SELECT id FROM auth.users LIMIT 1')
  await assertDenied(worker, 'worker read storage.objects', 'SELECT id FROM storage.objects LIMIT 1')
  await assertDenied(worker, 'worker read vault secrets', 'SELECT id FROM vault.decrypted_secrets LIMIT 1')
})

test('worker: the migration ledger is denied', async () => {
  await assertDenied(worker, 'worker read ledger', 'SELECT id FROM public._prisma_migrations LIMIT 1')
  await assertDenied(
    worker,
    'worker update ledger',
    'UPDATE public._prisma_migrations SET checksum = checksum WHERE false',
  )
})

test('worker: grants cannot be changed — asserted on the catalog, not on a throw', async () => {
  // Postgres warns rather than errors when a role lacks GRANT OPTION, so the
  // only meaningful assertion is that the privilege surface does not move.
  const surface = async () => {
    const rows = await owner.$queryRawUnsafe<Array<{ f: string }>>(
      `SELECT md5(string_agg(x,'|' ORDER BY x)) AS f FROM (
         SELECT grantee||':'||table_name||':'||privilege_type||':'||is_grantable AS x
         FROM information_schema.role_table_grants WHERE table_schema='public') s`,
    )
    return rows[0]!.f
  }

  const before = await surface()
  for (const sql of [
    `GRANT SELECT ON public."RefreshToken" TO outreach_worker`,
    `GRANT SELECT ON public."Lead" TO anon`,
    `GRANT ALL ON public."JobLock" TO authenticated`,
  ]) {
    try {
      await worker.$executeRawUnsafe(sql)
    } catch (e) {
      // Either outcome is acceptable; only the catalog decides.
      assert.ok(!/unexpected/i.test(sanitize((e as Error).message)))
    }
  }
  assert.equal(await surface(), before, 'the privilege surface moved')

  const browser = await owner.$queryRawUnsafe<Array<{ c: bigint }>>(
    `SELECT count(*) AS c FROM information_schema.role_table_grants
     WHERE table_schema='public' AND grantee IN ('anon','authenticated','PUBLIC')`,
  )
  assert.equal(Number(browser[0]!.c), 0, 'browser roles gained privileges')
})

test('worker role attributes remain correctly restricted', async () => {
  const rows = await owner.$queryRawUnsafe<
    Array<{
      rolname: string
      rolcanlogin: boolean
      rolsuper: boolean
      rolcreatedb: boolean
      rolcreaterole: boolean
      rolreplication: boolean
      rolbypassrls: boolean
    }>
  >(
    `SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
     FROM pg_roles WHERE rolname IN ('outreach_app','outreach_worker') ORDER BY rolname`,
  )

  assert.equal(rows.length, 2)
  for (const r of rows) {
    assert.equal(r.rolcanlogin, true, `${r.rolname} cannot log in`)
    assert.equal(r.rolsuper, false, `${r.rolname} is superuser`)
    assert.equal(r.rolcreatedb, false, `${r.rolname} has CREATEDB`)
    assert.equal(r.rolcreaterole, false, `${r.rolname} has CREATEROLE`)
    assert.equal(r.rolreplication, false, `${r.rolname} has REPLICATION`)
    assert.equal(r.rolbypassrls, false, `${r.rolname} has BYPASSRLS`)
  }
})

test('the worker holds DELETE on no table at all', async () => {
  const rows = await owner.$queryRawUnsafe<Array<{ c: bigint }>>(
    `SELECT count(*) AS c FROM information_schema.role_table_grants
     WHERE table_schema='public' AND grantee='outreach_worker' AND privilege_type='DELETE'`,
  )
  assert.equal(Number(rows[0]!.c), 0, 'the JobLock fix was undone by granting DELETE')
})

test('default privileges no longer expose future tables to browser roles', async () => {
  const rows = await owner.$queryRawUnsafe<Array<{ objtype: string; acl: string }>>(
    `SELECT d.defaclobjtype AS objtype, d.defaclacl::text AS acl
     FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace
     WHERE n.nspname = 'public' AND pg_get_userbyid(d.defaclrole) = 'postgres'`,
  )

  assert.ok(rows.length > 0, 'no default ACL rows found for postgres in public')
  for (const r of rows) {
    assert.doesNotMatch(r.acl, /\banon=/, `anon still in default ACL for ${r.objtype}`)
    assert.doesNotMatch(r.acl, /\bauthenticated=/, `authenticated still in default ACL for ${r.objtype}`)
  }
})
