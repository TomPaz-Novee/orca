import { expect, it } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import {
  environment,
  status
} from '@/components/sidebar/worktree-list/listing/host-status-test-fixtures'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { OWN_LINEAGE_STORE_KEY } from '../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import {
  NO_ACTIVITY_STAMPS,
  withWorkspaceActivityStamps
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { dropConfirmedHostRow } from '@/store/slices/worktrees/teardown/host-qualified-worktree-row-removal'
import { buildFullWorktreePurgeState } from '@/store/slices/worktrees/teardown/worktree-purge-state'
import { mergeFetchedFolderWorkspaceCatalog } from '@/store/folder-workspaces/folder-workspace-catalog'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  countUnreadParentsKeptByChildren,
  countUnreadWorktreesInBucket
} from './unread-badge-count'
import { createUnreadBadgeCountSelector } from './unread-badge-count-selector'

it('counts unread copies of one worktree on two hosts as two, as the sidebar shows two rows', () => {
  const id = 'repo-1::/work/feature'
  const count = countUnreadWorktreesInBucket(
    [
      makeWorktree({ id, repoId: 'repo-1', hostId: 'local', isUnread: true }),
      makeWorktree({ id, repoId: 'repo-1', hostId: 'ssh:box', isUnread: true })
    ],
    {
      repoMap: new Map(),
      visibleHostIds: null,
      defaultHostId: 'local',
      hiddenOtherDevicePairings: null
    }
  )
  expect(count.count).toBe(2)
})

it('counts an unread parent from another device that the sidebar keeps above a child it shows', () => {
  const owned = { runtimeOwnerEnvironmentId: 'env-1' }
  const parent = makeWorktree({
    id: 'repo-1::/work/parent',
    repoId: 'repo-1',
    isUnread: true,
    creatorProvenance: { kind: 'host' },
    ...owned
  })
  const child = makeWorktree({
    id: 'repo-1::/work/child',
    repoId: 'repo-1',
    creatorProvenance: { kind: 'paired-device', deviceId: 'dev-me' },
    ...owned
  })
  const sources = {
    repoMap: new Map(),
    visibleHostIds: null,
    defaultHostId: 'local' as const,
    hiddenOtherDevicePairings: new Map([['env-1', 'dev-me']])
  }
  const bucket = countUnreadWorktreesInBucket([parent, child], sources)
  expect(bucket.count).toBe(0)
  expect(bucket.ownedElsewhere).toEqual([parent])
  const childrenOf = (children: Worktree[]) =>
    new Map([[getWorktreeHostIdentity(parent), children]])
  expect(countUnreadParentsKeptByChildren([parent], childrenOf([child]), sources)).toBe(1)
  expect(countUnreadParentsKeptByChildren([parent], childrenOf([]), sources)).toBe(0)
})

it('walks a deep hidden lineage chain iteratively without overflowing the call stack', () => {
  const depth = 10_000
  const owned = { runtimeOwnerEnvironmentId: 'env-1' }
  const rows: Worktree[] = []
  for (let index = 0; index < depth; index += 1) {
    rows.push(
      makeWorktree({
        id: `repo-1::/work/node-${index}`,
        repoId: 'repo-1',
        isUnread: index < depth - 1,
        creatorProvenance:
          index === depth - 1 ? { kind: 'paired-device', deviceId: 'dev-me' } : { kind: 'host' },
        ...owned
      })
    )
  }
  const childrenByParent = new Map<string, Worktree[]>()
  for (let index = 0; index < depth - 1; index += 1) {
    childrenByParent.set(getWorktreeHostIdentity(rows[index]!), [rows[index + 1]!])
  }
  const sources = {
    repoMap: new Map(),
    visibleHostIds: null,
    defaultHostId: 'local' as const,
    hiddenOtherDevicePairings: new Map([['env-1', 'dev-me']])
  }
  expect(countUnreadParentsKeptByChildren(rows.slice(0, -1), childrenByParent, sources)).toBe(
    depth - 1
  )
})

