'use client'

import { AccountFrame } from '@/components/ui/AccountFrame'

import { useState } from 'react'
import Link from 'next/link'
import { forgotPassword } from '@/lib/client/auth'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (loading) return
    setError('')
    if (!email) { setError('Email is required'); return }
    setLoading(true)
    const { error: err } = await forgotPassword(email)
    setLoading(false)
    if (err) { setError(err); return }
    setSent(true)
  }

  return (
    <AccountFrame title="Reset your password" description={sent ? undefined : "Enter your account email to request a reset link."}>
      {sent ? (
        <div>
          <div role="status" className="px-3 py-2 bg-[rgba(16,185,129,0.1)] border border-[rgba(16,185,129,0.2)] rounded-lg text-sm text-success">
            If that address has an account, check your inbox and spam folder for a reset link.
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
            </div>
          )}
          <Input
            label="Email"
            type="email" autoComplete="email"
            value={email}
            onChange={setEmail}
            placeholder="you@company.com"
            required
          />
          <Button type="submit" loading={loading} className="w-full mt-2">
            {loading ? 'Sending…' : 'Send reset link'}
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
