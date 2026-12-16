# Email Signatures — Phase 1

Implemented on 2026-09-19. This phase contains signature management only.

## 1. Files changed

| File | Change |
| --- | --- |
| `prisma/schema.prisma` | EmailSignature and Workspace/Brand relations |
| `prisma/migrations/20260919120000_add_email_signatures/migration.sql` | Table, constraints, indexes, RLS and runtime grants |
| `lib/signatures/validation.ts` | Shared field validation, upload limits, types and local preview URL |
| `lib/server/signatureUpload.ts` | Bounded multipart parsing and image byte/type validation |
| `lib/server/signatures.ts` | Authorized list/create/update/delete and transactional defaults |
| `app/api/signatures/route.ts` | Authenticated list and create endpoints |
| `app/api/signatures/[id]/route.ts` | Authenticated edit and delete endpoints |
| `app/api/signature-banners/[token]/route.ts` | Public image-only endpoint |
| `app/signatures/page.tsx` | Management list, create/edit form, preview and delete confirmation |
| `components/layout/Sidebar.tsx` | Email Signatures navigation entry beside Templates |
| `middleware.ts` | Protect `/signatures` page routes |
| `tests/unit/helpers/fake-prisma.ts` | Signature model for the existing test harness |
| `tests/unit/email-signatures.test.ts` | Validation, isolation, defaults, rollback and image lifecycle tests |
| `tests/db/email-signatures.test.ts` | Real PostgreSQL isolation, concurrent defaults, constraints, grants and image route checks |
| `scripts/manual/verify-signature-ui.cjs` | Isolated desktop/mobile browser smoke test with fixture API responses |
| `docs/archive/EMAIL_SIGNATURES_PHASE_1.md` | Completion report and verification steps |

## 2. Database changes

Migration `20260919120000_add_email_signatures` was applied successfully through the existing migration-owner wrapper, after checking the existing database capability flag. No safety flags were enabled or changed in `.env`.

The model uses UUID strings, `createdAt`, `updatedAt`, workspace cascade behavior and a composite `(brandId, workspaceId)` foreign key following the root schema. The brand relation uses `NoAction`, like templates. No `templateId`, `providerId`, or sender association was added.

A partial unique index allows at most one default signature per brand. All signature writes lock the brand row; replacing a default clears the old default and saves the new one in one transaction. A failed save rolls the change back. An inactive signature may retain its default marker; these flags are independent and no sending behavior consumes either in Phase 1. Removing the default marker or deleting the default leaves no default until another is chosen.

RLS is enabled, with explicit CRUD grants/policy for `outreach_app`. PUBLIC, Supabase browser roles and `outreach_worker` have no table access. Tenant authorization remains in the application's trusted server routes, matching the existing runtime architecture.

## 3. Routes

| Route | Methods | Access |
| --- | --- | --- |
| `/signatures` | Page | Signed-in users |
| `/api/signatures?brandId=...` | GET | Accessible brands in the actor's workspace |
| `/api/signatures` | POST multipart | Active, authorized brand |
| `/api/signatures/[id]` | PATCH multipart | Existing signature in an active, authorized brand |
| `/api/signatures/[id]` | DELETE | Authorized brand, including archived brands |
| `/api/signature-banners/[token]` | GET | Public image bytes only, via random UUID token |

Multipart writes have one `metadata` JSON field and an optional `banner` file. A file is required on create. Omitting it on edit retains the existing image. Brand is immutable after creation. Unknown metadata fields, including client-supplied workspace, image URL, template or provider IDs, are rejected.

## 4. UI

The sidebar entry opens a responsive table/card list showing signature name, brand, banner thumbnail, Default badge, Active/Inactive status, Edit and Delete. The existing top-bar brand selector filters the list.

The modal reuses `BrandField`, `Input`, `Button`, `Modal`, `Badge`, and `ConfirmDialog`. It includes every requested field and a signature-only banner/link preview. Social links disappear when Show Social Links is off. Save validates required fields and web URL schemes. Brand selection is locked on edit. Archived signatures remain readable/deletable but cannot be edited.

Removing an image from the form is a draft change: a replacement is required before Save, and Cancel preserves the saved banner. Deletion requires confirmation and explicitly explains when the brand will lose its default.

## 5. Storage

Inspection found no configured Supabase Storage credentials, no Storage buckets, and no existing object-storage adapter. Existing profile images are database-backed. Phase 1 reuses that architecture: original banner bytes live in the signature row as `BYTEA`, with a MIME type and random public-image token. No new storage service, SDK, package, bucket or credential is needed.

PNG, JPEG and WebP are accepted up to 2 MiB. The server validates MIME type, filename extension, byte markers, basic container structure and the actual streamed request size. It does not resize, regenerate or re-encode the banner. The database also enforces size and MIME constraints.

`bannerImageUrl` stores an absolute URL under the existing `NEXT_PUBLIC_APP_URL`. The current configured application URL is HTTPS and non-loopback. UI previews request the equivalent path on the current origin so local development works before deployment. The deployed application must serve this route before its absolute URL can be used by external email clients.

Public image access is intentional: email clients cannot authenticate to the SaaS. The random token exposes only that banner's bytes, not its signature metadata, workspace, brand, or any listing. Management endpoints still require authorization. Responses use a fixed validated image MIME type, `nosniff`, restrictive CSP and `no-store`.

Replacement atomically changes the bytes and token. The old URL returns 404; deletion removes the row, bytes and public URL together. There are no detached uploads or orphaned objects. Future sending phases must decide how to retain images referenced by already-sent emails before integrating signatures into outgoing mail.

## 6. Authorization

