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

**Current position:** All five functional milestones are implemented: Foundation,
Inspection, Local authoring, Repository operations and Remote workflows. Hardening
has automated/component/localization/performance coverage and a validated Linux
production package with real two-window/native-dialog fixtures. It remains **open**
for broader platform/manual acceptance, human translation review and actual
credential/signing validation. See
`GIT_INTEGRATION_RELEASE_CHECKLIST.md` for the remaining release gate.
Checked implementation items are not a claim of platform release approval.

- [x] Foundation: typed contracts, bounded/cancellable runner, executable discovery,
  runtime-validated IPC, repository registry and trust.
  - [x] Optional enablement, missing-Git controls, native trust/setup dialogs.
  - [x] Typed CLI/IPC boundary, repository registry and worktree discovery.
  - [x] Cancellation, bounded output, operation queue and provider lifecycle tests.
- [x] Inspection: sidebar, refresh, history window, graph, diffs, worktrees.
  - [x] Sidebar status, branch/upstream/remotes display and targeted refresh.
  - [x] Read-only history window, basic graph, file filter and unified source diffs.
  - [x] Multiple repositories/worktrees and stale-page protection.
  - [x] Side-by-side/word-level and commit-pair comparisons; file-context entry point and rename following.
  - [x] Virtualized commit/diff rows with accessible complete-source/list alternatives and explicit limits.
- [x] Local authoring: explicit stage/unstage, exact-index commits, stale-index
  checks, identity/signing diagnostics, preservation of unsaved buffers.
  - [x] Explicit file staging/unstaging, unborn HEAD, renames and partial staging.
  - [x] Exact-index commits, stale-index/HEAD checks and commit-message drafts.
  - [x] Saved-file/unsaved-buffer distinction; Git failures displayed without
    bypassing hooks or signing.
  - [x] Actionable identity/signing errors, offline configuration diagnostics and official setup guides.
- [x] Repository operations: init/clone, remote configuration, branch operations,
  cross-window document/autosave barrier.
  - [x] Cross-window document/autosave safety barrier, with headless integration,
    real CodeMirror synchronization and packaged Linux two-window checks.
  - [x] Initialize/clone with native trust/destination selection and optional folder opening.
  - [x] Remote fetch/push URL editing, local/remote branch lists, guarded branch
    creation/switching and upstream configuration. Advanced inherited/multi-URL
    remote editing remains external; real GUI/platform approval is under Hardening.
- [x] Remote workflows: fetch/pull/push/sync, upstream selection, configured pull
  policy, conflict lifecycle and guided authentication.
  - [x] Introductory SSH/HTTPS authentication help (not the complete guided setup).
  - [x] Fetch/pull/push/sync, publish/upstream prompts and pull-policy handling.
  - [x] Conflict/unfinished-operation detection and stopping Sync before publication.
  - [x] Conflict continue/abort through the document barrier, with destructive abort confirmation.
  - [x] Guided SSH/HTTPS setup, offline configuration diagnostics and confirmed read-access tests.
- [ ] Hardening: accessibility, translations, performance, tests and packaging.
  - [x] Automated runner/service/store/provider tests and main/renderer build smoke checks.
  - [x] Document-safety tests, including a real disposable Git checkout and two simulated windows.
  - [x] Repository-operation tests, including local bare-remote clone and guarded branch switching.
  - [x] Local bare-remote transfer tests, including divergence, conflicts and failed editor reloads.
  - [x] Conflict continue/abort tests, including actual Git/document-manager integration.
  - [x] Reproducible JSDOM and isolated Linux Electron/Chromium component checks.
  - [x] Bounded file pages/visible rows, stale-response fencing and scalable ignored-path lookup.
  - [x] Git template/error extraction and English/reference catalogs; PO checks.
  - [x] Approved main-build retry and fresh Linux x64 production package, including the reload fix.
  - [x] Packaged Linux real two-window editing, native Cancel/Save, branch reload and missing-Git regression.
  - [x] Packaged Linux local-remote transfers, conflicted Sync, merge Continue and rebase Abort with real editors.
  - [ ] Complete supported-platform application/native-dialog/manual acceptance matrix.
  - [ ] Accessibility/human-translation audits, large real repositories and supported-platform acceptance.

