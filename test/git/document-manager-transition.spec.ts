import { strict as assert } from 'assert'
import { EventEmitter } from 'events'
import { promises as fs } from 'fs'
import path from 'path'
import { ChangeSet } from '@codemirror/state'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { AppServiceContainer } from '../../source/app/app-service-container'
import DocumentManager from '../../source/app/service-providers/documents/document-manager'
import type { DocumentManagerRuntime } from '../../source/app/service-providers/documents/document-runtime'
import type { DocumentTransitionMessage } from '../../source/types/common/document-transition'
import { deferred } from './test-utils'
import { GitRunner, findGitExecutable, gitEnvironment } from '../../source/app/service-providers/git/git-runner'
import { RepositoryService } from '../../source/app/service-providers/git/repository-service'

describe('Document manager working-tree integration', function () {
  this.timeout(10000)
  let temp: string
  let root: string
  let note: string
  let manager: DocumentManager
  let handlers: Map<string, (event: IpcMainInvokeEvent, payload: unknown) => unknown>
  let runtime: DocumentManagerRuntime
  let config: { editor: { autoSave: 'off'|'delayed'|'immediately' }, appLang: string }
  let saveChoice: number
  let writeAction: ((filePath: string, contents: string) => Promise<void>)|undefined
  let messages: Array<{ client: number, message: DocumentTransitionMessage }>
  let windows: Array<{ webContents: { id: number, mainFrame: object, send: (channel: string, message: DocumentTransitionMessage) => void }, isDestroyed: () => boolean }>
  let onMessage: ((client: number, message: DocumentTransitionMessage) => Promise<void>)|undefined
  let reloads: string[]
  let writeCount: number
  let appEvents: EventEmitter
  const event = (id = 1): IpcMainInvokeEvent => ({ sender: windows[id - 1].webContents, senderFrame: windows[id - 1].webContents.mainFrame } as unknown as IpcMainInvokeEvent)
  const invoke = async <T>(channel: string, payload: unknown, sender = event()): Promise<T> => await handlers.get(channel)!(sender, payload) as T
  const acknowledge = async (id: number, message: DocumentTransitionMessage): Promise<void> => {
    if (message.phase !== 'release') await invoke('document-transition-ack', { id: message.id, phase: message.phase, ok: true }, event(id))
  }
  const push = async (file: string, documentId: string, version: number, before: string, after: string): Promise<boolean> => {
    const changes = ChangeSet.of({ from: 0, to: before.length, insert: after }, before.length).toJSON()
    return await invoke('documents-authority', { command: 'push-updates', payload: { filePath: file, documentId, version, updates: [{ clientID: 'test-editor', changes }] } })
  }

  beforeEach(async () => {
    temp = await fs.mkdtemp(path.resolve('.yarn/document-barrier-test-'))
    root = path.join(temp, 'repository')
    await fs.mkdir(root)
    note = path.join(root, 'note.json')
    await fs.writeFile(note, 'initial')
    config = { editor: { autoSave: 'off' }, appLang: 'en_US' }
    handlers = new Map()
    saveChoice = 1
    writeAction = undefined
    onMessage = undefined
    messages = []
    reloads = []
    writeCount = 0
    appEvents = new EventEmitter()
    windows = [1, 2].map(id => ({
      isDestroyed: () => false,
      webContents: {
        id, mainFrame: {},
        send: (channel, message) => {
          assert.equal(channel, 'document-transition')
          messages.push({ client: id, message })
          void (async () => {
            if (onMessage !== undefined) await onMessage(id, message)
            else {
              if (message.phase === 'reconcile') {
                for (const file of message.paths) { await manager.getDocument(file); reloads.push(file) }
              }
              await acknowledge(id, message)
            }
          })().catch(err => assert.fail(String(err)))
        }
      }
    }))
    const watcher = Object.assign(new EventEmitter(), { getWatched: () => [], watch: () => {}, unwatch: () => {}, shutdown: async () => {} })
    const descriptor = async (filePath: string): Promise<unknown> => ({
      type: 'code', path: filePath, name: path.basename(filePath), dir: path.dirname(filePath),
      modtime: (await fs.stat(filePath)).mtimeMs, creationtime: 0, size: 0
    })
    const container = {
      fsal: {
        getWatchdog: () => watcher,
        getDescriptorForAnySupportedFile: descriptor,
        getDescriptorFor: descriptor,
        loadAnySupportedFile: async (filePath: string) => await fs.readFile(filePath, 'utf8'),
        writeTextFile: async (filePath: string, content: string) => {
          writeCount++
          if (writeAction !== undefined) await writeAction(filePath, content)
          else await fs.writeFile(filePath, content)
        }
      },
      windows: { getMainWindowKey: (win: BrowserWindow) => String(win.webContents.id) },
      config: { get: () => config },
      commands: { drainPending: async () => {} },
      log: { error: () => {}, info: () => {}, warning: () => {}, verbose: () => {} },
      citeproc: { synchronizeDatabases: async () => {} }
    } as unknown as AppServiceContainer
    runtime = {
      app: Object.assign(appEvents, { getPath: () => temp, quit: () => {} }) as unknown as DocumentManagerRuntime['app'],
      ipc: {
        handle: (name, handler) => { handlers.set(name, handler) },
        removeHandler: name => { handlers.delete(name) }
      },
      dialog: {
        showMessageBox: async () => ({ response: saveChoice, checkboxChecked: false }),
        showErrorBox: () => {}
      },
      windows: {
        fromWebContents: contents => windows.find(win => win.webContents.id === contents.id) as unknown as BrowserWindow,
        getAllWindows: () => windows as unknown as BrowserWindow[]
      },
      trans: text => text,
      broadcast: () => {},
      openPath: async () => ''
    }
    manager = new DocumentManager(container, runtime)
  })

  afterEach(async () => { await manager.shutdown(); await fs.rm(temp, { recursive: true, force: true }) })

  it('does not mark a buffer clean before an outstanding save reaches disk', async () => {
    const doc = await manager.getDocument(note)
    await push(note, doc.documentId, 0, 'initial', 'edited')
    const entered = deferred<void>()
    const gate = deferred<void>()
    writeAction = async (file, content) => { entered.resolve(); await gate.promise; await fs.writeFile(file, content) }
    const saving = manager.saveFile(note)
    await entered.promise
    assert.equal(manager.isModified(note), true)
    assert.equal(await fs.readFile(note, 'utf8'), 'initial')
    gate.resolve()
    await saving
    assert.equal(manager.isModified(note), false)
    assert.equal(await fs.readFile(note, 'utf8'), 'edited')
  })

  it('keeps edits dirty after failed saves and preserves edits arriving during a write', async () => {
    const doc = await manager.getDocument(note)
    await push(note, doc.documentId, 0, 'initial', 'first')
    writeAction = async () => { throw new Error('disk full') }
    await assert.rejects(manager.saveFile(note), /disk full/)
    assert.equal(manager.isModified(note), true)
    const entered = deferred<void>()
    const gate = deferred<void>()
    writeAction = async (file, content) => { entered.resolve(); await gate.promise; await fs.writeFile(file, content) }
    const saving = manager.saveFile(note)
    await entered.promise
    await push(note, doc.documentId, 1, 'first', 'second')
    gate.resolve()
    await saving
    assert.equal(await fs.readFile(note, 'utf8'), 'first')
    assert.equal(manager.isModified(note), true)
    writeAction = undefined
    await manager.saveFile(note)
    assert.equal(await fs.readFile(note, 'utf8'), 'second')
  })

  it('waits for every window flush and pending save, then seals stale writes', async () => {
    const doc = await manager.getDocument(note)
    const gate = deferred<void>()
    const entered = deferred<void>()
    onMessage = async (client, message) => {
      if (message.phase === 'prepare' && client === 2) {
        entered.resolve()
        await gate.promise
        assert.equal(await push(note, doc.documentId, 0, 'initial', 'last renderer edit'), true)
      }
      await acknowledge(client, message)
    }
    let ran = false
    const operation = manager.withWorkingTreeTransition(root, async () => {
      ran = true
      assert.equal(await fs.readFile(note, 'utf8'), 'last renderer edit')
      assert.equal(await push(note, doc.documentId, 1, 'last renderer edit', 'must not overwrite'), false)
      await assert.rejects(manager.saveFile(note), /paused/)
      await assert.rejects(manager.getDocument(note), /locked/)
      await fs.writeFile(note, 'checked out')
    })
    await entered.promise
    assert.equal(ran, false)
    gate.resolve()
    await operation
    assert.equal(ran, true)
    assert.equal((await manager.getDocument(note)).content, 'checked out')
    assert.equal(manager.workingTreeTransitionActive, false)
    assert.equal(messages.filter(item => item.message.phase === 'release').length, 2)
  })

  it('cancels before touching the working tree when the user declines saving', async () => {
    const doc = await manager.getDocument(note)
    await push(note, doc.documentId, 0, 'initial', 'unsaved')
    saveChoice = 0
    await assert.rejects(manager.withWorkingTreeTransition(root, async () => { assert.fail('must not run') }), /cancelled/)
    assert.equal((await manager.getDocument(note)).content, 'unsaved')
    assert.equal(await fs.readFile(note, 'utf8'), 'initial')
    assert.equal(manager.isModified(note), true)
  })

  it('waits for an already-started disk write before allowing Git to change files', async () => {
    const doc = await manager.getDocument(note)
    await push(note, doc.documentId, 0, 'initial', 'saved first')
    const entered = deferred<void>()
    const gate = deferred<void>()
    writeAction = async (file, content) => { entered.resolve(); await gate.promise; await fs.writeFile(file, content) }
    const saving = manager.saveFile(note)
    await entered.promise
    let ran = false
    const operation = manager.withWorkingTreeTransition(root, async () => {
      ran = true
      assert.equal(await fs.readFile(note, 'utf8'), 'saved first')
      await fs.writeFile(note, 'checkout wins')
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(ran, false)
    gate.resolve()
    await saving
    await operation
    assert.equal(await fs.readFile(note, 'utf8'), 'checkout wins')
  })

  it('cancels delayed autosave before the transition and never writes old content afterward', async () => {
    config.editor.autoSave = 'immediately'
    const doc = await manager.getDocument(note)
    await push(note, doc.documentId, 0, 'initial', 'old buffer')
    await manager.withWorkingTreeTransition(root, async () => { await fs.writeFile(note, 'new branch') })
    await new Promise(resolve => setTimeout(resolve, 550))
    assert.equal(writeCount, 1) // Explicit Save and Continue only.
    assert.equal(await fs.readFile(note, 'utf8'), 'new branch')
  })

  it('reloads actual state even after a partial failure and rejects old buffer identities', async () => {
    const old = await manager.getDocument(note)
    await assert.rejects(manager.withWorkingTreeTransition(root, async () => {
      await fs.writeFile(note, 'partial merge')
      throw new Error('merge failed')
    }), /merge failed/)
    const current = await manager.getDocument(note)
    assert.equal(current.content, 'partial merge')
    assert.notEqual(current.documentId, old.documentId)
    // Old and new versions are both zero. The identity fence must reject the old editor.
    assert.equal(current.startVersion, 0)
    assert.equal(await push(note, old.documentId, 0, 'initial', 'stale'), false)
    assert.equal(await fs.readFile(note, 'utf8'), 'partial merge')
    assert.equal(reloads.length, 2)
  })

  it('does not save or reload dirty buffers outside the repository', async () => {
    const outside = path.join(temp, 'outside.json')
    await fs.writeFile(outside, 'outside')
    const doc = await manager.getDocument(outside)
    await push(outside, doc.documentId, 0, 'outside', 'outside unsaved')
    await manager.getDocument(note)
    await manager.withWorkingTreeTransition(root, async () => { await fs.writeFile(note, 'new') })
    assert.equal((await manager.getDocument(outside)).content, 'outside unsaved')
    assert.equal(await fs.readFile(outside, 'utf8'), 'outside')
    assert.equal(manager.isModified(outside), true)
    assert.equal(writeCount, 0)
  })

  it('does not reload deleted files from stale editor text', async () => {
    const doc = await manager.getDocument(note)
    await manager.withWorkingTreeTransition(root, async () => { await fs.unlink(note) })
    assert.deepEqual(reloads, [])
    assert.ok(messages.filter(item => item.message.phase === 'reconcile').every(item => item.message.removedPaths?.includes(note)))
    assert.equal(await manager.saveFile(note), false)
    assert.equal(await push(note, doc.documentId, 0, 'initial', 'recreate'), false)
    await assert.rejects(fs.access(note))
  })

  it('coordinates a real Git checkout and reloads despite unchanged timestamps', async () => {
    const configFile = path.join(temp, 'isolated-gitconfig')
    await fs.writeFile(configFile, '')
    const runner = new GitRunner(await findGitExecutable(), {
      ...gitEnvironment(), HOME: temp, XDG_CONFIG_HOME: temp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: configFile
    })
    const git = async (...args: string[]): Promise<void> => { await runner.run(args, { cwd: root }) }
    await git('init', '--initial-branch=main')
    await git('config', 'user.name', 'Test Author')
    await git('config', 'user.email', 'author@example.invalid')
    await git('config', 'commit.gpgSign', 'false')
    await git('add', '--', 'note.json')
    await git('commit', '-m', 'initial')
    await git('checkout', '-b', 'other')
    await fs.writeFile(note, 'other branch')
    await git('add', '--', 'note.json')
    await git('commit', '-m', 'other')
    await git('checkout', 'main')
    const old = await manager.getDocument(note)
    const timestamp = (await fs.stat(note)).mtime
    const repositories = new RepositoryService(runner)
    try {
      const repository = await repositories.discover(root)
      repositories.register(repository)
      const branch = (await repositories.branches(repository.id)).find(branch => branch.name === 'other')!
      const token = (await repositories.status(repository.id)).indexToken
      await repositories.switchBranch(repository.id, branch.ref, branch.oid, token, undefined, async (_repository, operation, signal) => {
        await manager.withWorkingTreeTransition(root, async signal => {
          await operation(signal)
          await fs.utimes(note, timestamp, timestamp)
        }, signal)
      })
    } finally {await repositories.shutdown()}
    assert.equal((await manager.getDocument(note)).content, 'other branch')
    assert.equal(await push(note, old.documentId, 0, 'initial', 'stale overwrite'), false)
    assert.equal(await fs.readFile(note, 'utf8'), 'other branch')
  })

  it('fails closed rather than overwriting divergent unsaved path aliases', async function () {
    if (process.platform === 'win32') this.skip()
    const alias = path.join(temp, 'alias.json')
    await fs.symlink(note, alias)
    const first = await manager.getDocument(note)
    const second = await manager.getDocument(alias)
    await push(note, first.documentId, 0, 'initial', 'first edits')
    await push(alias, second.documentId, 0, 'initial', 'second edits')
    await assert.rejects(manager.withWorkingTreeTransition(root, async () => { assert.fail('Git must not run') }), /different paths/)
    assert.equal((await manager.getDocument(note)).content, 'first edits')
    assert.equal((await manager.getDocument(alias)).content, 'second edits')
    assert.equal(writeCount, 0)
  })

  it('pulls real incoming changes through the document barrier and fences stale autosave/editor updates', async () => {
    const configFile = path.join(temp, 'isolated-gitconfig')
    await fs.writeFile(configFile, '[user]\nname = Test Author\nemail = author@example.invalid\n[commit]\ngpgSign = false\n')
    const runner = new GitRunner(await findGitExecutable(), { ...gitEnvironment(), HOME: temp, XDG_CONFIG_HOME: temp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: configFile })
    const git = async (cwd: string, ...args: string[]): Promise<void> => { await runner.run(args, { cwd }) }
    await git(root, 'init', '--initial-branch=main'); await git(root, 'add', '--', 'note.json'); await git(root, 'commit', '-m', 'initial')
    const bare = path.join(temp, 'remote.git'), peer = path.join(temp, 'peer')
    await git(temp, 'clone', '--bare', '--', root, bare)
    await git(root, 'remote', 'add', 'origin', bare)
    await git(temp, 'clone', '--', bare, peer)
    await fs.writeFile(path.join(peer, 'note.json'), 'incoming branch text')
    await git(peer, 'add', '--', 'note.json'); await git(peer, 'commit', '-m', 'incoming'); await git(peer, 'push', 'origin', 'main')
    config.editor.autoSave = 'immediately'
    const old = await manager.getDocument(note)
    const repositories = new RepositoryService(runner)
    try {
      const repository = await repositories.discover(root); repositories.register(repository)
      const token = (await repositories.workflowStatus(repository.id)).workflow.token
      await repositories.transfer({ command: 'pull', repositoryId: repository.id, remote: 'origin', branch: 'main', token }, async (_repository, operation, signal) => {
        await manager.withWorkingTreeTransition(root, operation, signal)
      }, { progress: () => {}, choosePolicy: async () => 'merge' })
      assert.equal((await manager.getDocument(note)).content, 'incoming branch text')
      assert.equal(await push(note, old.documentId, 0, 'initial', 'stale overwrite'), false)
      assert.equal(await fs.readFile(note, 'utf8'), 'incoming branch text')
      assert.equal(reloads.length, 2)
      assert.equal(writeCount, 0)
    } finally {await repositories.shutdown()}
  })

  for (const action of ['continue', 'abort'] as const) {
    it(`reconciles real merge ${action} across both editor windows`, async () => {
      const configFile = path.join(temp, 'recovery-gitconfig')
      await fs.writeFile(configFile, '[user]\nname = Test\nemail = test@example.invalid\n[commit]\ngpgSign = false\n')
      const runner = new GitRunner(await findGitExecutable(), { ...gitEnvironment(), HOME: temp, XDG_CONFIG_HOME: temp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: configFile })
      const git = async (cwd: string, ...args: string[]) => await runner.run(args, { cwd })
      await git(root, 'init', '--initial-branch=main'); await git(root, 'add', '--', 'note.json'); await git(root, 'commit', '-m', 'base')
      await git(root, 'checkout', '-b', 'incoming')
      await fs.writeFile(note, 'incoming'); await git(root, 'commit', '-am', 'incoming')
      await git(root, 'checkout', 'main')
      await fs.writeFile(note, 'local'); await git(root, 'commit', '-am', 'local')
      await assert.rejects(git(root, 'merge', '--no-edit', 'incoming'))
      const old = await manager.getDocument(note)
      const repositories = new RepositoryService(runner)
      try {
        const repo = await repositories.discover(root); repositories.register(repo)
        if (action === 'continue') {
          await fs.writeFile(note, 'resolved'); await git(root, 'add', '--', 'note.json')
        }
        const token = (await repositories.workflowStatus(repo.id)).workflow.token
        await repositories.recover(repo.id, action, token, async (_repo, operation, signal) => {
          await manager.withWorkingTreeTransition(root, operation, signal)
        }, async () => true)
        assert.equal((await manager.getDocument(note)).content, action === 'continue' ? 'resolved' : 'local')
        assert.equal(await push(note, old.documentId, 0, old.content, 'stale overwrite'), false)
        assert.equal(reloads.length, 2)
      } finally {await repositories.shutdown()}
    })
  }

  it('releases with invalidated paths if a window cannot reload the new state', async () => {
    const old = await manager.getDocument(note)
    onMessage = async (client, message) => {
      if (message.phase === 'reconcile') {
        await invoke('document-transition-ack', { id: message.id, phase: 'reconcile', ok: false }, event(client))
      } else await acknowledge(client, message)
    }
    await assert.rejects(manager.withWorkingTreeTransition(root, async () => { await fs.writeFile(note, 'new disk state') }), /could not safely/)
    assert.equal(manager.workingTreeTransitionActive, false)
    const released = messages.filter(item => item.message.phase === 'release')
    assert.ok(released.every(item => item.message.paths.includes(note)))
    assert.equal(await push(note, old.documentId, 0, 'initial', 'stale'), false)
    assert.equal(await fs.readFile(note, 'utf8'), 'new disk state')
  })

  it('rejects acknowledgements from subframes', async () => {
    const spoof = { ...event(), senderFrame: {} } as IpcMainInvokeEvent
    assert.equal(await invoke('document-transition-ack', { id: 'anything', phase: 'prepare', ok: true }, spoof), false)
  })

  it('drains document-provider requests that were already in flight', async () => {
    const entered = deferred<void>()
    const gate = deferred<void>()
    manager.getOpenFilesForWorkspace = async () => { entered.resolve(); await gate.promise; return [] }
    const request = invoke('documents-provider', { command: 'get-open-workspace-files', payload: { path: root } })
    await entered.promise
    let ran = false
    const transition = manager.withWorkingTreeTransition(root, async () => { ran = true })
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(ran, false)
    gate.resolve()
    await Promise.all([request, transition])
    assert.equal(ran, true)
  })

  it('ignores a stale native quit/discard choice after changing buffer generations', async () => {
    const old = await manager.getDocument(note)
    await push(note, old.documentId, 0, 'initial', 'unsaved')
    const choice = deferred<{ response: number, checkboxChecked: boolean }>()
    let calls = 0
    let quit = false
    runtime.app.quit = () => { quit = true }
    runtime.dialog.showMessageBox = (async () => ++calls === 1 ? await choice.promise : { response: 1, checkboxChecked: false }) as typeof runtime.dialog.showMessageBox
    appEvents.emit('before-quit', { preventDefault: () => {} })
    await manager.withWorkingTreeTransition(root, async () => { await fs.writeFile(note, 'new branch') })
    const current = await manager.getDocument(note)
    await push(note, current.documentId, 0, 'new branch', 'new unsaved edits')
    choice.resolve({ response: 1, checkboxChecked: false }) // Discard from the OLD quit dialog.
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(quit, false)
    assert.equal(manager.isModified(note), true)
    assert.equal((await manager.getDocument(note)).content, 'new unsaved edits')
  })
})
