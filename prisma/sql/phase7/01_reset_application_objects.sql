-- ═══════════════════════════════════════════════════════════════════════════
-- Phase 7, step 2 of 5 — DESTRUCTIVE reset of the obsolete application schema
-- ═══════════════════════════════════════════════════════════════════════════
--
--   ⚠  THIS SCRIPT DELETES TABLES. It was NOT executed in Phase 6 and must not
--      be executed until 00_inventory.sql has been run and read.
--
-- Why this exists
-- ───────────────
-- The recovered project still carries the obsolete pre-Phase-5 schema: 21
-- application tables, no rows, and no migration history in either ledger. That
-- schema cannot be treated as "already migrated" — nothing recorded it, and it
-- does not match the current models. The honest options were to write a
-- hand-made upgrade migration against a schema no ledger describes, or to
-- remove it and lay down one baseline. This is the second.
--
-- What it drops — and only this
-- ─────────────────────────────
-- A fixed, explicitly named list of Outreach SaaS objects:
--
--   • the 29 tables of the current schema;
--   • `WebhookEvent`, which existed in the old schema and is not in the new one;
--   • the 14 enum types of the current schema, plus the 7 legacy enum names
--     (all 7 are also current names, listed once);
--   • `public._prisma_migrations`, so the baseline records as the first
--     migration rather than colliding with a stale ledger;
--   • `public.rls_auto_enable()`, an application-created helper — see below.
--
-- What it must never touch, and does not name
-- ───────────────────────────────────────────
--   • the `auth`, `storage`, `realtime`, `vault`, `graphql`, `extensions`,
--     `supabase_migrations` and `_realtime` schemas, and anything in them;
--   • extensions, and the objects extensions own;
--   • Supabase platform functions and roles;
--   • the `public` schema itself — it is dropped from, never dropped.
--
-- There is deliberately no `DROP SCHEMA public CASCADE` and no loop over
-- `pg_tables`. A loop would remove whatever else happens to be in `public`,
-- including something Supabase or a future extension put there. Naming every
-- object is longer and is the point: this script cannot delete something the
-- author did not list.
--
-- CASCADE on each DROP TABLE removes that table's own indexes, constraints and
-- the foreign keys pointing at it from the other tables in this list. It
-- cannot reach outside `public` because nothing outside `public` references
-- these tables.
--
-- Run inside one transaction. If any statement fails, nothing is dropped.

BEGIN;

-- ── Guard ─────────────────────────────────────────────────────────────────
-- Refuses to run if any listed table still holds rows. The project's data was
-- removed by hand before Phase 6; this proves that is still true at the moment
-- of the drop rather than trusting a memory of it.

DO $$
DECLARE
  t         text;
  n         bigint;
  offenders text[] := '{}';
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ActivityLog', 'BatchApproval', 'BatchRecipient', 'BatchRecipientStep',
    'BatchStep', 'Campaign', 'CampaignLead', 'EmailDeadLetter', 'EmailLog',
    'EmailRetry', 'EmailSuppression', 'EmailTemplate', 'EmailUsage', 'FollowUp',
    'FollowUpSequence', 'JobLock', 'Lead', 'LeadImportPreview', 'LeadReply',
    'Notification', 'OutreachBatch', 'RateLimit', 'RefreshToken', 'SendWorkItem',
    'SenderAccount', 'SenderDayUsage', 'User', 'WebhookEvent', 'WebhookLog',
    'Workspace'
  ]
  LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
      IF n > 0 THEN
        offenders := offenders || format('%s (%s rows)', t, n);
      END IF;
    END IF;
  END LOOP;

  IF array_length(offenders, 1) > 0 THEN
    RAISE EXCEPTION
      'Refusing to reset: these tables still hold rows: %. Nothing was dropped.',
      array_to_string(offenders, ', ');
  END IF;
END
$$;

-- ── Application tables ────────────────────────────────────────────────────
-- Ordered leaf-first for readability. CASCADE makes the order immaterial.