### Committed checkpoints

| Commit | Delivered checkpoint | Milestone coverage |
| --- | --- | --- |
| `ff046f351` | Optional Git foundation, basic inspection and local commits | Foundation; partial Inspection and Local authoring |
| `377541b7d` | Provider authorization/lifecycle safety and regression tests | Foundation/Hardening support |
| `65165784b` | History-pagination consistency and regression tests | Inspection/Hardening support |
| `9be6282a1` | Cross-window document/autosave barrier | Repository operations/Hardening support |
| `9c3cc56df` | Setup, remotes, branches and upstreams | Repository operations |
| `54765f138` | Guarded fetch/pull/push/sync and publishing | Partial Remote workflows; Hardening support |
| `688f8080f` | Guarded merge/rebase Continue and Abort | Remote workflows/Hardening support |
| `d1c9efab1` | Guided authentication and commit diagnostics | Remote workflows; Local authoring |
| `86e39960a` | Split/word-level comparisons, commit pairs and file history | Inspection |
| `640ca6aa7` | Component regressions, catalog coverage, performance/safety checks | Partial Hardening |
| `d065a8806` | Stale visual-indent measurement fix and failing-before/passing-after regression | Hardening fix |
| Commit containing the Linux package-validation checkpoint below | Packaged Linux runtime/native-dialog regressions and validation record | Partial Hardening |

Latest recorded full-suite result: **613 passed**. Type checking, focused source
lint, JSDOM and isolated Electron component checks passed. Full repository ESLint:
**0 errors, 95 warnings**. These do not replace full-app/platform release acceptance.

## Safety gate for remaining working-tree operations

The document manager now provides `withWorkingTreeTransition()` to coordinate
**all** editor windows: flush pending edits, drain saves, resolve unsaved buffers,
suspend autosave, block new edits, explicitly reload surviving files and close
deleted/renamed-away paths, and release guards in failure paths. Failed reloads
remain read-only instead of being permitted to overwrite the new working tree.
Branch switching and pull integration (including merge/rebase) now use this barrier
inside the repository queue. Merge/rebase Continue and Abort also use the barrier.
Abort asks for destructive confirmation after save/freeze, before Git mutation.
Future Git-provider operations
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
- `source/common/vue/git/RepositoryControls.vue`: branch creation/switching,
  upstream selection, and explicit remote fetch/push URL configuration.
- `source/common/vue/git/RemoteControls.vue`: explicit transfers, per-operation
  pull policy, publishing/upstream selection and stage-level progress.
- `git/remote-workflow.ts`: queued transfers, policy/configuration snapshots,
  pinned integration/publication revisions and partial-failure diagnostics.
- `git/working-tree-safety.ts`: fail-closed checks for advanced index flags that
  can hide edited files from ordinary status before checkout/integration.
- `git/repository-setup.ts`, `git/input-validation.ts`: exclusive setup reservations,
  protocol/path/ref input boundaries, and failure/partial-destination handling.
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

1. Provider-level platform-boundary and packaged Linux native-dialog regressions
   are implemented (checkpoints below). Broader supported-platform/manual UI
   acceptance remains.
2. The document/autosave barrier is implemented and tested (checkpoint below).
   Packaged Linux two-window/save/cancel/checkout/pull/recovery fixtures passed;
   the full platform matrix remains. Every future working-tree-changing Git
   operation must be wired through it. Saved versions
   are now marked only after successful I/O; saves are serialized and explicitly
   drained, and buffer identities fence old editor messages after reconciliation.
3. Repository operations are implemented (checkpoint below): init/clone, explicit
   remote fetch/push URL editing, branch lists/create/switch and existing upstream
   selection. Real GUI/packaged-platform validation remains; complex inherited or
   multiple-URL configurations deliberately require an external client. Remote
   removal/branch deletion and creation from arbitrary revisions are not exposed.
