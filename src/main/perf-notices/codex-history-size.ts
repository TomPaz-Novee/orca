import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { CodexHistoryDiskUsage } from '../../shared/workspace-cleanup/codex-history-disk-usage'
import { CODEX_HISTORY_NOTICE_BYTES } from '../../shared/diagnostics/perf-notice-signals'
import {
  codexHistoryDiskUsageGeneration,
  getCodexHistoryDiskUsage,
  releaseCodexHistoryDiskUsage
} from '../codex/history/disk-usage/codex-history-disk-usage'

// The walk's own budget is 60 s plus 30 s of worker slack; past this the notice stops waiting.
const READ_DEADLINE_MS = 2 * 60_000
// Why: a large reading no window could show yet serves every window for an hour instead of a new walk.
const LARGE_READING_REUSE_MS = 60 * 60_000

let largeReading: { usage: CodexHistoryDiskUsage; at: number; generation: number } | null = null

/** One waiting reader per window; leaving it lets the walk stop once no reader waits. */
export function codexHistoryNoticeConsumer(windowId: number): string {
  return `perf-notice-window-${windowId}`
}

export function releaseCodexHistoryNoticeReading(windowId: number): void {
  releaseCodexHistoryDiskUsage(codexHistoryNoticeConsumer(windowId))
}

/** This host's Codex chat history from the settings row's off-main stat walk; null when unknown. */
export function readCodexHistoryForNotice(
  settings: Pick<GlobalSettings, 'codexSessionSourceHome'>,
  windowId: number
): Promise<CodexHistoryDiskUsage | null> {
  // Why: Windows lists each folder whole, so the walk's budget can't bound an unasked reading.
  if (process.platform === 'win32') {
    return Promise.resolve(null)
  }
  if (
    largeReading &&
    largeReading.generation === codexHistoryDiskUsageGeneration() &&
    Date.now() - largeReading.at < LARGE_READING_REUSE_MS
  ) {
    return Promise.resolve(largeReading.usage)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      releaseCodexHistoryNoticeReading(windowId)
      resolve(null)
    }, READ_DEADLINE_MS)
    timer.unref?.()
  })
  const generation = codexHistoryDiskUsageGeneration()
  const read = getCodexHistoryDiskUsage(settings, codexHistoryNoticeConsumer(windowId)).then(
    (usage) => {
      // Why: a deletion during the walk makes it stale, so only a walk from this generation is kept.
      if (
        usage.bytes >= CODEX_HISTORY_NOTICE_BYTES &&
        generation === codexHistoryDiskUsageGeneration()
      ) {
        largeReading = { usage, at: Date.now(), generation }
      }
      return usage
    },
    () => null
  )
  return Promise.race([read, deadline]).finally(() => clearTimeout(timer))
}
