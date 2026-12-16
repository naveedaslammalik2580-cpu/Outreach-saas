import type { NextRequest } from 'next/server'
import { BANNER_MAX_BYTES, BANNER_TYPES, signatureSchema, type SignatureInput } from '@/lib/templates/signatureValidation'

export type SignatureBanner = { bytes: Buffer; mimeType: string }
export class SignatureInputError extends Error {}

/** Check bytes as well as the declared MIME type; SVG/HTML is never accepted. */
export function validateSignatureBanner(bytes: Buffer, mimeType: string): SignatureBanner {
  if (!bytes.length || bytes.length > BANNER_MAX_BYTES) {
    throw new SignatureInputError('Upload an image no larger than 2 MB.')
  }
  const png = bytes.length >= 45 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0 &&
    bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND'
  const jpeg = bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 &&
    bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217
  const webp = bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP' && bytes.readUInt32LE(4) + 8 === bytes.length &&
    ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16))
  if (!(mimeType === 'image/png' && png || mimeType === 'image/jpeg' && jpeg || mimeType === 'image/webp' && webp)) {
    throw new SignatureInputError('Upload a valid PNG, JPG, or WebP image matching its file type.')
  }
  return { bytes, mimeType }
}

/** Bound actual streamed bytes before multipart parsing, even without Content-Length. */
export async function readSignatureUpload(request: NextRequest): Promise<{ input: SignatureInput; banner?: SignatureBanner }> {
  const maxRequestBytes = BANNER_MAX_BYTES + 64 * 1024
  if (!request.headers.get('content-type')?.startsWith('multipart/form-data;')) {
    throw new SignatureInputError('Submit the signature as a file upload.')
  }
  if (Number(request.headers.get('content-length')) > maxRequestBytes) {
    throw new SignatureInputError('Upload an image no larger than 2 MB.')
  }
  const reader = request.body?.getReader()
  if (!reader) throw new SignatureInputError('No signature was provided.')
  const chunks: Buffer[] = []
  let size = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > maxRequestBytes) {
        await reader.cancel()
        throw new SignatureInputError('Upload an image no larger than 2 MB.')
      }
      chunks.push(Buffer.from(part.value))
    }
  } finally { reader.releaseLock() }
  let form: FormData
  try {
    form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': request.headers.get('content-type')! } }).formData()
  } catch { throw new SignatureInputError('Invalid file upload.') }
  if (form.getAll('metadata').length !== 1 || form.getAll('banner').length > 1 ||
    Array.from(form.keys()).some(key => key !== 'metadata' && key !== 'banner')) {
    throw new SignatureInputError('Invalid signature fields.')
  }
  let metadata: unknown
  try { metadata = JSON.parse(String(form.get('metadata'))) }
  catch { throw new SignatureInputError('Invalid signature fields.') }
  const parsed = signatureSchema.safeParse(metadata)
  if (!parsed.success) throw new SignatureInputError(parsed.error.errors[0]?.message ?? 'Invalid signature fields.')
  const file = form.get('banner')
  if (file === null) return { input: parsed.data }
  if (typeof file === 'string' || !BANNER_TYPES.some(type => type === file.type) || !/\.(png|jpe?g|webp)$/i.test(file.name)) {
    throw new SignatureInputError('Upload a PNG, JPG, or WebP file.')
  }
  return { input: parsed.data, banner: validateSignatureBanner(Buffer.from(await file.arrayBuffer()), file.type) }
}
