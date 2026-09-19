-- Phase 2b: signatures move from templates to the brand and sender level.
--
-- Nothing is backfilled and nothing is dropped. Every existing brand and
-- sender starts with no selection, which resolves to "no signature" — the same
-- behaviour they have today. EmailTemplate."signatureMode"/"signatureId" stay
-- in place, deprecated but intact, so existing rows and older API clients keep
-- working; they are simply no longer read when sending.
BEGIN;

-- ── Brand.defaultSignatureId ────────────────────────────────────────────────
-- The composite key carries the brand's own id, so a brand can only point at a
-- signature that already belongs to it. NO ACTION: a signature still named as a
-- brand default must be cleared before it can be deleted.
ALTER TABLE "Brand" ADD COLUMN "defaultSignatureId" TEXT;

ALTER TABLE "Brand" ADD CONSTRAINT "Brand_defaultSignatureId_id_workspaceId_fkey"
  FOREIGN KEY ("defaultSignatureId", "id", "workspaceId")
  REFERENCES "EmailSignature"("id", "brandId", "workspaceId")
  ON DELETE NO ACTION ON UPDATE NO ACTION;

CREATE INDEX "Brand_defaultSignatureId_idx" ON "Brand"("defaultSignatureId");

-- ── SenderAccount.signatureId ───────────────────────────────────────────────
-- Overrides the brand default for this one account. Null is the normal state
-- and means "follow the brand", so changing the brand default moves every
-- sender that has not explicitly opted out.
ALTER TABLE "SenderAccount" ADD COLUMN "signatureId" TEXT;

ALTER TABLE "SenderAccount" ADD CONSTRAINT "SenderAccount_signatureId_brandId_workspaceId_fkey"
  FOREIGN KEY ("signatureId", "brandId", "workspaceId")
  REFERENCES "EmailSignature"("id", "brandId", "workspaceId")
  ON DELETE NO ACTION ON UPDATE NO ACTION;

CREATE INDEX "SenderAccount_signatureId_brandId_workspaceId_idx"
  ON "SenderAccount"("signatureId", "brandId", "workspaceId");

-- ── EmailLog.resolvedSignatureId ────────────────────────────────────────────
-- Which signature the message actually went out under, frozen at send time.
-- Deliberately NOT a foreign key: a log is a historical record and must outlive
-- the signature it names. A FK would either block that deletion or null the
-- column and destroy the fact it exists to preserve.
ALTER TABLE "EmailLog" ADD COLUMN "resolvedSignatureId" TEXT;

CREATE INDEX "EmailLog_resolvedSignatureId_idx" ON "EmailLog"("resolvedSignatureId");

COMMIT;
