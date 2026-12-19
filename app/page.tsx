import type { Metadata } from 'next'
import Link from 'next/link'
import { LandingNavActions } from '@/components/marketing/LandingNavActions'
import { RevealRoot, FaqAccordion } from '@/components/marketing/HomeInteractive'
import { GmailIllustration } from '@/components/marketing/GmailIllustration'

/**
 * Tetramagnet homepage. Approved design 2026-12-18: Smartlead-style section
 * designs, violet/gold, keyword content from tetramagnet-seo content file.
 * Copy claims only proven features. Video placeholder: swap the
 * Hero screenshot placeholder must be replaced with a genuine product screenshot.
 */
export const metadata: Metadata = {
  title: 'Send Cold Email from Your Own Gmail | Tetramagnet',
  description:
    'Tetramagnet is cold email outreach software for small teams. Import leads, approve follow-up sequences, send from your own Gmail, and track opens, clicks and replies in one place.',
}

const FEATURES = [
  { title: 'Replies in one place', icon: '↩', tone: 'sl-chev-b1', side: 'right', body: 'Read every reply beside the lead and campaign that produced it. No more searching your inbox to find who answered.' },
  { title: 'Follow-up sequences', icon: '⟳', tone: 'sl-chev-b2', side: 'left', body: 'Plan Day 1, Day 3 and Day 6 emails once. Tetramagnet keeps the schedule and stops on reply.' },
  { title: 'Cold email templates', icon: '✉', tone: 'sl-chev-b3', side: 'right', body: 'Personalise names, companies and details without rewriting every email.' },
  { title: 'Open & click tracking', icon: '◔', tone: 'sl-chev-b4', side: 'left', body: 'Know who opened, who clicked and who needs attention first.' },
  { title: 'Teams & brands', icon: '👥', tone: 'sl-chev-b5', side: 'right', body: 'Admin and member roles, separate brands in one workspace, invite by email.' },
  { title: 'Safety first', icon: '🛡', tone: 'sl-chev-b6', side: 'left', body: 'Daily sender limits, unsubscribe handling and suppression checks before every send.' },
]

