import { apiRequest, type ApiResponse } from './api'

export const AVATAR_KEY = 'profile-avatar'
export const AVATAR_INPUT_MAX_BYTES = 10 * 1024 * 1024
const AVATAR_SIZE = 256

export function getAvatar(): Promise<ApiResponse<{ avatarUrl: string | null }>> {
  return apiRequest('GET', '/api/profile/avatar')
}

export function uploadAvatar(dataUrl: string): Promise<ApiResponse<{ avatarUrl: string | null }>> {
  return apiRequest('PUT', '/api/profile/avatar', { dataUrl })
}

export function removeAvatar(): Promise<ApiResponse<{ avatarUrl: string | null }>> {
  return apiRequest('DELETE', '/api/profile/avatar')
}

/**
 * Checks a chosen file and turns it into a small square JPEG data URL.
 *
 * The file must be a JPG, PNG or WebP under 10 MB. It is then centre-cropped and
 * scaled to 256×256 so the stored image — returned on every page — stays a few
 * tens of kilobytes rather than megabytes. Decoding through `<img>` + canvas
 * also re-encodes the pixels, dropping any metadata in the original file.
 */
export async function prepareAvatar(file: File): Promise<{ ok: true; dataUrl: string } | { ok: false; error: string }> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return { ok: false, error: 'Choose a JPG, PNG or WebP image.' }
  if (file.size > AVATAR_INPUT_MAX_BYTES) return { ok: false, error: 'The image must be smaller than 10 MB.' }

  const source = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('read failed'))
    reader.readAsDataURL(file)
  }).catch(() => null)
  if (!source) return { ok: false, error: 'The image could not be read.' }

  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('decode failed'))
    img.src = source
  }).catch(() => null)
  if (!image || !image.naturalWidth || !image.naturalHeight) return { ok: false, error: 'The image could not be read.' }

  const side = Math.min(image.naturalWidth, image.naturalHeight)
  const canvas = document.createElement('canvas')
  canvas.width = AVATAR_SIZE
  canvas.height = AVATAR_SIZE
  const context = canvas.getContext('2d')
  if (!context) return { ok: false, error: 'The image could not be processed.' }
  context.fillStyle = '#ffffff' // PNG transparency becomes white, not black, as JPEG
  context.fillRect(0, 0, AVATAR_SIZE, AVATAR_SIZE)
  context.drawImage(
    image,
    (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side,
    0, 0, AVATAR_SIZE, AVATAR_SIZE,
  )
  return { ok: true, dataUrl: canvas.toDataURL('image/jpeg', 0.85) }
}
