import { NextResponse, type NextRequest } from 'next/server'
import { prisma } from '@/lib/db/client'

export const dynamic = 'force-dynamic'

/** Deliberately public image-only capability URL: email clients have no session.
 * No signature metadata, tenant ids, listing, or writes are exposed here.
 */
export async function GET(_request: NextRequest, context: { params: Promise<{ token: string }> }) {
  const params = await context.params
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(params.token)) {
    return new NextResponse(null, { status: 404, headers })
  }
  try {
    const banner = await prisma.emailSignature.findUnique({
      where: { bannerToken: params.token }, select: { bannerImageData: true, bannerMimeType: true },
    })
    if (!banner) return new NextResponse(null, { status: 404, headers })
    return new NextResponse(new Uint8Array(banner.bannerImageData), { headers: { ...headers, 'Content-Type': banner.bannerMimeType } })
  } catch {
    return new NextResponse(null, { status: 503, headers })
  }
}
