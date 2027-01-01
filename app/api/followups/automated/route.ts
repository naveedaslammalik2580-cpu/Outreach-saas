import { approvedWindow, nextWindow } from '@/lib/time/sendWindow'
import type { NextRequest, NextResponse } from 'next/server'
import { RecipientStepState } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { successResponse, forbiddenResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'

export const dynamic = 'force-dynamic'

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

    const scope = {
      brandId: { in: scopedBrandIds(brandCtx) },
      recipient: {
        batch: { workspaceId: actor.workspaceId, ...(ownerId ? { ownerId } : {}) },
      },
    }
    const include = {
      recipient: {
        select: {
          leadId: true,
          leadName: true,
          leadEmail: true,
          leadCompany: true,
          batch: {
            select: {
              id: true,
              name: true,
              state: true,
              pausedReason: true,
              approvalVersion: true,
              approvals: { orderBy: { version: 'desc' }, take: 1, select: { version: true, sequenceJson: true } },
              ownerId: true,
              senderAccount: { select: { id: true, ownerId: true, name: true, email: true } },
              steps: { select: { stepNumber: true, subject: true, body: true } },
            },
          },
        },
      },
    } as const

    // Two lists, fetched together. This was one query over PENDING and SENT
    // ordered by due date and capped at 200 — so once a workspace had sent 200
    // steps, the oldest sent rows filled the cap and nothing upcoming was ever
    // shown. It also never returned SKIPPED or FAILED, which the page offers as
    // filters. Upcoming work now has its own cap, and history is newest first.
    const [pending, history, workspace] = await Promise.all([
      prisma.batchRecipientStep.findMany({
        where: { ...scope, state: RecipientStepState.PENDING },
        include,
        orderBy: [{ dueAt: { sort: 'asc', nulls: 'last' } }],
        take: 200,
      }),
      prisma.batchRecipientStep.findMany({
        where: {
          ...scope,
          state: { in: [RecipientStepState.SENT, RecipientStepState.SKIPPED, RecipientStepState.FAILED] },
        },
        include,
        orderBy: [{ updatedAt: 'desc' }],
        take: 200,
      }),
      prisma.workspace.findUnique({
        where: { id: actor.workspaceId },
        select: { timezone: true },
      }),
    ])
    const steps = [...pending, ...history]

    const items = steps.map((step) => {
      const batch = step.recipient.batch
      const sender = batch.senderAccount?.ownerId === batch.ownerId ? batch.senderAccount : null
      const plannedAt = step.dueAt && step.state === RecipientStepState.PENDING
        ? nextWindow(step.dueAt, approvedWindow(batch))
        : step.dueAt
      const content = batch.steps.find((s) => s.stepNumber === step.stepNumber)
      return {
        id: step.id,
        batchId: batch.id,
        batchName: batch.name,
        batchState: batch.state,
        batchPausedReason: batch.pausedReason,
        ownerId: batch.ownerId,
        leadId: step.recipient.leadId,
        leadName: step.recipient.leadName,
        leadEmail: step.recipient.leadEmail,
        leadCompany: step.recipient.leadCompany,
        stepNumber: step.stepNumber,
        totalSteps: batch.steps.length,
        subject: content?.subject ?? '',
        bodyPreview: (content?.body ?? '').slice(0, 100),
        state: step.state,
        stopReason: step.stopReason,
        dueAt: step.dueAt?.toISOString() ?? null,
        // What the page reads. Only set once the step is actually scheduled:
        // step 1 at approval, later steps when the previous one is sent.
        plannedAt: plannedAt?.toISOString() ?? null,
        sentAt: step.sentAt?.toISOString() ?? null,
        timezone: workspace?.timezone ?? 'UTC',
        senderAccountId: sender?.id ?? null,
        senderName: sender?.name ?? null,
        senderEmail: sender?.email ?? null,
      }
    })

    return successResponse({ items })
  })(request)
}
