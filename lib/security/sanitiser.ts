// M-02: escapeHtml prevents XSS when user-provided values are interpolated
// directly into HTML strings (e.g. transactional email templates).
const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#x27;',
}
const C0_CONTROLS_EXCEPT_WHITESPACE = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch)
}

export function stripC0Controls(value: string): string {
  return value.replace(C0_CONTROLS_EXCEPT_WHITESPACE, '')
}

export function sanitiseString(value: string): string {
  return stripC0Controls(value).replace(/\x7F/g, '').trim()
}

/**
 * Single-line header value: CR/LF and every other control character become
 * a space, so a value can never terminate its header and inject another
 * (finding 54). Use for subjects, display names and addresses — anything
 * that lands in a mail header. Multi-line fields keep using sanitiseString.
 */
export function sanitiseHeaderValue(value: string): string {
  return value
    .replace(/[\x00-\x1F\x7F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function sanitiseEmail(value: string): string {
  return sanitiseHeaderValue(value).toLowerCase()
}

export function sanitiseUrl(value: string): string {
  const cleaned = sanitiseString(value)
  try {
    const parsed = new URL(cleaned)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return ''
    return cleaned
  } catch {
    return ''
  }
}

export function stripHtml(value: string): string {
  return value.replace(/<[^>]*>/g, '').trim()
}

export function sanitiseObject<T extends Record<string, unknown>>(
  obj: T,
  keys: (keyof T)[],
): T {
  const result = { ...obj }
  for (const key of keys) {
    const val = result[key]
    if (typeof val === 'string') {
      ;(result as Record<keyof T, unknown>)[key] = sanitiseString(val)
    }
  }
  return result
}
