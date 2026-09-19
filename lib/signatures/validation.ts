import { z } from 'zod'

export const BANNER_MAX_BYTES = 2 * 1024 * 1024
export const BANNER_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const

export function isSignatureUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
  } catch { return false }
}

/** Preview on the current deployment, including local development. The saved
 * absolute URL still uses NEXT_PUBLIC_APP_URL for future email clients.
 */
export function signaturePreviewUrl(value: string): string {
  try {
    const path = new URL(value).pathname
    return /^\/api\/signature-banners\/[0-9a-f-]+$/i.test(path) ? path : value
  } catch { return value }
}

const optionalUrl = z.string().trim().max(2048).refine(
  value => !value || isSignatureUrl(value), 'Enter a full http:// or https:// URL',
).nullable().optional().transform(value => value || null)

export const signatureSchema = z.object({
  brandId: z.string().uuid('Select a brand'),
  name: z.string().trim().min(1, 'Signature name is required').max(120),
  bannerAltText: z.string().trim().max(300).default(''),
  bannerLink: optionalUrl,
  websiteUrl: optionalUrl,
  linkedinUrl: optionalUrl,
  facebookUrl: optionalUrl,
  instagramUrl: optionalUrl,
  xUrl: optionalUrl,
  showSocialLinks: z.boolean().default(true),
  isBrandDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
}).strict()

export type SignatureInput = z.infer<typeof signatureSchema>

export type SignatureSummary = SignatureInput & {
  id: string
  bannerImageUrl: string
  createdAt: string
  updatedAt: string
  brand: { id: string; name: string; status: 'ACTIVE' | 'ARCHIVED' }
}
