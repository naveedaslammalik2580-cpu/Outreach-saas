import { prisma } from './client'

export type CreateDeadLetterInput = {
  emailLogId: string
  lastError: string
  attempts: number
}

export async function createDeadLetter(data: CreateDeadLetterInput): Promise<boolean> {
  try {
    await prisma.emailDeadLetter.upsert({
      where: { emailLogId: data.emailLogId },
      create: {
        emailLogId: data.emailLogId,
        lastError: data.lastError,
        attempts: data.attempts,
        failedAt: new Date(),
        notified: false,
      },
      update: {
        lastError: data.lastError,
        attempts: data.attempts,
        failedAt: new Date(),
      },
    })
    return true
  } catch (error) {
    console.error('[deadLetters:createDeadLetter]', error)
    return false
  }
}

export async function getUnnotifiedDeadLetters(limit = 100) {
  try {
    return await prisma.emailDeadLetter.findMany({
      where: { notified: false },
      include: { emailLog: { select: { to: true, subject: true, campaignId: true } } },
      orderBy: { failedAt: 'asc' },
      take: limit,
    })
  } catch (error) {
    console.error('[deadLetters:getUnnotifiedDeadLetters]', error)
    return []
  }
}

export async function markDeadLetterNotified(id: string): Promise<boolean> {
  try {
    await prisma.emailDeadLetter.update({ where: { id }, data: { notified: true } })
    return true
  } catch (error) {
    console.error('[deadLetters:markDeadLetterNotified]', error)
    return false
  }
}
