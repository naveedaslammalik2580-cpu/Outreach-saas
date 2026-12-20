'use client'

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
    setError('')
    if (!email) { setError('Email is required'); return }
    setLoading(true)
    const { error: err } = await forgotPassword(email)
    setLoading(false)
    if (err) { setError(err); return }
    setSent(true)
  }

  return (
    <div className="min-h-screen bg-bg flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            tetra<span className="text-accent">magnet</span>
          </h1>
          <p className="mt-2 text-sm text-muted">Reset your password</p>
        </div>

        {sent ? (
          <div className="bg-bg2 border border-border rounded-[12px] p-6">
            <div className="px-3 py-2 bg-[rgba(16,185,129,0.1)] border border-[rgba(16,185,129,0.2)] rounded-lg text-sm text-success">
              Check your inbox for a password reset link.
            </div>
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
            <Input
              label="Email"
              type="email"
              value={email}
              onChange={setEmail}
              placeholder="you@company.com"
              required
            />
            <Button type="submit" loading={loading} className="w-full mt-2">
              Send Reset Link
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
