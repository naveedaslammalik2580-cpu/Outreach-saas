import { NextResponse, type NextRequest } from 'next/server'
import { recordEmailClick } from '@/lib/db/emails'
import { verifyClickTrackingToken } from '@/lib/email/clickTracking'

export const dynamic = 'force-dynamic'

/**
 * The click-tracking redirect.
 *
 * The destination lives inside the signed token (see
 * `lib/email/clickTracking.ts`), never in a query parameter, so this endpoint
 * cannot be used as an open redirect: it only ever forwards to a URL we put
 * in an email ourselves. A forged or edited token gets a plain 404 and
 * records nothing.
 *
 * A genuine click is recorded through `recordEmailClick` — first click wins,
 * status never downgrades — and the visitor is sent on with a 302. Recording
 * failures never block the redirect: the reader clicked to reach the page.
 *
 * Prefetch/prerender requests (a browser or mail client fetching ahead, not a
 * person clicking) are redirected without recording, matching how the open
 * pixel treats machine fetches as far as it can tell. HEAD is answered
 * without recording, for link checkers.
 *
 * Public by necessity (a mail client follows it with no session). Nothing here
 * reads or writes anything but `clickedAt`, `openedAt`, `status` and the
 * campaign counter.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ token: string }> }): Promise<NextResponse> {
  const params = await context.params
  const target = verifyClickTrackingToken(params.token)
  if (!target) return new NextResponse(null, { status: 404 })

  const purpose = `${request.headers.get('purpose') ?? ''} ${request.headers.get('sec-purpose') ?? ''}`.toLowerCase()
  const isPrefetch = purpose.includes('prefetch') || purpose.includes('prerender')

  if (!isPrefetch) {
    try {
      await recordEmailClick({ rfcMessageId: target.rfcMessageId })
    } catch (error) {
      // Never surface an error to the reader; the redirect still happens.
      console.error('[track/click] failed to record click', error instanceof Error ? error.message : error)
    }
  }

  return NextResponse.redirect(target.url, {
    status: 302,
    headers: {
      'Cache-Control': 'no-store, private',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex',
    },
  })
}

export async function HEAD(_request: NextRequest, context: { params: Promise<{ token: string }> }): Promise<NextResponse> {
  const params = await context.params
  // Link checkers probe with HEAD; answer without recording a click.
  return new NextResponse(null, { status: verifyClickTrackingToken(params.token) ? 200 : 404 })
}
