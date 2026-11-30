import { GitError } from './git-runner'

interface Operation {
  repositoryId: string
  controller: AbortController
  done: Promise<void>
}

/** One queue per common Git directory, shared by linked worktrees and windows. */
export class GitOperationCoordinator {
  private readonly queues = new Map<string, Operation[]>()
  private closed = false

  busy (commonDir: string): boolean {
    return (this.queues.get(commonDir)?.length ?? 0) > 0
  }

  cancel (repositoryId: string): void {
    for (const queue of this.queues.values()) {
      for (const operation of queue) {
        if (operation.repositoryId === repositoryId) {
          operation.controller.abort()
        }
      }
    }
  }

  async shutdown (): Promise<void> {
    this.closed = true
    const pending: Array<Promise<void>> = []
    for (const queue of this.queues.values()) {
      for (const operation of queue) {
        pending.push(operation.done)
        operation.controller.abort()
      }
    }
    await Promise.all(pending)
  }

  async run<T> (commonDir: string, repositoryId: string, task: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.closed) {
      throw new GitError('Git integration has been disabled.')
    }
    const queue = this.queues.get(commonDir) ?? []
    if (queue.length >= 10) {
      throw new GitError('Too many Git requests. Wait for the current operations to finish.')
    }
    const previous = queue[queue.length - 1]?.done
    let release = (): void => {}
    const done = new Promise<void>(resolve => {
      release = resolve
    })
    const operation = { repositoryId, controller: new AbortController(), done }
    const abort = (): void => operation.controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted === true) {
      abort()
    }
    queue.push(operation)
    this.queues.set(commonDir, queue)
    try {
      await previous
      if (operation.controller.signal.aborted) {
        throw new GitError('Git operation cancelled. Refresh repository state before retrying.')
      }
      return await task(operation.controller.signal)
    } finally {
      signal?.removeEventListener('abort', abort)
      queue.splice(queue.indexOf(operation), 1)
      if (queue.length === 0) {
        this.queues.delete(commonDir)
      }
      release()
    }
  }
}
