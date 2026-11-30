import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent, type BrowserWindowConstructorOptions } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import { watch, type FSWatcher } from 'chokidar'
import ProviderContract from '../provider-contract'
import type { AppServiceContainer } from '../../app-service-container'
import type { FSALEventPayload } from '../fsal'
import type { GitAvailability, GitRepository, GitRequest, GitResult, GitSnapshot } from '@dts/common/git'
import { checkGit, GitRunner, GitError } from './git-runner'
import { RepositoryService, isInsideRepository } from './repository-service'
import { validateGitRequest } from './validate-request'
import setWindowChrome from '../windows/set-window-chrome'
import { trans } from '@common/i18n-main'

interface LocalGitSettings {
  executable: string
  repositories: GitRepository[]
}

/** Main-process-owned settings: renderer config writes cannot grant repository trust. */
export default class GitProvider extends ProviderContract {
  private settings: LocalGitSettings = { executable: '', repositories: [] }
  private service: RepositoryService|undefined
  private initializing: Promise<GitAvailability>|undefined
  private availability: GitAvailability = { available: false, executable: '' }
  private readonly watchers = new Map<string, FSWatcher>()
  private refreshTimer: NodeJS.Timeout|undefined
  private historyWindow: BrowserWindow|undefined
  private generation = 0
  private initializationAbort: AbortController|undefined
  private settingsWrite: Promise<void> = Promise.resolve()
  private cleanup: Promise<void> = Promise.resolve()

  constructor (private readonly container: AppServiceContainer) {
    super()
  }

  private get settingsPath (): string {
    return path.join(app.getPath('userData'), 'git-repositories.json')
  }

  async boot (): Promise<void> {
    try {
      const value: unknown = JSON.parse(await fs.readFile(this.settingsPath, 'utf8'))
      if (typeof value === 'object' && value !== null) {
        const settings = value as Partial<LocalGitSettings>
        this.settings.executable = typeof settings.executable === 'string' && (settings.executable === '' || path.isAbsolute(settings.executable)) ? settings.executable : ''
        this.settings.repositories = Array.isArray(settings.repositories) ? settings.repositories.filter(repo =>
          typeof repo === 'object' && repo !== null && typeof repo.id === 'string' && /^[0-9a-f]{64}$/.test(repo.id) &&
          [ repo.root, repo.gitDir, repo.commonDir ].every(p => typeof p === 'string' && path.isAbsolute(p))
        ) : []
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.container.log.warning('[Git] Could not read local Git settings; repositories must be attached again.')
      }
    }
    ipcMain.handle('git-provider', async (event, request: unknown): Promise<GitResult<unknown>> => {
      try {
        this.authorize(event)
        validateGitRequest(request)
        return { ok: true, value: await this.handle(event, request) }
      } catch (err) {
        // Do not serialize raw exceptions, arguments, credentials, or repository contents.
        return { ok: false, error: err instanceof GitError ? err.message : trans('Git operation failed. Check repository access and refresh before retrying.') }
      }
    })
    this.container.config.on('update', this.onConfigChange)
    this.container.fsal.on('fsal-event', this.onFileChange)
    // No Git invocation or repository watcher until the user opens the enabled UI.
  }

