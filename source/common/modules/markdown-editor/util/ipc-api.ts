/**
 * @ignore
 * BEGIN HEADER
 *
 * Contains:        IPC API
 * CVM-Role:        Utility Function
 * Maintainer:      Hendrik Erz
 * License:         GNU GPL v3
 *
 * Description:     This file specifies the API to communicate with the central
 *                  document authority via an IPC bridge (used for Electron).
 *
 * END HEADER
 */

import { DP_EVENTS, type DocumentType } from '@dts/common/documents'
import { type Update } from '@codemirror/collab'
import { type DocumentAuthorityAPI } from '..'
import type { DocumentAuthorityIPCAPI } from 'source/app/service-providers/documents'

const ipcRenderer = window.ipc

async function synchronize (filePath: string, version: number, documentId?: string): Promise<false|Update[]> {
  return await ipcRenderer.invoke('documents-authority', {
    command: 'pull-updates', payload: { filePath, version, documentId }
  } satisfies DocumentAuthorityIPCAPI)
}

async function pullUpdates (filePath: string, version: number, documentId?: string, signal?: AbortSignal): Promise<false|Update[]> {
  // Requests new updates from the authority. It may be that the returned
  // promise pends for minutes or even hours -- until new changes are available.
  // Notice how we're not returning the promise from the IPC channel. The reason
  // is mainly to prevent pollution -- I don't want to try out what happens if
  // a dozen IPC calls are hanging in the air with no resolution in sight.
  return await new Promise((resolve, reject) => {
    const abort = (): void => { stopListening(); signal?.removeEventListener('abort', abort); resolve([]) }
    const request = (): void => {
      ipcRenderer.invoke('documents-authority', {
        command: 'pull-updates',
        payload: { filePath, version, documentId }
      } as DocumentAuthorityIPCAPI)
        .then((result: false|Update[]) => {
          if (result !== false && result.length === 0) {return}
          // Clean up to not pollute the event listener with millions of callbacks
          stopListening()
          signal?.removeEventListener('abort', abort)
          resolve(result)
        })
        .catch(err => { stopListening(); signal?.removeEventListener('abort', abort); reject(err) })
    }
    // Subscribe BEFORE checking current state. Updates can arrive while sync is
    // paused or between background pulls; waiting only for the next event would
    // strand an already-accepted edit (including the client's own acknowledgement).
    const stopListening = ipcRenderer.on('documents-update', (evt, payload) => {
      const { event, context } = payload
      if (event === DP_EVENTS.CHANGE_FILE_STATUS && context?.filePath === filePath) {request()}
    })
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted === true) {abort()} else {request()}
  })
}

async function pushUpdates (filePath: string, version: number, updates: Update[], documentId?: string): Promise<boolean> {
  // Submits new updates to the authority, returns true if successful
  return await ipcRenderer.invoke('documents-authority', {
    command: 'push-updates',
    payload: { filePath, version, updates, documentId }
  } as DocumentAuthorityIPCAPI)
}

async function fetchDoc (filePath: string): Promise<{ content: string, type: DocumentType, startVersion: number, documentId: string }> {
  // Fetches a fresh document
  return await ipcRenderer.invoke('documents-authority', {
    command: 'get-document',
    payload: { filePath }
  } as DocumentAuthorityIPCAPI)
}

/**
 * This API can be passed in to an instance of MainEditor to allow it to
 * communicate with the central document authority via an IPC bridge.
 *
 * @var {DocumentAuthorityAPI}
 */
export const documentAuthorityIPCAPI: DocumentAuthorityAPI = {
  fetchDoc,
  pushUpdates,
  pullUpdates,
  synchronize
}
