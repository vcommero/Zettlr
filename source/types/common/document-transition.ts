/** Main-process-issued commands only; acknowledgements cannot authorize an operation. */
export interface DocumentTransitionMessage {
  id: string
  phase: 'prepare'|'reconcile'|'release'
  paths: string[]
  removedPaths?: string[]
}

export interface DocumentTransitionAck {
  id: string
  phase: 'prepare'|'reconcile'
  ok: boolean
}