4. Fetch/pull/push/sync and publish-branch workflow are implemented (checkpoint
   below). Configured pull policy is respected; unconfigured divergence prompts
   Merge/Rebase/Cancel. Sync pushes only after integration and editor reconciliation.
5. Merge/rebase Continue/Abort are implemented with metadata-bound approvals and
   the document barrier (checkpoint below). Advanced operations remain external.
   **Current commits deliberately reject ongoing merges/rebases/cherry-picks.**
   Conflict files can be inspected/staged and completed through the explicit recovery
   controls. Normal Commit must not bypass that lifecycle.
6. Guided credential-manager/SSH setup, identity/signing and authentication
   diagnostics and explicit connection tests are implemented (checkpoint below).
   Real credential-manager/SSH/signing validation on each supported OS remains.
7. Inspection UX is implemented: split/word-level and arbitrary commit-pair diffs,
   file-context history with rename following, virtualized rows and stale-page
   rejection. Optional tree decorations/editor gutters remain future enhancements,
   not prerequisites for the agreed core workflow.
8. Remaining release checks are in `GIT_INTEGRATION_RELEASE_CHECKLIST.md`:
   broader supported-platform/native-dialog and multi-window acceptance,
   accessibility/human translations, large real repositories, minimum supported
   Git, packaged discovery and Windows/macOS signing/credentials/cancellation.
   Component automation runs in JSDOM and Electron; full packaged Linux fixtures
   now also run under Xvfb. These do not sign off the entire platform matrix.
   Native Git/dynamic error details can
   remain English; static application errors and Git UI keys are cataloged.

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

## Repository-operations checkpoint (2026-11-29)

- Previous checkpoint: `9be6282a1` — document/autosave safety barrier. Repository
  operations are now implemented; Remote workflows are the next milestone.
- Added Initialize/Clone forms, native destination and trust confirmations, an
  optional Open Folder checkbox, per-window setup cancellation without requiring
  a repository ID, and automatic selection of a successfully attached repository.
  Global disable/shutdown aborts active setup; stale native approvals cannot grant
  trust. Native Cancel is not reported as a successful mutation.
- Initialization preserves existing files, rejects existing/containing/bare
  repositories, and exclusively reserves `.git` rather than reinitializing it.
  Clone supports HTTPS/SSH and absolute local paths, optional branch selection,
  and a new folder in a chosen parent. Existing destinations (even empty ones)
  are refused. Failures report partial state without removing unfamiliar files.
  Cloning disables submodule initialization and arbitrary remote-helper protocols,
  including URL rewrites to disallowed helpers. Nothing runs on the network by
  default; cloning is an explicit source-contacting action.
- Added local/remote-tracking branch lists, checked-out indicators, create-and-
  switch from HEAD, explicit tracking-branch creation, and upstream set/unset.
  Branch changes acquire the shared repository queue and document barrier, then
  revalidate repository identity, HEAD/index token, target OID and clean status.
  Dirty staged/unstaged/untracked files and ongoing operations stop switching.
  Git also refuses ignored-file overwrites and worktree collisions; no force,
  implicit stash/discard, or recursive submodule checkout is used. Detached HEAD
  has an explicit retention warning and can be preserved by creating a branch.
- Added explicit local fetch/push URL configuration with stale-configuration
  tokens, credential redaction (including SSH), push-override reset, and native
  confirmation. Displayed redacted URLs are never written back as credentials.
  Multiple-URL or inherited/global/include configurations are preserved for an
  external client. Configuration changes can partially complete if Git fails;
  the renderer always refreshes actual state, rather than claiming rollback.
- Added **29 tests**: 19 repository setup/branch/configuration tests, 7 provider
  lifecycle/confirmation/cancellation tests and 3 store tests. Fixtures isolate
  HOME/config and Git discovery under `.yarn/git-operations-test-*`; local bare
  remotes stand in for hosting services. Updated the document-manager checkout
  test to exercise the actual branch service through the actual document barrier
  with two simulated windows, including unchanged-mtime and stale-buffer fencing.
