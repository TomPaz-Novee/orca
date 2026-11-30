/** A request from outside Settings (the Codex history notice) for this machine's row to ask whether
 *  to also delete old history from already-deleted workspaces after turning the setting on. */
// Why: a request Settings never got to (closed while loading) must not pop the dialog on a later visit.
const REQUEST_TTL_MS = 30_000

export type DeleteAgentHistoryBackfillUsage = {
  bytes: number
  complete: boolean
}

export type DeleteAgentHistoryBackfillRequest = {
  usage?: DeleteAgentHistoryBackfillUsage
}

let pendingRequest: { requestedAt: number; request: DeleteAgentHistoryBackfillRequest } | null =
  null
const listeners = new Set<(request: DeleteAgentHistoryBackfillRequest) => void>()

export function requestDeleteAgentHistoryTurnOn(usage?: DeleteAgentHistoryBackfillUsage): void {
  const request: DeleteAgentHistoryBackfillRequest = usage ? { usage } : {}
  pendingRequest = { requestedAt: Date.now(), request }
  for (const listener of listeners) {
    listener(request)
  }
}

/** Read once when the row mounts; a mounted row hears later requests through the subscription. */
export function getPendingDeleteAgentHistoryTurnOn(): DeleteAgentHistoryBackfillRequest | null {
  if (!pendingRequest || Date.now() - pendingRequest.requestedAt >= REQUEST_TTL_MS) {
    return null
  }
  return pendingRequest.request
}

/** The dialog answered the request (either way). */
export function clearDeleteAgentHistoryTurnOn(): void {
  pendingRequest = null
}

export function subscribeDeleteAgentHistoryTurnOn(
  listener: (request: DeleteAgentHistoryBackfillRequest) => void
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
