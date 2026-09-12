-- Stop future tables in `public` from being granted to the browser roles.
--
-- The problem
-- -----------
-- Phase 8A verified that `anon` and `authenticated` hold zero privileges on all
-- 31 application tables. That was true, and it was also only true of those 31
-- tables. It held because the Phase 7 work explicitly revoked them once, after
-- the tables already existed — not because anything stopped the grant from
-- happening.
--
-- Supabase ships default privileges on `public` that grant `anon`,
-- `authenticated` and `service_role` effectively ALL privileges on every table
-- created there. Confirmed from `pg_default_acl`:
--
--     grantor=postgres schema=public objtype=r
--     acl={postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres,
--          authenticated=arwdDxtm/postgres,service_role=arwdDxtm/postgres}
--
-- So the next migration that adds an application table would silently hand the
-- two browser-facing roles INSERT, SELECT, UPDATE, DELETE, TRUNCATE, REFERENCES
-- and TRIGGER on it. This was demonstrated before writing this migration: a
-- probe table created inside a rolled-back transaction came out with
-- `DELETE,INSERT,REFERENCES,SELECT,TRIGGER,TRUNCATE,UPDATE` for both roles.
--
-- Row-level security is not a sufficient answer. The `rls_auto_enable` event
-- trigger does enable RLS on new tables, so a new table is not immediately
-- readable through the Data API — but that leaves one event trigger as the only
-- thing between a new table and the public internet, and a table with RLS
-- enabled plus a permissive policy added later would be exposed without anyone
-- having written a GRANT. Defence in depth means removing the grant as well.
--
-- What this migration changes
-- ---------------------------
-- Only the *default* privileges for future objects created by `postgres` in
-- `public`. It is not a GRANT or a REVOKE on any existing object, so no current
-- table, sequence, function, policy or role membership is touched — which is why
-- the 31 existing tables and the explicit `outreach_app` / `outreach_worker`
-- grants established in Phase 7 are entirely unaffected.
--
-- `postgres` is the role Prisma migrations run as, and together with
-- `supabase_admin` it is one of only two roles that can create objects in
-- `public` (`outreach_app`, `outreach_worker`, `anon`, `authenticated` and
-- `service_role` all lack CREATE there). So covering `postgres` covers every
-- object this repository will ever create.
--
-- `supabase_admin` carries its own identical default ACL on `public`, and it is
-- deliberately NOT altered here: `postgres` is not a member of `supabase_admin`
-- (`pg_has_role('postgres', 'supabase_admin', 'MEMBER')` is false), so this
-- migration cannot change it, and attempting to would abort the migration.
-- Objects created by `supabase_admin` are Supabase platform objects rather than
-- application tables. That residue is a platform-level item outside this
-- repository's control and is recorded as such in
-- `docs/PHASE_8_RUNTIME_AND_INTEGRATION.md`.
--
-- `service_role` keeps its default access on purpose. It is the server-side
-- service-key role used by Supabase's own tooling, it is not reachable from a
-- browser, and revoking it would break the dashboard and the management API.
-- Only the two browser-facing roles, plus `PUBLIC`, are revoked.
--
-- Scope is `IN SCHEMA public` throughout. The `auth`, `storage`, `vault`,
-- `graphql`, `graphql_public`, `realtime` and `extensions` schemas are
-- Supabase-managed and are not referenced here. `PUBLIC` is included because a
-- privilege granted to `PUBLIC` reaches every role, `anon` included, and so
-- would reintroduce exactly what this migration removes.
--
-- This grants nothing to anyone.

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE ALL ON TABLES FROM anon, authenticated, PUBLIC;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE ALL ON SEQUENCES FROM anon, authenticated, PUBLIC;

-- Functions are included for completeness. A default EXECUTE grant on a future
-- function is a smaller exposure than table DML, but a `SECURITY DEFINER`
-- function executable by `anon` would be a direct privilege-escalation path, and
-- the existing default ACL grants `X` (EXECUTE) to both browser roles.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE ALL ON FUNCTIONS FROM anon, authenticated, PUBLIC;
