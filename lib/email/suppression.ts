import { prisma } from '@/lib/db/client'
import { normalizeLeadEmail } from '@/lib/server/leadEmail'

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
  const normalised = normalizeLeadEmail(email)

  // Atomic insert-or-ignore against @@unique([workspaceId, email]): two
  // concurrent duplicate events (provider redelivery racing itself) both
  // land here, and the loser must not throw a unique violation — the
  // suppression exists either way. `count` also reports exactly which
  // caller created it, which a find-then-create race could not.
  const created = await prisma.emailSuppression.createMany({
    data: [{ email: normalised, reason, workspaceId }],
    skipDuplicates: true,
  })
  const alreadyExisted = created.count === 0

  // Flag every lead with this address in the workspace. The same address can be
  // a lead of several owners or brands (the unique key is per owner and brand),
  // and the suppression above already blocks sending to all of them, so all of
  // them must show it. This used to flag only the first match, through a
  // case-insensitive lookup no index could serve.
  const leadStatus = reason === 'complaint' ? 'complained' : 'bounced'
  const flagged = await prisma.lead.updateMany({
    where: { workspaceId, normalizedEmail: normalised },
    data: { emailStatus: leadStatus },
  })

  return { suppressed: true, leadUpdated: flagged.count > 0, alreadyExisted }
}

/**
 * `resolveWorkspacesForEmail` for many addresses in one query.
 *
 * Keyed by the address exactly as passed in, and every address is present (an
 * empty list when no workspace knows it), so a caller can swap a per-address
 * loop for one lookup without changing any answer.
 */
export async function resolveWorkspacesForEmails(emails: string[]): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>(emails.map((e) => [e, []]))
  const byNormalised = new Map<string, string[]>()
  for (const email of emails) {
    const key = normalizeLeadEmail(email)
    byNormalised.set(key, [...(byNormalised.get(key) ?? []), email])
  }
  if (byNormalised.size === 0) return result

  const rows = await prisma.lead.findMany({
    where: { normalizedEmail: { in: [...byNormalised.keys()] } },
    select: { normalizedEmail: true, workspaceId: true },
    distinct: ['normalizedEmail', 'workspaceId'],
  })
  for (const row of rows) {
    for (const original of byNormalised.get(row.normalizedEmail) ?? []) {
      result.get(original)!.push(row.workspaceId)
    }
  }
  return result
}

/**
 * Returns all workspaceIds that contain a lead with this email address.
 * After C-11 the same email can appear in multiple workspaces, so callers must
 * suppress the address in every workspace — not just the first one found.
 */
export async function resolveWorkspacesForEmail(
  email: string,
): Promise<string[]> {
  const normalised = normalizeLeadEmail(email)
  // `normalizedEmail`, not a case-insensitive match on `email`. They select the
  // same rows — every write sets `normalizedEmail = normalizeLeadEmail(email)` —
  // but `mode: 'insensitive'` compiles to ILIKE, which no index can serve, so
  // every bounce, complaint and unmatched-reply check scanned the whole Lead
  // table. This is an equality on an indexed column.
  const leads = await prisma.lead.findMany({
    where: { normalizedEmail: normalised },
    select: { workspaceId: true },
    distinct: ['workspaceId'],
  })
  return leads.map((l) => l.workspaceId)
}
