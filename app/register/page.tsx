'use client'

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
    setError('')
    if (!name || !email || !password || !workspaceName) {
      setError('All fields are required')
      return
    }
    setLoading(true)
    const err = await register(name, email, password, workspaceName)
    setLoading(false)
    if (err) { setError(err); return }
    router.push('/dashboard')
  }

  return (
    <div className="min-h-screen bg-bg flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Tetra<span className="text-accent">magnet</span>
          </h1>
          <p className="mt-2 text-sm text-muted">Create your workspace</p>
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
          <Input label="Your Name" value={name} onChange={setName} placeholder="Jane Doe" required />
          <Input label="Email" type="email" value={email} onChange={setEmail} placeholder="you@company.com" required />
          <Input label="Password" type="password" revealable value={password} onChange={setPassword} placeholder="••••••••" required />
          <Input label="Workspace Name" value={workspaceName} onChange={setWorkspaceName} placeholder="Acme Studio" required />
          <Button type="submit" loading={loading} className="w-full mt-2">
            Create Account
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
      </div>
    </div>
  )
}