- Validation: full suite **550 passed** using workspace-local TMPDIR; type check
  (`vue-tsc --noEmit`) and focused Git source/UI lint passed. Main/history renderer
  and main-process Webpack API smoke builds passed; the main build retains the
  previously documented optional shescape/lregexp dependency warning. Output is
  confined to ignored `.yarn/git-*-smoke/` folders. `git diff --check` passed.
- Real Electron GUI/native-dialog flows, platform packaging and Windows/macOS
  SSH/credential-manager behavior are still unvalidated. The existing minimum
  Git 2.31 requirement remains; this environment does not validate every older
  supported Git build. Fetch/pull/push/sync, publish-branch, conflict continue/abort,
  full authentication guidance, richer inspection UX and release hardening remain.

## Remote-transport checkpoint (2026-11-30)

- Previous checkpoint: `9c3cc56df` — repository setup and guarded branch operations.
  This implements the transport core, **not the entire Remote workflows milestone**.
  Conflict Continue/Abort and complete guided authentication remain outstanding.
- Added explicit Fetch/Pull/Push/Sync controls, selected remote/target branch,
  one-operation pull-policy overrides, native confirmation of source/destination
  and reviewed HEAD, explicit publish/upstream configuration, sender-scoped progress
  and completed-step reporting. No background network operations or automatic retry.
- Fetch updates only the selected remote-tracking namespace, not local branches,
  tags or configured arbitrary fetch refspecs. Push publishes a pinned reviewed
  commit to one selected branch, overriding mirror/force/tag defaults; upstream
  configuration changes only after successful publication and explicit selection.
- Pull respects branch/global policy (including fast-forward-only and no-FF merge).
  Unconfigured divergence offers native Merge (recommended)/Rebase/Cancel without
  changing Git configuration. Unsupported interactive policy/advanced merge options
  require an explicit supported override or external client, as appropriate.
- The common-directory queue covers the whole transfer. Integration acquires the
  real all-window document/autosave barrier, then rechecks identity, HEAD, index,
  configuration, incoming OID and clean status, including after native policy waits.
  Ignored-file collisions and hidden assume-unchanged/skip-worktree/sparse-index
  edits fail closed. Guarded branch changes now also reject these index flags.
- Sync pushes only after successful integration **and editor reconciliation**, with
  renewed configuration/HEAD/index checks. Conflicts remain on disk and are reloaded
  into editors; normal commits/transfers are blocked until an external client finishes
  or aborts the unfinished operation. No implicit stash, discard, rollback or force.
  Failed/cancelled operations report completed steps and possible partial state;
  successful publication is reported even if subsequent local upstream setup fails.
- Added basic actionable transfer diagnostics for HTTPS credentials, SSH agents,
  host-key verification and remote permissions, with credential redaction. Zettlr
  stores no credentials; browser sign-in depends on installed credential helpers.
- Added **33 tests**: 26 disposable bare-remote workflow tests, 3 provider tests,
  2 store tests, one real document-manager pull test with two simulated windows,
  and one branch-switch hidden-index regression. Coverage includes policies,
  publication boundaries, rejected pushes, merge/rebase conflicts, cancellation,
  stale approvals/configuration, failed reconciliation and partial publication.
  Tests isolate HOME/config and use only local fixtures under `.yarn/`.
- Validation recorded before interruption: full suite **583 passed** via
  `TMPDIR="$PWD/.yarn" ./node_modules/.bin/mocha --inline-diffs`; type checking
  (`vue-tsc --noEmit`) and focused Git source/UI ESLint passed. Renderer and main
  Webpack API smoke builds passed before the final hidden-index guard addition;
  that addition affects only the main process. Its subsequent main-only rebuild
  was interrupted with no recoverable completion result. On resume, no active
  build/session could be recovered; artifact timestamps do not prove success.
  Rerun requested from the user, not performed without approval. The earlier main
  build retained the known optional shescape/lregexp warning. No dependencies changed.
