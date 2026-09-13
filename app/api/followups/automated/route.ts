import type { NextRequest, NextResponse } from 'next/server'
import { RecipientStepState } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { successResponse, forbiddenResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'

/**
 * Automated sequence steps — the emails a batch will send.
 *
 * Kept strictly apart from manual tasks (`/api/followups`), which are reminders
 * a person completes. These rows have no "mark done": a step is resolved by
 * being sent, skipped or failing, never by someone ticking it off.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    const params = new URL(req.url).searchParams
    const requested = params.get('userId')
    if (requested && requested !== actor.userId && !actor.isAdmin) return forbiddenResponse()

    const ownerId = actor.isAdmin ? (requested ?? undefined) : actor.userId

    // Both narrowings, as everywhere else: the brand decides which pipelines
    // are visible at all, the owner decides whose steps within them.
    // BatchRecipientStep carries its own brandId, so this does not depend on
    // the join staying correct.
    const brandCtx = await resolveBrandContext(actor, req.url)

    const steps = await prisma.batchRecipientStep.findMany({
      where: {
        brandId: { in: scopedBrandIds(brandCtx) },
        recipient: {
          batch: { workspaceId: actor.workspaceId, ...(ownerId ? { ownerId } : {}) },
        },
        state: { in: [RecipientStepState.PENDING, RecipientStepState.SENT] },
      },
      include: {
        recipient: {
          include: {
            batch: {
              select: {
                id: true,
                name: true,
                state: true,
                ownerId: true,
                scheduledAt: true,
                senderAccount: { select: { id: true, name: true, email: true } },
                steps: { select: { stepNumber: true, subject: true } },
              },
            },
          },
        },
      },
      orderBy: [{ dueAt: 'asc' }],
      take: 200,
    })

    const workspace = await prisma.workspace.findUnique({
      where: { id: actor.workspaceId },
      select: { timezone: true },
    })

    const items = steps.map((step) => {
      const batch = step.recipient.batch
      const content = batch.steps.find((s) => s.stepNumber === step.stepNumber)
      return {
        id: step.id,
        batchId: batch.id,
        batchName: batch.name,
        batchState: batch.state,
        ownerId: batch.ownerId,
        leadId: step.recipient.leadId,
        leadName: step.recipient.leadName,
        leadEmail: step.recipient.leadEmail,
        leadCompany: step.recipient.leadCompany,
        stepNumber: step.stepNumber,
        subject: content?.subject ?? '',
        state: step.state,
        stopReason: step.stopReason,
        dueAt: step.dueAt?.toISOString() ?? null,
        sentAt: step.sentAt?.toISOString() ?? null,
        timezone: workspace?.timezone ?? 'UTC',
        senderAccountId: batch.senderAccount?.id ?? null,
        senderName: batch.senderAccount?.name ?? null,
        senderEmail: batch.senderAccount?.email ?? null,
      }
    })

    return successResponse({ items })
  })(request)
}
