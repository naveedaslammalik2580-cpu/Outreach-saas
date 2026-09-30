import { errorResponse, successResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { readSignatureUpload, SignatureInputError } from '@/lib/server/signatureUpload'
import { sliceBanner, SliceError } from '@/lib/server/signatureSlicer'
import { hotspotWarnings } from '@/lib/server/signatures'
import { renderSignatureHtml, renderSignatureText, type SignatureForRender } from '@/lib/email/signatureRenderer'
import { prisma } from '@/lib/db/client'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Preview endpoint. Same auth, CSRF and body limits as the main signatures
 * API (both go through `withActor` and `readSignatureUpload`), but strictly
 * read-only — no database writes, no filesystem, and the sliced pieces exist
 * only in memory. Returns the exact HTML the renderer will produce, with
 * data: URIs in place of asset tokens; the caller renders it in a sandboxed
 * iframe so the preview never runs script or navigates.
 *
 * A caller with only an existing signature id and no new banner also gets a
 * preview — the endpoint reads the saved bytes but never writes.
 */
export const POST = withActor(async (request, actor) => {
  try {
    const { input, banner } = await readSignatureUpload(request)
    const hotspots = input.hotspots ?? []
    if (hotspots.length === 0) {
      // No hotspots means legacy rendering — nothing to slice. We still return
      // a preview so the modal has a single code path.
      const html = renderSignatureHtml({ bannerToken: '', ...input, brandName: null })
      const text = renderSignatureText({ bannerToken: '', ...input, brandName: null })
      return successResponse({ html, text, warnings: [] as string[], overSizeBudget: false, byteSize: 0, pieceCount: 0 })
    }

    let bytes = banner?.bytes
    let mime = banner?.mimeType
    // If no new banner uploaded, fall back to the currently saved bytes,
    // scoped by workspace + brand so a preview never crosses tenants.
    if (!bytes) {
      const idParam = new URL(request.url).searchParams.get('id')
      if (idParam) {
        const existing = await prisma.emailSignature.findFirst({
          where: { id: idParam, workspaceId: actor.workspaceId, brandId: input.brandId },
          select: { bannerImageData: true, bannerMimeType: true },
        })
        if (existing) { bytes = existing.bannerImageData as unknown as Buffer; mime = existing.bannerMimeType }
      }
    }
    if (!bytes || !mime) return errorResponse('Upload a banner image to preview hotspots.', 400)

    const sliced = await sliceBanner({ bytes, mimeType: mime, hotspots })
    const assetUrls = sliced.pieces
      .sort((a, b) => a.index - b.index)
      .map(piece => `data:${piece.mimeType};base64,${piece.bytes.toString('base64')}`)

    const render: SignatureForRender = {
      bannerToken: '',
      bannerAltText: input.bannerAltText,
      bannerLink: input.bannerLink,
      websiteUrl: input.websiteUrl,
      linkedinUrl: input.linkedinUrl,
      facebookUrl: input.facebookUrl,
      instagramUrl: input.instagramUrl,
      xUrl: input.xUrl,
      youtubeUrl: input.youtubeUrl,
      showSocialLinks: input.showSocialLinks,
      brandName: null,
      layoutManifest: sliced.manifest,
      assetUrls,
    }
    return successResponse({
      html: renderSignatureHtml(render),
      text: renderSignatureText(render),
      warnings: hotspotWarnings(input),
      overSizeBudget: sliced.overSizeBudget,
      byteSize: sliced.manifest.totalByteSize,
      pieceCount: sliced.pieces.length,
    })
  } catch (error) {
    if (error instanceof SignatureInputError) return errorResponse(error.message, 400)
    if (error instanceof SliceError) return errorResponse(error.message, error.status)
    throw error
  }
})
