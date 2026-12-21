'use client'

import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'

function UnsubscribedContent() {
  const searchParams = useSearchParams()
  const error = searchParams.get('error')
  const confirm = searchParams.get('confirm')

  return (
    <div className="min-h-screen bg-bg flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Tetra<span className="text-accent">magnet</span>
          </h1>
        </div>
        <div className="bg-bg2 border border-border rounded-[12px] p-8 text-center">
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
              <h2 className="text-lg font-semibold text-ink mb-2">Invalid link</h2>
              <p className="text-sm text-muted leading-relaxed">
                This unsubscribe link is invalid or has already been used.
              </p>
            </>
          ) : (
            <>
              <div className="w-14 h-14 rounded-full bg-[rgba(16,185,129,0.1)] border border-[rgba(16,185,129,0.2)] flex items-center justify-center mx-auto mb-4">
                <span className="text-2xl text-success">✓</span>
              </div>
              <h2 className="text-lg font-semibold text-ink mb-2">You’ve been unsubscribed</h2>
              <p className="text-sm text-muted leading-relaxed">
                You won’t receive any more emails from this sender.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export default function UnsubscribedPage() {
  return (
    <Suspense>
      <UnsubscribedContent />
    </Suspense>
  )
}
