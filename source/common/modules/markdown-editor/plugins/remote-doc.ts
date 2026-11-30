/**
 * @ignore
 * BEGIN HEADER
 *
 * Contains:        Remote Document
 * CVM-Role:        Utility
 * Maintainer:      Hendrik Erz
 * License:         GNU GPL v3
 *
 * Description:     This module defines a set of functions required by the
 *                  editor to retrieve, update, and sync with the document
 *                  provider.
 *
 * END HEADER
 */

// This plugin implements remote callbacks that keep the editor's document in
// sync with a central authority
import {
  type Update,
  sendableUpdates,
  receiveUpdates,
  collab,
  getSyncedVersion
} from '@codemirror/collab'
import { ChangeSet, StateEffect, type Extension } from '@codemirror/state'
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import { configField } from '../util/configuration'

export type PullUpdateCallback = (filePath: string, version: number, documentId?: string, signal?: AbortSignal) => Promise<Update[]|false>
export type PushUpdateCallback = (filePath: string, version: number, updates: Update[], documentId?: string) => Promise<boolean>

export const reloadStateEffect = StateEffect.define<boolean>()

interface RemoteControl {
  suspend: () => void
  resume: () => void
  flush: () => Promise<void>
}
const controls = new WeakMap<EditorView, RemoteControl>()

export function suspendDocumentSync (view: EditorView): void { controls.get(view)?.suspend() }
export function resumeDocumentSync (view: EditorView): void { controls.get(view)?.resume() }
export async function flushDocumentSync (view: EditorView): Promise<void> {
  const control = controls.get(view)
  if (control === undefined) {throw new Error('The editor is not ready to synchronize.')}
  await control.flush()
}

/** Event-driven background synchronization plus explicit, acknowledged transition flush. */
export function hookDocumentAuthority (
  filePath: string,
  startVersion: number,
  pullUpdates: PullUpdateCallback,
  pushUpdates: PushUpdateCallback,
  synchronize?: PullUpdateCallback,
  documentId?: string
): Extension {
  const plugin = ViewPlugin.fromClass(class implements RemoteControl {
    private pushing: Promise<void>|undefined
    private pulling = false
    private pullAbort: AbortController|undefined
    private paused = false
    private destroyed = false
    private pushTimer: ReturnType<typeof setTimeout>|undefined
    private pullTimer: ReturnType<typeof setTimeout>|undefined

    constructor (private readonly view: EditorView) {
      controls.set(view, this)
      this.backgroundPull()
    }

    suspend (): void { this.paused = true; this.pullAbort?.abort() }
    resume (): void {
      this.paused = false
      this.backgroundPull()
      void this.push().catch(err => console.error('Pushing updates failed', err))
    }
    update (update: ViewUpdate): void {
      if (update.docChanged) {void this.push().catch(err => console.error('Pushing updates failed', err))}
    }

    private async push (force = false): Promise<void> {
      if (this.destroyed || (this.paused && !force)) {return}
      if (this.pushing !== undefined) {return await this.pushing}
      const updates = sendableUpdates(this.view.state)
      if (updates.length === 0) {return}
      const version = getSyncedVersion(this.view.state)
      const serialized = updates.map(u => ({ clientID: u.clientID, changes: u.changes.toJSON() }))
      const pending = (async () => { await pushUpdates(filePath, version, serialized, documentId) })()
      this.pushing = pending
      try { await pending } finally {
        this.pushing = undefined
        if (!this.destroyed && !this.paused) {
          clearTimeout(this.pushTimer)
          this.pushTimer = setTimeout(() => { void this.push().catch(err => console.error('Pushing updates failed', err)) }, 100)
        }
      }
    }

    private apply (version: number, updates: Update[]|false): void {
      if (this.destroyed) {throw new Error('The editor closed while synchronizing.')}
      if (getSyncedVersion(this.view.state) !== version) {return} // Late background response.
      if (updates === false) {throw new Error('The document changed identity or cannot synchronize. Keep editor contents and reopen only after preserving unsaved edits.')}
      if (updates.length > 0) {
        const deserialized = updates.map(u => ({ clientID: u.clientID, changes: ChangeSet.fromJSON(u.changes) }))
        this.view.dispatch(receiveUpdates(this.view.state, deserialized))
      }
    }

    async flush (): Promise<void> {
      if (synchronize === undefined) {throw new Error('This document authority does not support an immediate flush.')}
      for (let attempt = 0; attempt < 50; attempt++) {
        if (this.destroyed) {throw new Error('The editor closed while synchronizing.')}
        await this.pushing
        await this.push(true)
        const version = getSyncedVersion(this.view.state)
        this.apply(version, await synchronize(filePath, version, documentId))
        if (sendableUpdates(this.view.state).length === 0) {return}
      }
      throw new Error('The editor could not confirm all pending changes. No working-tree operation can start.')
    }

    private backgroundPull (): void {
      if (this.destroyed || this.paused || this.pulling) {return}
      this.pulling = true
      const controller = new AbortController()
      this.pullAbort = controller
      const version = getSyncedVersion(this.view.state)
      void pullUpdates(filePath, version, documentId, controller.signal).then(updates => {
        if (this.destroyed || this.paused || filePath !== this.view.state.field(configField).metadata.path) {return}
        if (updates === false && sendableUpdates(this.view.state).length === 0) {
          this.view.dispatch({ effects: reloadStateEffect.of(true) })
        } else {this.apply(version, updates)}
      }).catch(err => console.error('Pulling updates failed; editor contents retained', err)).finally(() => {
        this.pulling = false
        if (!this.destroyed && !this.paused) {
          this.pullTimer = setTimeout(() => this.backgroundPull(), 100)
        }
      })
    }

    destroy (): void {
      this.destroyed = true
      this.pullAbort?.abort()
      clearTimeout(this.pushTimer)
      clearTimeout(this.pullTimer)
      controls.delete(this.view)
    }
  })
  return [ collab({ startVersion }), plugin ]
}
