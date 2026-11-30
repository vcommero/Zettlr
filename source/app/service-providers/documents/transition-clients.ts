import type { DocumentTransitionAck, DocumentTransitionMessage } from '@dts/common/document-transition'

export interface TransitionClient {
  id: number
  send: (message: DocumentTransitionMessage) => void
}

/** Every window must acknowledge; missing/crashed/unresponsive clients fail closed. */
export class TransitionClients {
  private pending: {
    id: string
    phase: 'prepare'|'reconcile'
    waiting: Set<number>
    resolve: () => void
    reject: (error: Error) => void
  }|undefined

  async request (clients: TransitionClient[], message: DocumentTransitionMessage & { phase: 'prepare'|'reconcile' }, signal?: AbortSignal, timeoutMs = 15000): Promise<void> {
    if (this.pending !== undefined) {throw new Error('Another editor acknowledgement is pending.')}
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error): void => {
        clearTimeout(timeout)
        signal?.removeEventListener('abort', abort)
        this.pending = undefined
        if (error === undefined) {resolve()} else {reject(error)}
      }
      const abort = (): void => finish(new Error('Editor coordination was cancelled.'))
      const timeout = setTimeout(() => finish(new Error('An editor window did not respond. No working-tree operation can start until every window is ready.')), timeoutMs)
      this.pending = { id: message.id, phase: message.phase, waiting: new Set(clients.map(client => client.id)), resolve: () => finish(), reject: finish }
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted === true) { abort(); return }
      if (clients.length === 0) { finish(); return }
      try {
        for (const client of clients) {client.send(message)}
      } catch { finish(new Error('An editor window closed during coordination.')) }
    })
  }

  acknowledge (sender: number, message: DocumentTransitionAck): boolean {
    const pending = this.pending
    if (pending === undefined || message.id !== pending.id || message.phase !== pending.phase || !pending.waiting.has(sender)) {return false}
    if (!message.ok) {pending.reject(new Error('An editor could not safely synchronize or reload. The working-tree operation has stopped.'))} else {
      pending.waiting.delete(sender)
      if (pending.waiting.size === 0) {pending.resolve()}
    }
    return true
  }
}
