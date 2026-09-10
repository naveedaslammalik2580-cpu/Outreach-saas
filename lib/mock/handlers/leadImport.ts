/**
 * XLSX lead-import routes.
 *
 * The workbook itself is parsed in the browser; these routes receive already
 * normalized rows. Their job is the part only the server can know:
 *
 *   - which emails the target user already owns (the duplicate key is
 *     workspaceId + ownerId + normalizedEmail);
 *   - which emails other users in the workspace own (an admin-only, entirely
 *     non-blocking warning that never reveals whose lead it is);
 *   - creating the leads, and the review batch that follows.
 *
 * No email is created or sent during an import.
 */
import type { ImportRow, ImportSummary } from '@/lib/workflow/types'
import { assertRowLimit, parseWorkbook, WorkbookError } from '@/lib/xlsx/parseWorkbook'
import { buildInitialMapping, buildRows, type ColumnMapping } from '@/lib/xlsx/buildRows'
import { getCurrentUser, getDb, isAdmin, nextId, nowIso } from '../store'
import { mockBrandAccess, mockMemberBrandAccess } from '../brandScope'
import { notify, notifyOwnerAndAdmins } from './notify'
import {
  asRecord,
  fail,
  type MockResult,
  ok,
  resolveTargetUser,
  str,
  unauthorized,
} from './shared'

/** Emails already owned by one user, normalized for comparison. */
function ownedEmails(userId: string, brandId: string): Set<string> {
  return new Set(
    getDb()
      .leads.filter((l) => l.ownerId === userId && l.brandId === brandId)
      .map((l) => l.email.trim().toLowerCase()),
  )
}

/** Emails owned by anyone *except* the target user, in this workspace. */
function otherUsersEmails(userId: string, brandId: string): Set<string> {
  return new Set(
    getDb()
      .leads.filter((l) => l.ownerId !== userId && l.brandId === brandId)
      .map((l) => l.email.trim().toLowerCase()),
  )
}

export function handleLeadImport(
  method: string,
  path: string,
  body: unknown,
): MockResult | null {
  const db = getDb()
  const rec = asRecord(body)
  const me = getCurrentUser()
  if (!me) return unauthorized()

  /**
   * Emails the importer needs in order to classify rows before confirming.
   * Returns only booleans-by-address for the target user plus a bare set of
   * "someone else owns this" addresses — never another user's lead record.
   */
  if (path === '/api/leads/import/context' && method === 'POST') {
    const target = resolveTargetUser(str(rec, 'targetUserId'), db.users.map((u) => u.id))
    if ('error' in target) return target.error

    // Two checks, both required: the caller must be able to work in the brand,
    // and so must the member the import is being arranged for. 404 for either,
    // so an unassigned brand cannot be told apart from one that never existed.
    const brandId = str(rec, 'brandId')
    if (!brandId || !mockBrandAccess(brandId, true)) return fail('Brand not found', 404)
    if (!mockMemberBrandAccess(target.userId, brandId)) return fail('Brand not found', 404)

    return ok({
      targetUserId: target.userId,
      ownedEmails: [...ownedEmails(target.userId, brandId)],
      // Admins arrange the import, so only they receive the cross-user hint.
      otherUserEmails: isAdmin() ? [...otherUsersEmails(target.userId, brandId)] : [],
    })
  }

  // Retired here too, so mock mode cannot be used to exercise a bypass the
  // real server no longer offers.
  if (path === '/api/leads/import' && method === 'POST') {
    return fail(
      'Bulk import by parsed rows is no longer accepted. Upload the workbook to ' +
        '/api/leads/import/preview and confirm it at /api/leads/import/confirm.',
      410,
    )
  }

  /**
   * Creates the leads for a stored preview.
   *
   * Idempotent, owner-scoped, and re-checks duplicates against the store as it
   * stands now rather than trusting the preview's earlier verdict.
   */
  if (path === '/api/leads/import/confirm' && method === 'POST') {
    const previewId = str(rec, 'previewId')
    if (!previewId) return fail('previewId is required.', 400)

    const preview = db.importPreviews.find((x) => x.id === previewId)
    // Somebody else's preview is reported as missing, not forbidden.
    if (!preview || preview.createdById !== me.id || !preview.brandId || !mockBrandAccess(preview.brandId, true) || !mockMemberBrandAccess(preview.targetOwnerId, preview.brandId)) return fail('Import preview not found.', 404)

    if (preview.confirmedAt) {
      return ok({
        ...preview.summary,
        imported: preview.importedCount,
        importId: preview.id,
        targetUserId: preview.targetOwnerId,
      })
    }
    if (new Date(preview.expiresAt).getTime() < Date.now()) {
      return fail('This import preview has expired. Upload the workbook again.', 410)
    }

    const owned = ownedEmails(preview.targetOwnerId, preview.brandId)
    const seen = new Set<string>()
    let imported = 0
    let skipped = 0

    for (const row of preview.rows as ImportRow[]) {
      if (row.errors.length > 0) continue
      const email = row.email.trim().toLowerCase()
      if (!email || seen.has(email) || owned.has(email)) {
        skipped += 1
        continue
      }
      seen.add(email)
      const now = nowIso()
      db.leads.unshift({
        brandId: preview.brandId,
        id: nextId('lead'),
        firstName: row.firstName || '',
        lastName: row.lastName || '',
        email,
        company: row.company || '',
        phone: row.phone || null,
        linkedinUrl: row.linkedinUrl || null,
        notes: row.notes || null,
        stage: 'NEW',
        unsubscribed: false,
        repliedAt: null,
        replyHandled: false,
        country: null,
        subscribers: null,
        channelUrl: null,
        ownerId: preview.targetOwnerId,
        workspaceId: me.workspaceId,
        createdAt: now,
        updatedAt: now,
      })
      owned.add(email)
      imported += 1
    }

    preview.confirmedAt = nowIso()
    preview.importedCount = imported

    const summary: ImportSummary = {
      ...preview.summary,
      imported,
      skipped: preview.summary.invalid + skipped,
    }

    const ownerName = db.users.find((u) => u.id === preview.targetOwnerId)?.name ?? 'a member'
    db.activity.unshift({
      brandId: preview.brandId,
      id: nextId('act'),
      action: 'LEAD_IMPORTED',
      description: `Imported ${imported} lead(s) from an Excel workbook for ${ownerName}`,
      createdAt: nowIso(),
      userId: me.id,
      user: { name: me.name },
    })

    notifyOwnerAndAdmins({
      brandId: preview.brandId,
      userId: preview.targetOwnerId,
      type: 'IMPORT_COMPLETED',
      title: 'Import completed',
      message: `${imported} lead${imported === 1 ? '' : 's'} imported from your workbook.`,
      adminMessage: `${imported} lead${imported === 1 ? '' : 's'} imported for ${ownerName}.`,
      href: '/leads',
      dedupeKey: `import:${preview.id}`,
    })

    const rejected = summary.invalid + skipped
    if (rejected > 0) {
      notify({
        brandId: preview.brandId,
        userId: preview.targetOwnerId,
        type: 'IMPORT_ROWS_REJECTED',
        title: `${rejected} row${rejected === 1 ? '' : 's'} were not imported`,
        message: 'Some rows were invalid or already owned by this user.',
        href: '/leads',
        dedupeKey: `import-rejected:${preview.id}`,
      })
    }

    return ok({ ...summary, importId: preview.id, targetUserId: preview.targetOwnerId })
  }

  return null
}

