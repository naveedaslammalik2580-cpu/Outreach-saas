import type { Metadata } from 'next'
import { pageMetadata } from '@/lib/marketing/metadata'
import { Footer } from '@/components/marketing/Footer'

export const metadata: Metadata = pageMetadata({
  title: 'Refund and cancellation policy — Tetramagnet',
  description: 'Tetramagnet refund and cancellation policy.',
  path: '/refund',
})

export default function RefundPage() {
  return (
    <>
      <main className="pricing-page">
        <div className="pricing-inner contact-inner">
          <p className="pricing-eyebrow">LEGAL</p>
          <h1 className="pricing-title">Refund and cancellation policy</h1>
          <p className="pricing-sub">Effective date: 20 December 2026</p>
          <div className="about-copy">
            <p>
              Tetramagnet is currently free while in early access. No card is
              required, nothing is charged, and there is therefore nothing to
              refund or cancel during early access.
            </p>
            <p>
              When paid plans are introduced, this page will be updated before any
              charge is made. The following details are still to be filled in:
            </p>
            <ul>
              <li>[REFUND WINDOW — TO BE FILLED IN]</li>
              <li>[HOW TO REQUEST A REFUND — TO BE FILLED IN]</li>
              <li>[HOW CANCELLATION WORKS — TO BE FILLED IN]</li>
              <li>[WHAT HAPPENS TO YOUR DATA AFTER CANCELLATION — TO BE FILLED IN]</li>
            </ul>
            <p>
              Questions: [YOUR EMAIL — TO BE FILLED IN]
            </p>
          </div>
        </div>
      </main>
      <Footer />
    </>
  )
}
