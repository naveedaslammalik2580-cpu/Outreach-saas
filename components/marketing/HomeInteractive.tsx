'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { BatchRows, type BatchRow } from '@/components/batches/BatchRows'
import { LandingNavActions } from './LandingNavActions'

const links = [
  ['#features', 'Features'], ['#how-it-works', 'How it works'], ['#safety', 'Sending controls'], ['#faq', 'FAQ'],
] as const

export function SiteNav() {
  const [open, setOpen] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); toggle.current?.focus() }
    }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [open])
  return <header className="tm-nav">
    <div className="tm-wrap">
      <Link href="/" aria-label="Tetramagnet home" className="tm-brand" onClick={() => setOpen(false)}>
        <svg viewBox="0 0 34 34" width="33" height="33" aria-hidden="true">
          <rect width="34" height="34" rx="10" fill="#6834d9"/>
          <path d="M8 10h18l-4 5h-3v9l-5 3V15H8z" fill="white"/>
          <path d="M23 20h5l-4 5h-5z" fill="#ffca58"/>
        </svg>
        Tetra<span>magnet</span>
      </Link>
      <button type="button" className="tm-menu" ref={toggle} aria-controls="tm-links" aria-expanded={open} aria-label={open ? 'Close navigation' : 'Open navigation'} onClick={() => setOpen(!open)}>
        <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d={open ? 'M5 5l14 14M5 19 19 5' : 'M3 6h18M3 12h18M3 18h18'}/></svg>
      </button>
      <nav id="tm-links" data-open={open} aria-label="Homepage">
        {links.map(([href, label]) => <a key={href} href={href} onClick={() => setOpen(false)}>{label}</a>)}
        <Link href="/login" className="tm-mobile-login" onClick={() => setOpen(false)}>Sign in</Link>
      </nav>
      <LandingNavActions />
    </div>
  </header>
}

const common = { ownerName: 'Avery', senderName: 'Avery Chen', senderEmail: 'avery@example.com',
  dailyRemaining: 12, dailyThreshold: 50, failedCount: 0, steps: { length: 3 } }
const samples: BatchRow[] = [
  { ...common, id: '1', name: 'Design studio partners', totalRecipients: 120, sentCount: 84, updatedAt: 'Today', state: 'SENDING', stateLabel: 'Sending' },
  { ...common, id: '2', name: 'Founder introductions', totalRecipients: 48, sentCount: 0, updatedAt: 'Yesterday', state: 'SCHEDULED', stateLabel: 'Scheduled' },
  { ...common, id: '3', name: 'West Coast agencies', totalRecipients: 68, sentCount: 68, updatedAt: 'Monday', state: 'COMPLETED', stateLabel: 'Completed' },
]
const messages = [
  ['Day 1', 'A design partnership', 'Could your studio use an extra pair of hands on upcoming launches?'],
  ['Day 3', 'A recent launch', 'I can share a short case study from a studio with a similar project.'],
  ['Day 6', 'One last question', 'Would another month be a better time to discuss working together?'],
]

export function ProductTour() {
  const [tab, setTab] = useState(0)
  const [batch, setBatch] = useState(samples[0]!)
  const [step, setStep] = useState(0)
  return <section className="tm-tour tm-wrap" id="features" aria-label="Interactive product preview">
    <div className="tm-frame">
      <div className="tm-screen">
        <div className="tm-bar">
          <div className="tm-heading"><span aria-hidden="true" />Outreach</div>
          <div role="group" aria-label="Explore the product">
            {['Batches', 'Sequences', 'Replies'].map((label, index) =>
              <button type="button" key={label} aria-pressed={tab === index} onClick={() => setTab(index)}>{label}</button>)}
          </div>
          <span className="tm-demo">Sample data</span>
        </div>
        <div className="tm-pane" key={tab}>
          {tab === 0 ? <BatchRows batches={samples} isAdmin={false} onPreview={id => {
            setBatch(samples.find(item => item.id === id)!)
            setStep(0)
            setTab(1)
          }} /> : tab === 1 ?
          <div className="tm-sequence">
            <div><h3>{batch.name}</h3>
              {messages.map(([day], i) => <button key={day} type="button" aria-pressed={step === i} onClick={() => setStep(i)}>
                {day} &middot; {i ? 'Follow-up ' + i : 'First email'}
              </button>)}
            </div>
            <article aria-live="polite">
              <small>From {batch.senderEmail}</small>
              <h3>{messages[step]![1]}</h3><p>Hi Daniel,</p><p>{messages[step]![2]}</p><p>Avery</p>
            </article>
          </div> :
          <div className="tm-sequence">
            <div>
              <h3>Daniel Smith</h3><p>Design studio partners</p>
              <span className="outreach-tag" data-tone="COMPLETED">Replied</span>
            </div>
            <article>
              <small>From daniel@example.com</small>
              <h3>Re: A design partnership</h3>
              <p>Hi Avery, can you send over that case study? We have a launch in May.</p>
              <p className="tm-stopped">Reply recorded. Remaining follow-ups stopped.</p>
            </article>
          </div>}
        </div>
      </div>
    </div>
    <p className="tm-caption">Interactive preview &middot; Sample data shown for illustration.</p>
  </section>
}
