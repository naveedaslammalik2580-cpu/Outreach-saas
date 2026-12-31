import type { NextRequest, NextResponse } from 'next/server'
import { successResponse, notFoundResponse } from '@/lib/api/response'
import { withActor, readJson, serviceError } from '@/lib/server/route'
import { requireBrandRecordAccess } from '@/lib/server/brandAccess'
import { loadBatch, replaceSteps, type StepInput } from '@/lib/server/batches'
import { serializeBatch } from '@/lib/server/batchSerializer'

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return withActor(async (_req, actor) => {
    const batch = await loadBatch((await params).id, actor.workspaceId)
    if (!batch || !(await requireBrandRecordAccess(actor, batch, 'Batch')).ok) return notFoundResponse('Batch')
    return successResponse(
      batch.steps.map((s) => ({
        id: s.id,
        stepNumber: s.stepNumber,
        delayDays: s.delayDays,
        templateId: s.templateId,
        subject: s.subject,
        body: s.body,
      })),
    )
  })(request)
}

/**
 * Replaces the whole sequence.
 *
 * A single whole-sequence write covers add, edit, remove and reorder, so
 * recipients' progress rows can never disagree with the batch's steps. Editing
 * after approval is allowed but invalidates that approval and cancels queued
 * work, so nothing unreviewed goes out.
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const batch = await loadBatch((await params).id, actor.workspaceId)
    if (!batch || !(await requireBrandRecordAccess(actor, batch, 'Batch')).ok) return notFoundResponse('Batch')

    const body = await readJson(req)
    const raw = Array.isArray(body['steps']) ? (body['steps'] as unknown[]) : []
    const steps: StepInput[] = raw.map((entry) => {
      const row = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
      return {
        id: typeof row['id'] === 'string' ? row['id'] : undefined,
        delayDays: typeof row['delayDays'] === 'number' ? row['delayDays'] : undefined,
        templateId: typeof row['templateId'] === 'string' ? row['templateId'] : null,
        subject: typeof row['subject'] === 'string' ? row['subject'] : '',
        body: typeof row['body'] === 'string' ? row['body'] : '',
      }
    })

    const result = await replaceSteps(batch, steps)
    if (!result.ok) return serviceError(result)
    return successResponse(await serializeBatch(result.value))
  })(request)
}
