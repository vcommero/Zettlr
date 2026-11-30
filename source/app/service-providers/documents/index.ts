import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { trans } from '@common/i18n-main'
import broadcast from '@common/util/broadcast-ipc-message'
import type { AppServiceContainer } from '../../app-service-container'
import DocumentManager from './document-manager'

export type { DocumentAuthorityIPCAPI, DocumentManagerIPCAPI, DocumentsUpdateContext } from './document-manager'

/** Bind native APIs here; authority/save/transition behavior is testable without Electron. */
export default class ElectronDocumentManager extends DocumentManager {
  constructor (container: AppServiceContainer) {
    super(container, {
      app, ipc: ipcMain, dialog,
      windows: {
        fromWebContents: contents => BrowserWindow.fromWebContents(contents),
        getAllWindows: () => BrowserWindow.getAllWindows()
      },
      openPath: async filePath => await shell.openPath(filePath),
      trans,
      broadcast
    })
  }
}
