'use client'

import { useState, useEffect } from 'react'
import useSWR from 'swr'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { getWorkspace, updateWorkspace } from '@/lib/client/workspace'
import toast from 'react-hot-toast'
import { browserTimeZone } from '@/lib/time/zoned'

/** Every IANA zone the browser knows, for the workspace clock setting. */
function allTimeZones(): string[] {
  try {
    const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] })
      .supportedValuesOf?.('timeZone')
    if (supported && supported.length > 0) return supported
  } catch {
    // Fall through to the short list below.
  }
  return ['UTC', 'Asia/Karachi', 'Asia/Dubai', 'Europe/London', 'America/New_York']
}

type EmailProvider = 'mailbox' | 'auto' | 'brevo' | 'resend'

const PROVIDER_OPTIONS: { value: EmailProvider; title: string; description: string; badge?: string }[] = [
  {
    value: 'mailbox',
    title: 'My Gmail mailbox',
    description: 'Each member sends from their own connected Gmail. If Gmail is not connected, the email is not sent.',
    badge: 'Recommended',
  },
  {
    value: 'auto',
    title: 'Auto',
    description: 'Connected Gmail senders use Gmail; others use the system provider automatically.',
  },
]

/** The General tab of the admin Settings page: workspace name and email provider. */
export function WorkspaceSettingsPanel() {
  const [workspaceName, setWorkspaceName] = useState('')
  const [emailProvider, setEmailProvider] = useState<EmailProvider>('auto')
  const [timezone, setTimezone] = useState('')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [saving, setSaving] = useState(false)

  const { data: workspaceData, error: workspaceError, isLoading: workspaceLoading, mutate: mutateWorkspace } = useSWR('workspace', getWorkspace)

  useEffect(() => {
    if (workspaceData?.data?.name) {
      setWorkspaceName(workspaceData.data.name)
    }
    if (workspaceData?.data?.timezone) {
      setTimezone(workspaceData.data.timezone)
    }
    if (workspaceData?.data?.emailProvider) {
      const provider = workspaceData.data.emailProvider as EmailProvider
      setEmailProvider(provider)
      if (provider === 'brevo' || provider === 'resend') setShowAdvanced(true)
    }
  }, [workspaceData?.data?.name, workspaceData?.data?.emailProvider, workspaceData?.data?.timezone])

  const handleSaveWorkspace = async () => {
    if (!workspaceName.trim()) {
      toast.error('Workspace name is required')
      return
    }
    setSaving(true)
    const { error } = await updateWorkspace({
      name: workspaceName.trim(),
      emailProvider,
      ...(timezone ? { timezone } : {}),
    })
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

      <div className="flex flex-col gap-2">
        <label
          htmlFor="workspace-timezone"
          className="text-xs font-medium text-muted uppercase tracking-wide"
        >
          Timezone
        </label>
        <select
          id="workspace-timezone"
          value={timezone}
          disabled={workspaceLoading}
          onChange={(e) => setTimezone(e.target.value)}
          className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink outline-none focus:border-accent"
        >
          <option value="" disabled>
            Choose a timezone…
          </option>
          {allTimeZones().map((zone) => (
            <option key={zone} value={zone}>
              {zone.replace(/_/g, ' ')}
              {zone === browserTimeZone() ? ' (your device)' : ''}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted">
          Schedule times and the daily sending limit follow this clock. Pick the
          city you work from, for example Asia/Karachi.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium text-muted uppercase tracking-wide">Email Provider</span>
        {PROVIDER_OPTIONS.map((option) => {
          const selected = emailProvider === option.value
          return (
            <button
              key={option.value}
              type="button"
              disabled={workspaceLoading}
              onClick={() => setEmailProvider(option.value)}
              aria-pressed={selected}
              className={`text-left rounded-xl border p-3.5 transition-colors ${selected ? 'border-accent bg-accent/5' : 'border-border bg-bg2 hover:border-accent/50'}`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-ink">{option.title}</span>
                {option.badge && (
                  <span className="text-xs font-bold text-success bg-success/10 rounded-full px-2 py-0.5">{option.badge}</span>
                )}
              </span>
              <span className="block text-xs text-muted leading-relaxed mt-1">{option.description}</span>
            </button>
          )
        })}

        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          aria-expanded={showAdvanced}
          className="flex items-center justify-between rounded-xl border border-border bg-bg2 p-3.5 text-left"
        >
          <span>
            <span className="block text-sm font-semibold text-ink">Advanced provider</span>
            <span className="block text-xs text-muted mt-1">Brevo / Resend — for testing only</span>
          </span>
          <span aria-hidden="true" className="text-muted">{showAdvanced ? '▾' : '›'}</span>
        </button>

        {showAdvanced && (
          <select
            id="email-provider-advanced"
            aria-label="Advanced email provider"
            value={emailProvider === 'brevo' || emailProvider === 'resend' ? emailProvider : ''}
            disabled={workspaceLoading}
            onChange={(e) => setEmailProvider(e.target.value as EmailProvider)}
            className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink outline-none focus:border-accent"
          >
            <option value="" disabled>Choose a provider…</option>
            <option value="brevo">Brevo only</option>
            <option value="resend">Resend only</option>
          </select>
        )}
      </div>

      <div className="pt-2">
        <Button loading={saving} disabled={workspaceLoading || !workspace} onClick={() => void handleSaveWorkspace()}>
          Save Changes
        </Button>
      </div>
    </div>
  )
}
