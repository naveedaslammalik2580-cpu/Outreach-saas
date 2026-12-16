-- Refresh-token reuse detection: token families with tombstones.
--
-- Each sign-in starts a family (familyId); every rotation keeps the family,
-- increments generation, and marks the consumed row revokedAt instead of
-- deleting it. Presenting a consumed token again outside a short race grace
-- window is then recognisable as reuse, and the app revokes the whole family
-- and bumps User.sessionVersion.
--
-- Existing rows keep familyId NULL / generation 0 / revokedAt NULL: they are
-- still valid, start a family at their next rotation, and reuse of one
-- revokes by user until they expire (7 days). No backfill, no sign-out.
--
-- No new table, so no grants/RLS changes: the runtime role's grants on
-- "RefreshToken" are table-level and cover the new columns, and the existing
-- RLS policy is row-level and unchanged. Apply before/with the accompanying
-- code; the new code selects these columns on every refresh, so running it
-- against the old schema would fail every refresh.

ALTER TABLE "RefreshToken" ADD COLUMN "familyId" TEXT;
ALTER TABLE "RefreshToken" ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "RefreshToken" ADD COLUMN "revokedAt" TIMESTAMP(3);

CREATE INDEX "RefreshToken_familyId_idx" ON "RefreshToken"("familyId");
