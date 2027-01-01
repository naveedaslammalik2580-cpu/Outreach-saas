'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { BrandMark } from '@/components/ui/BrandMark'
import './navigation.css'
import { useAuth } from '@/lib/context/auth-context'
import { LandingNavActions } from './LandingNavActions'

const links = [
  ['/#features', 'Features'], ['/#how-it-works', 'How it works'], ['/#safety', 'Sending controls'], ['/#faq', 'FAQ'],
] as const

export function SiteNav() {
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  const header = useRef<HTMLElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); toggle.current?.focus() }
    }
    const outside = (event: PointerEvent) => {
      if (!header.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', close)
    document.addEventListener('pointerdown', outside)
    return () => {
      document.removeEventListener('keydown', close)
      document.removeEventListener('pointerdown', outside)
    }
  }, [open])
  return <header ref={header} className="tm-nav" onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }}>
    <div className="tm-wrap">
      <Link href="/" aria-label="Tetramagnet home" className="tm-brand" onClick={() => setOpen(false)}>
        <BrandMark size={33} />
        Tetramagnet
      </Link>
      <button type="button" className="tm-menu" ref={toggle} aria-controls="tm-links" aria-expanded={open} aria-label={open ? 'Close navigation' : 'Open navigation'} onClick={() => setOpen(!open)}>
        <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d={open ? 'M5 5l14 14M5 19 19 5' : 'M3 6h18M3 12h18M3 18h18'}/></svg>
      </button>
      <nav id="tm-links" data-open={open} aria-label="Main navigation">
        {links.map(([href, label]) => <a key={href} href={href} onClick={() => setOpen(false)}>{label}</a>)}
        {!user && <Link className="tm-mobile-login" href="/login" onClick={() => setOpen(false)}>Sign in</Link>}
      </nav>
      <LandingNavActions />
    </div>
  </header>
}
