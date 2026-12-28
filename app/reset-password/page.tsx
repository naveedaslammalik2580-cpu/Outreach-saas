'use client'

import { AccountFrame } from '@/components/ui/AccountFrame'
import { validatePasswordComplexity } from '@/lib/auth/password-policy'

import { Suspense, useState, useEffect, useRef } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { resetPassword } from '@/lib/client/auth'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'

function ResetPasswordContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const token = searchParams.get('token') ?? ''

  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const redirected = useRef(false)

  useEffect(() => {
    if (success && !redirected.current) {
      redirected.current = true
      const timer = setTimeout(() => router.push('/login'), 2000)
      return () => clearTimeout(timer)
    }
  }, [success, router])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (loading) return
    setError('')
    if (!token) { setError('Invalid reset link — no token found.'); return }
    if (!password) { setError('Password is required'); return }
    if (password !== confirm) { setError('Passwords do not match'); return }
    const policy = validatePasswordComplexity(password)
    if (!policy.valid) { setError(policy.message); return }
    setLoading(true)
    const { error: err } = await resetPassword(token, password)
    setLoading(false)
    if (err) { setError(err); return }
    setSuccess(true)
  }

  return (
    <AccountFrame title="Choose a new password">
      {!token ? (
        <p role="alert" className="text-sm text-muted">This link is incomplete. <Link className="font-medium text-accent" href="/forgot-password">Request a new reset link</Link></p>
      ) : success ? (
        <div>
          <div role="status" className="px-3 py-2 bg-[rgba(16,185,129,0.1)] border border-[rgba(16,185,129,0.2)] rounded-lg text-sm text-success">
            Password updated! Redirecting to sign in...
          </div>
        </div>
      ) : (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="space-y-4"
        >
          {error && (
            <div role="alert" className="px-3 py-2 bg-[rgba(239,68,68,0.1)] border border-[rgba(239,68,68,0.2)] rounded-lg text-sm text-danger">
              {error}
              {(error.includes('expired') || error.includes('Invalid')) && (
                <span className="block mt-1">
                  <Link href="/forgot-password" className="text-accent hover:underline">
                    Request a new reset link
                  </Link>
                </span>
              )}
            </div>
          )}
          <Input
            label="New Password"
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
            Update Password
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

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetPasswordContent />
    </Suspense>
  )
}
