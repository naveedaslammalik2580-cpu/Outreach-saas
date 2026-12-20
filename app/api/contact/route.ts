import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { getClientIp } from '@/lib/api/request'
import { consumeRateLimit, rateLimitEmailSubject } from '@/lib/security/rate-limiter'
import { sendContactEmail } from '@/lib/email/transactional'

const contactSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().email().max(254),
  message: z.string().trim().min(10).max(5000),
})

export async function POST(request: NextRequest): Promise<NextResponse> {
  const ipLimit = await consumeRateLimit('contact', getClientIp(request))
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { error: 'Too many messages. Please try again later.' },
      { status: 429 },
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
  }

  const parsed = contactSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Please check your name, email and message (at least 10 characters).' },
      { status: 400 },
    )
  }

  const emailLimit = await consumeRateLimit(
    'contact-email',
    rateLimitEmailSubject(parsed.data.email),
  )
  if (!emailLimit.allowed) {
    return NextResponse.json(
      { error: 'Too many messages. Please try again later.' },
      { status: 429 },
    )
  }

  const supportEmail = process.env.SUPPORT_EMAIL?.trim()
  if (!supportEmail) {
    return NextResponse.json(
      { error: 'Contact form is not configured yet. Please try again later.' },
      { status: 503 },
    )
  }

  const sent = await sendContactEmail({
    to: supportEmail,
    replyTo: parsed.data.email,
    name: parsed.data.name,
    message: parsed.data.message,
  })
  if (!sent) {
    return NextResponse.json(
      { error: 'Could not send your message. Please try again later.' },
      { status: 503 },
    )
  }

  return NextResponse.json({ ok: true })
}
