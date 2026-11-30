import { track } from '@/diagnostics/telemetry/telemetry'
import { useTranslate } from '@/i18n/use-translate'
import { formatBytes } from '../../../../../../shared/text/format-bytes'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import type { DeleteAgentHistoryBackfillUsage } from './delete-agent-history-turn-on-request'

export type DeleteAgentHistoryBackfillSource = 'toast' | 'settings'

type Props = {
  open: boolean
  source: DeleteAgentHistoryBackfillSource
  hostLabel: string
  usage: DeleteAgentHistoryBackfillUsage | null
  onClose: () => void
  onConfirmDeleteOldHistory: () => void
}

/** Asks whether to also delete old history of already-deleted workspaces after turning the setting on. */
export function DeleteAgentHistoryBackfillDialog({
  open,
  source,
  hostLabel,
  usage,
  onClose,
  onConfirmDeleteOldHistory
}: Props): React.JSX.Element {
  const t = useTranslate()
  const promptSize = usage && usage.bytes > 0 ? formatBytes(usage.bytes) : null
  const description =
    promptSize && usage
      ? usage.complete
        ? t(
            'components.settings.agents.deleteHistoryWithWorkspace.backfillDescriptionWithSize',
            "This setting now applies to workspaces you delete from now on. You can also delete old Claude Code and Codex chats from workspaces that were already deleted (up to {{size}} of Codex history on {{host}}). Chats from workspaces you still have are kept. Deleted chats can't be recovered.",
            { size: promptSize, host: hostLabel }
          )
        : t(
            'components.settings.agents.deleteHistoryWithWorkspace.backfillDescriptionWithSizeAtLeast',
            "This setting now applies to workspaces you delete from now on. You can also delete old Claude Code and Codex chats from workspaces that were already deleted (Codex history currently uses {{size}}+ on {{host}}). Chats from workspaces you still have are kept. Deleted chats can't be recovered.",
            { size: promptSize, host: hostLabel }
          )
      : t(
          'components.settings.agents.deleteHistoryWithWorkspace.backfillDescription',
          "This setting now applies to workspaces you delete from now on. You can also delete old Claude Code and Codex chats from workspaces that were already deleted. Chats from workspaces you still have are kept. Deleted chats can't be recovered."
        )

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && open) {
          track('agent_history_backfill_prompt_outcome', { choice: 'dismiss', source })
          onClose()
        }
      }}
    >
      <DialogContent surface="security">
        <DialogHeader>
          <DialogTitle>
            {t(
              'components.settings.agents.deleteHistoryWithWorkspace.backfillTitle',
              'Delete old history from already-deleted workspaces?'
            )}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => {
              track('agent_history_backfill_prompt_outcome', { choice: 'keep', source })
              onClose()
            }}
          >
            {t(
              'components.settings.agents.deleteHistoryWithWorkspace.keepOldHistory',
              'Keep old history'
            )}
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              track('agent_history_backfill_prompt_outcome', { choice: 'delete', source })
              onClose()
              onConfirmDeleteOldHistory()
            }}
          >
            {t(
              'components.settings.agents.deleteHistoryWithWorkspace.deleteOldHistory',
              'Delete old history'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
