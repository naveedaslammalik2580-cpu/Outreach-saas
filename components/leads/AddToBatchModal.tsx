'use client'

/**
 * Enrols leads into automated outreach — the primary action on a lead.
 *
 * Offers the editable batches the owner already has, or a new one. Approved and
 * running batches are deliberately not offered: their owner approved a specific
 * list, so new names go into something that still needs reviewing.
 */
import { useMemo, useState } from 'react'
import useSWR from 'swr'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Spinner } from '@/components/ui/Spinner'
import { addLeadsToBatch, createBatch, listBatches } from '@/lib/client/batches'
import { BATCH_STATE_META } from '@/lib/workflow/types'
import toast from 'react-hot-toast'

interface Props {
  isOpen: boolean
  onClose: () => void
  /** Leads to enrol. All must belong to `ownerId`. */
  leadIds: string[]
  ownerId: string
  ownerName?: string
  onDone?: (batchId: string) => void
}

/** Only these states may take new recipients. */
const EDITABLE = new Set(['DRAFT', 'READY_FOR_REVIEW'])

const FIELD =
  'w-full rounded-lg bg-bg2 border border-border text-ink px-3 py-2 text-sm outline-none focus:border-accent'

export function AddToBatchModal({
  isOpen,
  onClose,
  leadIds,
  ownerId,
  ownerName,
  onDone,
}: Props) {
  const [choice, setChoice] = useState<'existing' | 'new'>('new')
  const [batchId, setBatchId] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // The request is the same for every owner (filtered below), so the key is too.
  const { data, isLoading } = useSWR(isOpen ? 'batches-editable-100' : null, () =>
    listBatches({ limit: 100 }),
  )

  const editable = useMemo(
    () =>
      (data?.data?.items ?? []).filter(
        (b) => EDITABLE.has(b.state) && b.ownerId === ownerId,
      ),
    [data?.data?.items, ownerId],
  )

  async function submit() {
    setError('')
    setBusy(true)

    if (choice === 'existing') {
      const target = batchId || editable[0]?.id
      if (!target) { setError('Choose a batch.'); setBusy(false); return }
      const { data: result, error: err } = await addLeadsToBatch(target, leadIds)
      setBusy(false)
      if (err) { setError(err); return }

      const added = result?.added ?? 0
      const skipped = [...(result?.duplicates ?? []), ...(result?.overlapping ?? [])]
      toast.success(`${added} lead${added === 1 ? '' : 's'} added to the batch`)
      if (skipped.length > 0) {
        toast(`Skipped ${skipped.length}: already enrolled or in another running sequence.`, {
          icon: '⚠',
        })
      }
      onDone?.(target)
      onClose()
      return
    }

    const label = name.trim() || `Outreach — ${new Date().toLocaleDateString()}`
    const { data: created, error: err } = await createBatch({
      name: label,
      leadIds,
      ownerId,
    })
    setBusy(false)
    if (err) { setError(err); return }
    toast.success('Batch created and ready for review')
    if (created) onDone?.(created.id)
    onClose()
  }

  const count = leadIds.length

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Add to automated outreach" size="md">
      <div className="space-y-4">
        <p className="text-sm text-muted">
          {count} lead{count === 1 ? '' : 's'}
          {ownerName ? ` owned by ${ownerName}` : ''} will be prepared for review. Nothing sends
          until the batch is approved.
        </p>

        {isLoading ? (
          <div className="py-6 flex justify-center"><Spinner /></div>
        ) : (
          <fieldset className="space-y-3">
            <legend className="sr-only">Choose where these leads go</legend>

            <label className="flex items-start gap-2 text-sm text-ink">
              <input
                type="radio"
                name="batch-target"
                className="mt-1"
                checked={choice === 'new'}
                onChange={() => setChoice('new')}
              />
              <span>
                Create a new batch
                <input
                  className={`${FIELD} mt-2`}
                  placeholder="Batch name (optional)"
                  aria-label="New batch name"
                  value={name}
                  onFocus={() => setChoice('new')}
                  onChange={(e) => setName(e.target.value)}
                />
              </span>
            </label>

            <label className="flex items-start gap-2 text-sm text-ink">
              <input
                type="radio"
                name="batch-target"
                className="mt-1"
                disabled={editable.length === 0}
                checked={choice === 'existing'}
                onChange={() => setChoice('existing')}
              />
              <span className="flex-1">
                Add to a batch still being reviewed
                {editable.length === 0 ? (
                  <span className="block text-xs text-muted mt-1">
                    No editable batches. Approved and running batches cannot take new recipients.
                  </span>
                ) : (
                  <select
                    className={`${FIELD} mt-2`}
                    aria-label="Existing batch"
                    value={batchId}
                    onFocus={() => setChoice('existing')}
                    onChange={(e) => { setChoice('existing'); setBatchId(e.target.value) }}
                  >
                    <option value="">— choose a batch —</option>
                    {editable.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} · {BATCH_STATE_META[b.state]?.label ?? b.state}
                      </option>
                    ))}
                  </select>
                )}
              </span>
            </label>
          </fieldset>
        )}

        {error && (
          <div role="alert" className="rounded-lg bg-[rgba(239,68,68,0.08)] border border-[rgba(239,68,68,0.25)] px-3 py-2 text-xs text-danger">
            {error}
          </div>
        )}

        <div className="flex gap-3">
          <Button variant="ghost" onClick={onClose} className="flex-1">Cancel</Button>
          <Button loading={busy} onClick={() => void submit()} className="flex-1">
            {choice === 'new' ? 'Create batch' : 'Add to batch'}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