export default function HomePage() {
  return (
    <div className="sl-page">
      <RevealRoot />
      <header className="sl-nav">
        <Link href="/" className="sl-logo">tetra<span>magnet</span></Link>
        <nav className="sl-links" aria-label="Homepage">
          <Link href="#features">Features</Link>
          <Link href="#how-it-works">How it works</Link>
          <Link href="#safety">Safety</Link>
          <Link href="#faq">FAQ</Link>
        </nav>
        <details className="p2-mobile-nav">
          <summary aria-label="Open navigation menu">☰ Menu</summary>
          <nav aria-label="Mobile homepage">
            <Link href="#features">Features</Link>
            <Link href="#how-it-works">How it works</Link>
            <Link href="#safety">Safety</Link>
            <Link href="#faq">FAQ</Link>
          </nav>
        </details>
        <LandingNavActions />
      </header>

      <section className="sl-hero sl-reveal p2-hero">
        <div className="p2-hero-text">
          <span className="sl-eyebrow">COLD EMAIL OUTREACH SOFTWARE</span>
          <h1>Send outreach from your own Gmail.<br /><span className="sl-grad">Never lose a reply.</span></h1>
          <p className="sl-sub">TetraMagnet helps small teams run cold email follow-ups from their own Gmail accounts — import your leads, approve the sequence once, and manage every reply in one place.</p>
          <div className="sl-btns">
            <Link href="/register" className="sl-btn sl-btn-primary">Create your workspace</Link>
            <Link href="#how-it-works" className="sl-btn sl-btn-ghost">See how it works</Link>
          </div>
          <p className="p2-support">Send from your own Gmail · No shared sending pool</p>
        </div>
        {/* TEMPORARY DEVELOPMENT PLACEHOLDER — replace with a genuine TetraMagnet product screenshot before publishing as final. Do not replace with fabricated UI. */}
        <div className="p2-shot" role="img" aria-label="Temporary placeholder for a genuine TetraMagnet product screenshot">
          <div className="p2-shot-bar" aria-hidden="true"><span /><span /><span /><em>app.tetramagnet.com</em></div>
          <div className="p2-shot-body">
            <strong>Product screenshot coming here</strong>
            <span>Temporary development placeholder — genuine screenshot to be added</span>
          </div>
        </div>
      </section>

      <section className="sl-section sl-reveal">
        <div className="sl-center">
          <span className="sl-eyebrow">The problem</span>
          <h2>Follow-ups should not live in your head.</h2>
          <p className="sl-sub">Leads in a spreadsheet. Replies buried in an inbox. The second email never sent. Manual outreach breaks down in the same places every time.</p>
        </div>
        <div className="sl-ba-stage">
          <div className="sl-card sl-ba-card sl-ba-before">
            <span className="sl-badge sl-badge-before">BEFORE · MANUAL OUTREACH</span>
            <ul className="sl-ba-list">
              <li><span className="sl-ba-icon sl-ba-icon-x" aria-hidden="true">✕</span>Leads scattered across sheets and notes</li>
              <li><span className="sl-ba-icon sl-ba-icon-x" aria-hidden="true">✕</span>Follow-ups forgotten after the first email</li>
              <li><span className="sl-ba-icon sl-ba-icon-x" aria-hidden="true">✕</span>A reply arrives, but the sequence keeps sending</li>
              <li><span className="sl-ba-icon sl-ba-icon-x" aria-hidden="true">✕</span>No idea who opened, clicked or replied</li>
            </ul>
          </div>
          <div className="sl-card sl-ba-card sl-ba-after">
            <span className="sl-badge sl-badge-violet">AFTER · WITH TETRAMAGNET</span>
            <ul className="sl-ba-list">
              <li><span className="sl-ba-icon sl-ba-icon-ok" aria-hidden="true">✓</span>One clean list you can trust</li>
              <li><span className="sl-ba-icon sl-ba-icon-ok" aria-hidden="true">✓</span>Every follow-up is planned in advance</li>
              <li><span className="sl-ba-icon sl-ba-icon-ok" aria-hidden="true">✓</span>Conversations continue instead of colliding with automated emails</li>
              <li><span className="sl-ba-icon sl-ba-icon-ok" aria-hidden="true">✓</span>You always know what needs your attention today</li>
            </ul>
          </div>
        </div>
      </section>

      <section className="sl-section sl-reveal" id="how-it-works">
        <div className="sl-center">
          <span className="sl-eyebrow">How it works</span>
          <h2>From lead list to reply in three steps.</h2>
          <p className="sl-sub">Set up a campaign in minutes and plan every follow-up day in advance.</p>
        </div>
        <ol className="p2-steps">
          <li className="p2-step"><span className="p2-num" aria-hidden="true">1</span><h3>Import your leads</h3><p>Upload a CSV or Excel file and start from one clean list.</p></li>
          <li className="p2-step"><span className="p2-num" aria-hidden="true">2</span><h3>Review and approve your sequence</h3><p>Choose your template, sender and follow-up days, then approve the batch before anything sends.</p></li>
          <li className="p2-step"><span className="p2-num" aria-hidden="true">3</span><h3>Send and manage replies</h3><p>Send your approved sequence and manage replies in one inbox inside TetraMagnet.</p></li>
        </ol>
      </section>

      <section className="sl-section sl-reveal" id="features">
        <div className="sl-center">
          <span className="sl-eyebrow">Features</span>
          <h2>Everything cold email outreach needs. Nothing it doesn’t.</h2>
        </div>
        <div className="sl-chev">
          {FEATURES.map((f) => (
            <div className={`sl-chev-row sl-chev-${f.side}`} key={f.title}>
              <p className="sl-chev-txt">{f.body}</p>
              <div className={`sl-chev-bar ${f.tone}`}>
                <span className="sl-chev-icon" aria-hidden="true">{f.icon}</span>
                <h3>{f.title}</h3>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="sl-section sl-reveal">
        <div className="sl-split">
          <div>
            <span className="sl-eyebrow">Send from your own Gmail</span>
            <h2 className="sl-left">Cold email from the mailbox your leads already trust.</h2>
            <div className="sl-row-item"><h4>Your address, your reputation</h4><p>Connect your Gmail and every outreach email sends from your own address — not a shared sending pool.</p></div>
            <div className="sl-row-item"><h4>Each member, own mailbox</h4><p>Each team member connects their own mailbox, with daily limits you control.</p></div>
            <div className="sl-row-item"><h4>Approval before sending</h4><p>No batch goes out until you approve it.</p></div>
          </div>
          <div className="sl-panel sl-panel-flush sl-gmail-panel">
            <div className="sl-gmail-approved">
              <span className="sl-gmail-approved-check">✓</span>
              <span><strong>Batch approved by you</strong><small>Nothing sends without your OK</small></span>
            </div>
            {/* Hard-coded inline SVG illustration — no external image file */}
            <div className="sl-gmail-illustration">
              <GmailIllustration />
            </div>
            <div className="sl-gmail-bottom">
              <div className="sl-gmail-limit">
                <strong>38/50</strong>
                <span>sent today</span>
                <span className="sl-gmail-bar"><i /></span>
              </div>
              <div className="sl-gmail-reply">
                <span className="sl-gmail-avatar">DS</span>
                <span>
                  <strong>Daniel Smith · REPLY</strong>
                  <span className="sl-gmail-quote">“Sounds good. Send me the details.”</span>
                  <span className="sl-gmail-stopped">Follow-up sequence stopped automatically</span>
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="sl-section sl-reveal">
        <div className="sl-center">
          <span className="sl-eyebrow">Cold email tracking</span>
          <h2>Know exactly what happened after you pressed send.</h2>
          <p className="sl-sub">Track email opens, link clicks and replies for every campaign — and which leads are warm enough for a personal email today.</p>
        </div>
        <div className="sl-kpis">
          <div className="sl-kpi"><b>46%</b><span>Open rate</span></div>
          <div className="sl-kpi"><b>14%</b><span>Click rate</span></div>
          <div className="sl-kpi"><b>18</b><span>Replies today</span></div>
        </div>
      </section>

      <section className="sl-section sl-reveal" id="safety">
        <div className="sl-grid2">
          <div className="sl-card">
            <h3>Built for teams and brands.</h3>
            <p>Admin and member roles, separate brands in one workspace, invite by email — each person sends from their own Gmail.</p>
          </div>
          <div className="sl-card">
            <h3>Safety before sending.</h3>
            <p>Daily sender limits, unsubscribe suppression, approval before a batch sends, and sequences that stop on reply or unsubscribe.</p>
          </div>
        </div>
      </section>

      <section className="sl-section sl-reveal" id="resources">
        <div className="sl-center">
          <span className="sl-eyebrow">Free resources</span>
          <h2>Cold email templates that get replies.</h2>
        </div>
        <div className="sl-grid3">
          <div className="sl-card"><span className="sl-badge">TEMPLATES</span><h3 className="sl-mt">Cold email follow-up templates</h3><p>10 copy-ready follow-ups with timing.</p></div>
          <div className="sl-card"><span className="sl-badge">GUIDE</span><h3 className="sl-mt">Follow-up after no response</h3><p>What to send on Day 3, Day 6 and the breakup email.</p></div>
          <div className="sl-card"><span className="sl-badge">FREE TOOL</span><h3 className="sl-mt">Subject line tester</h3><p>Check length and spam words before you send.</p></div>
        </div>
      </section>

      <section className="sl-faq-section sl-reveal" id="faq">
        <span className="sl-faq-shape sl-faq-shape-a" aria-hidden="true" />
        <span className="sl-faq-shape sl-faq-shape-b" aria-hidden="true" />
        <div className="sl-faq-card">
          <h2 className="sl-faq-title">Frequently Asked <strong>Questions</strong></h2>
          <FaqAccordion />
        </div>
      </section>

      <section className="sl-cta-wrap sl-reveal">
        <div className="sl-cta">
          <div className="sl-cta-waves" aria-hidden="true" />
          <div className="sl-cta-content">
            <div className="sl-cta-eyebrow">Start today</div>
            <h2>Send your first sequence from your own Gmail.</h2>
            <p>Import your leads, approve the follow-ups once, and never lose a reply again.</p>
            <div className="sl-cta-btns">
              <Link href="/register" className="sl-cta-btn">Create your workspace <span className="sl-cta-arr">↗</span></Link>
              <Link href="#how-it-works" className="sl-cta-btn sl-cta-btn-ghost">See how it works <span className="sl-cta-arr">↗</span></Link>
            </div>
          </div>
        </div>
      </section>

      <footer className="sl-footer">
        <div>
          <strong className="sl-footer-logo">tetra<span>magnet</span></strong>
          <p>Cold email outreach from your own Gmail, with replies you never lose.</p>
        </div>
        <div>
          <h5>Product</h5>
          <Link href="#features">Features</Link>
          <Link href="#how-it-works">How it works</Link>
          <Link href="#safety">Safety</Link>
        </div>
        <div>
          <h5>Resources</h5>
          <Link href="#resources">Follow-up templates</Link>
          <Link href="#resources">Cold email templates</Link>
          <Link href="#faq">FAQ</Link>
        </div>
        <div>
          <h5>Company</h5>
          <Link href="/login">Sign in</Link>
          <Link href="/register">Create workspace</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
        </div>
      </footer>
    </div>
  )
}
