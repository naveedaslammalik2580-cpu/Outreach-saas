'use client'

import { Suspense, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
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
  const router = useRouter()
  const searchParams = useSearchParams()
  const token = searchParams.get('token') ?? ''

  const [preview, setPreview] = useState<InvitePreview | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!token) {
      setPreviewError('This invite link is invalid or has expired.')
      return
    }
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
    setError('')
    if (name.trim().length < 2) { setError('Enter your name'); return }
    if (password.length < 8) { setError('Password must be at least 8 characters'); return }
    if (!/[A-Z]/.test(password)) { setError('Password must contain at least one uppercase letter'); return }
    if (!/[0-9]/.test(password)) { setError('Password must contain at least one number'); return }
    if (password !== confirm) { setError('Passwords do not match'); return }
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
      router.push('/dashboard')
      router.refresh()
    } catch {
      setError('Could not accept this invite. Try again shortly.')
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-bg flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            tetra<span className="text-accent">magnet</span>
          </h1>
          <p className="mt-2 text-sm text-muted">
            {preview
              ? `Join ${preview.workspaceName} as ${preview.role === 'ADMIN' ? 'an admin' : 'a member'}`
              : 'Accept your invite'}
          </p>
        </div>

        {previewError ? (
          <div className="bg-bg2 border border-border rounded-[12px] p-6">
            <div className="px-3 py-2 bg-[rgba(239,68,68,0.1)] border border-[rgba(239,68,68,0.2)] rounded-lg text-sm text-danger">
              {previewError}
              <span className="block mt-1">
                Ask the workspace admin to send a new invite.
              </span>
            </div>
          </div>
        ) : !preview ? (
          <div className="bg-bg2 border border-border rounded-[12px] p-6 text-sm text-muted">
            Loading invite…
          </div>
        ) : (
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="bg-bg2 border border-border rounded-[12px] p-6 space-y-4"
          >
            {error && (
              <div className="px-3 py-2 bg-[rgba(239,68,68,0.1)] border border-[rgba(239,68,68,0.2)] rounded-lg text-sm text-danger">
                {error}
              </div>
            )}
            <Input label="Email" type="email" value={preview.email} onChange={() => undefined} disabled />
            <Input
              label="Full Name"
              value={name}
              onChange={setName}
              placeholder="Your name"
              required
            />
            <Input
              label="Password"
              type="password"
              revealable
              value={password}
              onChange={setPassword}
              placeholder="••••••••"
              required
            />
            <Input
              label="Confirm Password"
              type="password"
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
      </div>
    </div>
  )
}

export default function AcceptInvitePage() {
  return (
    <Suspense>
      <AcceptInviteContent />
    </Suspense>
  )
}
