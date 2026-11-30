import type { App, Dialog, IpcMain, BrowserWindow, WebContents } from 'electron'

export interface DocumentManagerRuntime {
  app: Pick<App, 'getPath'|'on'|'quit'>
  ipc: Pick<IpcMain, 'handle'|'removeHandler'>
  dialog: Pick<Dialog, 'showMessageBox'|'showErrorBox'>
  windows: {
    fromWebContents: (contents: WebContents) => BrowserWindow|null
    getAllWindows: () => BrowserWindow[]
  }
  openPath: (filePath: string) => Promise<string>
  trans: (message: string, ...substitutions: string[]) => string
  broadcast: (channel: string, ...args: unknown[]) => void
}
