'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { register } from '@/lib/client/auth'

import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'

export default function RegisterPage() {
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
    const { user, error: err } = await register(name, email, password, workspaceName)
    setLoading(false)
    if (err || !user) { setError(err ?? 'Registration failed'); return }
    router.push('/dashboard')
  }

  return (
    <div className="min-h-screen bg-[#0a0a0f] flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-extrabold tracking-tight text-[#f0f0f8]">
            out<span className="text-[#4f8ef7]">reach</span>
          </h1>
          <p className="mt-2 text-sm text-[#7a7a8c]">Create your workspace</p>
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
          <Input label="Your Name" value={name} onChange={setName} placeholder="Jane Doe" required />
          <Input label="Email" type="email" value={email} onChange={setEmail} placeholder="you@company.com" required />
          <Input label="Password" type="password" value={password} onChange={setPassword} placeholder="••••••••" required />
          <Input label="Workspace Name" value={workspaceName} onChange={setWorkspaceName} placeholder="Acme Outreach" required />
          <Button type="submit" loading={loading} className="w-full mt-2">
            Create Account
          </Button>
          <p className="text-center text-xs text-[#7a7a8c] pt-1">
            By creating an account you agree to our{' '}
            <Link href="/terms" className="text-[#4f8ef7] hover:underline">Terms of Service</Link>
            {' '}and{' '}
            <Link href="/privacy" className="text-[#4f8ef7] hover:underline">Privacy Policy</Link>
          </p>
        </form>

        <p className="mt-4 text-center text-sm text-[#7a7a8c]">
          Already have an account?{' '}
          <Link href="/login" className="text-[#4f8ef7] hover:underline">
            Sign in
          </Link>
        </p>
        <p className="mt-3 text-center text-xs text-[#7a7a8c]">
          <Link href="/" className="hover:text-[#4f8ef7]">← Back to home</Link>
        </p>
      </div>
    </div>
  )
}
