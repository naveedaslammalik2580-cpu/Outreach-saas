BEGIN;

CREATE TYPE "TemplateSignatureMode" AS ENUM ('NONE', 'BRAND_DEFAULT', 'SPECIFIC');

-- Existing rows and older API clients remain opt-out. The new-template UI
-- explicitly requests BRAND_DEFAULT; never backfill a current default id.
ALTER TABLE "EmailTemplate"
  ADD COLUMN "signatureMode" "TemplateSignatureMode" NOT NULL DEFAULT 'NONE',
  ADD COLUMN "signatureId" TEXT;

CREATE UNIQUE INDEX "EmailSignature_id_brandId_workspaceId_key"
  ON "EmailSignature"("id", "brandId", "workspaceId");
CREATE INDEX "EmailTemplate_signatureId_brandId_workspaceId_idx"
  ON "EmailTemplate"("signatureId", "brandId", "workspaceId");

ALTER TABLE "EmailTemplate" ADD CONSTRAINT "EmailTemplate_signature_configuration_check"
  CHECK (("signatureMode" = 'SPECIFIC' AND "signatureId" IS NOT NULL)
    OR ("signatureMode" IN ('NONE', 'BRAND_DEFAULT') AND "signatureId" IS NULL));

-- A signature cannot cross either a brand or a workspace, even through SQL.
-- References must be explicitly removed before deletion; never delete templates
-- or silently alter their selections when a shared signature is removed.
ALTER TABLE "EmailTemplate" ADD CONSTRAINT "EmailTemplate_signatureId_brandId_workspaceId_fkey"
  FOREIGN KEY ("signatureId", "brandId", "workspaceId")
  REFERENCES "EmailSignature"("id", "brandId", "workspaceId")
  ON DELETE NO ACTION ON UPDATE CASCADE;

COMMIT;
