-- Per-workspace provider usage caps (review finding 22). NOT applied by this
-- change; the owner applies migrations manually.
--
-- DEPLOY ORDER: apply this migration first, then deploy the accompanying
-- code immediately after — they belong together. The new code reads and
-- writes "workspaceId" on every Brevo/Resend send; before this migration
-- those queries fail and sending fails closed with 'usage_check_failed'
-- (Gmail mailbox sends are unaffected). The old code must not keep running
-- for long after this migration either: its provider/period lookups can
-- match a workspace row instead of the global one and miscount the cap.
--
-- Existing rows become the GLOBAL scope: "workspaceId" stays NULL and their
-- counts are preserved untouched, so the provider-account cap keeps
-- protecting the shared allowance from the first send after deploy.
-- Per-workspace rows start at 0 — historical usage was never attributed to a
-- workspace in this table, so there is nothing truthful to backfill from.

-- AlterTable
ALTER TABLE "EmailUsage" ADD COLUMN "workspaceId" TEXT;

-- AddForeignKey
ALTER TABLE "EmailUsage" ADD CONSTRAINT "EmailUsage_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The old unique key allowed only one row per provider/period in total,
-- which is exactly the cross-tenant sharing being fixed.
DROP INDEX "EmailUsage_provider_periodKey_key";

-- One row per workspace per provider per period.
CREATE UNIQUE INDEX "EmailUsage_workspaceId_provider_periodKey_key"
    ON "EmailUsage"("workspaceId", "provider", "periodKey");

-- Postgres treats NULLs as distinct under a unique index, so the index above
-- does NOT stop several global (workspaceId IS NULL) rows for one
-- provider/period. This partial index is what enforces a single global row.
-- Prisma cannot model it; do not drop it as schema drift.
CREATE UNIQUE INDEX "EmailUsage_global_provider_periodKey_key"
    ON "EmailUsage"("provider", "periodKey") WHERE "workspaceId" IS NULL;

-- Global-row lookups name provider/period with workspaceId NULL; the unique
-- key above leads with workspaceId, so this is their access path.
CREATE INDEX "EmailUsage_provider_periodKey_idx"
    ON "EmailUsage"("provider", "periodKey");

-- Grants and RLS, re-asserted in the same shape as the other application
-- tables (see 20261216160000). Table-level privileges already cover the new
-- column, but the worker's needs are worth stating explicitly: scheduled
-- sending runs as outreach_worker and the reservation path SELECTs, INSERTs
-- (first send of a period creates the counter row) and UPDATEs (conditional
-- increment / release) — never DELETEs.
DO $$
BEGIN
  IF to_regclass('public."EmailUsage"') IS NULL THEN
    RAISE EXCEPTION 'public."EmailUsage" does not exist; apply the baseline migration first.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public."EmailUsage" TO outreach_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_worker') THEN
    GRANT SELECT, INSERT, UPDATE ON public."EmailUsage" TO outreach_worker;
  END IF;

  -- Strip anything inherited from defaults, including the browser-facing roles.
  EXECUTE 'REVOKE ALL ON public."EmailUsage" FROM PUBLIC';
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON public."EmailUsage" FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON public."EmailUsage" FROM authenticated';
  END IF;

  ALTER TABLE public."EmailUsage" ENABLE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS outreach_app_all ON public."EmailUsage";
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
    CREATE POLICY outreach_app_all ON public."EmailUsage"
      FOR ALL TO outreach_app USING (true) WITH CHECK (true);
  END IF;
  DROP POLICY IF EXISTS outreach_worker_send ON public."EmailUsage";
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_worker') THEN
    CREATE POLICY outreach_worker_send ON public."EmailUsage"
      FOR ALL TO outreach_worker USING (true) WITH CHECK (true);
  END IF;
END
$$;