- Limits: one URL per transfer endpoint; HTTPS/SSH or absolute local paths only;
  no tag/prune/recursive-submodule transfer UI. Existing advanced configurations
  requiring external tools are preserved, not rewritten. Git 2.31 compatibility,
  real Electron/native dialogs, packaging and Windows/macOS authentication still
  require release validation. Richer inspection and identity/signing UX also remain.


## Conflict-recovery checkpoint (2026-11-30)

- Previous checkpoint: `54765f138`. Added Continue Merge/Rebase and Abort controls.
  Both acquire the common-directory queue and real all-window document barrier.
  Continue requires resolved, saved and explicitly staged content; it retains the
  existing message without opening a hidden editor and never resumes Sync/push.
- Abort defaults to Cancel and warns inside the frozen/saved document barrier
  that even just-saved resolution edits may be discarded. Actual disk state is
  reconciled after success or partial failure using the existing document guard.
- Recovery approval fingerprints now include bounded merge/rebase metadata, not
  just HEAD/index/configuration. Stale resolutions/messages/todo edits are rejected.
  Hidden-index flags, untracked abort hazards, ignored-file overwrite hazards,
  external autostashes, git-am, exec/interactive todo and multi-branch update-refs
  state fail closed to an external client. No signing/hooks bypass or automatic retry.
- Added ten regression tests: seven disposable merge/rebase recovery tests, one
  provider confirmation test and two actual document-manager merge recovery tests
  with two simulated windows and stale-buffer fencing. Type checking and focused
  Git source/UI lint passed. Full suite before the last two document tests:
  **591 passed**; focused document-manager suite including both new tests: **18 passed**.
- At this checkpoint the earlier interrupted build was not replayed pending user
  approval. That approval and subsequent Linux package validation are recorded
  in the later package-validation checkpoint; other-platform checks remain open.


## Authentication and authoring-diagnostics checkpoint (2026-11-30)

- Previous checkpoint: `688f8080f`. Completes the implemented Remote workflows
  scope with guided HTTPS/SSH steps, official allowlisted help links, local
  configuration diagnostics and a native-confirmed remote read-access test.
- Diagnostics return configuration booleans only, never helper commands, tokens,
  keys, credential contents or identity strings. No credential-fill, SSH or signing
  subprocess runs during offline checks. Read-access tests list remote HEAD only;
  they do not fetch/update refs and do not imply push permission or even login for
  public repositories. Stale configuration approvals are rejected.
- Added actionable commit identity/signing/hook errors without disabling security
  settings. Guidance includes credential-manager logout/refresh, SSH agents,
  host-key verification, SSO and separate commit identity/signing requirements.
  Added `GIT_INTEGRATION_GUIDE.md` for user setup, safety semantics and limits.
- Added six tests: offline diagnostic privacy, read-only connection behavior,
  provider approval/help allowlist and three commit diagnostic cases. Full suite
  before the last three pure cases: **596 passed**; those three also passed in a
  focused run. Focused Git source/UI lint and type checking passed. No real GitHub
  requests, credentials, signing keys or external user repositories were used.
- Real OS credential-manager/browser/SSH and native-dialog acceptance remains in
  Hardening, not claimed complete by these headless tests.


## Inspection checkpoint (2026-11-30)

- Previous checkpoint: `d1c9efab1`. Added read-only side-by-side source comparison,
  optional changed-word emphasis, explicit arbitrary commit-pair comparison, file
  context-menu history and rename-following file history. Literal paths are IPC
  validated and URL-encoded; histories route to the innermost enabled repository.
- Diff parsing presents source as Vue text, never HTML. Binary/metadata summaries
  remain text. Split rendering is windowed and bounded to 10,000 rows, with complete
  unified source available for copying/search/assistive technologies. Long-line
  highlighting has linear bounded tokenization. History is windowed with an
  accessible complete-loaded-list option and an explicit 2,000-commit view limit.
- Added ten tests: eight presentation/routing cases, one real rename-history and
  pinned-comparison case, and one provider file-history/navigation-boundary case.
  Full suite before the final untracked-preview refinement: **608 passed**; focused
  presentation suite afterward: **8 passed**. Git source/UI lint and type checking
  passed; main/history renderer Webpack smoke build passed (14.8 seconds), before
  the final small untracked-preview refinement, which is included in final checks.
