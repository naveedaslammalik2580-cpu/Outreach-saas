import type { NextRequest } from 'next/server'
import { errorResponse, successResponse } from '@/lib/api/response'
import { withActor } from '@/lib/server/route'
import { deleteSignature, saveSignature } from '@/lib/server/signatures'
import { readSignatureUpload, SignatureInputError } from '@/lib/server/signatureUpload'

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const params = await context.params
  return withActor(async (req, actor) => {
    try {
      const { input, banner } = await readSignatureUpload(req)
      const result = await saveSignature(actor, input, banner, params.id)
      return result.ok ? successResponse(result.signature) : errorResponse(result.error, result.status)
    } catch (error) {
      if (error instanceof SignatureInputError) return errorResponse(error.message)
      throw error
    }
  })(request)
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const params = await context.params
  return withActor(async (_req, actor) => {
    const result = await deleteSignature(actor, params.id)
    return result.ok ? successResponse({ deleted: true }) : errorResponse(result.error, result.status)
  })(request)
}
