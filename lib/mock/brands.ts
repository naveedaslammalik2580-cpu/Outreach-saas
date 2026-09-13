import { getCurrentUser, getDb, nextId } from './store'
import { accessibleMockBrands } from './brandScope'
import { asRecord, str, ok, fail, forbidden, notFound, type MockResult } from './handlers/shared'

export function handleBrands(method: string, path: string, params: URLSearchParams, body: unknown): MockResult | null {
  if (!path.startsWith('/api/brands')) return null
  const user = getCurrentUser()
  if (!user) return fail('Unauthorized', 401)
  const db = getDb(), rec = asRecord(body)
  if (path === '/api/brands' && method === 'GET') return ok(accessibleMockBrands())
  if (user.role !== 'ADMIN') return forbidden()
  if (path === '/api/brands' && method === 'POST') {
    const name = str(rec, 'name')?.trim() ?? ''
    const slug = (str(rec, 'slug') || name).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '')
    if (!name || !slug) return fail('Brand name and slug are required', 400)
    if (db.brands.some(b => b.workspaceId === user.workspaceId && b.slug === slug)) return fail('Duplicate brand slug', 409)
    const brand = { id: nextId('brand'), workspaceId: user.workspaceId, name, slug, status: 'ACTIVE' as const, logoUrl: str(rec, 'logoUrl') ?? null, websiteUrl: str(rec, 'websiteUrl') ?? null }
    db.brands.push(brand)
    return ok(brand, 201)
  }
  const match = /^\/api\/brands\/([^/]+)(\/members)?$/.exec(path)
  if (!match) return notFound('Brand')
  const brand = db.brands.find(b => b.id === match[1] && b.workspaceId === user.workspaceId)
  if (!brand) return notFound('Brand')
  if (!match[2]) {
    if (method === 'GET') return ok(brand)
    if (method === 'PATCH') {
      const name = str(rec, 'name'), slugInput = str(rec, 'slug'), status = str(rec, 'status')
      if (name !== undefined && !name.trim()) return fail('Brand name required', 400)
      const slug = slugInput === undefined ? brand.slug : slugInput.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '')
      if (!slug || (status && status !== 'ACTIVE' && status !== 'ARCHIVED')) return fail('Invalid brand', 400)
      if (db.brands.some(b => b.id !== brand.id && b.workspaceId === user.workspaceId && b.slug === slug)) return fail('Duplicate brand slug', 409)
      if (name !== undefined) brand.name = name.trim()
      brand.slug = slug
      if (status === 'ACTIVE' || status === 'ARCHIVED') brand.status = status
      if (str(rec, 'websiteUrl') !== undefined) brand.websiteUrl = str(rec, 'websiteUrl')
      if (str(rec, 'logoUrl') !== undefined) brand.logoUrl = str(rec, 'logoUrl')
      return ok(brand)
    }
    return fail('Use archive to preserve brand history', 409)
  }
  if (method === 'GET') return ok(db.users.filter(u => db.brandMemberships.some(m => m.brandId === brand.id && m.userId === u.id)))
  const member = db.users.find(u => u.id === (str(rec, 'userId') ?? params.get('userId')) && u.workspaceId === user.workspaceId)
  if (!member) return notFound('Member')
  const exists = db.brandMemberships.some(m => m.brandId === brand.id && m.userId === member.id)
  if (method === 'POST') {
    if (exists || brand.status !== 'ACTIVE') return fail('Duplicate or inactive assignment', 409)
    db.brandMemberships.push({ brandId: brand.id, userId: member.id, workspaceId: user.workspaceId })
  } else if (method === 'DELETE') db.brandMemberships = db.brandMemberships.filter(m => !(m.brandId === brand.id && m.userId === member.id))
  else return fail('Method not allowed', 405)
  member.brandIds = db.brandMemberships.filter(m => m.userId === member.id).map(m => m.brandId)
  return ok({ brandId: brand.id, userId: member.id })
}
