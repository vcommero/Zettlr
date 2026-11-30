import { strict as assert } from 'assert'
import type { DocumentAuthorityAPI } from '../../source/common/modules/markdown-editor'
import type { Update } from '@codemirror/collab'
import { DP_EVENTS } from '../../source/types/common/documents'

type Listener = (event: unknown, payload: { event: DP_EVENTS, context?: { filePath?: string } }) => void

describe('Document IPC synchronization', () => {
  let api: DocumentAuthorityAPI
  let original: typeof window.ipc
  let listeners: Set<Listener>
  let respond: () => Promise<Update[]|false>

  before(async () => {
    original = window.ipc
    window.ipc = {
      on: (_channel: string, listener: Listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      invoke: async () => await respond()
    } as unknown as typeof window.ipc
    api = (await import('../../source/common/modules/markdown-editor/util/ipc-api')).documentAuthorityIPCAPI
  })
  beforeEach(() => { listeners = new Set(); respond = async () => [] })
  after(() => { window.ipc = original })

  it('retrieves updates already accepted while background sync was paused', async () => {
    const update = { clientID: 'other', changes: [] } as unknown as Update
    respond = async () => {
      assert.equal(listeners.size, 1) // Subscribe before querying; no event gap.
      return [update]
    }
    assert.deepEqual(await api.pullUpdates('note', 0, 'epoch'), [update])
    assert.equal(listeners.size, 0)
  })

  it('keeps listening after an empty query and receives the next matching event', async () => {
    let done = false
    const pending = api.pullUpdates('note', 0, 'epoch').then(value => { done = true; return value })
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(done, false)
    respond = async () => false
    for (const listener of listeners) listener(undefined, { event: DP_EVENTS.CHANGE_FILE_STATUS, context: { filePath: 'note' } })
    assert.equal(await pending, false)
    assert.equal(listeners.size, 0)
  })

  it('removes event listeners on cancellation and IPC rejection', async () => {
    const controller = new AbortController()
    const pending = api.pullUpdates('note', 0, 'epoch', controller.signal)
    controller.abort()
    assert.deepEqual(await pending, [])
    assert.equal(listeners.size, 0)
    respond = async () => { throw new Error('IPC unavailable') }
    await assert.rejects(api.pullUpdates('note', 0, 'epoch'), /IPC unavailable/)
    assert.equal(listeners.size, 0)
  })
})
