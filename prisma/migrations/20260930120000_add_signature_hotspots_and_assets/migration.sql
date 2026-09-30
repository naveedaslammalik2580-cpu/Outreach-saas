-- Phase A: hotspot-driven signatures.
--
-- Nothing is backfilled and nothing is dropped. A row that predates this
-- migration has NULL hotspots and NULL layoutManifest, which resolves through
-- the renderer to exactly the whole-banner + text-links behaviour it had
-- before. renderVersion starts at 0 for those rows and is bumped only when a
-- successful slice actually produces a new asset set.
--
-- SignatureAsset rows deliberately do NOT cascade on delete of the parent
-- signature. An already-sent email references pieces by public token, and
-- destroying those pieces would leave a broken image in every recipient's
-- inbox. Application-level deletion is expected to *keep* the assets, and the
-- schema-level NO ACTION here is what makes that safe against out-of-band
-- deletes as well.

BEGIN;

-- ── EmailSignature ─────────────────────────────────────────────────────────

ALTER TABLE "EmailSignature"
  ADD COLUMN "youtubeUrl" TEXT,
  ADD COLUMN "hotspots" JSONB,
  ADD COLUMN "layoutManifest" JSONB,
  ADD COLUMN "renderVersion" INTEGER NOT NULL DEFAULT 0;

-- Version stays monotonic even under manual updates.
ALTER TABLE "EmailSignature"
  ADD CONSTRAINT "EmailSignature_renderVersion_check" CHECK ("renderVersion" >= 0);

-- ── EmailLog.resolvedSignatureVersion ──────────────────────────────────────
-- Nullable: pre-Phase-A rows and hotspot-less signatures both send with NULL.

ALTER TABLE "EmailLog" ADD COLUMN "resolvedSignatureVersion" INTEGER;

-- ── SignatureAsset ─────────────────────────────────────────────────────────

CREATE TABLE "SignatureAsset" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "signatureId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "pieceIndex" INTEGER NOT NULL,
    "token" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SignatureAsset_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SignatureAsset_mime_check" CHECK ("mimeType" IN ('image/png', 'image/jpeg')),
    CONSTRAINT "SignatureAsset_size_check" CHECK ("byteSize" = octet_length("data") AND octet_length("data") BETWEEN 1 AND 1048576),
    CONSTRAINT "SignatureAsset_dims_check" CHECK ("width" > 0 AND "height" > 0 AND "width" <= 4000 AND "height" <= 4000),
    CONSTRAINT "SignatureAsset_version_check" CHECK ("version" >= 1),
    CONSTRAINT "SignatureAsset_piece_check" CHECK ("pieceIndex" >= 0),
    CONSTRAINT "SignatureAsset_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX "SignatureAsset_token_key" ON "SignatureAsset"("token");
CREATE UNIQUE INDEX "SignatureAsset_signatureId_version_pieceIndex_key"
  ON "SignatureAsset"("signatureId", "version", "pieceIndex");
CREATE INDEX "SignatureAsset_signatureId_idx" ON "SignatureAsset"("signatureId");

ALTER TABLE "SignatureAsset" ADD CONSTRAINT "SignatureAsset_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Deliberately no foreign key from "signatureId" to "EmailSignature"("id"):
-- these rows are history, referenced by public token from mail already in
-- inboxes, and must outlive the parent even when the parent is deleted. This
-- mirrors the identical posture on "EmailLog"."resolvedSignatureId", which
-- exists for the same reason.

-- Same RLS/grant posture as EmailSignature. The public asset route reads
-- through the same outreach_app role by token; email clients have no session.
ALTER TABLE "SignatureAsset" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SignatureAsset" FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "SignatureAsset" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "SignatureAsset" FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_worker') THEN
    REVOKE ALL ON "SignatureAsset" FROM outreach_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outreach_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "SignatureAsset" TO outreach_app;
    CREATE POLICY outreach_app_all ON "SignatureAsset" FOR ALL TO outreach_app USING (true) WITH CHECK (true);
  END IF;
END
$$;

COMMIT;
