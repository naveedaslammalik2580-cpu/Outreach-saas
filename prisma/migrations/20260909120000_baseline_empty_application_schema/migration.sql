-- ═══════════════════════════════════════════════════════════════════════════
-- Baseline migration — empty application schema to the current Prisma schema
-- ═══════════════════════════════════════════════════════════════════════════
--
-- This migration assumes the `public` schema contains NO Outreach SaaS tables.
-- It is a from-empty baseline, not an upgrade: it contains no ALTER of a
-- pre-existing table and no data migration, and it will fail rather than merge
-- if an object of the same name already exists.
--
-- The recovered Supabase project still carried the obsolete pre-Phase-5 schema
-- with no rows and no migration history, in either Supabase's ledger or
-- `_prisma_migrations`. That old schema is therefore NOT treated as already
-- migrated. It is removed first, by the separate reset script, and this
-- baseline then builds the current schema from nothing. See
-- docs/PHASE_6_DATABASE_BASELINE.md §"Replacing the old schema".
--
-- Order of application in Phase 7:
--   1. prisma/sql/phase7/00_inventory.sql          (read-only)
--   2. prisma/sql/phase7/01_reset_application_objects.sql  (destructive)
--   3. this migration, via `prisma migrate deploy`
--   4. prisma/sql/phase7/02_supabase_security.sql
--   5. prisma/sql/phase7/03_verify.sql             (read-only)
--
-- Contains no credentials, no role passwords and no seed rows.

-- ═══════════════════════════════════════════════════════════════════════════
-- Part 1 — generated from prisma/schema.prisma
-- ═══════════════════════════════════════════════════════════════════════════

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'USER');

-- CreateEnum
CREATE TYPE "Plan" AS ENUM ('FREE', 'PRO', 'ENTERPRISE');

-- CreateEnum
CREATE TYPE "Stage" AS ENUM ('NEW', 'CONTACTED', 'REPLIED', 'MEETING', 'CLOSED');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "CampaignLeadStatus" AS ENUM ('PENDING', 'SENT', 'REPLIED', 'UNSUBSCRIBED', 'BOUNCED', 'FAILED');

-- CreateEnum
CREATE TYPE "EmailStatus" AS ENUM ('SCHEDULED', 'SENT', 'OPENED', 'REPLIED', 'CLICKED', 'BOUNCED', 'FAILED');

-- CreateEnum
CREATE TYPE "WarmupStatus" AS ENUM ('COLD', 'WARMING', 'WARM');

-- CreateEnum
CREATE TYPE "BrandStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "LeadQualification" AS ENUM ('NOT_ASSESSED', 'QUALIFIED', 'NOT_QUALIFIED');

-- CreateEnum
CREATE TYPE "ReplySource" AS ENUM ('PROVIDER', 'MANUAL');

-- CreateEnum
CREATE TYPE "EmailSource" AS ENUM ('MANUAL', 'SEQUENCE_INITIAL', 'SEQUENCE_FOLLOWUP', 'CAMPAIGN', 'REPLY', 'TRANSACTIONAL');

-- CreateEnum
CREATE TYPE "SendOutcome" AS ENUM ('ACCEPTED', 'FAILED', 'UNCERTAIN');