- Inspection and Local authoring implementation checkboxes are now complete.
  Outstanding real Electron, multi-window, accessibility and platform checks were
  moved to Hardening, **not marked passed**. Platform release acceptance is separate
  from source implementation and headless regressions.


## Hardening checkpoint (2026-11-30; release gate still open)

- Previous checkpoint: `86e39960a`. Added `test:git-ui` / `scripts/test-git-ui.js`
  with JSDOM checks for missing Git, usable help, 100-file pages, exact file action
  paths, conflicts, offline diagnostics and safe source/split rendering. Its
  `--electron` mode runs a restricted-CSP fixture with sandboxed BrowserWindow
  preferences, blocked renderer network access and disposable workspace user data.
  Linux/Xvfb launch uses test-only `--no-sandbox`; no production setting changed.
  Pure UI fixtures exclude the native asset relocator that Forge normally patches.
- Added 100-file status pages in the sidebar/history view and an explicit total-
  staged-file commit warning. Stale diff responses/errors cannot overwrite newer
  previews. Watchers now include recovery messages and other operation markers.
- Recovery rechecks working files after destructive-approval waits. Ignored-file
  protection now checks pinned recovery targets/replayed commits, allowing unrelated
  ignored files to survive. Prefix collision lookup replaces the quadratic
  ignored-files × incoming-files scan with sorted/set lookups. Added three tests,
  including preservation after a late untracked file and a 20,000-path fixture.
- Added targeted Vue-template/GitError localization extraction, translation at the
  provider boundary and **298** missing reference/English keys. Existing translations
  were preserved; human review/other-language catalog merging remains. Added a
  release checklist rather than marking unperformed acceptance tests complete.
- Validation on Linux, Git **2.56.1**, Node **26.13.1**, Electron **44.10.2**:
  `vue-tsc --noEmit` and focused source lint passed; full Mocha suite **612 passed**;
  full ESLint **0 errors, 95 warnings**; JSDOM and isolated Electron/Xvfb component
  checks passed; all PO files parsed; English `msgfmt --check` passed with the
  existing default-header warnings. `git diff --check` passed. No dependencies or
  lockfiles changed, and no real credentials/user remotes were used.
- Initial component harness attempts exposed test-harness issues (SSR compilation,
  native asset-loader injection) and were fixed before the successful runs. First
  full lint included generated `.yarn/` bundles; the cache/artifact directory is
  now explicitly ignored, and the corrected full-source lint result is above.
  Electron emitted host DBus warnings but the finalized component checks passed.
- **At that checkpoint, not done:** the interrupted main-only build had not been replayed;
  approval to rerun was requested. Final main bundle/package and full-app native
  dialogs, real multi-window editing, platform credentials/signing and accessibility
  acceptance remained open. The old `out/` package was not reused as evidence or
  overwritten. The later approved retry and fresh package results are recorded
  below. This was a tested hardening checkpoint, **not release sign-off**.

## Packaged-runtime fix checkpoint (2026-11-30)

- The approved main build and a fresh Linux x64 production package succeeded.
  Expanded packaged two-window/native transfer tests then exposed an asynchronous
  visual-indent measurement using old conflict-text positions after rebase Abort
  restored a shorter file. Workflow assertions alone missed the console error;
  the packaged harness now captures renderer errors before declaring success.
- Visual-indent layout reads now ignore positions captured for a different
  document. A real CodeMirror regression failed with a stale-position assertion
  before the fix and passed afterward. Full suite: **613 passed**; type checking,
  focused visual-indent lint and `git diff --check` passed.
- This fix is committed independently. A new production package and final runtime
  checks were required after it; their results follow below. The earlier package
  is not evidence for the fix.

## Linux package-validation checkpoint (2026-11-30)

