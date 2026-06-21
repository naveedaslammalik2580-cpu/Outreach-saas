'use client'

import { useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { useAuth } from '@/lib/context/auth-context'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'

export default function LoginForm() {
  const { login } = useAuth()
  const router = useRouter()
  const searchParams = useSearchParams()

  const [email, setEmail] = useState(searchParams.get('email') ?? '')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (!email || !password) { setError('Email and password are required'); return }
    setLoading(true)
    const err = await login(email, password)
    setLoading(false)
    if (err) { setError(err); return }
    router.push('/dashboard')
  }

  return (
    <div className="min-h-screen bg-[#0a0a0f] flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-extrabold tracking-tight text-[#f0f0f8]">
            out<span className="text-[#4f8ef7]">reach</span>
          </h1>
          <p className="mt-2 text-sm text-[#7a7a8c]">Sign in to your account</p>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-[12px] p-6 space-y-4"
        >
          {error && (
            <div className="px-3 py-2 bg-[rgba(239,68,68,0.1)] border border-[rgba(239,68,68,0.2)] rounded-lg text-sm text-[#ef4444]">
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
          <div>
            <Input
              label="Password"
              type="password"
              value={password}
              onChange={setPassword}
              placeholder="••••••••"
              required
            />
            <div className="mt-1.5 text-right">
              <Link href="/forgot-password" className="text-xs text-[#7a7a8c] hover:text-[#4f8ef7]">
                Forgot password?
              </Link>
            </div>
          </div>
          <Button
            type="submit"
            loading={loading}
            className="w-full mt-2"
          >
            Sign In
          </Button>
        </form>

        <p className="mt-4 text-center text-sm text-[#7a7a8c]">
          No account?{' '}
          <Link href="/register" className="text-[#4f8ef7] hover:underline">
            Create one
          </Link>
        </p>
        <p className="mt-3 text-center text-xs text-[#7a7a8c]">
          <Link href="/" className="hover:text-[#4f8ef7]">← Back to home</Link>
          {' · '}
          <Link href="/terms" className="hover:text-[#4f8ef7]">Terms</Link>
          {' · '}
          <Link href="/privacy" className="hover:text-[#4f8ef7]">Privacy</Link>
        </p>
      </div>
    </div>
  )
}
