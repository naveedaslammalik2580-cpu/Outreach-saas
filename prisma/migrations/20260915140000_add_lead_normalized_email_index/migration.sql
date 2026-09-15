-- Address → workspaces lookup across tenants (bounce/complaint webhooks and the
-- unmatched-reply review queue). The existing ("workspaceId", "normalizedEmail")
-- index cannot serve a lookup that does not yet know the workspace, and the
-- previous case-insensitive match on "email" could use no index at all.
--
-- Additive. A plain CREATE INDEX briefly blocks writes to "Lead" while it
-- builds; at the current table size that is negligible.

-- CreateIndex
CREATE INDEX "Lead_normalizedEmail_idx" ON "Lead"("normalizedEmail");
