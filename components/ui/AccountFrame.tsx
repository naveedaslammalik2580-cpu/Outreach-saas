import Link from 'next/link'
import type { ReactNode } from 'react'

export function AccountFrame({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center bg-[radial-gradient(ellipse_at_top_left,#e5ddff,transparent_60%)] px-3 py-6 sm:px-6">
      <div className="grid w-full max-w-md overflow-hidden rounded-3xl border border-border bg-bg2 shadow-xl shadow-indigo-950/10 lg:max-w-4xl lg:grid-cols-[2fr_3fr]">
        <div className="relative isolate flex flex-col justify-between overflow-hidden bg-gradient-to-br from-[#211d4d] to-[#503298] p-5 text-white lg:p-9">
          <Link href="/" className="w-fit text-xl font-bold tracking-tight focus-visible:outline-white">Tetra<span className="text-amber-300">magnet</span></Link>
          <svg className="absolute -right-2 -top-4 -z-10 w-28 lg:static lg:my-6 lg:w-full" viewBox="0 0 280 230" fill="none" aria-hidden="true">
            <circle cx="149" cy="116" r="112" stroke="#ffffff29"/>
            <circle cx="149" cy="116" r="82" fill="#ffffff08" stroke="#ffffff29"/>
            <path d="M1 211C141 228 132 114 79 140C31 164 121 214 168 108" stroke="white" strokeDasharray="5 6"/>
            <path d="M87 85L232 35 180 167 158 112Z" fill="#ffbf2f"/>
            <path d="M158 112L232 35 139 105Z" fill="#fff3c9"/>
          </svg>
          <p className="hidden text-2xl font-semibold tracking-tight lg:block">From first contact to the next conversation.</p>
        </div>
        <div className="min-w-0 break-words px-5 py-7 sm:p-10">
          <h1 className="mb-6 text-2xl font-semibold tracking-tight text-ink">{title}</h1>
          {children}
        </div>
      </div>
    </main>
  )
}
