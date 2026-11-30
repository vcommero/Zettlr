import { EditorState, Transaction, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

/** readOnly alone does not stop programmatic edits (commands, paste, formatters). */
export function documentTransitionGuard (isFrozen: () => boolean): Extension[] {
  return [
    EditorState.readOnly.of(isFrozen()),
    EditorView.editable.of(!isFrozen()),
    EditorState.transactionFilter.of(transaction => isFrozen() && transaction.docChanged && transaction.annotation(Transaction.remote) !== true ? [] : transaction)
  ]
}
