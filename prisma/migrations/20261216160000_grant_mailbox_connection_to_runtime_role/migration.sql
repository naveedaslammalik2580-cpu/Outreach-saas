-- Bring MailboxConnection under the same access rules as every other
-- application table.
--
-- 20261216120000 created the table but omitted this step. The runtime
-- connects as the restricted `outreach_app` role, which holds no blanket
-- privileges: each table is granted explicitly, default grants to the
-- Supabase browser roles are revoked, and RLS is on with a policy naming
-- only the application role. A table created by a Prisma migration inherits
-- none of that, so creating a sender account — whose response includes the
-- mailbox status — failed with 42501 "permission denied for table
-- MailboxConnection" and rolled the whole insert back.
--
-- `outreach_worker` gets SELECT and UPDATE, narrower than the runtime as
-- everywhere else: scheduled sending runs as the worker, and the Gmail send
-- path reads the connection (encrypted refresh token included) and marks it
-- EXPIRED when Google refuses the refresh. Connecting and disconnecting a
-- mailbox are owner actions served by the runtime, so the worker gets no
-- INSERT and no DELETE.
DO $$
BEGIN
  IF to_regclass('public."MailboxConnection"') IS NULL THEN
    RAISE EXCEPTION 'public."MailboxConnection" does not exist; apply the preceding migration first.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public."MailboxConnection" TO outreach_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_worker') THEN
    GRANT SELECT, UPDATE ON public."MailboxConnection" TO outreach_worker;
  END IF;

  -- Strip anything inherited from defaults, including the browser-facing roles.
  EXECUTE 'REVOKE ALL ON public."MailboxConnection" FROM PUBLIC';
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON public."MailboxConnection" FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON public."MailboxConnection" FROM authenticated';
  END IF;

  ALTER TABLE public."MailboxConnection" ENABLE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS outreach_app_all ON public."MailboxConnection";
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
    CREATE POLICY outreach_app_all ON public."MailboxConnection"
      FOR ALL TO outreach_app USING (true) WITH CHECK (true);
  END IF;
  DROP POLICY IF EXISTS outreach_worker_send ON public."MailboxConnection";
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_worker') THEN
    CREATE POLICY outreach_worker_send ON public."MailboxConnection"
      FOR ALL TO outreach_worker USING (true) WITH CHECK (true);
  END IF;
END
$$;
