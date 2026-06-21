export function sanitiseString(value: string): string {
  return value.trim().replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
}

export function sanitiseEmail(value: string): string {
  return sanitiseString(value).toLowerCase()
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
