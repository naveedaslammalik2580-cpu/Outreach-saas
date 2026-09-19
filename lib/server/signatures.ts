import { randomUUID } from 'crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { appBaseUrl } from '@/lib/config/appUrl'
import { principalBrandAccessWithin, resolveBrandContext, scopedBrandIds } from './brandAccess'
import type { Actor } from './authz'
import type { SignatureInput } from '@/lib/signatures/validation'
import type { SignatureBanner } from './signatureUpload'

// Explicit projection: never load large binary fields for a management list.
export const signatureSelect = {
  id: true, brandId: true, name: true, bannerImageUrl: true, bannerAltText: true,
  bannerLink: true, websiteUrl: true, linkedinUrl: true, facebookUrl: true,
  instagramUrl: true, xUrl: true, showSocialLinks: true, isBrandDefault: true,
  isActive: true, createdAt: true, updatedAt: true,
  brand: { select: { id: true, name: true, status: true } },
} satisfies Prisma.EmailSignatureSelect

export async function listSignatures(actor: Actor, url: string) {
  const context = await resolveBrandContext(actor, url)
  return prisma.emailSignature.findMany({
    where: { workspaceId: actor.workspaceId, brandId: { in: scopedBrandIds(context) },
      ...(new URL(url).searchParams.get('active') === 'true' ? { isActive: true } : {}) },
    select: signatureSelect,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  })
}

const missing = { ok: false as const, status: 404, error: 'Signature or brand not found' }

/** Serialize writes on a brand even when it has no signatures yet. */
export async function lockSignatureBrand(tx: Prisma.TransactionClient, actor: Pick<Actor, 'workspaceId'>, brandId: string) {
  await tx.$queryRaw`SELECT "id" FROM "Brand" WHERE "id" = ${brandId} AND "workspaceId" = ${actor.workspaceId} FOR UPDATE`
}

export async function saveSignature(actor: Actor, input: SignatureInput, banner?: SignatureBanner, id?: string) {
  return prisma.$transaction(async tx => {
    await lockSignatureBrand(tx, actor, input.brandId)
    if (!await principalBrandAccessWithin(tx, actor.userId, actor.workspaceId, input.brandId, true)) return missing
    const where = { id, workspaceId: actor.workspaceId, brandId: input.brandId }
    // Brand is immutable. A tampered edit cannot move a signature between brands.
    if (id && !await tx.emailSignature.findFirst({ where, select: { id: true } })) return missing
    if (!id && !banner) return { ok: false as const, status: 400, error: 'Banner image is required' }

    let image: { bannerImageData: Buffer; bannerMimeType: string; bannerToken: string; bannerImageUrl: string } | undefined
    if (banner) {
      const bannerToken = randomUUID()
      image = { bannerImageData: banner.bytes, bannerMimeType: banner.mimeType, bannerToken,
        bannerImageUrl: `${appBaseUrl()}/api/signature-banners/${bannerToken}` }
    }
    if (input.isBrandDefault) {
      await tx.emailSignature.updateMany({
        where: { workspaceId: actor.workspaceId, brandId: input.brandId, isBrandDefault: true },
        data: { isBrandDefault: false },
      })
    }
    const signature = id
      ? await tx.emailSignature.update({ where: { id }, data: { ...input, ...image }, select: signatureSelect })
      : await tx.emailSignature.create({ data: { ...input, workspaceId: actor.workspaceId, ...image! }, select: signatureSelect })
    return { ok: true as const, signature }
  })
}

export async function deleteSignature(actor: Actor, id: string) {
  return prisma.$transaction(async tx => {
    const existing = await tx.emailSignature.findFirst({ where: { id, workspaceId: actor.workspaceId }, select: { brandId: true } })
    if (!existing) return missing
    await lockSignatureBrand(tx, actor, existing.brandId)
    if (!await principalBrandAccessWithin(tx, actor.userId, actor.workspaceId, existing.brandId, false)) return missing
    // Every NO ACTION reference has to be reported here. The database refuses
    // the delete either way, but a constraint violation reaches the person as
    // an unexplained 500 instead of a sentence naming what still uses it.
    const [templates, brandDefaults, senders] = await Promise.all([
      tx.emailTemplate.count({ where: { signatureId: id, workspaceId: actor.workspaceId, brandId: existing.brandId } }),
      tx.brand.count({ where: { defaultSignatureId: id, workspaceId: actor.workspaceId } }),
      tx.senderAccount.count({ where: { signatureId: id, workspaceId: actor.workspaceId, brandId: existing.brandId } }),
    ])
    if (brandDefaults) {
      return { ok: false as const, status: 409, error: 'This signature is the brand default. Choose a different default on the Brands page before deleting it, or deactivate this signature.' }
    }
    if (senders) {
      const noun = senders === 1 ? 'sender account uses' : 'sender accounts use'
      return { ok: false as const, status: 409, error: `${senders} ${noun} this signature. Switch them to the brand default before deleting it, or deactivate this signature.` }
    }
    if (templates) {
      // Template selection is deprecated, but old rows still hold the key.
      return { ok: false as const, status: 409, error: 'This signature is used by a template. Change its signature selection before deleting, or deactivate this signature.' }
    }
    // Unreferenced signatures retain Phase 1 hard-delete behavior. A dynamic
    // Brand Default configuration has no id and does not block deletion.
    const result = await tx.emailSignature.deleteMany({ where: { id, workspaceId: actor.workspaceId, brandId: existing.brandId } })
    return result.count ? { ok: true as const } : missing
  })
}
