# Git integration implementation record

Branch: `overhauled-git-integration`, created from freshly fetched
`upstream/develop` at `7422b06fd7096682b1a60fb3b4ea13df7c76c238`.

## Agreed product contract

- Optional, disabled by default; enable and trust repositories individually.
- Use user-installed Git, not a bundled executable or Git implementation.
- Disabled Git controls with installation help, executable configuration, and
  Check Again when Git is missing. Editing must continue normally.
- Sidebar for status/staging/commits, dedicated resizable history/diff window.
- Complete target scope: attach/init/clone, remotes/upstreams, branches,
  status/history/graph/diffs, staging/unstaging/committing, fetch/pull/push/sync,
  conflict continue/abort, guided SSH/HTTPS credential-manager setup.
- VS Code-style workflow: Sync pulls then pushes; no implicit commits, stashes,
  force pushes, credential storage, or background network activity.
- Respect existing index contents, signing, hooks (only in trusted repositories),
  and external Git clients. Saved-file diffs are distinct from unsaved buffers.
- Local application settings only, not repository configuration for opt-in/trust.
- Existing worktrees and multiple repositories must work. No plugin framework,
  hunk staging, rendered Markdown diff, or worktree-management UI required.

## Milestones (sequencing, not reduced scope)

**Current position:** Foundation is complete. Inspection and Local authoring are
partially implemented; their remaining UX/validation work is listed below.
The document/autosave safety barrier for repository operations is implemented;
init/clone, branch/remote editing and remote Git operations are not implemented.
Hardening is in progress. A committed checkpoint is not necessarily a completed milestone.
Checked subitems mean implemented/tested as described, not platform release approval.

- [x] Foundation: typed contracts, bounded/cancellable runner, executable discovery,
  runtime-validated IPC, repository registry and trust.
  - [x] Optional enablement, missing-Git controls, native trust/setup dialogs.
  - [x] Typed CLI/IPC boundary, repository registry and worktree discovery.
  - [x] Cancellation, bounded output, operation queue and provider lifecycle tests.
- [ ] Inspection: sidebar, refresh, history window, graph, diffs, worktrees.
  - [x] Sidebar status, branch/upstream/remotes display and targeted refresh.
  - [x] Read-only history window, basic graph, file filter and unified source diffs.
  - [x] Multiple repositories/worktrees and stale-page protection.
  - [ ] Side-by-side/word-level and commit-pair comparisons; file-context entry point.
  - [ ] Real Electron/UI validation and large-list scalability.
- [ ] Local authoring: explicit stage/unstage, exact-index commits, stale-index
  checks, identity/signing diagnostics, preservation of unsaved buffers.
  - [x] Explicit file staging/unstaging, unborn HEAD, renames and partial staging.
  - [x] Exact-index commits, stale-index/HEAD checks and commit-message drafts.
  - [x] Saved-file/unsaved-buffer distinction; Git failures displayed without
    bypassing hooks or signing.
  - [ ] Guided/actionable identity and signing diagnostics beyond Git's error text.
  - [ ] Real multi-window/editor validation of the local-authoring workflow.
- [ ] Repository operations: init/clone, remote configuration, branch operations,
  cross-window document/autosave barrier.
  - [x] Cross-window document/autosave safety barrier, with headless integration
    and real CodeMirror synchronization tests (real GUI validation still pending).
  - [ ] Initialize/clone, remote editing, branch creation/switching and upstream setup.
    **Next functional checkpoint:** repository setup/branch services and UI, using the barrier.
- [ ] Remote workflows: fetch/pull/push/sync, upstream selection, configured pull
  policy, conflict lifecycle and guided authentication.
  - [x] Introductory SSH/HTTPS authentication help (not the complete guided setup).
  - [ ] Fetch/pull/push/sync, publish/upstream prompts and pull-policy handling.
  - [ ] Conflict continue/abort and complete authentication guidance/diagnostics.
- [ ] Hardening: accessibility, translations, performance, tests and packaging.
  - [x] Automated runner/service/store/provider tests and main/renderer build smoke checks.
  - [x] Document-safety tests, including a real disposable Git checkout and two simulated windows.
  - [ ] Remote integration tests as those features are implemented.
  - [ ] Accessibility, translation completion, performance and real GUI/platform/package checks.

### Committed checkpoints

| Commit | Delivered checkpoint | Milestone coverage |
| --- | --- | --- |
| `ff046f351` | Optional Git foundation, basic inspection and local commits | Foundation; partial Inspection and Local authoring |
| `377541b7d` | Provider authorization/lifecycle safety and regression tests | Foundation/Hardening support |
| `65165784b` | History-pagination consistency and regression tests | Inspection/Hardening support |
| Commit containing the document-safety checkpoint below | Cross-window document/autosave barrier | Repository operations/Hardening support |

