/**
 * Turns a stored `EmailSignature` into the HTML that goes out on a message.
 *
 * Written for mail clients, not browsers. Gmail, Outlook (the Word rendering
 * engine in particular), Apple Mail and Yahoo between them strip `<style>`
 * blocks, ignore flexbox and grid, and drop most CSS that is not on the element
 * itself — so the layout is a table, every rule is an inline `style`, and there
 * is no class anywhere.
 *
 * It stays deliberately small. A signature is appended to every outreach
 * message a workspace sends, and bulky markup with many remote references is
 * one of the cheapest ways to look like spam to a filter.
 *
 * Nothing here touches the database or the network: it takes a plain record and
 * returns strings, which is what makes it straightforward to test.
 *
 * Two rendering paths:
 *   - No hotspots (legacy): one <img> for the whole banner, optionally wrapped
 *     in one <a>, followed by a text-links row of configured social URLs. This
 *     path is byte-identical to Phase 3; changing it would break every already
 *     saved signature's rendering.
 *   - Hotspots (Phase A): nested tables of pre-sliced pieces; only pieces that
 *     match a hotspot with a valid URL are wrapped in <a>. The text-links row
 *     is suppressed because the banner already contains the icons.
 */
import { escapeHtml } from '@/lib/security/sanitiser'
import type { LayoutManifest, LayoutNode } from '@/lib/server/signatureSlicer'
import { hotspotAltLabel, isValidSocialUrl, type HotspotKind } from '@/lib/templates/signatureValidation'

export interface SignatureForRender {
  bannerToken: string
  bannerAltText?: string | null
  bannerLink?: string | null
  websiteUrl?: string | null
  linkedinUrl?: string | null
  facebookUrl?: string | null
  instagramUrl?: string | null
  xUrl?: string | null
  youtubeUrl?: string | null
  showSocialLinks?: boolean
  brandName?: string | null
  /** Present only when the signature was saved with hotspots. Legacy rows and
   * pre-hotspot signatures leave this null, and the renderer falls through to
   * the whole-banner path. */
  layoutManifest?: LayoutManifest | null
  /** Public tokens of the sliced pieces, indexed by pieceIndex. Passed
   * separately so the renderer stays pure and the manifest stays small enough
   * to be serialised into the DB without embedding secrets. */
  assetTokens?: readonly string[] | null
  /** Alternative to `assetTokens` for the in-app preview only, where the
   * pieces exist only in memory and are supplied as `data:` URIs. Never used
   * for outbound mail: a `data:` URI blows up mailbox provider sizes and is
   * stripped by some clients outright. */
  assetUrls?: readonly string[] | null
}

/** Rendered in this order in the legacy text-links row, and skipped entirely
 * when a URL is not configured. */
const SOCIAL_FIELDS = [
  ['websiteUrl', 'Website'],
  ['linkedinUrl', 'LinkedIn'],
  ['facebookUrl', 'Facebook'],
  ['instagramUrl', 'Instagram'],
  ['xUrl', 'X'],
] as const

let warnedMissingAppUrl = false
let warnedHotspotDropped = false

function bannerBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim()
  if (configured) return configured.replace(/\/+$/, '')

  if (!warnedMissingAppUrl) {
    warnedMissingAppUrl = true
    console.warn(
      '[signatureRenderer] NEXT_PUBLIC_APP_URL is not set — signature banners will be ' +
        'referenced by relative path and will not load in an email client. Set it to the ' +
        'public URL of this deployment.',
    )
  }
  return ''
}

/** Hotspot mode has no fallback to a whole-banner data URL, so a piece with a
 * relative `src` would arrive at every mail client as a broken image (the
 * `<img>` would resolve against `mail.google.com` and so on). Legacy mode
 * degraded gracefully to a single relative-src banner, which was at least
 * fetchable from anything reading through this deployment. Here the safe
 * response is to omit the signature entirely for this send rather than emit
 * an unresolvable pile of pieces. `renderSignatureHtml` returns '' in that
 * case; the send goes out without a signature block. Kept exported so tests
 * can exercise it without depending on the environment.
 */
export function hotspotModeUsable(): boolean {
  const base = bannerBaseUrl()
  if (!base) return false
  try {
    const url = new URL(base)
    return url.protocol === 'https:' && !url.username && !url.password
  } catch { return false }
}

/** The absolute, publicly fetchable URL of one signature's banner image. */
export function bannerImageUrl(bannerToken: string): string {
  return `${bannerBaseUrl()}/api/signature-banners/${bannerToken}`
}

/** The absolute, publicly fetchable URL of one signature-asset piece. */
export function signatureAssetUrl(token: string): string {
  return `${bannerBaseUrl()}/api/signature-assets/${token}`
}

function safeUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username || url.password) return null
    return trimmed
  } catch {
    return null
  }
}

/** Pick the URL that should link a hotspot of the given kind. `logo` and
 * `website` follow `websiteUrl`. Returns null when either the URL is absent or
 * the URL is not allowed for that kind. */
