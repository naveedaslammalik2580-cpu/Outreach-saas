import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'

export const dynamic = 'force-dynamic'

// M-08: Health check endpoint for Azure load-balancer probes and uptime monitors.
// Returns 200 when the DB is reachable, 503 otherwise.
// No auth required — load balancers probe this without credentials.
export async function GET(): Promise<NextResponse> {
  let dbOk = false
  try {
    await prisma.$queryRaw`SELECT 1`
    dbOk = true
  } catch {
    dbOk = false
  }
  return NextResponse.json(
    { status: dbOk ? 'ok' : 'error', database: dbOk ? 'ok' : 'error' },
    { status: dbOk ? 200 : 503 },
  )
}
