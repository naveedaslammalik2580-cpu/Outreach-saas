'use client'

import { AccountFrame } from '@/components/ui/AccountFrame'
import { validatePasswordComplexity } from '@/lib/auth/password-policy'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'

interface InvitePreview {
  email: string
  role: string
  workspaceName: string
  expiresAt: string
}

function AcceptInviteContent() {
  const searchParams = useSearchParams()
  const token = searchParams.get('token') ?? ''

  const [preview, setPreview] = useState<InvitePreview | null>(null)
  const [requestError, setPreviewError] = useState('')
  const previewError = token ? requestError : 'This invite link is invalid or has expired.'
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!token) return
    let cancelled = false
    fetch(`/api/auth/invite?token=${encodeURIComponent(token)}`)
      .then(async (res) => {
        const data = (await res.json()) as InvitePreview & { error?: string }
        if (cancelled) return
        if (!res.ok) setPreviewError(data.error ?? 'This invite link is invalid or has expired.')
        else setPreview(data)
      })
      .catch(() => {
        if (!cancelled) setPreviewError('Could not load this invite. Try again shortly.')
      })
    return () => {
      cancelled = true
    }
  }, [token])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (loading) return
    setError('')
    if (name.trim().length < 2) { setError('Enter your name'); return }
    if (password !== confirm) { setError('Passwords do not match'); return }
    const policy = validatePasswordComplexity(password)
    if (!policy.valid) { setError(policy.message); return }
    setLoading(true)
    try {
      const res = await fetch('/api/auth/invite/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, name: name.trim(), password }),
      })
      const data = (await res.json()) as { error?: string }
      if (!res.ok) {
        setError(data.error ?? 'Could not accept this invite')
        setLoading(false)
        return
      }
      // Signed in by the accept response; a full load lets the auth and
      // brand providers pick the new session up cleanly.
      window.location.replace('/dashboard')
    } catch {
      setError('Could not accept this invite. Try again shortly.')
      setLoading(false)
    }
  }

  return (
    <AccountFrame title={preview ? "Join " + preview.workspaceName + (preview.role === "ADMIN" ? " as an admin" : " as a member") : "Accept your invite"}>
      {previewError ? (
        <div>
          <div role="alert" className="px-3 py-2 bg-[rgba(239,68,68,0.1)] border border-[rgba(239,68,68,0.2)] rounded-lg text-sm text-danger">
            {previewError}
            <span className="block mt-1">
              Ask the workspace admin to send a new invite.
            </span>
          </div>
        </div>
      ) : !preview ? (
        <div className="text-sm text-muted">
          Loading invite…
        </div>
      ) : (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="space-y-4"
        >
          {error && (
            <div role="alert" className="px-3 py-2 bg-[rgba(239,68,68,0.1)] border border-[rgba(239,68,68,0.2)] rounded-lg text-sm text-danger">
              {error}
            </div>
          )}
          <Input label="Email" type="email" autoComplete="email" value={preview.email} onChange={() => undefined} disabled />
          <Input
            label="Full name" autoComplete="name"
            value={name}
            onChange={setName}
            placeholder="Your name"
            required
          />
          <Input
            label="Password"
            type="password" autoComplete="new-password"
            revealable
            value={password}
            onChange={setPassword}
            placeholder="••••••••"
            required
          />
          <p className="text-xs leading-relaxed text-muted">Use 8–128 characters, including an uppercase letter and a number.</p>
          <Input
            label="Confirm Password"
            type="password" autoComplete="new-password"
            revealable
            value={confirm}
            onChange={setConfirm}
            placeholder="••••••••"
            required
          />
          <Button type="submit" loading={loading} className="w-full mt-2">
            Join Workspace
          </Button>
        </form>
      )}

      <p className="mt-4 text-center text-sm text-muted">
        <Link href="/login" className="text-accent hover:underline">
          Back to sign in
        </Link>
      </p>
    </AccountFrame>
  )
}

export default function AcceptInvitePage() {
  return (
    <Suspense>
      <AcceptInviteContent />
    </Suspense>
  )
}
