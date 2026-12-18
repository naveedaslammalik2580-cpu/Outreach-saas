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

const TABS = [
  {
    title: 'Import your leads',
    desc: 'CSV or Excel, duplicates checked.',
    panel: (
      <>
        <strong>Import leads</strong>
        <div className="sl-mini-row"><span>leads.csv · 248 rows</span><b className="sl-green">12 duplicates removed</b></div>
        <div className="sl-mini-row"><span>Ready for campaign</span><b>236 leads</b></div>
      </>
    ),
  },
  {
    title: 'Approve the sequence',
    desc: 'Template, sender, follow-up days.',
    panel: (
      <>
        <strong>Approve sequence</strong>
        <div className="sl-mini-row"><span>Day 1 · First email</span><b>Approved</b></div>
        <div className="sl-mini-row"><span>Day 3 · Follow-up</span><b>Approved</b></div>
        <div className="sl-mini-row"><span>Day 6 · Last nudge</span><b>Approved</b></div>
      </>
    ),
  },
  {
    title: 'Track every reply',
    desc: 'Opens, clicks, replies — stop on reply.',
    panel: (
      <>
        <strong>Track replies</strong>
        <div className="sl-mini-row"><span>Ayesha Khan</span><b className="sl-green">Replied · stopped</b></div>
        <div className="sl-mini-row"><span>Open rate</span><b>46%</b></div>
      </>
    ),
  },
]

export function HowTabs() {
  const [active, setActive] = useState(0)
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (paused || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const t = setInterval(() => setActive((a) => (a + 1) % TABS.length), 2600)
    return () => clearInterval(t)
  }, [paused])
  return (
    <div onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <div className="sl-tabs" role="tablist" aria-label="How it works">
        {TABS.map((tab, i) => (
          <button
            key={tab.title}
            role="tab"
            aria-selected={active === i}
            className={`sl-tab${active === i ? ' sl-tab-active' : ''}`}
            onClick={() => setActive(i)}
          >
            <span className="sl-tab-icon">{i + 1}</span>
            <span className="sl-tab-title">{tab.title}</span>
            <span className="sl-tab-desc">{tab.desc}</span>
          </button>
        ))}
      </div>
      <div className="sl-panel">
        <div className="sl-panel-card" key={active}>{TABS[active].panel}</div>
      </div>
    </div>
  )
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
