import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { watch } from 'chokidar'
import { trans } from '@common/i18n-main'
import type { AppServiceContainer } from '../../app-service-container'
import setWindowChrome from '../windows/set-window-chrome'
import GitProvider from './git-provider'
import { checkGit, GitRunner } from './git-runner'
import { RepositoryService } from './repository-service'

/** Production bindings; the provider lifecycle is testable without loading Electron. */
export default class ElectronGitProvider extends GitProvider {
  constructor (container: AppServiceContainer) {
    super(container, {
      userDataPath: () => app.getPath('userData'),
      ipc: ipcMain,
      windows: {
        fromWebContents: contents => BrowserWindow.fromWebContents(contents),
        getAllWindows: () => BrowserWindow.getAllWindows(),
        create: options => new BrowserWindow(options)
      },
      dialog,
      openExternal: async url => await shell.openExternal(url),
      watch,
      trans,
      setWindowChrome,
      checkGit,
      createService: executable => new RepositoryService(new GitRunner(executable)),
      historyEntry: GIT_WEBPACK_ENTRY,
      historyPreload: GIT_PRELOAD_WEBPACK_ENTRY
    })
  }
}
