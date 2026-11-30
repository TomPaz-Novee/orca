import { assertWslNotLatchedAbsent } from '@orca/process-host/wsl-not-installed-latch'
import { classifyGitCommand } from '../../shared/git/commands/git-command-classification'
import { LazyWorkerThreadHost } from '../worker-threads/lazy-worker-thread-host'
import type { WorkerThreadFactory } from '../worker-threads/worker-thread-transport'
import type {
  WorkerThreadChildEvent,
  WorkerThreadChildRequest,
  WorkerThreadChildSpec,
  WorkerThreadProviderOwnerSpec
} from './worker-thread-child-process-protocol'
import {
  isWorkerChildStdinWriteError,
  toWorkerChildError,
  WorkerThreadChildProcess
} from './worker-thread-child-stdin'
import {
  createHostedChildProcessWorker,
  createInProcessChildProcessWorker,
  WorkerThreadEnvSync,
  type ChildProcessWorkerSpawner
} from './worker-thread-child-env-sync'

export { isWorkerChildStdinWriteError, WorkerThreadChildProcess }
export type { ChildProcessWorkerSpawner }
export type { WorkerChildEnvPreset } from './worker-thread-child-process-protocol'

// #27362: Windows code-integrity hashing can block CreateProcessW for seconds on the calling loop. Spawn in a worker and fail closed if unavailable (#11161).

// Amortize worker startup across nearby probes without holding an idle isolate for minutes.
export const IDLE_TEARDOWN_MS = 45_000

const HOSTED_BREAKER_INITIAL_COOLDOWN_MS = 5_000
const HOSTED_BREAKER_MAX_COOLDOWN_MS = 60_000

/** Error code for a child whose worker died: its pipes closed with the worker, but no close event will arrive. */
export const WORKER_CHILD_ABANDONED_CODE = 'ERR_ORCA_WORKER_CHILD_ABANDONED'

export function isAbandonedWorkerChildError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    ? error.code === WORKER_CHILD_ABANDONED_CODE
    : false
}

export type WorkerHostBreakerOptions = {
  initialCooldownMs: number
  maxCooldownMs: number
  now?: () => number
}

export type WorkerRouteSpec = {
  program: string
  args?: readonly string[]
  terminationBarrier?: unknown
}

function normalizedBinaryName(program: string): string {
  const leaf = program.replace(/\\/g, '/').split('/').at(-1)?.toLowerCase() ?? ''
  return leaf.replace(/\.exe$/i, '')
}

/** Explicit read-only Git allowlist for the utility-process host; mutations and hook-bearing commands stay in-process. */
export function usesReadOnlyGitHost(spec: WorkerRouteSpec): boolean {
  if (spec.terminationBarrier) {
    return false
  }
  if (normalizedBinaryName(spec.program) !== 'git') {
    return false
  }
  return classifyGitCommand(spec.args ?? []) === 'read'
}

export class WorkerThreadChildProcessHost {
  private readonly host: LazyWorkerThreadHost<WorkerThreadChildEvent>
  private readonly children = new Map<number, WorkerThreadChildProcess>()
  private readonly envSync = new WorkerThreadEnvSync()
  private readonly providerOwners = new Map<
    number,
    { resolve: (result: { pid: number }) => void; reject: (error: Error) => void }
  >()
  // Detached provider owners whose uv_process_t lives on this worker; keep the worker alive until they exit so they are reaped.
  private readonly liveProviderOwners = new Set<number>()
  private readonly breaker?: WorkerHostBreakerOptions
  private readonly now: () => number
  private nextId = 1
  private workerAnswered = false
  private workerError: string | null = null
  // A worker without a breaker that dies before answering is broken here (e.g. an unloadable chunk); stop offering it.
  private failedToStart = false
  private breakerOpenUntil = 0
  private breakerDelayMs = 0
  // Settles true on the current worker's 'ready', false if it exits first.
  private ready: { promise: Promise<boolean>; settle: (ready: boolean) => void } | null = null

