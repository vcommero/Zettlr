import type { BrowserWindow, BrowserWindowConstructorOptions, WebContents, IpcMain, Dialog } from 'electron'
import type { watch } from 'chokidar'
import type { GitAvailability } from '@dts/common/git'
import type { RepositoryService } from './repository-service'
import type ConfigProvider from '../config'

/** Public service API, not its private queue/runner implementation. */
export type GitRepositoryService = Pick<RepositoryService, keyof RepositoryService>

/** Platform boundaries injected by index.ts; no Electron imports at test runtime. */
export interface GitProviderRuntime {
  userDataPath: () => string
  ipc: Pick<IpcMain, 'handle'|'removeHandler'>
  windows: {
    fromWebContents: (contents: WebContents) => BrowserWindow|null
    getAllWindows: () => BrowserWindow[]
    create: (options: BrowserWindowConstructorOptions) => BrowserWindow
  }
  dialog: Pick<Dialog, 'showOpenDialog'|'showMessageBox'>
  openExternal: (url: string) => Promise<void>
  watch: typeof watch
  trans: (message: string) => string
  setWindowChrome: (config: ConfigProvider, options: BrowserWindowConstructorOptions) => void
  checkGit: (override: string, signal?: AbortSignal) => Promise<GitAvailability>
  createService: (executable: string) => GitRepositoryService
  historyEntry: string
  historyPreload: string
}
