import type { BrowserWindow, IpcMainInvokeEvent, BrowserWindowConstructorOptions } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import type { FSWatcher } from 'chokidar'
import ProviderContract from '../provider-contract'
import type { AppServiceContainer } from '../../app-service-container'
import type { FSALEventPayload } from '../fsal'
import type { GitAvailability, GitRepository, GitRequest, GitResult, GitSnapshot, GitProgress, GitPullPolicy } from '@dts/common/git'
import { GitError, redactGitOutput } from './git-runner'
import { isInsideRepository, type GitWorkingTreeGuard } from './repository-service'
import { validateGitRequest } from './validate-request'
import type { GitProviderRuntime, GitRepositoryService } from './runtime'

interface LocalGitSettings {
  executable: string
  repositories: GitRepository[]
}

/** Main-process-owned settings: renderer config writes cannot grant repository trust. */
export default class GitProvider extends ProviderContract {
  private settings: LocalGitSettings = { executable: '', repositories: [] }
  private service: GitRepositoryService|undefined
  private initializing: Promise<GitAvailability>|undefined
  private availability: GitAvailability = { available: false, executable: '' }
  private readonly watchers = new Map<string, FSWatcher>()
  private refreshTimer: NodeJS.Timeout|undefined
  private historyWindow: BrowserWindow|undefined
  private generation = 0
  private initializationAbort: AbortController|undefined
  private settingsWrite: Promise<void> = Promise.resolve()
  private cleanup: Promise<void> = Promise.resolve()
  private closed = false
  private readonly pendingTasks = new Map<Promise<unknown>, AbortController>()
  private readonly setups = new Map<number, AbortController>()

  constructor (private readonly container: AppServiceContainer, private readonly runtime: GitProviderRuntime) {
    super()
  }

  private get settingsPath (): string {
    return path.join(this.runtime.userDataPath(), 'git-repositories.json')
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
    this.runtime.ipc.handle('git-provider', async (event, request: unknown): Promise<GitResult<unknown>> => {
      try {
        this.authorize(event)
        validateGitRequest(request)
        return { ok: true, value: await this.handle(event, request) }
      } catch (err) {
        // Do not serialize raw exceptions, arguments, credentials, or repository contents.
        return { ok: false, error: err instanceof GitError ? this.runtime.trans(err.message) : this.runtime.trans('Git operation failed. Check repository access and refresh before retrying.') }
      }
    })
    this.container.config.on('update', this.onConfigChange)
    this.container.fsal.on('fsal-event', this.onFileChange)
    // No Git invocation or repository watcher until the user opens the enabled UI.
  }

  private authorize (event: IpcMainInvokeEvent): void {
    const win = this.runtime.windows.fromWebContents(event.sender)
    if (this.closed || win === null || win.isDestroyed() || event.senderFrame === null || event.senderFrame !== event.sender.mainFrame ||
      (win !== this.historyWindow && this.container.windows.getMainWindowKey(win) === undefined)) {
      throw new GitError('Git requests must originate from a Zettlr main or Version Control window.')
    }
    if (!this.container.config.get().git.enabled) {
      throw new GitError('Enable Version Control in preferences first.')
    }
  }

  private authorizeGeneration (event: IpcMainInvokeEvent, generation: number): void {
    this.authorize(event)
    if (generation !== this.generation) {
      throw new GitError('Git settings changed or integration was disabled. Please try again.')
    }
  }

  private async cancellable<T> (controller: AbortController, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const task = action(controller.signal)
    this.pendingTasks.set(task, controller)
    try {
      return await task
    } finally {
      this.pendingTasks.delete(task)
    }
  }