  constructor(factory: WorkerThreadFactory, options?: { breaker?: WorkerHostBreakerOptions }) {
    this.breaker = options?.breaker
    this.now = options?.breaker?.now ?? Date.now
    this.host = new LazyWorkerThreadHost<WorkerThreadChildEvent>({
      factory,
      idleTeardownMs: IDLE_TEARDOWN_MS,
      onMessage: (event) => this.route(event),
      // A worker error can arrive ahead of messages it already posted; its exit comes after them, so decide there.
      onError: (error) => {
        this.workerError ??= error.message
      },
      onExit: (code) =>
        this.abandonAll(
          this.workerError === null
            ? `Child process worker exited with code ${code}`
            : `Child process worker failed: ${this.workerError}`
        ),
      isIdle: () =>
        this.children.size === 0 &&
        this.providerOwners.size === 0 &&
        this.liveProviderOwners.size === 0,
      onUnavailable: (error) =>
        console.warn(
          `[worker-thread-child-process] worker unavailable. ${error instanceof Error ? error.message : String(error)}`
        )
    })
  }

  isBreakerOpen(): boolean {
    return this.breaker !== undefined && this.now() < this.breakerOpenUntil
  }

  /** Starts or reuses the worker; false while it cannot run, including during an idle retirement, open breaker, or after it failed to start. */
  available(): boolean {
    return this.ensureWorker()
  }

  /** True once the worker has loaded its entry; false if it can't start or dies first. */
  whenReady(): Promise<boolean> {
    return this.ensureWorker() && this.ready ? this.ready.promise : Promise.resolve(false)
  }

  /** Starts a cold worker without waiting; its first message is 'ready', so having answered means loaded. */
  isReady(): boolean {
    return this.ensureWorker() && this.workerAnswered
  }

  dispose(): void {
    this.ready?.settle(false)
    this.ready = null
    this.workerAnswered = false
    this.workerError = null
    this.host.destroy()
  }

  private tripBreaker(): void {
    if (!this.breaker) {
      return
    }
    this.breakerDelayMs =
      this.breakerDelayMs === 0
        ? this.breaker.initialCooldownMs
        : Math.min(this.breakerDelayMs * 2, this.breaker.maxCooldownMs)
    this.breakerOpenUntil = this.now() + this.breakerDelayMs
  }

  private ensureWorker(): boolean {
    if (this.failedToStart || this.isBreakerOpen()) {
      return false
    }
    if (!this.host.current) {
      // A fresh worker (first use, after idle teardown, or after breaker recovery) has not proven it starts yet.
      this.workerAnswered = false
      this.workerError = null
      this.envSync.resetForFreshWorker()
      this.ready?.settle(false)
      const ready = Promise.withResolvers<boolean>()
      this.ready = { promise: ready.promise, settle: ready.resolve }
    }
    const worker = this.host.ensure()
    if (worker === null) {
      this.ready?.settle(false)
      this.tripBreaker()
      return false
    }
    return true
  }

  spawn(spec: WorkerThreadChildSpec): WorkerThreadChildProcess {
    const id = this.nextId++
    const child = new WorkerThreadChildProcess(id, (request) => this.post(request))
    if (this.ensureWorker()) {
      this.host.clearIdleTimer()
      if (spec.env === undefined) {
        this.envSync.syncEnvIfNeeded(this.host.current)
      }
      this.children.set(id, child)
      if (this.post({ type: 'spawn', id, spec })) {
        return child
      }
      this.forget(id)
      this.tripBreaker()
    }
    // Deferred like Node's own spawn errors, so the caller can attach listeners first.
    process.nextTick(() =>
      child.receive({
        type: 'spawn-error',
        id,
        error: { message: 'Child process worker is unavailable' }
      })
    )
    return child
  }

