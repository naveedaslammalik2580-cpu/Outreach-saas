import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'
import { unsubscribeLead } from '@/lib/db/leads'
import { appBaseUrl } from '@/lib/config/appUrl'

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

    await unsubscribeLead(emailLog.leadId)

    return NextResponse.redirect(new URL('/unsubscribed', appUrl))
  } catch {
    return NextResponse.redirect(new URL('/unsubscribed?error=server', appUrl))
  }
}
