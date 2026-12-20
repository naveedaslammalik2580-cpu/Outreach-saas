'use client'

import { useRef, useState } from 'react'
import useSWR from 'swr'
import toast from 'react-hot-toast'
import { Input } from '@/components/ui/Input'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { useAuth } from '@/lib/context/auth-context'
import { useBrands } from '@/lib/context/brand-context'
import { apiRequest } from '@/lib/client/api'
import type { BrandSummary } from '@/lib/client/brands'
import { getMembers, MEMBERS_KEY } from '@/lib/client/workspace'
import { SignatureSelect } from '@/components/signatures/SignatureSelect'

/**
 * No slug field: the server derives it from the name (`normalizeBrandSlug`) on
 * create, and an edit that sends no slug leaves the stored one unchanged.
 */
const empty = { name: '', websiteUrl: '', logoUrl: '' }
type BrandForm = typeof empty

/** The Brands tab of the admin Settings page. */
export function BrandsPanel() {
  const { isAdmin } = useAuth()
  const { brands, refresh } = useBrands()
  const [form, setForm] = useState<BrandForm>(empty)
  const [editing, setEditing] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [signingBrand, setSigningBrand] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const { data, mutate } = useSWR(isAdmin ? MEMBERS_KEY : null, getMembers)
  const members = data?.data ?? []

  const change = (key: keyof BrandForm) => (value: string) => setForm((previous) => ({ ...previous, [key]: value }))

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!form.name.trim()) return void toast.error('Enter a brand name')
    setSaving(true)
    const payload = {
      name: form.name.trim(),
      websiteUrl: form.websiteUrl.trim(),
      logoUrl: form.logoUrl.trim(),
    }
    const result = await apiRequest(editing ? 'PATCH' : 'POST', editing ? `/api/brands/${editing}` : '/api/brands', payload)
    setSaving(false)
    if (result.error) return void toast.error(result.error)
    setForm(empty)
    setEditing(null)
    await refresh()
    toast.success('Brand saved')
  }

  const edit = (brand: BrandSummary) => {
    setEditing(brand.id)
    setForm({ name: brand.name, logoUrl: brand.logoUrl ?? '', websiteUrl: brand.websiteUrl ?? '' })
    // The form sits above the brand cards; without this, clicking Edit on a
    // card below the fold looked like nothing happened.
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    formRef.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
  }

  const archive = async (brand: BrandSummary) => {
    const result = await apiRequest('PATCH', `/api/brands/${brand.id}`, { status: brand.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE' })
    if (result.error) return void toast.error(result.error)
    await refresh()
    toast.success(brand.status === 'ACTIVE' ? 'Brand archived; history retained' : 'Brand restored')
  }

  /**
   * The brand's default signature, applied to every send from this brand whose
   * sender account names none of its own.
   *
   * Saved on change rather than through the form above: that form is shared
   * between create and edit, and a brand being created has no id yet — so no
   * signature of its own to choose from.
   */
  const setDefaultSignature = async (brandId: string, signatureId: string | null) => {
    setSigningBrand(brandId)
    const result = await apiRequest('PATCH', `/api/brands/${brandId}`, { defaultSignatureId: signatureId })
    setSigningBrand(null)
    if (result.error) return void toast.error(result.error)
    await refresh()
    toast.success(signatureId ? 'Default signature updated' : 'Default signature cleared')
  }

  const assign = async (brandId: string, userId: string, checked: boolean) => {
    const result = await apiRequest(
      checked ? 'POST' : 'DELETE',
      `/api/brands/${brandId}/members${checked ? '' : `?userId=${encodeURIComponent(userId)}`}`,
      checked ? { userId } : undefined,
    )
    if (result.error) return void toast.error(result.error)
    await mutate()
  }

  return (
    <>
      {!isAdmin ? (
        <p className="text-sm text-muted">Brand management is available to workspace administrators.</p>
      ) : (
        <div className="space-y-8">
          <form ref={formRef} onSubmit={save} className="rounded-card border border-border bg-bg2 p-6">
            <h2 className="text-lg font-semibold text-ink mb-4">{editing ? 'Edit brand' : 'Create brand'}</h2>
            <div className="grid gap-4 md:grid-cols-2">
              <Input label="Name" required value={form.name} onChange={change('name')} />
              <Input label="Website URL" type="url" placeholder="Optional" value={form.websiteUrl} onChange={change('websiteUrl')} />
              <Input label="Logo URL" type="url" placeholder="Optional" value={form.logoUrl} onChange={change('logoUrl')} />
            </div>
            <div className="flex gap-2 mt-6">
              <Button type="submit" loading={saving}>{saving ? 'Saving…' : 'Save brand'}</Button>
              {editing && (
                <Button variant="secondary" onClick={() => { setEditing(null); setForm(empty) }}>Cancel</Button>
              )}
            </div>
          </form>

          {!brands.length && (
            <p className="text-sm text-muted">Create your first brand before adding members or importing leads.</p>
          )}

          <div className="grid gap-6 lg:grid-cols-2">
            {brands.map((brand) => (
              <section key={brand.id} className="rounded-card border border-border bg-bg2 p-6">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <h2 className="text-lg font-semibold text-ink truncate">{brand.name}</h2>
                    {brand.status === 'ACTIVE'
                      ? <Badge variant="success" label="Active" />
                      : <Badge variant="neutral" label="Archived" />}
                  </div>
                  <div className="flex gap-2 shrink-0">
                    <Button variant="secondary" size="sm" onClick={() => edit(brand)}>Edit</Button>
                    {brand.status === 'ACTIVE'
                      ? <Button variant="warning" size="sm" onClick={() => void archive(brand)}>Archive</Button>
                      : <Button variant="secondary" size="sm" onClick={() => void archive(brand)}>Restore</Button>}
                  </div>
                </div>
                {brand.status !== 'ACTIVE' && (
                  <p className="text-xs text-muted mt-1">History retained.</p>
                )}

                <div className="border-t border-border pt-4 mt-4">
                  <SignatureSelect
                    label="Default signature"
                    brandId={brand.id}
                    value={brand.defaultSignatureId ?? null}
                    onChange={(signatureId) => void setDefaultSignature(brand.id, signatureId)}
                    noneLabel="No Signature"
                    help="Used for every send from this brand unless the sender account picks its own."
                    disabled={signingBrand === brand.id}
                  />
                </div>

                <fieldset className="border-t border-border pt-4 mt-4">
                  <legend className="text-xs font-medium uppercase tracking-wide text-muted">Assigned members</legend>
                  <div className="mt-2 space-y-1">
                    {members.filter((m) => m.role === 'USER').map((member) => (
                      <label key={member.id} className="flex gap-2 items-center py-1 text-sm text-ink">
                        <input
                          type="checkbox"
                          checked={member.brandIds?.includes(brand.id) ?? false}
                          disabled={brand.status !== 'ACTIVE' && !member.brandIds?.includes(brand.id)}
                          onChange={(event) => void assign(brand.id, member.id, event.target.checked)}
                        />
                        {member.name}
                      </label>
                    ))}
                  </div>
                  <p className="text-xs text-muted mt-3">Removing access retains the member’s records. Admins can access every workspace brand.</p>
                </fieldset>
              </section>
            ))}
          </div>
        </div>
      )}
    </>
  )
}