it('re-keys the lineage-kept count on server revoke, identity change, and folder children', () => {
  const store = createTestStore()
  const remoteParent = makeWorktree({
    id: 'repo-1::/work/parent',
    repoId: 'repo-1',
    hostId: 'runtime:env-1',
    runtimeOwnerEnvironmentId: 'env-1',
    instanceId: 'inst-parent',
    isUnread: true,
    creatorProvenance: { kind: 'host' }
  })
  const localChild = makeWorktree({
    id: 'repo-1::/work/child',
    repoId: 'repo-1',
    hostId: 'local',
    instanceId: 'inst-child',
    isUnread: false
  })
  store.getState().setRuntimeEnvironments([environment('env-1', 'dev-me')])
  store.setState({
    hideWorkspacesFromOtherDevices: true,
    ownLineageInstallationId: 'install-local',
    worktreesByRepo: { 'repo-1': [remoteParent, localChild] },
    crossStoreLineageByStoreKey: {
      [OWN_LINEAGE_STORE_KEY]: {
        [worktreeWorkspaceKey(localChild.id)]: {
          childWorkspaceKey: worktreeWorkspaceKey(localChild.id),
          childInstanceId: 'inst-child',
          parent: {
            installationId: 'install-remote',
            workspaceKey: worktreeWorkspaceKey(remoteParent.id),
            instanceId: 'inst-parent'
          },
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        }
      }
    }
  })

  const select = createUnreadBadgeCountSelector()
  // Before remote host supplies its installationId, the cross-store parent is unresolved.
  expect(select(store.getState())).toBe(0)

  // Verified host supplies matching installationId -> hidden unread parent is now kept and counted.
  store.getState().setRuntimeEnvironmentStatus('env-1', {
    status: {
      ...status('env-1'),
      pairedDeviceId: 'dev-me',
      hostDescriptor: { installationId: 'install-remote' }
    },
    snapshot: {
      environmentId: 'env-1',
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status: {
        ...status('env-1'),
        pairedDeviceId: 'dev-me',
        hostDescriptor: { installationId: 'install-remote' }
      },
      verification: 'verified',
      transport: 'ready'
    },
    checkedAt: 1
  })
  expect(select(store.getState())).toBe(1)

  // Server revokes access with the same pairing -> cross-store parent drops immediately.
  store.getState().setRuntimeEnvironmentStatus('env-1', {
    status: null,
    snapshot: {
      environmentId: 'env-1',
      pairingRevision: 1,
      sequence: 2,
      checkedAt: 2,
      status: {
        ...status('env-1'),
        pairedDeviceId: 'dev-me',
        hostDescriptor: { installationId: 'install-remote' }
      },
      verification: 'blocked',
      blockedReason: 'access-revoked',
      transport: 'disconnected'
    },
    checkedAt: 2
  })
  expect(select(store.getState())).toBe(0)

  // Re-verifying with a different installationId keeps it unresolved (0), while restoring
  // install-remote resolves it again (1).
  store.getState().setRuntimeEnvironmentStatus('env-1', {
    status: {
      ...status('env-1'),
      pairedDeviceId: 'dev-me',
      hostDescriptor: { installationId: 'install-other' }
    },
    snapshot: {
      environmentId: 'env-1',
      pairingRevision: 1,
      sequence: 3,
      checkedAt: 3,
      status: {
        ...status('env-1'),
        pairedDeviceId: 'dev-me',
        hostDescriptor: { installationId: 'install-other' }
      },
      verification: 'verified',
      transport: 'ready'
    },
    checkedAt: 3
  })
  expect(select(store.getState())).toBe(0)

  // A folder child arriving via folderWorkspaces (with no worktreesByRepo change) also updates
  // the kept-parent count when its cross-store lineage resolves to the hidden unread parent.
  const folderChild: FolderWorkspace = {
    id: 'folder-child',
    projectGroupId: 'group-1',
    name: 'folder-child',
    folderPath: '/folders/child',
    executionHostId: 'local',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
  store.getState().setRuntimeEnvironmentStatus('env-1', {
    status: {
      ...status('env-1'),
      pairedDeviceId: 'dev-me',
      hostDescriptor: { installationId: 'install-remote' }
    },
    snapshot: {
      environmentId: 'env-1',
      pairingRevision: 1,
      sequence: 4,
      checkedAt: 4,
      status: {
        ...status('env-1'),
        pairedDeviceId: 'dev-me',
        hostDescriptor: { installationId: 'install-remote' }
      },
      verification: 'verified',
      transport: 'ready'
    },
    checkedAt: 4
  })
  store.setState({
    crossStoreLineageByStoreKey: {
      [OWN_LINEAGE_STORE_KEY]: {
        [folderWorkspaceKey(folderChild.id)]: {
          childWorkspaceKey: folderWorkspaceKey(folderChild.id),
          childInstanceId: folderChild.id,
          parent: {
            installationId: 'install-remote',
            workspaceKey: worktreeWorkspaceKey(remoteParent.id),
            instanceId: 'inst-parent'
          },
          origin: 'manual',
          capture: { source: 'manual-action', confidence: 'explicit' },
          createdAt: 1
        }
      }
    }
  })
  // Folder row not yet in folderWorkspaces -> 0
  expect(select(store.getState())).toBe(0)
  // Folder row added to folderWorkspaces -> 1 without touching worktreesByRepo
  store.setState({ folderWorkspaces: [folderChild] })
  expect(select(store.getState())).toBe(1)
})

it('memoizes stamped rows per (row, stamp) so unaffected rows keep their identity', () => {
  const store = createTestStore()
  const rowA = makeWorktree({ id: 'repo-1::/a', repoId: 'repo-1', lastActivityAt: 1 })
  const rowB = makeWorktree({ id: 'repo-1::/b', repoId: 'repo-1', lastActivityAt: 1 })
  store.setState({ worktreesByRepo: { 'repo-1': [rowA, rowB] } })

  store.getState().bumpWorktreeActivity(rowA.id)
  const first = withWorkspaceActivityStamps([rowA, rowB], {
    worktreeActivityStamps: store.getState().worktreeActivityStamps,
    folderActivityStamps: NO_ACTIVITY_STAMPS
  })

  store.getState().bumpWorktreeActivity(rowB.id)
  const second = withWorkspaceActivityStamps([rowA, rowB], {
    worktreeActivityStamps: store.getState().worktreeActivityStamps,
    folderActivityStamps: NO_ACTIVITY_STAMPS
  })

  expect(second[0]).toBe(first[0])
  expect(second[1]).not.toBe(first[1])
  expect(second[1]!.lastActivityAt).toBeGreaterThan(rowB.lastActivityAt)
})

it('reports only dropped folders from mergeFetchedFolderWorkspaceCatalog', () => {
  const folder = (id: string, name: string): FolderWorkspace => ({
    id,
    projectGroupId: 'group-1',
    name,
    folderPath: `/folders/${id}`,
    executionHostId: 'local',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  })
  const kept = folder('f1', 'One')
  const dropped = folder('f2', 'Two')

  const renamed = mergeFetchedFolderWorkspaceCatalog(
    { hostId: 'local', folderWorkspaces: [folder('f1', 'Renamed'), dropped] },
    [kept, dropped],
    []
  )
  expect(renamed.removedFolderWorkspaces).toEqual([])

  const afterDrop = mergeFetchedFolderWorkspaceCatalog(
    { hostId: 'local', folderWorkspaces: [kept] },
    [kept, dropped],
    []
  )
  expect(afterDrop.removedFolderWorkspaces).toEqual([dropped])
})

it('retires only the removed copy stamp on a same-id host-twin delete', () => {
  const store = createTestStore()
  const id = 'repo-1::/work/twin'
  const localCopy = makeWorktree({ id, repoId: 'repo-1', hostId: 'local', lastActivityAt: 1 })
  const remoteCopy = makeWorktree({ id, repoId: 'repo-1', hostId: 'ssh:box', lastActivityAt: 1 })
  store.setState({ worktreesByRepo: { 'repo-1': [localCopy, remoteCopy] } })
  store.getState().bumpWorktreeActivity(id)

  const localKey = composeWorktreeHostIdentity('local', id)
  const remoteKey = composeWorktreeHostIdentity('ssh:box', id)
  expect(store.getState().worktreeActivityStamps.table.byKey.has(localKey)).toBe(true)
  expect(store.getState().worktreeActivityStamps.table.byKey.has(remoteKey)).toBe(true)

  dropConfirmedHostRow(store.setState, id, 'local', 'ssh:box')
  expect(store.getState().worktreeActivityStamps.table.byKey.has(localKey)).toBe(false)
  expect(store.getState().worktreeActivityStamps.table.byKey.has(remoteKey)).toBe(true)
})

it('preserves a surviving host stamp during a full purge with survivingWorktreeIds', () => {
  const store = createTestStore()
  const id = 'repo-1::/work/twin'
  const removedCopy = makeWorktree({
    id,
    repoId: 'repo-1',
    hostId: 'runtime:env-a',
    runtimeOwnerEnvironmentId: 'env-a',
    lastActivityAt: 1
  })
  const survivingCopy = makeWorktree({
    id,
    repoId: 'repo-1',
    hostId: 'runtime:env-b',
    runtimeOwnerEnvironmentId: 'env-b',
    lastActivityAt: 1
  })
  store.setState({ worktreesByRepo: { 'repo-1': [removedCopy, survivingCopy] } })
  store.getState().bumpWorktreeActivity(id)

  const patch = buildFullWorktreePurgeState(
    store.getState(),
    [{ id, hostId: 'runtime:env-a' }],
    undefined,
    new Set([id])
  )
  store.setState(patch)

  expect(
    store
      .getState()
      .worktreeActivityStamps.table.byKey.has(composeWorktreeHostIdentity('runtime:env-a', id))
  ).toBe(false)
  expect(
    store
      .getState()
      .worktreeActivityStamps.table.byKey.has(composeWorktreeHostIdentity('runtime:env-b', id))
  ).toBe(true)
})
