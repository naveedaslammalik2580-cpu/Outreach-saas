import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'
import type { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { successResponse, forbiddenResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { withDatabaseRetry } from '@/lib/db/availability'
import { reconcilableUncertainWhere, uncertainClaimState } from '@/lib/server/uncertain'

export const dynamic = 'force-dynamic'

/**
 * Sends whose provider outcome was never resolved.
 *
 * These are attempts where the provider call did not complete cleanly and the
 * message may or may not have been accepted. They are listed so somebody can
 * reconcile them against the provider's own records. Resolution is a
 * separate audited admin action (POST /api/emails/uncertain/[id]) that
 * requires an evidence note; there is deliberately no blind retry.
 *
 * ADMIN-only and scoped to the caller's own workspace.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  return withActor(async (req, actor) => {
    if (!actor.isAdmin) return forbiddenResponse()

    const params = new URL(req.url).searchParams
    const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1)
    const limit = Math.min(100, Math.max(1, Number.parseInt(params.get('limit') ?? '20', 10) || 20))

    const brandIds = scopedBrandIds(await resolveBrandContext(actor, req.url))
    // Only genuinely unresolved deliveries are listed. An actively
    // sending claim (SCHEDULED + UNCERTAIN, younger than the recovery
    // deadline) must never appear here with resolve actions.
    const where = {
      workspaceId: actor.workspaceId,
      brandId: { in: brandIds },
      ...reconcilableUncertainWhere(),
    }

    const [rows, total] = await withDatabaseRetry(() => Promise.all([
      prisma.emailLog.findMany({
        where,
        // Only what is needed to identify and reconcile the attempt. No body,
        // no credentials, no provider keys.
        select: {
          id: true,
          status: true,
          to: true,
          subject: true,
          createdAt: true,
          uncertainAt: true,
          provider: true,
          providerMessageId: true,
          rfcMessageId: true,
          idempotencyKey: true,
          batchId: true,
          batchStepNumber: true,
          lead: { select: { id: true, firstName: true, lastName: true, company: true } },
          owner: { select: { id: true, name: true } },
          actingUser: { select: { id: true, name: true } },
          senderAccount: { select: { id: true, name: true, email: true } },
        },
        orderBy: { uncertainAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.emailLog.count({ where }),
    ]))

    const items = rows.map((row) => ({
      id: row.id,
      to: row.to,
      subject: row.subject,
      attemptedAt: (row.uncertainAt ?? row.createdAt).toISOString(),
      claimState: uncertainClaimState(row),
      provider: row.provider,
      providerMessageId: row.providerMessageId,
      rfcMessageId: row.rfcMessageId,
      idempotencyKey: row.idempotencyKey,
      batchId: row.batchId,
      batchStepNumber: row.batchStepNumber,
      leadId: row.lead?.id ?? null,
      leadName: row.lead ? `${row.lead.firstName} ${row.lead.lastName}`.trim() : null,
      leadCompany: row.lead?.company ?? null,
      ownerId: row.owner?.id ?? null,
      ownerName: row.owner?.name ?? null,
      actingUserName: row.actingUser?.name ?? null,
      senderName: row.senderAccount?.name ?? null,
      senderEmail: row.senderAccount?.email ?? null,
    }))

    return successResponse({
      items,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    })
  })(request)
}
