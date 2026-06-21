import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/middleware/auth'
import type { AuthContext } from '@/middleware/auth'
import { getAllUsers, getUserByEmail, createUser } from '@/lib/db/users'
import { getUserById } from '@/lib/db/users'
import { createActivity } from '@/lib/db/activity'
import { hashPassword } from '@/lib/auth/password'
import {
  successResponse,
  errorResponse,
  forbiddenResponse,
} from '@/lib/api/response'
import { z } from 'zod'
import { sanitiseString } from '@/lib/security/sanitiser'
import { Role } from '@/lib/db/types'

const sanitisedString = (min = 1) =>
  z
    .string()
    .min(min)
    .transform((v) => sanitiseString(v))

const addMemberSchema = z.object({
  name: sanitisedString(2),
  email: z.string().email(),
  password: z.string().min(8),
  role: z.nativeEnum(Role).optional().default(Role.USER),
})

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const actor = await getUserById(ctx.userId)
      if (!actor || actor.role !== Role.ADMIN) return forbiddenResponse()

      const users = await getAllUsers(ctx.workspaceId)
      if (!users) return errorResponse('Failed to fetch members', 500)

      return successResponse(users)
    } catch {
      return errorResponse('Failed to fetch members', 500)
    }
  })(request)
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const actor = await getUserById(ctx.userId)
      if (!actor || actor.role !== Role.ADMIN) return forbiddenResponse()

      const body: unknown = await request.json()
      const parsed = addMemberSchema.safeParse(body)
      if (!parsed.success) {
        return errorResponse(parsed.error.errors[0]?.message ?? 'Invalid input')
      }

      const { name, email, password, role } = parsed.data

      const existing = await getUserByEmail(email)
      if (existing) return errorResponse('A user with that email already exists', 409)

      const passwordHash = await hashPassword(password)
      const user = await createUser({
        name,
        email,
        passwordHash,
        role,
        workspaceId: ctx.workspaceId,
      })
      if (!user) return errorResponse('Failed to create member', 500)

      await createActivity({
        action: 'MEMBER_ADDED',
        description: `Added team member ${name}`,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      })

      return successResponse(user, 201)
    } catch {
      return errorResponse('Failed to create member', 500)
    }
  })(request)
}
