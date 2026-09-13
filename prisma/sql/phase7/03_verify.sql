-- ═══════════════════════════════════════════════════════════════════════════
-- Phase 7, step 5 of 5 — READ-ONLY verification
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Run after the baseline migration and 02_supabase_security.sql. Every query
-- here is a SELECT: nothing is created, altered, dropped or written.
--
-- Each section states what a correct result looks like. A query that returns
-- the "expected" shape proves that object exists as designed; it does not
-- prove the application behaves correctly against it. Behaviour under real
-- concurrency is a separate gate — see the end of this file.

\echo '════ 1. Tables ═══════════════════════════════════════════════════════'
-- Expected: exactly 31 application tables, plus `_prisma_migrations`.

SELECT count(*) AS application_tables
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_type = 'BASE TABLE'
  AND table_name <> '_prisma_migrations';

SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY table_name;

-- Expected: no row. Names any table the baseline should have created but did
-- not, which is the failure mode a bare count would hide.
SELECT expected AS missing_table
FROM unnest(ARRAY[
  'Brand', 'BrandMembership',
  'ActivityLog', 'BatchApproval', 'BatchRecipient', 'BatchRecipientStep',
  'BatchStep', 'Campaign', 'CampaignLead', 'EmailDeadLetter', 'EmailLog',
  'EmailRetry', 'EmailSuppression', 'EmailTemplate', 'EmailUsage', 'FollowUp',
  'FollowUpSequence', 'JobLock', 'Lead', 'LeadImportPreview', 'LeadReply',
  'Notification', 'OutreachBatch', 'RateLimit', 'RefreshToken', 'SendWorkItem',
  'SenderAccount', 'SenderDayUsage', 'User', 'WebhookLog', 'Workspace'
]) AS expected
WHERE to_regclass(format('public.%I', expected)) IS NULL;

-- Expected: no row. `WebhookEvent` was in the old schema, is referenced by no
-- application code, and must not have come back.
SELECT 'WebhookEvent still exists' AS problem
WHERE to_regclass('public."WebhookEvent"') IS NOT NULL;

\echo '════ 2. Enum types ═══════════════════════════════════════════════════'
-- Expected: 15 types, with the label counts the application switches on.

SELECT t.typname AS enum_type, count(e.enumlabel) AS labels,
       string_agg(e.enumlabel, ', ' ORDER BY e.enumsortorder) AS values
FROM pg_type t
JOIN pg_namespace n ON n.oid = t.typnamespace
JOIN pg_enum e ON e.enumtypid = t.oid
WHERE n.nspname = 'public' AND t.typtype = 'e'
GROUP BY t.typname
ORDER BY t.typname;

\echo '════ 3. Columns ══════════════════════════════════════════════════════'
-- Full column inventory, for diffing against `prisma/schema.prisma`.

SELECT table_name, ordinal_position, column_name, data_type, udt_name,
       is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
ORDER BY table_name, ordinal_position;

-- The two columns whose nullability the tenant rule depends on.
-- Expected: `normalizedEmail` NOT NULL with NO default — an empty-string
-- default would collide across rows under the per-owner unique index — and
-- `sessionVersion` NOT NULL DEFAULT 0.
SELECT table_name, column_name, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (table_name, column_name) IN (
    (VALUES ('Lead', 'normalizedEmail'), ('User', 'sessionVersion'))
  );

\echo '════ 4. Primary keys ═════════════════════════════════════════════════'
-- Expected: one per table.

SELECT tc.table_name, tc.constraint_name,
       string_agg(kcu.column_name, ', ' ORDER BY kcu.ordinal_position) AS columns
FROM information_schema.table_constraints tc
JOIN information_schema.key_column_usage kcu
  ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
WHERE tc.table_schema = 'public' AND tc.constraint_type = 'PRIMARY KEY'
GROUP BY tc.table_name, tc.constraint_name
ORDER BY tc.table_name;

\echo '════ 5. Foreign keys and their delete rules ══════════════════════════'
-- Read the `delete_rule` column against the retention table in
-- docs/PHASE_6_DATABASE_BASELINE.md. A CASCADE where that document says
-- SET NULL means history will be destroyed by a deletion the application
-- treats as routine.

