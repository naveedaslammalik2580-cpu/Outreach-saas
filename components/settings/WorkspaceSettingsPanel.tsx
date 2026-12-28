'use client'

import { LoadError } from '@/components/ui/LoadError'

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

export function WorkspaceSettingsPanel() {
  const [workspaceName, setWorkspaceName] = useState('')
  const [timezone, setTimezone] = useState('')
  const [saving, setSaving] = useState(false)

  const { data: workspaceData, error: workspaceError, isLoading: workspaceLoading, mutate: mutateWorkspace } = useSWR('workspace', getWorkspace)

  useEffect(() => {
    if (workspaceData?.data?.name) {
      setWorkspaceName(workspaceData.data.name)
    }
    if (workspaceData?.data?.timezone) {
      setTimezone(workspaceData.data.timezone)
    }
  }, [workspaceData?.data?.name, workspaceData?.data?.timezone])

  const handleSaveWorkspace = async () => {
    if (!workspaceName.trim()) {
      toast.error('Workspace name is required')
      return
    }
    setSaving(true)
    const { error } = await updateWorkspace({
      name: workspaceName.trim(),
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
      {(workspaceError || workspaceData?.error) && <LoadError subject="workspace settings" retry={() => void mutateWorkspace()} />}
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

      <div className="pt-2">
        <Button loading={saving} disabled={workspaceLoading || !workspace} onClick={() => void handleSaveWorkspace()}>
          Save Changes
        </Button>
      </div>
    </div>
  )
}