Latest recorded full-suite result: **521 passed**. This does not replace the
outstanding real GUI/platform validation. See checkpoint sections below for the
commands and validation performed at each stage.

## Safety gate for remaining working-tree operations

The document manager now provides `withWorkingTreeTransition()` to coordinate
**all** editor windows: flush pending edits, drain saves, resolve unsaved buffers,
suspend autosave, block new edits, explicitly reload surviving files and close
deleted/renamed-away paths, and release guards in failure paths. Failed reloads
remain read-only instead of being permitted to overwrite the new working tree.
Checkout/pull/merge/rebase/abort are still unexposed. Future Git-provider operations
must acquire their repository queue, call this main-only barrier, and revalidate
Git's working-tree/index state **inside** its operation callback before mutation.
Do not invoke it from an application-command/document-provider request, which
the barrier itself drains. Do not add an IPC endpoint accepting arbitrary callbacks.
Merely calling `isClean()` or relying on watcher notifications is insufficient.
Do not silently stash or discard changes. Stop Sync before push on any failure.

## Resuming work

Reread this file, current diffs, relevant code, and applicable instructions.
Never replay completed branch creation/fetches without checking current state.
Use disposable repositories and local bare remotes for tests, not this checkout
or real user repositories. Record actual commands/results below, and do not
represent partial implementation as the completed feature.

## Implemented checkpoint (2026-11-29)

This is **partial implementation**, not the completed feature. The foundation,
inspection and local-authoring checkpoint is committed separately from subsequent
milestones on the requested branch. No push has been made. Each completed
milestone should have its own commit so it can be reverted independently.

### Available functionality

- Advanced preferences → Version Control enables the sidebar. Directory properties
  also offer **Set Up Version Control…**. Global disable stops activity; re-enable
  retains locally trusted repositories. Per-repository Disable forgets trust.
- Git 2.31+ discovery through absolute PATH entries or a native executable picker;
  missing-Git help, Check Again, and disabled attach controls.
- Native folder picker followed by an explicit trust dialog. Local trusted roots
  and executable override are stored in `userData/git-repositories.json`, separately
  from renderer-writable general config. No repository files hold opt-in settings.
- Containing-repository and linked-worktree discovery, multiple repositories,
  branch/upstream/ahead-behind display, redacted remote display and full-repo status.
- File staging/unstaging, including unborn HEAD and renames, and index-only commits.
  Commits require the index/HEAD token from the reviewed status and never stage all.
  Unsaved buffers are not read or saved by these operations. Commit drafts survive
  sidebar navigation within the window. Git identity/signing errors are displayed;
  hooks/signing are never silently disabled.
- Read-only history window with 50-commit pages, parent-aware graph, branch/ref
  labels, file-path history filter, commit patch/stat summaries and saved-file diffs.
  Sidebar also has source previews. Binary/large untracked files have summaries;
  oversized Git output returns a bounded-output error instead of blocking the UI.
- Shared-common-directory operation queue across worktrees/windows; cancellation,
  time/output limits, process-tree termination, literal pathspecs, inherited Git
  environment cleanup, disabled fsmonitor/external diff/textconv, validated IPC.
- Debounced targeted metadata watchers plus FSAL events, focus/manual refresh.
  No recursive object-database watching and no background network activity.
- Introductory SSH/HTTPS authentication guidance (not yet a full setup wizard).

### Code map

- `source/types/common/git.ts`: shared serializable IPC contracts.
- `source/app/service-providers/git/`: Electron provider, isolated CLI runner,
  repository services, operation coordinator, parsers and request validation.
- `source/pinia/git.ts`: renderer store and typed requests.
- `source/win-main/sidebar/VersionControlTab.vue`: setup/status/stage/commit UI.
- `source/common/vue/git/GitSetup.vue`: setup controls/authentication introduction.
- `source/win-git/`: separate read-only history/diff renderer, registered in Forge.
- `source/common/util/git-graph.ts`: graph layout; pages append before relayout.
- `source/app/service-providers/documents/document-manager.ts`: document authority,
  serialized saves and transition integration; `documents/index.ts` binds Electron
  APIs through `document-runtime.ts` so tests exercise the actual implementation.
- `documents/working-tree-transition.ts`, `documents/transition-clients.ts`:
  main-side state machine, I/O drain and all-window acknowledgement barrier.
- `source/common/modules/markdown-editor/transition-registry.ts`, `plugins/remote-doc.ts`,
  `plugins/transition-guard.ts`: visible/hidden/retiring editor coordination,
  acknowledged synchronization and programmatic-edit blocking.