SELECT
  con.conrelid::regclass::text AS child_table,
  con.conname                  AS constraint_name,
  pg_get_constraintdef(con.oid) AS definition,
  CASE con.confdeltype
    WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT' WHEN 'c' THEN 'CASCADE'
    WHEN 'n' THEN 'SET NULL'  WHEN 'd' THEN 'SET DEFAULT'
  END AS delete_rule
FROM pg_constraint con
JOIN pg_namespace n ON n.oid = con.connamespace
WHERE n.nspname = 'public' AND con.contype = 'f'
ORDER BY child_table, constraint_name;

-- Inspect every composite foreign key below. These are the composite foreign keys that make a
-- cross-workspace reference impossible rather than merely checked in code.
SELECT
  con.conrelid::regclass::text AS child_table,
  con.conname                  AS constraint_name,
  pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con
JOIN pg_namespace n ON n.oid = con.connamespace
WHERE n.nspname = 'public' AND con.contype = 'f'
  AND array_length(con.conkey, 1) >= 2
ORDER BY child_table;

\echo '════ 6. Unique constraints and indexes ═══════════════════════════════'

SELECT schemaname, tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
ORDER BY tablename, indexname;

-- The uniqueness rules the application's correctness rests on. Expected: all
-- six present.
--   Lead      — the per-owner tenant rule: two members may each own the same
--               address, one member may not own it twice.
--   EmailLog / SendWorkItem — idempotency: the same logical send cannot
--               produce two messages.
--   SenderDayUsage — one counter per sender per workspace-local day.
--   Notification   — one notice per event per recipient.
--   WebhookLog     — one row per provider event, so a redelivery cannot be
--                    processed twice.
SELECT expected AS missing_unique_index
FROM unnest(ARRAY[
  'Lead_workspaceId_brandId_ownerId_normalizedEmail_key',
  'Brand_workspaceId_slug_key',
  'BrandMembership_brandId_userId_key',
  'EmailLog_idempotencyKey_key',
  'SendWorkItem_idempotencyKey_key',
  'SenderDayUsage_workspaceId_userId_senderAccountId_day_key',
  'Notification_userId_dedupeKey_key',
  'WebhookLog_provider_eventType_emailId_key'
]) AS expected
WHERE NOT EXISTS (
  SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = expected
);

-- Expected: no row. A provider message id is unique within one provider at
-- best; a UNIQUE index on `EmailLog.providerMessageId` would reject a
-- legitimate send the moment two providers issued the same string.
SELECT indexname AS providerMessageId_must_not_be_unique
FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'EmailLog'
  AND indexdef ILIKE '%UNIQUE%' AND indexdef ILIKE '%providerMessageId%';

-- Expected: no row. Every foreign key should have an index on its own
-- columns, or a deletion on the parent scans the whole child table. This is
-- the check that caught Campaign.senderAccountId, Campaign.templateId,
-- FollowUp.sequenceId and LeadReply.leadId.
SELECT
  con.conrelid::regclass::text AS child_table,
  con.conname                  AS unindexed_foreign_key,
  pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con
JOIN pg_namespace n ON n.oid = con.connamespace
WHERE n.nspname = 'public' AND con.contype = 'f'
  AND NOT EXISTS (
    SELECT 1 FROM pg_index i
    WHERE i.indrelid = con.conrelid
      AND (i.indkey::smallint[])[0:array_length(con.conkey, 1) - 1] @> con.conkey
  )
ORDER BY child_table, unindexed_foreign_key;

\echo '════ 7. CHECK constraints ════════════════════════════════════════════'
-- Expected: 45 named constraints from part 2 of the baseline migration.
-- NOT NULL is implemented as a check internally; `contype = ''c''` with a
-- non-generated name excludes those.

SELECT
  con.conrelid::regclass::text  AS table_name,
  con.conname                   AS constraint_name,
  pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con
JOIN pg_namespace n ON n.oid = con.connamespace
WHERE n.nspname = 'public' AND con.contype = 'c'
ORDER BY table_name, constraint_name;

