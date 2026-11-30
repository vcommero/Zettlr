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
- [ ] Final current-source main-process bundle and complete application package.
  The earlier interrupted build was not replayed; approval to retry was requested.

Commands (existing dependencies; no installs required):

```sh
TMPDIR="$PWD/.yarn" ./node_modules/.bin/mocha --inline-diffs
./node_modules/.bin/vue-tsc --noEmit
./node_modules/.bin/eslint
node scripts/test-git-ui.js
node scripts/test-git-ui.js --electron
node scripts/lint-po.mjs
msgfmt --check -o .yarn/git-en-US.mo static/lang/en-US.po
```

The Electron component harness blocks renderer network requests, uses disposable
workspace data and does not boot the full application/provider. Its test-only
launch uses `--no-sandbox` for CI/Xvfb compatibility; production sandbox settings
are unchanged. Passing it is **not** full-app, OS-sandbox or native-dialog acceptance.
`node scripts/update-git-i18n.js` adds missing Git keys without rewriting existing
translations. Other languages require normal catalog merging and translator review.

## Full application / supported-platform matrix

Run the following on **Linux, macOS and Windows**, including a packaged GUI launch
(whose PATH/agent environment may differ from a terminal). None is signed off yet.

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
