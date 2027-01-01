'use client'

import { useState } from 'react'
import { BatchRows, type BatchRow } from '@/components/batches/BatchRows'

const common = { ownerName: 'Avery', senderName: 'Avery Chen', senderEmail: 'avery@example.com',
  dailyRemaining: 12, dailyThreshold: 50, failedCount: 0, steps: { length: 3 } }
const samples: BatchRow[] = [
  { ...common, id: '1', name: 'Design studio partners', totalRecipients: 120, sentCount: 84, updatedAt: 'Today', state: 'SENDING', stateLabel: 'Sending' },
  { ...common, id: '2', name: 'Founder introductions', totalRecipients: 48, sentCount: 0, updatedAt: 'Yesterday', state: 'SCHEDULED', stateLabel: 'Scheduled' },
  { ...common, id: '3', name: 'West Coast agencies', totalRecipients: 68, sentCount: 68, updatedAt: 'Monday', state: 'COMPLETED', stateLabel: 'Completed' },
]
const messages = [
  ['Day 1', 'A design partnership', 'Could your studio use an extra pair of hands on upcoming launches?'],
  ['Day 3', 'A recent launch', 'I can share a short case study from a studio with a similar project.'],
  ['Day 6', 'One last question', 'Would another month be a better time to discuss working together?'],
]

export function ProductTour() {
  const [tab, setTab] = useState(0)
  const [batch, setBatch] = useState(samples[0]!)
  const [step, setStep] = useState(0)
  return <section className="tm-tour tm-wrap" id="features" aria-label="Interactive product preview">
    <p className="tm-kicker">Interactive demo</p>
    <h2>See outreach in action</h2>
    <p className="tm-tour-intro">Select a batch to read its emails, then see what happens when someone replies.</p>
    <div className="tm-frame">
      <div className="tm-screen">
        <div className="tm-bar">
          <div className="tm-heading"><span aria-hidden="true" />Outreach</div>
          <div role="group" aria-label="Explore the product">
            {['Batches', 'Sequences', 'Replies'].map((label, index) =>
              <button type="button" key={label} aria-pressed={tab === index} onClick={() => setTab(index)}>{label}</button>)}
          </div>
          <span className="tm-demo">Sample data</span>
        </div>
        <div className="tm-pane" key={tab}>
          {tab === 0 ? <BatchRows batches={samples} isAdmin={false} onPreview={id => {
            setBatch(samples.find(item => item.id === id)!)
            setStep(0)
            setTab(1)
          }} /> : tab === 1 ?
          <div className="tm-sequence">
            <div><h3>{batch.name}</h3>
              {messages.map(([day], i) => <button key={day} type="button" aria-pressed={step === i} onClick={() => setStep(i)}>
                {day} &middot; {i ? 'Follow-up ' + i : 'First email'}
              </button>)}
            </div>
            <article aria-live="polite">
              <small>From {batch.senderEmail}</small>
              <h3>{messages[step]![1]}</h3><p>Hi Daniel,</p><p>{messages[step]![2]}</p><p>Avery</p>
            </article>
          </div> :
          <div className="tm-sequence">
            <div>
              <h3>Daniel Smith</h3><p>{batch.name}</p>
              <span className="outreach-tag" data-tone="COMPLETED">Replied</span>
            </div>
            <article>
              <small>From daniel@example.com</small>
              <h3>Re: A design partnership</h3>
              <p>Hi Avery, can you send over that case study? We have a launch in May.</p>
              <p className="tm-stopped">Reply recorded. Remaining follow-ups stopped.</p>
            </article>
          </div>}
        </div>
      </div>
    </div>
    <p className="tm-caption">Interactive preview &middot; Sample data shown for illustration.</p>
  </section>
}
