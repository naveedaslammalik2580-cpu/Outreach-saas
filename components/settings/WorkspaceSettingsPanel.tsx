'use client'

import { useState, useEffect } from 'react'
import useSWR from 'swr'
import { format } from 'date-fns'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Badge } from '@/components/ui/Badge'
import { getWorkspace, updateWorkspace } from '@/lib/client/workspace'
import toast from 'react-hot-toast'

const planVariant = (plan: string): 'success' | 'info' | 'warning' => {
  if (plan === 'ENTERPRISE') return 'warning'
  if (plan === 'PRO') return 'success'
  return 'info'
}

/** The Settings tab of the admin Settings page: workspace name, email provider and plan. */
export function WorkspaceSettingsPanel() {
  const [workspaceName, setWorkspaceName] = useState('')
  const [emailProvider, setEmailProvider] = useState<'auto' | 'brevo' | 'resend'>('auto')
  const [saving, setSaving] = useState(false)

  const { data: workspaceData, error: workspaceError, isLoading: workspaceLoading, mutate: mutateWorkspace } = useSWR('workspace', getWorkspace)

  useEffect(() => {
    if (workspaceData?.data?.name) {
      setWorkspaceName(workspaceData.data.name)
    }
    if (workspaceData?.data?.emailProvider) {
      setEmailProvider(workspaceData.data.emailProvider as 'auto' | 'brevo' | 'resend')
    }
  }, [workspaceData?.data?.name, workspaceData?.data?.emailProvider])

  const handleSaveWorkspace = async () => {
    if (!workspaceName.trim()) {
      toast.error('Workspace name is required')
      return
    }
    setSaving(true)
    const { error } = await updateWorkspace({ name: workspaceName.trim(), emailProvider })
    setSaving(false)
    if (error) { toast.error(error); return }
    toast.success('Workspace settings saved')
    void mutateWorkspace()
  }

  const workspace = workspaceData?.data

  return (
    <div className="max-w-lg space-y-5">
      {workspaceError && <p role="alert" className="text-sm text-danger">Failed to load workspace settings.</p>}
      {workspaceLoading && <p role="status" className="text-sm text-muted">Loading workspace settings…</p>}
      <Input
        label="Workspace Name"
        required
        value={workspaceName}
        onChange={(v) => setWorkspaceName(v)}
        disabled={workspaceLoading}
      />

      <div className="flex flex-col gap-1.5">
        <label htmlFor="email-provider" className="text-xs font-medium text-muted uppercase tracking-wide">Email Provider</label>
        <select
          id="email-provider"
          value={emailProvider}
          disabled={workspaceLoading}
          onChange={(e) => setEmailProvider(e.target.value as 'auto' | 'brevo' | 'resend')}
          className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink outline-none focus:border-accent"
        >
          <option value="auto">Auto (Brevo → Resend fallback)</option>
          <option value="brevo">Brevo only</option>
          <option value="resend">Resend only</option>
        </select>
        <p className="text-xs text-muted leading-relaxed">
          Auto tries Brevo first within daily limits, then falls back to Resend. Force a single provider for testing.
        </p>
      </div>

      {workspace && (
        <>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted uppercase tracking-wide">Plan</span>
            <div>
              <Badge variant={planVariant(workspace.plan)} label={workspace.plan} />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted uppercase tracking-wide">Created</span>
            <span className="text-sm text-ink">
              {format(new Date(workspace.createdAt), 'MMMM d, yyyy')}
            </span>
          </div>
        </>
      )}

      <div className="pt-2">
        <Button loading={saving} disabled={workspaceLoading || !workspace} onClick={() => void handleSaveWorkspace()}>
          Save Changes
        </Button>
      </div>
    </div>
  )
}
