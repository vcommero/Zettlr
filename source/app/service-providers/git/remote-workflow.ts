import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import type { GitRepository, GitStatus, GitWorkflow, GitPullPolicy, GitTransferRequest, GitTransferPreview, GitTransferResult, GitTransferStep } from '@dts/common/git'
import { GitError, redactGitOutput, type GitRunner } from './git-runner'
import { validateBranchName, validateRemoteName, validateRemoteUrl, validateOid } from './input-validation'
import type { GitWorkingTreeGuard } from './repository-service'
import { requireOrdinaryIndex, gitPathsOverlap } from './working-tree-safety'
import { operationMetadata, operationFingerprint } from './operation-state'

export interface GitTransferHooks {
  progress: (step: GitTransferStep) => void
  /** Native, per-operation choice only when divergence has no configured policy. */
  choosePolicy: () => Promise<GitPullPolicy|undefined>
}

const protocols = [ '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'protocol.ssh.allow=always', '-c', 'protocol.file.allow=always' ]

/** Executes under RepositoryService's common-directory queue, never its own nested queue. */
export class GitRemoteWorkflow {
  constructor (
    private readonly runner: GitRunner,
    private readonly status: (repo: GitRepository, signal: AbortSignal) => Promise<GitStatus>,
    private readonly verifyIdentity: (repo: GitRepository, signal: AbortSignal) => Promise<void>
  ) {}

  private async config (repo: GitRepository, key: string, signal: AbortSignal): Promise<string|undefined> {
    const value = await this.runner.run([ 'config', '--includes', '--get', key ], { cwd: repo.root, signal, allowedExitCodes: [ 0, 1 ] })
    return value.code === 1 ? undefined : value.stdout.toString('utf8').replace(/\r?\n$/, '')
  }

  private async policy (repo: GitRepository, branch: string|null, signal: AbortSignal): Promise<{ policy: GitPullPolicy|null, unsupported: boolean, noFF: boolean }> {
    const ff = (await this.config(repo, 'pull.ff', signal))?.toLowerCase()
    const mergeFF = (await this.config(repo, 'merge.ff', signal))?.toLowerCase()
    const rebase = ((branch === null ? undefined : await this.config(repo, `branch.${branch}.rebase`, signal)) ?? await this.config(repo, 'pull.rebase', signal))?.toLowerCase()
    const boolean = (value: string|undefined): boolean|undefined => value !== undefined && [ 'true', 'yes', 'on', '1', '' ].includes(value) ? true : value !== undefined && [ 'false', 'no', 'off', '0' ].includes(value) ? false : undefined
    if (ff === 'only') {
      return { policy: 'ff-only', unsupported: false, noFF: false }
    }
    const noFF = boolean(ff) === false || (ff === undefined && boolean(mergeFF) === false)
    if (boolean(rebase) === true || rebase === 'merges') {
      return { policy: rebase === 'merges' ? 'rebase-merges' : 'rebase', unsupported: false, noFF: false }
    }
    if (ff === undefined && mergeFF === 'only') {
      return { policy: 'ff-only', unsupported: false, noFF: false }
    }
    const unsupported = (rebase !== undefined && boolean(rebase) === undefined) || (ff !== undefined && boolean(ff) === undefined)
    if (boolean(rebase) === false || boolean(ff) !== undefined || noFF) {
      return { policy: 'merge', unsupported, noFF }
    }
    return { policy: null, unsupported, noFF }
  }

  private async configuration (repo: GitRepository, signal: AbortSignal): Promise<Buffer> {
    return (await this.runner.run([ 'config', '--includes', '-z', '--list' ], { cwd: repo.root, signal })).stdout
  }

  async state (repo: GitRepository, signal: AbortSignal, status?: GitStatus): Promise<GitWorkflow> {
    status ??= await this.status(repo, signal)
    let operation: GitWorkflow['operation'] = 'none'
    for (const [ marker, kind ] of [ [ 'MERGE_HEAD', 'merge' ], [ 'rebase-merge', 'rebase' ], [ 'rebase-apply', 'rebase' ], [ 'CHERRY_PICK_HEAD', 'other' ], [ 'REVERT_HEAD', 'other' ], [ 'sequencer', 'other' ], [ 'BISECT_LOG', 'other' ] ] as const) {
      try {
        await fs.access(path.join(repo.gitDir, marker)); operation = kind
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw err
        }
      }
    }
    const config = await this.configuration(repo, signal)
    const token = createHash('sha256').update(JSON.stringify([ repo.id, status.head, status.branch, status.indexToken, operation ])).update(config).update(operationFingerprint(await operationMetadata(repo))).digest('hex')
    let upstream: GitWorkflow['upstream'] = null
    if (status.branch !== null) {
      const remote = await this.config(repo, `branch.${status.branch}.remote`, signal)
      const merge = await this.config(repo, `branch.${status.branch}.merge`, signal)
      if (remote !== undefined && remote !== '.' && merge?.startsWith('refs/heads/') === true) {
        upstream = { remote, branch: merge.slice(11) }
      }
    }
    const policy = await this.policy(repo, status.branch, signal)
    return { token, operation, upstream, pullPolicy: policy.policy, unsupportedPolicy: policy.unsupported }
  }

  private async endpoint (repo: GitRepository, remote: string, push: boolean, signal: AbortSignal): Promise<string> {
    validateRemoteName(remote)
    const result = await this.runner.run([ 'remote', 'get-url', '--all', ...(push ? ['--push'] : []), '--', remote ], { cwd: repo.root, signal })
    const urls = result.stdout.toString('utf8').replace(/\r?\n$/, '').split('\n')
    if (urls.length !== 1) {
      throw new GitError('This remote has multiple URLs. Use an external Git client for this advanced setup; Zettlr will not contact extra destinations.')
    }
    validateRemoteUrl(urls[0])
    return urls[0]
  }

  async preview (repo: GitRepository, request: GitTransferRequest, signal: AbortSignal): Promise<GitTransferPreview> {
    const status = await this.status(repo, signal)
    const state = await this.state(repo, signal, status)
    if (state.token !== request.token) {
      throw new GitError('Repository state or Git configuration changed. Refresh and review before contacting the remote.')
    }
    if (state.operation !== 'none') {
      throw new GitError('Finish or abort the ongoing Git operation in an external client before starting another transfer.')
    }
    if (request.command !== 'fetch') {
      if (status.branch === null || status.head === null) {
        throw new GitError('Select a local branch with a commit before pulling or pushing.')
      }
      validateBranchName(request.branch)
      await this.runner.run([ 'check-ref-format', `refs/heads/${request.branch}` ], { cwd: repo.root, signal })
    }
    return {
      currentBranch: status.branch, head: status.head,
      fetchUrl: request.command === 'push' ? '' : redactGitOutput(await this.endpoint(repo, request.remote, false, signal)),
      pushUrl: request.command === 'push' || request.command === 'sync' ? redactGitOutput(await this.endpoint(repo, request.remote, true, signal)) : '',
      policy: request.policy ?? state.pullPolicy
    }
  }

  private async ref (repo: GitRepository, ref: string, signal: AbortSignal): Promise<string> {
    const output = await this.runner.run([ 'rev-parse', '--verify', `${ref}^{commit}` ], { cwd: repo.root, signal })
    const oid = output.stdout.toString('utf8').trim()
    if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(oid)) {
      throw new GitError('Invalid remote revision.')
    }
    return oid
  }

  private async fetch (repo: GitRepository, remote: string, signal: AbortSignal): Promise<void> {
    await this.endpoint(repo, remote, false, signal)
    // Explicit namespace + empty refmap: never honor a configured fetch refspec
    // which writes local branches/tags or another worktree's checked-out branch.
    await this.runner.run([ ...protocols, 'fetch', '--no-tags', '--no-prune', '--no-recurse-submodules', '--no-write-fetch-head', '--refmap=', '--', remote, `+refs/heads/*:refs/remotes/${remote}/*` ], { cwd: repo.root, signal, timeoutMs: 300000 })
  }

  private async protectIgnored (repo: GitRepository, head: string, incoming: string, rebase: boolean, signal: AbortSignal): Promise<void> {
    const ignored = await this.runner.run([ 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z' ], { cwd: repo.root, signal })
    const paths = ignored.stdout.toString('utf8').split('\0').filter(Boolean)
    if (paths.length === 0) {
      return
    }
    const tree = await this.runner.run([ 'ls-tree', '-r', '-z', '--name-only', incoming ], { cwd: repo.root, signal })
    let touched = tree.stdout
    if (rebase) {
      const commits = await this.runner.run([ 'log', '--format=', '--name-only', '-z', '--no-renames', `${incoming}..${head}`, '--' ], { cwd: repo.root, signal })
      touched = Buffer.concat([ touched, commits.stdout ])
    }
    // Preserve literal leading newlines too: log separators are ambiguous here.
    const targets = touched.toString('utf8').split('\0').flatMap(file => [ file, file.replace(/^\n/, '') ]).filter(Boolean)
    if (gitPathsOverlap(paths, targets)) {
      throw new GitError('Incoming/replayed files may overwrite ignored files. Move those ignored files safely before pulling; nothing was discarded.')
    }
  }

  private async integrate (repo: GitRepository, request: GitTransferRequest, initial: GitStatus, guard: GitWorkingTreeGuard, hooks: GitTransferHooks, signal: AbortSignal): Promise<GitStatus> {
    const remoteRef = `refs/remotes/${request.remote}/${request.branch!}`
    const incoming = await this.ref(repo, remoteRef, signal)
    let integrated: GitStatus|undefined
    await guard(repo, async signal => {
      await this.verifyIdentity(repo, signal)
      const status = await this.status(repo, signal)
      const state = await this.state(repo, signal, status)
      if (state.token !== request.token || status.head !== initial.head || status.branch !== initial.branch) {
        throw new GitError('HEAD, index or configuration changed while preparing editors. Fetch may have completed; refresh and review before retrying.')
      }
      if (status.files.length > 0) {
        throw new GitError('Commit or otherwise resolve staged, unstaged and untracked changes before pulling. Nothing was stashed or discarded.')
      }
      if (await this.ref(repo, remoteRef, signal) !== incoming) {
        throw new GitError('The incoming branch changed while preparing editors. Refresh and review.')
      }
      if (state.operation !== 'none') {
        throw new GitError('An ongoing Git operation blocks integration.')
      }
      if ((await this.config(repo, `branch.${status.branch!}.mergeOptions`, signal) ?? '').trim() !== '') {
        throw new GitError('Advanced branch mergeOptions require an external Git client.')
      }
      const policy = await this.policy(repo, status.branch, signal)
      if (policy.unsupported && request.policy === undefined) {
        throw new GitError('This repository uses an unsupported/interactive pull policy. Choose an explicit one-operation policy or use an external Git client.')
      }
      const ancestor = async (a: string, b: string): Promise<boolean> => (await this.runner.run([ 'merge-base', '--is-ancestor', a, b ], { cwd: repo.root, signal, allowedExitCodes: [ 0, 1 ] })).code === 0
      if (await ancestor(incoming, status.head!)) {
        integrated = status; return
      } // No incoming work; do not rewrite local-only commits.
      const diverged = !await ancestor(status.head!, incoming)
      let selected = request.policy ?? policy.policy
      if (selected === null && diverged) {
        selected = await hooks.choosePolicy() ?? null
        if (selected === null) {
          throw new GitError('Pull cancelled. Fetch completed; no integration or push was performed.')
        }
      }
      selected ??= 'ff-only'
      const rebase = selected === 'rebase' || selected === 'rebase-merges'
      await this.protectIgnored(repo, status.head!, incoming, rebase, signal)
      await requireOrdinaryIndex(this.runner, repo, signal)
      // The native policy dialog can remain open while an external Git client
      // changes HEAD/index/configuration. Recheck immediately before mutation.
      const ready = await this.status(repo, signal)
      if ((await this.state(repo, signal, ready)).token !== request.token || ready.files.length > 0 || await this.ref(repo, remoteRef, signal) !== incoming) {
        throw new GitError('Repository state changed during integration preparation. Refresh and review; no integration was started.')
      }
      hooks.progress('integrate')
      if (rebase) {
        await this.runner.run([ '-c', 'rebase.updateRefs=false', '-c', 'submodule.recurse=false', 'rebase', '--no-autostash', '--no-autosquash', '--no-fork-point', selected === 'rebase-merges' ? '--rebase-merges' : '--no-rebase-merges', incoming ], { cwd: repo.root, signal, timeoutMs: 120000 })
      } else {
        await this.runner.run([ '-c', 'submodule.recurse=false', 'merge', '--no-edit', '--no-autostash', '--no-overwrite-ignore', selected === 'ff-only' ? '--ff-only' : policy.noFF && request.policy === undefined ? '--no-ff' : '--ff', incoming ], { cwd: repo.root, signal, timeoutMs: 120000 })
      }
      integrated = await this.status(repo, signal)
    }, signal)
    if (integrated === undefined) {
      throw new GitError('Editor coordination did not complete integration.')
    }
    return integrated
  }

  private async push (repo: GitRepository, request: GitTransferRequest, status: GitStatus, configuration: Buffer, published: () => void, signal: AbortSignal): Promise<void> {
    await this.endpoint(repo, request.remote, true, signal)
    if (!configuration.equals(await this.configuration(repo, signal))) {throw new GitError('Remote configuration changed before publication. Refresh and review.')}
    if (status.head === null || status.branch === null) {
      throw new GitError('A local branch and commit are required to push.')
    }
    // Pin the reviewed commit, not a moving branch name. Explicit refspecs and
    // overrides prevent mirror, tag, forced or recursive-submodule publication.
    await this.runner.run([ ...protocols, '-c', `remote.${request.remote}.mirror=false`, '-c', 'push.followTags=false', 'push', '--porcelain', '--no-force', '--no-mirror', '--no-follow-tags', '--recurse-submodules=no', '--', request.remote, `${status.head}:refs/heads/${request.branch!}` ], { cwd: repo.root, signal, timeoutMs: 300000 })
    published()
    const after = await this.status(repo, signal)
    if (after.branch !== status.branch || after.head !== status.head) {
      throw new GitError('The reviewed commit was pushed, but the local branch moved during publication. Refresh before further operations; no automatic retry occurred.')
    }
    if (request.publish === true) {
      // Explicit first-publication choice only. Git normally updates the tracking
      // ref on push; fetch establishes it if a custom refmap does not do so.
      await this.runner.run([ 'config', '--local', `branch.${status.branch}.remote`, request.remote ], { cwd: repo.root, signal })
      await this.runner.run([ 'config', '--local', `branch.${status.branch}.merge`, `refs/heads/${request.branch!}` ], { cwd: repo.root, signal })
      // Do not manufacture a ref or overwrite external tracking updates here.
    }
  }

  async testConnection (repo: GitRepository, remote: string, token: string, signal: AbortSignal): Promise<void> {
    await this.preview(repo, { command: 'fetch', repositoryId: repo.id, remote, token }, signal)
    // Listing HEAD also succeeds for an empty remote (exit 2), without fetching objects.
    await this.runner.run([ ...protocols, 'ls-remote', '--exit-code', '--', remote, 'HEAD' ], { cwd: repo.root, signal, timeoutMs: 60000, maxBytes: 65536, allowedExitCodes: [ 0, 2 ] })
  }

  async recover (repo: GitRepository, action: 'continue'|'abort', token: string, guard: GitWorkingTreeGuard, confirmAbort: () => Promise<boolean>, signal: AbortSignal): Promise<void> {
    await guard(repo, async signal => {
      await this.verifyIdentity(repo, signal)
      const status = await this.status(repo, signal)
      const state = await this.state(repo, signal, status)
      if (state.token !== token) {throw new GitError('Operation, HEAD, index or configuration changed. Refresh and review before recovery.')}
      if (state.operation !== 'merge' && state.operation !== 'rebase') {throw new GitError('Only an unfinished merge or rebase can be continued or aborted here.')}
      await requireOrdinaryIndex(this.runner, repo, signal)
      const metadata = await operationMetadata(repo)
      if ([...metadata.keys()].some(name => name.endsWith('autostash') || name === 'MERGE_AUTOSTASH')) {
        throw new GitError('This operation owns an autostash. Recover it in an external Git client to preserve the stashed edits.')
      }
      if (metadata.has('rebase-merge/update-refs')) {throw new GitError('This rebase updates additional branches. Recover it in an external Git client.')}
      if (state.operation === 'rebase' && metadata.has('rebase-apply/applying')) {
        throw new GitError('An interrupted git am operation requires an external Git client.')
      }
      if (action === 'continue') {
        if (status.files.some(file => file.conflict || file.worktree !== '.')) {throw new GitError('Resolve conflicts, save files and explicitly stage all resolutions before continuing. Unstaged/untracked files must be resolved separately.')}
        const todo = metadata.get('rebase-merge/git-rebase-todo') ?? ''
        if (todo.split('\n').some(line => line.trim() !== '' && !line.trim().startsWith('#') && !/^(pick |p |label |l |reset |t |merge -C |m -C |noop\s*$)/.test(line.trim()))) {
          throw new GitError('This rebase has interactive/exec instructions. Continue it in an external Git client; Zettlr will not run its todo commands.')
        }
      } else {
        if (status.files.some(file => file.index === '?' || file.worktree === '?')) {throw new GitError('Move untracked files safely before aborting. Git abort can replace files; nothing was discarded.')}
        if (!await confirmAbort()) {throw new GitError('Abort cancelled. The unfinished operation and resolution edits were retained.')}
      }
      // Bound overwrite checks to Git's reviewed recovery targets and replayed commits.
      if (state.operation === 'rebase' || action === 'abort') {
        const directory = metadata.has('rebase-merge/orig-head') ? 'rebase-merge' : 'rebase-apply'
        const original = (state.operation === 'rebase' ? metadata.get(`${directory}/orig-head`) : metadata.get('ORIG_HEAD'))?.trim()
        const target = action === 'abort' ? original : metadata.get(`${directory}/onto`)?.trim()
        validateOid(original); validateOid(target)
        await this.protectIgnored(repo, original, target, state.operation === 'rebase' && action === 'continue', signal)
      }
      const ready = await this.status(repo, signal)
      if ((await this.state(repo, signal, ready)).token !== token) {throw new GitError('Operation changed during recovery preparation. Refresh and review.')}
      if (action === 'continue' ? ready.files.some(file => file.conflict || file.worktree !== '.') : ready.files.some(file => file.index === '?' || file.worktree === '?')) {
        throw new GitError('Working files changed during recovery preparation. Resolve unstaged/untracked files and review again; nothing was discarded.')
      }
      await this.runner.run(state.operation === 'merge'
        ? action === 'continue' ? [ 'commit', '--no-edit' ] : [ 'merge', '--abort' ]
        : [ '-c', 'rebase.updateRefs=false', '-c', 'submodule.recurse=false', 'rebase', action === 'continue' ? '--continue' : '--abort' ],
      { cwd: repo.root, signal, timeoutMs: 120000, noEditor: true })
    }, signal)
  }

  async transfer (repo: GitRepository, request: GitTransferRequest, guard: GitWorkingTreeGuard, hooks: GitTransferHooks, signal: AbortSignal): Promise<GitTransferResult> {
    const completed: GitTransferStep[] = []
    try {
      await this.preview(repo, request, signal)
      const initial = await this.status(repo, signal)
      const configuration = await this.configuration(repo, signal)
      let reviewed = initial
      if (request.command !== 'push') {
        hooks.progress('fetch')
        await this.preview(repo, request, signal)
        await this.fetch(repo, request.remote, signal)
        completed.push('fetch')
      }
      if (request.command === 'pull' || request.command === 'sync') {
        reviewed = await this.integrate(repo, request, initial, guard, hooks, signal)
        completed.push('integrate') // Only after the document barrier has reconciled successfully.
      }
      if (request.command === 'push' || request.command === 'sync') {
        await this.verifyIdentity(repo, signal)
        const current = await this.status(repo, signal)
        const state = await this.state(repo, signal, current)
        if (state.operation !== 'none' || current.branch !== initial.branch || current.head !== reviewed.head || current.indexToken !== reviewed.indexToken ||
          !configuration.equals(await this.configuration(repo, signal)) || (request.command === 'push' && state.token !== request.token)) {
          throw new GitError('Repository state changed; publication stopped. Refresh and review.')
        }
        hooks.progress('push')
        await this.push(repo, request, current, configuration, () => completed.push('push'), signal)
      }
      return { completed }
    } catch (err) {
      const detail = err instanceof GitError ? err.message : 'Repository access or editor coordination failed. Refresh and inspect actual state.'
      let guidance = ''
      if (/authentication failed|could not read (username|password)|terminal prompts disabled|permission denied \(publickey\)/i.test(detail)) {
        guidance = ' Use an HTTPS credential manager or load the SSH key into your SSH agent. Browser sign-in depends on the installed helper; never put tokens in remote URLs.'
      } else if (/host key verification failed/i.test(detail)) {
        guidance = ' Verify the server host key outside Zettlr first. Do not disable SSH host-key verification.'
      } else if (/repository not found|403|permission.*denied/i.test(detail)) {
        guidance = ' Verify the remote URL and account permissions. Authentication alone does not grant write access.'
      }
      throw new GitError(`Completed steps: ${completed.join(', ') || 'none'}. ${detail}${guidance}\nA failed/cancelled transfer may still have changed local or remote state. No automatic rollback, stash, force-push or retry was performed. Resolve and stage conflicts, then use Continue or Abort. Advanced operations may require an external Git client.`)
    }
  }
}
