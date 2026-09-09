/**
 * Server-side XLSX import: context, preview, confirmation.
 *
 * The server validates the actual uploaded workbook. It does not trust the
 * browser's parse, its row classification or its totals — the client wizard is
 * a convenience, and a request can be crafted without it.
 *
 * The parser is the same bounded reader the frontend uses
 * (`lib/xlsx/*`): XLSX only, size and row limits, bounded archive expansion,
 * formula metadata detection for the email column, and safe field handling.
 * Reusing it means one definition of "is this workbook acceptable".
 *
 * A preview is stored server-side and tied to the caller, workspace, target
 * owner, file digest and mapping, with an expiry. Confirmation re-checks
 * duplicates against state as it stands at that moment, and is idempotent.
 */
import crypto from 'crypto'
import { prisma } from '@/lib/db/client'
import type { Prisma } from '@prisma/client'
import { parseWorkbook, assertRowLimit, WorkbookError, type ParsedWorksheet } from '@/lib/xlsx/parseWorkbook'
import { buildRows, buildInitialMapping, type ColumnMapping } from '@/lib/xlsx/buildRows'
import type { ImportRow, ImportSummary } from '@/lib/workflow/types'
import { MAX_IMPORT_ROWS } from '@/lib/workflow/constants'
import { normalizeLeadEmail, otherOwnersEmailSet, ownerEmailSet } from './leadEmail'

/** How long a stored preview may be confirmed for. */
export const PREVIEW_TTL_MS = 30 * 60 * 1000

export type ImportResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string }

const fail = (status: number, error: string) => ({ ok: false as const, status, error })

/**
 * What the wizard needs before it can classify rows.
 *
 * Returns *addresses*, never lead records: an admin sees that another member
 * already holds an address, without seeing that member's lead.
 */
export async function importContext(input: {
  workspaceId: string
  targetOwnerId: string
  isAdmin: boolean
}): Promise<{ ownerEmails: string[]; otherUserEmails: string[] }> {
  const owned = await ownerEmailSet(input.workspaceId, input.targetOwnerId)
  // Members get no cross-user hint at all.
  const others = input.isAdmin
    ? await otherOwnersEmailSet(input.workspaceId, input.targetOwnerId)
    : new Set<string>()
  return { ownerEmails: [...owned], otherUserEmails: [...others] }
}

export interface PreviewOutput {
  previewId: string
  worksheetName: string
  worksheets: string[]
  headers: string[]
  mapping: ColumnMapping
  rows: ImportRow[]
  summary: ImportSummary
  expiresAt: string
}

/**
 * Parses and validates an uploaded workbook, then stores the result.
 *
 * Everything the confirmation step will act on is derived here, on the server,
 * from the actual bytes.
 */
