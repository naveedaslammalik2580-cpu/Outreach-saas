import { NextResponse, type NextRequest } from 'next/server'
import { recordEmailOpen } from '@/lib/db/emails'
import { TRANSPARENT_GIF, verifyOpenTrackingToken } from '@/lib/email/openTracking'

export const dynamic = 'force-dynamic'

/**
 * The open-tracking pixel.
 *
 * Every response is the same 1×1 transparent GIF with status 200 — for a
 * genuine token, a forged one, a repeat open or a database error alike — so the
 * endpoint reveals nothing about which emails exist or were opened, and a
 * broken image never appears in someone's inbox.
 *
 * A genuine token records the open through `recordEmailOpen`, which keeps only
 * the first open and never downgrades a replied or bounced email. The response
 * is marked uncacheable so each real open reaches us, not a cached copy.
 *
 * Public by necessity (a mail client fetches it with no session). Nothing here
 * reads or writes anything but `openedAt`, `status` and the campaign counter.
 */
export async function GET(_request: NextRequest, context: { params: Promise<{ token: string }> }): Promise<NextResponse> {
  const params = await context.params
  const rfcMessageId = verifyOpenTrackingToken(params.token)
  if (rfcMessageId) {
    try {
      await recordEmailOpen({ rfcMessageId })
    } catch (error) {
      // Never surface an error to the mail client; the pixel still loads.
      console.error('[track/open] failed to record open', error instanceof Error ? error.message : error)
    }
  }

  return new NextResponse(TRANSPARENT_GIF, {
    status: 200,
    headers: {
      'Content-Type': 'image/gif',
      'Content-Length': String(TRANSPARENT_GIF.length),
      'Cache-Control': 'no-store, no-cache, must-revalidate, private, max-age=0',
      Pragma: 'no-cache',
      Expires: '0',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex',
    },
  })
}
