import { readdir } from 'node:fs/promises'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  readSidecarSnapshot,
  sidecarSnapshotFile,
  withSidecarSnapshotQueue,
  writeSidecarSnapshot
} from '../../../filesystem/sidecar-snapshot-file'
import { goneFolderKey, readListedFolders, readWorkspaceParents } from './deleted-workspace-folders'

const LIVE_FOLDERS_FILE_NAME = 'orca-agent-transcript-live-folders.json'
const LIVE_FOLDERS_VERSION = 1

type PersistedLiveFolders = {
  version: number
  since: number
  folderKeys: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseSnapshot(parsed: unknown): { since: number; folderKeys: Set<string> } | null {
  if (
    !isRecord(parsed) ||
    parsed.version !== LIVE_FOLDERS_VERSION ||
    typeof parsed.since !== 'number' ||
    !Array.isArray(parsed.folderKeys)
  ) {
    return null
  }
  const keys = parsed.folderKeys.filter((item): item is string => typeof item === 'string')
  return { since: parsed.since, folderKeys: new Set(keys) }
}

/** Captures the folder keys of workspaces currently existing on disk under Orca's workspace parents. */
export async function captureLiveWorkspaceFolderKeys(store: RuntimeStore): Promise<Set<string>> {
  const keys = new Set<string>()
  const listed = await readListedFolders(store)
  const parents = await readWorkspaceParents(store, listed)
  // Pair each unique parent directory with its filesystem identity via `parents.entries`.
  for (const { directory, id } of parents.entries) {
    const entries = await readdir(directory).catch(() => null)
    if (!entries) {
      continue
    }
    for (const name of entries) {
      keys.add(goneFolderKey({ ancestor: directory, ancestorId: id, name }))
    }
  }
  return keys
}

export async function saveLiveWorkspaceFolderSnapshot(
  directory: string,
  since: number,
  folderKeys: ReadonlySet<string>
): Promise<void> {
  const file = sidecarSnapshotFile(directory, LIVE_FOLDERS_FILE_NAME)
  const payload: PersistedLiveFolders = {
    version: LIVE_FOLDERS_VERSION,
    since,
    folderKeys: [...folderKeys]
  }
  await withSidecarSnapshotQueue(file, () => writeSidecarSnapshot(file, payload))
}

export async function readLiveWorkspaceFolderSnapshot(
  directory: string,
  since: number
): Promise<Set<string>> {
  const file = sidecarSnapshotFile(directory, LIVE_FOLDERS_FILE_NAME)
  const snapshot = await withSidecarSnapshotQueue(file, async () =>
    parseSnapshot(await readSidecarSnapshot(file))
  )
  return snapshot && snapshot.since === since ? snapshot.folderKeys : new Set()
}

export async function clearLiveWorkspaceFolderSnapshot(directory: string): Promise<void> {
  const file = sidecarSnapshotFile(directory, LIVE_FOLDERS_FILE_NAME)
  const payload: PersistedLiveFolders = {
    version: LIVE_FOLDERS_VERSION,
    since: 0,
    folderKeys: []
  }
  await withSidecarSnapshotQueue(file, () => writeSidecarSnapshot(file, payload))
}
