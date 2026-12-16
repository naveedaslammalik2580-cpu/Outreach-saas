import { randomUUID } from 'crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { appBaseUrl } from '@/lib/config/appUrl'
import { principalBrandAccessWithin, resolveBrandContext, scopedBrandIds } from './brandAccess'
import type { Actor } from './authz'
import { hotspotLinkField, isValidSocialUrl, type SignatureInput } from '@/lib/templates/signatureValidation'
import type { SignatureBanner } from './signatureUpload'
import { sliceBanner, SliceError } from './signatureSlicer'

// Explicit projection: never load large binary fields for a management list.
export const signatureSelect = {
  id: true, brandId: true, name: true, bannerImageUrl: true, bannerAltText: true,
  bannerLink: true, websiteUrl: true, linkedinUrl: true, facebookUrl: true,
  instagramUrl: true, xUrl: true, youtubeUrl: true, showSocialLinks: true,
  isBrandDefault: true, isActive: true, hotspots: true, renderVersion: true,
  createdAt: true, updatedAt: true,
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

/** Server-side hotspot ↔ URL warning check. Not a validation error — a hotspot
 * whose link field is empty renders as a non-linked piece by design — but
 * surfaced to the UI so the user is not surprised by the outcome. */
export function hotspotWarnings(input: SignatureInput): string[] {
  const warnings: string[] = []
  for (const h of input.hotspots ?? []) {
    const raw = input[hotspotLinkField(h.kind)]
    if (!raw) warnings.push(`The ${h.kind} hotspot has no link and will not be clickable.`)
    else if (typeof raw === 'string' && !isValidSocialUrl(h.kind, raw)) {
      warnings.push(`The ${h.kind} link is not a valid ${h.kind} URL.`)
    }
  }
  return warnings
}

export async function saveSignature(actor: Actor, input: SignatureInput, banner?: SignatureBanner, id?: string) {
  // ── Slicing runs OUTSIDE the DB transaction so long CPU work never holds a
  //    row lock. When there are hotspots the slicer's output determines what
  //    the transaction writes; when there are none the flow is identical to
  //    before this feature existed.
  const hotspots = input.hotspots ?? []
  let sliceResult: Awaited<ReturnType<typeof sliceBanner>> | null = null

  // Bytes to slice: either the newly uploaded banner, or the current one when
  // hotspots changed but the image did not. On create the banner is required.
  if (hotspots.length > 0) {
    let sliceBytes = banner?.bytes
    let sliceMime = banner?.mimeType
    if (!sliceBytes && id) {
      const existing = await prisma.emailSignature.findFirst({
        where: { id, workspaceId: actor.workspaceId, brandId: input.brandId },
        select: { bannerImageData: true, bannerMimeType: true },
      })
      if (existing) {
        sliceBytes = existing.bannerImageData as unknown as Buffer
        sliceMime = existing.bannerMimeType
      }
    }
    if (!sliceBytes || !sliceMime) {
      return { ok: false as const, status: 400, error: 'Upload a banner image before defining hotspots.' }
    }
    try {
      sliceResult = await sliceBanner({ bytes: sliceBytes, mimeType: sliceMime, hotspots })
    } catch (error) {
      if (error instanceof SliceError) return { ok: false as const, status: error.status, error: error.message }
      throw error
    }
  }

  const savedWarnings = hotspotWarnings(input)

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

    // Read the current renderVersion under the lock so two concurrent saves
    // cannot both write version N+1 with different assets.
    let nextVersion = 0
    if (sliceResult) {
      const current = id
        ? await tx.emailSignature.findUnique({ where: { id }, select: { renderVersion: true } })
        : null
      nextVersion = (current?.renderVersion ?? 0) + 1
    }

    // Split the input so `hotspots` becomes an explicit `Json` write and
    // `layoutManifest` / `renderVersion` are set only when we sliced.
    const { hotspots: hotspotsIn, ...scalarInput } = input
    const hotspotWrite: Prisma.EmailSignatureUpdateInput = {
      ...scalarInput,
      hotspots: hotspotsIn as unknown as Prisma.InputJsonValue,
      layoutManifest: sliceResult
        ? (sliceResult.manifest as unknown as Prisma.InputJsonValue)
        : (hotspotsIn.length === 0 ? Prisma.JsonNull : undefined),
      ...(sliceResult ? { renderVersion: nextVersion } : {}),
      ...image,
    }
    const signature = id
      ? await tx.emailSignature.update({ where: { id }, data: hotspotWrite, select: signatureSelect })
      : await tx.emailSignature.create({
          data: {
            ...scalarInput,
            workspaceId: actor.workspaceId,
            brandId: input.brandId,
            hotspots: hotspotsIn as unknown as Prisma.InputJsonValue,
            layoutManifest: sliceResult ? (sliceResult.manifest as unknown as Prisma.InputJsonValue) : undefined,
            renderVersion: sliceResult ? nextVersion : 0,
            bannerImageData: image!.bannerImageData,
            bannerMimeType: image!.bannerMimeType,
            bannerToken: image!.bannerToken,
            bannerImageUrl: image!.bannerImageUrl,
          } satisfies Prisma.EmailSignatureUncheckedCreateInput,
          select: signatureSelect,
        })

    if (sliceResult) {
      // Old version rows are left untouched. Every already-sent email that
      // pointed at version N-1 still finds its pieces by token.
      await tx.signatureAsset.createMany({
        data: sliceResult.pieces.map(piece => ({
          workspaceId: actor.workspaceId,
          brandId: input.brandId,
          signatureId: signature.id,
          version: nextVersion,
          pieceIndex: piece.index,
          token: randomUUID(),
          mimeType: piece.mimeType,
          width: piece.imageWidth,
          height: piece.imageHeight,
          byteSize: piece.byteSize,
          sha256: piece.sha256,
          data: piece.bytes,
        })),
      })
    }
    return { ok: true as const, signature, warnings: savedWarnings, overSizeBudget: sliceResult?.overSizeBudget ?? false }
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
    // SignatureAsset rows deliberately survive the parent delete: already-sent
    // emails reference them by public token. The FK is NO ACTION and there is
    // no cascade here on purpose.
    const result = await tx.emailSignature.deleteMany({ where: { id, workspaceId: actor.workspaceId, brandId: existing.brandId } })
    return result.count ? { ok: true as const } : missing
  })
}
