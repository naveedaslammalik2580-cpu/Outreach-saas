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
import { principalBrandAccessWithin } from './brandAccess'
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
  /** Duplicate detection is per brand, so the context must be too. */
  brandId: string
  targetOwnerId: string
  isAdmin: boolean
}): Promise<{ ownerEmails: string[]; otherUserEmails: string[] }> {
  const owned = await ownerEmailSet(input.workspaceId, input.brandId, input.targetOwnerId)
  // Members get no cross-user hint at all.
  const others = input.isAdmin
    ? await otherOwnersEmailSet(input.workspaceId, input.brandId, input.targetOwnerId)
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
  /** Required. Imported leads land in exactly one brand, chosen up front. */
  brandId: string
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

  // Duplicate detection is scoped to the brand as well as the owner, matching
  // the unique index: the same address under a different brand is not a
  // duplicate, and reporting it as one would block a legitimate import.
  return prisma.$transaction(async (tx) => {
    for (const userId of new Set([input.createdById, input.targetOwnerId])) {
      if (!await principalBrandAccessWithin(tx, userId, input.workspaceId, input.brandId)) return fail(404, 'Brand not found')
    }
    const actor = await tx.user.findFirst({ where: { id: input.createdById, workspaceId: input.workspaceId } })
    if (!actor || (actor.role !== 'ADMIN' && input.targetOwnerId !== actor.id)) return fail(404, 'Member not found')
    const owned = await ownerEmailSet(input.workspaceId, input.brandId, input.targetOwnerId, tx)
    const others = actor.role === 'ADMIN' ? await otherOwnersEmailSet(input.workspaceId, input.brandId, input.targetOwnerId, tx) : new Set<string>()

    const { rows, summary } = buildRows({
      sheet,
      mapping,
      existingOwnerEmails: owned,
      otherUserEmails: others,
    })

    const expiresAt = new Date(Date.now() + PREVIEW_TTL_MS)
    const fileHash = crypto.createHash('sha256').update(input.bytes).digest('hex')

    const preview = await tx.leadImportPreview.create({
      data: {
        workspaceId: input.workspaceId,
        brandId: input.brandId,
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
  })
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
  return prisma.$transaction(async (tx) => {
    const preview = await tx.leadImportPreview.findFirst({
      where: { id: input.previewId, workspaceId: input.workspaceId, createdById: input.actorId },
    })
    if (!preview) return fail(404, 'Import preview not found.')
    // Revalidate both the uploader and recipient of the import against the
    // stored identity. Revocation and archiving also apply to old previews.
    for (const userId of new Set([input.actorId, preview.targetOwnerId])) {
      if (!await principalBrandAccessWithin(tx, userId, input.workspaceId, preview.brandId)) {
        return fail(404, 'Import preview not found.')
      }
    }
    const actor = await tx.user.findFirst({ where: { id: input.actorId, workspaceId: input.workspaceId } })
    if (!actor || (actor.role !== 'ADMIN' && preview.targetOwnerId !== actor.id)) {
      return fail(404, 'Import preview not found.')
    }
    const storedSummary = preview.summaryJson as unknown as ImportSummary
    if (preview.confirmedAt) {
      return { ok: true, value: { ...storedSummary, imported: preview.importedCount, previewId: preview.id } }
    }
    if (preview.expiresAt.getTime() < Date.now()) {
      return fail(410, 'This import preview has expired. Upload the workbook again.')
    }
    // Claim BEFORE inserting. The conditional write serializes confirmation;
    // a later failure rolls back the claim and all inserted leads together.
    const claim = await tx.leadImportPreview.updateMany({
      where: { id: preview.id, confirmedAt: null },
      data: { confirmedAt: new Date() },
    })
    if (claim.count !== 1) {
      const confirmed = await tx.leadImportPreview.findUnique({ where: { id: preview.id } })
      if (!confirmed) return fail(404, 'Import preview not found.')
      return { ok: true, value: { ...storedSummary, imported: confirmed.importedCount, previewId: preview.id } }
    }
    const rows = preview.rowsJson as unknown as ImportRow[]
    const owned = await ownerEmailSet(input.workspaceId, preview.brandId, preview.targetOwnerId, tx)
    const seen = new Set<string>()
    const data: Prisma.LeadCreateManyInput[] = []
    for (const row of rows.filter((r) => r.errors.length === 0)) {
      const normalizedEmail = normalizeLeadEmail(row.email)
      if (!normalizedEmail || seen.has(normalizedEmail) || owned.has(normalizedEmail)) continue
      seen.add(normalizedEmail)
      data.push({
        brandId: preview.brandId, workspaceId: input.workspaceId, ownerId: preview.targetOwnerId,
        firstName: row.firstName || '', lastName: row.lastName || '', email: row.email,
        normalizedEmail, company: row.company || '', phone: row.phone || null,
        linkedinUrl: row.linkedinUrl || null, notes: row.notes || null,
      })
    }
    // ON CONFLICT handles genuine duplicate races without swallowing other
    // database errors or poisoning the transaction after a unique violation.
    const inserted = data.length ? await tx.lead.createMany({ data, skipDuplicates: true }) : { count: 0 }
    const summary = { ...storedSummary, imported: inserted.count, skipped: rows.length - inserted.count }
    await tx.leadImportPreview.update({
      where: { id: preview.id },
      data: { importedCount: inserted.count, summaryJson: JSON.parse(JSON.stringify(summary)) },
    })
    return { ok: true, value: { ...summary, previewId: preview.id } }
  })
}

/** Removes expired, unconfirmed previews. Safe to call from a maintenance job. */
export function purgeExpiredPreviews(): Promise<{ count: number }> {
  return prisma.leadImportPreview.deleteMany({
    where: { confirmedAt: null, expiresAt: { lt: new Date() } },
  })
}