DROP TABLE IF EXISTS public."SenderDayUsage"      CASCADE;
DROP TABLE IF EXISTS public."SendWorkItem"        CASCADE;
DROP TABLE IF EXISTS public."BatchRecipientStep"  CASCADE;
DROP TABLE IF EXISTS public."BatchRecipient"      CASCADE;
DROP TABLE IF EXISTS public."BatchApproval"       CASCADE;
DROP TABLE IF EXISTS public."BatchStep"           CASCADE;
DROP TABLE IF EXISTS public."OutreachBatch"       CASCADE;
DROP TABLE IF EXISTS public."LeadImportPreview"   CASCADE;
DROP TABLE IF EXISTS public."Notification"        CASCADE;
DROP TABLE IF EXISTS public."EmailDeadLetter"     CASCADE;
DROP TABLE IF EXISTS public."EmailRetry"          CASCADE;
DROP TABLE IF EXISTS public."LeadReply"           CASCADE;
DROP TABLE IF EXISTS public."EmailLog"            CASCADE;
DROP TABLE IF EXISTS public."CampaignLead"        CASCADE;
DROP TABLE IF EXISTS public."FollowUp"            CASCADE;
DROP TABLE IF EXISTS public."FollowUpSequence"    CASCADE;
DROP TABLE IF EXISTS public."Campaign"            CASCADE;
DROP TABLE IF EXISTS public."EmailTemplate"       CASCADE;
DROP TABLE IF EXISTS public."Lead"                CASCADE;
DROP TABLE IF EXISTS public."SenderAccount"       CASCADE;
DROP TABLE IF EXISTS public."ActivityLog"         CASCADE;
DROP TABLE IF EXISTS public."RefreshToken"        CASCADE;
DROP TABLE IF EXISTS public."User"                CASCADE;
DROP TABLE IF EXISTS public."EmailSuppression"    CASCADE;
DROP TABLE IF EXISTS public."Workspace"           CASCADE;

-- Workspace-independent tables.
DROP TABLE IF EXISTS public."EmailUsage"          CASCADE;
DROP TABLE IF EXISTS public."JobLock"             CASCADE;
DROP TABLE IF EXISTS public."RateLimit"           CASCADE;
DROP TABLE IF EXISTS public."WebhookLog"          CASCADE;

-- Present in the old schema only. No application code referenced it: the
-- inbound webhook writes `WebhookLog`, and `WebhookEvent` was never read or
-- written anywhere. It is dropped here and is not recreated by the baseline.
DROP TABLE IF EXISTS public."WebhookEvent"        CASCADE;

-- ── Enum types ────────────────────────────────────────────────────────────
-- Safe only after the tables that use them are gone; the DROPs above are
-- ordered before these for exactly that reason.

DROP TYPE IF EXISTS public."WorkItemState"        CASCADE;
DROP TYPE IF EXISTS public."RecipientStepState"   CASCADE;
DROP TYPE IF EXISTS public."BatchState"           CASCADE;
DROP TYPE IF EXISTS public."SendOutcome"          CASCADE;
DROP TYPE IF EXISTS public."EmailSource"          CASCADE;
DROP TYPE IF EXISTS public."ReplySource"          CASCADE;
DROP TYPE IF EXISTS public."LeadQualification"    CASCADE;
DROP TYPE IF EXISTS public."WarmupStatus"         CASCADE;
DROP TYPE IF EXISTS public."EmailStatus"          CASCADE;
DROP TYPE IF EXISTS public."CampaignLeadStatus"   CASCADE;
DROP TYPE IF EXISTS public."CampaignStatus"       CASCADE;
DROP TYPE IF EXISTS public."Stage"                CASCADE;
DROP TYPE IF EXISTS public."Plan"                 CASCADE;
DROP TYPE IF EXISTS public."Role"                 CASCADE;

-- ── The unsafe helper ─────────────────────────────────────────────────────
--
-- `public.rls_auto_enable()` is application-created, not Supabase-managed: it
-- appears in no Supabase-provisioned schema and nothing in this repository
-- calls it. A function in `public` that enables row-level security is a
-- privileged operation, and on a stock Supabase project `EXECUTE` on a new
-- function in `public` is granted to `PUBLIC` — which means `anon` — unless
-- someone revoked it.
--
-- It is removed here because it is unnecessary: RLS is enabled explicitly and
-- reviewably in 02_supabase_security.sql. If you decide to keep it instead,
-- comment these two lines out and rely on the REVOKE block in that file, which
-- covers the same function.
--
-- Both plausible signatures are named; IF EXISTS makes the unused one a no-op.

DROP FUNCTION IF EXISTS public.rls_auto_enable()      CASCADE;
DROP FUNCTION IF EXISTS public.rls_auto_enable(text)  CASCADE;

-- ── The Prisma ledger ─────────────────────────────────────────────────────
-- Removed so the baseline records as migration #1 against a genuinely empty
-- application schema. Nothing is lost: the inventory confirmed this table is
-- absent or empty.
--
-- `supabase_migrations.schema_migrations` is deliberately NOT touched. That
-- schema is Supabase-managed.

DROP TABLE IF EXISTS public._prisma_migrations CASCADE;

COMMIT;

-- ── After this script ─────────────────────────────────────────────────────
-- Re-run 00_inventory.sql. Query 1 should list no Outreach SaaS table, and
-- query 4 should no longer show rls_auto_enable. Only then apply the baseline
-- with `prisma migrate deploy`.