- `source/win-main/document-transition-bridge.ts`: renderer handshake installed
  before Vue mounts; `source/types/common/document-transition.ts`: wire contracts.
- `test/git/`: disposable-repository, parser/queue/security, renderer-store,
  document-manager/barrier and real CodeMirror synchronization tests.

### Remaining work, in suggested order

1. Provider-level platform-boundary regression tests are implemented (see the
   checkpoint below). Real Electron/native-dialog and manual UI testing remain.
2. The document/autosave barrier is implemented and tested (checkpoint below).
   Real Electron multi-window/native-dialog validation remains, and every future
   working-tree-changing Git operation must be wired through it. Saved versions
   are now marked only after successful I/O; saves are serialized and explicitly
   drained, and buffer identities fence old editor messages after reconciliation.
3. Add initialize/clone, remote fetch/push URL editing, branch lists/create/switch,
   tracking/upstream selection. Use explicit native confirmation for new repository
   operations, constrain clone protocols, never clobber a destination, and report
   partial clone state without blindly deleting it. Add local-bare-remote tests.
4. Fetch/pull/push/sync and publish-branch workflow. Respect configured pull policy;
   prompt merge/rebase on divergence without configuration; recommend merge. Sync
   pulls then pushes only after successful integration, with step-level progress.
5. Merge/rebase conflict detection, continue and abort behind the document barrier.
   **Current commits deliberately reject ongoing merges/rebases/cherry-picks.**
   Conflict files can be inspected/staged, but completion currently requires an
   external Git client. Do not remove this guard without implementing the lifecycle.
6. Complete guided credential-manager/SSH setup, actionable identity/signing and
   authentication diagnostics, explicit connection tests (never store credentials).
7. Finish inspection UX: side-by-side and word-level diffs, arbitrary commit-pair
   comparisons, current-file context action, file history following renames, optional
   decorations/gutters, and scalable/virtualized lists. History pagination now
   rejects stale pages after ref/HEAD or shallow/graft ancestry changes.
8. Release checks: accessibility, translations (runner errors currently English),
   large repositories, multi-window interaction, minimum supported Git, packaged
   Git discovery, Windows/macOS signing/credentials/cancellation. UI automation and
   a complete application package/runtime smoke test have not been performed.

### Validation actually run

Dependencies were already installed. The system `yarn` is 1.22.22 while the repo
declares Yarn 4; used existing `node_modules/.bin` equivalents, without reinstalling
dependencies or changing the lockfile.

- Focused core Git tests: **25 passed** (before the 4 additional store tests).
- Full suite: `TMPDIR="$PWD/.yarn" ./node_modules/.bin/mocha --inline-diffs`:
  **451 passed**, including all 29 Git/store tests.
- `./node_modules/.bin/vue-tsc --noEmit`: passed.
- Full `./node_modules/.bin/eslint`: **0 errors, 98 warnings** in existing code.
  Focused lint for the added Git source files: no errors or warnings.
- Webpack API smoke build using `webpack.renderer.config.js`, development/web
  target and entries `source/win-git/index.ts` / `source/win-main/index.ts`:
  passed, writing only to ignored `.yarn/git-renderer-smoke/`.
- Webpack API main-process smoke build using `webpack.main.config.js` and the
  electron-main target: passed, with one optional `shescape` dependency warning
  (`@ericcornelissen/lregexp` not installed). Output: `.yarn/git-main-smoke/`.
- `git diff --check`: passed.
- First full test attempt failed only because two existing database-loader tests
  write to read-only `/tmp`; the workspace-local TMPDIR rerun passed. No test code
  outside the new Git suites was modified to work around that environment issue.
- No interactive GUI or platform packaging validation claimed. This environment
  has no active DISPLAY. Windows taskkill behavior remains untested on Windows.

Tests create isolated HOME/config and repositories under `.yarn/zettlr-git-test-*`
and remove them afterward. No user repositories/remotes are used as test fixtures.

## Provider-safety milestone (2026-11-29)

- First milestone: `ff046f351` — optional repository inspection and local commits.
- Separated production Electron bindings (`git/index.ts`) from provider lifecycle
  (`git/git-provider.ts`) through a typed `git/runtime.ts` boundary. Tests run the
  actual IPC dispatch, settings and lifecycle code with fake platform services;
  these are not a substitute for an Electron runtime smoke test.
- Added 25 provider tests covering sender/frame rejection, destroyed windows,
  missing Git, native-dialog cancellation, persisted/restored/revoked trust,
  executable replacement, malformed settings, repository-identity changes,
  history-window reuse/navigation restrictions, debounced notifications,
  cancellation, shutdown draining, concurrent reattachment and error privacy.
