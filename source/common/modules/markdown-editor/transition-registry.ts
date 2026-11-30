/** Renderer-wide registry includes hidden tabs and detached editors pending disposal. */
export interface TransitionEditor {
  affected?: (paths: string[]) => boolean
  freeze: () => void
  flush: () => Promise<void>
  reload: (paths: string[], removedPaths: string[]) => Promise<void>
  release: (safe: boolean) => void
}

export class EditorTransitionRegistry {
  private readonly editors = new Set<TransitionEditor>()
  private readonly failed = new Set<TransitionEditor>()
  private readonly reloaded = new Set<TransitionEditor>()
  private active: string|undefined
  private revision = 0

  register (editor: TransitionEditor): () => void {
    this.editors.add(editor)
    this.revision++
    if (this.active !== undefined) {editor.freeze()}
    return () => { this.editors.delete(editor); this.failed.delete(editor); this.reloaded.delete(editor); this.revision++ }
  }

  async prepare (id: string): Promise<void> {
    if (this.active !== undefined && this.active !== id) {throw new Error('Another editor transition is active.')}
    this.active = id
    this.reloaded.clear()
    for (const editor of this.editors) {editor.freeze()}
    // Editors loading during preparation must join the same acknowledgement.
    let revision: number
    do {
      revision = this.revision
      await Promise.all([...this.editors].map(async editor => await editor.flush()))
      if (this.active !== id) {throw new Error('Editor coordination was cancelled.')}
    } while (revision !== this.revision)
  }

  async reconcile (id: string, paths: string[], removedPaths: string[] = []): Promise<void> {
    if (this.active !== id) {throw new Error('Editor transition is no longer active.')}
    const outcomes = await Promise.allSettled([...this.editors].map(async editor => {
      this.failed.add(editor) // Pending reloads are unsafe too, if main times out.
      await editor.reload(paths, removedPaths)
      this.failed.delete(editor)
      this.reloaded.add(editor)
      if (this.active === undefined) {editor.release(true)}
    }))
    if (outcomes.some(outcome => outcome.status === 'rejected')) {throw new Error('An editor could not reload and will remain read-only. Reopen that file before editing.')}
  }

  release (id: string, changedPaths: string[] = []): void {
    if (this.active !== id) {return}
    this.active = undefined
    for (const editor of this.editors) {
      if (changedPaths.length > 0 && (editor.affected?.(changedPaths) ?? true) && !this.reloaded.has(editor)) {
        this.failed.add(editor)
      }
      editor.release(!this.failed.has(editor))
    }
  }
}

export const editorTransitions = new EditorTransitionRegistry()
