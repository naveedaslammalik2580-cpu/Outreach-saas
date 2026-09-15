-- Profile photo for the avatar in the top bar, stored as a validated
-- data:image/png|jpeg;base64 URL (resized to 256x256 before upload).
-- Additive and nullable: existing users keep initials until they upload one.
-- No grant needed: runtime roles hold table-level privileges on "User".

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "avatarUrl" TEXT;