- Fixed destroyed-window authorization and stale executable-validation results
  after disable/re-enable. Pending native setup flows are generation-checked;
  disabled/shut-down integration cannot be resurrected by late results. Version
  probes/discovery accept cancellation and shutdown waits for tracked work.
- Validation: full suite **476 passed** with workspace-local TMPDIR; type checking
  passed; focused Git source lint passed; main-process webpack smoke build passed
  with the same optional shescape dependency warning noted above.
- The next critical functional milestone is still the cross-window document and
  autosave safety barrier. Checkout/pull/sync remain unexposed until it is tested.

## History-pagination milestone (2026-11-29)

- Previous checkpoint: `377541b7d` — provider authorization/lifecycle safety.
- History pages now carry a revision token scoped to repository, file filter,
  ref names/tips, HEAD and shallow/graft ancestry metadata. Subsequent pages must
  supply the token. Ref/ancestry changes require Refresh instead of silently
  skipping or duplicating commits. Each log request uses resolved OIDs via stdin,
  not live ref names, and verifies the fingerprint again after traversal.
- File history stays scoped to current HEAD; repository history includes all
  branches/tags. History no longer scans working-tree status/the index to load
  commits. Shallow/graft metadata has bounded streaming reads and is watched for
  refresh notifications. Renderer disables further paging on a stale page and
  discards responses arriving after unmount.
- Added six disposable-repository tests: external commits and label changes,
  concurrent ref mutation during traversal, shallow ancestry changes, cursor
  binding/validation, working-tree changes without commits, and all-ref versus
  current-file scope (including annotated/non-commit tags).
- Validation: full suite **482 passed**, type checking and focused source lint
  passed; main/history renderer webpack smoke build passed. Checkout/remote
  workflows and real GUI/platform validation still remain.

## Document-safety checkpoint (2026-11-29)

- Previous checkpoint: `f84b9d124` — reconciled milestone checklist. This commit
  implements the safety-barrier subitem of Repository operations, not that entire
  milestone. Init/clone, branch/remote editing and fetch/pull/push/sync remain next.
- Added a main-only working-tree transition with all-window Prepare/Reload
  acknowledgements, sender/session/frame checks, timeout/cancellation, serialized
  save queues and explicit I/O/application-command draining. Editors, tab changes,
  application commands and normal window closing pause during the transition.
  Late native quit/discard responses cannot act on newer buffer generations.
- All registered editors, including hidden and retiring instances, freeze before
  flushing in-flight/unconfirmed collaborative updates. Read-only protection also
  blocks programmatic local edits, while allowing remote acknowledgements/rebases.
  Background pull listeners are cancelled on pause/destruction and query current
  state after subscribing so updates accepted during a pause cannot be stranded.
- Save and Continue/Cancel never discards or stashes. Only repository buffers are
  saved/reloaded; unrelated unsaved buffers remain intact. Save completion marks
  the captured version saved only after successful disk I/O, preserving newer
  edits and failed-write dirtiness. Divergent dirty symlink aliases fail closed.
- After attempted mutations (including partial failure/cancellation), invalidate
  old buffer identities, explicitly reload actual disk state regardless of mtime,
  and close deleted/renamed-away files without stale text recreating them. Release
  guards in finally paths; affected failed/pending/unreached reloads stay read-only.
- The document-manager core now has injected native bindings so tests run the
  actual authority/save/barrier methods without loading Electron. Existing public
  document-provider types remain re-exported from their original import path.
- Added **39 tests**: 15 transition/queue/acknowledgement/registry tests, 15 actual
  document-manager integration tests (two simulated windows and a disposable real
  Git checkout), 6 real CodeMirror synchronization tests, and 3 IPC-listener tests.
- Full suite: `TMPDIR="$PWD/.yarn" ./node_modules/.bin/mocha --inline-diffs`:
  **521 passed**. `./node_modules/.bin/vue-tsc --noEmit` passed. Focused changed-source
  ESLint: **0 errors, 4 existing warnings** in the editor extension set/MainEditor.
  Main/history renderer and main-process Webpack API smoke builds passed, using
  ignored `.yarn/git-renderer-smoke/` and `.yarn/git-main-smoke/` outputs. The main
  build retains the previously recorded optional shescape/lregexp warning.
  `git diff --check` passed. No dependency or lockfile changes were needed.
- No real Electron GUI, interactive native-dialog, packaging, or Windows/macOS
  validation is claimed. No actual checkout/pull controls are exposed yet; future
  callers must revalidate Git state inside this barrier and preserve repository
  queue/dirty-index safety checks. Tests never mutate this checkout's working tree
  or contact user remotes as fixtures.
