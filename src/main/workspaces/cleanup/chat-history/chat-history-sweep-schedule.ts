import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type {
  WorkspaceCleanupRun,
  WorkspaceCleanupRunTrigger
} from '../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { deleteChatHistoryOfDeletedWorkspaces } from './deleted-workspace-chat-history'
import { reportDeletedChatsSweep } from '../../../telemetry/deleted-chats-telemetry'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isDeleteAgentTranscriptsEnabled } from '../../../../shared/settings/workspace-chat-history-settings'
import {
  captureLiveWorkspaceFolderKeys,
  clearLiveWorkspaceFolderSnapshot,
  readLiveWorkspaceFolderSnapshot,
  saveLiveWorkspaceFolderSnapshot
} from './agent-transcript-live-folders'

const EMPTY_FOLDER_KEYS: ReadonlySet<string> = new Set()

// Listing every transcript costs a stat and a cache read per file, so hourly runs sweep chats less often.
const HOURLY_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000
// Chats left for later are retried alone once conversion has copied them and gone quiet, never on a timer.
const COPIES_SETTLE_MS = 30 * 1000
// Each retry re-proves the catalog, so copies that trickle in share one retry per gap.
const MIN_RETRY_GAP_MS = 10 * 60 * 1000

type SubscribeCopied = (listener: (sessionId: string) => void) => (() => void) | null

function subscribeHostCopied(listener: (sessionId: string) => void): (() => void) | null {
  return getStructuredAgentSessionHost()?.deps.store.onChatCopied(listener) ?? null
}

/** When a cleanup run also sweeps chat history of deleted workspaces, and the sweep itself. */
export class ChatHistorySweepSchedule {
  private lastSweptAt = 0
  // Chats the last sweep left uncopied, and those conversion has copied since.
  private skipped = new Set<string>()
  private copied = new Set<string>()
  private unsubscribeCopied: (() => void) | null = null
  private settleTimer: ReturnType<typeof setTimeout> | null = null
  // A sweep supersedes a retry that overlaps it: its result is the fresher one.
  private generation = 0
  private sweeping = false
  private lastAttemptAt = Number.NEGATIVE_INFINITY
  // Live workspace folders present when future-only transcript deletion was turned on, keyed by `since`.
  private snapshotSince = 0
  private snapshotKeys: ReadonlySet<string> = EMPTY_FOLDER_KEYS
  private snapshotPending: Promise<void> | null = null
  private immediateParts: ReadonlySet<'orca-chats' | 'transcripts'> = new Set()

  constructor(
    private readonly store: RuntimeStore,
    private readonly signal: AbortSignal,
    private readonly subscribeCopied: SubscribeCopied = subscribeHostCopied,
    private readonly historyDirectory?: string
  ) {
    signal.addEventListener('abort', () => this.leaveSkipped([]), { once: true })
  }

  /** Updates live-folder snapshot and returns true if an immediate sweep part newly turned on. */
  syncSettings(isStartup = false): boolean {
    const previous = this.immediateParts
    this.immediateParts = this.immediateSweepParts()
    this.syncLiveWorkspaceSnapshot(isStartup)
    return !isStartup && [...this.immediateParts].some((part) => !previous.has(part))
  }

