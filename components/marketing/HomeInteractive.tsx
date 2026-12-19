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
  ['Do emails send from my Gmail?', 'Yes. Connect your Gmail and cold outreach sends from your own mailbox, with daily limits you control.'],
  ['Where do replies go?', 'Replies come back into Tetramagnet beside the lead, and automated follow-ups stop immediately.'],
  ['Can my team use it?', 'Yes. Invite members by email, assign brands, and see performance by campaign and team member.'],
  ['What happens when someone unsubscribes?', 'They are added to your suppression list and removed from future sending automatically.'],
  ['How do I add leads?', 'Import a CSV or Excel file. Duplicates are checked before leads are added to a campaign.'],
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
