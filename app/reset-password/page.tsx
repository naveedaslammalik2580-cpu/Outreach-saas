'use client'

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
    setError('')
    if (!token) { setError('Invalid reset link — no token found.'); return }
    if (!password) { setError('Password is required'); return }
    if (password.length < 8) { setError('Password must be at least 8 characters'); return }
    if (password !== confirm) { setError('Passwords do not match'); return }
    setLoading(true)
    const { error: err } = await resetPassword(token, password)
    setLoading(false)
    if (err) { setError(err); return }
    setSuccess(true)
  }

  return (
    <div className="min-h-screen bg-[#0a0a0f] flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-extrabold tracking-tight text-[#f0f0f8]">
            out<span className="text-[#4f8ef7]">reach</span>
          </h1>
          <p className="mt-2 text-sm text-[#7a7a8c]">Set a new password</p>
        </div>

        {success ? (
          <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-[12px] p-6">
            <div className="px-3 py-2 bg-[rgba(16,185,129,0.1)] border border-[rgba(16,185,129,0.2)] rounded-lg text-sm text-[#10b981]">
              Password updated! Redirecting to sign in...
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-[12px] p-6 space-y-4"
          >
            {error && (
              <div className="px-3 py-2 bg-[rgba(239,68,68,0.1)] border border-[rgba(239,68,68,0.2)] rounded-lg text-sm text-[#ef4444]">
                {error}
                {(error.includes('expired') || error.includes('Invalid')) && (
                  <span className="block mt-1">
                    <Link href="/forgot-password" className="text-[#4f8ef7] hover:underline">
                      Request a new reset link
                    </Link>
                  </span>
                )}
              </div>
            )}
            <Input
              label="New Password"
              type="password"
              value={password}
              onChange={setPassword}
              placeholder="••••••••"
              required
            />
            <Input
              label="Confirm Password"
              type="password"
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

        <p className="mt-4 text-center text-sm text-[#7a7a8c]">
          <Link href="/login" className="text-[#4f8ef7] hover:underline">
            Back to sign in
          </Link>
        </p>
      </div>
    </div>
  )
}

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetPasswordContent />
    </Suspense>
  )
}
