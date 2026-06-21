import { prisma } from './client'
import type { CreateSenderAccountInput, UpdateSenderAccountInput } from './types'
import type { WarmupStatus } from '@prisma/client'

const SENDER_SAFE_SELECT = {
  id: true,
  email: true,
  name: true,
  warmupStatus: true,
  dailySent: true,
  dailyLimit: true,
  isActive: true,
  ownerId: true,
  workspaceId: true,
  createdAt: true,
  updatedAt: true,
} as const

export async function getSenderAccountById(id: string) {
  try {
    return await prisma.senderAccount.findUnique({
      where: { id },
      select: SENDER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[senderAccounts:getSenderAccountById]', error)
    return null
  }
}

export async function getSenderAccountsByOwner(ownerId: string) {
  try {
    return await prisma.senderAccount.findMany({
      where: { ownerId },
      select: SENDER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[senderAccounts:getSenderAccountsByOwner]', error)
    return null
  }
}

export async function getSenderAccountsByWorkspace(workspaceId: string) {
  try {
    return await prisma.senderAccount.findMany({
      where: { workspaceId },
      select: SENDER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[senderAccounts:getSenderAccountsByWorkspace]', error)
    return null
  }
}

export async function getSenderAccountsPage(workspaceId: string, skip: number, take: number) {
  try {
    const where = { workspaceId }
    const [items, total] = await Promise.all([
      prisma.senderAccount.findMany({
        where,
        skip,
        take,
        select: SENDER_SAFE_SELECT,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.senderAccount.count({ where }),
    ])
    return { items, total }
  } catch (error) {
    console.error('[senderAccounts:getSenderAccountsPage]', error)
    return null
  }
}

export async function createSenderAccount(data: CreateSenderAccountInput) {
  try {
    return await prisma.senderAccount.create({
      data,
      select: SENDER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[senderAccounts:createSenderAccount]', error)
    return null
  }
}

export async function updateSenderAccount(id: string, data: UpdateSenderAccountInput) {
  try {
    return await prisma.senderAccount.update({
      where: { id },
      data,
      select: SENDER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[senderAccounts:updateSenderAccount]', error)
    return null
  }
}

export async function updateWarmupStatus(id: string, status: WarmupStatus) {
  try {
    return await prisma.senderAccount.update({
      where: { id },
      data: { warmupStatus: status },
      select: SENDER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[senderAccounts:updateWarmupStatus]', error)
    return null
  }
}

export async function incrementDailySent(id: string) {
  try {
    return await prisma.senderAccount.update({
      where: { id },
      data: { dailySent: { increment: 1 } },
      select: SENDER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[senderAccounts:incrementDailySent]', error)
    return null
  }
}

export async function resetDailySentCounts(workspaceId: string) {
  try {
    return await prisma.senderAccount.updateMany({
      where: { workspaceId },
      data: { dailySent: 0 },
    })
  } catch (error) {
    console.error('[senderAccounts:resetDailySentCounts]', error)
    return null
  }
}

export async function deleteSenderAccount(id: string) {
  try {
    return await prisma.senderAccount.delete({ where: { id } })
  } catch (error) {
    console.error('[senderAccounts:deleteSenderAccount]', error)
    return null
  }
}
