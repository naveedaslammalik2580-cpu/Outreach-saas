'use client'

import { useState } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { LeadSearchPicker, type PickedLead } from '@/components/leads/LeadSearchPicker'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { LineIcon } from '@/components/ui/LineIcon'
import { getLead, type Lead } from '@/lib/client/leads'
import { useAuth } from '@/lib/context/auth-context'

const Composer = dynamic(() => import('@/components/leads/OneOffSendModal').then(m => m.OneOffSendModal))

export function NewEmail({ refresh }: { refresh: () => void }) {
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<PickedLead | null>(null)
  const [lead, setLead] = useState<Lead | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function next() {
    if (!picked || busy) return
    setBusy(true)
    try {
      const { data } = await getLead(picked.id)
      if (!data) return setError('Could not load this lead. Try again.')
      if (data.ownerId !== user?.id) return setError('Choose one of your own leads, or open Leads to manage team emails.')
      setOpen(false)
      setLead(data)
    } catch {
      setError('Could not load this lead. Try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button onClick={() => { setPicked(null); setError(''); setOpen(true) }}><LineIcon name="plus" size={17} />New email</Button>
      <Modal isOpen={open} busy={busy} onClose={() => setOpen(false)} title="New email">
        <label htmlFor="recipient" className="mb-2 block text-sm font-medium">Choose a lead</label>
        <LeadSearchPicker id="recipient" value={picked} disabled={busy} onChange={value => { setPicked(value); setError('') }} />
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex items-center justify-between">
          <Link href="/leads" className="text-sm font-medium text-accent">Open leads</Link>
          <Button loading={busy} disabled={!picked} onClick={next}>Continue</Button>
        </div>
      </Modal>
      {lead && <Composer lead={lead} isOpen onClose={() => setLead(null)} onSuccess={refresh} />}
    </>
  )
}
