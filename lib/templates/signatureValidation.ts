import { z } from 'zod'

export const BANNER_MAX_BYTES = 2 * 1024 * 1024
export const BANNER_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const
export const MAX_BANNER_PIXELS = 16_000_000 // matches sharp.limitInputPixels below

/** Public display width. Pieces are rendered at 2x for retina and downscaled by
 * the mail client. Kept next to validation so preview and slicer agree. */
export const SIGNATURE_DISPLAY_WIDTH = 600
export const SIGNATURE_PIECE_SCALE = 2
export const SIGNATURE_SIZE_WARN_BYTES = 120 * 1024

export const HOTSPOT_KINDS = ['logo', 'website', 'facebook', 'instagram', 'x', 'linkedin', 'youtube'] as const
export type HotspotKind = (typeof HOTSPOT_KINDS)[number]

/** Basic http(s) shape, no credentials. Host allowlist is enforced separately
 * per kind so a Facebook hotspot cannot silently take an arbitrary URL. */
export function isSignatureUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
  } catch { return false }
}

/** Same but https only — used for anything that reaches an email recipient. */
export function isHttpsSignatureUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password
  } catch { return false }
}

const HOST_ALLOWLISTS: Record<Exclude<HotspotKind, 'logo' | 'website'>, readonly string[]> = {
  facebook: ['facebook.com', 'fb.com'],
  instagram: ['instagram.com'],
  x: ['x.com', 'twitter.com'],
  linkedin: ['linkedin.com'],
  youtube: ['youtube.com', 'youtu.be'],
}

function hostMatches(host: string, roots: readonly string[]) {
  const clean = host.toLowerCase().replace(/^www\./, '')
  return roots.some(root => clean === root || clean.endsWith('.' + root))
}

/** True if `url` is an https URL whose host is on the allowlist for `kind`.
 * `logo` and `website` use the website allowlist (any https host). */
export function isValidSocialUrl(kind: HotspotKind, url: string): boolean {
  if (!isHttpsSignatureUrl(url)) return false
  if (kind === 'website' || kind === 'logo') return true
  try {
    return hostMatches(new URL(url).hostname, HOST_ALLOWLISTS[kind])
  } catch { return false }
}

/** Preview on the current deployment, including local development. The saved
 * absolute URL still uses NEXT_PUBLIC_APP_URL for future email clients.
 */
export function signaturePreviewUrl(value: string): string {
  try {
    const path = new URL(value).pathname
    return /^\/api\/signature-(banners|assets)\/[0-9a-f-]+$/i.test(path) ? path : value
  } catch { return value }
}

const optionalUrl = z.string().trim().max(2048).refine(
  value => !value || isSignatureUrl(value), 'Enter a full http:// or https:// URL',
).nullable().optional().transform(value => value || null)

/** Rectangle in ORIGINAL image pixel coordinates. Integer pixels only. */
export const hotspotSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(HOTSPOT_KINDS),
  x: z.number().int().min(0).max(10000),
  y: z.number().int().min(0).max(10000),
  w: z.number().int().min(8).max(10000),
  h: z.number().int().min(8).max(10000),
  /** UI only. The server treats every submitted hotspot as user-confirmed. */
  source: z.enum(['detected', 'manual']).optional(),
}).strict()

export type Hotspot = z.infer<typeof hotspotSchema>

export function rectanglesOverlap(a: Hotspot, b: Hotspot): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** Structural checks that don't need image dimensions. Full geometry checks
 * (inside the image, valid guillotine partition) happen in the slicer, which
 * has the actual dimensions. */
export const hotspotsSchema = z.array(hotspotSchema).max(16).superRefine((rows, ctx) => {
  const seen = new Set<string>()
  for (const [i, row] of rows.entries()) {
    if (seen.has(row.kind)) {
      ctx.addIssue({ code: 'custom', path: [i, 'kind'], message: `Only one ${row.kind} hotspot is allowed` })
    }
    seen.add(row.kind)
  }
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (rectanglesOverlap(rows[i]!, rows[j]!)) {
        ctx.addIssue({ code: 'custom', path: [j], message: 'Hotspots must not overlap' })
      }
    }
  }
})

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
  youtubeUrl: optionalUrl,
  showSocialLinks: z.boolean().default(true),
  isBrandDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
  hotspots: hotspotsSchema.optional().default([]),
}).strict()

export type SignatureInput = z.infer<typeof signatureSchema>

export type SignatureSummary = Omit<SignatureInput, 'hotspots'> & {
  id: string
  bannerImageUrl: string
  hotspots: Hotspot[]
  renderVersion: number
  createdAt: string
  updatedAt: string
  brand: { id: string; name: string; status: 'ACTIVE' | 'ARCHIVED' }
}

/** Map a hotspot's kind to the URL field that supplies its link.
 * logo and website both use `websiteUrl`. */
export function hotspotLinkField(kind: HotspotKind): keyof SignatureInput {
  if (kind === 'logo' || kind === 'website') return 'websiteUrl'
  return `${kind}Url` as keyof SignatureInput
}

/** Human label for a hotspot's default alt text. */
export function hotspotAltLabel(kind: HotspotKind): string {
  return kind === 'website' ? 'Website'
    : kind === 'logo' ? 'Logo'
    : kind === 'linkedin' ? 'LinkedIn'
    : kind === 'x' ? 'X'
    : kind[0]!.toUpperCase() + kind.slice(1)
}
