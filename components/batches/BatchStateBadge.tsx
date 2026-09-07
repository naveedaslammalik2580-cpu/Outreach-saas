import { Badge } from '@/components/ui/Badge'
import { BATCH_STATE_META, type BatchState } from '@/lib/workflow/types'

/** Renders a batch state with the tone and label defined once in workflow/types. */
export function BatchStateBadge({ state }: { state: BatchState }) {
  const meta = BATCH_STATE_META[state]
  return <Badge variant={meta.tone} label={meta.label} />
}
