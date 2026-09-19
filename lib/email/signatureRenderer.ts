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
 */
import { escapeHtml } from '@/lib/security/sanitiser'

/**
 * The fields a signature needs to render.
 *
 * Structural, not a Prisma type, for two reasons: the banner *bytes* must never
 * be pulled into a send path that only needs a URL, and a caller should be able
 * to render a record it assembled itself. `brandName` comes from the signature's
 * brand and is the company name in the plain-text footer.
 */
export interface SignatureForRender {
  bannerToken: string
  bannerAltText?: string | null
  bannerLink?: string | null
  websiteUrl?: string | null
  linkedinUrl?: string | null
  facebookUrl?: string | null
  instagramUrl?: string | null
  xUrl?: string | null
  showSocialLinks?: boolean
  brandName?: string | null
}

/** Rendered in this order, and skipped entirely when not configured. */
const SOCIAL_FIELDS = [
  ['websiteUrl', 'Website'],
  ['linkedinUrl', 'LinkedIn'],
  ['facebookUrl', 'Facebook'],
  ['instagramUrl', 'Instagram'],
  ['xUrl', 'X'],
] as const

let warnedMissingAppUrl = false

/**
 * The public base for the banner URL, or '' when none is configured.
 *
 * Deliberately *not* `appBaseUrl()`. That helper falls back to
 * `http://localhost:3000`, which is the right answer for a link the recipient
 * clicks — a visibly broken link is better than a silently wrong one — but the
 * wrong answer for an `<img src>`: a localhost URL in a mail client resolves to
 * the *reader's* machine and loads nothing at all. A relative path at least
 * still works when the message is viewed through anything served from this
 * deployment, so that is what an unset variable produces here.
 */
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

/** The absolute, publicly fetchable URL of one signature's banner image. */
export function bannerImageUrl(bannerToken: string): string {
  return `${bannerBaseUrl()}/api/signature-banners/${bannerToken}`
}

/**
 * A link is emitted only if it is a real http(s) URL.
 *
 * Phase 1 validation already refuses anything else on the way in, so this is a
 * second line rather than the first: a row written before that validation
 * existed, or edited around the API, must not be able to put `javascript:` into
 * an anchor that thousands of recipients are about to receive.
 */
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

/**
 * The signature block appended to an outbound HTML body.
 *
 * Returns '' when there is nothing worth showing, so the caller can append it
 * unconditionally.
 */
export function renderSignatureHtml(signature: SignatureForRender): string {
  const banner = signature.bannerToken?.trim()
    ? `<img src="${escapeHtml(bannerImageUrl(signature.bannerToken))}" ` +
      `alt="${escapeHtml(signature.bannerAltText?.trim() || '')}" width="600" ` +
      'style="display:block;width:100%;max-width:600px;height:auto;border:0;outline:none;text-decoration:none" />'
    : ''

  // Wrapped only when a destination is configured; a bare image otherwise.
  const bannerLink = safeUrl(signature.bannerLink)
  const bannerCell = banner && bannerLink
    ? `<a href="${escapeHtml(bannerLink)}" target="_blank" rel="noopener noreferrer" ` +
      'style="display:block;text-decoration:none;border:0">' + banner + '</a>'
    : banner

  // Text links, not icon images. Every major client blocks remote images by
  // default for an unknown sender, and an icon row is exactly the case where
  // that leaves a line of broken-image boxes; a text link degrades to legible
  // text instead. It is also five fewer remote fetches per message.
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

  // A single-column table. `border-collapse` and the explicit zero padding keep
  // Outlook from inserting its own spacing around the cells.
  const rows = [
    bannerCell ? `<tr><td style="padding:0;line-height:0;font-size:0">${bannerCell}</td></tr>` : '',
    social.length
      ? '<tr><td style="padding:8px 0 0 0;font-family:Arial,Helvetica,sans-serif">' +
        // A separator between links rather than a nested table: fewer elements,
        // and it wraps naturally on a narrow screen.
        social.join('<span style="color:#ccc;font-size:13px;line-height:20px">&nbsp;&middot;&nbsp;</span>') +
        '</td></tr>'
      : '',
  ].join('')

  return '<hr style="border:none;border-top:1px solid #eee;margin:24px 0" />' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" ' +
    'style="border-collapse:collapse;width:100%;max-width:600px">' +
    `<tbody>${rows}</tbody></table>`
}

/**
 * The plain-text counterpart.
 *
 * The text part of a message is read by people whose client shows no HTML at
 * all, and by spam filters comparing the two parts. Neither is served by a
 * transcription of the markup, so this is just the company and its website.
 * Returns '' when neither is known.
 */
export function renderSignatureText(signature: SignatureForRender): string {
  const lines = [signature.brandName?.trim() || '', safeUrl(signature.websiteUrl) ?? ''].filter(Boolean)
  return lines.length ? `---\n${lines.join('\n')}` : ''
}
