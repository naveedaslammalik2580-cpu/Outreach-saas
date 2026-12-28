import Link from 'next/link'

function FlightPath() {
  return (
    <svg className="tm-flight" viewBox="0 0 1440 560" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="fold" x2=".85" y2="1">
          <stop stopColor="#fff"/><stop offset="1" stopColor="#c8b5ff"/>
        </linearGradient>
      </defs>
      <g stroke="#9777de" strokeWidth="1.6" strokeDasharray="5 8" strokeLinecap="round">
        <path d="M-15 366C130 483 307 315 200 303C95 290 135 446 290 213"/>
        <path d="M1168 363C1320 420 1353 264 1275 298C1210 326 1352 431 1465 277"/>
      </g>
      <g transform="translate(222 140) rotate(-14)" stroke="#8460dd" strokeWidth="1.6" strokeLinejoin="round">
        <path d="m0 32 102-29-39 78-23-29-15 18 1-25z" fill="url(#fold)"/>
        <path d="M26 45 102 3 40 52 25 70Z" fill="#aa91eb"/>
        <path d="M0 32 102 3 26 45Z" fill="white"/>
      </g>
      <g transform="translate(1165 252) rotate(13)" stroke="#956fe7" strokeWidth="1.6">
        <rect width="93" height="65" rx="11" fill="url(#fold)"/>
        <path d="m3 5 39 31q5 4 10 0L90 5M3 60l31-29m56 29L59 31" />
        <circle cx="88" cy="3" r="12" fill="#ffc64e" stroke="white" strokeWidth="3"/>
      </g>
      <path d="M1155 98q0 18 16 18-16 0-16 18 0-18-16-18 16 0 16-18M301 352q0 12 12 12-12 0-12 12 0-12-12-12 12 0 12-12" fill="#f6b13b"/>
    </svg>
  )
}

export function Hero() {
  return (
    <section className="tm-hero">
      <FlightPath />
      <div>
        <p className="tm-eyebrow"><span /> Free during early access</p>
        <h1>Send from Gmail.<br /><em>Follow up on time.</em></h1>
        <p className="tm-intro">Organize leads, schedule personalized emails and see who replied. Give your team one place to manage outreach.</p>
        <div className="tm-buttons">
          <Link href="/register" className="tm-action">Get started free <span aria-hidden="true">&rarr;</span></Link>
          <a href="#how-it-works" className="tm-secondary">See how it works <span aria-hidden="true">&darr;</span></a>
        </div>
        <p className="tm-note">No credit card required</p>
      </div>
    </section>
  )
}
