'use client'

import { useState } from 'react'
import Link from 'next/link'
import type { Route } from 'next'

export interface OnboardingStep {
  key: string
  label: string
  done: boolean
  href: string | null
}

interface OnboardingChecklistProps {
  steps: OnboardingStep[]
}

export function OnboardingChecklist({ steps }: OnboardingChecklistProps) {
  const completedCount = steps.filter((s) => s.done).length
  const allDone = completedCount === steps.length

  const [dismissed, setDismissed] = useState(() => {
    if (typeof window === 'undefined') return false
    return localStorage.getItem('onboarding_dismissed') === 'true'
  })

  const handleDismiss = () => {
    localStorage.setItem('onboarding_dismissed', 'true')
    setDismissed(true)
  }

  if (dismissed || allDone) return null

  const pct = Math.round((completedCount / steps.length) * 100)

  return (
    <div className="bg-bg2 border border-[#353071] rounded-card p-5 mb-6">
      <div className="flex items-start justify-between mb-3">
        <div>
          <h2 className="text-sm font-bold text-[#F2F1FA]">Get started with iSkillSpot</h2>
          <p className="text-xs text-muted mt-0.5">
            {completedCount} of {steps.length} steps complete
          </p>
        </div>
        <button
          onClick={handleDismiss}
          className="text-muted hover:text-[#f0f0f8] transition-colors text-xl leading-none"
          aria-label="Dismiss"
        >
          ×
        </button>
      </div>

      <div className="h-1.5 bg-bg3 rounded-full mb-4 overflow-hidden">
        <div
          className="h-full bg-accent rounded-full transition-all duration-500"
          style={{ width: `${pct}%` }}
        />
      </div>

      <div className="space-y-1">
        {steps.map((step) => {
          const row = (
            <div
              className={`flex items-center gap-3 py-2 px-2 rounded-lg transition-colors ${
                !step.done && step.href ? 'hover:bg-[rgba(255,255,255,0.04)]' : ''
              }`}
            >
              <div
                className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                  step.done
                    ? 'border-success bg-success/15'
                    : 'border-[#4A4580]'
                }`}
              >
                {step.done && <span className="text-[10px] text-success font-bold">✓</span>}
              </div>
              <span
                className={`text-sm ${
                  step.done ? 'line-through text-muted' : 'text-[#F2F1FA]'
                }`}
              >
                {step.label}
              </span>
              {!step.done && step.href && (
                <span className="ml-auto text-xs text-accent font-medium">Start →</span>
              )}
            </div>
          )

          if (!step.done && step.href) {
            return (
              <Link key={step.key} href={step.href as Route}>
                {row}
              </Link>
            )
          }
          return <div key={step.key}>{row}</div>
        })}
      </div>
    </div>
  )
}
