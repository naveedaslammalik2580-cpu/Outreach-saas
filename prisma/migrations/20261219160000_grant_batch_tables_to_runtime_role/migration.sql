-- Bring the batch tables under the same access rules as every other
-- application table.
--
-- The baseline migration created OutreachBatch, BatchStep, BatchRecipient
-- and BatchRecipientStep with no GRANTs and no RLS policies; runtime-role
-- grants for the original tables were established outside migrations, and
-- these four were evidently missed. The runtime connects as the restricted
-- `outreach_app` role, which holds no blanket privileges, so the first live
-- attempt to create a batch (2026-12-19) failed inside the nested create
-- with 42501 "permission denied" and surfaced to the user as a generic
-- "Internal server error". SELECT worked (the batch list loaded empty);
-- INSERT is what was refused. Same failure shape as MailboxConnection in
-- 20261216160000, whose pattern this follows.
--
-- `outreach_worker` gets SELECT, INSERT and UPDATE, narrower than the
-- runtime as everywhere else: scheduled sending runs as the worker and the
-- dispatch path reads batches/recipients/steps and updates their state as
-- sends are claimed and settled. Creating, editing and deleting batches are
-- owner actions served by the runtime, so the worker gets no DELETE.
--
-- No sequences to grant: all four tables use UUID primary keys generated
-- client-side by Prisma, so there is no serial/identity sequence behind them.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['OutreachBatch', 'BatchStep', 'BatchRecipient', 'BatchRecipientStep'] LOOP
    IF to_regclass('public."' || t || '"') IS NULL THEN
      RAISE EXCEPTION 'public."%" does not exist; apply the baseline migration first.', t;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO outreach_app', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_worker') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO outreach_worker', t);
    END IF;

    -- Strip anything inherited from defaults, including the browser-facing roles.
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
