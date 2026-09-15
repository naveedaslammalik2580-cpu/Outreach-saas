/**
 * Validation for profile photos stored as data URLs.
 *
 * The value goes back into an `<img src>` for every viewer of the top bar, so it
 * is checked strictly rather than trusted from the browser:
 *   - only `data:image/png;base64,` or `data:image/jpeg;base64,`;
 *   - valid base64, decoding to at most 2 MB;
 *   - the decoded bytes must start with the PNG or JPEG signature, and match
 *     the declared type — a renamed file or an SVG with script cannot pass.
 */

export const AVATAR_MAX_BYTES = 2 * 1024 * 1024

const PREFIX = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff]

export type AvatarCheck = { ok: true; dataUrl: string } | { ok: false; error: string }

export function validateAvatarDataUrl(input: unknown): AvatarCheck {
  if (typeof input !== 'string' || input.length === 0) return { ok: false, error: 'No image was provided.' }
  // Base64 is 4/3 the size of the bytes it encodes; reject oversize before decoding.
  if (input.length > Math.ceil((AVATAR_MAX_BYTES * 4) / 3) + 64) {
    return { ok: false, error: 'The image must be smaller than 2 MB.' }
  }
  const match = PREFIX.exec(input)
  if (!match) return { ok: false, error: 'Upload a JPG or PNG image.' }

  const [, type, base64] = match
  const bytes = Buffer.from(base64!, 'base64')
  if (bytes.length === 0) return { ok: false, error: 'The image could not be read.' }
  if (bytes.length > AVATAR_MAX_BYTES) return { ok: false, error: 'The image must be smaller than 2 MB.' }

  const signature = type === 'png' ? PNG_SIGNATURE : JPEG_SIGNATURE
  if (!signature.every((byte, i) => bytes[i] === byte)) {
    return { ok: false, error: 'The file is not a valid JPG or PNG image.' }
  }
  return { ok: true, dataUrl: input }
}
