/** What workspace cleanup deletes once a workspace's folder is gone. Absent means off for each. */
export type WorkspaceChatHistorySettings = {
  /** Orca's own chats; seeded on only for new profiles, so existing users keep their choice. */
  deleteOrcaChatsWithWorkspace?: boolean
  /** Claude Code and Codex transcripts, including already-deleted workspaces (backfill confirmed). */
  deleteAgentTranscriptsWithWorkspace?: boolean
  /**
   * Epoch ms when future-only transcript deletion was enabled ("Keep old history").
   * Stored with `deleteAgentTranscriptsWithWorkspace: false` so older builds never delete old history
   * on downgrade; 0 or absent means not in future-only mode.
   */
  deleteAgentTranscriptsSince?: number
  /** The older combined switch, which older builds and hosts read: kept true only while both are on. */
  deleteChatHistoryWithWorkspace?: boolean
}

/** True when transcript deletion is on, either with backfill or for workspaces deleted from now on. */
export function isDeleteAgentTranscriptsEnabled(
  settings: WorkspaceChatHistorySettings | null | undefined
): boolean {
  if (!settings) {
    return false
  }
  return (
    settings.deleteAgentTranscriptsWithWorkspace === true ||
    (typeof settings.deleteAgentTranscriptsSince === 'number' &&
      settings.deleteAgentTranscriptsSince > 0)
  )
}

/**
 * The writes one settings update implies: an older client's combined switch sets both parts, and
 * the combined switch always mirrors "both on", so an older build never deletes what one part keeps.
 * Future-only transcript deletion sets `deleteAgentTranscriptsSince > 0` while keeping
 * `deleteAgentTranscriptsWithWorkspace: false` so downgrading never sweeps old history.
 * A write naming both parts and their mirror (a whole-settings write) keeps the parts as given.
 */
export function chatHistoryDeletionUpdates(
  current: WorkspaceChatHistorySettings,
  updates: WorkspaceChatHistorySettings
): WorkspaceChatHistorySettings {
  const names = (key: keyof WorkspaceChatHistorySettings): boolean => key in updates
  if (
    !names('deleteChatHistoryWithWorkspace') &&
    !names('deleteOrcaChatsWithWorkspace') &&
    !names('deleteAgentTranscriptsWithWorkspace') &&
    !names('deleteAgentTranscriptsSince')
  ) {
    return {}
  }
  const mirrored =
    names('deleteOrcaChatsWithWorkspace') &&
    names('deleteAgentTranscriptsWithWorkspace') &&
    (updates.deleteChatHistoryWithWorkspace === true) ===
      (updates.deleteOrcaChatsWithWorkspace === true &&
        updates.deleteAgentTranscriptsWithWorkspace === true)
  // Otherwise a combined value is an older client's toggle, even beside parts it echoed back stale.
  const legacy = names('deleteChatHistoryWithWorkspace') && !mirrored
  const both = legacy ? updates.deleteChatHistoryWithWorkspace === true : undefined
  const orca =
    both ?? (updates.deleteOrcaChatsWithWorkspace ?? current.deleteOrcaChatsWithWorkspace) === true
  const requestedSince = names('deleteAgentTranscriptsSince')
    ? updates.deleteAgentTranscriptsSince
    : undefined
  const futureOnlyRequested =
    !legacy &&
    typeof requestedSince === 'number' &&
    requestedSince > 0 &&
    updates.deleteAgentTranscriptsWithWorkspace !== true
  const transcripts = futureOnlyRequested
    ? false
    : (both ??
      (updates.deleteAgentTranscriptsWithWorkspace ??
        current.deleteAgentTranscriptsWithWorkspace) === true)
  let since: number | undefined
  if (futureOnlyRequested) {
    since = requestedSince
  } else if (
    transcripts ||
    legacy ||
    updates.deleteAgentTranscriptsWithWorkspace === false ||
    requestedSince === 0
  ) {
    if (
      (current.deleteAgentTranscriptsSince !== undefined &&
        current.deleteAgentTranscriptsSince !== 0) ||
      names('deleteAgentTranscriptsSince')
    ) {
      since = 0
    }
  } else if (current.deleteAgentTranscriptsSince !== undefined) {
    since = current.deleteAgentTranscriptsSince
  }
  return {
    deleteOrcaChatsWithWorkspace: orca,
    deleteAgentTranscriptsWithWorkspace: transcripts,
    ...(since !== undefined ? { deleteAgentTranscriptsSince: since } : {}),
    deleteChatHistoryWithWorkspace: orca && transcripts
  }
}
