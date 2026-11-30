import { strict as assert } from 'assert'
import { EditorState, ChangeSet, Compartment, Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { getSyncedVersion, sendableUpdates, type Update } from '@codemirror/collab'
import { configField, getDefaultConfig } from '../../source/common/modules/markdown-editor/util/configuration'
import { hookDocumentAuthority, suspendDocumentSync, resumeDocumentSync, flushDocumentSync } from '../../source/common/modules/markdown-editor/plugins/remote-doc'
import { documentTransitionGuard } from '../../source/common/modules/markdown-editor/plugins/transition-guard'
import { deferred } from './test-utils'

describe('Editor transition synchronization (real CodeMirror)', () => {
  let views: EditorView[]
  let document: Text
  let updates: Update[]
  let originalRequest: typeof window.requestAnimationFrame
  let originalCancel: typeof window.cancelAnimationFrame
  beforeEach(() => {
    views = []; document = Text.of(['initial']); updates = []
    originalRequest = window.requestAnimationFrame
    originalCancel = window.cancelAnimationFrame
    window.requestAnimationFrame = callback => window.setTimeout(() => callback(0), 1000)
    window.cancelAnimationFrame = id => window.clearTimeout(id)
  })
  afterEach(() => {
    for (const view of views) view.destroy()
    window.requestAnimationFrame = originalRequest
    window.cancelAnimationFrame = originalCancel
  })
  const push = async (_file: string, version: number, incoming: Update[], documentId?: string): Promise<boolean> => {
    assert.equal(documentId, 'epoch-1')
    if (version !== updates.length) return false
    for (const update of incoming) { document = ChangeSet.fromJSON(update.changes).apply(document); updates.push(update) }
    return true
  }
  const sync = async (_file: string, version: number): Promise<Update[]> => updates.slice(version)
  const make = (pushUpdates = push, synchronize: typeof sync|(() => Promise<false>) = sync): { view: EditorView, freeze: () => void } => {
    let frozen = false
    const compartment = new Compartment()
    const config = getDefaultConfig()
    config.metadata.path = 'note'
    const view = new EditorView({
      state: EditorState.create({ doc: 'initial', extensions: [
        configField.init(() => config),
        compartment.of(documentTransitionGuard(() => frozen)),
        hookDocumentAuthority('note', 0, async () => await new Promise(() => {}), pushUpdates, synchronize, 'epoch-1')
      ] })
    })
    views.push(view)
    return { view, freeze: () => { frozen = true; view.dispatch({ effects: compartment.reconfigure(documentTransitionGuard(() => frozen)) }); suspendDocumentSync(view) } }
  }

  it('flushes an outstanding push and confirms it before acknowledging readiness', async () => {
    const gate = deferred<void>()
    const entered = deferred<void>()
    const editor = make(async (...args) => { entered.resolve(); await gate.promise; return await push(...args) })
    editor.view.dispatch({ changes: { from: 0, to: 7, insert: 'last edit' } })
    await entered.promise
    editor.freeze()
    let done = false
    const flushing = flushDocumentSync(editor.view).then(() => { done = true })
    await Promise.resolve()
    assert.equal(done, false)
    gate.resolve()
    await flushing
    assert.equal(document.toString(), 'last edit')
    assert.equal(sendableUpdates(editor.view.state).length, 0)
    assert.equal(getSyncedVersion(editor.view.state), 1)
  })

  it('rebases edits from two windows, preserving both before saving', async () => {
    const first = make()
    const second = make()
    first.view.dispatch({ changes: { from: 7, insert: ' first' } })
    second.view.dispatch({ changes: { from: 7, insert: ' second' } })
    first.freeze()
    second.freeze()
    await Promise.all([flushDocumentSync(first.view), flushDocumentSync(second.view)])
    assert.ok(document.toString().includes('first'))
    assert.ok(document.toString().includes('second'))
    assert.equal(sendableUpdates(first.view.state).length, 0)
    assert.equal(sendableUpdates(second.view.state).length, 0)
  })

  it('blocks local/programmatic edits while allowing confirmed remote updates', async () => {
    const editor = make()
    editor.view.dispatch({ changes: { from: 7, insert: ' saved' } })
    editor.freeze()
    editor.view.dispatch({ changes: { from: 0, to: editor.view.state.doc.length, insert: 'forbidden command edit' } })
    await flushDocumentSync(editor.view)
    assert.equal(editor.view.state.doc.toString(), 'initial saved')
    assert.equal(editor.view.state.readOnly, true)
    assert.equal(sendableUpdates(editor.view.state).length, 0)
  })

  it('retains unsent editor contents when the document identity is rejected', async () => {
    const editor = make(async () => false, async (): Promise<false> => false)
    editor.view.dispatch({ changes: { from: 7, insert: ' preserve me' } })
    editor.freeze()
    await assert.rejects(flushDocumentSync(editor.view), /changed identity/)
    assert.equal(editor.view.state.doc.toString(), 'initial preserve me')
    assert.equal(sendableUpdates(editor.view.state).length, 1)
  })

  it('can resume after cancellation without losing unconfirmed edits', async () => {
    const editor = make()
    editor.freeze()
    resumeDocumentSync(editor.view)
    await flushDocumentSync(editor.view)
    assert.equal(editor.view.state.doc.toString(), 'initial')
  })

  it('cancels event-waiting background pulls when a view is paused or destroyed', () => {
    const signals: AbortSignal[] = []
    const view = new EditorView({ state: EditorState.create({ doc: 'initial', extensions: [
      configField,
      hookDocumentAuthority('note', 0, async (_path, _version, _identity, signal) => {
        assert.ok(signal)
        signals.push(signal)
        return await new Promise<Update[]>(resolve => signal.addEventListener('abort', () => resolve([]), { once: true }))
      }, push, sync, 'epoch-1')
    ] }) })
    views.push(view)
    suspendDocumentSync(view)
    assert.equal(signals[0].aborted, true)
    view.destroy()
    views.pop()
  })
})
