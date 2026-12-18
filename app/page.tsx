import Link from 'next/link'
import { LandingNavActions } from '@/components/marketing/LandingNavActions'
import { HomeMotion } from '@/components/marketing/Reveal'

/**
 * Tetramagnet homepage. Approved design 2026-12-18: light Violet + Gold,
 * animated gradient/dot backgrounds, scroll reveal, count-up dashboard.
 * Copy claims only proven features (Gmail sending, CSV import, sequences,
 * open/click/reply tracking, unsubscribe safety, team/brands).
 * Hero photo: Unsplash (photo-1522071820081-009f0129c71c), served from the
 * Unsplash CDN because the GitHub connector cannot push binary files.
 */

const problems = [
  { title: 'Leads everywhere', desc: 'Names in sheets, inboxes and notes — with no clear next step.' },
  { title: 'Forgotten follow-ups', desc: 'Interested leads go cold because nobody sent the second email.' },
  { title: 'Replies get lost', desc: 'A reply arrives, but the sequence keeps sending anyway.' },
]

const steps = [
  { n: '1', title: 'Import your leads', desc: 'Upload a CSV or Excel file. Duplicates are checked before anything is added.' },
  { n: '2', title: 'Approve the sequence', desc: 'Choose a template, sender and follow-up days. Nothing sends until you approve.' },
  { n: '3', title: 'Track every reply', desc: 'See opens, clicks and replies. Follow-ups stop when a lead answers.' },
]

const features = [
  { title: 'Your own Gmail', desc: 'Emails come from the mailbox your leads already trust.' },
  { title: 'Templates', desc: 'Personalise names, companies and details without rewriting every email.' },
  { title: 'Follow-up sequences', desc: 'Plan the next emails once and let Tetramagnet keep the schedule.' },
  { title: 'Open & click tracking', desc: 'Know who opened, who clicked and who needs attention.' },
  { title: 'Replies in one place', desc: 'Read replies beside the lead and campaign that produced them.' },
  { title: 'Performance', desc: 'See sent, opened, clicked and replied — by campaign and team member.' },
]

const teamPoints = [
  'Admin and member roles',
  'Separate brands in one workspace',
  'Invite members by email',
  'Each person sends from their own mailbox',
]

const safetyPoints = [
  'Daily sender limits',
  'Unsubscribe handling',
  'Suppression checks',
  'Approval before a batch sends',
]

const faqs = [
  { q: 'Do emails send from my Gmail?', a: 'Yes. Connect your Gmail and outreach sends from your own mailbox.' },
  { q: 'Where do replies go?', a: 'Replies come back into Tetramagnet beside the lead, and follow-ups stop.' },
  { q: 'Can my team use it?', a: 'Yes. Invite members, assign brands and see team performance.' },
  { q: 'What happens when someone unsubscribes?', a: 'They are suppressed and removed from future sending.' },
]

const stats = [
  { value: 128, suffix: '', label: 'Sent today', delta: '▲ 24 vs yesterday', bar: '72%' },
  { value: 46, suffix: '%', label: 'Open rate', delta: '59 opened', bar: '46%' },
  { value: 14, suffix: '%', label: 'Click rate', delta: '18 clicked', bar: '28%' },
  { value: 18, suffix: '', label: 'Replies', delta: '14% reply rate', bar: '36%' },
]

