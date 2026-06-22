export function normalizeProviderMessageId(id: string | null | undefined): string | null {
  if (!id) return null
  const trimmed = id.trim().replace(/^<+/, '').replace(/>+$/, '').trim()
  return trimmed.length ? trimmed.toLowerCase() : null
}
