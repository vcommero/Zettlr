import { strict as assert } from 'assert'
import { EventEmitter } from 'events'
import { promises as fs } from 'fs'
import path from 'path'
import type { BrowserWindow, BrowserWindowConstructorOptions, IpcMainInvokeEvent, WebContents } from 'electron'
import type { FSWatcher } from 'chokidar'
import type { AppServiceContainer } from '../../source/app/app-service-container'
import GitProvider from '../../source/app/service-providers/git/git-provider'
import type { GitProviderRuntime, GitRepositoryService } from '../../source/app/service-providers/git/runtime'
import { GitError } from '../../source/app/service-providers/git/git-runner'
import type { GitRepository, GitRequest, GitResult, GitStatus, GitWorkflow, GitTransferRequest, GitTransferPreview, GitTransferResult, GitPullPolicy } from '../../source/types/common/git'
import type { GitTransferHooks } from '../../source/app/service-providers/git/remote-workflow'
import type { GitWorkingTreeGuard } from '../../source/app/service-providers/git/repository-service'

function deferred<T> (): { promise: Promise<T>, resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

class FakeWindow extends EventEmitter {
  private static sequence = 0
  readonly id = ++FakeWindow.sequence
  readonly mainFrame = {}
  readonly sent: unknown[][] = []
  readonly webContents = {
    id: this.id,
    mainFrame: this.mainFrame,
    send: (...args: unknown[]) => { this.sent.push(args) },
    setWindowOpenHandler: (handler: () => { action: string }) => { this.openHandler = handler },
    on: (name: string, listener: () => void) => { this.navigation.on(name, listener) }
  }
  readonly navigation = new EventEmitter()
  openHandler: (() => { action: string })|undefined
  url = ''
  destroyed = false
  shows = 0
  focuses = 0
  asWindow (): BrowserWindow { return this as unknown as BrowserWindow }
  async loadURL (url: string): Promise<void> { this.url = url }
  show (): void { this.shows++ }
  focus (): void { this.focuses++ }
  isDestroyed (): boolean { return this.destroyed }
  close (): void { this.destroyed = true; this.emit('closed') }
}

class FakeService implements GitRepositoryService {
  readonly registered = new Map<string, GitRepository>()
  discovers = 0
  shutdowns = 0
  cancellations: string[] = []
  stages = 0
  onDiscover: (() => Promise<void>)|undefined
  stageAction: (() => Promise<void>)|undefined
  shutdownAction: (() => Promise<void>)|undefined
  setupAction: ((signal: AbortSignal) => Promise<void>)|undefined
  setups: string[] = []
  branchChanges = 0
  configChanges = 0
  transfers: GitTransferRequest[] = []
  choosePullPolicy = false
  selectedPolicy: GitPullPolicy|undefined
  constructor (readonly repository: GitRepository) {}
  async discover (): Promise<GitRepository> {
    this.discovers++
    await this.onDiscover?.()
    return { ...this.repository }
  }
  register (repo: GitRepository): void { this.registered.set(repo.id, repo) }
  list (): GitRepository[] { return [...this.registered.values()] }
  get (id: string): GitRepository {
    const repo = this.registered.get(id)
    if (repo === undefined) throw new GitError('This repository is not enabled.')
    return repo
  }
  remove (id: string): void { this.get(id); this.registered.delete(id) }
  cancel (id: string): void { this.cancellations.push(id) }
  async shutdown (): Promise<void> { this.shutdowns++; await this.shutdownAction?.() }
  async status (): Promise<GitStatus> {
    return { branch: 'main', head: null, upstream: null, ahead: 0, behind: 0, files: [], indexToken: 'b'.repeat(64) }
  }
  async workflowStatus (): Promise<{ status: GitStatus, workflow: GitWorkflow }> {
    return { status: await this.status(), workflow: { token: 'e'.repeat(64), operation: 'none', upstream: null, pullPolicy: null, unsupportedPolicy: false } }
  }
  async diagnostics () { return { nameConfigured: true, emailConfigured: true, signingEnabled: false, signingKeyConfigured: false, signingFormat: 'openpgp' as const, credentialHelperConfigured: false, sshAgentEnvironment: false } }
  async testConnection (): Promise<void> {this.configChanges++}
  async recover (_id: string, action: 'continue'|'abort', _token: string, guard: GitWorkingTreeGuard, confirm: () => Promise<boolean>): Promise<void> {
    await guard(this.repository, async () => { if (action === 'abort') {await confirm()} }, new AbortController().signal)
  }
  async previewTransfer (): Promise<GitTransferPreview> { return { currentBranch: 'main', head: 'a'.repeat(40), fetchUrl: 'https://example.invalid/repo.git', pushUrl: 'https://example.invalid/repo.git', policy: null } }
  async transfer (request: GitTransferRequest, guard: GitWorkingTreeGuard, hooks: GitTransferHooks): Promise<GitTransferResult> {
    this.transfers.push(request)
    if (this.choosePullPolicy) {this.selectedPolicy = await hooks.choosePolicy()}
    hooks.progress('fetch')
    if (request.command === 'pull' || request.command === 'sync') {await guard(this.repository, async () => {}, new AbortController().signal)}
    return { completed: ['fetch'] }
  }
  async remotes (): Promise<[]> { return [] }
  async branches (): Promise<[]> { return [] }
  async initialize (_directory: string, _branch: string, signal: AbortSignal): Promise<GitRepository> { this.setups.push('initialize'); await this.setupAction?.(signal); return this.repository }
  async clone (_directory: string, _folder: string, _url: string, _branch: string|undefined, signal: AbortSignal): Promise<GitRepository> { this.setups.push('clone'); await this.setupAction?.(signal); return this.repository }
  async createBranch (_id: string, _name: string, _token: string, guard: GitWorkingTreeGuard): Promise<void> {
    await guard(this.repository, async () => { this.branchChanges++ }, new AbortController().signal)
  }
  async switchBranch (_id: string, _ref: string, _oid: string, _token: string, _name: string|undefined, guard: GitWorkingTreeGuard): Promise<void> {
    await guard(this.repository, async () => { this.branchChanges++ }, new AbortController().signal)
  }
  async setUpstream (): Promise<void> { this.configChanges++ }
  async setRemote (): Promise<void> { this.configChanges++ }
  async history (): Promise<{ commits: [], hasMore: false, revisionToken: string }> { return { commits: [], hasMore: false, revisionToken: 'd'.repeat(64) } }
  async diff (): Promise<string> { return 'file patch' }
  async compareCommits (): Promise<string> { return 'comparison patch' }
  async commitDiff (): Promise<string> { return 'commit patch' }
  async stage (): Promise<void> { this.stages++; await this.stageAction?.() }
  async unstage (): Promise<void> {}
  async commit (): Promise<void> {}
}

describe('Git provider platform boundary', function () {
  this.timeout(10000)
  let directory: string
  let repository: GitRepository
  let provider: GitProvider
  let handler: ((event: IpcMainInvokeEvent, request: unknown) => Promise<GitResult<unknown>>)|undefined
  let runtime: GitProviderRuntime
  let enabled: boolean
  let configEvents: EventEmitter
  let fileEvents: EventEmitter
  let main: FakeWindow
  let stranger: FakeWindow
  let windows: FakeWindow[]
  let services: FakeService[]
  let probes: number
  let confirmations: number
  let pick: { canceled: boolean, filePaths: string[] }
  let confirm: number
  let createdOptions: BrowserWindowConstructorOptions|undefined
  let watchers: Array<{ watcher: EventEmitter, closed: boolean, paths: string[] }>
  let externals: string[]
  let openFiles: string[]
  let barriers: number
  let opened: unknown[]

  const settingsPath = (): string => path.join(directory, 'git-repositories.json')
  const service = (): FakeService => services[services.length - 1]
  const event = (win = main): IpcMainInvokeEvent => ({
    sender: win.webContents, senderFrame: win.mainFrame
  } as unknown as IpcMainInvokeEvent)
  const request = async (req: GitRequest|unknown, sender = event()): Promise<GitResult<unknown>> => {
    assert.ok(handler)
    return await handler(sender, req)
  }
  const ok = <T>(result: GitResult<unknown>): T => {
    assert.equal(result.ok, true, result.ok ? '' : result.error)
    return (result as { ok: true, value: T }).value
  }
  const rejected = (result: GitResult<unknown>, pattern: RegExp): void => {
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.error, pattern)
  }
  const toggle = (value: boolean): void => { enabled = value; configEvents.emit('update', 'git.enabled') }
  const attach = async (): Promise<void> => { ok(await request({ command: 'attach' })) }
  const start = async (): Promise<void> => { await provider.boot() }
  const makeProvider = (): GitProvider => new GitProvider({
    config: { get: () => ({ git: { enabled } }), on: configEvents.on.bind(configEvents), off: configEvents.off.bind(configEvents) },
    fsal: { on: fileEvents.on.bind(fileEvents), off: fileEvents.off.bind(fileEvents) },
    windows: { getMainWindowKey: (win: BrowserWindow) => win === main.asWindow() ? 'main' : undefined },
    documents: {
      getOpenFilesForWorkspace: async () => openFiles, isModified: (file: string) => file.endsWith('dirty.md'),
      withWorkingTreeTransition: async (_root: string, action: (signal: AbortSignal) => Promise<void>, signal: AbortSignal) => { barriers++; await action(signal) }
    },
    commands: { run: async (_command: string, roots: unknown) => { opened.push(roots) } },
    log: { warning: () => {}, error: () => {} }
  } as unknown as AppServiceContainer, runtime)

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.resolve('.yarn/git-provider-test-'))
    repository = { id: 'a'.repeat(64), root: path.join(directory, 'repo'), gitDir: path.join(directory, 'repo/.git'), commonDir: path.join(directory, 'repo/.git') }
    enabled = true
    probes = 0
    confirmations = 0
    confirm = 1
    pick = { canceled: false, filePaths: [repository.root] }
    services = []
    watchers = []
    externals = []
    openFiles = []
    opened = []
    barriers = 0
    createdOptions = undefined
    configEvents = new EventEmitter()
    fileEvents = new EventEmitter()
    main = new FakeWindow()
    stranger = new FakeWindow()
    windows = [main, stranger]
    runtime = {
      userDataPath: () => directory,
      ipc: {
        handle: (_channel, callback) => { handler = callback as typeof handler },
        removeHandler: () => { handler = undefined }
      },
      windows: {
        fromWebContents: (contents: WebContents) => windows.find(win => win.webContents === contents as unknown)?.asWindow() ?? null,
        getAllWindows: () => windows.map(win => win.asWindow()),
        create: options => { createdOptions = options; const win = new FakeWindow(); windows.push(win); return win.asWindow() }
      },
      dialog: {
        showOpenDialog: async () => pick,
        showMessageBox: async () => { confirmations++; return { response: confirm, checkboxChecked: false } }
      },
      openExternal: async url => { externals.push(url) },
      watch: (paths => {
        const watcher = new EventEmitter()
        const record = { watcher, closed: false, paths: paths as string[] }
        watchers.push(record)
        Object.assign(watcher, { close: async () => { record.closed = true } })
        return watcher as unknown as FSWatcher
      }) as GitProviderRuntime['watch'],
      trans: message => message,
      setWindowChrome: () => {},
      checkGit: async () => { probes++; return { available: true, executable: '/test/git', version: '2.56.1' } },
      createService: () => { const instance = new FakeService(repository); services.push(instance); return instance },
      historyEntry: 'file:///application/git/index.html',
      historyPreload: '/application/preload.js'
    }
    provider = makeProvider()
  })

  afterEach(async () => {
    await provider.shutdown()
    await fs.rm(directory, { force: true, recursive: true })
  })

  it('boots without probing Git or starting watchers, and rejects disabled requests', async () => {
    enabled = false
    await start()
    assert.equal(probes, 0)
    assert.equal(watchers.length, 0)
    rejected(await request({ command: 'attach' }), /Enable Version Control/)
    assert.equal(services.length, 0)
  })

  it('rejects unknown windows, subframes, destroyed senders and invalid IPC before probing', async () => {
    await start()
    rejected(await request({ command: 'availability' }, event(stranger)), /must originate/)
    const subframe = { ...event(), senderFrame: {} } as IpcMainInvokeEvent
    rejected(await request({ command: 'availability' }, subframe), /must originate/)
    rejected(await request({ command: 'exec', repositoryId: repository.id }), /Unknown Git operation/)
    main.destroyed = true
    rejected(await request({ command: 'availability' }), /must originate/)
    assert.equal(probes, 0)
  })

  it('shows missing-Git guidance without discovering repositories', async () => {
    runtime.checkGit = async () => ({ available: false, executable: '', reason: 'Install Git' })
    await start()
    assert.equal(ok<{ available: boolean }>(await request({ command: 'availability' })).available, false)
    rejected(await request({ command: 'attach' }), /Install Git/)
    assert.equal(services.length, 0)
    ok(await request({ command: 'help' }))
    assert.deepEqual(externals, ['https://git-scm.com/downloads'])
  })

  it('does not grant trust when either native setup dialog is cancelled', async () => {
    await start()
    pick = { canceled: true, filePaths: [] }
    await attach()
    assert.equal(service().discovers, 0)
    pick = { canceled: false, filePaths: [repository.root] }
    confirm = 0
    await attach()
    assert.equal(confirmations, 1)
    assert.deepEqual(ok(await request({ command: 'list' })), [])
    assert.equal(watchers.length, 0)
    await assert.rejects(fs.access(settingsPath()))
  })

  it('persists only explicitly trusted repositories and restores them lazily', async () => {
    await start()
    await attach()
    assert.deepEqual(JSON.parse(await fs.readFile(settingsPath(), 'utf8')).repositories, [repository])
    assert.equal(watchers.length, 1)
    await provider.shutdown()
    provider = makeProvider()
    await start()
    assert.equal(services.length, 1)
    assert.deepEqual(ok(await request({ command: 'list' })), [repository])
    assert.equal(confirmations, 1)
    assert.equal(services.length, 2)
  })

  it('forgets per-repository trust without changing repository contents', async () => {
    await start()
    await attach()
    ok(await request({ command: 'disable', repositoryId: repository.id }))
    assert.ok(watchers.every(w => w.closed))
    assert.deepEqual(JSON.parse(await fs.readFile(settingsPath(), 'utf8')).repositories, [])
    rejected(await request({ command: 'stage', repositoryId: repository.id, paths: ['note.md'] }), /not enabled/)
    assert.equal(service().stages, 0)
  })

  it('preserves explicit reattachment while a previous watcher is still closing', async () => {
    await start()
    await attach()
    const gate = deferred<void>()
    const entered = deferred<void>()
    const old = watchers[0]
    Object.assign(old.watcher, { close: async () => { entered.resolve(); await gate.promise; old.closed = true } })
    const disabling = request({ command: 'disable', repositoryId: repository.id })
    await entered.promise
    await attach()
    gate.resolve()
    ok(await disabling)
    assert.deepEqual(ok(await request({ command: 'list' })), [repository])
    assert.deepEqual(JSON.parse(await fs.readFile(settingsPath(), 'utf8')).repositories, [repository])
    assert.equal(watchers.length, 2)
    assert.equal(watchers[1].closed, false)
  })

  it('keeps local trust across global disable while closing watchers and windows', async () => {
    await start()
    await attach()
    ok(await request({ command: 'open-history', repositoryId: repository.id }))
    toggle(false)
    await service().shutdown()
    assert.ok(watchers.every(w => w.closed))
    assert.ok(windows[2].destroyed)
    toggle(true)
    assert.deepEqual(ok(await request({ command: 'list' })), [repository])
    assert.equal(services.length, 2)
    assert.equal(watchers.length, 2)
  })

  it('does not resurrect integration after disabling during a Git probe', async () => {
    const gate = deferred<void>()
    const entered = deferred<void>()
    runtime.checkGit = async () => { entered.resolve(); await gate.promise; return { available: true, executable: '/test/git' } }
    await start()
    const pending = request({ command: 'availability' })
    await entered.promise
    toggle(false)
    gate.resolve()
    rejected(await pending, /changed|disabled|Enable Version Control/)
    assert.equal(services.length, 0)
    assert.equal(watchers.length, 0)
  })

  it('revokes pending native trust dialogs across a disable/enable cycle', async () => {
    const gate = deferred<{ response: number, checkboxChecked: boolean }>()
    const entered = deferred<void>()
    runtime.dialog.showMessageBox = (async () => { entered.resolve(); return await gate.promise }) as GitProviderRuntime['dialog']['showMessageBox']
    await start()
    const pending = request({ command: 'attach' })
    await entered.promise
    toggle(false)
    toggle(true)
    gate.resolve({ response: 1, checkboxChecked: false })
    rejected(await pending, /changed|disabled/)
    assert.equal(watchers.length, 0)
    await assert.rejects(fs.access(settingsPath()))
  })

  it('does not save an executable selection after disabling during validation', async () => {
    const gate = deferred<void>()
    const entered = deferred<void>()
    runtime.checkGit = async () => { entered.resolve(); await gate.promise; return { available: true, executable: '/selected/git' } }
    await start()
    const pending = request({ command: 'configure-executable' })
    await entered.promise
    toggle(false)
    toggle(true)
    gate.resolve()
    rejected(await pending, /changed|disabled/)
    await assert.rejects(fs.access(settingsPath()))
    assert.equal(watchers.length, 0)
  })

  it('persists a validated executable and replaces the old service/watchers', async () => {
    await start()
    await attach()
    const previous = service()
    pick = { canceled: false, filePaths: [path.join(directory, 'selected-git')] }
    const checked: string[] = []
    runtime.checkGit = async executable => { checked.push(executable); return { available: true, executable, version: '2.56.1' } }
    ok(await request({ command: 'configure-executable' }))
    const saved = JSON.parse(await fs.readFile(settingsPath(), 'utf8'))
    assert.equal(saved.executable, pick.filePaths[0])
    assert.deepEqual(saved.repositories, [repository])
    assert.equal(previous.shutdowns, 1)
    assert.equal(watchers[0].closed, true)
    assert.equal(watchers[1].closed, false)
    assert.deepEqual(checked, [pick.filePaths[0], pick.filePaths[0]])
  })

  it('retains the existing executable and service if replacement validation fails', async () => {
    await start()
    await attach()
    const previous = service()
    runtime.checkGit = async () => ({ available: false, executable: '', reason: 'Not Git' })
    rejected(await request({ command: 'configure-executable' }), /Not Git/)
    assert.equal(previous.shutdowns, 0)
    assert.equal(watchers[0].closed, false)
    assert.equal(JSON.parse(await fs.readFile(settingsPath(), 'utf8')).executable, '')
  })

  it('cancels restoration on disable and does not publish a partially initialized service', async () => {
    await fs.writeFile(settingsPath(), JSON.stringify({ executable: '', repositories: [repository] }))
    const entered = deferred<void>()
    const gate = deferred<void>()
    runtime.createService = () => {
      const instance = new FakeService(repository)
      instance.onDiscover = async () => { entered.resolve(); await gate.promise }
      services.push(instance)
      return instance
    }
    await start()
    const pending = request({ command: 'list' })
    await entered.promise
    toggle(false)
    gate.resolve()
    rejected(await pending, /changed|disabled/)
    assert.equal(service().shutdowns, 1)
    assert.equal(watchers.length, 0)
  })

  it('does not open a trust confirmation if integration is disabled during discovery', async () => {
    await start()
    ok(await request({ command: 'availability' }))
    const gate = deferred<void>()
    const entered = deferred<void>()
    service().onDiscover = async () => { entered.resolve(); await gate.promise }
    const pending = request({ command: 'attach' })
    await entered.promise
    toggle(false)
    gate.resolve()
    rejected(await pending, /disabled|Enable Version Control/)
    assert.equal(confirmations, 0)
  })

  it('aborts an in-flight version probe and waits for initialization on shutdown', async () => {
    const entered = deferred<void>()
    let signal: AbortSignal|undefined
    runtime.checkGit = async (_executable, incomingSignal) => {
      signal = incomingSignal
      entered.resolve()
      await new Promise<void>(resolve => incomingSignal?.addEventListener('abort', () => resolve(), { once: true }))
      return { available: false, executable: '', reason: 'cancelled' }
    }
    await start()
    const pending = request({ command: 'availability' })
    await entered.promise
    await provider.shutdown()
    assert.equal(signal?.aborted, true)
    rejected(await pending, /disabled/)
    assert.equal(services.length, 0)
  })

  it('aborts and drains native executable validation on shutdown', async () => {
    await start()
    const entered = deferred<void>()
    const gate = deferred<void>()
    let signal: AbortSignal|undefined
    runtime.checkGit = async (_executable, incomingSignal) => {
      signal = incomingSignal
      entered.resolve()
      await gate.promise
      return { available: true, executable: '/test/git' }
    }
    const pending = request({ command: 'configure-executable' })
    await entered.promise
    let done = false
    const closing = provider.shutdown().then(() => { done = true })
    await Promise.resolve()
    assert.equal(signal?.aborted, true)
    assert.equal(done, false)
    gate.resolve()
    await closing
    rejected(await pending, /must originate|disabled/)
    await assert.rejects(fs.access(settingsPath()))
  })

  it('reports only unique unsaved buffers within the repository boundary', async () => {
    await start()
    await attach()
    const dirty = path.join(repository.root, 'dirty.md')
    openFiles = [dirty, dirty, path.join(repository.root, 'clean.md'), path.join(`${repository.root}-other`, 'dirty.md')]
    const value = ok<{ unsavedFiles: string[] }>(await request({ command: 'status', repositoryId: repository.id }))
    assert.deepEqual(value.unsavedFiles, [dirty])
  })

  it('rejects restored trust when the repository identity no longer matches', async () => {
    await fs.writeFile(settingsPath(), JSON.stringify({ executable: '', repositories: [{ ...repository, id: 'c'.repeat(64) }] }))
    await start()
    assert.deepEqual(ok(await request({ command: 'list' })), [])
    assert.equal(watchers.length, 0)
  })

  it('tolerates malformed settings without granting trust', async () => {
    await fs.writeFile(settingsPath(), JSON.stringify({ executable: 42, repositories: [null, {}, { ...repository, root: '../elsewhere' }] }))
    await start()
    assert.deepEqual(ok(await request({ command: 'list' })), [])
  })

  it('reuses an isolated history window, rejects navigation and authorizes its main frame', async () => {
    await start()
    await attach()
    ok(await request({ command: 'open-history', repositoryId: repository.id }))
    const history = windows[2]
    assert.equal(new URL(history.url).hash, `#${repository.id}`)
    assert.equal(createdOptions?.webPreferences?.sandbox, true)
    assert.equal(createdOptions?.webPreferences?.contextIsolation, true)
    assert.equal(createdOptions?.webPreferences?.nodeIntegration, false)
    assert.equal(history.openHandler?.().action, 'deny')
    let prevented = false
    history.navigation.emit('will-navigate', { preventDefault: () => { prevented = true } })
    assert.ok(prevented)
    ok(await request({ command: 'history', repositoryId: repository.id, skip: 0 }, event(history)))
    ok(await request({ command: 'open-history', repositoryId: repository.id }))
    assert.equal(windows.length, 3)
    assert.deepEqual(history.sent.at(-1), ['git-history-select', repository.id])
    history.close()
    ok(await request({ command: 'open-history', repositoryId: repository.id }))
    assert.equal(windows.length, 4)
  })

  it('debounces metadata changes and only notifies authorized windows', async () => {
    await start()
    await attach()
    assert.ok(watchers[0].paths.every(p => !p.includes('objects')))
    for (let i = 0; i < 4; i++) watchers[0].watcher.emit('all')
    await new Promise(resolve => setTimeout(resolve, 350))
    assert.equal(main.sent.filter(args => args[0] === 'git-provider-changed').length, 1)
    assert.equal(stranger.sent.length, 0)
    main.sent.length = 0
    watchers[0].watcher.emit('all')
    toggle(false)
    await new Promise(resolve => setTimeout(resolve, 350))
    assert.equal(main.sent.length, 0)
  })

  it('cancels mutations without waiting on an unrelated executable probe', async () => {
    await start()
    await attach()
    const gate = deferred<void>()
    const entered = deferred<void>()
    service().stageAction = async () => { entered.resolve(); await gate.promise; throw new GitError('cancelled') }
    const before = probes
    const pending = request({ command: 'stage', repositoryId: repository.id, paths: ['note.md'] })
    await entered.promise
    ok(await request({ command: 'cancel', repositoryId: repository.id }))
    assert.deepEqual(service().cancellations, [repository.id])
    assert.equal(probes, before)
    gate.resolve()
    rejected(await pending, /cancelled/)
  })

  it('shuts down listeners, IPC and running services before returning', async () => {
    await start()
    await attach()
    const gate = deferred<void>()
    service().shutdownAction = async () => await gate.promise
    let finished = false
    const closing = provider.shutdown().then(() => { finished = true })
    await Promise.resolve()
    assert.equal(finished, false)
    assert.equal(handler, undefined)
    assert.equal(configEvents.listenerCount('update'), 0)
    assert.equal(fileEvents.listenerCount('fsal-event'), 0)
    gate.resolve()
    await closing
    assert.equal(finished, true)
  })

  it('hides raw unexpected errors from renderers', async () => {
    await start()
    await attach()
    service().stageAction = async () => { throw new Error('secret credentials and document content') }
    const result = await request({ command: 'stage', repositoryId: repository.id, paths: ['note.md'] })
    rejected(result, /Git operation failed/)
    assert.ok(!JSON.stringify(result).includes('secret'))
  })

  it('does not initialize or clone without both native selection and trust confirmation', async () => {
    await start()
    pick = { canceled: true, filePaths: [] }
    ok(await request({ command: 'initialize', initialBranch: 'main' }))
    assert.deepEqual(service().setups, [])
    pick = { canceled: false, filePaths: [directory] }
    confirm = 0
    ok(await request({ command: 'clone', url: 'https://example.invalid/repo.git', folderName: 'notes' }))
    assert.deepEqual(service().setups, [])
    assert.equal(watchers.length, 0)
    await assert.rejects(fs.access(settingsPath()))
  })

  it('persists/attaches explicitly initialized repositories and optionally opens their folder', async () => {
    runtime.dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: true })) as GitProviderRuntime['dialog']['showMessageBox']
    await start()
    const repo = ok<GitRepository>(await request({ command: 'initialize', initialBranch: 'main' }))
    assert.equal(repo.id, repository.id)
    assert.deepEqual(service().setups, ['initialize'])
    assert.deepEqual(JSON.parse(await fs.readFile(settingsPath(), 'utf8')).repositories, [repository])
    assert.deepEqual(opened, [[repository.root]])
    assert.equal(watchers.length, 1)
  })

  it('cancels setup before attachment without a repository ID and without a Git probe', async () => {
    await start()
    ok(await request({ command: 'availability' }))
    const entered = deferred<void>()
    service().setupAction = async signal => {
      entered.resolve()
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
      throw new GitError('setup cancelled; partial destination retained')
    }
    const pending = request({ command: 'clone', url: 'https://example.invalid/repo.git', folderName: 'notes' })
    await entered.promise
    const before = probes
    ok(await request({ command: 'cancel-setup' }))
    rejected(await pending, /cancelled/)
    assert.equal(probes, before)
    assert.equal(watchers.length, 0)
    await assert.rejects(fs.access(settingsPath()))
  })

  it('does not let another authorized window cancel someone else’s setup', async () => {
    await start(); await attach()
    ok(await request({ command: 'open-history', repositoryId: repository.id }))
    const entered = deferred<void>()
    const gate = deferred<void>()
    let activeSignal: AbortSignal|undefined
    service().setupAction = async signal => { activeSignal = signal; entered.resolve(); await gate.promise }
    const pending = request({ command: 'clone', url: 'https://example.invalid/repo.git', folderName: 'notes' })
    await entered.promise
    ok(await request({ command: 'cancel-setup' }, event(windows[2])))
    assert.equal(activeSignal?.aborted, false)
    gate.resolve()
    ok(await pending)
  })

  it('aborts active setup on disable and never grants trust from its late result', async () => {
    await start()
    ok(await request({ command: 'availability' }))
    const entered = deferred<void>()
    const gate = deferred<void>()
    let activeSignal: AbortSignal|undefined
    service().setupAction = async signal => { activeSignal = signal; entered.resolve(); await gate.promise }
    const pending = request({ command: 'initialize', initialBranch: 'main' })
    await entered.promise
    toggle(false)
    assert.equal(activeSignal?.aborted, true)
    gate.resolve()
    rejected(await pending, /Enable Version Control|disabled|changed/)
    assert.equal(watchers.length, 0)
    await assert.rejects(fs.access(settingsPath()))
  })

  it('rejects stale native setup approval after disabling and re-enabling', async () => {
    const entered = deferred<void>()
    const choice = deferred<{ response: number, checkboxChecked: boolean }>()
    runtime.dialog.showMessageBox = (async () => { entered.resolve(); return await choice.promise }) as GitProviderRuntime['dialog']['showMessageBox']
    await start()
    const pending = request({ command: 'initialize', initialBranch: 'main' })
    await entered.promise
    toggle(false); toggle(true)
    choice.resolve({ response: 1, checkboxChecked: false })
    rejected(await pending, /changed|disabled/)
    assert.deepEqual(service().setups, [])
  })

  it('confirms branch operations and routes them through the document barrier', async () => {
    await start(); await attach()
    confirm = 0
    const creating = { command: 'create-branch', repositoryId: repository.id, name: 'writing', indexToken: 'b'.repeat(64) }
    ok(await request(creating))
    assert.equal(barriers, 0)
    confirm = 1
    ok(await request(creating))
    ok(await request({ command: 'switch-branch', repositoryId: repository.id, ref: 'refs/heads/main', oid: 'c'.repeat(40), indexToken: 'b'.repeat(64) }))
    assert.equal(barriers, 2)
    assert.equal(service().branchChanges, 2)
    ok(await request({ command: 'set-remote', repositoryId: repository.id, name: 'origin', fetchUrl: 'https://example.invalid/repo.git' }))
    assert.equal(service().configChanges, 1)
    assert.equal(barriers, 2) // Local config does not change document contents.
  })

  it('requires native approval for transfers and sends progress only to the requesting window', async () => {
    await start(); await attach()
    const transfer = { command: 'fetch', repositoryId: repository.id, remote: 'origin', token: 'e'.repeat(64) }
    confirm = 0
    assert.equal(ok(await request(transfer)), false)
    assert.equal(service().transfers.length, 0)
    confirm = 1
    ok(await request(transfer))
    assert.equal(service().transfers.length, 1)
    assert.equal(barriers, 0)
    assert.ok(main.sent.some(args => args[0] === 'git-provider-progress'))
    assert.equal(stranger.sent.length, 0)
  })

  it('offers a native per-operation merge/rebase decision and guards Sync integration', async () => {
    await start(); await attach()
    service().choosePullPolicy = true
    let count = 0
    runtime.dialog.showMessageBox = (async () => ({ response: ++count === 1 ? 1 : 2, checkboxChecked: false })) as GitProviderRuntime['dialog']['showMessageBox']
    ok(await request({ command: 'sync', repositoryId: repository.id, remote: 'origin', branch: 'main', token: 'e'.repeat(64) }))
    assert.equal(service().selectedPolicy, 'rebase')
    assert.equal(barriers, 1)
    assert.equal(count, 2)
  })

  it('rejects late native transfer approval after integration is disabled/re-enabled', async () => {
    await start(); await attach()
    const entered = deferred<void>()
    const choice = deferred<{ response: number, checkboxChecked: boolean }>()
    runtime.dialog.showMessageBox = (async () => { entered.resolve(); return await choice.promise }) as GitProviderRuntime['dialog']['showMessageBox']
    const pending = request({ command: 'push', repositoryId: repository.id, remote: 'origin', branch: 'main', token: 'e'.repeat(64) })
    await entered.promise
    toggle(false); toggle(true)
    choice.resolve({ response: 1, checkboxChecked: false })
    rejected(await pending, /changed|disabled/)
    assert.equal(service().transfers.length, 0)
  })
  it('confirms destructive abort inside the all-window document barrier, defaulting to Cancel', async () => {
    await start(); await attach()
    runtime.dialog.showMessageBox = (async (_window, options) => {
      assert.equal(barriers, 1)
      assert.equal(options.defaultId, 0)
      assert.match(options.detail ?? '', /discard all conflict-resolution edits/)
      return { response: 0, checkboxChecked: false }
    }) as GitProviderRuntime['dialog']['showMessageBox']
    ok(await request({ command: 'abort-operation', repositoryId: repository.id, token: 'e'.repeat(64) }))
    assert.equal(barriers, 1)
    assert.equal(service().transfers.length, 0)
  })

  it('requires native approval for connection tests and restricts help URLs to official guides', async () => {
    await start(); await attach()
    confirm = 0
    assert.equal(ok(await request({ command: 'test-connection', repositoryId: repository.id, remote: 'origin', token: 'e'.repeat(64) })), false)
    assert.equal(service().configChanges, 0)
    confirm = 1
    ok(await request({ command: 'test-connection', repositoryId: repository.id, remote: 'origin', token: 'e'.repeat(64) }))
    assert.equal(service().configChanges, 1)
    ok(await request({ command: 'open-guide', guide: 'ssh' }))
    assert.ok(externals[0].startsWith('https://docs.github.com/'))
    rejected(await request({ command: 'open-guide', guide: 'https://evil.invalid' }), /Invalid/)
  })

  it('opens history at a validated literal file path, including reused windows', async () => {
    await start(); await attach()
    ok(await request({ command: 'open-history', repositoryId: repository.id, path: 'folder/my #file.md' }))
    const history = windows.at(-1)!
    assert.equal(new URL(history.url).searchParams.get('gitFile'), 'folder/my #file.md')
    ok(await request({ command: 'open-history', repositoryId: repository.id, path: 'another.md' }))
    assert.deepEqual(history.sent.at(-1), ['git-history-select', repository.id, 'another.md'])
    rejected(await request({ command: 'open-history', repositoryId: repository.id, path: '../outside.md' }), /Invalid/)
  })

})
