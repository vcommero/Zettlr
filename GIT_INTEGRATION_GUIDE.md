# Version Control in Zettlr

This optional feature requires **Git 2.31 or newer**, installed separately. Enable
Version Control in Advanced preferences. If Git is missing, use Installation Help,
Configure Git Path, then Check Again. Ordinary editing does not require Git.

## Connect a repository

Use the Version Control sidebar to attach an existing repository, initialize a
folder, or clone into a **new** folder. A repository above an opened folder covers
the entire repository, not just the opened folder. Existing worktrees are supported.
Trust only repositories whose Git configuration, hooks, filters and tools you trust.
Disable removes local trust; it does not delete the repository or change its files.
No Zettlr opt-in configuration is written into your repository.

## GitHub credentials and identity

Open **GitHub, identity and authentication setup** in the sidebar. Choose:

- **HTTPS:** install/configure an operating-system credential manager (for example
  Git Credential Manager), use a remote like `https://github.com/OWNER/REPO.git`,
  then explicitly Test Connection. Supported managers can open browser sign-in.
  GitHub account passwords are not Git HTTPS credentials. Sign out or refresh
  credentials through the manager, not Zettlr. Do not embed tokens in remote URLs.
- **SSH:** create/select a key outside Zettlr, register its public key with GitHub,
  load the private key into your SSH agent, and use `git@github.com:OWNER/REPO.git`.
  Verify host fingerprints against official documentation; never turn verification
  off. Organization SSO may require separately authorizing your key/account.

Zettlr never stores tokens, passwords or private keys. The offline configuration
check does not execute helpers or validate credentials. Test Connection explicitly
contacts the selected remote; it proves only read access, and public repositories
can allow reads without login. Push additionally requires write authorization.

Commit identity (`user.name`, `user.email`) is separate from login. Configure it
through Git, either globally or repository-locally. Signing needs a compatible
Git/signing tool, key and passphrase agent. Follow the Identity/Signing setup links
and inspect diagnostic errors; Zettlr will not disable signing or bypass hooks.

## Review and commit

Git status compares **saved files**. Unsaved buffers are indicated separately.
Inspect Working tree versus index before staging, and Index versus HEAD before
committing. Stage individual files; Commit Staged Changes commits exactly the
index, including changes staged in another Git client. There is no automatic
stage-all, commit, stash or push. Attachments remain visible even without text diffs.

Branch switching and incoming integration coordinate every editor window. Save
and Continue saves buffers but does **not** commit them: a dirty repository still
blocks switching/pulling until you explicitly resolve those changes. No files are
silently discarded. Failed reloads remain protected from stale-buffer overwrites.

## Remotes, branches and transfers

Repository Controls configure fetch/push URLs and upstreams, and create/switch local
or tracking branches. Git remains the authority for configuration. Detached HEAD
should be retained by creating a branch before switching away.

- **Fetch:** updates remote-tracking branches, not working files or local branches.
- **Pull:** fetches and integrates the selected branch, respecting configured pull
  policy or an explicit one-operation choice. Unconfigured divergence offers Merge,
  Rebase or Cancel. Rebase changes local commit IDs.
- **Push / Publish:** publishes only reviewed commits. Explicitly select whether
  to establish/change the upstream. First publication to an empty remote uses Push.
- **Sync:** Pull, then Push only after integration and editor reconciliation succeed.
  Conflicts, cancellation or reload failures stop publication; resolving them never
  automatically resumes Sync. Review and request Push/Sync again yourself.

Ahead/behind counts reflect the last fetch, not live server state. Native dialogs
confirm network actions. Failure or cancellation can leave partial local/remote
state: refresh and inspect rather than assuming rollback. No force-push or retry
runs automatically. Existing advanced multi-URL/helper/sparse configurations may
require an external client; Zettlr preserves them rather than rewriting them.

## Resolve conflicts

Edit conflict files, save, inspect and explicitly stage the intended resolutions.
Continue Merge/Rebase completes the current step using its existing commit message.
Further rebase conflicts can require repeating this process. Normal Commit is
blocked during an unfinished operation; Continue never pushes automatically.

Abort Merge/Rebase freezes and saves editors before asking for confirmation.
**Abort can discard conflict-resolution edits, including those just saved.** Copy
anything you need first. Git may not restore pre-existing edits from an externally
started operation. Advanced todo commands, autostashes, hidden index flags or
ignored/untracked overwrite hazards fail closed; recover in an external client.

## History and comparisons

Use History and Diffs, or View Git History in an enabled repository file's context
menu. File history follows renames on the current branch; blank file filtering
shows repository-wide history. Select commits to inspect metadata, summaries and
first-parent merge diffs. Use the selected commits as comparison endpoints, or
paste two full commit IDs. Neither historical content nor comparisons are editable.

Choose Unified source or Side by side, with optional changed-word emphasis. Word
highlighting is a writing aid, not a replacement for the exact source patch. Large
lists render only visible rows; the accessible full-loaded-list option and unified
source expose content without virtualization. Limits are stated in the interface.

## Limits and release validation

No built-in GitHub OAuth, pull-request UI, force-push, reset/clean, hunk staging or
automatic commits/synchronization. Large/binary diffs may require an external
client. Platform credential, signing, native-dialog and multi-window behavior must
be checked on supported operating systems before release. See
`GIT_INTEGRATION_IMPLEMENTATION.md` for actual validation and
`GIT_INTEGRATION_RELEASE_CHECKLIST.md` for outstanding acceptance work.
