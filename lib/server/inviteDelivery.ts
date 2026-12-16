import { prisma } from '@/lib/db/client'
import { appBaseUrl } from '@/lib/config/appUrl'
import { isTransactionalEmailConfigured, sendInviteEmail } from '@/lib/email/transactional'
import type { PendingInvite } from '@/lib/db/invites'

/**
 * Sends the invite email for a freshly minted/rotated token.
 *
 * This is the one place the raw token is turned into a link, and the link
 * goes only into the email. The return value tells the admin honestly
 * whether the invite can reach the invitee: `delivered` is the transport's
 * answer, `configured` says whether account email can reach arbitrary
 * recipients at all (it cannot while Resend is on its sandbox sender, and
 * will not until the domain mailbox sender is configured). The invite row
 * stays pending either way, so Resend works once mail is fixed.
 */
export async function deliverInvite(input: {
  invite: PendingInvite
  token: string
  workspaceId: string
  inviterName: string
}): Promise<{ delivered: boolean; configured: boolean }> {
  const workspace = await prisma.workspace.findUnique({
    where: { id: input.workspaceId },
    select: { name: true },
  })
  const inviteUrl = `${appBaseUrl()}/accept-invite?token=${input.token}`
  let delivered = false
  try {
    delivered = await sendInviteEmail({
      to: input.invite.email,
      inviteUrl,
      workspaceName: workspace?.name ?? 'your workspace',
      inviterName: input.inviterName,
      role: input.invite.role,
    })
  } catch (error) {
    console.error('[invites:deliver] invite email not sent:', error)
  }
  return { delivered, configured: isTransactionalEmailConfigured() }
}

export const INVITE_EMAIL_WARNING =
  'Invite created, but the email could not be delivered. Account email is not fully ' +
  'configured yet, so the invitee will not receive the link. Fix the email setup, ' +
  'then use Resend on the pending invite.'
