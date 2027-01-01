'use client'

import { LineIcon } from '@/components/ui/LineIcon'
import { AccountFrame } from '@/components/ui/AccountFrame'

import { clientFetch } from '@/lib/client/http'
import { Suspense, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { API_ROUTES } from '@/lib/api/routes'

type Status = 'loading' | 'success' | 'error'

function VerifyEmailContent() {
  const searchParams = useSearchParams()
  const token = searchParams.get('token') ?? ''
  const [result, setStatus] = useState<Status>('loading')
  const [detail, setMessage] = useState('')
  const status = token ? result : 'error'
  const message = token ? detail : 'This link is incomplete. Open the full link from your verification email.'
  const called = useRef(false)

  useEffect(() => {
    if (called.current || !token) return
    called.current = true

    const verify = async () => {
      try {
        const res = await clientFetch(`${API_ROUTES.auth.verifyEmail}?token=${encodeURIComponent(token)}`, {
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
    <AccountFrame title="Email verification">
      <div aria-live="polite" className="text-center space-y-4">
        {status === 'loading' && (
          <>
            <div className="flex justify-center">
              <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
            </div>
            <p className="text-sm text-muted">Verifying your email...</p>
          </>
        )}

        {status === 'success' && (
          <>
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-success/10 text-success"><LineIcon name="check" size={24} /></div>
            <p className="text-sm font-semibold text-success">Email verified!</p>
            <p className="text-xs text-muted">{message}</p>
            <Link
              href="/dashboard"
              className="inline-block mt-2 px-4 py-2 bg-accent text-white text-sm font-semibold rounded-lg hover:bg-accent2 transition-colors"
            >
              Go to dashboard
            </Link>
          </>
        )}

        {status === 'error' && (
          <>
            <p className="text-sm font-semibold text-danger">Verification failed</p>
            <p className="text-xs text-muted">{message}</p>
            <div className="space-y-2 pt-2">
              <Link
                href="/dashboard"
                className="block text-xs text-accent hover:underline"
              >
                Continue to Dashboard
              </Link>
            </div>
          </>
        )}
      </div>
    </AccountFrame>
  )
}

export default function VerifyEmailPage() {
  return (
    <Suspense>
      <VerifyEmailContent />
    </Suspense>
  )
}
