export interface BrandSummary {
  workspaceId?: string
  id: string
  name: string
  slug: string
  status: 'ACTIVE' | 'ARCHIVED'
  logoUrl?: string | null
  websiteUrl?: string | null
  /**
   * The brand's default signature, applied to every send from this brand whose
   * sender account names none of its own. Null or absent means none.
   */
  defaultSignatureId?: string | null
}

let selectedBrand: string | undefined
export function setRequestBrand(id: string | undefined) { selectedBrand = id }
export function requestBrand() { return selectedBrand }

export function brandScopedPath(path: string): string {
  if (!selectedBrand || !/^\/api\/(leads|campaigns|batches|templates|sender-accounts|followups|emails|metrics|performance|notifications|activity)(\/|\?|$)/.test(path)) return path
  const url = new URL(path, 'http://local.invalid')
  if (!url.searchParams.has('brandId')) url.searchParams.set('brandId', selectedBrand)
  return url.pathname + url.search
}
