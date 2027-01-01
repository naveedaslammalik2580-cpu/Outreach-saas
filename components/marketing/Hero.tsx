import Link from 'next/link'
import { LineIcon } from '@/components/ui/LineIcon'

function Conversation() {
  return (
    <aside className="tm-example" aria-label="Sample conversation with Maya Chen">
      <div className="tm-example-top">
        <span>Sample conversation</span>
        <span className="tm-replied">Replied</span>
      </div>
      <div className="tm-contact">
        <span aria-hidden="true">MC</span>
        <div><h2>Maya Chen</h2><p>Studio North · Design partners</p></div>
      </div>
      <ol className="tm-timeline">
        <li>
          <LineIcon name="outreach" size={18} />
          <div><strong>Introduction sent</strong><small>Partnership idea for Studio North</small></div>
          <span>Mon 9:00</span>
        </li>
        <li>
          <LineIcon name="replies" size={18} />
          <div><strong>Maya replied</strong><small>“Could we talk on Thursday?”</small></div>
          <span>Tue 11:18</span>
        </li>
        <li>
          <LineIcon name="clock" size={18} />
          <div><strong><s>Follow-up</s></strong><small>Cancelled after Maya replied</small></div>
          <span>Thu 9:00</span>
        </li>
      </ol>
      <p className="tm-outcome"><LineIcon name="check" size={18} />Sequence stopped. Your turn to reply.</p>
    </aside>
  )
}

export function Hero() {
  return (
    <section className="tm-hero" aria-labelledby="intro">
      <div className="tm-wrap">
        <div>
          <p className="tm-kicker">Gmail outreach for small teams</p>
          <h1 id="intro">Send from Gmail.<br /><em>Follow up{' '}<br />on time.</em></h1>
          <p className="tm-intro">Send a personal email or schedule a sequence. When Tetramagnet records a reply, the next follow-up stops.</p>
          <div className="tm-buttons">
            <Link href="/register" className="tm-action">Get started free <LineIcon name="arrow" size={17} /></Link>
            <a href="#features" className="tm-secondary">Explore the demo</a>
          </div>
          <p className="tm-note">Free during early access. No credit card required.</p>
        </div>
        <Conversation />
      </div>
    </section>
  )
}