/**
 * Workbook upload — the one mock route that is genuinely asynchronous.
 *
 * Kept out of the synchronous router so every other route (and the existing
 * test suite) stays synchronous. `mockFetch` tries this first.
 */
export async function handleLeadImportUpload(
  method: string,
  path: string,
  body: unknown,
): Promise<MockResult | null> {
  if (path !== '/api/leads/import/preview' || method !== 'POST') return null

  const db = getDb()
  const me = getCurrentUser()
  if (!me) return unauthorized()

  /**
   * Validates the uploaded workbook and stores a preview.
   *
   * Mock mode parses the same bytes with the same bounded reader the server
   * uses, so the preview a developer sees is produced the same way rather than
   * echoing whatever the browser computed.
   */
    const form = body instanceof FormData ? body : null
    if (!form) return fail('Upload the workbook as multipart/form-data.', 400)

    const file = form.get('file')
    if (!(file instanceof File)) return fail('A workbook file is required.', 400)

    const target = resolveTargetUser(
      (form.get('targetUserId') as string) || undefined,
      db.users.map((u) => u.id),
    )
    if ('error' in target) return target.error

    // The brand is stored on the preview and read back from there at
    // confirmation, exactly as the real route does it, so a confirmation
    // cannot redirect the import into a different brand.
    const brandId = form.get('brandId')
    if (typeof brandId !== 'string' || !mockBrandAccess(brandId, true)) {
      return fail('Brand not found', 404)
    }
    if (!mockMemberBrandAccess(target.userId, brandId)) return fail('Brand not found', 404)

    let sheets
    try {
      sheets = await parseWorkbook(file)
    } catch (error) {
      return fail(
        error instanceof WorkbookError ? error.message : 'That workbook could not be read.',
        422,
      )
    }

    const requested = (form.get('worksheet') as string) || undefined
    const sheet = requested ? sheets.find((x) => x.name === requested) : sheets[0]
    if (!sheet) return fail('The selected worksheet was not found in this workbook.', 422)

    try {
      assertRowLimit(sheet)
    } catch (error) {
      return fail(error instanceof WorkbookError ? error.message : 'Too many rows.', 422)
    }

    let mapping: ColumnMapping | undefined
    const rawMapping = form.get('mapping')
    if (typeof rawMapping === 'string' && rawMapping.trim()) {
      try {
        const parsed: unknown = JSON.parse(rawMapping)
        if (Array.isArray(parsed)) mapping = parsed as ColumnMapping
      } catch {
        return fail('mapping must be a JSON array of column assignments.', 400)
      }
    }
    // A client-proposed mapping is checked against the real headers, never
    // accepted as given.
    const effective =
      mapping && mapping.length === sheet.headers.length
        ? mapping
        : buildInitialMapping(sheet.headers)
    if (!effective.includes('email')) {
      return fail('Map one column to Email before importing.', 422)
    }

    const built = buildRows({
      sheet,
      mapping: effective,
      existingOwnerEmails: ownedEmails(target.userId, brandId),
      otherUserEmails: isAdmin() ? otherUsersEmails(target.userId, brandId) : new Set<string>(),
    })

    if (!mockBrandAccess(brandId, true)) return fail('Brand not found', 404)
    const preview = {
      brandId,
      id: nextId('imp'),
      createdById: me.id,
      targetOwnerId: target.userId,
      fileName: file.name,
      worksheetName: sheet.name,
      rows: built.rows,
      summary: built.summary,
      confirmedAt: null as string | null,
      importedCount: 0,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    }
    db.importPreviews.unshift(preview)

    return ok(
      {
        previewId: preview.id,
        worksheetName: sheet.name,
        worksheets: sheets.map((x) => x.name),
        headers: sheet.headers,
        mapping: effective,
        rows: built.rows,
        summary: built.summary,
        expiresAt: preview.expiresAt,
      },
      201,
    )
}
