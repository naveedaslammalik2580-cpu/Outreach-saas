import { errorResponse, successResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { listSignatures, saveSignature } from '@/lib/server/signatures'
import { readSignatureUpload, SignatureInputError } from '@/lib/server/signatureUpload'

export const dynamic = 'force-dynamic'

export const GET = withActor(async (request, actor) => successResponse(await listSignatures(actor, request.url)))

export const POST = withActor(async (request, actor) => {
  try {
    const { input, banner } = await readSignatureUpload(request)
    const result = await saveSignature(actor, input, banner)
    return result.ok ? successResponse(result.signature, 201) : errorResponse(result.error, result.status)
  } catch (error) {
    if (error instanceof SignatureInputError) return errorResponse(error.message)
    throw error
  }
})