  spawnProviderOwner(spec: WorkerThreadProviderOwnerSpec): Promise<{ pid: number }> {
    const id = this.nextId++
    if (!this.ensureWorker()) {
      return Promise.reject(new Error('Child process worker is unavailable'))
    }
    this.host.clearIdleTimer()
    return new Promise<{ pid: number }>((resolve, reject) => {
      this.providerOwners.set(id, { resolve, reject })
      const worker = this.host.current
      try {
        if (!worker) {
          throw new Error('Child process worker is unavailable')
        }
        worker.postMessage({ type: 'spawn-provider-owner', id, spec })
      } catch (error) {
        this.providerOwners.delete(id)
        this.scheduleIdleIfEmpty()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private scheduleIdleIfEmpty(): void {
    if (
      this.children.size === 0 &&
      this.providerOwners.size === 0 &&
      this.liveProviderOwners.size === 0
    ) {
      this.host.scheduleIdleTeardown()
    }
  }

  private post(request: Exclude<WorkerThreadChildRequest, { type: 'sync-env' }>): boolean {
    const worker = this.host.current
    if (!worker || !this.children.has(request.id)) {
      return false
    }
    try {
      worker.postMessage(request)
      return true
    } catch {
      return false
    }
  }

  private route(event: WorkerThreadChildEvent): void {
    this.workerAnswered = true
    if (event.type === 'ready') {
      this.breakerDelayMs = 0
      this.breakerOpenUntil = 0
      this.ready?.settle(true)
      // Every launch that started this worker may have been cancelled while it loaded.
      this.scheduleIdleIfEmpty()
      return
    }
    if (event.type === 'provider-owner-exit') {
      this.liveProviderOwners.delete(event.id)
      this.scheduleIdleIfEmpty()
      return
    }
    if (event.type === 'provider-owner-spawned' || event.type === 'provider-owner-error') {
      const pending = this.providerOwners.get(event.id)
      this.providerOwners.delete(event.id)
      if (event.type === 'provider-owner-spawned') {
        this.liveProviderOwners.add(event.id)
      }
      this.scheduleIdleIfEmpty()
      if (pending) {
        if (event.type === 'provider-owner-spawned') {
          pending.resolve({ pid: event.pid })
        } else {
          pending.reject(toWorkerChildError(event.error))
        }
      }
      return
    }
    const child = this.children.get(event.id)
    if (!child) {
      return
    }
    child.receive(event)
    if (event.type === 'close' && event.retained) {
      this.post({ type: 'release', id: event.id })
    }
    if (
      event.type === 'spawn-error' ||
      (child.closed &&
        (!child.ownedGroupStopping || child.ownedGroupTerminated || child.ownedGroupStopUnverified))
    ) {
      this.forget(event.id)
    }
  }

  private forget(id: number): void {
    this.children.delete(id)
    this.scheduleIdleIfEmpty()
  }

  // Worker death closes stdin for graceful stop but proves no child exit; omit close so drain windows/home locks still expire normally.
  private abandonAll(message: string): void {
    this.ready?.settle(false)
    if (this.breaker) {
      this.tripBreaker()
    } else if (!this.workerAnswered && !this.failedToStart) {
      this.failedToStart = true
      console.warn(`[worker-thread-child-process] worker died before answering. ${message}`)
    }
    this.workerAnswered = false
    this.workerError = null
    const abandoned = [...this.children.values()]
    this.children.clear()
    const abandonedOwners = [...this.providerOwners.values()]
    this.providerOwners.clear()
    this.liveProviderOwners.clear()
    this.host.destroy()
    for (const owner of abandonedOwners) {
      owner.reject(Object.assign(new Error(message), { code: WORKER_CHILD_ABANDONED_CODE }))
    }
    // The worker posts a pid in the turn it creates the process and its messages arrive before 'exit',
    // so a child without one was never created (queued, or the worker was not ready): it fails to start.
    for (const child of abandoned) {
      child.receive({
        type: child.pid === undefined ? 'spawn-error' : 'error',
        id: child.id,
        error: { message, code: WORKER_CHILD_ABANDONED_CODE }
      })
    }
  }
}

/** Routes allowlisted read-only Git commands to a breaker-protected utility host, falling back in-process when tripped. */
export class ChildProcessHostRouter {
  constructor(
    private readonly inProcess: WorkerThreadChildProcessHost,
    private hosted: WorkerThreadChildProcessHost | null = null
  ) {}

  setHosted(hosted: WorkerThreadChildProcessHost | null): void {
    this.hosted?.dispose()
    this.hosted = hosted
  }

  private wantsHosted(spec?: WorkerRouteSpec): boolean {
    return Boolean(this.hosted && spec && usesReadOnlyGitHost(spec) && !this.hosted.isBreakerOpen())
  }

  available(spec?: WorkerRouteSpec): boolean {
    if (this.wantsHosted(spec)) {
      return this.hosted!.available() || this.inProcess.available()
    }
    return this.inProcess.available()
  }

  isReady(spec?: WorkerRouteSpec): boolean {
    if (this.wantsHosted(spec)) {
      if (this.hosted!.isReady()) {
        return true
      }
      if (this.hosted!.isBreakerOpen()) {
        return this.inProcess.isReady()
      }
      return false
    }
    return this.inProcess.isReady()
  }

  async whenReady(spec?: WorkerRouteSpec): Promise<boolean> {
    if (this.wantsHosted(spec)) {
      const ready = await this.hosted!.whenReady()
      if (ready) {
        return true
      }
      return this.inProcess.whenReady()
    }
    return this.inProcess.whenReady()
  }

  spawn(spec: WorkerThreadChildSpec): WorkerThreadChildProcess {
    if (this.wantsHosted(spec) && this.hosted!.available()) {
      return this.hosted!.spawn(spec)
    }
    return this.inProcess.spawn(spec)
  }

  spawnProviderOwner(spec: WorkerThreadProviderOwnerSpec): Promise<{ pid: number }> {
    return this.inProcess.spawnProviderOwner(spec)
  }
}

let sharedRouter: ChildProcessHostRouter | null = null
let hostedSpawner: ChildProcessWorkerSpawner | null = null

function createHostedHost(spawner: ChildProcessWorkerSpawner): WorkerThreadChildProcessHost {
  return new WorkerThreadChildProcessHost(
    () => createHostedChildProcessWorker(__dirname, spawner),
    {
      breaker: {
        initialCooldownMs: HOSTED_BREAKER_INITIAL_COOLDOWN_MS,
        maxCooldownMs: HOSTED_BREAKER_MAX_COOLDOWN_MS
      }
    }
  )
}

const router = (): ChildProcessHostRouter =>
  (sharedRouter ??= new ChildProcessHostRouter(
    new WorkerThreadChildProcessHost(() => createInProcessChildProcessWorker(__dirname)),
    hostedSpawner ? createHostedHost(hostedSpawner) : null
  ))

export function setChildProcessWorkerSpawner(spawner: ChildProcessWorkerSpawner | null): void {
  hostedSpawner = spawner
  if (sharedRouter) {
    sharedRouter.setHosted(spawner ? createHostedHost(spawner) : null)
  }
}

const workerDisabled = (): boolean => process.env.ORCA_CHILD_PROCESS_WORKER_DISABLED === '1'

export function spawnProcessOnWorkerThread(spec: WorkerThreadChildSpec): WorkerThreadChildProcess {
  // The worker has its own module state, so only main knows WSL was proven absent.
  assertWslNotLatchedAbsent(spec.program)
  return router().spawn(spec)
}

/** Resolves true once a spawn would reach a worker that loaded its entry; false means spawn locally. */
export function whenSpawnWorkerReady(spec?: WorkerRouteSpec): Promise<boolean> {
  return workerDisabled() ? Promise.resolve(false) : router().whenReady(spec)
}

/** Never waits: false while the worker boots (the boot starts), so the caller spawns locally meanwhile. */
export function spawnWorkerReadyNow(spec?: WorkerRouteSpec): boolean {
  return !workerDisabled() && router().isReady(spec)
}

export function spawnProviderOwnerOnWorkerThread(
  spec: WorkerThreadProviderOwnerSpec
): Promise<{ pid: number }> {
  return router().spawnProviderOwner(spec)
}

/** True when a spawn now would reach a live worker; callers that must not fail can spawn locally instead. */
export function canSpawnOnWorkerThread(spec?: WorkerRouteSpec): boolean {
  return router().available(spec)
}
