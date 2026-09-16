import { getCurrentUser, getDb } from './store'
let requestedBrand: string | null = null
export function withMockBrandScope<T>(brandId: string | null, work: () => T): T {
  const previous = requestedBrand
  requestedBrand = brandId === 'all' ? null : brandId
  try { return work() } finally { requestedBrand = previous }
}
export function accessibleMockBrands() {
  const user = getCurrentUser()
  if (!user) return []
  return getDb().brands.filter(brand => brand.workspaceId === user.workspaceId &&
    (user.role === 'ADMIN' || getDb().brandMemberships.some(m => m.workspaceId === user.workspaceId && m.userId === user.id && m.brandId === brand.id)))
}
export function mockBrandAccess(id: string | undefined, active = false): boolean {
  return !!id && accessibleMockBrands().some(b => b.id === id && (!active || b.status === 'ACTIVE'))
}
export function mockMemberBrandAccess(userId: string, brandId: string | undefined): boolean {
  const db = getDb(), user = db.users.find(u => u.id === userId)
  return !!user && !!brandId && db.brands.some(b => b.id === brandId && b.workspaceId === user.workspaceId && b.status === 'ACTIVE') &&
    (user.role === 'ADMIN' || db.brandMemberships.some(m => m.userId === userId && m.brandId === brandId && m.workspaceId === user.workspaceId))
}
export function mockBrandRecordVisible(row: unknown): boolean {
  if (!row || typeof row !== 'object' || !('brandId' in row) || typeof row.brandId !== 'string') return false
  return (!requestedBrand || row.brandId === requestedBrand) && mockBrandAccess(row.brandId)
}

/** Suppression is workspace-wide; selected Brand and membership never narrow it. */
export function mockAddressSuppressed(workspaceId: string, email: string): boolean {
  const normalized = email.trim().toLowerCase()
  const db = getDb()
  return db.leads.some(lead => lead.workspaceId === workspaceId && lead.email.trim().toLowerCase() === normalized && lead.unsubscribed) ||
    db.emails.some(log => log.to.trim().toLowerCase() === normalized && log.status === 'BOUNCED' &&
      db.leads.some(lead => lead.id === log.leadId && lead.workspaceId === workspaceId))
}