SELECT count(*) AS check_constraints
FROM pg_constraint con
JOIN pg_namespace n ON n.oid = con.connamespace
WHERE n.nspname = 'public' AND con.contype = 'c';

\echo '════ 8. Row-level security ═══════════════════════════════════════════'
-- Expected: `rls_enabled` true for all 31 application tables.
-- `rls_forced` is expected false: the runtime roles do not own these tables,
-- so they are subject to RLS regardless, and leaving FORCE off keeps a
-- hands-on repair by the owner possible.

SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS rls_forced, pg_get_userbyid(c.relowner) AS owner
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r'
ORDER BY c.relname;

-- Expected: no row.
SELECT c.relname AS table_without_rls
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r'
  AND c.relname <> '_prisma_migrations'
  AND NOT c.relrowsecurity
ORDER BY c.relname;

\echo '════ 9. Policies ═════════════════════════════════════════════════════'
-- Expected: every policy names `outreach_app` or `outreach_worker` only.
-- No policy should mention `anon`, `authenticated`, `public` or `auth.uid()` —
-- this application does not use Supabase Auth, so an `auth.uid()` policy would
-- evaluate against a null and deny everything.

SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, policyname;

-- Expected: no row.
SELECT tablename, policyname, roles AS unexpected_role_in_policy
FROM pg_policies
WHERE schemaname = 'public'
  AND (roles && ARRAY['anon', 'authenticated', 'public']::name[]);

-- Expected: no row.
SELECT tablename, policyname AS policy_uses_supabase_auth
FROM pg_policies
WHERE schemaname = 'public'
  AND (coalesce(qual, '') ILIKE '%auth.uid()%' OR coalesce(with_check, '') ILIKE '%auth.uid()%');

\echo '════ 10. Grants ══════════════════════════════════════════════════════'

