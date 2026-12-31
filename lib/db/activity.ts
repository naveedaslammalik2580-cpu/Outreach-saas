import { prisma } from './client'
import type { CreateActivityInput } from './types'

export async function createActivity(data: CreateActivityInput) {
  try {
    return await prisma.activityLog.create({ data })
  } catch (error) {
    console.error('[activity:createActivity]', error)
    return null
  }
}
