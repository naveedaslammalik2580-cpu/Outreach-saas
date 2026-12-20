import Link from 'next/link'

/**
 * Tetramagnet pricing — one plan, free while in early access (user
 * decision 2026-12-20). No "most popular" highlight, no discounts,
 * no invented limits. When paid plans exist, add them here and both
 * the homepage section and /pricing update together.
 */
const INCLUDED = [
  'Send from your own Gmail',
  'Approve every batch before it sends',
  'Follow-up sequences that stop on reply',
  'Replies managed in one workspace',
  'Automatic unsubscribe handling',
  'Daily sending limits that protect your Gmail',
]

export function PricingCards() {
  return (
    <div className="pricing-card">
      <p className="pricing-plan">Early access</p>
      <p className="pricing-price">
        Free <span>while in early access</span>
      </p>
      <p className="pricing-note">No card required.</p>
      <ul className="pricing-list">
        {INCLUDED.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <Link href="/register" className="hero-btn hero-btn-primary pricing-cta">
        Create workspace
      </Link>
    </div>
  )
}
