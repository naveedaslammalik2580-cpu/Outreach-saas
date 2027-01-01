'use client'

import { useRef, useState } from 'react'

const FAQS: Array<[string, string]> = [
  ['Do emails send from my Gmail?', 'Yes. You connect your own Gmail and send from that address.'],
  ['Where do replies go?', 'Replies matched to your outreach appear alongside the lead. When Tetramagnet records a reply, it stops the remaining follow-ups.'],
  ['Can my team use it?', 'Yes. Invite members by email, assign roles and brands, and each person sends from their own mailbox.'],
  ['What happens when someone unsubscribes?', 'They join your suppression list and are removed from future sending automatically.'],
  ['Can I schedule a single email?', 'Yes. Open a lead, select Send email and choose Schedule for later. In Outreach, open Scheduled to change the time or cancel a pending email.'],
  ['Do I have to keep my browser open?', 'No. Approved batches run on the server. Sending windows, daily limits and mailbox availability determine when each message goes out.'],
  ['Is it really free?', 'Yes. Tetramagnet is free while in early access, and no card is required to create a workspace.'],
]

export function FAQ() {
  const [open, setOpen] = useState<number | null>(0)
  const buttons = useRef<Array<HTMLButtonElement | null>>([])

  function onKeyDown(event: React.KeyboardEvent, index: number) {
    let next: number | null = null
    if (event.key === 'ArrowDown') next = (index + 1) % FAQS.length
    if (event.key === 'ArrowUp') next = (index - 1 + FAQS.length) % FAQS.length
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = FAQS.length - 1
    if (next !== null) {
      event.preventDefault()
      buttons.current[next]?.focus()
    }
  }

  return (
    <section className="faq-section" id="faq" aria-labelledby="faq-title">
      <div className="faq-inner">
        <p className="pricing-eyebrow">FAQ</p>
        <h2 className="faq-title" id="faq-title">Frequently asked questions</h2>
        <div className="faq-list">
          {FAQS.map(([question, answer], index) => {
            const isOpen = open === index
            const buttonId = `faq-button-${index}`
            const panelId = `faq-panel-${index}`
            return (
              <div className="faq-item" key={question}>
                <h3 className="faq-question">
                  <button
                    ref={(element) => { buttons.current[index] = element }}
                    id={buttonId}
                    type="button"
                    className="faq-button"
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => setOpen(isOpen ? null : index)}
                    onKeyDown={(event) => onKeyDown(event, index)}
                  >
                    <span>{question}</span>
                    <span className={`faq-chevron${isOpen ? ' faq-chevron-open' : ''}`} aria-hidden="true">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
                    </span>
                  </button>
                </h3>
                <div id={panelId} role="region" aria-labelledby={buttonId} hidden={!isOpen}>
                  <p className="faq-answer">{answer}</p>
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}