  /** Records live workspace folders when future-only mode turns on, or clears the snapshot when it ends. */
  syncLiveWorkspaceSnapshot(isStartup = false): void {
    const settings = this.store.getSettings()
    const since =
      settings.deleteAgentTranscriptsWithWorkspace !== true &&
      typeof settings.deleteAgentTranscriptsSince === 'number' &&
      settings.deleteAgentTranscriptsSince > 0
        ? settings.deleteAgentTranscriptsSince
        : 0
    if (since === 0) {
      if (this.snapshotSince !== 0) {
        this.snapshotSince = 0
        this.snapshotKeys = EMPTY_FOLDER_KEYS
        if (this.historyDirectory) {
          void clearLiveWorkspaceFolderSnapshot(this.historyDirectory).catch(() => undefined)
        }
      }
      return
    }
    if (this.snapshotSince === since) {
      return
    }
    this.snapshotSince = since
    this.snapshotKeys = EMPTY_FOLDER_KEYS
    const dir = this.historyDirectory
    const pending = (async () => {
      if (isStartup && dir) {
        const loaded = await readLiveWorkspaceFolderSnapshot(dir, since).catch(
          () => new Set<string>()
        )
        if (this.snapshotSince === since) {
          this.snapshotKeys = loaded
        }
        return
      }
      const captured = await captureLiveWorkspaceFolderKeys(this.store).catch(
        () => new Set<string>()
      )
      if (this.snapshotSince !== since) {
        return
      }
      this.snapshotKeys = captured
      if (dir) {
        await saveLiveWorkspaceFolderSnapshot(dir, since, captured).catch(() => undefined)
      }
    })().finally(() => {
      if (this.snapshotPending === pending) {
        this.snapshotPending = null
      }
    })
    this.snapshotPending = pending
  }

  /** Whether a settings change touches any chat-history deletion setting. */
  affectsSettingsKeys(keys: readonly string[]): boolean {
    return keys.some(
      (key) =>
        key === 'deleteAgentTranscriptsWithWorkspace' ||
        key === 'deleteAgentTranscriptsSince' ||
        key === 'deleteOrcaChatsWithWorkspace'
    )
  }

  /** Which parts are on: turning on another part sweeps again, even while one already was. */
  enabledParts(): ReadonlySet<'orca-chats' | 'transcripts'> {
    const settings = this.store.getSettings()
    const parts = new Set<'orca-chats' | 'transcripts'>()
    if (settings.deleteOrcaChatsWithWorkspace === true) {
      parts.add('orca-chats')
    }
    if (isDeleteAgentTranscriptsEnabled(settings)) {
      parts.add('transcripts')
    }
    return parts
  }

  /** Parts eligible for an immediate settings-triggered sweep (transcripts only when backfill is confirmed). */
  immediateSweepParts(): ReadonlySet<'orca-chats' | 'transcripts'> {
    const settings = this.store.getSettings()
    const parts = new Set<'orca-chats' | 'transcripts'>()
    if (settings.deleteOrcaChatsWithWorkspace === true) {
      parts.add('orca-chats')
    }
    if (settings.deleteAgentTranscriptsWithWorkspace === true) {
      parts.add('transcripts')
    }
    return parts
  }

  isOn(): boolean {
    return this.enabledParts().size > 0
  }

  isDue(trigger: WorkspaceCleanupRunTrigger, now: number): boolean {
    return (
      this.isOn() && (trigger !== 'hourly' || now - this.lastSweptAt >= HOURLY_SWEEP_INTERVAL_MS)
    )
  }

  /** When an hourly run next sweeps; startup, settings, Clean up now and the CLI always do. */
  hourlyDueAt(): number {
    return this.lastSweptAt + HOURLY_SWEEP_INTERVAL_MS
  }