  private authorize (event: IpcMainInvokeEvent): void {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win === null || event.senderFrame !== event.sender.mainFrame ||
      (win !== this.historyWindow && this.container.windows.getMainWindowKey(win) === undefined)) {
      throw new GitError('Git requests must originate from a Zettlr main or Version Control window.')
    }
    if (!this.container.config.get().git.enabled) {
      throw new GitError('Enable Version Control in preferences first.')
    }
  }

  private async saveSettings (): Promise<void> {
    const contents = JSON.stringify(this.settings, undefined, 2)
    // Native dialogs in different windows can finish together. Serialize atomic writes.
    this.settingsWrite = this.settingsWrite.catch(() => {}).then(async () => {
      const temp = `${this.settingsPath}.tmp`
      await fs.writeFile(temp, contents, { mode: 0o600 })
      await fs.rename(temp, this.settingsPath)
    })
    await this.settingsWrite
  }

  private readonly onConfigChange = (): void => {
    if (!this.container.config.get().git.enabled) {
      this.deactivate()
    }
  }

  private deactivate (): void {
    this.generation++
    this.initializationAbort?.abort()
    const service = this.service
    this.service = undefined
    const closing = [...this.watchers.values()].map(async watcher => await watcher.close())
    if (service !== undefined) {
      closing.push(service.shutdown())
    }
    this.cleanup = Promise.all([ this.cleanup, ...closing ]).then(() => {}).catch(() => {
      this.container.log.warning('[Git] Error while shutting down Git integration.')
    })
    this.watchers.clear()
    if (this.refreshTimer !== undefined) {
      clearTimeout(this.refreshTimer)
    }
    this.historyWindow?.close()
  }

  private readonly onFileChange = (event: FSALEventPayload): void => {
    const filePath = 'path' in event ? event.path : event.descriptor.path
    if (this.service?.list().some(repo => isInsideRepository(repo.root, filePath)) === true) {
      this.notify()
    }
  }

  private notify (): void {
    if (this.service === undefined || !this.container.config.get().git.enabled) {
      return
    }
    if (this.refreshTimer !== undefined) {
      clearTimeout(this.refreshTimer)
    }
    this.refreshTimer = setTimeout(() => {
      if (this.service === undefined || !this.container.config.get().git.enabled) {
        return
      }
      for (const win of BrowserWindow.getAllWindows()) {
        if (win === this.historyWindow || this.container.windows.getMainWindowKey(win) !== undefined) {
          win.webContents.send('git-provider-changed')
        }
      }
    }, 300)
  }

  private watchRepository (repo: GitRepository): void {
    if (this.watchers.has(repo.id)) {
      return
    }
    const paths = [...new Set([ repo.gitDir, repo.commonDir ])].flatMap(dir => [ 'HEAD', 'index', 'config', 'config.worktree', 'packed-refs', 'refs', 'MERGE_HEAD', 'rebase-merge', 'rebase-apply' ].map(file => path.join(dir, file)))
    const watcher = watch(paths, { ignoreInitial: true, followSymlinks: false })
    watcher.on('all', () => this.notify())
    watcher.on('error', () => this.container.log.warning('[Git] Metadata watcher unavailable; use Refresh or refocus the window.'))
    this.watchers.set(repo.id, watcher)
  }

  private async initialize (): Promise<GitAvailability> {
    if (this.initializing !== undefined) {
      return await this.initializing
    }
    const generation = this.generation
    const controller = new AbortController()
    this.initializationAbort = controller
    this.initializing = (async () => {
      await this.cleanup
      this.availability = await checkGit(this.settings.executable)
      if (!this.availability.available || generation !== this.generation) {
        return this.availability
      }
      if (this.service !== undefined) {
        return this.availability
      }
      const service = new RepositoryService(new GitRunner(this.availability.executable))
      for (const saved of this.settings.repositories) {
        if (controller.signal.aborted) {
          break
        }
        try {
          const repo = await service.discover(saved.root, controller.signal)
          if (repo.id === saved.id) {
            service.register(repo)
          }
        } catch { /* Missing repositories do not prevent using the others. */ }
      }
      if (generation === this.generation) {
        this.service = service
        for (const repo of service.list()) {
          this.watchRepository(repo)
        }
      }
      return this.availability
    })()
    try {
      return await this.initializing
    } finally {
      this.initializing = undefined
    }
  }

  private async handle (event: IpcMainInvokeEvent, request: GitRequest): Promise<unknown> {
    const win = BrowserWindow.fromWebContents(event.sender)!
    if (request.command === 'help') {
      await shell.openExternal('https://git-scm.com/downloads')
      return
    }
    if (request.command === 'configure-executable') {
      const selection = await dialog.showOpenDialog(win, { title: trans('Select the Git executable'), properties: ['openFile'] })
      if (!selection.canceled && selection.filePaths.length === 1) {
        this.authorize(event)
        const executable = selection.filePaths[0]
        const result = await checkGit(executable)
        if (!result.available) {
          throw new GitError(result.reason ?? 'Git is unavailable.')
        }
        this.deactivate()
        this.settings.executable = executable
        await this.saveSettings()
      }
      return await this.initialize()
    }
    // Only Check Again/startup probes Git. An already-enabled mutation enters
    // its queue synchronously, so an immediately following Cancel cannot be
    // lost while an unnecessary version probe is still running.
    const availability = this.service === undefined || request.command === 'availability'
      ? await this.initialize()
      : this.availability
    this.authorize(event)
    if (request.command === 'availability') {
      return availability
    }
    if (!availability.available || this.service === undefined) {
      throw new GitError(availability.reason ?? 'Git is unavailable. Install Git and check again.')
    }
    const service = this.service
    if (request.command === 'list') {
      return service.list()
    }
    if (request.command === 'attach') {
      const selection = await dialog.showOpenDialog(win, { title: trans('Attach an existing Git repository'), properties: ['openDirectory'] })
      if (selection.canceled || selection.filePaths.length !== 1) {
        return
      }
      this.authorize(event)
      const repo = await service.discover(selection.filePaths[0])
      const confirmation = await dialog.showMessageBox(win, {
        type: 'warning', title: trans('Enable Version Control for this repository?'),
        message: repo.root,
        detail: trans('Enable only repositories you trust. Git operations may run hooks, filters, signing programs, and credential helpers configured by this repository. Status and commits cover the entire repository, not only the opened folder. Nothing is published automatically.'),
        buttons: [ trans('Cancel'), trans('Trust and Enable') ], defaultId: 0, cancelId: 0, noLink: true
      })
      if (confirmation.response !== 1) {
        return
      }
      this.authorize(event)
      if (this.service !== service) {
        throw new GitError('Git settings changed. Please attach the repository again.')
      }
      service.register(repo)
      this.settings.repositories = [ ...this.settings.repositories.filter(r => r.id !== repo.id), repo ]
      await this.saveSettings()
      if (this.service !== service || !this.container.config.get().git.enabled) {
        return
      }
      this.watchRepository(repo)
      this.notify()
      return repo
    }
    const repo = service.get(request.repositoryId)
    switch (request.command) {
      case 'cancel': service.cancel(repo.id); return
      case 'disable':
        service.remove(repo.id)
        await this.watchers.get(repo.id)?.close()
        this.watchers.delete(repo.id)
        this.settings.repositories = this.settings.repositories.filter(r => r.id !== repo.id)
        await this.saveSettings()
        this.notify()
        return
      case 'status': {
        const status = await service.status(repo.id)
        const remotes = await service.remotes(repo.id)
        const open = await this.container.documents.getOpenFilesForWorkspace(repo.root)
        return { repository: repo, status, remotes, unsavedFiles: [...new Set(open.filter(file => isInsideRepository(repo.root, file) && this.container.documents.isModified(file)))] } satisfies GitSnapshot
      }
      case 'history': return await service.history(repo.id, request.skip, request.path)
      case 'diff': return await service.diff(repo.id, request.path, request.target)
      case 'commit-diff': return await service.commitDiff(repo.id, request.oid)
      case 'open-history': this.openHistory(repo.id); return
      case 'stage': case 'unstage': case 'commit':
        try {
          if (request.command === 'stage') {
            await service.stage(repo.id, request.paths)
          } else if (request.command === 'unstage') {
            await service.unstage(repo.id, request.paths)
          } else {
            await service.commit(repo.id, request.message, request.indexToken)
          }
        } finally {
          this.notify()
        }
        return
    }
  }

  private openHistory (repositoryId: string): void {
    if (this.historyWindow !== undefined) {
      this.historyWindow.show()
      this.historyWindow.focus()
      this.historyWindow.webContents.send('git-history-select', repositoryId)
      return
    }
    const options: BrowserWindowConstructorOptions = {
      width: 1100, height: 750, minWidth: 650, minHeight: 450, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: GIT_PRELOAD_WEBPACK_ENTRY }
    }
    setWindowChrome(this.container.config, options)
    const win = new BrowserWindow(options)
    this.historyWindow = win
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', event => event.preventDefault())
    win.on('closed', () => {
      this.historyWindow = undefined
    })
    win.once('ready-to-show', () => win.show())
    const entry = new URL(GIT_WEBPACK_ENTRY)
    entry.hash = repositoryId
    void win.loadURL(entry.toString()).catch(() => {
      this.container.log.error('[Git] Could not open Version Control window.')
      win.close()
    })
  }

  async shutdown (): Promise<void> {
    this.deactivate()
    this.container.config.off('update', this.onConfigChange)
    this.container.fsal.off('fsal-event', this.onFileChange)
    ipcMain.removeHandler('git-provider')
    await this.cleanup
    await this.settingsWrite.catch(() => {})
  }
}
