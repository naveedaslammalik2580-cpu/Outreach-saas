import { NextResponse, type NextRequest } from 'next/server'
import { prisma } from '@/lib/db/client'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Phase A public asset route. One image piece per row of `SignatureAsset`,
 * addressed by unguessable token. Same public-capability posture as the
 * existing `/api/signature-banners/[token]`: no session, no CSRF, no listing,
 * no mutation, no metadata beyond the bytes themselves.
 *
 * Asset bytes never change after they are written — a new save creates a new
 * version rather than mutating an existing one — so `Cache-Control: immutable`
 * is genuinely safe here and lets mail-image proxies keep the piece.
 */
export async function GET(_request: NextRequest, context: { params: Promise<{ token: string }> }) {
  const params = await context.params
  const errorHeaders = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(params.token)) {
    return new NextResponse(null, { status: 404, headers: errorHeaders })
  }
  try {
    const asset = await prisma.signatureAsset.findUnique({
      where: { token: params.token },
      select: { data: true, mimeType: true },
    })
    if (!asset) return new NextResponse(null, { status: 404, headers: errorHeaders })
    return new NextResponse(new Uint8Array(asset.data), {
      headers: {
        'Content-Type': asset.mimeType,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable',
      },
    })
  } catch {
    return new NextResponse(null, { status: 503, headers: errorHeaders })
  }
}
