import { NextRequest, NextResponse } from 'next/server'
import { withAuth, type AuthContext } from '@/middleware/auth'
import { getUserById } from '@/lib/db/users'

export const GET = withAuth(async (_request: NextRequest, context: AuthContext) => {
  try {
    const user = await getUserById(context.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }
    return NextResponse.json({ user })
  } catch (error) {
    console.error('[auth:me]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
})
