import Link from 'next/link'

/**
 * Tetramagnet hero — approved spec 2026-12-20. Centered, calm, one focal
 * point: headline, subhead, two buttons, small line, one framed product
 * screenshot. No promo bar, logo grid, gradient text or fake proof.
 * The screenshot card is a labelled placeholder until the genuine
 * approval-screen screenshot is supplied — never replace with fabricated UI.
 */
export function Hero() {
  return (
    <section className="hero sl-reveal">
      <div className="hero-inner">
        <h1 className="hero-title">
          Send outreach from your own Gmail. Never lose a reply.
        </h1>
        <p className="hero-sub">
          Import leads, approve a follow-up sequence, and manage every reply
          in one simple workspace. Free while in early access, no card
          required.
        </p>
        <div className="hero-btns">
          <Link href="/register" className="hero-btn hero-btn-primary">
            Create workspace
          </Link>
          <Link href="#how-it-works" className="hero-btn hero-btn-ghost">
            See how it works
          </Link>
        </div>
        <p className="hero-small">
          Sends from your own Gmail. You approve every batch.
        </p>
        {/* TEMPORARY PLACEHOLDER — replace with the genuine approval-screen
            screenshot. Do not replace with fabricated UI. */}
        <div
          className="hero-shot"
          role="img"
          aria-label="Temporary placeholder for the genuine Tetramagnet approval screen screenshot"
        >
          <div className="hero-shot-body">
            <strong>Approval screen screenshot coming here</strong>
            <span>
              Temporary placeholder — genuine screenshot to be added
            </span>
          </div>
        </div>
      </div>
    </section>
  )
}