  /** Undefined when not due or when the scan failed: that is not a failed cleanup run, and the next run tries again. */
  async sweepIfDue(
    trigger: WorkspaceCleanupRunTrigger,
    now: number,
    signal: AbortSignal
  ): Promise<WorkspaceCleanupRun['chatHistory']> {
    if (!this.isDue(trigger, now) || signal.aborted) {
      return undefined
    }
    this.generation += 1
    this.sweeping = true
    // Listening from the start: a chat skipped early may be copied before the sweep ends.
    this.listenForCopies()
    try {
      await this.snapshotPending
      const settings = this.store.getSettings()
      const started = performance.now()
      const { transcripts, orcaChats } = await deleteChatHistoryOfDeletedWorkspaces(
        this.store,
        signal,
        undefined,
        (since) => (this.snapshotSince === since ? this.snapshotKeys : EMPTY_FOLDER_KEYS)
      )
      this.lastSweptAt = now
      reportDeletedChatsSweep({
        trigger,
        orcaChatsOn: settings.deleteOrcaChatsWithWorkspace === true,
        transcriptsOn: isDeleteAgentTranscriptsEnabled(settings),
        orcaChats,
        transcripts,
        elapsedMs: performance.now() - started
      })
      this.lastAttemptAt = performance.now()
      this.leaveSkipped(orcaChats.skipped ?? [])
      return {
        deleted: transcripts.deleted + orcaChats.deleted,
        failed: transcripts.failed + orcaChats.failed,
        freedBytes: transcripts.freedBytes + orcaChats.freedBytes
      }
    } catch (error) {
      console.warn('[workspace-cleanup] Chat history sweep failed', error)
      return undefined
    } finally {
      this.sweeping = false
      this.copied = new Set([...this.copied].filter((id) => this.skipped.has(id)))
      if (this.copied.size > 0) {
        this.armSettle()
      } else if (this.skipped.size === 0) {
        this.stopListening()
      }
    }
  }

  /** Waits, without polling, for these chats' copies; listens only while some are waiting. */
  private leaveSkipped(sessionIds: readonly string[]): void {
    this.skipped = this.signal.aborted ? new Set() : new Set(sessionIds)
    this.copied = new Set([...this.copied].filter((id) => this.skipped.has(id)))
    if (this.skipped.size === 0) {
      this.stopListening()
    } else {
      this.listenForCopies()
    }
  }

  private listenForCopies(): void {
    if (this.signal.aborted) {
      return
    }
    this.unsubscribeCopied ??= this.subscribeCopied((sessionId) => {
      // During a sweep every copy counts: which chats it skips is known only when it ends.
      if (this.sweeping) {
        this.copied.add(sessionId)
      } else if (this.skipped.has(sessionId)) {
        this.copied.add(sessionId)
        this.armSettle()
      }
    })
  }

  private stopListening(): void {
    this.unsubscribeCopied?.()
    this.unsubscribeCopied = null
    this.copied.clear()
    this.clearSettle()
  }

  // A pass copies chats one after another: one retry once they stop, not one per chat.
  private armSettle(): void {
    this.clearSettle()
    const gap = this.lastAttemptAt + MIN_RETRY_GAP_MS - performance.now()
    this.settleTimer = setTimeout(
      () => {
        this.settleTimer = null
        void this.retryCopied()
      },
      Math.max(COPIES_SETTLE_MS, gap)
    )
    this.settleTimer.unref?.()
  }

  /** Checks and deletes only the copied chats left for later, each as freshly as a full sweep does. */
  private async retryCopied(): Promise<void> {
    const settings = this.store.getSettings()
    if (
      this.sweeping ||
      this.copied.size === 0 ||
      settings.deleteOrcaChatsWithWorkspace !== true ||
      this.signal.aborted
    ) {
      return
    }
    const ids = this.copied
    const generation = this.generation
    this.copied = new Set()
    this.lastAttemptAt = performance.now()
    try {
      const started = performance.now()
      const { transcripts, orcaChats } = await deleteChatHistoryOfDeletedWorkspaces(
        this.store,
        this.signal,
        ids
      )
      reportDeletedChatsSweep({
        trigger: 'retry',
        orcaChatsOn: true,
        transcriptsOn: settings.deleteAgentTranscriptsWithWorkspace === true,
        orcaChats,
        transcripts,
        elapsedMs: performance.now() - started
      })
      if (generation === this.generation) {
        const left = new Set(orcaChats.skipped)
        this.leaveSkipped([...this.skipped].filter((id) => !ids.has(id) || left.has(id)))
      }
    } catch (error) {
      console.warn('[workspace-cleanup] Retrying chats left for later failed', error)
    }
  }

  private clearSettle(): void {
    if (this.settleTimer) {
      clearTimeout(this.settleTimer)
      this.settleTimer = null
    }
  }
}
