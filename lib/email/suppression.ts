import { prisma } from '@/lib/db/client'

export type SuppressionReason = 'bounce' | 'complaint' | 'manual'

export interface SuppressResult {
  suppressed: boolean
  leadUpdated: boolean
  alreadyExisted: boolean
}

/**
 * Upserts a suppression record for (workspaceId, email) and flags the matching Lead.
 * Idempotent — safe to call multiple times with the same arguments.
 */
export async function suppressAddress(
  email: string,
  reason: SuppressionReason,
  workspaceId: string,
): Promise<SuppressResult> {
  const normalised = email.toLowerCase().trim()

  // Upsert suppression — @@unique([workspaceId, email]) makes this idempotent
  const existing = await prisma.emailSuppression.findUnique({
    where: { workspaceId_email: { workspaceId, email: normalised } },
  })

  if (!existing) {
    await prisma.emailSuppression.create({
      data: { email: normalised, reason, workspaceId },
    })
  }

  // Flag the lead — lead email is globally unique so this lookup is safe
  const leadStatus = reason === 'complaint' ? 'complained' : 'bounced'
  const lead = await prisma.lead.findFirst({
    where: { email: { equals: normalised, mode: 'insensitive' }, workspaceId },
    select: { id: true },
  })

  let leadUpdated = false
  if (lead) {
    await prisma.lead.update({
      where: { id: lead.id },
      data: { emailStatus: leadStatus },
    })
    leadUpdated = true
  }

  return { suppressed: true, leadUpdated, alreadyExisted: Boolean(existing) }
}

/** Look up which workspaceId owns a given recipient email (via Lead.email). */
export async function resolveWorkspaceForEmail(
  email: string,
): Promise<string | null> {
  const normalised = email.toLowerCase().trim()
  const lead = await prisma.lead.findFirst({
    where: { email: { equals: normalised, mode: 'insensitive' } },
    select: { workspaceId: true },
  })
  return lead?.workspaceId ?? null
}
