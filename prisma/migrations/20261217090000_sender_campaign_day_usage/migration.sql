-- Sender-account and campaign daily send counters (review finding 23).
-- NOT applied by this change; the owner applies migrations manually.
--
-- DEPLOY ORDER: apply this migration first, then deploy the accompanying
-- code immediately after — they belong together. The new code reserves
-- against "SenderAccountDayUsage" / "CampaignDayUsage" on every outreach
-- send; before this migration those queries fail and dispatch throws rather
-- than sending uncounted (fail closed). The old code must not keep running
-- for long after this migration either: it writes only the old per-user
-- "SenderDayUsage", so sends it makes would not be counted by the new
-- shared counter.
--
-- What changes: the enforced daily limit becomes
-- min(sender.dailyLimit, warmup ramp COLD 10 / WARMING 25 / WARM unlimited)
-- per SENDER ACCOUNT, shared across every user sending through it, plus
-- campaign.dailyLimit per campaign per day. The old hard-coded
-- 10-per-user-per-sender counter ("SenderDayUsage") is retained as history
-- and is no longer written.
--
-- Backfill: sender counters are seeded from the old per-user rows, summed
-- across users for the same workspace + sender + day (reserved + accepted),
-- so a sender already at its limit today does not get a fresh allowance on
-- deploy. Campaign counters start at 0: historical campaign sends were
-- never attributed to a workspace-local day counter, and the sender counter
-- (which those sends did consume) still bounds the account on deploy day.

-- Target of CampaignDayUsage's composite foreign key.
CREATE UNIQUE INDEX "Campaign_id_workspaceId_key" ON "Campaign"("id", "workspaceId");

-- CreateTable
CREATE TABLE "SenderAccountDayUsage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "senderAccountId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SenderAccountDayUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignDayUsage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignDayUsage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SenderAccountDayUsage_workspaceId_senderAccountId_day_key"
    ON "SenderAccountDayUsage"("workspaceId", "senderAccountId", "day");
CREATE INDEX "SenderAccountDayUsage_senderAccountId_day_idx"
    ON "SenderAccountDayUsage"("senderAccountId", "day");
CREATE UNIQUE INDEX "CampaignDayUsage_workspaceId_campaignId_day_key"
    ON "CampaignDayUsage"("workspaceId", "campaignId", "day");
CREATE INDEX "CampaignDayUsage_campaignId_day_idx"
    ON "CampaignDayUsage"("campaignId", "day");

-- AddForeignKey
ALTER TABLE "SenderAccountDayUsage" ADD CONSTRAINT "SenderAccountDayUsage_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SenderAccountDayUsage" ADD CONSTRAINT "SenderAccountDayUsage_senderAccountId_workspaceId_fkey"
    FOREIGN KEY ("senderAccountId", "workspaceId") REFERENCES "SenderAccount"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CampaignDayUsage" ADD CONSTRAINT "CampaignDayUsage_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CampaignDayUsage" ADD CONSTRAINT "CampaignDayUsage_campaignId_workspaceId_fkey"
    FOREIGN KEY ("campaignId", "workspaceId") REFERENCES "Campaign"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill sender counters from the old per-user counter, summed across
-- users. gen_random_uuid() is core Postgres 13+ (Supabase included).
INSERT INTO "SenderAccountDayUsage" ("id", "workspaceId", "senderAccountId", "day", "count", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, "workspaceId", "senderAccountId", "day",
       SUM("reserved" + "accepted"), NOW(), NOW()
FROM "SenderDayUsage"
GROUP BY "workspaceId", "senderAccountId", "day"
ON CONFLICT ("workspaceId", "senderAccountId", "day") DO NOTHING;

-- Grants and RLS, in the same shape as the other application tables (see
-- 20261216160000 / 20261216213000). Scheduled sending runs as
-- outreach_worker and the reservation path SELECTs, INSERTs (first send of
-- a day creates the counter row) and UPDATEs (conditional increment /
-- release) — never DELETEs.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['SenderAccountDayUsage', 'CampaignDayUsage'] LOOP
    IF to_regclass('public."' || t || '"') IS NULL THEN
      RAISE EXCEPTION 'public."%" does not exist; apply the baseline migration first.', t;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO outreach_app', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_worker') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO outreach_worker', t);
    END IF;

    -- Strip anything inherited from defaults, including browser-facing roles.
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM authenticated', t);
    END IF;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS outreach_app_all ON public.%I', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
      EXECUTE format('CREATE POLICY outreach_app_all ON public.%I FOR ALL TO outreach_app USING (true) WITH CHECK (true)', t);
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS outreach_worker_send ON public.%I', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_worker') THEN
      EXECUTE format('CREATE POLICY outreach_worker_send ON public.%I FOR ALL TO outreach_worker USING (true) WITH CHECK (true)', t);
    END IF;
  END LOOP;
END
$$;
