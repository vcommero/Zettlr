import { editorTransitions } from '@common/modules/markdown-editor/transition-registry'
import type { DocumentTransitionMessage, DocumentTransitionAck } from '@dts/common/document-transition'

/** Install before Vue mounts, so all editors participate, including new/hidden tabs. */
export function installDocumentTransitionBridge (): void {
  window.ipc.on('document-transition', (_event, message: DocumentTransitionMessage) => {
    if (message.phase === 'release') {
      editorTransitions.release(message.id, message.paths)
      return
    }
    const action = message.phase === 'prepare'
      ? editorTransitions.prepare(message.id)
      : editorTransitions.reconcile(message.id, message.paths, message.removedPaths)
    const phase = message.phase
    void action.then(() => true, () => false).then(async ok => {
      await window.ipc.invoke('document-transition-ack', { id: message.id, phase, ok } satisfies DocumentTransitionAck)
    }).catch(err => console.error('Could not coordinate editor transition', err))
  })
}
