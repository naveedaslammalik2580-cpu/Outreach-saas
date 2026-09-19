BEGIN;

CREATE TABLE "EmailSignature" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "bannerImageUrl" TEXT NOT NULL,
    "bannerAltText" TEXT NOT NULL DEFAULT '',
    "bannerLink" TEXT,
    "websiteUrl" TEXT,
    "linkedinUrl" TEXT,
    "facebookUrl" TEXT,
    "instagramUrl" TEXT,
    "xUrl" TEXT,
    "showSocialLinks" BOOLEAN NOT NULL DEFAULT true,
    "isBrandDefault" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "bannerToken" TEXT NOT NULL,
    "bannerMimeType" TEXT NOT NULL,
    "bannerImageData" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EmailSignature_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EmailSignature_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 120),
    CONSTRAINT "EmailSignature_banner_size_check" CHECK (octet_length("bannerImageData") BETWEEN 1 AND 2097152),
    CONSTRAINT "EmailSignature_banner_type_check" CHECK ("bannerMimeType" IN ('image/png', 'image/jpeg', 'image/webp'))
);

CREATE UNIQUE INDEX "EmailSignature_bannerToken_key" ON "EmailSignature"("bannerToken");
CREATE INDEX "EmailSignature_workspaceId_brandId_idx" ON "EmailSignature"("workspaceId", "brandId");
CREATE INDEX "EmailSignature_brandId_isActive_idx" ON "EmailSignature"("brandId", "isActive");
-- Enforce the invariant even for callers outside the application transaction.
CREATE UNIQUE INDEX "EmailSignature_one_default_per_brand" ON "EmailSignature"("brandId") WHERE "isBrandDefault" = true;

ALTER TABLE "EmailSignature" ADD CONSTRAINT "EmailSignature_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EmailSignature" ADD CONSTRAINT "EmailSignature_brandId_workspaceId_fkey"
  FOREIGN KEY ("brandId", "workspaceId") REFERENCES "Brand"("id", "workspaceId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- Same explicit runtime grant and RLS posture as existing application tables.
-- No browser role or background worker needs access to signatures in Phase 1.
ALTER TABLE "EmailSignature" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "EmailSignature" FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "EmailSignature" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "EmailSignature" FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_worker') THEN
    REVOKE ALL ON "EmailSignature" FROM outreach_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "EmailSignature" TO outreach_app;
    CREATE POLICY outreach_app_all ON "EmailSignature" FOR ALL TO outreach_app USING (true) WITH CHECK (true);
  END IF;
END
$$;

COMMIT;
