import { prisma } from './client'
import type { CreateUserInput, UpdateUserInput } from './types'

const USER_SAFE_SELECT = {
  id: true,
  email: true,
  name: true,
  role: true,
  workspaceId: true,
  emailVerified: true,
  // Needed by every credential-issuing path so a new token is stamped with the
  // generation current at the moment the caller was authenticated. Not a
  // secret — it is an opaque counter — so it is safe in the "safe" select.
  sessionVersion: true,
  createdAt: true,
  updatedAt: true,
} as const

export async function getUserById(id: string) {
  try {
    return await prisma.user.findUnique({
      where: { id },
      select: USER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[users:getUserById]', error)
    return null
  }
}

// Only use for auth — never send to frontend
export async function getUserByEmail(email: string) {
  try {
    return await prisma.user.findUnique({
      where: { email },
    })
  } catch (error) {
    console.error('[users:getUserByEmail]', error)
    return null
  }
}

export async function getAllUsers(workspaceId: string) {
  try {
    return await prisma.user.findMany({
      where: { workspaceId },
      select: USER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[users:getAllUsers]', error)
    return null
  }
}

export async function createUser(data: CreateUserInput) {
  try {
    return await prisma.user.create({
      data,
      select: USER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[users:createUser]', error)
    return null
  }
}

export async function updateUser(id: string, data: UpdateUserInput) {
  try {
    return await prisma.user.update({
      where: { id },
      data,
      select: USER_SAFE_SELECT,
    })
  } catch (error) {
    console.error('[users:updateUser]', error)
    return null
  }
}

export async function deleteUser(id: string) {
  try {
    return await prisma.user.delete({ where: { id } })
  } catch (error) {
    console.error('[users:deleteUser]', error)
    return null
  }
}