  private async probe (executable: string, controller: AbortController): Promise<GitAvailability> {
    return await this.cancellable(controller, async signal => await this.runtime.checkGit(executable, signal))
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
    for (const controller of this.pendingTasks.values()) {
      controller.abort()
    }
    for (const controller of this.setups.values()) {
      controller.abort()
    }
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
      for (const win of this.runtime.windows.getAllWindows()) {
        if (!win.isDestroyed() && (win === this.historyWindow || this.container.windows.getMainWindowKey(win) !== undefined)) {
          win.webContents.send('git-provider-changed')
        }
      }
    }, 300)
  }

  private watchRepository (repo: GitRepository): void {
    if (this.watchers.has(repo.id)) {
      return
    }
    const paths = [...new Set([ repo.gitDir, repo.commonDir ])].flatMap(dir => [ 'HEAD', 'index', 'config', 'config.worktree', 'packed-refs', 'refs', 'shallow', 'info/grafts', 'MERGE_HEAD', 'MERGE_MSG', 'MERGE_AUTOSTASH', 'ORIG_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'sequencer', 'rebase-merge', 'rebase-apply' ].map(file => path.join(dir, file)))
    const watcher = this.runtime.watch(paths, { ignoreInitial: true, followSymlinks: false })
    watcher.on('all', () => {
      if (this.watchers.get(repo.id) === watcher) {
        this.notify()
      }
    })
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
      if (controller.signal.aborted || this.closed) {
        throw new GitError('Git integration was disabled.')
      }
      const availability = await this.probe(this.settings.executable, controller)
      if (generation !== this.generation || this.closed) {
        throw new GitError('Git settings changed or integration was disabled. Please try again.')
      }
      this.availability = availability
      if (!availability.available) {
        return availability
      }
      if (this.service !== undefined) {
        return this.availability
      }
      const service = this.runtime.createService(this.availability.executable)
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
      if (generation === this.generation && !this.closed) {
        this.service = service
        for (const repo of service.list()) {
          this.watchRepository(repo)
        }
      } else {
        await service.shutdown()
        throw new GitError('Git settings changed or integration was disabled. Please try again.')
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
    const win = this.runtime.windows.fromWebContents(event.sender)!
    const generation = this.generation
    if (request.command === 'cancel-setup') {
      this.setups.get(event.sender.id)?.abort(); return
    }
    if (request.command === 'open-guide') {
      const links = {
        ssh: 'https://docs.github.com/en/authentication/connecting-to-github-with-ssh',
        https: 'https://docs.github.com/en/get-started/git-basics/caching-your-github-credentials-in-git',
        identity: 'https://git-scm.com/book/en/v2/Getting-Started-First-Time-Git-Setup',
        signing: 'https://docs.github.com/en/authentication/managing-commit-signature-verification'
      }
      await this.runtime.openExternal(links[request.guide]); return
    }
    if (request.command === 'help') {
      await this.runtime.openExternal('https://git-scm.com/downloads')
      return
    }
    if (request.command === 'configure-executable') {
      const selection = await this.runtime.dialog.showOpenDialog(win, { title: this.runtime.trans('Select the Git executable'), properties: ['openFile'] })
      this.authorizeGeneration(event, generation)
      if (!selection.canceled && selection.filePaths.length === 1) {
        const executable = selection.filePaths[0]
        const result = await this.probe(executable, new AbortController())
        this.authorizeGeneration(event, generation)
        if (!result.available) {
          throw new GitError(result.reason ?? 'Git is unavailable.')
        }
        this.deactivate()
        const updatedGeneration = this.generation
        this.settings.executable = executable
        await this.saveSettings()
        this.authorizeGeneration(event, updatedGeneration)
      }
      return await this.initialize()
    }
    // Only Check Again/startup probes Git. An already-enabled mutation enters
    // its queue synchronously, so an immediately following Cancel cannot be
    // lost while an unnecessary version probe is still running.
    const availability = this.service === undefined || request.command === 'availability'
      ? await this.initialize()
      : this.availability
    this.authorizeGeneration(event, generation)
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
    if (request.command === 'initialize' || request.command === 'clone') {
      if (this.setups.has(event.sender.id)) {
        throw new GitError('Finish or cancel the current setup first.')
      }
      const controller = new AbortController()
      this.setups.set(event.sender.id, controller)
      const check = (): void => {
        this.authorizeGeneration(event, generation)
        if (controller.signal.aborted || this.service !== service) {
          throw new GitError('Repository setup cancelled. Any partial files have been left in place; inspect the destination before retrying.')
        }
      }
      try {
        const selection = await this.runtime.dialog.showOpenDialog(win, {
          title: this.runtime.trans(request.command === 'initialize' ? 'Select the folder to initialize' : 'Select the parent folder for the new clone'), properties: ['openDirectory']
        })
        check()
        if (selection.canceled || selection.filePaths.length !== 1) {
          return false
        }
        const selected = selection.filePaths[0]
        const destination = request.command === 'clone' ? path.join(selected, request.folderName) : selected
        const confirmation = await this.runtime.dialog.showMessageBox(win, {
          type: 'warning', title: this.runtime.trans(request.command === 'initialize' ? 'Initialize and enable this repository?' : 'Clone and enable this repository?'),
          message: destination,
          detail: (request.command === 'clone' ? `${redactGitOutput(request.url)}\n` : `${request.initialBranch}\n`) +
            this.runtime.trans('Proceed only if you trust this source and location. Git may run configured filters, hooks, SSH and credential helpers. Cloning contacts the source; no submodules are initialized. Existing repository metadata/destinations will not be overwritten. Failed or cancelled setup can leave partial files, which Zettlr will not delete.'),
          buttons: [ this.runtime.trans('Cancel'), this.runtime.trans(request.command === 'initialize' ? 'Trust and Initialize' : 'Trust and Clone') ],
          defaultId: 0, cancelId: 0, noLink: true,
          checkboxLabel: this.runtime.trans('Open the resulting folder in Zettlr'), checkboxChecked: true
        })
        check()
        if (confirmation.response !== 1) {
          return false
        }
        const repo = await this.cancellable(controller, async signal => request.command === 'initialize'
          ? await service.initialize(selected, request.initialBranch, signal)
          : await service.clone(selected, request.folderName, request.url, request.branch, signal))
        check()
        await this.enableRepository(repo, service)
        check()
        if (confirmation.checkboxChecked) {
          await this.container.commands.run('roots-add', [repo.root])
        }
        return repo
      } finally {
        if (this.setups.get(event.sender.id) === controller) {
          this.setups.delete(event.sender.id)
        }
      }
    }
    if (request.command === 'attach') {
      const selection = await this.runtime.dialog.showOpenDialog(win, { title: this.runtime.trans('Attach an existing Git repository'), properties: ['openDirectory'] })
      if (selection.canceled || selection.filePaths.length !== 1) {
        return
      }
      this.authorizeGeneration(event, generation)
      const repo = await this.cancellable(new AbortController(), async signal => await service.discover(selection.filePaths[0], signal))
      this.authorizeGeneration(event, generation)
      const confirmation = await this.runtime.dialog.showMessageBox(win, {
        type: 'warning', title: this.runtime.trans('Enable Version Control for this repository?'),
        message: repo.root,
        detail: this.runtime.trans('Enable only repositories you trust. Git operations may run hooks, filters, signing programs, and credential helpers configured by this repository. Status and commits cover the entire repository, not only the opened folder. Nothing is published automatically.'),
        buttons: [ this.runtime.trans('Cancel'), this.runtime.trans('Trust and Enable') ], defaultId: 0, cancelId: 0, noLink: true
      })
      if (confirmation.response !== 1) {
        return
      }
      this.authorizeGeneration(event, generation)
      if (this.service !== service) {
        throw new GitError('Git settings changed. Please attach the repository again.')
      }
      await this.enableRepository(repo, service)
      return repo
    }
    const repo = service.get(request.repositoryId)
    switch (request.command) {
      case 'cancel': service.cancel(repo.id); return
      case 'disable': {
        service.remove(repo.id)
        const watcher = this.watchers.get(repo.id)
        this.watchers.delete(repo.id)
        // Revoke trust before any await. Another window may explicitly reattach
        // while the old watcher is closing; never delete that new registration.
        this.settings.repositories = this.settings.repositories.filter(r => r.id !== repo.id)
        const saving = this.saveSettings()
        const closing = watcher?.close()
        this.cleanup = Promise.all([ this.cleanup, closing ]).then(() => {}).catch(() => {
          this.container.log.warning('[Git] Error while closing a repository watcher.')
        })
        await Promise.all([ saving, closing ])
        this.notify()
        return
      }
      case 'status': {
        const { status, workflow } = await service.workflowStatus(repo.id)
        const remotes = await service.remotes(repo.id)
        const branches = await service.branches(repo.id)
        const open = await this.container.documents.getOpenFilesForWorkspace(repo.root)
        return { repository: repo, status, workflow, remotes, branches, unsavedFiles: [...new Set(open.filter(file => isInsideRepository(repo.root, file) && this.container.documents.isModified(file)))] } satisfies GitSnapshot
      }
      case 'diagnostics': return await service.diagnostics(repo.id)
      case 'test-connection': {
        const preview = await service.previewTransfer({ command: 'fetch', repositoryId: repo.id, remote: request.remote, token: request.token })
        this.authorizeGeneration(event, generation)
        const choice = await this.runtime.dialog.showMessageBox(win, {
          type: 'question', title: this.runtime.trans('Test remote read access?'), message: repo.root,
          detail: `${preview.fetchUrl}\n${this.runtime.trans('This explicitly contacts the remote and may open your credential manager or SSH authentication prompt. No refs, files or remote contents are changed. Read access does not prove push permission.')}`,
          buttons: [ this.runtime.trans('Cancel'), this.runtime.trans('Test Connection') ], defaultId: 0, cancelId: 0, noLink: true
        })
        this.authorizeGeneration(event, generation)
        if (choice.response !== 1) {return false}
        await service.testConnection(repo.id, request.remote, request.token); return
      }
      case 'continue-operation': case 'abort-operation': {
        const abort = request.command === 'abort-operation'
        try {
          await service.recover(repo.id, abort ? 'abort' : 'continue', request.token, this.documentGuard(event, generation), async () => {
            const choice = await this.runtime.dialog.showMessageBox(win, {
              type: 'warning', title: this.runtime.trans('Abort unfinished Git operation?'), message: repo.root,
              detail: this.runtime.trans('Abort may discard all conflict-resolution edits, including files just saved by the editor barrier. Git may not restore changes made before an externally started operation. Copy anything you want to keep first. Nothing will be published.'),
              buttons: [ this.runtime.trans('Cancel'), this.runtime.trans('Abort and discard resolution edits') ], defaultId: 0, cancelId: 0, noLink: true
            })
            this.authorizeGeneration(event, generation)
            return choice.response === 1
          })
        } finally {this.notify()}
        return
      }
      case 'fetch': case 'pull': case 'push': case 'sync': {
        const preview = await service.previewTransfer(request)
        this.authorizeGeneration(event, generation)
        const confirmation = await this.runtime.dialog.showMessageBox(win, {
          type: 'warning', title: this.runtime.trans('Confirm Git transfer'), message: repo.root,
          detail: `${request.command}: ${preview.currentBranch ?? ''} (${preview.head?.slice(0, 12) ?? ''}) → ${request.remote}/${request.branch ?? '*'}\n${preview.fetchUrl}\n${preview.pushUrl}\n${preview.policy ?? this.runtime.trans('Ask on unconfigured divergence')}\n` +
            this.runtime.trans('This explicitly contacts the selected remote using your configured SSH/HTTPS credentials. Fetch updates remote-tracking branches only. Pull may fast-forward, merge or rebase according to Git configuration or your one-operation choice. Sync pulls, then pushes only after successful integration and editor reload. Push publishes commits only, not uncommitted/unsaved text. No automatic stash, force-push, rollback or retry.') +
            (request.publish === true ? `\n${this.runtime.trans('After a successful push, set this branch’s upstream to the selected remote branch.')}` : ''),
          buttons: [ this.runtime.trans('Cancel'), this.runtime.trans('Continue') ], defaultId: 0, cancelId: 0, noLink: true
        })
        this.authorizeGeneration(event, generation)
        if (confirmation.response !== 1) {
          return false
        }
        try {
          return await service.transfer(request, this.documentGuard(event, generation), {
            progress: step => {
              this.authorizeGeneration(event, generation)
              event.sender.send('git-provider-progress', { repositoryId: repo.id, step } satisfies GitProgress)
            },
            choosePolicy: async (): Promise<GitPullPolicy|undefined> => {
              const choice = await this.runtime.dialog.showMessageBox(win, {
                type: 'warning', title: this.runtime.trans('Local and remote histories have diverged'), message: repo.root,
                detail: this.runtime.trans('No pull policy is configured. Choose for this operation only: merge preserves both histories; rebase replays local commits and changes their IDs. Conflicts stop Sync before publication. Git configuration will not be changed.'),
                buttons: [ this.runtime.trans('Cancel'), this.runtime.trans('Merge (recommended)'), this.runtime.trans('Rebase') ], defaultId: 1, cancelId: 0, noLink: true
              })
              this.authorizeGeneration(event, generation)
              return choice.response === 1 ? 'merge' : choice.response === 2 ? 'rebase' : undefined
            }
          })
        } finally {
          this.notify()
        }
      }
      case 'history': return await service.history(repo.id, request.skip, request.path, request.revisionToken)
      case 'diff': return await service.diff(repo.id, request.path, request.target)
      case 'commit-diff': return await service.commitDiff(repo.id, request.oid)
      case 'compare-commits': return await service.compareCommits(repo.id, request.from, request.to)
      case 'open-history': this.openHistory(repo.id, request.path); return
      case 'create-branch': case 'switch-branch': case 'set-upstream': case 'set-remote': {
        const confirmation = await this.runtime.dialog.showMessageBox(win, {
          type: 'warning', title: this.runtime.trans('Confirm repository change'), message: repo.root,
          detail: request.command === 'set-remote'
            ? `${request.name}\n${redactGitOutput(request.fetchUrl ?? '')}\n${redactGitOutput(request.pushUrl ?? '')}\n${this.runtime.trans('Change local remote configuration only. Blank unchanged fields are preserved; clearing a push override uses the fetch URL. No fetch or push runs now.')}`
            : request.command === 'set-upstream'
              ? `${request.branch} → ${request.upstream ?? this.runtime.trans('No upstream')}\n${this.runtime.trans('Change local upstream configuration only. No network operation runs now.')}`
              : `${request.command === 'create-branch' ? request.name : request.ref}\n${this.runtime.trans('Switch branches after coordinating every editor window. Unsaved repository files require Save and Continue or Cancel. Staged, unstaged or untracked changes block switching; nothing is stashed or discarded. If HEAD is detached, create a branch first to retain unreferenced commits.')}`,
          buttons: [ this.runtime.trans('Cancel'), this.runtime.trans('Continue') ], defaultId: 0, cancelId: 0, noLink: true
        })
        this.authorizeGeneration(event, generation)
        if (confirmation.response !== 1) {
          return false
        }
        const guard = this.documentGuard(event, generation)
        try {
          if (request.command === 'create-branch') {
            await service.createBranch(repo.id, request.name, request.indexToken, guard)
          } else if (request.command === 'switch-branch') {
            await service.switchBranch(repo.id, request.ref, request.oid, request.indexToken, request.localName, guard)
          } else if (request.command === 'set-upstream') {
            await service.setUpstream(repo.id, request.branch, request.oid, request.upstream, request.upstreamOid)
          } else {
            await service.setRemote(repo.id, request.name, request.fetchUrl, request.pushUrl, request.configToken)
          }
        } finally {
          this.notify()
        }
        return
      }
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

  private async enableRepository (repo: GitRepository, service: GitRepositoryService): Promise<void> {
    service.register(repo)
    this.settings.repositories = [ ...this.settings.repositories.filter(r => r.id !== repo.id), repo ]
    await this.saveSettings()
    if (this.service !== service || !this.container.config.get().git.enabled) {
      return
    }
    this.watchRepository(repo)
    this.notify()
  }

  private documentGuard (event: IpcMainInvokeEvent, generation: number): GitWorkingTreeGuard {
    return async (repository, operation, signal) => {
      try {
        await this.container.documents.withWorkingTreeTransition(repository.root, async signal => {
          this.authorizeGeneration(event, generation)
          await operation(signal)
        }, signal)
      } catch (err) {
        if (err instanceof GitError) {
          throw err
        }
        throw new GitError(err instanceof Error ? err.message : 'Could not coordinate editor windows. Save affected files and try again.')
      }
    }
  }

  private openHistory (repositoryId: string, filePath?: string): void {
    if (this.historyWindow !== undefined) {
      this.historyWindow.show()
      this.historyWindow.focus()
      if (filePath === undefined) {this.historyWindow.webContents.send('git-history-select', repositoryId)} else {this.historyWindow.webContents.send('git-history-select', repositoryId, filePath)}
      return
    }
    const options: BrowserWindowConstructorOptions = {
      width: 1100, height: 750, minWidth: 650, minHeight: 450, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: this.runtime.historyPreload }
    }
    this.runtime.setWindowChrome(this.container.config, options)
    const win = this.runtime.windows.create(options)
    this.historyWindow = win
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', event => event.preventDefault())
    win.on('closed', () => {
      this.historyWindow = undefined
    })
    win.once('ready-to-show', () => win.show())
    const entry = new URL(this.runtime.historyEntry)
    if (filePath !== undefined) {entry.searchParams.set('gitFile', filePath)}
    entry.hash = repositoryId
    void win.loadURL(entry.toString()).catch(() => {
      this.container.log.error('[Git] Could not open Version Control window.')
      win.close()
    })
  }

  async shutdown (): Promise<void> {
    this.closed = true
    this.deactivate()
    this.container.config.off('update', this.onConfigChange)
    this.container.fsal.off('fsal-event', this.onFileChange)
    this.runtime.ipc.removeHandler('git-provider')
    await Promise.allSettled([...this.pendingTasks.keys()])
    await this.initializing?.catch(() => {})
    await this.cleanup
    await this.settingsWrite.catch(() => {})
  }
}
