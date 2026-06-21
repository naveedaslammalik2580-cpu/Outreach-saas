import Link from 'next/link'

const features = [
  {
    abbr: 'M',
    color: '#4f8ef7',
    title: 'Real-time Metrics',
    desc: 'Track open rates, reply rates, and campaign performance as it happens.',
  },
  {
    abbr: 'L',
    color: '#8b5cf6',
    title: 'Lead Pipeline',
    desc: 'Manage your entire lead lifecycle from NEW to QUALIFIED in one view.',
  },
  {
    abbr: 'E',
    color: '#10b981',
    title: 'Email Sender',
    desc: 'Send personalised campaigns with smart rate limiting and warm-up.',
  },
  {
    abbr: 'F',
    color: '#f0a500',
    title: 'Follow-up Queue',
    desc: 'Automated follow-up scheduling so no lead falls through the cracks.',
  },
  {
    abbr: 'T',
    color: '#4f8ef7',
    title: 'Team Management',
    desc: 'Role-based access for admins and sales reps with workspace isolation.',
  },
  {
    abbr: 'C',
    color: '#8b5cf6',
    title: 'Campaign Tracking',
    desc: 'End-to-end visibility into every campaign from draft to reply.',
  },
]

const adminCapabilities = [
  'Global campaign & metrics visibility',
  'User management and role assignment',
  'Sender account configuration',
  'Workspace-level analytics',
  'Bounce rate monitoring',
  'Onboarding checklist tracking',
]

