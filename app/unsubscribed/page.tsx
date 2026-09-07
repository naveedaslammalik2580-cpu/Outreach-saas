'use client'

import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'

function UnsubscribedContent() {
  const searchParams = useSearchParams()
  const error = searchParams.get('error')

  return (
    <div className="min-h-screen bg-[#0a0a0f] flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-extrabold tracking-tight text-[#f0f0f8]">
            out<span className="text-[#4f8ef7]">reach</span>
          </h1>
        </div>
        <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-[12px] p-8 text-center">
          {error ? (
            <>
              <div className="w-14 h-14 rounded-full bg-[rgba(239,68,68,0.1)] border border-[rgba(239,68,68,0.2)] flex items-center justify-center mx-auto mb-4">
                <span className="text-2xl text-[#ef4444]">!</span>
              </div>
              <h2 className="text-lg font-bold text-[#f0f0f8] mb-2">Invalid link</h2>
              <p className="text-sm text-[#7a7a8c] leading-relaxed">
                This unsubscribe link is invalid or has already been used.
              </p>
            </>
          ) : (
            <>
              <div className="w-14 h-14 rounded-full bg-[rgba(16,185,129,0.1)] border border-[rgba(16,185,129,0.2)] flex items-center justify-center mx-auto mb-4">
                <span className="text-2xl text-[#10b981]">✓</span>
              </div>
              <h2 className="text-lg font-bold text-[#f0f0f8] mb-2">You’ve been unsubscribed</h2>
              <p className="text-sm text-[#7a7a8c] leading-relaxed">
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
