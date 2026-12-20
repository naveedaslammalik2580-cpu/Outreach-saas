import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse } from './api'
import { readItems, isMalformedList } from './shape'

export interface WorkspaceMember {
  brandIds?: string[]
  id: string
  email: string
  name: string
  role: string
  workspaceId: string
  /** Sender account this member sends from. Null blocks batch approval. */
  defaultSenderAccountId?: string | null
  createdAt: string
  updatedAt: string
}

/**
 * The one SWR key for the workspace member list.
 *
 * Six screens used to cache this same response under six different keys, so
 * every page and dialog refetched it. Sharing the key lets a page reuse what an
 * earlier one loaded (then revalidate), and a mutation on one screen updates all.
 */
export const MEMBERS_KEY = 'workspace-members'

export function getMembers(): Promise<ApiResponse<WorkspaceMember[]>> {
  return apiRequest<WorkspaceMember[]>('GET', API_ROUTES.workspace.members)
}

export interface InviteMemberData {
  brandIds?: string[]
  email: string
  role?: 'USER' | 'ADMIN'
}

/** A pending workspace invite, as the admin Team tab lists it. No token: the
 *  link exists only in the invite email. */
export interface WorkspaceInvite {
  id: string
  email: string
  role: string
  brandIds: string[]
  expiresAt: string
  createdAt: string
  updatedAt: string
}

export interface InviteResult {
  invite: WorkspaceInvite
  resent?: boolean
  emailDelivered: boolean
  warning?: string
}

export function getInvites(): Promise<ApiResponse<WorkspaceInvite[]>> {
  return apiRequest<WorkspaceInvite[]>('GET', API_ROUTES.workspace.invites)
}

export function inviteMember(data: InviteMemberData): Promise<ApiResponse<InviteResult>> {
  return apiRequest<InviteResult>('POST', API_ROUTES.workspace.invites, data)
}

export function resendInvite(id: string): Promise<ApiResponse<InviteResult>> {
  return apiRequest<InviteResult>('POST', `${API_ROUTES.workspace.invites}/${id}/resend`)
}

export function revokeInvite(id: string): Promise<ApiResponse<{ revoked: boolean }>> {
  return apiRequest<{ revoked: boolean }>('DELETE', `${API_ROUTES.workspace.invites}/${id}`)
}

/** Admin-only: assign or clear a member's default sender. '' clears it. */
export function setMemberSender(
  memberId: string,
  senderAccountId: string,
): Promise<ApiResponse<WorkspaceMember>> {
  return apiRequest<WorkspaceMember>(
    'PATCH',
    `${API_ROUTES.workspace.members}/${memberId}/sender`,
    { senderAccountId },
  )
}

/** Sender accounts a member is allowed to send through. */
export function getMemberSenders(
  memberId: string,
  brandId?: string | null,
): Promise<ApiResponse<MemberSenders>> {
  return listMemberSenders(memberId, brandId)
}

export function deleteMember(id: string): Promise<ApiResponse<null>> {
  return apiRequest<null>('DELETE', `${API_ROUTES.workspace.members}/${id}`)
}

export interface WorkspaceInfo {
  id: string
  name: string
  slug: string
  plan: string
  /** IANA zone the workspace's calendar day (and sender reset) is measured in. */
  timezone?: string
  emailProvider: 'mailbox' | 'auto' | 'brevo' | 'resend'
  createdAt: string
  updatedAt: string
}

export function getWorkspace(): Promise<ApiResponse<WorkspaceInfo>> {
  return apiRequest<WorkspaceInfo>('GET', API_ROUTES.workspace.get)
}

export function updateWorkspace(
  data: { name?: string; emailProvider?: 'mailbox' | 'auto' | 'brevo' | 'resend'; timezone?: string },
): Promise<ApiResponse<WorkspaceInfo>> {
  return apiRequest<WorkspaceInfo>('PATCH', API_ROUTES.workspace.update, data)
}

/** One row from the member-senders endpoint. */
export interface MemberSender {
  id: string
  name: string
  email: string
  isActive: boolean
  warmupStatus?: string
  brandId?: string
}

/** The member-senders payload, as `GET …/members/:id/senders` actually sends it. */
export interface MemberSenders {
  items: MemberSender[]
  defaultSenderAccountId: string | null
}

/**
 * Sender accounts assigned to one member.
 *
 * Used when composing on someone's behalf: eligibility follows the lead's
 * owner, never the person clicking send.
 *
 * The route answers `{ items, defaultSenderAccountId }`. This function used to
 * declare a bare array, which type-checked fine — nothing verifies a client's
 * declared type against its route — and then crashed every caller that reached
 * for `.filter`/`.map` on it. The payload is now normalised here, once, so no
 * caller has to know which envelope arrived and none of them can crash on it.
 *
 * `brandId` matters for correctness, not just filtering: a send is dispatched
 * with the *lead's* brand, and `checkSenderEligibility` refuses a sender from a
 * different one. Offering an out-of-brand sender would present a choice the
 * server is bound to reject.
 */
export async function listMemberSenders(
  memberId: string,
  brandId?: string | null,
): Promise<ApiResponse<MemberSenders>> {
  const query = brandId ? `?brandId=${encodeURIComponent(brandId)}` : ''
  const res = await apiRequest<unknown>(
    'GET',
    `${API_ROUTES.workspace.members}/${memberId}/senders${query}`,
  )
  if (res.error) return { data: null, error: res.error }

  const payload = res.data
  if (isMalformedList(payload)) {
    return { data: null, error: 'The server sent a sender list this page could not read.' }
  }
  const defaultSenderAccountId =
    typeof payload === 'object' && payload !== null && 'defaultSenderAccountId' in payload
      ? ((payload as { defaultSenderAccountId?: unknown }).defaultSenderAccountId as string | null) ?? null
      : null

  return {
    data: { items: readItems<MemberSender>(payload), defaultSenderAccountId },
    error: null,
  }
}
