'use client'

import { AccountFrame } from '@/components/ui/AccountFrame'
import { validatePasswordComplexity } from '@/lib/auth/password-policy'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { useAuth } from '@/lib/context/auth-context'

import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'

export default function RegisterPage() {
  const { register } = useAuth()
  const router = useRouter()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [workspaceName, setWorkspaceName] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (loading) return
    setError('')
    if (!name.trim() || !email.trim() || !password || !workspaceName.trim()) {
      setError('All fields are required')
      return
    }
    const policy = validatePasswordComplexity(password)
    if (!policy.valid) { setError(policy.message); return }
    setLoading(true)
    const err = await register(name.trim(), email.trim(), password, workspaceName.trim())
    if (err) { setLoading(false); setError(err); return }
    router.push('/dashboard')
  }

  return (
    <AccountFrame title="Create your workspace">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-4"
      >
        {error && (
          <div role="alert" className="px-3 py-2 bg-[rgba(239,68,68,0.1)] border border-[rgba(239,68,68,0.2)] rounded-lg text-sm text-danger">
            {error}
          </div>
        )}
        <Input label="Your name" autoComplete="name" value={name} onChange={setName} placeholder="Jane Doe" required />
        <Input label="Email" type="email" autoComplete="email" value={email} onChange={setEmail} placeholder="you@company.com" required />
        <Input label="Password" type="password" autoComplete="new-password" revealable value={password} onChange={setPassword} placeholder="••••••••" required />
        <p className="text-xs leading-relaxed text-muted">Use 8–128 characters, including an uppercase letter and a number.</p>
        <Input label="Workspace name" autoComplete="organization" value={workspaceName} onChange={setWorkspaceName} placeholder="Acme Studio" required />
        <Button type="submit" loading={loading} className="w-full mt-2">
          {loading ? 'Creating workspace…' : 'Create free workspace'}
        </Button>
        <p className="text-center text-xs text-muted pt-1">
          By creating an account you agree to our{' '}
          <Link href="/terms" className="text-accent hover:underline">Terms of Service</Link>
          {' '}and{' '}
          <Link href="/privacy" className="text-accent hover:underline">Privacy Policy</Link>
        </p>
      </form>

      <p className="mt-4 text-center text-sm text-muted">
        Already have an account?{' '}
        <Link href="/login" className="text-accent hover:underline">
          Sign in
        </Link>
      </p>
      <p className="mt-3 text-center text-xs text-muted">
        <Link href="/" className="hover:text-accent">← Back to home</Link>
      </p>
    </AccountFrame>
  )
}
