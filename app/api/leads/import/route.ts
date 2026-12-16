import type { NextRequest, NextResponse } from 'next/server'
import { errorResponse } from '@/lib/api/response'
import { applySecurityHeaders } from '@/lib/security/headers'
import { withActor } from '@/lib/server/route'

/**
 * Retired: bulk import by parsed rows.
 *
 * This endpoint used to accept an array of "already validated" lead rows. That
 * made the browser the authority on what got created — a request built by hand
 * could claim any rows it liked, bypassing workbook parsing, the row limit,
 * formula detection and the per-owner duplicate rule.
 *
 * Importing now goes through two server-validated steps:
 *
 *   POST /api/leads/import/preview   — upload the actual .xlsx/.csv; the server
 *                                      parses it and decides which rows qualify
 *   POST /api/leads/import/confirm   — confirm that preview by id
 *
 * Kept as an explicit, authenticated refusal rather than deleted so an older
 * client gets a clear 410 instead of a confusing 404, and so no caller can
 * silently keep using the bypass.
 *
 * Single-lead creation is unaffected: `POST /api/leads` still validates and
 * creates one lead.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  return withActor(async () =>
    applySecurityHeaders(
      errorResponse(
        'Bulk import by parsed rows is no longer accepted. Upload the file to ' +
          '/api/leads/import/preview and confirm it at /api/leads/import/confirm.',
        410,
      ),
    ),
  )(request)
}
