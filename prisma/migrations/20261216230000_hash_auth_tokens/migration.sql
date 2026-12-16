-- Auth tokens are now stored as SHA-256 hashes (same columns, no schema
-- change). Existing rows hold PLAINTEXT tokens, which the new code will
-- never match — purge them so no live plaintext credential remains.
-- Effect: everyone is signed out (refresh tokens deleted), outstanding
-- password-reset and email-verification links stop working and must be
-- re-requested. Apply before/with the accompanying code; do not run old
-- code against this state expecting old sessions to survive.
-- No new table, so no grants/RLS changes are needed.

DELETE FROM "RefreshToken";

UPDATE "User"
SET "resetToken" = NULL, "resetTokenExpiry" = NULL
WHERE "resetToken" IS NOT NULL;

UPDATE "User"
SET "verifyToken" = NULL, "verifyTokenExpiry" = NULL
WHERE "verifyToken" IS NOT NULL;
