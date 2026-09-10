-- ═══════════════════════════════════════════════════════════════════════════
-- Phase 7, step 1 of 5 — READ-ONLY inventory
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Run this FIRST, before anything destructive, and read the output.
--
-- It changes nothing. Its purpose is to establish, from the database itself
-- rather than from an assumption, three things the reset script depends on:
--
--   1. exactly which objects exist in `public`;
--   2. that none of them holds rows worth keeping;
--   3. that both migration ledgers really are empty.
--
-- The reset in 01_reset_application_objects.sql drops a fixed, named list of
-- Outreach SaaS objects. If query 1 below shows a table in `public` that is
-- NOT on that list, stop and decide what it is before continuing — the reset
-- will leave it in place, and the baseline may then fail or coexist with
-- something unexpected.

\echo '── 1. Every table in public, with its row count ──────────────────────'

SELECT
  c.relname                                   AS table_name,
  c.reltuples::bigint                         AS estimated_rows,
  pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size,
  c.relrowsecurity                            AS rls_enabled,
  c.relforcerowsecurity                       AS rls_forced,
  pg_get_userbyid(c.relowner)                 AS owner
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
ORDER BY c.relname;

\echo '── 2. Exact row counts (slower, but reltuples can be stale) ──────────'
-- Estimated counts above come from the planner and are unreliable on a
-- database that was never analysed. This counts for real.

SELECT
  table_name,
  (xpath('/row/c/text()',
         query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name),
                      false, true, '')))[1]::text::bigint AS exact_rows
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_type = 'BASE TABLE'
ORDER BY exact_rows DESC, table_name;

\echo '── 3. Enum types in public ───────────────────────────────────────────'

SELECT t.typname AS enum_type, count(e.enumlabel) AS labels
FROM pg_type t
JOIN pg_namespace n ON n.oid = t.typnamespace
LEFT JOIN pg_enum e ON e.enumtypid = t.oid
WHERE n.nspname = 'public' AND t.typtype = 'e'
GROUP BY t.typname
ORDER BY t.typname;

\echo '── 4. Functions in public (the rls_auto_enable question) ─────────────'

SELECT
  p.proname                                AS function_name,
  pg_get_function_identity_arguments(p.oid) AS arguments,
  p.prosecdef                              AS security_definer,
  pg_get_userbyid(p.proowner)              AS owner,
  array_to_string(p.proacl, ', ')          AS acl
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
ORDER BY p.proname;

\echo '── 5. Prisma migration ledger ────────────────────────────────────────'
-- Expected: the table does not exist at all. If it exists with rows, the
-- database was migrated by Prisma at some point and this is NOT the
-- empty-baseline case the plan assumes.

SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS prisma_ledger_exists;

SELECT migration_name, finished_at, rolled_back_at, applied_steps_count
FROM public._prisma_migrations
ORDER BY started_at;

\echo '── 6. Supabase migration ledger ──────────────────────────────────────'
-- Expected: zero rows. Read-only; the schema is Supabase-managed and is never
-- modified by anything in this directory.

SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version;

\echo '── 7. Grants held by the browser-facing roles on public tables ───────'
-- Expected AFTER 02_supabase_security.sql: zero rows. Before it, on a stock
-- Supabase project, anon and authenticated typically hold broad grants here.

SELECT grantee, table_name, string_agg(DISTINCT privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('anon', 'authenticated', 'PUBLIC')
GROUP BY grantee, table_name
ORDER BY grantee, table_name;

\echo '── 8. Roles that exist ───────────────────────────────────────────────'

SELECT rolname, rolcanlogin, rolsuper, rolbypassrls
FROM pg_roles
WHERE rolname IN (
  'postgres', 'anon', 'authenticated', 'service_role', 'authenticator',
  'outreach_app', 'outreach_worker'
)
ORDER BY rolname;

\echo '── 9. Installed extensions ───────────────────────────────────────────'
-- Recorded only. Nothing in Phase 7 installs, drops or alters an extension.

SELECT e.extname, n.nspname AS schema, e.extversion
FROM pg_extension e
JOIN pg_namespace n ON n.oid = e.extnamespace
ORDER BY e.extname;

\echo 'Phase 6B: Brand structures and migration evidence'
SELECT to_regclass('public."Brand"') AS brand_table,
       to_regclass('public."BrandMembership"') AS membership_table;
-- If any environment has applied this baseline, STOP: it cannot be rewritten.
-- Inspect migration history queries above before approving any later action.
SELECT c.conrelid::regclass AS child, c.conname, pg_get_constraintdef(c.oid)
FROM pg_constraint c WHERE c.conrelid IN
 (to_regclass('public."Brand"'), to_regclass('public."BrandMembership"'))
ORDER BY child, c.conname;
-- Extension ownership is authoritative; a public name alone proves nothing.
SELECT e.extname, pg_describe_object(d.classid,d.objid,d.objsubid) AS owned_object
FROM pg_depend d JOIN pg_extension e ON e.oid=d.refobjid
WHERE d.deptype='e' ORDER BY e.extname, owned_object;