const userCapabilities = [
  'Personal lead pipeline & status',
  'Campaign creation and scheduling',
  'Template library access',
  'Follow-up queue management',
  'Activity timeline',
  'Email open & reply tracking',
]

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-[#0a0a0f] text-[#f0f0f8]">

      {/* ── Nav ──────────────────────────────────────────────────────────── */}
      <nav className="fixed top-0 left-0 right-0 z-50 flex items-center justify-between px-6 py-4 border-b border-[rgba(255,255,255,0.07)] bg-[rgba(10,10,15,0.85)] backdrop-blur-md">
        <span className="text-lg font-extrabold tracking-tight select-none">
          out<span className="text-[#4f8ef7]">reach</span>
        </span>
        <div className="flex items-center gap-2 sm:gap-3">
          <Link
            href="/login"
            className="text-sm font-semibold px-3 sm:px-4 py-2 rounded-lg border border-[rgba(255,255,255,0.12)] text-[#f0f0f8] hover:border-[#4f8ef7] hover:text-[#4f8ef7] transition-colors"
          >
            Sign In
          </Link>
          <Link
            href="/register"
            className="text-sm font-semibold px-3 sm:px-4 py-2 rounded-lg bg-[#4f8ef7] text-white hover:bg-[#3a7ae0] transition-colors"
          >
            Get Started
          </Link>
        </div>
      </nav>

      {/* ── Hero ─────────────────────────────────────────────────────────── */}
      <section className="pt-36 pb-24 px-6 text-center max-w-4xl mx-auto">
        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-[rgba(79,142,247,0.3)] bg-[rgba(79,142,247,0.08)] text-[#4f8ef7] text-xs font-mono mb-7">
          <span className="w-1.5 h-1.5 rounded-full bg-[#4f8ef7] animate-pulse" />
          Email outreach, simplified
        </div>
        <h1 className="text-4xl sm:text-5xl md:text-6xl font-extrabold tracking-tight leading-tight mb-6">
          Close deals faster with{' '}
          <span className="text-[#4f8ef7]">intelligent</span> outreach
        </h1>
        <p className="text-base sm:text-lg text-[#7a7a8c] max-w-2xl mx-auto mb-10 leading-relaxed">
          A professional email outreach platform built for modern sales teams. Manage leads,
          automate follow-ups, and track campaigns — all in one distraction-free workspace.
        </p>
        <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
          <Link
            href="/register"
            className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-[#4f8ef7] text-white font-semibold text-sm hover:bg-[#3a7ae0] transition-colors"
          >
            Get Started
          </Link>
          <Link
            href="/login"
            className="w-full sm:w-auto px-8 py-3.5 rounded-xl border border-[rgba(255,255,255,0.12)] text-[#f0f0f8] font-semibold text-sm hover:border-[#4f8ef7] hover:text-[#4f8ef7] transition-colors text-center"
          >
            Sign In
          </Link>
        </div>
      </section>

      {/* ── Features ─────────────────────────────────────────────────────── */}
      <section id="features" className="py-20 px-6 max-w-6xl mx-auto">
        <div className="text-center mb-14">
          <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight mb-3">
            Everything you need to close
          </h2>
          <p className="text-[#7a7a8c] text-sm">Six core modules, one coherent workspace.</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {features.map((f) => (
            <div
              key={f.title}
              className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-[12px] p-6 hover:border-[rgba(255,255,255,0.15)] transition-colors"
            >
              <div
                className="w-9 h-9 rounded-lg flex items-center justify-center text-sm font-bold mb-4"
                style={{ backgroundColor: `${f.color}1a`, color: f.color }}
              >
                {f.abbr}
              </div>
              <h3 className="font-bold text-[#f0f0f8] mb-2">{f.title}</h3>
              <p className="text-sm text-[#7a7a8c] leading-relaxed">{f.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── Role comparison ──────────────────────────────────────────────── */}
      <section className="py-20 px-6 border-y border-[rgba(255,255,255,0.07)] bg-[#111118]">
        <div className="max-w-4xl mx-auto">
          <div className="text-center mb-14">
            <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight mb-3">
              Built for your whole team
            </h2>
            <p className="text-[#7a7a8c] text-sm">Two roles, one shared workspace.</p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-[#18181f] border border-[rgba(79,142,247,0.2)] rounded-[12px] p-6">
              <div className="flex items-center gap-3 mb-5">
                <div className="w-8 h-8 rounded-lg bg-[rgba(79,142,247,0.12)] flex items-center justify-center text-[#4f8ef7] text-sm font-bold">
                  A
                </div>
                <span className="font-bold text-[#f0f0f8]">Admin</span>
              </div>
              <ul className="space-y-2.5">
                {adminCapabilities.map((item) => (
                  <li key={item} className="flex items-start gap-2 text-sm text-[#7a7a8c]">
                    <span className="text-[#4f8ef7] mt-0.5 shrink-0">&#10003;</span>
                    {item}
                  </li>
                ))}
              </ul>
            </div>

            <div className="bg-[#18181f] border border-[rgba(139,92,246,0.2)] rounded-[12px] p-6">
              <div className="flex items-center gap-3 mb-5">
                <div className="w-8 h-8 rounded-lg bg-[rgba(139,92,246,0.12)] flex items-center justify-center text-[#8b5cf6] text-sm font-bold">
                  U
                </div>
                <span className="font-bold text-[#f0f0f8]">Sales Rep</span>
              </div>
              <ul className="space-y-2.5">
                {userCapabilities.map((item) => (
                  <li key={item} className="flex items-start gap-2 text-sm text-[#7a7a8c]">
                    <span className="text-[#8b5cf6] mt-0.5 shrink-0">&#10003;</span>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Bottom CTA */}
          <div className="mt-12 text-center">
            <Link
              href="/register"
              className="inline-flex items-center gap-2 px-8 py-3.5 rounded-xl bg-[#4f8ef7] text-white font-semibold text-sm hover:bg-[#3a7ae0] transition-colors"
            >
              Start your workspace &#8594;
            </Link>
          </div>
        </div>
      </section>

      {/* ── Footer ───────────────────────────────────────────────────────── */}
      <footer className="py-8 px-6 border-t border-[rgba(255,255,255,0.07)] text-center">
        <p className="text-xs text-[#7a7a8c]">
          <span className="font-extrabold text-[#f0f0f8]">
            out<span className="text-[#4f8ef7]">reach</span>
          </span>
          {' · '}
          <Link href="/terms" className="hover:text-[#4f8ef7] transition-colors">Terms</Link>
          {' · '}
          <Link href="/privacy" className="hover:text-[#4f8ef7] transition-colors">Privacy</Link>
          {' · '}
          <Link href="/login" className="hover:text-[#4f8ef7] transition-colors">Sign In</Link>
        </p>
      </footer>

    </div>
  )
}