`withActor` wraps the existing `withAuth` session-version, CSRF, rate-limit and security-header checks and resolves the actor from the database. Lists use `resolveBrandContext` and `scopedBrandIds`. Mutations use `principalBrandAccessWithin` inside the write transaction, re-reading the principal and brand grant.

Signatures are brand-shared assets: members manage signatures only in assigned brands; admins manage brands only in their own workspace. No owner-based access to existing leads/templates/campaigns was changed. Unauthorized, cross-workspace and nonexistent records produce the same 404 result for mutations; unauthorized list filters match nothing. The workspace always comes from the actor, never the form.

## 7. Validation

- Prisma schema validation and client generation: passed (Prisma 5.22.0).
- Migration application: passed.
- Full unit suite: 627 passed, zero failures, including ten signature tests and the existing provider/sending tests using fakes.
- Real database signature suite: passed. Checked three concurrent default transactions, partial uniqueness, composite brand/workspace foreign key, revoked access, archive rules, public bytes, replacement/deletion 404s, RLS and restricted grants. All test tenants and signatures were removed afterward.
- TypeScript (`node node_modules/typescript/bin/tsc --noEmit --incremental false`): passed.
- Project lint: passed without warnings/errors.
- Production build: passed; pre-existing Sentry/Handlebars warnings noted below.
- Desktop (1440 px) and mobile (390 px) browser smoke: passed. Covered create, invalid upload rejection, loaded banner thumbnails, signature preview, social-link visibility, edit, required replacement image, status, delete cancellation/confirmation and horizontal overflow. Screenshots were visually inspected.
- `git diff --check`: passed.

The browser verifier starts a separate local production server on port 3117, disables database, background jobs, outreach email and transactional email in that process, and intercepts browser API traffic with fixtures. It does not replace backend testing; the real database suite above covers backend behavior. It stops its server afterward and writes screenshots under ignored `test-results/`.

To repeat the database test only when explicitly authorized and with DATABASE_OPERATIONS_ENABLED already true:

```powershell
node node_modules/typescript/bin/tsc -p tsconfig.db.json
$env:NODE_ENV='test'
$env:BACKGROUND_JOBS_ENABLED='false'
$env:EMAIL_DELIVERY_ENABLED='false'
$env:TRANSACTIONAL_EMAIL_ENABLED='false'
node --require dotenv/config --require ./tests/unit/register-aliases.cjs --test .test-build/tests/db/email-signatures.test.js
```

To repeat the UI smoke test, first build with `NEXT_DIST_DIR=.next-signatures-build`, with database/jobs/email disabled in the build process, then run `node scripts/manual/verify-signature-ui.cjs`. Use a fresh terminal afterward rather than carrying test-only environment overrides into a normal development session.

## 8. Issues and limitations

- Existing production startup validation reports missing `RESEND_WEBHOOK_SECRET` and `INBOUND_REPLY_ADDRESS` (or its legacy alias). These were not fixed because provider configuration is outside Phase 1. The UI verifier supplies fabricated fixture values only in its isolated, non-sending process. `.env` is unchanged.
- Startup also reports the existing Resend sandbox sender configuration. No sending configuration was changed and no emails were sent.
- The existing production build reports Sentry configuration/deprecation warnings and Handlebars `require.extensions` warnings. They do not fail the build and were left outside this phase.
- No deployment was performed. Public banner URLs become available on the configured public domain when the updated application is deployed there.

## 9. Manual frontend verification

1. Start or restart the normal development app (`npm run dev`) and sign in using an existing authorized account. Open **Resources → Signatures** in the sidebar, or `/resources?tab=signatures` on your local app (`/signatures` redirects there).
2. Use the top-bar brand selector to choose **Pentium Solutions**. Only brands accessible to the signed-in account should appear.
3. Click **Add Signature**. Choose the brand if necessary, enter a name, and upload your existing PNG/JPG/WebP banner under 2 MiB. Set **Banner Alt Text** to `Pentium Solutions`.
4. Optionally enter a Whole Banner Link. Enter your chosen URL in each desired website/social field; the same `https://pentiumsolution.com` URL is allowed in every field and is not hard-coded.
5. Toggle **Show Social Links** and check the signature-only preview. Enable **Make Brand Default** and **Active**, then click **Save**.
6. Confirm the name, brand, banner thumbnail, Default badge and Active status in the list. Reload the page to confirm persistence.
7. Create a second signature for the same brand with **Make Brand Default** enabled. Verify only the second signature has the badge. A default in another authorized brand should remain unchanged.
8. Edit a signature: change links/alt text/status, replace its banner, and save. Verify the new preview. Try **Remove image**, then **Save**: the form should require a replacement. **Cancel** should retain the saved image.
9. Try an SVG/non-image upload and a file over 2 MiB; both should be rejected. Try a URL without `http://` or `https://`; it should not save.
10. Click **Delete**, then **Cancel**, and verify the signature remains. Delete again and confirm. When deleting the default, verify the brand has no default until another is selected.
11. Sign in as a member assigned to fewer brands and confirm the selector/list contains only assigned brands. Try a known unauthorized brand ID through the management API: lists must return no rows and writes must fail. An admin from a different workspace must also have no access.
12. Repeat the form/list on a narrow/mobile viewport. Check that the banner remains proportional and all buttons are reachable.
13. After an authorized deployment in a later step, open a saved `bannerImageUrl` in a signed-out/private browser to confirm it serves only the image without login. Do not send a test email in Phase 1.

## 10. Phase boundary

Resend and Brevo sending behavior is unchanged. No provider, campaign, job, sender, template UI, message assembly, email preview or Send Test implementation was changed. No real or test emails were sent, no packages were installed, no jobs were started, and no deployment or push was performed. Work stops after Phase 1.
