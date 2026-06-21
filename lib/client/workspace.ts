import { API_ROUTES } from '@/lib/api/routes'
import { apiRequest, type ApiResponse } from './api'

export interface WorkspaceMember {
  id: string
  email: string
  name: string
  role: string
  workspaceId: string
  createdAt: string
  updatedAt: string
}

export interface InviteMemberData {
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

export function deleteMember(id: string): Promise<ApiResponse<null>> {
  return apiRequest<null>('DELETE', `${API_ROUTES.workspace.members}/${id}`)
}

export interface WorkspaceInfo {
  id: string
  name: string
  slug: string
  plan: string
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
