import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { unsubscribeLead } from '@/lib/db/leads'
import { appBaseUrl } from '@/lib/config/appUrl'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(request.url)
  const token = searchParams.get('token')
  const appUrl = appBaseUrl()

  if (!token) {
    return NextResponse.redirect(new URL('/unsubscribed?error=invalid', appUrl))
  }

  try {
    const emailLog = await prisma.emailLog.findUnique({
      where: { unsubscribeToken: token },
      select: { leadId: true },
    })

    if (!emailLog) {
      return NextResponse.redirect(new URL('/unsubscribed?error=not-found', appUrl))
    }

    // GET never unsubscribes: mail scanners and link prefetchers follow GET
    // links without human intent. Show a confirmation page instead; only
    // the person's POST (or the RFC 8058 one-click POST) performs it.
    return NextResponse.redirect(
      new URL(`/unsubscribed?confirm=${encodeURIComponent(token)}`, appUrl),
    )
  } catch {
    return NextResponse.redirect(new URL('/unsubscribed?error=server', appUrl))
  }
}

/**
 * RFC 8058 one-click, called by the mail client — never by a person.
 *
 * Outbound messages carry `List-Unsubscribe-Post: List-Unsubscribe=One-Click`,
 * which promises the receiving provider it may unsubscribe on the reader's
 * behalf with a single POST and no confirmation step. Gmail and Yahoo verify
 * that promise; advertising it without answering POST counts against the
 * sending domain, so this handler is part of the header, not an extra.
 *
 * It answers plain status codes rather than redirecting: the caller is a
 * machine that reads the status and discards the body. Unsubscribing is
 * idempotent, so a repeated call is a 200, and an unknown token is a 404
 * without confirming whether it ever existed.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const token = new URL(request.url).searchParams.get('token')
  // Browser confirmation form (confirm=1) gets redirects; the RFC 8058
  // one-click machine POST gets plain status codes.
  let browserConfirm = false
  try {
    const form = await request.clone().formData()
    browserConfirm = form.get('confirm') === '1'
  } catch { /* one-click POSTs may have no form body */ }
  const appUrl = appBaseUrl()
  if (!token) {
    return browserConfirm
      ? NextResponse.redirect(new URL('/unsubscribed?error=invalid', appUrl), 303)
      : new NextResponse(null, { status: 400 })
  }

  try {
    const emailLog = await prisma.emailLog.findUnique({
      where: { unsubscribeToken: token },
      select: { leadId: true },
    })
    if (!emailLog) {
      return browserConfirm
        ? NextResponse.redirect(new URL('/unsubscribed?error=not-found', appUrl), 303)
        : new NextResponse(null, { status: 404 })
    }

    const lead = await unsubscribeLead(emailLog.leadId)
    if (!lead) {
      return browserConfirm
        ? NextResponse.redirect(new URL('/unsubscribed?error=not-found', appUrl), 303)
        : new NextResponse(null, { status: 404 })
    }
    return browserConfirm
      ? NextResponse.redirect(new URL('/unsubscribed?success=1', appUrl), 303)
      : new NextResponse(null, { status: 200 })
  } catch {
    // A 5xx tells the provider to try again, which is right: the reader asked
    // to stop hearing from us and we have not yet recorded it.
    return browserConfirm
      ? NextResponse.redirect(new URL('/unsubscribed?error=server', appUrl), 303)
      : new NextResponse(null, { status: 503 })
  }
}