function hotspotUrl(signature: SignatureForRender, kind: HotspotKind): string | null {
  const raw = kind === 'website' || kind === 'logo' ? signature.websiteUrl
    : kind === 'linkedin' ? signature.linkedinUrl
    : kind === 'facebook' ? signature.facebookUrl
    : kind === 'instagram' ? signature.instagramUrl
    : kind === 'x' ? signature.xUrl
    : signature.youtubeUrl
  const url = safeUrl(raw)
  if (!url) return null
  return isValidSocialUrl(kind, url) ? url : null
}

/** Alt text for a piece. Main visual (the one carrying the configured banner
 * alt) is the first non-hotspot piece; hotspot pieces get their network name;
 * everything else is decorative (alt=""). */
function pieceAlt(
  isHotspot: boolean,
  hotspotKind: HotspotKind | null,
  isMainVisual: boolean,
  bannerAlt: string,
): string {
  if (isHotspot && hotspotKind) return hotspotAltLabel(hotspotKind)
  if (isMainVisual) return bannerAlt
  return ''
}

/** Render one leaf. Wrapped in <a> only when the hotspot has a valid URL. */
function renderLeaf(
  node: LayoutNode & { kind: 'leaf' },
  signature: SignatureForRender,
  pieceUrl: (index: number) => string | undefined,
  bannerAlt: string,
  mainVisualIndex: number,
): string {
  const src = pieceUrl(node.pieceIndex)
  if (!src) return ''
  const url = node.hotspotKind ? hotspotUrl(signature, node.hotspotKind) : null
  const alt = pieceAlt(Boolean(node.hotspotKind), node.hotspotKind, node.pieceIndex === mainVisualIndex, bannerAlt)
  const img = `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" ` +
    `width="${node.displayWidth}" height="${node.displayHeight}" ` +
    'style="display:block;border:0;outline:none;text-decoration:none" />'
  return url
    ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" ` +
      'style="display:block;text-decoration:none;border:0">' + img + '</a>'
    : img
}

/** Nested-table rendering of the guillotine tree. At every table level the
 * children's widths add to the parent's width, which keeps Outlook and Yahoo
 * from opening gaps between the pieces. */
function renderNode(
  node: LayoutNode,
  signature: SignatureForRender,
  pieceUrl: (index: number) => string | undefined,
  bannerAlt: string,
  mainVisualIndex: number,
): string {
  if (node.kind === 'leaf') {
    return renderLeaf(node, signature, pieceUrl, bannerAlt, mainVisualIndex)
  }
  const cells = node.children.map(child => {
    const rendered = renderNode(child, signature, pieceUrl, bannerAlt, mainVisualIndex)
    const cellStyle = 'padding:0;margin:0;line-height:0;font-size:0;' +
      `width:${child.displayWidth}px;` +
      (node.axis === 'horizontal' ? `height:${child.displayHeight}px;` : '')
    return `<td width="${child.displayWidth}" ${node.axis === 'horizontal' ? `height="${child.displayHeight}" ` : ''}` +
      `style="${cellStyle}">${rendered}</td>`
  })
  const body = node.axis === 'horizontal'
    ? cells.map(cell => `<tr>${cell}</tr>`).join('')
    : `<tr>${cells.join('')}</tr>`
  return '<table role="presentation" cellpadding="0" cellspacing="0" border="0" ' +
    `width="${node.displayWidth}" style="border-collapse:collapse;width:${node.displayWidth}px">` +
    `<tbody>${body}</tbody></table>`
}

/** Locate the first non-hotspot leaf; that piece carries `bannerAltText`. */
function findMainVisualIndex(node: LayoutNode): number {
  if (node.kind === 'leaf') return node.hotspotKind ? -1 : node.pieceIndex
  for (const child of node.children) {
    const found = findMainVisualIndex(child)
    if (found >= 0) return found
  }
  return -1
}

