import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyInboundReply,
  deliveredCount,
  senderMatchesLead,
  shouldUpgradeStageToReplied,
  softBounceShouldSuppress,
} from '../../lib/server/replyGuards'

describe('senderMatchesLead (finding #47)', () => {
  it('accepts the lead address, case- and display-name-insensitively', () => {
    assert.equal(senderMatchesLead('Jane <JANE@Example.com>', 'jane@example.com'), true)
  })

  it('accepts a colleague on the lead company domain', () => {
    assert.equal(senderMatchesLead('ops@example.com', 'jane@example.com'), true)
  })

  it('rejects a different domain (forged reply via token)', () => {
    assert.equal(senderMatchesLead('attacker@evil.test', 'jane@example.com'), false)
  })

  it('rejects a different mailbox on a shared freemail domain', () => {
    assert.equal(senderMatchesLead('someone.else@gmail.com', 'jane@gmail.com'), false)
    assert.equal(senderMatchesLead('jane@gmail.com', 'jane@gmail.com'), true)
  })

  it('rejects empty addresses', () => {
    assert.equal(senderMatchesLead('', 'jane@example.com'), false)
    assert.equal(senderMatchesLead('jane@example.com', null), false)
  })
})

describe('classifyInboundReply (finding #47)', () => {
  it('treats a normal reply as human', () => {
    assert.equal(
      classifyInboundReply({
        fromEmail: 'jane@example.com',
        subject: 'Re: Quick question',
        bodyText: 'Thanks, lets talk Tuesday.',
      }), 'human')
  })

  it('classifies out-of-office by subject and by Auto-Submitted header', () => {
    assert.equal(
      classifyInboundReply({ fromEmail: 'jane@example.com', subject: 'Automatic reply: Re: hi' }), 'auto-reply')
    assert.equal(
      classifyInboundReply({
        fromEmail: 'jane@example.com',
        subject: 'Re: hi',
        headers: { 'Auto-Submitted': 'auto-replied' },
      }), 'auto-reply')
  })

  it('classifies delivery-status notifications', () => {
    assert.equal(
      classifyInboundReply({
        fromEmail: 'mailer-daemon@mx.example.com',
        subject: 'Delivery Status Notification (Failure)',
      }), 'delivery-status')
    assert.equal(
      classifyInboundReply({
        fromEmail: 'postmaster@example.com',
        headers: { 'Content-Type': 'multipart/report; report-type=delivery-status' },
      }), 'delivery-status')
  })

  it('does not misread a human reply quoting a do-not-reply footer', () => {
    const body = `Sounds good, call me.\n\n${'x'.repeat(800)}\n> Do not reply to this email`
    assert.equal(
      classifyInboundReply({ fromEmail: 'jane@example.com', subject: 'Re: hi', bodyText: body }), 'human')
  })
})

describe('stage upgrade guard (finding #47)', () => {
  it('only upgrades NEW/CONTACTED to REPLIED', () => {
    assert.equal(shouldUpgradeStageToReplied('NEW'), true)
    assert.equal(shouldUpgradeStageToReplied('CONTACTED'), true)
    assert.equal(shouldUpgradeStageToReplied('REPLIED'), false)
    assert.equal(shouldUpgradeStageToReplied('MEETING'), false)
    assert.equal(shouldUpgradeStageToReplied('CLOSED'), false)
  })
})

describe('soft-bounce suppression threshold (finding #46)', () => {
  it('suppresses only after repeated distinct soft bounces', () => {
    assert.equal(softBounceShouldSuppress(1), false)
    assert.equal(softBounceShouldSuppress(2), false)
    assert.equal(softBounceShouldSuppress(3), true)
  })
})

describe('deliveredCount (finding #49)', () => {
  it('is accepted minus bounced, floored at zero', () => {
    assert.equal(deliveredCount(100, 7), 93)
    assert.equal(deliveredCount(5, 9), 0)
  })
})
