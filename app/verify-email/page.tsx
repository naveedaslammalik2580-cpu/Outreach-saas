'use client'

import { clientFetch } from '@/lib/client/http'
import { Suspense, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { API_ROUTES } from '@/lib/api/routes'

type Status = 'loading' | 'success' | 'error'

function VerifyEmailContent() {
  const searchParams = useSearchParams()
  const token = searchParams.get('token') ?? ''
  const [status, setStatus] = useState<Status>('loading')
  const [message, setMessage] = useState('')
  const called = useRef(false)

  useEffect(() => {
    if (called.current || !token) {
      if (!token) {
        setStatus('error')
        setMessage('No verification token found in the URL.')
      }
      return
    }
    called.current = true

    const verify = async () => {
      try {
        const res = await clientFetch(`${API_ROUTES.auth.verifyEmail}?token=${token}`, {
          credentials: 'include',
        })
        const json = (await res.json()) as { success?: boolean; message?: string; error?: string }
        if (res.ok && json.success) {
          setStatus('success')
          setMessage(json.message ?? 'Email verified successfully')
        } else {
          setStatus('error')
          setMessage(json.error ?? 'Verification failed')
        }
      } catch {
        setStatus('error')
        setMessage('Network error — please try again.')
      }
    }

    void verify()
  }, [token])

  return (
    <div className="min-h-screen bg-[#0a0a0f] flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-extrabold tracking-tight text-[#f0f0f8]">
            out<span className="text-[#4f8ef7]">reach</span>
          </h1>
        </div>

        <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-[12px] p-6 text-center space-y-4">
          {status === 'loading' && (
            <>
              <div className="flex justify-center">
                <div className="w-8 h-8 border-2 border-[#4f8ef7] border-t-transparent rounded-full animate-spin" />
              </div>
              <p className="text-sm text-[#7a7a8c]">Verifying your email...</p>
            </>
          )}

          {status === 'success' && (
            <>
              <div className="text-4xl">✓</div>
              <p className="text-sm font-semibold text-[#10b981]">Email verified!</p>
              <p className="text-xs text-[#7a7a8c]">{message}</p>
              <Link
                href="/dashboard"
                className="inline-block mt-2 px-4 py-2 bg-[#4f8ef7] text-white text-sm font-semibold rounded-lg hover:bg-[#3a7de6] transition-colors"
              >
                Go to Dashboard
              </Link>
            </>
          )}

          {status === 'error' && (
            <>
              <p className="text-sm font-semibold text-[#ef4444]">Verification failed</p>
              <p className="text-xs text-[#7a7a8c]">{message}</p>
              <div className="space-y-2 pt-2">
                <Link
                  href="/dashboard"
                  className="block text-xs text-[#4f8ef7] hover:underline"
                >
                  Continue to Dashboard
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export default function VerifyEmailPage() {
  return (
    <Suspense>
      <VerifyEmailContent />
    </Suspense>
  )
}
