import { withActor } from '@/lib/server/route'
import { resolveBrandContext, scopedBrandIds } from '@/lib/server/brandAccess'
import { successResponse } from '@/lib/api/response'
import { getToday } from '@/lib/server/today'

export const dynamic = 'force-dynamic'

export const GET = withActor(async (req, actor) => {
  const brands = await resolveBrandContext(actor, req.url)
  return successResponse(await getToday(actor, scopedBrandIds(brands)))
})
