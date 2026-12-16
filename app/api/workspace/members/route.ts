import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/withAuth'
import type { AuthContext } from '@/lib/auth/withAuth'
import { getAllUsers, getUserByEmail, createMemberWithBrands } from '@/lib/db/users'
import { memberBrandIdsByUser } from '@/lib/db/brands'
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
  brandIds: z.array(z.string().min(1)).default([]),
})

export async function GET(request: NextRequest): Promise<NextResponse> {
  return withAuth(async (_req, ctx: AuthContext) => {
    try {
      const actor = await getUserById(ctx.userId)
      if (!actor || actor.role !== Role.ADMIN) return forbiddenResponse()

      const users = await getAllUsers(actor.workspaceId)
      if (!users) return errorResponse('Failed to fetch members', 500)

      // One membership query for the whole list, not one per member.
      const brandIds = await memberBrandIdsByUser(actor.workspaceId, users.map((u) => u.id))
      return successResponse(users.map((user) => ({ ...user, brandIds: brandIds.get(user.id) ?? [] })))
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

      const { name, email, password, role, brandIds } = parsed.data
      if (new Set(brandIds).size !== brandIds.length) return errorResponse('Duplicate brand assignments')
      if (role === Role.USER && !brandIds.length) return errorResponse('Select at least one active brand')

      const existing = await getUserByEmail(email)
      if (existing) return errorResponse('A user with that email already exists', 409)

      const passwordHash = await hashPassword(password)
      const user = await createMemberWithBrands({
        name,
        email,
        passwordHash,
        role,
        workspaceId: actor.workspaceId,
      }, brandIds, actor.id)
      if (!user) return errorResponse('Failed to create member', 500)

      await createActivity({
        action: 'MEMBER_ADDED',
        description: `Added team member ${name}`,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      })

      return successResponse(user, 201)
    } catch (error) {
      if (error instanceof Error && /brand|Administrator/.test(error.message)) return errorResponse(error.message, 400)
      return errorResponse('Failed to create member', 500)
    }
  })(request)
}
