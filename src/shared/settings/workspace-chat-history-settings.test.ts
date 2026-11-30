import { expect, it } from 'vitest'
import {
  chatHistoryDeletionUpdates,
  isDeleteAgentTranscriptsEnabled
} from './workspace-chat-history-settings'

const both = {
  deleteOrcaChatsWithWorkspace: true,
  deleteAgentTranscriptsWithWorkspace: true,
  deleteChatHistoryWithWorkspace: true
}
const orcaOnly = {
  deleteOrcaChatsWithWorkspace: true,
  deleteAgentTranscriptsWithWorkspace: false,
  deleteChatHistoryWithWorkspace: false
}

it('keeps the parts a whole-settings write names, and follows an older client’s combined switch', () => {
  // Writing the current settings back changes nothing.
  expect(chatHistoryDeletionUpdates(orcaOnly, orcaOnly)).toEqual(orcaOnly)
  // An older client's switch sets both parts, alone or beside parts it echoed back stale.
  expect(chatHistoryDeletionUpdates(both, { deleteChatHistoryWithWorkspace: false })).toEqual({
    deleteOrcaChatsWithWorkspace: false,
    deleteAgentTranscriptsWithWorkspace: false,
    deleteChatHistoryWithWorkspace: false
  })
  expect(
    chatHistoryDeletionUpdates(orcaOnly, { ...orcaOnly, deleteChatHistoryWithWorkspace: true })
  ).toEqual(both)
  // One part changes alone; the combined switch mirrors "both on".
  expect(chatHistoryDeletionUpdates(both, { deleteAgentTranscriptsWithWorkspace: false })).toEqual(
    orcaOnly
  )
  expect(chatHistoryDeletionUpdates(orcaOnly, {})).toEqual({})
})

it('keeps legacy flags false on future-only enable so downgrade cannot sweep old history', () => {
  const turnedOnAt = 1_700_000_000_000
  const futureOnly = chatHistoryDeletionUpdates(orcaOnly, {
    deleteAgentTranscriptsSince: turnedOnAt
  })
  expect(futureOnly).toEqual({
    deleteOrcaChatsWithWorkspace: true,
    deleteAgentTranscriptsWithWorkspace: false,
    deleteAgentTranscriptsSince: turnedOnAt,
    deleteChatHistoryWithWorkspace: false
  })
  expect(isDeleteAgentTranscriptsEnabled(futureOnly)).toBe(true)

  // Explicit backfill (or an older client's confirmed turn-on) sets the legacy boolean and clears the cutoff.
  const withBackfill = chatHistoryDeletionUpdates(futureOnly, {
    deleteAgentTranscriptsWithWorkspace: true
  })
  expect(withBackfill).toEqual({
    deleteOrcaChatsWithWorkspace: true,
    deleteAgentTranscriptsWithWorkspace: true,
    deleteAgentTranscriptsSince: 0,
    deleteChatHistoryWithWorkspace: true
  })
  expect(isDeleteAgentTranscriptsEnabled(withBackfill)).toBe(true)

  // Turning off clears both the flag and the cutoff.
  const disabled = chatHistoryDeletionUpdates(futureOnly, {
    deleteAgentTranscriptsWithWorkspace: false
  })
  expect(disabled).toEqual({
    deleteOrcaChatsWithWorkspace: true,
    deleteAgentTranscriptsWithWorkspace: false,
    deleteAgentTranscriptsSince: 0,
    deleteChatHistoryWithWorkspace: false
  })
  expect(isDeleteAgentTranscriptsEnabled(disabled)).toBe(false)
})
