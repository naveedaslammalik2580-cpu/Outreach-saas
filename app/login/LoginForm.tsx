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
    // A second submit while the first is in flight would mint a second session
    // and race two navigations.
    if (loading) return
    setError('')
    if (!email || !password) { setError('Email and password are required'); return }

    setLoading(true)
    const err = await login(email, password)

    if (err) {
      // Only a failure returns the form to its resting state. The error is
      // rendered into the existing block, so the form is never torn down and
      // rebuilt around it.
      setLoading(false)
      setError(err)
      return
    }

    // Deliberately no `setLoading(false)` on success. Clearing it here flipped
    // the button from "Signing in…" back to "Sign In" for the frames between
    // the API resolving and the route transition committing — the visible blink
    // on this page. The loading state now stays put and this component unmounts
    // during navigation, so there is one clean transition to the dashboard.
    router.push('/dashboard')
  }

  return (
    <div className="min-h-screen bg-bg flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            tetra<span className="text-accent">magnet</span>
          </h1>
          <p className="mt-2 text-sm text-muted">Sign in to your account</p>
        </div>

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
          <div>
            <Input
              label="Password"
              type="password"
              revealable
              value={password}
              onChange={setPassword}
              placeholder="••••••••"
              required
            />
            <div className="mt-1.5 text-right">
              <Link href="/forgot-password" className="text-xs text-muted hover:text-accent">
                Forgot password?
              </Link>
            </div>
          </div>
          <Button
            type="submit"
            loading={loading}
            className="w-full mt-2"
          >
            {loading ? 'Signing in…' : 'Sign In'}
          </Button>
        </form>

        <p className="mt-4 text-center text-sm text-muted">
          No account?{' '}
          <Link href="/register" className="text-accent hover:underline">
            Create one
          </Link>
        </p>
        <p className="mt-3 text-center text-xs text-muted">
          <Link href="/" className="hover:text-accent">← Back to home</Link>
          {' · '}
          <Link href="/terms" className="hover:text-accent">Terms</Link>
          {' · '}
          <Link href="/privacy" className="hover:text-accent">Privacy</Link>
        </p>
      </div>
    </div>
  )
}
