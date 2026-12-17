import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db/client'

export const dynamic = 'force-dynamic'

// M-08: Health check endpoint for Azure load-balancer probes and uptime monitors.
// Returns 200 when the DB is reachable, 503 otherwise.
// No auth required — load balancers probe this without credentials.
export async function GET(): Promise<NextResponse> {
  const start = Date.now()
  let dbOk = false
  let dbError: string | undefined

  try {
    await prisma.$queryRaw`SELECT 1`
    dbOk = true
  } catch (err) {
    dbError = err instanceof Error ? err.message : 'unknown'
  }

  const latencyMs = Date.now() - start
  const status = dbOk ? 200 : 503

  return NextResponse.json(
    {
      status: dbOk ? 'ok' : 'degraded',
      checks: {
        database: dbOk ? 'ok' : 'error',
        ...(dbError ? { databaseError: dbError } : {}),
      },
      latencyMs,
      timestamp: new Date().toISOString(),
    },
    { status },
  )
}