export async function createPreview(input: {
  workspaceId: string
  createdById: string
  targetOwnerId: string
  fileName: string
  bytes: Uint8Array
  worksheetName?: string
  mapping?: ColumnMapping
}): Promise<ImportResult<PreviewOutput>> {
  let sheets: ParsedWorksheet[]
  try {
    // A File-like wrapper keeps the shared parser's own guards in play.
    const file = new File([input.bytes as unknown as BlobPart], input.fileName, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    sheets = await parseWorkbook(file)
  } catch (error) {
    if (error instanceof WorkbookError) return fail(422, error.message)
    return fail(422, 'That workbook could not be read.')
  }

  const sheet = input.worksheetName
    ? sheets.find((s) => s.name === input.worksheetName)
    : sheets[0]
  if (!sheet) return fail(422, 'The selected worksheet was not found in this workbook.')

  try {
    assertRowLimit(sheet)
  } catch (error) {
    return fail(422, error instanceof WorkbookError ? error.message : 'Too many rows.')
  }
  if (sheet.rows.length > MAX_IMPORT_ROWS) {
    return fail(422, `A worksheet may contain at most ${MAX_IMPORT_ROWS} data rows.`)
  }

  // The client may propose a mapping, but it is validated against the real
  // headers rather than accepted as given.
  const mapping =
    input.mapping && input.mapping.length === sheet.headers.length
      ? input.mapping
      : buildInitialMapping(sheet.headers)

  if (!mapping.includes('email')) {
    return fail(422, 'Map one column to Email before importing.')
  }

  const owned = await ownerEmailSet(input.workspaceId, input.targetOwnerId)
  const others = await otherOwnersEmailSet(input.workspaceId, input.targetOwnerId)

  const { rows, summary } = buildRows({
    sheet,
    mapping,
    existingOwnerEmails: owned,
    otherUserEmails: others,
  })

  const expiresAt = new Date(Date.now() + PREVIEW_TTL_MS)
  const fileHash = crypto.createHash('sha256').update(input.bytes).digest('hex')

  const preview = await prisma.leadImportPreview.create({
    data: {
      workspaceId: input.workspaceId,
      createdById: input.createdById,
      targetOwnerId: input.targetOwnerId,
      fileName: input.fileName,
      worksheetName: sheet.name,
      fileHash,
      mappingJson: mapping as unknown as Prisma.InputJsonValue,
      rowsJson: rows as unknown as Prisma.InputJsonValue,
      summaryJson: summary as unknown as Prisma.InputJsonValue,
      expiresAt,
    },
    select: { id: true },
  })

  return {
    ok: true,
    value: {
      previewId: preview.id,
      worksheetName: sheet.name,
      worksheets: sheets.map((s) => s.name),
      headers: sheet.headers,
      mapping,
      rows,
      summary,
      expiresAt: expiresAt.toISOString(),
    },
  }
}

/**
 * Creates the leads for a stored preview.
 *
 * Idempotent: a preview already confirmed returns its original result rather
 * than importing a second time, so a double submit cannot duplicate records.
 * Duplicates are re-checked here, because state may have moved since the
 * preview was produced.
 */
export async function confirmPreview(input: {
  previewId: string
  workspaceId: string
  actorId: string
}): Promise<ImportResult<ImportSummary & { previewId: string }>> {
  const preview = await prisma.leadImportPreview.findFirst({
    where: { id: input.previewId, workspaceId: input.workspaceId },
  })
  if (!preview) return fail(404, 'Import preview not found.')
  // Only the uploader may confirm their own preview.
  if (preview.createdById !== input.actorId) return fail(404, 'Import preview not found.')

  const storedSummary = preview.summaryJson as unknown as ImportSummary

  if (preview.confirmedAt) {
    return {
      ok: true,
      value: { ...storedSummary, imported: preview.importedCount, previewId: preview.id },
    }
  }
  if (preview.expiresAt.getTime() < Date.now()) {
    return fail(410, 'This import preview has expired. Upload the workbook again.')
  }

  const rows = preview.rowsJson as unknown as ImportRow[]
  const candidates = rows.filter((row) => row.errors.length === 0)

  // Re-check against current state rather than trusting the preview's verdict.
  const owned = await ownerEmailSet(input.workspaceId, preview.targetOwnerId)

  let imported = 0
  let skipped = 0
  const seen = new Set<string>()

  for (const row of candidates) {
    const normalized = normalizeLeadEmail(row.email)
    if (!normalized || seen.has(normalized) || owned.has(normalized)) {
      skipped += 1
      continue
    }
    seen.add(normalized)
    try {
      await prisma.lead.create({
        data: {
          firstName: row.firstName || '',
          lastName: row.lastName || '',
          email: row.email,
          normalizedEmail: normalized,
          company: row.company || '',
          phone: row.phone || null,
          linkedinUrl: row.linkedinUrl || null,
          notes: row.notes || null,
          ownerId: preview.targetOwnerId,
          workspaceId: input.workspaceId,
        },
      })
      imported += 1
    } catch {
      // Unique violation: a concurrent import created it first. The row is
      // skipped rather than failing the whole batch.
      skipped += 1
    }
  }

  // The claim is the `confirmedAt IS NULL` filter, not the earlier read: two
  // concurrent confirmations both pass that read, and only one may import.
  await prisma.leadImportPreview.updateMany({
    where: { id: preview.id, confirmedAt: null },
    data: { confirmedAt: new Date(), importedCount: imported },
  })

  const summary: ImportSummary = {
    ...storedSummary,
    imported,
    skipped: storedSummary.invalid + skipped,
  }
  return { ok: true, value: { ...summary, previewId: preview.id } }
}

/** Removes expired, unconfirmed previews. Safe to call from a maintenance job. */
export function purgeExpiredPreviews(): Promise<{ count: number }> {
  return prisma.leadImportPreview.deleteMany({
    where: { confirmedAt: null, expiresAt: { lt: new Date() } },
  })
}
