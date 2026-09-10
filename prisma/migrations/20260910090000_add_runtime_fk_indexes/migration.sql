-- ═══════════════════════════════════════════════════════════════════════════
-- Forward migration — referential-action indexes, and one redundant index out
-- ═══════════════════════════════════════════════════════════════════════════
--
-- The baseline (20260909120000) has been applied and is immutable. This is a
-- separate forward migration; it creates and drops indexes only. No table is
-- rewritten, no column changes type, no row is read or written, and nothing
-- here is destructive to data.
--
-- ── Why these five, and not the other five ────────────────────────────────
--
-- Phase 7 verification listed ten foreign keys with no index whose leading
-- column matches the key. Every one was traced through the application first:
-- **none of these columns is used as a query filter anywhere**. The only
-- consumer is the referential action itself — the scan Postgres runs on the
-- child table when a parent row is deleted.
--
-- So the question for each was: how big does the child table get, and is the
-- parent deletion actually reachable?
--
--   SendWorkItem.leadId       CASCADE from Lead. `DELETE /api/leads/[id]` is
--                             an exposed route, and SendWorkItem is the work
--                             queue. Reachable and unbounded — the clearest
--                             case, and the one Phase 7 singled out.
--
--   EmailLog.actingUserId     SET NULL from User, over the largest table in
--                             the schema. `countUserHistory` refuses to delete
--                             a member with history but counts `sentById`, not
--                             `actingUserId` — so an admin who only ever sent
--                             on someone else's behalf is still deletable.
--
--   SenderDayUsage.userId     CASCADE from User. One row per user × sender ×
--                             day, so it grows without bound, and the deletion
--                             guard does not count it. The unique key starts
--                             with `workspaceId` and cannot serve a user-first
--                             lookup.
--
--   OutreachBatch.createdById CASCADE from User. `ownerId` is indexed and
--                             counted by the guard; `createdById` is neither.
--
--   LeadReply.recordedByUserId SET NULL from User. Mostly NULL, but the table
--                             grows with every reply and the guard misses it.
--
-- The pattern in the last four is deliberate: they are exactly the User-parent
-- foreign keys that `countUserHistory` does not cover, which is what leaves
-- their deletion path reachable.
--
-- Deliberately NOT indexed, with the reasoning recorded so it is not
-- re-litigated from an empty database:
--
--   User.defaultSenderAccountId          The child table is bounded by team
--                                        size. Scanning a few dozen rows costs
--                                        less than maintaining an index.
--   LeadImportPreview.createdById        Self-purging via purgeExpiredPreviews
--                                        and already carries
--                                        (workspaceId, createdById) for its
--                                        real query.
--   Campaign.senderBrandId               Nullable mirror columns under
--   Campaign.templateBrandId             NO ACTION. Only scanned during a hard
--   OutreachBatch.senderBrandId          DELETE of a Brand, which deleteBrand
--                                        already refuses unless the brand is
--                                        completely empty. Three indexes
--                                        maintained on every campaign and batch
--                                        write, to speed up a rare admin
--                                        operation, is a poor trade.
--
-- Each index below matches its foreign key's column list exactly, so the
-- referential check uses it directly; the leading column still serves any
-- single-column lookup.
--
-- Plain CREATE INDEX, not CONCURRENTLY: Prisma runs a migration inside a
-- transaction, where CONCURRENTLY is not permitted. The tables are empty at
-- the time of this migration. Against a large live table a future index should
-- be added CONCURRENTLY, outside migration authority.

-- ── Redundant index removed ────────────────────────────────────────────────
--
-- "EmailUsage_provider_periodKey_idx" duplicated
-- "EmailUsage_provider_periodKey_key". The catalog showed the two identical in
-- every respect that affects planning — same access method, same column order,
-- same operator classes (text_ops, text_ops), no predicate, no included
-- columns — differing only in uniqueness. A unique btree offers every access
-- path a non-unique btree on the same columns offers, so the duplicate only
-- cost a second write per insert and update.
--
-- The UNIQUE index is retained: it enforces one usage row per provider per
-- period and is the access path for both consumers, `findUnique` and `upsert`
-- in lib/email/sendEmail.ts. Only the redundant non-constraint index is
-- dropped.
DROP INDEX "EmailUsage_provider_periodKey_idx";

-- ── Referential-action indexes ─────────────────────────────────────────────
-- CreateIndex
CREATE INDEX "EmailLog_actingUserId_idx" ON "EmailLog"("actingUserId");

-- CreateIndex
CREATE INDEX "LeadReply_recordedByUserId_idx" ON "LeadReply"("recordedByUserId");

-- CreateIndex
CREATE INDEX "OutreachBatch_createdById_workspaceId_idx" ON "OutreachBatch"("createdById", "workspaceId");

-- CreateIndex
CREATE INDEX "SendWorkItem_leadId_brandId_idx" ON "SendWorkItem"("leadId", "brandId");

-- CreateIndex
CREATE INDEX "SenderDayUsage_userId_workspaceId_idx" ON "SenderDayUsage"("userId", "workspaceId");
