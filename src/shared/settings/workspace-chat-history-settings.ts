/** What workspace cleanup deletes once a workspace's folder is gone. Absent means off for each. */
export type WorkspaceChatHistorySettings = {
  /** Orca's own chats; seeded on only for new profiles, so existing users keep their choice. */
  deleteOrcaChatsWithWorkspace?: boolean
  /** Claude Code and Codex transcripts. */
  deleteAgentTranscriptsWithWorkspace?: boolean
  /** Epoch ms cutoff when transcripts deletion was turned on without backfill; 0 or absent sweeps all. */
  deleteAgentTranscriptsSince?: number
  /** The older combined switch, which older builds and hosts read: kept true only while both are on. */
  deleteChatHistoryWithWorkspace?: boolean
}

/**
 * The writes one settings update implies: an older client's combined switch sets both parts, and
 * the combined switch always mirrors "both on", so an older build never deletes what one part keeps.
 * Turning transcript deletion on defaults to workspaces deleted from now on (`deleteAgentTranscriptsSince`)
 * until the user explicitly confirms deleting older history (`deleteAgentTranscriptsSince: 0`).
 * A write naming both parts and their mirror (a whole-settings write) keeps the parts as given.
 */
export function chatHistoryDeletionUpdates(
  current: WorkspaceChatHistorySettings,
  updates: WorkspaceChatHistorySettings,
  now: number = Date.now()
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
  const wasTranscriptsOn = current.deleteAgentTranscriptsWithWorkspace === true
  const transcripts =
    both ??
    (updates.deleteAgentTranscriptsWithWorkspace ?? current.deleteAgentTranscriptsWithWorkspace) ===
      true
  let since: number | undefined
  if (!transcripts) {
    if (
      (current.deleteAgentTranscriptsSince !== undefined &&
        current.deleteAgentTranscriptsSince !== 0) ||
      names('deleteAgentTranscriptsSince')
    ) {
      since = 0
    }
  } else if (names('deleteAgentTranscriptsSince')) {
    since = updates.deleteAgentTranscriptsSince
  } else if (!wasTranscriptsOn && !legacy) {
    since = now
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
