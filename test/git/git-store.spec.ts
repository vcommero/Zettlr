import { strict as assert } from 'assert'
import { createPinia, setActivePinia } from 'pinia'
import { gitRequest, useGitStore } from '../../source/pinia/git'
import type { GitRequest, GitResult, GitSnapshot } from '../../source/types/common/git'

describe('Git renderer store', () => {
  const repository = { id: 'a'.repeat(64), root: '/notes', gitDir: '/notes/.git', commonDir: '/notes/.git' }
  const snapshot: GitSnapshot = {
    repository, remotes: [], unsavedFiles: [],
    status: { branch: 'main', head: null, upstream: null, ahead: 0, behind: 0, files: [], indexToken: 'b'.repeat(64) }
  }
  let original: PropertyDescriptor|undefined
  let requests: GitRequest[]
  let respond: (request: GitRequest) => Promise<GitResult<unknown>>

  beforeEach(() => {
    original = Object.getOwnPropertyDescriptor(globalThis, 'window')
    requests = []
    respond = async request => {
      switch (request.command) {
        case 'availability': return { ok: true, value: { available: true, executable: '/usr/bin/git', version: '2.56.1' } }
        case 'list': return { ok: true, value: [repository] }
        case 'status': return { ok: true, value: snapshot }
        default: return { ok: true, value: undefined }
      }
    }
    Object.defineProperty(globalThis, 'window', {
      configurable: true, writable: true,
      value: { ipc: { invoke: async (channel: string, request: GitRequest) => {
        assert.equal(channel, 'git-provider')
        requests.push(request)
        return await respond(request)
      } } }
    })
    setActivePinia(createPinia())
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', original ?? { configurable: true, writable: true, value: undefined })
  })

  it('does no work until explicitly refreshed', async () => {
    const store = useGitStore()
    assert.equal(requests.length, 0)
    await store.refresh()
    assert.equal(store.selectedId, repository.id)
    assert.equal(store.snapshot?.status.branch, 'main')
  })

  it('stops before repository requests when Git is unavailable', async () => {
    const store = useGitStore()
    respond = async () => ({ ok: true, value: { available: false, executable: '', reason: 'Install Git' } })
    await store.refresh()
    assert.deepEqual(requests.map(r => r.command), ['availability'])
    assert.equal(store.snapshot, undefined)
    assert.equal(store.busy, false)
  })

  it('retains commit drafts and failure diagnostics after mutation refresh', async () => {
    const store = useGitStore()
    await store.refresh()
    store.messages[repository.id] = 'Do not lose my message'
    const normal = respond
    respond = async request => request.command === 'commit' ? { ok: false, error: 'Signing failed' } : await normal(request)
    const result = await store.act({ command: 'commit', repositoryId: repository.id, message: store.messages[repository.id], indexToken: snapshot.status.indexToken })
    assert.equal(result, false)
    assert.equal(store.error, 'Signing failed')
    assert.equal(store.messages[repository.id], 'Do not lose my message')
    assert.equal(requests.at(-1)?.command, 'status')
    assert.equal(store.busy, false)
    await store.refresh() // A metadata notification must not erase the signing error.
    assert.equal(store.error, 'Signing failed')
    store.clearError()
    assert.equal(store.error, '')
  })

  it('propagates structured main-process errors', async () => {
    respond = async () => ({ ok: false, error: 'Repository is not enabled' })
    await assert.rejects(gitRequest({ command: 'status', repositoryId: repository.id }), /not enabled/)
  })
})
