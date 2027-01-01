import Link from 'next/link'
import type { ReactNode } from 'react'
import { BrandMark } from './BrandMark'

interface AccountFrameProps {
  title: ReactNode
  description?: string
  children: ReactNode
}

export function AccountFrame({ title, description, children }: AccountFrameProps) {
  return (
    <main className="account-frame flex min-h-dvh flex-col items-center justify-center px-4 py-7 sm:py-10">
      <Link href="/" aria-label="Tetramagnet home" className="mb-6 flex items-center gap-2.5 rounded-lg text-[22px] font-bold tracking-[-.045em] text-ink">
        <BrandMark />
        Tetramagnet
      </Link>
      <div className="w-full min-w-0 max-w-[460px] rounded-2xl border border-border bg-bg2 px-5 py-7 shadow-[0_16px_48px_-20px_rgba(30,36,80,.16)] [overflow-wrap:anywhere] sm:px-9 sm:py-8">
        <header className="mb-6 text-center">
          <h1 className="text-2xl font-semibold leading-tight tracking-[-.035em] text-ink sm:text-[28px]">{title}</h1>
          {description && <p className="mt-2 text-balance text-sm leading-relaxed text-muted">{description}</p>}
        </header>
        {children}
      </div>
    </main>
  )
}
