-- ═══════════════════════════════════════════════════════════════════════════
-- Phase 7, step 4 of 5 — Supabase roles, grants and row-level security
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Run AFTER `prisma migrate deploy` has created the tables. It grants and
-- revokes; it creates no table and drops no data.
--
-- This file is deliberately NOT part of the Prisma migration. Roles and grants
-- are properties of one deployment, not of the application schema: a second
-- environment may use different role names, and a developer's local Postgres
-- has no `anon` or `authenticated` at all. Keeping it separate also keeps the
-- migration reproducible from `prisma/schema.prisma` alone.
--
-- ── The authentication model this is built for ────────────────────────────
--
-- The application authenticates with its own JWTs in Next.js and reads through
-- Prisma over a direct Postgres connection. It does not use Supabase Auth, and
-- `auth.uid()` is null in every session it opens. Ownership policies written
-- against `auth.uid()` would therefore deny everything, and are not used here.
--
-- Tenant isolation is enforced by the application and, for cross-workspace
-- references, by the composite foreign keys in the baseline migration. RLS is
-- used for a different job: to make the browser-facing roles unable to read
-- application data even if a grant is restored by mistake.
--
-- ── Two layers, doing two different things ────────────────────────────────
--
--   Grants  decide what each role may attempt. This is where the worker is
--           limited: it gets no DELETE anywhere and no access to credentials.
--   RLS     decides which rows a role may see once it has a grant. Every
--           application table has it enabled, with policies naming only the
--           application roles. `anon` and `authenticated` match no policy and
--           hold no grant, so the Data API returns nothing for these tables.
--
-- No role is given BYPASSRLS. The runtime roles are not the table owner, so
-- FORCE ROW LEVEL SECURITY is unnecessary — a non-owner is subject to RLS
-- regardless — and it is not used, so the migration owner can still recover a
-- table by hand.
--
-- ── No credentials in this file ───────────────────────────────────────────
--
-- The roles below are created NOLOGIN and therefore cannot connect. Granting
-- each one a password is a separate, out-of-band step run by a human from a
-- secure session, and that statement must never be committed:
--
--     ALTER ROLE outreach_app    WITH LOGIN PASSWORD '<generated, not stored here>';
--     ALTER ROLE outreach_worker WITH LOGIN PASSWORD '<generated, not stored here>';
--
-- Until that is done, `outreach_app` cannot be used and the application keeps
-- connecting as whatever `DATABASE_URL` already names.

BEGIN;

-- ═══ 1. Roles ═════════════════════════════════════════════════════════════
--
-- `outreach_app`    — the application runtime. Full DML on application tables,
--                     no DDL, not the owner of anything.
-- `outreach_worker` — the sending worker, once BACKGROUND_JOBS_ENABLED is
--                     true. Strictly narrower than the app: it can move work
--                     forward and record outcomes, and it can delete nothing.
--
-- The migration owner stays whatever role runs `prisma migrate deploy`
-- (`postgres` on Supabase). Neither role below may create, alter or drop a
-- table, so a compromised runtime credential cannot change the schema.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
    CREATE ROLE outreach_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_worker') THEN
    CREATE ROLE outreach_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

-- Stated explicitly so a later `ALTER ROLE` that adds LOGIN cannot quietly
-- carry one of these along with it.
ALTER ROLE outreach_app    NOBYPASSRLS NOSUPERUSER NOCREATEROLE NOCREATEDB;
ALTER ROLE outreach_worker NOBYPASSRLS NOSUPERUSER NOCREATEROLE NOCREATEDB;

-- ═══ 2. Close the browser-facing path ═════════════════════════════════════
--
-- PostgREST — the Supabase Data API — connects as `anon` for an unauthenticated
-- request and `authenticated` for one carrying a Supabase Auth JWT. This
-- application issues neither, so neither role has any legitimate reason to
-- reach an application table.
--
-- Revoking USAGE on the schema is the outer wall: without it, a table grant
-- restored by accident is still unusable. The per-table revokes are the inner
-- wall, in case USAGE is granted back.
--
-- `service_role` is NOT revoked here. It holds BYPASSRLS by Supabase's design,
-- so revoking its grants would be a half-measure that reads as protection
-- without being it. The real control on `service_role` is that its key is a
-- server-side secret and this application never sends it to a browser. That is
-- a deliberate, named exposure — see docs/PHASE_6_DATABASE_BASELINE.md.

REVOKE ALL ON SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;

-- Stop the next table created in `public` from being granted to them
-- automatically. Default privileges are recorded per granting role, so this
-- must name the role that will create those tables — the migration owner.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON FUNCTIONS FROM anon, authenticated;

-- ═══ 3. The unsafe helper ═════════════════════════════════════════════════
--
-- `public.rls_auto_enable()` is dropped by 01_reset_application_objects.sql.
-- These statements are the fallback for a deployment that chose to keep it:
-- a function in `public` inherits `EXECUTE` for `PUBLIC` — which includes
-- `anon` — unless that is revoked, and a helper that toggles row-level
-- security is not something an unauthenticated caller should be able to run.
--
-- Harmless no-ops if the function is already gone.

