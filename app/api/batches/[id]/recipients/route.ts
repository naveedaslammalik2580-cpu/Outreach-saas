import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { loadBatch } from '@/lib/server/batches'
import { serializeRecipient } from '@/lib/server/batchSerializer'

export const dynamic = 'force-dynamic'

/** Recipients and their per-step progress. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const batch = await loadBatch((await params).id, actor.workspaceId)
    if (!batch || !(await requireBrandRecordAccess(actor, batch, 'Batch')).ok) return notFoundResponse('Batch')

    const search = new URL(req.url).searchParams
    const page = Math.max(1, Number.parseInt(search.get('page') ?? '1', 10) || 1)
    const limit = Math.min(200, Math.max(1, Number.parseInt(search.get('limit') ?? '50', 10) || 50))
    const all = batch.recipients.map(serializeRecipient)
    const total = all.length

    return successResponse({
      items: all.slice((page - 1) * limit, page * limit),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    })
  })(request)
}
