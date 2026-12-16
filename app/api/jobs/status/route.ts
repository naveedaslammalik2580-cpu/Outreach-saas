import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getUserById } from '@/lib/db'
import { Role } from '@/lib/db/types'
import { successResponse, errorResponse, forbiddenResponse } from '@/lib/api/response'

const globalForCron = globalThis as unknown as { cronRegistered: boolean }

const JOB_SCHEDULE = [
  { name: 'send-campaigns',     schedule: '*/5 * * * *'  },
  { name: 'warmup-checker',     schedule: '0 * * * *'    },
  { name: 'reset-daily-limits', schedule: '0 0 * * *'    },
  { name: 'retry-emails',       schedule: '*/15 * * * *' },
]

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const user = await getUserById(ctx.userId)
      if (!user || user.role !== Role.ADMIN) return forbiddenResponse()

      return successResponse({
        schedulerActive: globalForCron.cronRegistered === true,
        environment: process.env.NODE_ENV,
        jobs: JOB_SCHEDULE,
      })
    } catch {
      return errorResponse('Failed to fetch job status', 500)
    }
  })(request)
}