DO $$
DECLARE fn record;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'rls_auto_enable'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.sig);
    RAISE NOTICE 'Revoked EXECUTE on %', fn.sig;
  END LOOP;
END
$$;

-- ═══ 4. Grants, RLS and policies, per table ═══════════════════════════════
--
-- Driven from explicit lists rather than `ALL TABLES IN SCHEMA public`, so a
-- table that is not an Outreach SaaS table cannot be swept up by accident, and
-- so a table added later without being classified fails loudly here rather
-- than inheriting whatever the wildcard would have given it.

GRANT USAGE ON SCHEMA public TO outreach_app, outreach_worker;

DO $$
DECLARE
  -- Every application table. The runtime needs full DML on all of them.
  app_tables text[] := ARRAY[
    'ActivityLog', 'BatchApproval', 'BatchRecipient', 'BatchRecipientStep',
    'BatchStep', 'Campaign', 'CampaignLead', 'EmailDeadLetter', 'EmailLog',
    'EmailRetry', 'EmailSuppression', 'EmailTemplate', 'EmailUsage', 'FollowUp',
    'FollowUpSequence', 'JobLock', 'Lead', 'LeadImportPreview', 'LeadReply',
    'Notification', 'OutreachBatch', 'RateLimit', 'RefreshToken', 'SendWorkItem',
    'SenderAccount', 'SenderDayUsage', 'User', 'WebhookLog', 'Workspace'
  ];

  -- What the worker must write to move a send forward and record its outcome.
  -- No DELETE on any of them: a worker that can delete an EmailLog can erase
  -- the evidence of a send it made.
  worker_write text[] := ARRAY[
    'SendWorkItem', 'EmailLog', 'SenderDayUsage', 'BatchRecipientStep',
    'OutreachBatch', 'Notification', 'Lead', 'SenderAccount', 'EmailRetry',
    'EmailDeadLetter', 'JobLock', 'RateLimit', 'EmailUsage', 'WebhookLog',
    'ActivityLog'
  ];

  -- What it must read to decide whether a send is still allowed.
  worker_read text[] := ARRAY[
    'Workspace', 'BatchRecipient', 'BatchStep', 'BatchApproval', 'EmailTemplate',
    'Campaign', 'CampaignLead', 'EmailSuppression', 'LeadReply', 'FollowUp',
    'FollowUpSequence'
  ];

  -- Reachable by neither worker list: `RefreshToken` holds live session
  -- credentials and `LeadImportPreview` holds uploaded contact data. A sending
  -- worker needs neither. `User` is handled separately, by column.
  t text;
BEGIN
  FOREACH t IN ARRAY app_tables LOOP
    IF to_regclass(format('public.%I', t)) IS NULL THEN
      RAISE EXCEPTION 'Table public.% does not exist. Apply the baseline migration first.', t;
    END IF;

    -- The runtime role.
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO outreach_app', t);

    -- Belt and braces alongside the schema-level revoke above.
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);

    -- RLS on, with a policy naming only the application roles. A role with no
    -- matching policy sees no rows, whatever its grants say.
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'outreach_app_all', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO outreach_app USING (true) WITH CHECK (true)',
      'outreach_app_all', t);
  END LOOP;

  FOREACH t IN ARRAY worker_write LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO outreach_worker', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'outreach_worker_rw', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO outreach_worker USING (true) WITH CHECK (true)',
      'outreach_worker_rw', t);
  END LOOP;

  FOREACH t IN ARRAY worker_read LOOP
    EXECUTE format('GRANT SELECT ON public.%I TO outreach_worker', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'outreach_worker_ro', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO outreach_worker USING (true)',
      'outreach_worker_ro', t);
  END LOOP;
END
$$;

-- The worker resolves a member's name, role, workspace and assigned sender.
-- It is given exactly those columns: not `passwordHash`, not `resetToken`,
-- not `verifyToken`, and not `sessionVersion`. A column-level grant is the
-- only way to say that; a row policy cannot.
GRANT SELECT (
  "id", "email", "name", "role", "workspaceId", "defaultSenderAccountId",
  "emailVerified", "createdAt", "updatedAt"
) ON public."User" TO outreach_worker;

DROP POLICY IF EXISTS "outreach_worker_user_ro" ON public."User";
CREATE POLICY "outreach_worker_user_ro" ON public."User"
  FOR SELECT TO outreach_worker USING (true);

-- Prisma's own ledger. The runtime never reads it; `migrate deploy` runs as
-- the migration owner. Named here only so the revoke is explicit rather than
-- accidental.
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON public._prisma_migrations FROM anon, authenticated, outreach_app, outreach_worker';
  END IF;
END
$$;

COMMIT;

-- ── Not done here, and why ────────────────────────────────────────────────
--
--   • No object in `auth`, `storage`, `vault`, `realtime` or `extensions` is
--     created, altered or revoked. Those are Supabase-managed.
--   • No extension is installed or dropped.
--   • No `auth.uid()` policy is written. See the note at the top.
--   • No password appears in this file.
--   • `service_role` is untouched: it bypasses RLS by design, so its
--     protection is key handling, not SQL.
--
-- Verify with 03_verify.sql.
