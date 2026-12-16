-- Gmail mailbox connections (send-only). NOT applied by this change; the
-- owner applies migrations manually.
CREATE TYPE "MailboxProvider" AS ENUM ('GMAIL');
CREATE TYPE "MailboxConnectionStatus" AS ENUM ('CONNECTED', 'EXPIRED', 'REVOKED');

CREATE TABLE "MailboxConnection" (
    "id" TEXT NOT NULL,
    "provider" "MailboxProvider" NOT NULL DEFAULT 'GMAIL',
    "status" "MailboxConnectionStatus" NOT NULL DEFAULT 'CONNECTED',
    "email" TEXT NOT NULL,
    "encryptedRefreshToken" TEXT NOT NULL,
    "scopes" TEXT NOT NULL,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "senderAccountId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MailboxConnection_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MailboxConnection_senderAccountId_workspaceId_key" ON "MailboxConnection"("senderAccountId", "workspaceId");
CREATE INDEX "MailboxConnection_workspaceId_idx" ON "MailboxConnection"("workspaceId");
CREATE INDEX "MailboxConnection_ownerId_idx" ON "MailboxConnection"("ownerId");
CREATE INDEX "MailboxConnection_workspaceId_status_idx" ON "MailboxConnection"("workspaceId", "status");

ALTER TABLE "MailboxConnection" ADD CONSTRAINT "MailboxConnection_senderAccountId_workspaceId_fkey"
    FOREIGN KEY ("senderAccountId", "workspaceId") REFERENCES "SenderAccount"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MailboxConnection" ADD CONSTRAINT "MailboxConnection_ownerId_workspaceId_fkey"
    FOREIGN KEY ("ownerId", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MailboxConnection" ADD CONSTRAINT "MailboxConnection_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
