import { withActor } from '@/lib/server/route'
import { replyTrackingStatus } from '@/lib/server/replyTracking'
import { successResponse } from '@/lib/api/response'

export const dynamic = 'force-dynamic'

export const GET = withActor(async (_request, actor) => {
  const response = successResponse(await replyTrackingStatus(actor))
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
