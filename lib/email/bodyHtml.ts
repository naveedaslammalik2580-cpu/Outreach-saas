/**
 * Strips an outreach message body down to what a person could have typed in
 * Gmail.
 *
 * Cold outreach is sorted by the receiving client before anyone reads it, and
 * a message built like a newsletter — wrapper tables, a background colour, a
 * font override, a branded container — reads as bulk mail to that classifier
 * whatever the words say. A plain sequence of paragraphs with the occasional
 * bold run does not.
 *
 * The dispatch wrapper itself adds no styling, so the realistic source of all
 * of that is the template body: copy pasted out of Word, a website, or another
 * mail client brings its markup with it. This is where that gets removed.
 *
 * Deliberately *not* a sanitiser. `lib/security/sanitiser.ts` owns safety; this
 * owns presentation, and the two are kept apart so neither quietly weakens the
 * other. Dropping `<script>` here is a side effect of the allow-list, not the
 * guarantee — never treat this as the thing standing between a body and XSS.
 */

/** Formatting worth keeping. Everything else is a container or decoration. */
const KEEP = new Set(['b', 'strong', 'i', 'em', 'u', 'br', 'p', 'a', 'ul', 'ol', 'li', 'img'])

/**
 * Containers that are removed while their contents stay.
 *
 * The block-level ones leave a `<br>` behind in place of their closing tag, so
 * `<div>one</div><div>two</div>` stays two lines instead of collapsing into
 * "onetwo". The inline ones — `span`, `font`, table cells — leave nothing.
 */
const UNWRAP_BLOCK = new Set([
  'div', 'table', 'tbody', 'thead', 'tfoot', 'tr', 'section', 'article',
  'header', 'footer', 'main', 'center', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
])
const UNWRAP_INLINE = new Set(['span', 'font', 'td', 'th', 'col', 'colgroup', 'small', 'big'])

/** Removed with their contents: they carry no message text. */
const DROP_WITH_CONTENT = /<(script|style|head|title|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi

/** Only these attributes survive, per tag. Never `style`, `class` or `bgcolor`. */
const ALLOWED_ATTRIBUTES: Record<string, Set<string>> = {
  a: new Set(['href', 'target', 'rel']),
  img: new Set(['src', 'alt', 'width', 'height']),
}

function attributeValue(tag: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  if (!match) return null
  return match[2] ?? match[3] ?? match[4] ?? null
}

/** Links and image sources are limited to schemes a mail client will follow. */
function safeUrl(value: string | null, schemes: string[]): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  // Whitespace/control characters inside a URL are how scheme checks get
  // smuggled past parsers (e.g. "java\tscript:"); a real link has none.
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) return null
  try {
    const url = new URL(trimmed)
    return schemes.includes(url.protocol) && !url.username && !url.password ? trimmed : null
  } catch {
    // A relative path has no scheme to abuse, and cannot carry credentials.
    return /^[./]/.test(trimmed) ? trimmed : null
  }
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function rebuildTag(name: string, raw: string): string {
  const allowed = ALLOWED_ATTRIBUTES[name]
  if (!allowed) return `<${name}>`

  const parts: string[] = [name]
  if (name === 'a') {
    const href = safeUrl(attributeValue(raw, 'href'), ['http:', 'https:', 'mailto:'])
    if (!href) return '<a>'
    // Forced, not copied: a link in a mail body should never hand the opener a
    // window reference, and the author does not get to opt out of that.
    parts.push(`href="${escapeAttribute(href)}"`, 'target="_blank"', 'rel="noopener noreferrer"')
  } else {
    const src = safeUrl(attributeValue(raw, 'src'), ['http:', 'https:', 'cid:'])
    if (!src) return ''
    parts.push(`src="${escapeAttribute(src)}"`)
    for (const attribute of ['alt', 'width', 'height']) {
      const value = attributeValue(raw, attribute)
      if (value !== null && (attribute === 'alt' || /^\d{1,4}$/.test(value.trim()))) {
        parts.push(`${attribute}="${escapeAttribute(value)}"`)
      }
    }
  }
  return `<${parts.join(' ')}>`
}

/**
 * The message body, reduced to plain formatting.
 *
 * Text is passed through untouched — including any `&amp;` entities already in
 * it — so a body that was never HTML in the first place comes back unchanged.
 */
export function simplifyEmailHtml(html: string): string {
  if (!html) return ''

  const withoutHidden = html.replace(DROP_WITH_CONTENT, '')

  const simplified = withoutHidden.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g, (raw, rawName: string) => {
    const name = rawName.toLowerCase()
    const closing = raw.startsWith('</')

    if (KEEP.has(name)) {
      if (name === 'br') return '<br>'
      if (name === 'img') return closing ? '' : rebuildTag(name, raw)
      return closing ? `</${name}>` : rebuildTag(name, raw)
    }
    if (UNWRAP_BLOCK.has(name)) return closing ? '<br>' : ''
    if (UNWRAP_INLINE.has(name)) return ''
    // Anything unrecognised — a custom element, an Office namespace tag — is a
    // container by assumption. Its text is the message; the tag is not.
    return ''
  })

  return simplified
    // A break touching a block boundary is a gap nobody typed. It comes from
    // the newline between `</p>` and the next `<p>` in the stored template,
    // which the caller has already turned into a `<br>`.
    .replace(/<br>\s*(<\/?(?:p|ul|ol|li)\b[^>]*>)/g, '$1')
    .replace(/(<\/(?:p|ul|ol|li)>)\s*<br>/g, '$1')
    // The same gap from unwrapped nesting.
    .replace(/(?:\s*<br>\s*){3,}/g, '<br><br>')
    .replace(/^(?:\s*<br>)+/, '')
    .replace(/(?:<br>\s*)+$/, '')
    .trim()
}

const ENTITIES: Record<string, string> = {
  '&nbsp;': ' ', '&middot;': '·', '&amp;': '&', '&lt;': '<', '&gt;': '>',
  '&quot;': '"', '&#x27;': "'", '&#39;': "'",
}

/**
 * The plain-text alternative, derived from the same simplified HTML.
 *
 * Both parts of a message are compared by spam filters, and a `text/plain` part
 * containing `<p>` tags is a clear tell that one was never really written. It
 * also reaches anyone whose client shows no HTML at all, so it has to read as
 * prose rather than markup.
 */
export function htmlToPlainText(html: string): string {
  if (!html) return ''
  const text = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p\s*>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<\/li\s*>/gi, '\n')
    .replace(/<\/(?:ul|ol)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')

  return Object.entries(ENTITIES)
    .reduce((acc, [entity, char]) => acc.split(entity).join(char), text)
    .replace(/[^\S\n]+\n/g, '\n')
    .replace(/(?:\n\s*){3,}/g, '\n\n')
    .trim()
}
