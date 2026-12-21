import Link from 'next/link'

export function FinalCTA() {
  return (
    <section className="final-cta" aria-labelledby="final-cta-title">
      <div className="final-cta-inner final-cta-card">
        <h2 id="final-cta-title">Your next follow-up should not depend on memory.</h2>
        <p>Import leads, approve a follow-up sequence, and manage every reply in one simple workspace.</p>
        <Link href="/register" className="hero-btn hero-btn-primary">Create workspace</Link>
        <p className="final-cta-small">Free while in early access, no card required.</p>
      </div>
    </section>
  )
}
