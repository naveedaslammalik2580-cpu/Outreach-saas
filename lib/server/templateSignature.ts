import type { Prisma } from '@prisma/client'
import { validTemplateSignature, templateSignatureError, type TemplateSignatureConfig } from '@/lib/templates/signature'

export class TemplateSignatureError extends Error {
  constructor(message: string, public readonly status: number) { super(message) }
}

/** Runs under the same brand lock as signature edits/deactivation/deletion. */
export async function validateTemplateSignatureWithin(
  tx: Prisma.TransactionClient, workspaceId: string, brandId: string, config: TemplateSignatureConfig,
) {
  if (!validTemplateSignature(config)) throw new TemplateSignatureError(templateSignatureError, 400)
  if (config.signatureMode !== 'SPECIFIC') return
  const signature = await tx.emailSignature.findFirst({
    where: { id: config.signatureId!, workspaceId, brandId, isActive: true }, select: { id: true },
  })
  if (!signature) throw new TemplateSignatureError('Active signature not found for this template’s brand.', 404)
}