- With the user's explicit retry approval, the main-only Webpack build passed
  (4.5 seconds), retaining the known optional shescape/lregexp warning. A fresh
  **production Linux x64 package** then passed. After the runtime regression fix
  in `d065a8806`, a second fresh production package was built and validated; only
  this post-fix package is the final runtime evidence below.
- Final artifact: `.yarn/git-package-validation-VAdx2J/Zettlr-linux-x64/Zettlr`.
  Normal Forge production configuration/native rebuild and bundled Pandoc were
  used, with `NODE_ENV=production`, `CI=1`, workspace-local TMPDIR, and test-only
  `ZETTLR_DISABLE_UPDATE_CHECK=1`. This validation artifact has updates disabled;
  it is not a normal distribution/release build. `out/` was never overwritten.
  ASAR checks found the main bundle, Git HTML/renderer/preload, and the package
  contained the expected 169,845,072-byte Pandoc binary.
- The first packaging harness failed because `--input-type=module` was inherited
  by a forked rebuild script. The corrected harness compiled successfully but
  could not reach GitHub for Electron checksums (EAI_AGAIN). Packaging then used
  a runtime-only `electronZipDir` override pointing to the existing Electron
  **44.10.2** cache, verified against `node_modules/electron/checksums.json`:
  `d2f9319dc81d6786c684a80f63d728421761f55a27a3ae3bd373250f0f40fdca`.
  No dependencies, lockfiles or production packager settings changed.
- Added `scripts/test-git-package.js` and its Python/XTest helper for reproducible
  full-app fixture checks. They use fresh isolated profiles/HOME/Git config, two
  real main windows, a test-owned repository and a private Xvfb/DBus session.
  CDP listens on loopback only. No user repositories/remotes/credentials are used;
  pre-seeded fixture trust does **not** test native trust/setup dialogs. Test-only
  `--no-sandbox` means production OS-sandbox acceptance is still outstanding.
- Final **`--transfers` passed** on the rebuilt package, fixture `.yarn/r-dSBxtX`:
  real main/history preload and IPC; saved-file status/stage/commit/comparisons;
  offline diagnostics; shared CodeMirror edits/save; native default Cancel;
  branch switch/reload in both windows; removal of deleted-file tabs; frozen
  editors during unsaved review; Cancel preserving buffers/disk; Save and Continue
  saving text but refusing dirty checkout; first publication/upstream setup;
  Fetch/Pull/Push/Sync against a local bare remote; both-window pull reload;
  conflicted Sync stopping before push; merge Continue without implicit push;
  rebase Abort Cancel/confirm; and disabling integration. Captured renderer error
  arrays were empty, and the final fixture's application log had no Error entries.
- Final **`--missing-git` passed**, fixture `.yarn/r-fLrF9P`: unavailable Git was
  diagnosed, Git actions disabled, installation/Check Again controls usable, and
  both editors still synchronized and saved without accidental staging/commits.
  The preceding baseline native-window run also passed. An initial long-path
  launch hit Chromium's Unix-socket limit, so fixture paths were shortened; an
  initial disable-repository check raced active status refresh and correctly
  refused removal. The final harness checks global disable separately instead.
- Reproduction: run the commands in `GIT_INTEGRATION_RELEASE_CHECKLIST.md` against
  a newly built package. Ignored evidence: `.yarn/git-current-main-build.log`,
  `.yarn/git-fixed-package-validation.log`, `.yarn/git-package-validation.json`,
  `.yarn/git-fixed-packaged-transfers.log`, `.yarn/git-fixed-packaged-missing-git.log`;
  each final fixture retains `result.json`, application/profile logs and screenshots.
- Post-fix full suite **613 passed**, type checking and focused plugin lint passed;
  full repository ESLint **0 errors, 95 warnings**; script syntax checks and
  `git diff --check` passed. GTK/portal/audio host warnings were emitted in Xvfb;
  they did not invalidate the assertions. No real-network authentication/signing,
  other-platform validation, minimum-Git smoke, human translation/accessibility
  audit or broad large-repository/manual acceptance is claimed. **Hardening and
  the supported-platform release gate remain open**, with the automated Linux
  package/runtime subitems checked off rather than the whole milestone.