const rows = [
  { initials: 'AK', color: '#6D28D9', name: 'Ayesha Khan', note: 'Replied 12 min ago', pill: 'Replied', pillClass: 'bg-green-100 text-emerald-700' },
  { initials: 'DS', color: '#D97706', name: 'Daniel Smith', note: 'Step 2 due today', pill: 'Follow-up due', pillClass: 'bg-amber-100 text-amber-800' },
  { initials: 'MG', color: '#0F766E', name: 'Maria Garcia', note: 'Opened twice · clicked pricing', pill: 'Interested', pillClass: 'bg-violet-100 text-violet-700' },
]

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-bg text-ink">
      <HomeMotion />

      <nav className="sticky top-0 z-50 flex items-center justify-between gap-4 px-5 sm:px-8 py-3.5 border-b border-border bg-bg2/95 backdrop-blur-md">
        <span className="text-lg font-extrabold tracking-tight select-none">
          tetra<span className="text-accent">magnet</span>
        </span>
        <div className="hidden md:flex items-center gap-6 text-sm font-semibold text-muted">
          <a href="#features" className="hover:text-accent transition-colors">Features</a>
          <a href="#how-it-works" className="hover:text-accent transition-colors">How it works</a>
          <a href="#safety" className="hover:text-accent transition-colors">Safety</a>
          <a href="#faq" className="hover:text-accent transition-colors">FAQ</a>
        </div>
        <LandingNavActions />
      </nav>

      <section className="home-hero home-reveal relative overflow-hidden px-5 sm:px-8 py-14 sm:py-20">
        <span className="home-blob home-blob-a" aria-hidden="true" />
        <span className="home-blob home-blob-b" aria-hidden="true" />
        <div className="relative z-[1] grid lg:grid-cols-[0.92fr_1.08fr] gap-10 items-center max-w-6xl mx-auto">
          <div>
            <span className="inline-block bg-bg2 text-accent border border-violet-200 rounded-full px-3 py-1 text-xs font-bold mb-5">
              Email outreach, simplified
            </span>
            <h1 className="text-4xl sm:text-5xl font-extrabold tracking-tight leading-[1.07] mb-5">
              Send outreach from your own Gmail.{' '}
              <span className="text-accent">Never lose a reply.</span>
            </h1>
            <p className="text-base sm:text-lg text-muted leading-relaxed mb-7 max-w-xl">
              Import leads, approve a follow-up sequence, and see opens, clicks and
              replies in one simple workspace.
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
              <Link href="/register" className="home-btn px-6 py-3.5 rounded-xl bg-accent text-white font-semibold text-sm text-center hover:bg-accent2">
                Create your workspace
              </Link>
              <a href="#how-it-works" className="home-btn px-6 py-3.5 rounded-xl border border-border bg-bg2 text-ink font-semibold text-sm text-center hover:border-accent hover:text-accent">
                See how it works
              </a>
            </div>
            <ul className="mt-6 space-y-1.5 text-sm text-muted">
              <li><span className="text-emerald-700 font-bold mr-2">✓</span>No spreadsheet follow-ups</li>
              <li><span className="text-emerald-700 font-bold mr-2">✓</span>Replies in one place</li>
              <li><span className="text-emerald-700 font-bold mr-2">✓</span>You approve before sending</li>
            </ul>
          </div>

          <div className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="https://images.unsplash.com/photo-1522071820081-009f0129c71c?w=1600&q=80&auto=format&fit=crop"
              alt="Sales team working together on laptops in a bright office"
              className="home-photo w-full h-[240px] sm:h-[285px] object-cover rounded-2xl shadow-xl"
              loading="eager"
            />
            <div className="home-float absolute right-3 top-3.5 bg-bg2 border border-border rounded-xl px-3 py-2.5 shadow-lg text-xs">
              <b className="block">
                <span className="home-pulse" aria-hidden="true" />
                New reply
              </b>
              <span className="text-emerald-700 font-bold">Ayesha replied · follow-up stopped</span>
            </div>

            <div className="mt-3 bg-bg2 border border-border rounded-2xl p-4 shadow-xl shadow-violet-600/10">
              <div className="flex items-start justify-between mb-3">
                <div>
                  <div className="text-sm font-extrabold">Today&rsquo;s outreach</div>
                  <div className="text-[11px] text-muted mt-0.5">
                    New Buyer sequence · Sending from your Gmail
                  </div>
                </div>
                <span className="rounded-full bg-green-100 text-emerald-700 px-2.5 py-0.5 text-[10px] font-bold">
                  ● Live
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {stats.map((s) => (
                  <div key={s.label} className="bg-bg border border-border rounded-xl p-2.5">
                    <b className="block text-xl tracking-tight">
                      <span data-count={s.value}>0</span>
                      {s.suffix}
                    </b>
                    <span className="text-[11px] text-muted">{s.label}</span>
                    <div className="text-[10px] font-bold text-emerald-700 mt-0.5">{s.delta}</div>
                    <div className="home-bar" aria-hidden="true">
                      <i style={{ ['--w' as string]: s.bar }} />
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-2.5 border border-border rounded-xl px-3 py-1">
                {rows.map((r) => (
                  <div key={r.name} className="flex items-center justify-between gap-3 py-2 text-xs border-b border-slate-100 last:border-0">
                    <span className="flex items-center gap-2">
                      <span
                        className="min-w-[26px] min-h-[26px] rounded-full flex items-center justify-center text-[10px] font-extrabold text-white"
                        style={{ backgroundColor: r.color }}
                        aria-hidden="true"
                      >
                        {r.initials}
                      </span>
                      <span>
                        <b className="block">{r.name}</b>
                        <small className="text-muted text-[11px]">{r.note}</small>
                      </span>
                    </span>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold whitespace-nowrap ${r.pillClass}`}>
                      {r.pill}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="home-reveal bg-bg2 border-y border-border px-5 sm:px-8 py-14">
        <div className="max-w-6xl mx-auto text-center">
          <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight mb-2">
            Follow-ups should not live in your head.
          </h2>
          <p className="text-muted text-sm sm:text-base max-w-xl mx-auto">
            Leads sit in spreadsheets, replies get buried, and the next follow-up is
            easy to forget.
          </p>
          <div className="grid sm:grid-cols-3 gap-3 mt-8 text-left">
            {problems.map((p) => (
              <div key={p.title} className="home-card bg-bg2 border border-border rounded-xl p-5">
                <h3 className="font-bold text-sm mb-1.5">{p.title}</h3>
                <p className="text-sm text-muted leading-relaxed">{p.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="how-it-works" className="home-soft home-reveal relative overflow-hidden px-5 sm:px-8 py-14">
        <div className="relative z-[1] max-w-6xl mx-auto">
          <div className="text-center">
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight mb-2">
              From lead list to reply in three steps.
            </h2>
            <p className="text-muted text-sm sm:text-base">
              Simple enough for one person. Organised enough for a team.
            </p>
            <div className="home-line" aria-hidden="true"><i /></div>
          </div>
          <div className="grid sm:grid-cols-3 gap-3 mt-8">
            {steps.map((s) => (
              <div key={s.n} className="home-card bg-bg2 border border-border rounded-xl p-5">
                <div className="w-8 h-8 rounded-lg bg-violet-100 text-accent flex items-center justify-center font-extrabold mb-3">
                  {s.n}
                </div>
                <h3 className="font-bold text-sm mb-1.5">{s.title}</h3>
                <p className="text-sm text-muted leading-relaxed">{s.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="features" className="home-reveal bg-bg2 border-y border-border px-5 sm:px-8 py-14">
        <div className="max-w-6xl mx-auto">
          <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-center mb-8">
            Everything outreach needs. Nothing it doesn&rsquo;t.
          </h2>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {features.map((f) => (
              <div key={f.title} className="home-card bg-bg2 border border-border rounded-xl p-5">
                <h3 className="font-bold text-sm mb-1.5">{f.title}</h3>
                <p className="text-sm text-muted leading-relaxed">{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="safety" className="home-soft home-reveal relative overflow-hidden px-5 sm:px-8 py-14">
        <span className="home-blob home-blob-a" aria-hidden="true" />
        <span className="home-blob home-blob-b" aria-hidden="true" />
        <div className="relative z-[1] grid md:grid-cols-2 gap-3 max-w-6xl mx-auto">
          <div className="home-card bg-bg2 border border-border rounded-xl p-6">
            <h2 className="text-xl font-extrabold tracking-tight mb-3">Built for teams and brands.</h2>
            <ul className="space-y-2">
              {teamPoints.map((point) => (
                <li key={point} className="text-sm text-slate-700">
                  <span className="text-emerald-700 font-extrabold mr-2">✓</span>
                  {point}
                </li>
              ))}
            </ul>
          </div>
          <div className="home-card bg-bg2 border border-border rounded-xl p-6">
            <h2 className="text-xl font-extrabold tracking-tight mb-3">Safety before sending.</h2>
            <ul className="space-y-2">
              {safetyPoints.map((point) => (
                <li key={point} className="text-sm text-slate-700">
                  <span className="text-emerald-700 font-extrabold mr-2">✓</span>
                  {point}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section id="faq" className="home-reveal bg-bg2 border-y border-border px-5 sm:px-8 py-14">
        <div className="max-w-3xl mx-auto">
          <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-center mb-8">
            Questions, answered.
          </h2>
          {faqs.map((f) => (
            <div key={f.q} className="home-qa border border-border rounded-xl px-4 py-3.5 mb-2.5">
              <b className="text-sm">{f.q}</b>
              <p className="text-sm text-muted leading-relaxed mt-1">{f.a}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="home-cta home-reveal px-5 sm:px-8 py-14 text-center text-white">
        <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight mb-2">
          Your next reply should not get lost.
        </h2>
        <p className="text-violet-100 text-sm sm:text-base max-w-xl mx-auto mb-7">
          Create a workspace, import your first leads and approve your first sequence.
        </p>
        <Link href="/register" className="home-btn inline-block px-7 py-3.5 rounded-xl bg-white text-accent font-semibold text-sm">
          Create your workspace
        </Link>
      </section>

      <footer className="px-5 sm:px-8 py-6 bg-bg2 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-muted">
        <span className="font-extrabold text-ink text-sm">
          tetra<span className="text-accent">magnet</span>
        </span>
        <span className="flex flex-wrap justify-center gap-x-4 gap-y-1">
          <a href="#features" className="hover:text-accent transition-colors">Features</a>
          <a href="#safety" className="hover:text-accent transition-colors">Safety</a>
          <a href="#faq" className="hover:text-accent transition-colors">FAQ</a>
          <Link href="/privacy" className="hover:text-accent transition-colors">Privacy</Link>
          <Link href="/terms" className="hover:text-accent transition-colors">Terms</Link>
          <Link href="/login" className="hover:text-accent transition-colors">Sign In</Link>
        </span>
      </footer>
    </div>
  )
}
