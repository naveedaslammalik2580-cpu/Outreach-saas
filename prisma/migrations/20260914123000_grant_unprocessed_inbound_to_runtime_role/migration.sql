-- Bring UnprocessedInboundEmail under the same access rules as every other
-- application table.
--
-- The runtime connects as the restricted `outreach_app` role, which holds no
-- blanket privileges: each table is granted explicitly, default grants to the
-- Supabase browser roles are revoked, and RLS is on with a policy naming only
-- the application role. A table created by a Prisma migration inherits none of
-- that, so without this the inbound webhook could not write the row at all —
-- Postgres refuses with 42501 "permission denied", the retention step swallows
-- it, and unmatched replies are silently lost exactly as before.
--
-- `outreach_worker` is deliberately omitted. The worker sends scheduled mail; it
-- has no reason to read inbound correspondence, and this table can hold the body
-- of a message we could not attribute to any tenant.
DO $$
BEGIN
  IF to_regclass('public."UnprocessedInboundEmail"') IS NULL THEN
    RAISE EXCEPTION 'public."UnprocessedInboundEmail" does not exist; apply the preceding migration first.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public."UnprocessedInboundEmail" TO outreach_app;
  END IF;

  -- Strip anything inherited from defaults, including the browser-facing roles.
  EXECUTE 'REVOKE ALL ON public."UnprocessedInboundEmail" FROM PUBLIC';
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON public."UnprocessedInboundEmail" FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON public."UnprocessedInboundEmail" FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_worker') THEN
    EXECUTE 'REVOKE ALL ON public."UnprocessedInboundEmail" FROM outreach_worker';
  END IF;

  ALTER TABLE public."UnprocessedInboundEmail" ENABLE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS outreach_app_all ON public."UnprocessedInboundEmail";
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
    CREATE POLICY outreach_app_all ON public."UnprocessedInboundEmail"
      FOR ALL TO outreach_app USING (true) WITH CHECK (true);
  END IF;
END
$$;