export function renderSignatureHtml(signature: SignatureForRender): string {
  const manifest = signature.layoutManifest
  const tokens = signature.assetTokens
  const previewUrls = signature.assetUrls
  const pieceUrl = tokens
    ? (index: number) => tokens[index] ? signatureAssetUrl(tokens[index]!) : undefined
    : previewUrls
      ? (index: number) => previewUrls[index]
      : () => undefined
  const hasHotspots = Boolean(manifest && manifest.tree && (
    (tokens && tokens.length) || (previewUrls && previewUrls.length)
  ))

  // ── Legacy path: byte-identical to Phase 3 ────────────────────────────────
  if (!hasHotspots) {
    const banner = signature.bannerToken?.trim()
      ? `<img src="${escapeHtml(bannerImageUrl(signature.bannerToken))}" ` +
        `alt="${escapeHtml(signature.bannerAltText?.trim() || '')}" width="600" ` +
        'style="display:block;width:100%;max-width:600px;height:auto;border:0;outline:none;text-decoration:none" />'
      : ''

    const bannerLink = safeUrl(signature.bannerLink)
    const bannerCell = banner && bannerLink
      ? `<a href="${escapeHtml(bannerLink)}" target="_blank" rel="noopener noreferrer" ` +
        'style="display:block;text-decoration:none;border:0">' + banner + '</a>'
      : banner

    const social = signature.showSocialLinks === false
      ? []
      : SOCIAL_FIELDS.flatMap(([field, label]) => {
        const url = safeUrl(signature[field])
        return url
          ? [`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" ` +
            'style="color:#666;text-decoration:none;font-size:13px;line-height:20px;' +
            `font-family:Arial,Helvetica,sans-serif">${label}</a>`]
          : []
      })

    if (!bannerCell && !social.length) return ''

    const rows = [
      bannerCell ? `<tr><td style="padding:0;line-height:0;font-size:0">${bannerCell}</td></tr>` : '',
      social.length
        ? '<tr><td style="padding:8px 0 0 0;font-family:Arial,Helvetica,sans-serif">' +
          social.join('<span style="color:#ccc;font-size:13px;line-height:20px">&nbsp;&middot;&nbsp;</span>') +
          '</td></tr>'
        : '',
    ].join('')

    return '<hr style="border:none;border-top:1px solid #eee;margin:24px 0" />' +
      '<table role="presentation" cellpadding="0" cellspacing="0" border="0" ' +
      'style="border-collapse:collapse;width:100%;max-width:600px">' +
      `<tbody>${rows}</tbody></table>`
  }

  // ── Hotspot path ──────────────────────────────────────────────────────────
  // `bannerLink` is ignored here (the individual pieces carry their own links)
  // and the text-links row is suppressed because the banner already shows the
  // icons — a second row underneath would be duplicate branding at best.
  //
  // Guard: hotspot pieces MUST reach the recipient by absolute https URL.
  // Without a valid `NEXT_PUBLIC_APP_URL` every `<img src>` would be a bare
  // path resolved against the mail client's own host, producing a stack of
  // broken images. Legacy mode degraded to a single relative-src banner the
  // reading deployment could serve; here we omit the signature outright, log
  // once, and let the send proceed without a signature block. The `assetUrls`
  // preview path is exempt — it carries data: URIs and never leaves the modal.
  const previewOnly = Boolean(previewUrls && previewUrls.length && !tokens)
  if (!previewOnly && !hotspotModeUsable()) {
    if (!warnedHotspotDropped) {
      warnedHotspotDropped = true
      console.warn('[signatureRenderer] NEXT_PUBLIC_APP_URL is not a valid absolute https URL; hotspot signatures are being dropped from outbound mail.')
    }
    return ''
  }
  const bannerAlt = signature.bannerAltText?.trim() || signature.brandName?.trim() || ''
  const mainVisualIndex = findMainVisualIndex(manifest!.tree)
  return '<hr style="border:none;border-top:1px solid #eee;margin:24px 0" />' +
    renderNode(manifest!.tree, signature, pieceUrl, bannerAlt, mainVisualIndex)
}

/**
 * The plain-text counterpart.
 *
 * Two paths, matching the HTML renderer:
 *   - Legacy (no hotspots): brand + website only, exactly as before Phase A.
 *     `youtubeUrl` may be appended when `showSocialLinks` is true and it is
 *     set, since it is the one new field the pre-Phase-A footer had no
 *     place for; every other social is intentionally left out of the legacy
 *     text footer, and adding them would change what already-live rows send.
 *   - Hotspot mode: brand + website + every configured social URL. The
 *     Phase A hotspot signature is a new object, so the fuller list is fresh
 *     behaviour rather than a regression on stored data.
 */
export function renderSignatureText(signature: SignatureForRender): string {
  const manifest = signature.layoutManifest
  const tokens = signature.assetTokens
  const previewUrls = signature.assetUrls
  const hasHotspots = Boolean(manifest && manifest.tree && (
    (tokens && tokens.length) || (previewUrls && previewUrls.length)
  ))

  const brand = signature.brandName?.trim() || ''
  const website = safeUrl(signature.websiteUrl)

  if (!hasHotspots) {
    // Legacy path — unchanged from Phase 3 apart from the optional YouTube line.
    const lines = [brand, website ?? ''].filter(Boolean)
    if (signature.showSocialLinks !== false) {
      const youtube = safeUrl(signature.youtubeUrl)
      if (youtube) lines.push(youtube)
    }
    return lines.length ? `---\n${lines.join('\n')}` : ''
  }

  const lines = [brand]
  if (website) lines.push(website)
  for (const value of [signature.linkedinUrl, signature.facebookUrl, signature.instagramUrl, signature.xUrl, signature.youtubeUrl]) {
    const url = safeUrl(value)
    if (url) lines.push(url)
  }
  const kept = lines.filter(Boolean)
  return kept.length ? `---\n${kept.join('\n')}` : ''
}
