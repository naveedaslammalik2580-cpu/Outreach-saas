'use client'

/**
 * Admin control for a member's default sender.
 *
 * A preference only: senders are shared by brand, so every member of a brand
 * can already use its senders. Only senders on the member's brands are
 * offered (admins hold every brand). Historical email attribution is never
 * rewritten — past emails keep the sender they were actually sent from.
 */
import { useState } from 'react'
import toast from 'react-hot-toast'
import { setMemberSender } from '@/lib/client/workspace'
import type { SenderAccount } from '@/lib/client/senderAccounts'
import { senderLabel } from '@/lib/names/senderName'

const SELECT_STYLE: React.CSSProperties = {
  background: 'rgb(var(--color-bg2))',
  border: '1px solid rgb(var(--color-border))',
  color: 'rgb(var(--color-ink))',
  borderRadius: '0.5rem',
  padding: '0.3rem 0.5rem',
  fontSize: '11px',
  cursor: 'pointer',
  minWidth: '11rem',
  minHeight: '2.25rem',
}

interface MemberSenderSelectProps {
  memberId: string
  memberName: string
  /** The member's assigned brands; omitted for admins, who hold every brand. */
  brandIds?: string[]
  current: string | null | undefined
  senders: SenderAccount[]
  onChanged: () => void
}

export function MemberSenderSelect({
  memberId,
  memberName,
  brandIds,
  current,
  senders,
  onChanged,
}: MemberSenderSelectProps) {
  const [saving, setSaving] = useState(false)

  const handleChange = async (senderAccountId: string) => {
    setSaving(true)
    const { error } = await setMemberSender(memberId, senderAccountId)
    setSaving(false)
    if (error) {
      toast.error(error)
      return
    }
    toast.success(
      senderAccountId
        ? `Default sender updated for ${memberName}`
        : `Default sender cleared for ${memberName}`,
    )
    onChanged()
  }

  return (
    <select
      aria-label={`Default sender for ${memberName}`}
      value={current ?? ''}
      disabled={saving}
      onChange={(e) => void handleChange(e.target.value)}
      style={{ ...SELECT_STYLE, opacity: saving ? 0.6 : 1 }}
    >
      <option value="">— No sender assigned —</option>
      {senders.filter((s) => !brandIds || (s.brandId !== undefined && brandIds.includes(s.brandId))).map((s) => (
        <option key={s.id} value={s.id}>
          {senderLabel(s)}{s.isActive ? '' : ' — inactive'}
        </option>
      ))}
    </select>
  )
}