SELECT grantee, table_name,
       string_agg(DISTINCT privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN ('anon', 'authenticated', 'outreach_app', 'outreach_worker', 'PUBLIC')
GROUP BY grantee, table_name
ORDER BY grantee, table_name;

-- Expected: no row. This is the Data API question — if anon or authenticated
-- hold any grant on an application table, a browser can attempt to read it.
SELECT grantee, table_name, privilege_type AS browser_role_still_has_grant
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated');

-- Expected: no row. Schema USAGE is the outer wall.
SELECT grantee, privilege_type AS browser_role_has_schema_usage
FROM information_schema.usage_privileges
WHERE object_schema = 'public' AND grantee IN ('anon', 'authenticated');

-- Expected: no row. The worker must not be able to delete anything — a worker
-- that can delete an EmailLog can erase the evidence of a send it made.
SELECT table_name AS worker_has_delete
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND grantee = 'outreach_worker' AND privilege_type = 'DELETE';

-- Expected: no row. The worker must reach neither live session credentials
-- nor uploaded contact data.
SELECT table_name, privilege_type AS worker_reaches_restricted_table
FROM information_schema.role_table_grants
WHERE table_schema = 'public' AND grantee = 'outreach_worker'
  AND table_name IN ('RefreshToken', 'LeadImportPreview');

-- Expected: the listed non-secret columns only. Never `passwordHash`,
-- `resetToken`, `verifyToken` or `sessionVersion`.
SELECT column_name, privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public' AND table_name = 'User' AND grantee = 'outreach_worker'
ORDER BY column_name;

-- Expected: no row. No role may bypass RLS except the ones Supabase ships
-- that way; `outreach_app` and `outreach_worker` must never appear.
SELECT rolname AS role_bypasses_rls
FROM pg_roles
WHERE rolbypassrls AND rolname IN ('outreach_app', 'outreach_worker');

\echo '════ 11. Function execution privileges ═══════════════════════════════'
-- Expected: `rls_auto_enable` absent entirely. If a deployment kept it, it
-- must show no EXECUTE for PUBLIC, anon or authenticated.

SELECT
  p.oid::regprocedure::text     AS function_signature,
  p.prosecdef                   AS security_definer,
  pg_get_userbyid(p.proowner)   AS owner,
  coalesce(array_to_string(p.proacl, ', '), '(default: EXECUTE to PUBLIC)') AS acl
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
ORDER BY p.proname;

-- Review every row; platform/extension functions may legitimately be callable.
-- Do not revoke or drop an unidentified function based on its schema/name.
SELECT p.oid::regprocedure::text AS callable_by_browser_role
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND (
    has_function_privilege('anon', p.oid, 'EXECUTE')
    OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
  );

\echo '════ 12. Migration history ═══════════════════════════════════════════'
-- Expected: exactly one row —
--   20260909120000_baseline_empty_application_schema
-- with `finished_at` set, `rolled_back_at` null and `applied_steps_count` 1.

SELECT migration_name, started_at, finished_at, rolled_back_at, applied_steps_count
FROM public._prisma_migrations
ORDER BY started_at;

-- Expected: no row. A migration that started and never finished leaves the
-- schema half-applied and blocks every later `migrate deploy`.
SELECT migration_name AS unfinished_or_rolled_back
FROM public._prisma_migrations
WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL;

\echo '════ 13. Row counts ══════════════════════════════════════════════════'
-- Immediately after the baseline: every count is 0. The seed is a separate,
-- opt-in step and must not have run yet.

SELECT
  (SELECT count(*) FROM public."Workspace")      AS workspaces,
  (SELECT count(*) FROM public."User")           AS users,
  (SELECT count(*) FROM public."Lead")           AS leads,
  (SELECT count(*) FROM public."SenderAccount")  AS sender_accounts,
  (SELECT count(*) FROM public."EmailTemplate")  AS templates,
  (SELECT count(*) FROM public."Campaign")       AS campaigns,
  (SELECT count(*) FROM public."OutreachBatch")  AS batches,
  (SELECT count(*) FROM public."EmailLog")       AS email_logs,
  (SELECT count(*) FROM public."LeadReply")      AS replies,
  (SELECT count(*) FROM public."Notification")   AS notifications,
  (SELECT count(*) FROM public."SendWorkItem")   AS work_items;

\echo '════ 14. After an authorized seed only ═══════════════════════════════'
--
-- Skip this section unless `npm run db:seed` was run with both
-- DATABASE_OPERATIONS_ENABLED and ALLOW_DATABASE_SEED set to "true".
--
-- Seed fixture counts must be reconciled to current prisma/seed.ts.
-- Phase 6B adds Brand fixtures; this query has NOT been run.

SELECT 'workspaces' AS entity, count(*) AS rows FROM public."Workspace"
UNION ALL SELECT 'users',            count(*) FROM public."User"
UNION ALL SELECT 'sender accounts',  count(*) FROM public."SenderAccount"
UNION ALL SELECT 'templates',        count(*) FROM public."EmailTemplate"
UNION ALL SELECT 'leads',            count(*) FROM public."Lead"
UNION ALL SELECT 'campaigns',        count(*) FROM public."Campaign"
UNION ALL SELECT 'batches',          count(*) FROM public."OutreachBatch"
UNION ALL SELECT 'batch steps',      count(*) FROM public."BatchStep"
UNION ALL SELECT 'email logs',       count(*) FROM public."EmailLog"
UNION ALL SELECT 'replies',          count(*) FROM public."LeadReply"
UNION ALL SELECT 'notifications',    count(*) FROM public."Notification"
UNION ALL SELECT 'work items',       count(*) FROM public."SendWorkItem"
UNION ALL SELECT 'sender day usage', count(*) FROM public."SenderDayUsage"
UNION ALL SELECT 'suppressions',     count(*) FROM public."EmailSuppression"
UNION ALL SELECT 'campaign leads',   count(*) FROM public."CampaignLead"
UNION ALL SELECT 'sequences',        count(*) FROM public."FollowUpSequence"
UNION ALL SELECT 'batch approvals',  count(*) FROM public."BatchApproval"
UNION ALL SELECT 'batch recipients', count(*) FROM public."BatchRecipient"
UNION ALL SELECT 'recipient steps',  count(*) FROM public."BatchRecipientStep"
UNION ALL SELECT 'follow-ups',       count(*) FROM public."FollowUp"
UNION ALL SELECT 'activity logs',    count(*) FROM public."ActivityLog"
UNION ALL SELECT 'import previews',  count(*) FROM public."LeadImportPreview"
ORDER BY entity;

-- The tenant rule, demonstrated on seeded data. Expected: exactly one row,
-- showing one normalized address owned by two different members of the same
-- workspace. That is allowed. The unique index forbids the other case — the
-- same member owning it twice — which is why no such row can exist to find.
SELECT "workspaceId", "normalizedEmail", count(DISTINCT "ownerId") AS distinct_owners
FROM public."Lead"
GROUP BY "workspaceId", "normalizedEmail"
HAVING count(DISTINCT "ownerId") > 1;

-- Expected: no row. The seed must create nothing a worker would pick up:
-- PENDING work whose time has come is dispatchable work.
SELECT id, state, "runAfter" AS seed_created_dispatchable_work
FROM public."SendWorkItem"
WHERE state IN ('PENDING', 'CLAIMED') AND "runAfter" <= now();

-- ── What this file does not establish ─────────────────────────────────────
--
-- Every query above inspects structure. None of them exercises behaviour, so
-- passing them all still leaves these open, and they are the real Phase 7
-- gates:
--
--   • concurrent quota reservation — that two workers cannot collectively
--     exceed the sender-day threshold;
--   • work-item claiming under contention — that a conditional UPDATE really
--     is the lock, and that an expired lease is recovered exactly once;
--   • idempotency under a genuine retry, rather than under an inline fake;
--   • migration replay against a shadow database;
--   • that `outreach_app` can in fact run every query the application makes,
--     which is only proven by running the application as that role.

\echo 'Phase 6B Brand integrity: every violation query below must return no rows'
SELECT m.id AS invalid_membership FROM public."BrandMembership" m
JOIN public."Brand" b ON b.id = m."brandId"
JOIN public."User" u ON u.id = m."userId"
WHERE m."workspaceId" <> b."workspaceId" OR m."workspaceId" <> u."workspaceId";
SELECT "brandId", "userId", count(*) FROM public."BrandMembership"
GROUP BY "brandId", "userId" HAVING count(*) > 1;
SELECT "workspaceId", "brandId", "ownerId", "normalizedEmail", count(*) FROM public."Lead"
GROUP BY "workspaceId", "brandId", "ownerId", "normalizedEmail" HAVING count(*) > 1;
SELECT id AS invalid_brand FROM public."Brand"
WHERE length("name") = 0 OR "name" <> btrim("name") OR "slug" !~ '^[a-z0-9]+(-[a-z0-9]+)*$';
SELECT r.id AS mismatched_reply FROM public."LeadReply" r
JOIN public."EmailLog" e ON e.id = r."emailLogId"
WHERE r."brandId" <> e."brandId" OR r."workspaceId" <> e."workspaceId" OR r."leadId" <> e."leadId";
SELECT c.id AS mismatched_campaign FROM public."Campaign" c
LEFT JOIN public."SenderAccount" s ON s.id = c."senderAccountId"
LEFT JOIN public."EmailTemplate" t ON t.id = c."templateId"
WHERE s."brandId" <> c."brandId" OR t."brandId" <> c."brandId";
SELECT expected AS missing_brand_check FROM unnest(ARRAY[
 'Brand_name_trimmed_present', 'Brand_slug_normalized', 'Campaign_sender_brand_consistent',
 'Campaign_template_brand_consistent', 'OutreachBatch_sender_brand_consistent'
]) expected WHERE NOT EXISTS (
 SELECT 1 FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
 WHERE n.nspname='public' AND c.conname=expected AND c.contype='c' AND c.convalidated
);
SELECT "workspaceId", "normalizedEmail", count(DISTINCT "brandId") AS brands,
 count(DISTINCT "ownerId") AS owners FROM public."Lead"
GROUP BY "workspaceId", "normalizedEmail"
HAVING count(DISTINCT "brandId") > 1 OR count(DISTINCT "ownerId") > 1;
-- Compare the checksum below with the SHA-256 of the exact committed baseline.
SELECT migration_name, checksum, finished_at, rolled_back_at FROM public._prisma_migrations;
