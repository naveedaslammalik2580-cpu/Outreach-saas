'use client'

import { useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useRouter } from 'next/navigation'
import useSWR from 'swr'
import toast from 'react-hot-toast'
import { useAuth } from '@/lib/context/auth-context'
import { useAnchoredOverlay } from '@/components/ui/useAnchoredOverlay'
import { AVATAR_KEY, getAvatar, prepareAvatar, removeAvatar, uploadAvatar } from '@/lib/client/profile'

/** "Ada Lovelace" → "AL". */
function initialsOf(name: string | undefined): string {
  if (!name) return '?'
  return name
    .split(' ')
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .toUpperCase()
    .slice(0, 2) || '?'
}

/**
 * The signed-in user's avatar and account menu, top right of every dashboard page.
 *
 * Shows the profile photo when one is set, otherwise initials. The menu holds
 * the name, email, "Change photo" and sign-out. Identical for every role: it
 * reads and writes only the current user. Outside clicks, Escape and navigation
 * close it (via `useAnchoredOverlay`, the same behaviour as the notification panel).
 */
export function UserMenu() {
  const { user, logout } = useAuth()
  const router = useRouter()
  const { open, show, close, triggerRef, panelRef, style } = useAnchoredOverlay(240)
  const menuId = useId()
  const fileRef = useRef<HTMLInputElement>(null)
  const [signingOut, setSigningOut] = useState(false)
  const [uploading, setUploading] = useState(false)

  const { data: avatarRes, mutate: mutateAvatar } = useSWR(user ? [AVATAR_KEY, user.id] : null, getAvatar, {
    revalidateOnFocus: false,
  })
  const avatarUrl = avatarRes?.data?.avatarUrl ?? null

  if (!user) return null

  const handleSignOut = async () => {
    setSigningOut(true)
    try {
      await logout()
    } finally {
      setSigningOut(false)
      // If the logout call itself failed the cookies may still be alive;
      // the flag stops the edge bouncing /login back to /dashboard.
      router.replace('/login?session=expired')
    }
  }

  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = '' // choosing the same file again still fires
    if (!file) return
    setUploading(true)
    try {
      const prepared = await prepareAvatar(file)
      if (!prepared.ok) { toast.error(prepared.error); return }
      const { data, error } = await uploadAvatar(prepared.dataUrl)
      if (error) { toast.error(error); return }
      await mutateAvatar({ data: { avatarUrl: data?.avatarUrl ?? prepared.dataUrl }, error: null }, { revalidate: false })
      toast.success('Profile photo updated')
    } catch {
      toast.error('The photo could not be uploaded. Please try again.')
    } finally {
      setUploading(false)
    }
  }

  const handleRemove = async () => {
    setUploading(true)
    const { error } = await removeAvatar()
    setUploading(false)
    if (error) { toast.error(error); return }
    await mutateAvatar({ data: { avatarUrl: null }, error: null }, { revalidate: false })
    toast.success('Profile photo removed')
  }

  const circle = 'rounded-full bg-accent/20 border border-accent/40 flex items-center justify-center overflow-hidden text-accent font-semibold shrink-0'

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => (open ? close() : show())}
        aria-label={`Account menu for ${user.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        className={`w-9 h-9 text-xs ${circle} hover:bg-accent/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent transition-colors`}
      >
        {avatarUrl
          // eslint-disable-next-line @next/next/no-img-element -- a data URL; next/image adds nothing here
          ? <img src={avatarUrl} alt="" className="w-full h-full object-cover" />
          : <span aria-hidden="true">{initialsOf(user.name)}</span>}
      </button>

      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(event) => void handleFile(event)}
        aria-hidden="true"
        tabIndex={-1}
      />

      {open && createPortal(
        <div
          data-transient-overlay
          ref={panelRef}
          id={menuId}
          tabIndex={-1}
          style={style}
          role="menu"
          aria-label="Account"
          className="z-notification overflow-hidden rounded-xl border border-border bg-bg2 shadow-xl"
        >
          <div className="flex items-center gap-3 px-4 py-3 border-b border-border" role="none">
            <div className={`w-10 h-10 text-sm ${circle}`} aria-hidden="true">
              {avatarUrl
                // eslint-disable-next-line @next/next/no-img-element -- a data URL; next/image adds nothing here
                ? <img src={avatarUrl} alt="" className="w-full h-full object-cover" />
                : initialsOf(user.name)}
            </div>
            <div className="min-w-0" role="none">
              <p className="text-sm font-semibold text-ink truncate" data-testid="user-menu-name">{user.name}</p>
              <p className="text-xs text-muted truncate" data-testid="user-menu-email">{user.email}</p>
              <div className="flex gap-3 mt-1" role="none">
                <button
                  type="button"
                  role="menuitem"
                  disabled={uploading}
                  onClick={() => fileRef.current?.click()}
                  className="text-xs font-medium text-accent hover:underline disabled:opacity-60"
                >
                  {uploading ? 'Uploading…' : 'Change photo'}
                </button>
                {avatarUrl && !uploading && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void handleRemove()}
                    className="text-xs text-muted hover:text-danger hover:underline"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
          </div>
          <div className="p-1.5" role="none">
            <button
              type="button"
              role="menuitem"
              disabled={signingOut}
              onClick={() => void handleSignOut()}
              className="w-full text-left px-3 py-2 rounded-lg text-sm font-medium text-ink hover:bg-bg3 hover:text-danger disabled:opacity-60 min-h-[40px]"
            >
              {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
