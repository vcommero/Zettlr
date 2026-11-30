import { strict as assert } from 'assert'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { softwrapVisualIndent } from '../../source/common/modules/markdown-editor/plugins/visual-indent'

describe('Editor measurements across working-tree reloads', () => {
  it('ignores queued indentation coordinates from a replaced document', () => {
    const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame
    window.requestAnimationFrame = callback => window.setTimeout(() => callback(0), 1000)
    window.cancelAnimationFrame = id => window.clearTimeout(id)
    const view = new EditorView({ state: EditorState.create({ doc: 'initial', extensions: [softwrapVisualIndent] }) })
    const pending: Array<() => void> = []
    view.requestMeasure = request => {
      if (request !== undefined) { pending.push(() => { request.read(view) }) }
    }
    try {
      // Conflict markers and quoted text can schedule measurements far beyond
      // the length of the restored document after merge/rebase Abort.
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: `${'conflict text '.repeat(8)}\n> quoted conflict` } })
      const obsolete = pending.slice()
      assert.ok(obsolete.length > 0)
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'short' } })
      let calls = 0
      view.coordsAtPos = position => {
        calls++
        assert.ok(position <= view.state.doc.length, `Stale measurement at ${position}`)
        return null
      }
      for (const read of obsolete) { assert.doesNotThrow(read) }
      assert.equal(calls, 0, 'Stale measurements must not inspect the new document')
    } finally {
      view.destroy()
      window.requestAnimationFrame = request
      window.cancelAnimationFrame = cancel
    }
  })
})
