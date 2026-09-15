'use client'

import { useState } from 'react'
import useSWR from 'swr'
import toast from 'react-hot-toast'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { useAuth } from '@/lib/context/auth-context'
import { useBrands } from '@/lib/context/brand-context'
import { apiRequest } from '@/lib/client/api'
import type { BrandSummary } from '@/lib/client/brands'
import { getMembers, MEMBERS_KEY } from '@/lib/client/workspace'

const empty = { name: '', slug: '', websiteUrl: '', logoUrl: '' }
export default function BrandsPage() {
  const { isAdmin } = useAuth()
  const { brands, refresh } = useBrands()
  const [form, setForm] = useState(empty)
  const [editing, setEditing] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const { data, mutate } = useSWR(isAdmin ? MEMBERS_KEY : null, getMembers)
  const members = data?.data ?? []
  const change = (key: keyof typeof empty, value: string) => setForm(previous => ({ ...previous, [key]: value }))
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setSaving(true)
    const result = await apiRequest(editing ? 'PATCH' : 'POST', editing ? `/api/brands/${editing}` : '/api/brands', form)
    setSaving(false)
    if (result.error) return void toast.error(result.error)
    setForm(empty); setEditing(null); await refresh()
    toast.success('Brand saved')
  }
  const edit = (brand: BrandSummary) => {
    setEditing(brand.id)
    setForm({ name: brand.name, slug: brand.slug, logoUrl: brand.logoUrl ?? '', websiteUrl: brand.websiteUrl ?? '' })
  }
  const archive = async (brand: BrandSummary) => {
    const result = await apiRequest('PATCH', `/api/brands/${brand.id}`, { status: brand.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE' })
    if (result.error) return void toast.error(result.error)
    await refresh()
    toast.success(brand.status === 'ACTIVE' ? 'Brand archived; history retained' : 'Brand restored')
  }
  const assign = async (brandId: string, userId: string, checked: boolean) => {
    const result = await apiRequest(checked ? 'POST' : 'DELETE', `/api/brands/${brandId}/members${checked ? '' : `?userId=${encodeURIComponent(userId)}`}`, checked ? { userId } : undefined)
    if (result.error) return void toast.error(result.error)
    await mutate()
  }
  return <DashboardLayout title="Brands">
    <h1 className="text-2xl font-bold mb-2">Brands</h1>
    {!isAdmin ? <p>Brand management is available to workspace administrators.</p> : <>
      <p className="text-muted mb-6">Each brand is a permanent business identity. Campaigns and outreach belong to one brand. Archiving preserves its history.</p>
      <form onSubmit={save} className="p-5 rounded-xl border border-border bg-bg2 grid gap-4 md:grid-cols-2 mb-8">
        <h2 className="font-semibold md:col-span-2">{editing ? 'Edit brand' : 'Create brand'}</h2>
        {(Object.keys(empty) as Array<keyof typeof empty>).map(key => <label key={key} className="text-sm flex flex-col gap-1">
          {{ name: 'Name', slug: 'Slug (optional)', websiteUrl: 'Website URL (optional)', logoUrl: 'Logo URL (optional)' }[key]}
          <input required={key === 'name'} maxLength={key === 'name' ? 80 : key === 'slug' ? 64 : 2048} type={key.endsWith('Url') ? 'url' : 'text'} value={form[key]} onChange={event => change(key, event.target.value)} className="rounded-lg border border-border bg-bg text-ink p-2" />
        </label>)}
        <div className="flex gap-3 md:col-span-2">
          <button disabled={saving} className="rounded-lg bg-accent text-white px-4 py-2 disabled:opacity-50">{saving ? 'Saving…' : 'Save brand'}</button>
          {editing && <button type="button" onClick={() => { setEditing(null); setForm(empty) }}>Cancel</button>}
        </div>
      </form>
      {!brands.length && <p>Create your first brand before adding members or importing leads.</p>}
      <div className="grid gap-5 lg:grid-cols-2">
        {brands.map(brand => <section key={brand.id} className="rounded-xl border border-border bg-bg2 p-5">
          <h2 className="font-bold text-lg">{brand.name}</h2>
          <p className="text-sm text-muted">{brand.slug} · {brand.status === 'ACTIVE' ? 'Active' : 'Archived — history retained'}</p>
          <div className="flex gap-4 my-4">
            <button onClick={() => edit(brand)} className="text-accent underline">Edit</button>
            <button onClick={() => void archive(brand)} className="text-accent underline">{brand.status === 'ACTIVE' ? 'Archive' : 'Restore'}</button>
          </div>
          <fieldset className="border-t border-border pt-3">
            <legend className="text-sm font-semibold">Assigned members</legend>
            {members.filter(m => m.role === 'USER').map(member => <label key={member.id} className="flex gap-2 items-center py-1 text-sm">
              <input type="checkbox" checked={member.brandIds?.includes(brand.id) ?? false} disabled={brand.status !== 'ACTIVE' && !member.brandIds?.includes(brand.id)} onChange={event => void assign(brand.id, member.id, event.target.checked)} />
              {member.name}
            </label>)}
            <p className="text-xs text-muted mt-2">Removing access retains the member’s records. Admins can access every workspace brand.</p>
          </fieldset>
        </section>)}
      </div>
    </>}
  </DashboardLayout>
}
