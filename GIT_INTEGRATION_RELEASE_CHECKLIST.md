# Git integration release gate

**Functional milestones are implemented. Release acceptance is not complete.**
Use disposable repositories and local bare remotes. Do not use a user's repository
or credentials as test fixtures. Record OS, Git version, commands and results.

## Automated checks

- [x] Core/service/provider/store/editor and document-manager suites (latest count
  recorded in `GIT_INTEGRATION_IMPLEMENTATION.md`).
- [x] Type checking and focused changed-source lint.
- [x] Full repository lint: no errors; existing warnings recorded in the implementation log.
- [x] JSDOM component checks: missing Git/help, bounded file pages, exact stage
  paths, conflict controls, offline diagnostics, source escaping and split diffs.
- [x] Isolated Electron/Chromium component smoke under Linux/Xvfb: missing-Git
  controls and safe split/word-level rendering.
- [x] PO parsing and English catalog format validation.
- [x] Current-source main-process bundle and Linux x64 production package, including
  Git renderer/preload and bundled Pandoc. The user approved the interrupted-build
  retry; it completed successfully. See the dated validation record below.
- [x] Packaged Linux smoke: real Git IPC, history renderer, missing-Git controls,
  two real CodeMirror windows, native branch confirmation, unsaved Cancel/Save,
  branch reload and deleted-file tabs. This is fixture coverage, not OS sign-off.
- [x] Packaged Linux native Fetch/Pull/Push/Sync, first publication/upstream,
  conflicted Sync stopping before push, merge Continue, and native rebase Abort
  Cancel/confirm against a disposable local bare remote; renderer-error capture.

Commands (existing dependencies; no installs required):

```sh
TMPDIR="$PWD/.yarn" ./node_modules/.bin/mocha --inline-diffs
./node_modules/.bin/vue-tsc --noEmit
./node_modules/.bin/eslint
node scripts/test-git-ui.js
node scripts/test-git-ui.js --electron
node scripts/lint-po.mjs
msgfmt --check -o .yarn/git-en-US.mo static/lang/en-US.po
# Fresh Linux package only; never substitute an old out/ build as evidence.
node scripts/test-git-package.js /absolute/path/to/fresh/Zettlr
node scripts/test-git-package.js /absolute/path/to/fresh/Zettlr --missing-git
node scripts/test-git-package.js /absolute/path/to/fresh/Zettlr --transfers
```

The Electron component harness blocks renderer network requests, uses disposable
workspace data and does not boot the full application/provider. Its test-only
launch uses `--no-sandbox` for CI/Xvfb compatibility; production sandbox settings
are unchanged. Passing it is **not** full-app, OS-sandbox or native-dialog acceptance.
`node scripts/update-git-i18n.js` adds missing Git keys without rewriting existing
translations. Other languages require normal catalog merging and translator review.

The packaged harness requires Linux, Node 22+, Git, Xvfb, dbus-run-session,
Python 3, libX11/libXtst and ImageMagick. It always creates its own Xvfb/DBus
session, HOME, profile and repository under ignored `.yarn/r-*`; it does not send
keys to the user's desktop. Only the test-owned repository is pre-trusted. Updates
are disabled in its test configuration; no real remotes or credentials are used.
`--transfers` uses a disposable local bare remote, not GitHub. Loopback-only CDP
drives real renderers; Python/XTest handles native dialogs on that private display.
The launch uses test-only `--no-sandbox`, so production OS-sandbox validation remains
open. Results are in `.yarn/git-packaged-runtime.json`, with logs/screenshots in
the recorded fixture directory. A sufficiently short checkout path is required
for Chromium's Unix socket pathname limit.

## Full application / supported-platform matrix

Run the following on **Linux, macOS and Windows**, including a packaged GUI launch
(whose PATH/agent environment may differ from a terminal). The Linux fixtures above
cover specific paths; no complete supported-platform matrix is signed off yet.

- [ ] Missing/unsupported Git: disabled actions, install/path help and Check Again;
  normal editing unaffected. Disabled feature performs no Git/watch/network work.
- [ ] Trust: native setup/clone/remote/transfer prompts, Cancel defaults, stale
  approvals after disable/re-enable, linked worktrees and multiple repositories.
- [ ] Exact-index commits: partial staging, attachments, externally staged files,
  unsaved buffers, failing hooks and signing, retained commit-message drafts.
- [ ] Two real editor windows: pending typing/autosave, Save/Cancel, branch switches,
  pull/continue/abort, deleted/renamed files, failed reloads and stale-buffer fencing.
- [ ] SSH agents/passphrases, host-key verification and organization SSO; HTTPS
  credential-manager/browser sign-in, expiration/logout, proxy/network errors.
- [ ] Pull policies, first publication/upstreams, rejected push, multi-step Sync,
  merge/rebase conflicts, repeated Continue, Abort warning and partial failures.
- [ ] External Git client changes during review/operations; index locks, cancelled
  hooks/helpers, shared worktree metadata, Windows process-tree termination.
- [ ] History/file-context navigation, rename following, graph pages, commit-pair
  comparisons, binary/oversized content, Unicode/whitespace/pathspec filenames.
- [ ] Large real repositories: status latency, watcher coalescing, long histories,
  ignored-file collision checks, bounded output and UI responsiveness.
- [ ] Keyboard-only flow, focus order/retention, screen-reader labels/status updates,
  accessible full-list/unified alternatives, light/dark/high-contrast themes.
- [ ] Human translation review, including English fallback for native Git output
  and dynamic diagnostic details; no secrets in error text or logs.
- [ ] Git 2.31 capability smoke and current Git on each supported platform, signing
  formats supported only where the installed Git/signing tool supports them.

Do not mark Hardening complete or describe the feature as release-approved until
these results are recorded. Keep each follow-up fix in its own checkpoint commit.

## Recorded Linux validation (2026-11-30)

- Tested app source: `d065a8806`, including the stale-indentation-measurement fix.
  Git 2.56.1, Node 26.13.1, Electron 44.10.2. Full suite **613 passed**; type check
  passed; full ESLint **0 errors / 95 warnings**.
- Fresh final production package:
  `.yarn/git-package-validation-VAdx2J/Zettlr-linux-x64/Zettlr`.
  The existing `out/` package was untouched. Bundled Pandoc and ASAR main/Git
  renderer/preload were verified. Test-only update checks were disabled at build
  time: this is a validation artifact, **not a normal distribution build**.
- `--transfers`: **passed**, evidence `.yarn/r-dSBxtX/result.json`, logs/screenshots
  beside it. Includes both real editors, branch/save/cancel paths and local-remote
  merge Continue/rebase Abort. No captured renderer errors.
- `--missing-git`: **passed**, evidence `.yarn/r-fLrF9P/result.json`; ordinary
  two-window editing worked while Git actions were disabled.
- A verified existing Electron cache was used because GitHub DNS/download access
  was unavailable. See the implementation log for checksum, initial failed
  harness attempts, exact scope and remaining manual/platform gates.
