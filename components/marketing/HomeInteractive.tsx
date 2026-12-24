'use client'

import { useEffect, useState } from 'react'

/** Scroll-reveal for `.sl-reveal` sections. Honours prefers-reduced-motion via CSS. */
export function RevealRoot() {
  useEffect(() => {
    const els = document.querySelectorAll('.sl-reveal')
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => {
        if (e.isIntersecting) {
          e.target.classList.add('sl-in')
          io.unobserve(e.target)
        }
      }),
      { threshold: 0.08 },
    )
    els.forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [])
  return null
}

const FAQS = [
  ['Do emails send from my Gmail?', 'Yes. You connect your own Gmail and outreach sends from your address. See Gmail & Team Collaboration above.'],
  ['Where do replies go?', 'Replies are shown beside the lead in TetraMagnet (see Core Features), and automatic follow-up stopping is covered under Safety & Sending Controls.'],
  ['Can my team use it?', 'Yes. Invite members by email, assign roles and brands, and each person sends from their own mailbox.'],
  ['What happens when someone unsubscribes?', 'They join your suppression list and are removed from future sending automatically.'],
  ['How do I add leads?', 'Import a CSV or Excel file. We check for duplicates before you add leads to a batch.'],
]

export function FaqAccordion() {
  const [open, setOpen] = useState<number | null>(0)
  return (
    <div className="sl-faq-list">
      {FAQS.map(([q, a], i) => (
        <div className="sl-qa" key={q}>
          <button className="sl-qa-btn" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
            <span>{q}</span>
            <span className={`sl-qa-chevron${open === i ? ' sl-qa-chevron-open' : ''}`} aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
            </span>
          </button>
          {open === i && <p>{a}</p>}
        </div>
      ))}
    </div>
  )
}
