import type { NextResponse } from 'next/server'
import { errorResponse } from '@/lib/api/response'

/**
 * Legacy Campaigns is retired (2026-12-20). Writes answer 410 Gone so no
 * campaign can be created, edited, approved or sent; campaign rows and
 * EmailLog history stay in the database untouched. Use Batches instead.
 */

export async function DELETE(): Promise<NextResponse> {
  return errorResponse('Campaigns are retired. Use Batches instead.', 410)
}
