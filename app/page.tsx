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
  { title: 'Lead Management', icon: '◉', body: 'Import leads from CSV or Excel. Duplicates are checked before leads are added, so the same person never enters a campaign twice.' },
  { title: 'Email Sequences', icon: '⟳', body: 'Plan Day 1, Day 3 and Day 6 follow-ups once, so every step is prepared in advance and no follow-up is forgotten.' },
  { title: 'Templates', icon: '✉', body: 'Write once, personalise with names, companies and details, and reuse the same proven message across campaigns.' },
  { title: 'Reply Management', icon: '↩', body: 'Read every reply beside the lead and campaign that produced it. No more searching your inbox to find who answered.' },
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

      <section className="sl-hero sl-reveal p2-hero sec-bg-lavender">
       <div className="p2-hero-split">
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
       </div>
      </section>

      <section className="sl-section sl-reveal sec-bg-white">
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

      <section className="sl-section sl-reveal sec-bg-lavender" id="how-it-works">
        <div className="sl-center">
          <span className="sl-eyebrow">How it works</span>
          <h2>From lead list to reply in three steps.</h2>
        </div>
        <div className="sl-zig">
          <div className="sl-zig-cols">
            <div><h3>Import your leads</h3><p>CSV or Excel, duplicates removed.</p></div>
            <div><h3>Approve the sequence</h3><p>Nothing sends without your OK.</p></div>
            <div><h3>Track every reply</h3><p>Follow-ups stop on reply.</p></div>
          </div>
          <svg className="sl-zig-svg" viewBox="0 0 920 300" role="img" aria-label="Three steps: import leads, approve the sequence, track every reply">
            <polyline points="20,190 160,270 300,110 460,270 620,110 760,270 900,110" fill="none" stroke="#111111" strokeWidth="36" strokeLinejoin="round" strokeLinecap="round" />
            <circle cx="160" cy="238" r="40" fill="#ffffff" stroke="#C4B5FD" strokeWidth="2" />
            <text x="160" y="250" textAnchor="middle" fontSize="30" fill="#6D28D9">⇪</text>
            <circle cx="460" cy="238" r="40" fill="#ffffff" stroke="#C4B5FD" strokeWidth="2" />
            <text x="460" y="250" textAnchor="middle" fontSize="30" fill="#6D28D9">✓</text>
            <circle cx="760" cy="238" r="40" fill="#ffffff" stroke="#C4B5FD" strokeWidth="2" />
            <text x="760" y="250" textAnchor="middle" fontSize="30" fill="#6D28D9">↩</text>
            <text x="238" y="196" fill="#ffffff" fontSize="14" fontWeight="800" textAnchor="middle" transform="rotate(-49 238 196)">STEP 1</text>
            <text x="538" y="196" fill="#ffffff" fontSize="14" fontWeight="800" textAnchor="middle" transform="rotate(-49 538 196)">STEP 2</text>
            <text x="838" y="196" fill="#ffffff" fontSize="14" fontWeight="800" textAnchor="middle" transform="rotate(-49 838 196)">STEP 3</text>
          </svg>
          <div className="sl-zig-cols">
            <div><h3>236 leads ready</h3><p>12 duplicates removed.</p></div>
            <div><h3>Day 1 → 3 → 6</h3><p>On schedule, within limit.</p></div>
            <div><h3>Reply received</h3><p>Sequence stopped.</p></div>
          </div>
        </div>
      </section>

      <section className="sl-section sl-reveal sec-bg-white" id="features">
        <div className="sl-center">
          <span className="sl-eyebrow">CORE FEATURES</span>
          <h2>Everything cold email outreach needs. Nothing it doesn&apos;t.</h2>
          <p className="sl-sub">Four tools that cover the whole outreach workflow, without the clutter.</p>
        </div>
        <div className="p3-features">
          {FEATURES.map((f) => (
            <article className="p3-feature" key={f.title}>
              <span className="p3-icon" aria-hidden="true">{f.icon}</span>
              <h3>{f.title}</h3>
              <p>{f.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="sl-section sl-reveal sec-bg-lavender">
        <div className="p3-split">
          <div className="p3-split-text">
            <span className="sl-eyebrow">SEND FROM YOUR OWN GMAIL</span>
            <h2 className="sl-left">Cold email from the mailbox your leads already trust.</h2>
            <p className="p3-desc">Connect your Gmail and every outreach email sends from your own address — not a shared sending pool your leads have never seen.</p>
            <div className="sl-row-item"><h4>Your mailbox, your address</h4><p>Replies and reputation stay with the account your leads already recognise.</p></div>
            <div className="sl-row-item"><h4>Every member sends from their own Gmail</h4><p>Each team member connects their own mailbox, so outreach always comes from a real person.</p></div>
            <div className="sl-row-item"><h4>Roles and brands</h4><p>Invite members by email, set admin or member roles, and keep separate brands in one workspace.</p></div>
            <Link href="/register" className="sl-btn sl-btn-primary p3-cta">Connect your Gmail</Link>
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

      <section className="sl-section sl-reveal sec-bg-white" id="safety">
        <div className="sl-center">
          <span className="sl-eyebrow">SAFETY &amp; SENDING CONTROLS</span>
          <h2>Safety before sending.</h2>
          <p className="sl-sub">Four controls protect your mailbox and your leads on every campaign.</p>
        </div>
        <div className="p3-features">
          <article className="p3-feature"><span className="p3-icon" aria-hidden="true">✓</span><h3>Campaign approval</h3><p>Nothing sends until you review and approve the batch.</p></article>
          <article className="p3-feature"><span className="p3-icon" aria-hidden="true">◉</span><h3>Daily sending limits</h3><p>Each sender has a daily sending limit to help control campaign volume.</p></article>
          <article className="p3-feature"><span className="p3-icon" aria-hidden="true">■</span><h3>Stop on reply</h3><p>The moment a lead replies, their follow-up sequence stops automatically. No awkward extra email.</p></article>
          <article className="p3-feature"><span className="p3-icon" aria-hidden="true">⊘</span><h3>Unsubscribe protection</h3><p>Anyone who unsubscribes is added to your suppression list and removed from future sending.</p></article>
        </div>
      </section>

      <section className="sl-section sl-reveal sec-bg-dark sec-tracking">
        <div className="sl-center">
          <span className="sl-eyebrow">COLD EMAIL TRACKING</span>
          <h2>Know exactly what happened after you pressed send.</h2>
          <p className="sl-sub">See opens, clicks and replies for every campaign, and spot the leads who are warm enough for a personal email today.</p>
        </div>
        <div className="sl-grid3 p4-track-features">
          <div className="sl-card"><h3>Open and click tracking</h3><p>Know who opened, who clicked, and which follow-up got the attention.</p></div>
          <div className="sl-card"><h3>Reply statistics</h3><p>Reply counts and rates sit beside each campaign, not buried in an inbox.</p></div>
          <div className="sl-card"><h3>Campaign performance</h3><p>Compare sent, opened, clicked and replied across campaigns and team members.</p></div>
        </div>
        {/* TEMPORARY DEVELOPMENT PLACEHOLDER — replace with a genuine dashboard/performance screenshot from a test workspace. Do not replace with fabricated UI. */}
        <div className="p2-shot p4-shot" role="img" aria-label="Temporary placeholder for a genuine TetraMagnet performance screenshot">
          <div className="p2-shot-bar" aria-hidden="true"><span /><span /><span /><em>app.tetramagnet.com</em></div>
          <div className="p2-shot-body p4-shot-body">
            <strong>Performance screenshot coming here</strong>
            <span>Temporary development placeholder — genuine screenshot to be added</span>
          </div>
        </div>
        <div className="sl-kpis p4-kpis">
          <div className="sl-kpi"><b>46%</b><span>Open rate</span></div>
          <div className="sl-kpi"><b>14%</b><span>Click rate</span></div>
          <div className="sl-kpi"><b>18</b><span>Replies</span></div>
        </div>
        <p className="p4-sample">Sample data shown for illustration.</p>
      </section>

      <section className="sl-section sl-reveal sec-bg-white" id="resources">
        <div className="sl-center">
          <span className="sl-eyebrow">FREE RESOURCES</span>
          <h2>Cold email templates that get replies.</h2>
          <p className="sl-sub">Practical guides and copy-ready templates for small teams, written from the same workflow TetraMagnet automates.</p>
        </div>
        <div className="sl-grid3">
          <div className="sl-card p4-resource"><span className="sl-badge">COMING SOON</span><h3 className="sl-mt">Cold email follow-up templates</h3><p>Copy-ready follow-ups with timing for Day 3, Day 6 and the breakup email.</p></div>
          <div className="sl-card p4-resource"><span className="sl-badge">COMING SOON</span><h3 className="sl-mt">Follow-up email after no response</h3><p>What to send when a lead goes quiet, without sounding pushy.</p></div>
          <div className="sl-card p4-resource"><span className="sl-badge">COMING SOON</span><h3 className="sl-mt">Follow-up email subject lines</h3><p>Short subject lines that earn the open.</p></div>
        </div>
      </section>

      <section className="sl-faq-section sl-reveal" id="faq">
        <span className="sl-faq-shape sl-faq-shape-a" aria-hidden="true" />
        <span className="sl-faq-shape sl-faq-shape-b" aria-hidden="true" />
        <div className="sl-faq-card">
          <div className="p4-faq-eyebrow"><span className="sl-eyebrow">FAQ</span></div>
          <h2 className="sl-faq-title">Frequently Asked <strong>Questions</strong></h2>
          <FaqAccordion />
        </div>
      </section>

      <section className="sl-cta-wrap sl-reveal">
        <div className="sl-cta">
          <div className="sl-cta-waves" aria-hidden="true" />
          <div className="sl-cta-content">
            <div className="sl-cta-eyebrow">START TODAY</div>
            <h2>Your next follow-up should not depend on memory.</h2>
            <p>Create a workspace, import your first leads, and approve your first cold email sequence today.</p>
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
          <Link href="#features">Core Features</Link>
          <Link href="#how-it-works">How it works</Link>
          <Link href="#safety">Safety</Link>
          <Link href="#faq">FAQ</Link>
        </div>
        <div>
          <h5>Company</h5>
          <Link href="/login">Sign in</Link>
          <Link href="/register">Create workspace</Link>
        </div>
        <div>
          <h5>Legal</h5>
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
        </div>
      </footer>
    </div>
  )
}
