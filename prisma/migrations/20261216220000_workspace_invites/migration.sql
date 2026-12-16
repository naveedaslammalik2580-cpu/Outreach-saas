-- Team invitations: an admin invites by email, the invitee sets their own
-- password. NOT applied by this change; the owner applies migrations manually.
--
-- DEPLOY ORDER: apply this migration before running the accompanying code.
-- The invite endpoints and the Team tab's pending-invite list read this table;
-- before the migration they fail, while the rest of the app is unaffected.
--
-- Only the SHA-256 hash of the invite token is stored. The token itself is
-- sent once, in the invite email, and never returned by any API response.

-- CreateTable
CREATE TABLE "WorkspaceInvite" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "Role" NOT NULL DEFAULT 'USER',
    "brandIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "tokenHash" TEXT NOT NULL,
    "invitedById" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceInvite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceInvite_tokenHash_key" ON "WorkspaceInvite"("tokenHash");

-- CreateIndex
CREATE INDEX "WorkspaceInvite_workspaceId_createdAt_idx" ON "WorkspaceInvite"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "WorkspaceInvite_workspaceId_email_idx" ON "WorkspaceInvite"("workspaceId", "email");

-- CreateIndex
CREATE INDEX "WorkspaceInvite_expiresAt_idx" ON "WorkspaceInvite"("expiresAt");

-- AddForeignKey
ALTER TABLE "WorkspaceInvite" ADD CONSTRAINT "WorkspaceInvite_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: composite, so the inviting admin must belong to the same
-- workspace the invite joins. A cross-workspace inviter is impossible at the
-- database level, not merely refused by the API.
ALTER TABLE "WorkspaceInvite" ADD CONSTRAINT "WorkspaceInvite_invitedById_workspaceId_fkey"
    FOREIGN KEY ("invitedById", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Grants and RLS in the same shape as every other application table (see
-- 20261216160000, the lesson from MailboxConnection shipping without them and
-- failing with 42501). Invites are a request-path feature only — no scheduled
-- job reads them — so outreach_worker deliberately gets nothing.
DO $$
BEGIN
  IF to_regclass('public."WorkspaceInvite"') IS NULL THEN
    RAISE EXCEPTION 'public."WorkspaceInvite" does not exist; apply the preceding migration first.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public."WorkspaceInvite" TO outreach_app;
  END IF;

  -- Strip anything inherited from defaults, including the browser-facing roles.
  EXECUTE 'REVOKE ALL ON public."WorkspaceInvite" FROM PUBLIC';
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON public."WorkspaceInvite" FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON public."WorkspaceInvite" FROM authenticated';
  END IF;

  ALTER TABLE public."WorkspaceInvite" ENABLE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS outreach_app_all ON public."WorkspaceInvite";
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
    CREATE POLICY outreach_app_all ON public."WorkspaceInvite"
      FOR ALL TO outreach_app USING (true) WITH CHECK (true);
  END IF;
END
$$;
