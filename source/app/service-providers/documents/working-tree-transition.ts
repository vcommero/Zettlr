import { randomUUID } from 'crypto'

export type TransitionPhase = 'preparing'|'sealed'|'reconciling'

export interface WorkingTreeTransitionHost {
  suspend: () => void
  prepare: (id: string, signal: AbortSignal) => Promise<void>
  drain: () => Promise<void>
  saveOrCancel: () => Promise<boolean>
  reconcile: (id: string) => Promise<void>
  release: (id: string) => void
}

/** Global document-write barrier. A per-repository Git queue alone cannot protect editors. */
export class WorkingTreeTransition {
  phase: TransitionPhase|undefined
  private controller: AbortController|undefined
  private pending: Promise<unknown>|undefined

  async run<T> (host: WorkingTreeTransitionHost, operation: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.phase !== undefined) {throw new Error('Another working-tree operation is already coordinating the editors.')}
    const controller = new AbortController()
    this.controller = controller
    const abort = (): void => controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted === true) {abort()}
    const check = (): void => {
      if (controller.signal.aborted) {throw new Error('Working-tree operation cancelled.')}
    }
    const id = randomUUID()
    this.phase = 'preparing'
    let attempted = false
    const pending = (async () => {
      try {
        check()
        host.suspend()
        await host.prepare(id, controller.signal)
        check()
        // Seal synchronously after every client has flushed, before awaiting any I/O.
        this.phase = 'sealed'
        await host.drain()
        check()
        if (!await host.saveOrCancel()) {throw new Error('Working-tree operation cancelled; no Git operation was performed.')}
        check()
        attempted = true
        return await operation(controller.signal)
      } finally {
        try {
          if (attempted) {
            // Cancellation/failure is not rollback. Always read the actual disk state.
            this.phase = 'reconciling'
            await host.reconcile(id)
          }
        } finally {
          this.phase = undefined
          this.controller = undefined
          host.release(id)
        }
      }
    })()
    this.pending = pending
    try { return await pending } finally {
      signal?.removeEventListener('abort', abort)
      this.pending = undefined
    }
  }

  async shutdown (): Promise<void> {
    this.controller?.abort()
    await this.pending?.catch(() => {})
  }
}

/** Serialize saves for a file and expose an explicit drain for outstanding I/O. */
export class DocumentIOQueue {
  private readonly saves = new Map<string, Promise<unknown>>()
  private readonly pending = new Set<Promise<unknown>>()

  track<T> (task: () => Promise<T>): Promise<T> {
    const promise = task()
    this.pending.add(promise)
    void promise.finally(() => this.pending.delete(promise)).catch(() => {})
    return promise
  }

  save<T> (filePath: string, task: () => Promise<T>): Promise<T> {
    const previous = this.saves.get(filePath)
    const promise = this.track(async () => {
      await previous?.catch(() => {})
      return await task()
    })
    this.saves.set(filePath, promise)
    void promise.finally(() => {
      if (this.saves.get(filePath) === promise) {this.saves.delete(filePath)}
    }).catch(() => {})
    return promise
  }

  async drain (): Promise<void> {
    while (this.pending.size > 0) {
      const outcomes = await Promise.allSettled([...this.pending])
      const failed = outcomes.find(outcome => outcome.status === 'rejected')
      if (failed?.status === 'rejected') {throw failed.reason}
    }
  }
}