-- CreateEnum
CREATE TYPE "BatchState" AS ENUM ('DRAFT', 'READY_FOR_REVIEW', 'APPROVED', 'SCHEDULED', 'SENDING', 'PAUSED_SENDER_CHANGE_REQUIRED', 'PAUSED_BY_USER', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RecipientStepState" AS ENUM ('PENDING', 'SENT', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "WorkItemState" AS ENUM ('PENDING', 'CLAIMED', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'UNCERTAIN');

-- CreateTable
CREATE TABLE "Workspace" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "plan" "Plan" NOT NULL DEFAULT 'FREE',
    "emailProvider" TEXT NOT NULL DEFAULT 'auto',
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" "Role" NOT NULL DEFAULT 'USER',
    "workspaceId" TEXT NOT NULL,
    "defaultSenderAccountId" TEXT,
    "resetToken" TEXT,
    "resetTokenExpiry" TIMESTAMP(3),
    "sessionVersion" INTEGER NOT NULL DEFAULT 0,
    "sessionsValidFrom" TIMESTAMP(3),
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "verifyToken" TEXT,
    "verifyTokenExpiry" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Brand" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" "BrandStatus" NOT NULL DEFAULT 'ACTIVE',
    "logoUrl" TEXT,
    "websiteUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Brand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BrandMembership" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BrandMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SenderAccount" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "warmupStatus" "WarmupStatus" NOT NULL DEFAULT 'COLD',
    "dailySent" INTEGER NOT NULL DEFAULT 0,
    "dailyLimit" INTEGER NOT NULL DEFAULT 50,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "ownerId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SenderAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailTemplate" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "variables" TEXT[],
    "ownerId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Lead" (
    "id" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "normalizedEmail" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "phone" TEXT,
    "linkedinUrl" TEXT,
    "notes" TEXT,
    "country" TEXT,
    "subscribers" INTEGER,
    "channelUrl" TEXT,
    "stage" "Stage" NOT NULL DEFAULT 'NEW',
    "score" INTEGER NOT NULL DEFAULT 50,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lastContact" TIMESTAMP(3),
    "unsubscribed" BOOLEAN NOT NULL DEFAULT false,
    "unsubscribedAt" TIMESTAMP(3),
    "emailStatus" TEXT NOT NULL DEFAULT 'ok',
    "repliedAt" TIMESTAMP(3),
    "replyHandled" BOOLEAN NOT NULL DEFAULT false,
    "qualification" "LeadQualification" NOT NULL DEFAULT 'NOT_ASSESSED',
    "ownerId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Campaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "dailyLimit" INTEGER NOT NULL DEFAULT 50,
    "followUpDays" INTEGER NOT NULL DEFAULT 3,
    "fromEmail" TEXT NOT NULL,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "opened" INTEGER NOT NULL DEFAULT 0,
    "replied" INTEGER NOT NULL DEFAULT 0,
    "bounced" INTEGER NOT NULL DEFAULT 0,
    "senderAccountId" TEXT,
    "senderBrandId" TEXT,
    "templateId" TEXT,
    "templateBrandId" TEXT,
    "ownerId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "approvedSnapshot" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignLead" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "status" "CampaignLeadStatus" NOT NULL DEFAULT 'PENDING',
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailLog" (
    "id" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "from" TEXT,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "EmailStatus" NOT NULL DEFAULT 'SENT',
    "openedAt" TIMESTAMP(3),
    "repliedAt" TIMESTAMP(3),
    "clickedAt" TIMESTAMP(3),
    "bouncedAt" TIMESTAMP(3),
    "scheduledAt" TIMESTAMP(3),
    "brandId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "campaignId" TEXT,
    "sentById" TEXT NOT NULL,
    "ownerId" TEXT,
    "actingUserId" TEXT,
    "workspaceId" TEXT,
    "source" "EmailSource" NOT NULL DEFAULT 'MANUAL',
    "batchId" TEXT,
    "batchStepNumber" INTEGER,
    "inReplyToEmailLogId" TEXT,
    "provider" TEXT,
    "outcome" "SendOutcome" NOT NULL DEFAULT 'ACCEPTED',
    "uncertainAt" TIMESTAMP(3),
    "idempotencyKey" TEXT,
    "senderAccountId" TEXT,
    "unsubscribeToken" TEXT,
    "providerMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUpSequence" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "stepNumber" INTEGER NOT NULL,
    "delayDays" INTEGER NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FollowUpSequence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUp" (
    "id" TEXT NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "completedAt" TIMESTAMP(3),
    "brandId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sequenceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FollowUp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivityLog" (
    "id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "leadId" TEXT,
    "brandId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivityLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefreshToken" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailRetry" (
    "id" TEXT NOT NULL,
    "emailLogId" TEXT NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "triedAt" TIMESTAMP(3),
    "success" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailRetry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailDeadLetter" (
    "id" TEXT NOT NULL,
    "emailLogId" TEXT NOT NULL,
    "lastError" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL,
    "failedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notified" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "EmailDeadLetter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailUsage" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailSuppression" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "sourceBrandId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailSuppression_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadReply" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "fromEmail" TEXT NOT NULL,
    "subject" TEXT,
    "bodyText" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "providerMessageId" TEXT,
    "emailLogId" TEXT,
    "source" "ReplySource" NOT NULL DEFAULT 'PROVIDER',
    "recordedByUserId" TEXT,
    "handled" BOOLEAN NOT NULL DEFAULT false,
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadReply_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookLog" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "emailId" TEXT,
    "processed" BOOLEAN NOT NULL DEFAULT false,
    "processorMs" INTEGER,
    "error" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "WebhookLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobLock" (
    "name" TEXT NOT NULL,
    "lockedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lockedBy" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "JobLock_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "RateLimit" (
    "key" TEXT NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 0,
    "resetAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RateLimit_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "OutreachBatch" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "state" "BatchState" NOT NULL DEFAULT 'DRAFT',
    "workspaceId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "senderAccountId" TEXT,
    "senderBrandId" TEXT,
    "scheduledAt" TIMESTAMP(3),
    "approvalVersion" INTEGER NOT NULL DEFAULT 0,
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "approvedSnapshot" TEXT,
    "pausedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OutreachBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BatchStep" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "stepNumber" INTEGER NOT NULL,
    "delayDays" INTEGER NOT NULL DEFAULT 0,
    "templateId" TEXT,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BatchStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BatchApproval" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" TEXT NOT NULL,
    "sequenceJson" JSONB NOT NULL,
    "approvedById" TEXT NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BatchApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BatchRecipient" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "leadEmail" TEXT NOT NULL,
    "leadName" TEXT NOT NULL,
    "leadCompany" TEXT NOT NULL,
    "stopReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BatchRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BatchRecipientStep" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "stepNumber" INTEGER NOT NULL,
    "state" "RecipientStepState" NOT NULL DEFAULT 'PENDING',
    "stopReason" TEXT,
    "emailLogId" TEXT,
    "sentAt" TIMESTAMP(3),
    "dueAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BatchRecipientStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SendWorkItem" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "senderAccountId" TEXT,
    "batchId" TEXT,
    "batchStepNumber" INTEGER,
    "approvalVersion" INTEGER,
    "source" "EmailSource" NOT NULL DEFAULT 'SEQUENCE_INITIAL',
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "state" "WorkItemState" NOT NULL DEFAULT 'PENDING',
    "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "lastError" TEXT,
    "claimedBy" TEXT,
    "claimedAt" TIMESTAMP(3),
    "leaseExpiresAt" TIMESTAMP(3),
    "idempotencyKey" TEXT NOT NULL,
    "emailLogId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SendWorkItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SenderDayUsage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "senderAccountId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "accepted" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SenderDayUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'INFO',
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "href" TEXT,
    "brandId" TEXT,
    "actorId" TEXT,
    "actorName" TEXT,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "readAt" TIMESTAMP(3),
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadImportPreview" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "targetOwnerId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "worksheetName" TEXT NOT NULL,
    "fileHash" TEXT NOT NULL,
    "mappingJson" JSONB NOT NULL,
    "rowsJson" JSONB NOT NULL,
    "summaryJson" JSONB NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "importedCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadImportPreview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Workspace_slug_key" ON "Workspace"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_workspaceId_idx" ON "User"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "User_id_workspaceId_key" ON "User"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "Brand_workspaceId_idx" ON "Brand"("workspaceId");

-- CreateIndex
CREATE INDEX "Brand_workspaceId_status_idx" ON "Brand"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "Brand_workspaceId_name_idx" ON "Brand"("workspaceId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Brand_workspaceId_slug_key" ON "Brand"("workspaceId", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "Brand_id_workspaceId_key" ON "Brand"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "BrandMembership_userId_idx" ON "BrandMembership"("userId");

-- CreateIndex
CREATE INDEX "BrandMembership_brandId_idx" ON "BrandMembership"("brandId");

-- CreateIndex
CREATE INDEX "BrandMembership_workspaceId_userId_idx" ON "BrandMembership"("workspaceId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "BrandMembership_brandId_userId_key" ON "BrandMembership"("brandId", "userId");

-- CreateIndex
CREATE INDEX "SenderAccount_ownerId_idx" ON "SenderAccount"("ownerId");

-- CreateIndex
CREATE INDEX "SenderAccount_workspaceId_idx" ON "SenderAccount"("workspaceId");

-- CreateIndex
CREATE INDEX "SenderAccount_workspaceId_isActive_idx" ON "SenderAccount"("workspaceId", "isActive");

-- CreateIndex
CREATE INDEX "SenderAccount_brandId_idx" ON "SenderAccount"("brandId");

-- CreateIndex
CREATE INDEX "SenderAccount_brandId_isActive_idx" ON "SenderAccount"("brandId", "isActive");

-- CreateIndex
CREATE INDEX "SenderAccount_brandId_ownerId_idx" ON "SenderAccount"("brandId", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "SenderAccount_workspaceId_email_key" ON "SenderAccount"("workspaceId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "SenderAccount_id_workspaceId_key" ON "SenderAccount"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "SenderAccount_id_brandId_key" ON "SenderAccount"("id", "brandId");

-- CreateIndex
CREATE INDEX "EmailTemplate_ownerId_idx" ON "EmailTemplate"("ownerId");

-- CreateIndex
CREATE INDEX "EmailTemplate_workspaceId_idx" ON "EmailTemplate"("workspaceId");

-- CreateIndex
CREATE INDEX "EmailTemplate_brandId_idx" ON "EmailTemplate"("brandId");

-- CreateIndex
CREATE INDEX "EmailTemplate_brandId_ownerId_idx" ON "EmailTemplate"("brandId", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "EmailTemplate_id_brandId_key" ON "EmailTemplate"("id", "brandId");

-- CreateIndex
CREATE INDEX "Lead_ownerId_idx" ON "Lead"("ownerId");

-- CreateIndex
CREATE INDEX "Lead_stage_idx" ON "Lead"("stage");

-- CreateIndex
CREATE INDEX "Lead_workspaceId_idx" ON "Lead"("workspaceId");

-- CreateIndex
CREATE INDEX "Lead_unsubscribed_idx" ON "Lead"("unsubscribed");

-- CreateIndex
CREATE INDEX "Lead_emailStatus_idx" ON "Lead"("emailStatus");

-- CreateIndex
CREATE INDEX "Lead_workspaceId_repliedAt_idx" ON "Lead"("workspaceId", "repliedAt");

-- CreateIndex
CREATE INDEX "Lead_workspaceId_normalizedEmail_idx" ON "Lead"("workspaceId", "normalizedEmail");

-- CreateIndex
CREATE INDEX "Lead_workspaceId_stage_idx" ON "Lead"("workspaceId", "stage");

-- CreateIndex
CREATE INDEX "Lead_workspaceId_unsubscribed_idx" ON "Lead"("workspaceId", "unsubscribed");

-- CreateIndex
CREATE INDEX "Lead_workspaceId_ownerId_createdAt_idx" ON "Lead"("workspaceId", "ownerId", "createdAt");

-- CreateIndex
CREATE INDEX "Lead_workspaceId_replyHandled_repliedAt_idx" ON "Lead"("workspaceId", "replyHandled", "repliedAt");

-- CreateIndex
CREATE INDEX "Lead_brandId_idx" ON "Lead"("brandId");

-- CreateIndex
CREATE INDEX "Lead_brandId_ownerId_createdAt_idx" ON "Lead"("brandId", "ownerId", "createdAt");

-- CreateIndex
CREATE INDEX "Lead_brandId_normalizedEmail_idx" ON "Lead"("brandId", "normalizedEmail");

-- CreateIndex
CREATE INDEX "Lead_brandId_stage_idx" ON "Lead"("brandId", "stage");

-- CreateIndex
CREATE INDEX "Lead_brandId_replyHandled_repliedAt_idx" ON "Lead"("brandId", "replyHandled", "repliedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Lead_workspaceId_brandId_ownerId_normalizedEmail_key" ON "Lead"("workspaceId", "brandId", "ownerId", "normalizedEmail");

-- CreateIndex
CREATE UNIQUE INDEX "Lead_id_workspaceId_key" ON "Lead"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Lead_id_brandId_key" ON "Lead"("id", "brandId");

-- CreateIndex
CREATE INDEX "Campaign_ownerId_idx" ON "Campaign"("ownerId");

-- CreateIndex
CREATE INDEX "Campaign_workspaceId_idx" ON "Campaign"("workspaceId");

-- CreateIndex
CREATE INDEX "Campaign_status_idx" ON "Campaign"("status");

-- CreateIndex
CREATE INDEX "Campaign_workspaceId_status_idx" ON "Campaign"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "Campaign_senderAccountId_idx" ON "Campaign"("senderAccountId");

-- CreateIndex
CREATE INDEX "Campaign_templateId_idx" ON "Campaign"("templateId");

-- CreateIndex
CREATE INDEX "Campaign_brandId_idx" ON "Campaign"("brandId");

-- CreateIndex
CREATE INDEX "Campaign_brandId_status_idx" ON "Campaign"("brandId", "status");

-- CreateIndex
CREATE INDEX "Campaign_brandId_ownerId_createdAt_idx" ON "Campaign"("brandId", "ownerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Campaign_id_brandId_key" ON "Campaign"("id", "brandId");

-- CreateIndex
CREATE INDEX "CampaignLead_campaignId_idx" ON "CampaignLead"("campaignId");

-- CreateIndex
CREATE INDEX "CampaignLead_leadId_idx" ON "CampaignLead"("leadId");

-- CreateIndex
CREATE INDEX "CampaignLead_brandId_idx" ON "CampaignLead"("brandId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignLead_campaignId_leadId_key" ON "CampaignLead"("campaignId", "leadId");

-- CreateIndex
CREATE UNIQUE INDEX "EmailLog_idempotencyKey_key" ON "EmailLog"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "EmailLog_unsubscribeToken_key" ON "EmailLog"("unsubscribeToken");

-- CreateIndex
CREATE INDEX "EmailLog_leadId_idx" ON "EmailLog"("leadId");

-- CreateIndex
CREATE INDEX "EmailLog_sentById_idx" ON "EmailLog"("sentById");

-- CreateIndex
CREATE INDEX "EmailLog_campaignId_idx" ON "EmailLog"("campaignId");

-- CreateIndex
CREATE INDEX "EmailLog_status_idx" ON "EmailLog"("status");

-- CreateIndex
CREATE INDEX "EmailLog_senderAccountId_idx" ON "EmailLog"("senderAccountId");

-- CreateIndex
CREATE INDEX "EmailLog_batchId_idx" ON "EmailLog"("batchId");

-- CreateIndex
CREATE INDEX "EmailLog_workspaceId_createdAt_idx" ON "EmailLog"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "EmailLog_ownerId_idx" ON "EmailLog"("ownerId");

-- CreateIndex
CREATE INDEX "EmailLog_outcome_idx" ON "EmailLog"("outcome");

-- CreateIndex
CREATE INDEX "EmailLog_leadId_status_idx" ON "EmailLog"("leadId", "status");

-- CreateIndex
CREATE INDEX "EmailLog_campaignId_status_idx" ON "EmailLog"("campaignId", "status");

-- CreateIndex
CREATE INDEX "EmailLog_providerMessageId_idx" ON "EmailLog"("providerMessageId");

-- CreateIndex
CREATE INDEX "EmailLog_provider_providerMessageId_idx" ON "EmailLog"("provider", "providerMessageId");

-- CreateIndex
CREATE INDEX "EmailLog_workspaceId_outcome_uncertainAt_idx" ON "EmailLog"("workspaceId", "outcome", "uncertainAt");

-- CreateIndex
CREATE INDEX "EmailLog_workspaceId_sentById_createdAt_idx" ON "EmailLog"("workspaceId", "sentById", "createdAt");

-- CreateIndex
CREATE INDEX "EmailLog_inReplyToEmailLogId_idx" ON "EmailLog"("inReplyToEmailLogId");

-- CreateIndex
CREATE INDEX "EmailLog_brandId_idx" ON "EmailLog"("brandId");

-- CreateIndex
CREATE INDEX "EmailLog_brandId_createdAt_idx" ON "EmailLog"("brandId", "createdAt");

-- CreateIndex
CREATE INDEX "EmailLog_brandId_sentById_createdAt_idx" ON "EmailLog"("brandId", "sentById", "createdAt");

-- CreateIndex
CREATE INDEX "EmailLog_brandId_outcome_uncertainAt_idx" ON "EmailLog"("brandId", "outcome", "uncertainAt");

-- CreateIndex
CREATE INDEX "FollowUpSequence_campaignId_idx" ON "FollowUpSequence"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "FollowUpSequence_campaignId_stepNumber_key" ON "FollowUpSequence"("campaignId", "stepNumber");

-- CreateIndex
CREATE INDEX "FollowUp_userId_idx" ON "FollowUp"("userId");

-- CreateIndex
CREATE INDEX "FollowUp_leadId_idx" ON "FollowUp"("leadId");

-- CreateIndex
CREATE INDEX "FollowUp_done_idx" ON "FollowUp"("done");

-- CreateIndex
CREATE INDEX "FollowUp_scheduledAt_idx" ON "FollowUp"("scheduledAt");

-- CreateIndex
CREATE INDEX "FollowUp_done_scheduledAt_idx" ON "FollowUp"("done", "scheduledAt");

-- CreateIndex
CREATE INDEX "FollowUp_sequenceId_idx" ON "FollowUp"("sequenceId");

-- CreateIndex
CREATE INDEX "FollowUp_userId_done_scheduledAt_idx" ON "FollowUp"("userId", "done", "scheduledAt");

-- CreateIndex
CREATE INDEX "FollowUp_brandId_idx" ON "FollowUp"("brandId");

-- CreateIndex
CREATE INDEX "FollowUp_brandId_done_scheduledAt_idx" ON "FollowUp"("brandId", "done", "scheduledAt");

-- CreateIndex
CREATE INDEX "ActivityLog_leadId_idx" ON "ActivityLog"("leadId");

-- CreateIndex
CREATE INDEX "ActivityLog_userId_idx" ON "ActivityLog"("userId");

-- CreateIndex
CREATE INDEX "ActivityLog_workspaceId_idx" ON "ActivityLog"("workspaceId");

-- CreateIndex
CREATE INDEX "ActivityLog_createdAt_idx" ON "ActivityLog"("createdAt");

-- CreateIndex
CREATE INDEX "ActivityLog_workspaceId_createdAt_idx" ON "ActivityLog"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "ActivityLog_brandId_createdAt_idx" ON "ActivityLog"("brandId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RefreshToken_token_key" ON "RefreshToken"("token");

-- CreateIndex
CREATE INDEX "RefreshToken_userId_idx" ON "RefreshToken"("userId");

-- CreateIndex
CREATE INDEX "EmailRetry_emailLogId_idx" ON "EmailRetry"("emailLogId");

-- CreateIndex
CREATE INDEX "EmailRetry_scheduledAt_idx" ON "EmailRetry"("scheduledAt");

-- CreateIndex
CREATE INDEX "EmailRetry_success_idx" ON "EmailRetry"("success");

-- CreateIndex
CREATE INDEX "EmailRetry_success_scheduledAt_idx" ON "EmailRetry"("success", "scheduledAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailDeadLetter_emailLogId_key" ON "EmailDeadLetter"("emailLogId");

-- CreateIndex
CREATE INDEX "EmailDeadLetter_failedAt_idx" ON "EmailDeadLetter"("failedAt");

-- CreateIndex
CREATE INDEX "EmailDeadLetter_notified_idx" ON "EmailDeadLetter"("notified");

-- CreateIndex
CREATE INDEX "EmailUsage_provider_periodKey_idx" ON "EmailUsage"("provider", "periodKey");

-- CreateIndex
CREATE UNIQUE INDEX "EmailUsage_provider_periodKey_key" ON "EmailUsage"("provider", "periodKey");

-- CreateIndex
CREATE INDEX "EmailSuppression_workspaceId_idx" ON "EmailSuppression"("workspaceId");

-- CreateIndex
CREATE INDEX "EmailSuppression_email_idx" ON "EmailSuppression"("email");

-- CreateIndex
CREATE INDEX "EmailSuppression_sourceBrandId_idx" ON "EmailSuppression"("sourceBrandId");

-- CreateIndex
CREATE UNIQUE INDEX "EmailSuppression_workspaceId_email_key" ON "EmailSuppression"("workspaceId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "LeadReply_providerMessageId_key" ON "LeadReply"("providerMessageId");

-- CreateIndex
CREATE INDEX "LeadReply_workspaceId_leadId_idx" ON "LeadReply"("workspaceId", "leadId");

-- CreateIndex
CREATE INDEX "LeadReply_emailLogId_idx" ON "LeadReply"("emailLogId");

-- CreateIndex
CREATE INDEX "LeadReply_workspaceId_handled_idx" ON "LeadReply"("workspaceId", "handled");

-- CreateIndex
CREATE INDEX "LeadReply_source_idx" ON "LeadReply"("source");

-- CreateIndex
CREATE INDEX "LeadReply_leadId_idx" ON "LeadReply"("leadId");

-- CreateIndex
CREATE INDEX "LeadReply_brandId_idx" ON "LeadReply"("brandId");

-- CreateIndex
CREATE INDEX "LeadReply_brandId_handled_receivedAt_idx" ON "LeadReply"("brandId", "handled", "receivedAt");

-- CreateIndex
CREATE INDEX "WebhookLog_processed_idx" ON "WebhookLog"("processed");

-- CreateIndex
CREATE INDEX "WebhookLog_provider_idx" ON "WebhookLog"("provider");

-- CreateIndex
CREATE INDEX "WebhookLog_eventType_idx" ON "WebhookLog"("eventType");

-- CreateIndex
CREATE INDEX "WebhookLog_receivedAt_idx" ON "WebhookLog"("receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookLog_provider_eventType_emailId_key" ON "WebhookLog"("provider", "eventType", "emailId");

-- CreateIndex
CREATE INDEX "JobLock_expiresAt_idx" ON "JobLock"("expiresAt");

-- CreateIndex
CREATE INDEX "RateLimit_resetAt_idx" ON "RateLimit"("resetAt");

-- CreateIndex
CREATE INDEX "OutreachBatch_workspaceId_state_idx" ON "OutreachBatch"("workspaceId", "state");

-- CreateIndex
CREATE INDEX "OutreachBatch_ownerId_idx" ON "OutreachBatch"("ownerId");

-- CreateIndex
CREATE INDEX "OutreachBatch_workspaceId_scheduledAt_idx" ON "OutreachBatch"("workspaceId", "scheduledAt");

-- CreateIndex
CREATE INDEX "OutreachBatch_brandId_idx" ON "OutreachBatch"("brandId");

-- CreateIndex
CREATE INDEX "OutreachBatch_brandId_state_idx" ON "OutreachBatch"("brandId", "state");

-- CreateIndex
CREATE INDEX "OutreachBatch_senderAccountId_idx" ON "OutreachBatch"("senderAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "OutreachBatch_id_brandId_key" ON "OutreachBatch"("id", "brandId");

-- CreateIndex
CREATE INDEX "BatchStep_batchId_idx" ON "BatchStep"("batchId");

-- CreateIndex
CREATE UNIQUE INDEX "BatchStep_batchId_stepNumber_key" ON "BatchStep"("batchId", "stepNumber");

-- CreateIndex
CREATE INDEX "BatchApproval_batchId_idx" ON "BatchApproval"("batchId");

-- CreateIndex
CREATE INDEX "BatchApproval_approvedById_idx" ON "BatchApproval"("approvedById");

-- CreateIndex
CREATE UNIQUE INDEX "BatchApproval_batchId_version_key" ON "BatchApproval"("batchId", "version");

-- CreateIndex
CREATE INDEX "BatchRecipient_batchId_idx" ON "BatchRecipient"("batchId");

-- CreateIndex
CREATE INDEX "BatchRecipient_leadId_idx" ON "BatchRecipient"("leadId");

-- CreateIndex
CREATE INDEX "BatchRecipient_brandId_idx" ON "BatchRecipient"("brandId");

-- CreateIndex
CREATE UNIQUE INDEX "BatchRecipient_batchId_leadId_key" ON "BatchRecipient"("batchId", "leadId");

-- CreateIndex
CREATE UNIQUE INDEX "BatchRecipient_id_brandId_key" ON "BatchRecipient"("id", "brandId");

-- CreateIndex
CREATE INDEX "BatchRecipientStep_recipientId_state_idx" ON "BatchRecipientStep"("recipientId", "state");

-- CreateIndex
CREATE INDEX "BatchRecipientStep_state_dueAt_idx" ON "BatchRecipientStep"("state", "dueAt");

-- CreateIndex
CREATE INDEX "BatchRecipientStep_emailLogId_idx" ON "BatchRecipientStep"("emailLogId");

-- CreateIndex
CREATE INDEX "BatchRecipientStep_brandId_idx" ON "BatchRecipientStep"("brandId");

-- CreateIndex
CREATE UNIQUE INDEX "BatchRecipientStep_recipientId_stepNumber_key" ON "BatchRecipientStep"("recipientId", "stepNumber");

-- CreateIndex
CREATE UNIQUE INDEX "SendWorkItem_idempotencyKey_key" ON "SendWorkItem"("idempotencyKey");

-- CreateIndex
CREATE INDEX "SendWorkItem_state_runAfter_idx" ON "SendWorkItem"("state", "runAfter");

-- CreateIndex
CREATE INDEX "SendWorkItem_workspaceId_state_idx" ON "SendWorkItem"("workspaceId", "state");

-- CreateIndex
CREATE INDEX "SendWorkItem_batchId_state_idx" ON "SendWorkItem"("batchId", "state");

-- CreateIndex
CREATE INDEX "SendWorkItem_leaseExpiresAt_idx" ON "SendWorkItem"("leaseExpiresAt");

-- CreateIndex
CREATE INDEX "SendWorkItem_ownerId_state_idx" ON "SendWorkItem"("ownerId", "state");

-- CreateIndex
CREATE INDEX "SendWorkItem_senderAccountId_idx" ON "SendWorkItem"("senderAccountId");

-- CreateIndex
CREATE INDEX "SendWorkItem_emailLogId_idx" ON "SendWorkItem"("emailLogId");

-- CreateIndex
CREATE INDEX "SendWorkItem_brandId_idx" ON "SendWorkItem"("brandId");

-- CreateIndex
CREATE INDEX "SendWorkItem_brandId_state_idx" ON "SendWorkItem"("brandId", "state");

-- CreateIndex
CREATE INDEX "SenderDayUsage_workspaceId_day_idx" ON "SenderDayUsage"("workspaceId", "day");

-- CreateIndex
CREATE INDEX "SenderDayUsage_workspaceId_userId_day_idx" ON "SenderDayUsage"("workspaceId", "userId", "day");

-- CreateIndex
CREATE INDEX "SenderDayUsage_senderAccountId_day_idx" ON "SenderDayUsage"("senderAccountId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "SenderDayUsage_workspaceId_userId_senderAccountId_day_key" ON "SenderDayUsage"("workspaceId", "userId", "senderAccountId", "day");

-- CreateIndex
CREATE INDEX "Notification_userId_read_idx" ON "Notification"("userId", "read");

-- CreateIndex
CREATE INDEX "Notification_workspaceId_createdAt_idx" ON "Notification"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_userId_brandId_createdAt_idx" ON "Notification"("userId", "brandId", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_brandId_idx" ON "Notification"("brandId");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_userId_dedupeKey_key" ON "Notification"("userId", "dedupeKey");

-- CreateIndex
CREATE INDEX "LeadImportPreview_workspaceId_createdById_idx" ON "LeadImportPreview"("workspaceId", "createdById");

-- CreateIndex
CREATE INDEX "LeadImportPreview_expiresAt_idx" ON "LeadImportPreview"("expiresAt");

-- CreateIndex
CREATE INDEX "LeadImportPreview_brandId_idx" ON "LeadImportPreview"("brandId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_defaultSenderAccountId_fkey" FOREIGN KEY ("defaultSenderAccountId") REFERENCES "SenderAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Brand" ADD CONSTRAINT "Brand_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandMembership" ADD CONSTRAINT "BrandMembership_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandMembership" ADD CONSTRAINT "BrandMembership_brandId_workspaceId_fkey" FOREIGN KEY ("brandId", "workspaceId") REFERENCES "Brand"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BrandMembership" ADD CONSTRAINT "BrandMembership_userId_workspaceId_fkey" FOREIGN KEY ("userId", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SenderAccount" ADD CONSTRAINT "SenderAccount_ownerId_workspaceId_fkey" FOREIGN KEY ("ownerId", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SenderAccount" ADD CONSTRAINT "SenderAccount_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SenderAccount" ADD CONSTRAINT "SenderAccount_brandId_workspaceId_fkey" FOREIGN KEY ("brandId", "workspaceId") REFERENCES "Brand"("id", "workspaceId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailTemplate" ADD CONSTRAINT "EmailTemplate_ownerId_workspaceId_fkey" FOREIGN KEY ("ownerId", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailTemplate" ADD CONSTRAINT "EmailTemplate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailTemplate" ADD CONSTRAINT "EmailTemplate_brandId_workspaceId_fkey" FOREIGN KEY ("brandId", "workspaceId") REFERENCES "Brand"("id", "workspaceId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_ownerId_workspaceId_fkey" FOREIGN KEY ("ownerId", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_brandId_workspaceId_fkey" FOREIGN KEY ("brandId", "workspaceId") REFERENCES "Brand"("id", "workspaceId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_senderAccountId_senderBrandId_fkey" FOREIGN KEY ("senderAccountId", "senderBrandId") REFERENCES "SenderAccount"("id", "brandId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_templateId_templateBrandId_fkey" FOREIGN KEY ("templateId", "templateBrandId") REFERENCES "EmailTemplate"("id", "brandId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_ownerId_workspaceId_fkey" FOREIGN KEY ("ownerId", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_brandId_workspaceId_fkey" FOREIGN KEY ("brandId", "workspaceId") REFERENCES "Brand"("id", "workspaceId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_senderBrandId_fkey" FOREIGN KEY ("senderBrandId") REFERENCES "Brand"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_templateBrandId_fkey" FOREIGN KEY ("templateBrandId") REFERENCES "Brand"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignLead" ADD CONSTRAINT "CampaignLead_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignLead" ADD CONSTRAINT "CampaignLead_campaignId_brandId_fkey" FOREIGN KEY ("campaignId", "brandId") REFERENCES "Campaign"("id", "brandId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignLead" ADD CONSTRAINT "CampaignLead_leadId_brandId_fkey" FOREIGN KEY ("leadId", "brandId") REFERENCES "Lead"("id", "brandId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_leadId_brandId_fkey" FOREIGN KEY ("leadId", "brandId") REFERENCES "Lead"("id", "brandId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_sentById_fkey" FOREIGN KEY ("sentById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_actingUserId_fkey" FOREIGN KEY ("actingUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "OutreachBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_inReplyToEmailLogId_fkey" FOREIGN KEY ("inReplyToEmailLogId") REFERENCES "EmailLog"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailLog" ADD CONSTRAINT "EmailLog_senderAccountId_fkey" FOREIGN KEY ("senderAccountId") REFERENCES "SenderAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUpSequence" ADD CONSTRAINT "FollowUpSequence_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUp" ADD CONSTRAINT "FollowUp_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUp" ADD CONSTRAINT "FollowUp_leadId_brandId_fkey" FOREIGN KEY ("leadId", "brandId") REFERENCES "Lead"("id", "brandId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUp" ADD CONSTRAINT "FollowUp_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUp" ADD CONSTRAINT "FollowUp_sequenceId_fkey" FOREIGN KEY ("sequenceId") REFERENCES "FollowUpSequence"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_userId_workspaceId_fkey" FOREIGN KEY ("userId", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailRetry" ADD CONSTRAINT "EmailRetry_emailLogId_fkey" FOREIGN KEY ("emailLogId") REFERENCES "EmailLog"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailDeadLetter" ADD CONSTRAINT "EmailDeadLetter_emailLogId_fkey" FOREIGN KEY ("emailLogId") REFERENCES "EmailLog"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailSuppression" ADD CONSTRAINT "EmailSuppression_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailSuppression" ADD CONSTRAINT "EmailSuppression_sourceBrandId_fkey" FOREIGN KEY ("sourceBrandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadReply" ADD CONSTRAINT "LeadReply_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadReply" ADD CONSTRAINT "LeadReply_brandId_workspaceId_fkey" FOREIGN KEY ("brandId", "workspaceId") REFERENCES "Brand"("id", "workspaceId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadReply" ADD CONSTRAINT "LeadReply_leadId_brandId_fkey" FOREIGN KEY ("leadId", "brandId") REFERENCES "Lead"("id", "brandId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadReply" ADD CONSTRAINT "LeadReply_emailLogId_fkey" FOREIGN KEY ("emailLogId") REFERENCES "EmailLog"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadReply" ADD CONSTRAINT "LeadReply_recordedByUserId_fkey" FOREIGN KEY ("recordedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachBatch" ADD CONSTRAINT "OutreachBatch_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachBatch" ADD CONSTRAINT "OutreachBatch_ownerId_workspaceId_fkey" FOREIGN KEY ("ownerId", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachBatch" ADD CONSTRAINT "OutreachBatch_createdById_workspaceId_fkey" FOREIGN KEY ("createdById", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachBatch" ADD CONSTRAINT "OutreachBatch_brandId_workspaceId_fkey" FOREIGN KEY ("brandId", "workspaceId") REFERENCES "Brand"("id", "workspaceId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachBatch" ADD CONSTRAINT "OutreachBatch_senderBrandId_fkey" FOREIGN KEY ("senderBrandId") REFERENCES "Brand"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachBatch" ADD CONSTRAINT "OutreachBatch_senderAccountId_senderBrandId_fkey" FOREIGN KEY ("senderAccountId", "senderBrandId") REFERENCES "SenderAccount"("id", "brandId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchStep" ADD CONSTRAINT "BatchStep_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "OutreachBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchApproval" ADD CONSTRAINT "BatchApproval_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "OutreachBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchApproval" ADD CONSTRAINT "BatchApproval_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchRecipient" ADD CONSTRAINT "BatchRecipient_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchRecipient" ADD CONSTRAINT "BatchRecipient_batchId_brandId_fkey" FOREIGN KEY ("batchId", "brandId") REFERENCES "OutreachBatch"("id", "brandId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchRecipient" ADD CONSTRAINT "BatchRecipient_leadId_brandId_fkey" FOREIGN KEY ("leadId", "brandId") REFERENCES "Lead"("id", "brandId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchRecipientStep" ADD CONSTRAINT "BatchRecipientStep_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchRecipientStep" ADD CONSTRAINT "BatchRecipientStep_recipientId_brandId_fkey" FOREIGN KEY ("recipientId", "brandId") REFERENCES "BatchRecipient"("id", "brandId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BatchRecipientStep" ADD CONSTRAINT "BatchRecipientStep_emailLogId_fkey" FOREIGN KEY ("emailLogId") REFERENCES "EmailLog"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SendWorkItem" ADD CONSTRAINT "SendWorkItem_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SendWorkItem" ADD CONSTRAINT "SendWorkItem_ownerId_workspaceId_fkey" FOREIGN KEY ("ownerId", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SendWorkItem" ADD CONSTRAINT "SendWorkItem_brandId_workspaceId_fkey" FOREIGN KEY ("brandId", "workspaceId") REFERENCES "Brand"("id", "workspaceId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SendWorkItem" ADD CONSTRAINT "SendWorkItem_leadId_brandId_fkey" FOREIGN KEY ("leadId", "brandId") REFERENCES "Lead"("id", "brandId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SendWorkItem" ADD CONSTRAINT "SendWorkItem_senderAccountId_fkey" FOREIGN KEY ("senderAccountId") REFERENCES "SenderAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SendWorkItem" ADD CONSTRAINT "SendWorkItem_batchId_brandId_fkey" FOREIGN KEY ("batchId", "brandId") REFERENCES "OutreachBatch"("id", "brandId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SendWorkItem" ADD CONSTRAINT "SendWorkItem_emailLogId_fkey" FOREIGN KEY ("emailLogId") REFERENCES "EmailLog"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SenderDayUsage" ADD CONSTRAINT "SenderDayUsage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SenderDayUsage" ADD CONSTRAINT "SenderDayUsage_userId_workspaceId_fkey" FOREIGN KEY ("userId", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SenderDayUsage" ADD CONSTRAINT "SenderDayUsage_senderAccountId_workspaceId_fkey" FOREIGN KEY ("senderAccountId", "workspaceId") REFERENCES "SenderAccount"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_workspaceId_fkey" FOREIGN KEY ("userId", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadImportPreview" ADD CONSTRAINT "LeadImportPreview_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadImportPreview" ADD CONSTRAINT "LeadImportPreview_createdById_workspaceId_fkey" FOREIGN KEY ("createdById", "workspaceId") REFERENCES "User"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadImportPreview" ADD CONSTRAINT "LeadImportPreview_brandId_workspaceId_fkey" FOREIGN KEY ("brandId", "workspaceId") REFERENCES "Brand"("id", "workspaceId") ON DELETE NO ACTION ON UPDATE CASCADE;


-- Part 2 — hand-written integrity constraints
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Everything above this line is generated by
--   prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma
-- and is reproducible from prisma/schema.prisma.
--
-- Everything below expresses rules Prisma's schema language cannot state.
-- Prisma does not model CHECK constraints, so `prisma migrate dev` neither
-- creates nor drops them: they survive later migrations untouched. Each one
-- restates an invariant the application already relies on, so a bug or a
-- direct SQL write cannot leave the database in a state the code assumes is
-- impossible.
--
-- Every constraint here was checked against the write paths that produce the
-- rows. Where a rule could not be stated without risking a false rejection it
-- was left to the application and is listed in
-- docs/PHASE_6_DATABASE_BASELINE.md instead of being guessed at here.

-- ── Non-negative counters ──────────────────────────────────────────────────
-- Every one of these is only ever incremented or decremented. A negative value
-- means a decrement ran without its matching increment, and silently corrupts
-- a quota or a metric rather than failing.

ALTER TABLE "SenderAccount"
  ADD CONSTRAINT "SenderAccount_dailySent_nonnegative" CHECK ("dailySent" >= 0),
  ADD CONSTRAINT "SenderAccount_dailyLimit_nonnegative" CHECK ("dailyLimit" >= 0);

ALTER TABLE "Campaign"
  ADD CONSTRAINT "Campaign_counters_nonnegative"
    CHECK ("sent" >= 0 AND "opened" >= 0 AND "replied" >= 0 AND "bounced" >= 0),
  ADD CONSTRAINT "Campaign_dailyLimit_nonnegative" CHECK ("dailyLimit" >= 0),
  ADD CONSTRAINT "Campaign_followUpDays_nonnegative" CHECK ("followUpDays" >= 0);

-- The reservation counter is the one that must never go negative: a spurious
-- release would hand out capacity that was never taken.
ALTER TABLE "SenderDayUsage"
  ADD CONSTRAINT "SenderDayUsage_reserved_nonnegative" CHECK ("reserved" >= 0),
  ADD CONSTRAINT "SenderDayUsage_accepted_nonnegative" CHECK ("accepted" >= 0);

ALTER TABLE "EmailUsage"
  ADD CONSTRAINT "EmailUsage_count_nonnegative" CHECK ("count" >= 0);

ALTER TABLE "RateLimit"
  ADD CONSTRAINT "RateLimit_points_nonnegative" CHECK ("points" >= 0);

ALTER TABLE "EmailDeadLetter"
  ADD CONSTRAINT "EmailDeadLetter_attempts_nonnegative" CHECK ("attempts" >= 0);

ALTER TABLE "Lead"
  ADD CONSTRAINT "Lead_score_range" CHECK ("score" >= 0 AND "score" <= 100);

-- ── Retry and attempt numbers ──────────────────────────────────────────────
-- `attempts` is compared against `maxAttempts` to decide whether to retry.
-- If attempts could exceed maxAttempts the comparison stops meaning anything.

ALTER TABLE "SendWorkItem"
  ADD CONSTRAINT "SendWorkItem_attempts_nonnegative" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "SendWorkItem_maxAttempts_positive" CHECK ("maxAttempts" >= 1),
  ADD CONSTRAINT "SendWorkItem_attempts_within_max" CHECK ("attempts" <= "maxAttempts");

ALTER TABLE "EmailRetry"
  ADD CONSTRAINT "EmailRetry_attemptNumber_positive" CHECK ("attemptNumber" >= 1);

-- ── Sequence step numbering ────────────────────────────────────────────────
-- Step 1 is the initial message everywhere in the code. A step 0 or a negative
-- step would sort ahead of it and be dispatched first.

ALTER TABLE "BatchStep"
  ADD CONSTRAINT "BatchStep_stepNumber_positive" CHECK ("stepNumber" >= 1),
  ADD CONSTRAINT "BatchStep_delayDays_nonnegative" CHECK ("delayDays" >= 0);

ALTER TABLE "FollowUpSequence"
  ADD CONSTRAINT "FollowUpSequence_stepNumber_positive" CHECK ("stepNumber" >= 1),
  ADD CONSTRAINT "FollowUpSequence_delayDays_nonnegative" CHECK ("delayDays" >= 0);

ALTER TABLE "BatchRecipientStep"
  ADD CONSTRAINT "BatchRecipientStep_stepNumber_positive" CHECK ("stepNumber" >= 1);

ALTER TABLE "SendWorkItem"
  ADD CONSTRAINT "SendWorkItem_batchStepNumber_positive"
    CHECK ("batchStepNumber" IS NULL OR "batchStepNumber" >= 1);

ALTER TABLE "EmailLog"
  ADD CONSTRAINT "EmailLog_batchStepNumber_positive"
    CHECK ("batchStepNumber" IS NULL OR "batchStepNumber" >= 1);

-- ── Lease consistency ──────────────────────────────────────────────────────
-- The claim is a conditional UPDATE that sets state, holder and lease expiry
-- together, and every release clears holder and expiry together. This states
-- that pairing so a half-written claim cannot exist: an item that is CLAIMED
-- always has a holder and a deadline, and an item that is not CLAIMED never
-- looks like it is held.
--
-- `claimedAt` is deliberately outside this rule. It is a record of the last
-- claim and is not cleared on release, so it is evidence rather than state.

ALTER TABLE "SendWorkItem"
  ADD CONSTRAINT "SendWorkItem_lease_consistent"
    CHECK (
      ("state" = 'CLAIMED' AND "claimedBy" IS NOT NULL AND "leaseExpiresAt" IS NOT NULL)
      OR ("state" <> 'CLAIMED' AND "claimedBy" IS NULL AND "leaseExpiresAt" IS NULL)
    );

-- ── Outcome consistency ────────────────────────────────────────────────────
-- An uncertain send is the one outcome that must never be resolved by guessing,
-- and `uncertainAt` is how the reconciliation queue finds it. The two are
-- written together or not at all.

ALTER TABLE "EmailLog"
  ADD CONSTRAINT "EmailLog_uncertain_consistent"
    CHECK (("outcome" = 'UNCERTAIN') = ("uncertainAt" IS NOT NULL));

-- A step recorded as SENT must say when. Without this a completed sequence can
-- carry a step with no accepted-at time, and the next step's due date is
-- computed from that time.
ALTER TABLE "BatchRecipientStep"
  ADD CONSTRAINT "BatchRecipientStep_sent_has_time"
    CHECK ("state" <> 'SENT' OR "sentAt" IS NOT NULL);

-- ── Approval version consistency ───────────────────────────────────────────
-- A work item refuses to send when its approvalVersion differs from the
-- batch's. That comparison is only meaningful if an approved batch really does
-- carry the record of who approved it and what they approved.

ALTER TABLE "OutreachBatch"
  ADD CONSTRAINT "OutreachBatch_approvalVersion_nonnegative" CHECK ("approvalVersion" >= 0),
  ADD CONSTRAINT "OutreachBatch_approval_paired"
    CHECK (("approvedAt" IS NULL) = ("approvedById" IS NULL)),
  ADD CONSTRAINT "OutreachBatch_approved_has_snapshot"
    CHECK (
      "approvalVersion" = 0
      OR ("approvedAt" IS NOT NULL AND "approvedSnapshot" IS NOT NULL)
    );

ALTER TABLE "SendWorkItem"
  ADD CONSTRAINT "SendWorkItem_approvalVersion_nonnegative"
    CHECK ("approvalVersion" IS NULL OR "approvalVersion" >= 0);

ALTER TABLE "BatchApproval"
  ADD CONSTRAINT "BatchApproval_version_positive" CHECK ("version" >= 1);

-- The campaign path mirrors the batch path: being ACTIVE is not consent to
-- send, and an approval with no snapshot cannot be checked for staleness.
ALTER TABLE "Campaign"
  ADD CONSTRAINT "Campaign_approval_paired"
    CHECK (("approvedAt" IS NULL) = ("approvedById" IS NULL)),
  ADD CONSTRAINT "Campaign_approved_has_snapshot"
    CHECK ("approvedAt" IS NULL OR "approvedSnapshot" IS NOT NULL);

-- ── Import-confirmation idempotency ────────────────────────────────────────
-- Confirmation is claimed with `WHERE confirmedAt IS NULL`, so only one caller
-- may import. This states the other half of that rule: rows can only be
-- reported as imported by a confirmation that actually happened.

ALTER TABLE "LeadImportPreview"
  ADD CONSTRAINT "LeadImportPreview_importedCount_nonnegative" CHECK ("importedCount" >= 0),
  ADD CONSTRAINT "LeadImportPreview_imported_requires_confirmation"
    CHECK ("confirmedAt" IS NOT NULL OR "importedCount" = 0);

-- ── Notification read state ────────────────────────────────────────────────

ALTER TABLE "Notification"
  ADD CONSTRAINT "Notification_read_consistent"
    CHECK (("read" = true) = ("readAt" IS NOT NULL));

-- ── Tenant-key hygiene ─────────────────────────────────────────────────────
-- `normalizedEmail` is the column the per-owner unique index is built on. It
-- has no default precisely so that an empty string cannot collide across rows,
-- and this makes that impossible rather than merely unlikely.
--
-- Lower-casing is NOT asserted here. `normalizeLeadEmail` lowercases in
-- JavaScript, and JS `toLowerCase` and Postgres `lower()` can disagree on some
-- non-ASCII characters; a CHECK that rejected a legitimate address would be
-- worse than the invariant is worth. Lower-casing stays application-enforced.

ALTER TABLE "Lead"
  ADD CONSTRAINT "Lead_normalizedEmail_present"
    CHECK (length("normalizedEmail") > 0 AND "normalizedEmail" = btrim("normalizedEmail"));

-- The workspace-local day key is the quota bucket. A malformed key silently
-- creates a second bucket for the same day and doubles the allowance.
ALTER TABLE "SenderDayUsage"
  ADD CONSTRAINT "SenderDayUsage_day_format"
    CHECK ("day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$');

-- The daily threshold resets at local midnight in this zone. An empty zone
-- would fall back to UTC silently.
ALTER TABLE "Workspace"
  ADD CONSTRAINT "Workspace_timezone_present" CHECK (length(btrim("timezone")) > 0);

ALTER TABLE "Workspace"
  ADD CONSTRAINT "Workspace_slug_present" CHECK (length(btrim("slug")) > 0);

-- ── Session generation ─────────────────────────────────────────────────────
-- Credential revocation compares the version in a token against this column.
-- It only ever increases; a negative value would mean it had been rewritten
-- rather than incremented.

ALTER TABLE "User"
  ADD CONSTRAINT "User_sessionVersion_nonnegative" CHECK ("sessionVersion" >= 0);

-- Brand identity and nullable composite-pointer mirrors.
ALTER TABLE "Brand"
  ADD CONSTRAINT "Brand_name_trimmed_present" CHECK (length("name") > 0 AND "name" = btrim("name")),
  ADD CONSTRAINT "Brand_slug_normalized" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE "Campaign"
  ADD CONSTRAINT "Campaign_sender_brand_consistent" CHECK (
    ("senderAccountId" IS NULL AND "senderBrandId" IS NULL) OR
    ("senderAccountId" IS NOT NULL AND "senderBrandId" IS NOT NULL AND "senderBrandId" = "brandId")),
  ADD CONSTRAINT "Campaign_template_brand_consistent" CHECK (
    ("templateId" IS NULL AND "templateBrandId" IS NULL) OR
    ("templateId" IS NOT NULL AND "templateBrandId" IS NOT NULL AND "templateBrandId" = "brandId"));
ALTER TABLE "OutreachBatch"
  ADD CONSTRAINT "OutreachBatch_sender_brand_consistent" CHECK (
    ("senderAccountId" IS NULL AND "senderBrandId" IS NULL) OR
    ("senderAccountId" IS NOT NULL AND "senderBrandId" IS NOT NULL AND "senderBrandId" = "brandId"));
