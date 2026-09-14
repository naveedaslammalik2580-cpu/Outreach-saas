-- AlterTable
ALTER TABLE "EmailLog" ADD COLUMN     "rfcMessageId" TEXT;

-- CreateTable
CREATE TABLE "UnprocessedInboundEmail" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerInboundId" TEXT,
    "eventId" TEXT,
    "fromEmail" TEXT NOT NULL,
    "toAddresses" TEXT[],
    "subject" TEXT,
    "bodyText" TEXT,
    "bodyHtml" TEXT,
    "inReplyTo" TEXT,
    "references" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "rawPayload" JSONB NOT NULL,
    "workspaceId" TEXT,
    "reviewed" BOOLEAN NOT NULL DEFAULT false,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UnprocessedInboundEmail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UnprocessedInboundEmail_reviewed_receivedAt_idx" ON "UnprocessedInboundEmail"("reviewed", "receivedAt");

-- CreateIndex
CREATE INDEX "UnprocessedInboundEmail_provider_receivedAt_idx" ON "UnprocessedInboundEmail"("provider", "receivedAt");

-- CreateIndex
CREATE INDEX "UnprocessedInboundEmail_workspaceId_idx" ON "UnprocessedInboundEmail"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "UnprocessedInboundEmail_provider_providerInboundId_eventId_key" ON "UnprocessedInboundEmail"("provider", "providerInboundId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "EmailLog_rfcMessageId_key" ON "EmailLog"("rfcMessageId");

