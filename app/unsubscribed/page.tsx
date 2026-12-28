'use client'

import { AccountFrame } from '@/components/ui/AccountFrame'

import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'

function UnsubscribedContent() {
  const searchParams = useSearchParams()
  const error = searchParams.get('error')
  const confirm = searchParams.get('confirm')

  return (
    <AccountFrame title="Email preferences">
      <div className="text-center">
        {confirm && !error ? (
          <>
            <h2 className="text-lg font-semibold text-ink mb-2">Unsubscribe?</h2>
            <p className="text-sm text-muted leading-relaxed mb-6">
              Confirm you no longer want to receive these emails.
            </p>
            <form method="post" action={`/api/unsubscribe?token=${encodeURIComponent(confirm)}`}>
              <input type="hidden" name="confirm" value="1" />
              <button type="submit" className="w-full rounded-[8px] bg-accent px-4 py-2.5 text-sm font-medium text-white">
                Yes, unsubscribe me
              </button>
            </form>
          </>
        ) : error ? (
          <>
            <div className="w-14 h-14 rounded-full bg-[rgba(239,68,68,0.1)] border border-[rgba(239,68,68,0.2)] flex items-center justify-center mx-auto mb-4">
              <span className="text-2xl text-danger">!</span>
            </div>
            <h2 className="text-lg font-semibold text-ink mb-2">{error === 'server' ? 'Could not confirm your request' : 'Invalid link'}</h2>
            <p className="text-sm text-muted leading-relaxed">
              {error === 'server' ? 'Please reopen the link in your email and try again.' : 'Open the unsubscribe link from the original email or contact the sender.'}
            </p>
          </>
        ) : searchParams.get('success') !== '1' ? (
          <p className="text-sm text-muted">Open the unsubscribe link in your email to manage your preferences.</p>
        ) : (
          <>
            <div className="w-14 h-14 rounded-full bg-[rgba(16,185,129,0.1)] border border-[rgba(16,185,129,0.2)] flex items-center justify-center mx-auto mb-4">
              <span className="text-2xl text-success">✓</span>
            </div>
            <h2 className="text-lg font-semibold text-ink mb-2">You’ve been unsubscribed</h2>
            <p className="text-sm text-muted leading-relaxed">
              This workspace will no longer send outreach to your address.
            </p>
          </>
        )}
      </div>
    </AccountFrame>
  )
}

export default function UnsubscribedPage() {
  return (
    <Suspense>
      <UnsubscribedContent />
    </Suspense>
  )
}
