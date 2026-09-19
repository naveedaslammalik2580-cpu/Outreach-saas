import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/client'

type Client = Prisma.TransactionClient | typeof prisma

/**
 * Which signature a message goes out under, decided at send time.
 *
 * Precedence is the sender's own selection, then the brand default, then none.
 * The first *present* selection wins: a sender that names a signature is never
 * silently moved onto the brand default, because the two are different visual
 * identities and substituting one for the other without asking is worse than
 * sending none.
 *
 * A selection that is no longer active therefore resolves to `null` rather than
 * falling through. Deactivating a signature is how a brand withdraws it, and it
 * must stop going out everywhere — including from senders that had pinned it.
 *
 * Returns the id only. Phase 3 renders the signature into the message body;
 * this exists so that `EmailLog.resolvedSignatureId` records the decision from
 * the moment brand and sender settings become writable, and so that the
 * decision is made in exactly one place when rendering arrives.
 */
export async function resolveSignatureForSend(
  input: { senderAccountId: string; workspaceId: string; brandId: string },
  client: Client = prisma,
): Promise<string | null> {
  const [sender, brand] = await Promise.all([
    client.senderAccount.findFirst({
      where: { id: input.senderAccountId, workspaceId: input.workspaceId, brandId: input.brandId },
      select: { signatureId: true },
    }),
    client.brand.findFirst({
      where: { id: input.brandId, workspaceId: input.workspaceId },
      select: { defaultSignatureId: true },
    }),
  ])

  const selected = sender?.signatureId ?? brand?.defaultSignatureId ?? null
  if (!selected) return null

  // The composite foreign keys already guarantee the brand and workspace, but
  // neither says anything about `isActive`, which is the one thing that can
  // change after the selection was made.
  const active = await client.emailSignature.findFirst({
    where: { id: selected, workspaceId: input.workspaceId, brandId: input.brandId, isActive: true },
    select: { id: true },
  })
  return active?.id ?? null
}

/**
 * The same decision, reported with its reason, for the settings UI.
 *
 * Sending never needs this — it only needs the id — but a person choosing a
 * sender's signature does need to know whether "Use Brand Default" currently
 * resolves to anything.
 */
export async function describeSignatureResolution(
  input: { senderAccountId: string; workspaceId: string; brandId: string },
  client: Client = prisma,
): Promise<{ signatureId: string | null; source: 'SENDER' | 'BRAND_DEFAULT' | 'NONE' }> {
  const [sender, brand] = await Promise.all([
    client.senderAccount.findFirst({
      where: { id: input.senderAccountId, workspaceId: input.workspaceId, brandId: input.brandId },
      select: { signatureId: true },
    }),
    client.brand.findFirst({
      where: { id: input.brandId, workspaceId: input.workspaceId },
      select: { defaultSignatureId: true },
    }),
  ])

  const source = sender?.signatureId ? 'SENDER' as const : brand?.defaultSignatureId ? 'BRAND_DEFAULT' as const : 'NONE' as const
  const signatureId = await resolveSignatureForSend(input, client)
  return { signatureId, source: signatureId ? source : 'NONE' }
}
