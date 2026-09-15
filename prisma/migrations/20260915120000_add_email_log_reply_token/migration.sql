-- Per-message reply token, carried in the Reply-To as replies+<token>@domain.
-- Both sending providers replace the Message-ID we set, so the Reply-To address
-- is the reply-matching key. Additive: nullable, existing rows keep NULL, and
-- Postgres allows many NULLs under the unique index.
--
-- No grant is needed: runtime roles hold table-level privileges on "EmailLog",
-- which cover new columns.

-- AlterTable
ALTER TABLE "EmailLog" ADD COLUMN     "replyToken" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "EmailLog_replyToken_key" ON "EmailLog"("replyToken");
