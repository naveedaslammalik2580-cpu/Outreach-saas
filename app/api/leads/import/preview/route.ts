import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, errorResponse } from '@/lib/api/response'
import { withActor, serviceError } from '@/lib/server/route'
import { resolveTargetOwner } from '@/lib/server/authz'
import { requireBrandAccess } from '@/lib/server/brandAccess'
import { createPreview } from '@/lib/server/leadImport'
import {
  MAX_IMPORT_REQUEST_BYTES,
  MAX_WORKBOOK_BYTES,
  MAX_WORKBOOK_LABEL,
} from '@/lib/workflow/constants'
import type { ColumnMapping } from '@/lib/xlsx/buildRows'

/**
 * Validates an uploaded file (.xlsx or .csv) on the server and stores the result.
 *
 * The browser's own parse is never trusted: the bytes are re-parsed here with
 * the same bounded reader, the mapping is checked against the real headers, and
 * duplicates are computed from the database. The stored preview is tied to the
 * uploader, workspace, target owner, file digest and worksheet, and expires.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    // Refuse an oversized body before formData() loads it into memory. The
    // per-file check below still applies (and is the only check for a
    // chunked body that declares no Content-Length).
    const contentLength = Number(req.headers.get('content-length'))
    if (Number.isFinite(contentLength) && contentLength > MAX_IMPORT_REQUEST_BYTES) {
      return errorResponse(`That file is larger than the ${MAX_WORKBOOK_LABEL} limit.`, 413)
    }

    const form = await req.formData().catch(() => null)
    if (!form) return errorResponse('Upload the file as multipart/form-data.')

    const file = form.get('file')
    if (!(file instanceof File)) return errorResponse('An import file (.xlsx or .csv) is required.')
    if (file.size > MAX_WORKBOOK_BYTES) {
      return errorResponse(`That file is larger than the ${MAX_WORKBOOK_LABEL} limit.`, 413)
    }

    const target = await resolveTargetOwner(actor, (form.get('targetUserId') as string) || undefined)
    if ('error' in target) return target.error

    // Imported leads land in exactly one brand, chosen up front and stored on
    // the preview. Confirmation reads it from there, never from the request, so
    // a confirmation cannot redirect the import into a different brand.
    const access = await requireBrandAccess(actor, (form.get('brandId') as string) || undefined, {
      requireActive: true,
    })
    if (!access.ok) return access.error

    let mapping: ColumnMapping | undefined
    const rawMapping = form.get('mapping')
    if (typeof rawMapping === 'string' && rawMapping.trim()) {
      try {
        const parsed: unknown = JSON.parse(rawMapping)
        if (Array.isArray(parsed)) mapping = parsed as ColumnMapping
      } catch {
        return errorResponse('mapping must be a JSON array of column assignments.')
      }
    }

    const bytes = new Uint8Array(await file.arrayBuffer())
    const result = await createPreview({
      workspaceId: actor.workspaceId,
      brandId: access.value.id,
      createdById: actor.userId,
      targetOwnerId: target.ownerId,
      fileName: file.name,
      bytes,
      worksheetName: (form.get('worksheet') as string) || undefined,
      mapping,
    })
    if (!result.ok) return serviceError(result)
    return successResponse(result.value, 201)
  })(request)
}
