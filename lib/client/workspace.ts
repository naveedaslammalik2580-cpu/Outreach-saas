import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse } from './api'
import type { SenderAccount } from './senderAccounts'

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

export interface InviteMemberData {
  brandIds?: string[]
  name: string
  email: string
  password: string
  role?: 'USER' | 'ADMIN'
}

export function getMembers(): Promise<ApiResponse<WorkspaceMember[]>> {
  return apiRequest<WorkspaceMember[]>('GET', API_ROUTES.workspace.members)
}

export function inviteMember(data: InviteMemberData): Promise<ApiResponse<WorkspaceMember>> {
  return apiRequest<WorkspaceMember>('POST', API_ROUTES.workspace.members, data)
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
): Promise<ApiResponse<SenderAccount[]>> {
  return apiRequest<SenderAccount[]>(
    'GET',
    `${API_ROUTES.workspace.members}/${memberId}/senders`,
  )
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
  emailProvider: 'auto' | 'brevo' | 'resend'
  createdAt: string
  updatedAt: string
}

export function getWorkspace(): Promise<ApiResponse<WorkspaceInfo>> {
  return apiRequest<WorkspaceInfo>('GET', API_ROUTES.workspace.get)
}

export function updateWorkspace(
  data: { name?: string; emailProvider?: 'auto' | 'brevo' | 'resend' },
): Promise<ApiResponse<WorkspaceInfo>> {
  return apiRequest<WorkspaceInfo>('PATCH', API_ROUTES.workspace.update, data)
}

/**
 * Sender accounts assigned to one member.
 *
 * Used when composing on someone's behalf: eligibility follows the lead's
 * owner, never the person clicking send.
 */
export function listMemberSenders(
  memberId: string,
): Promise<ApiResponse<Array<{ id: string; name: string; email: string; isActive: boolean }>>> {
  return apiRequest('GET', `${API_ROUTES.workspace.members}/${memberId}/senders`)
}
