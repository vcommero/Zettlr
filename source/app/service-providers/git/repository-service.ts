import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import type { GitRepository, GitStatus, GitHistory, GitRemote, GitDiffTarget, GitBranch, GitWorkflow, GitTransferRequest, GitTransferPreview, GitTransferResult } from '@dts/common/git'
import type { GitRunner } from './git-runner'
import { GitError, redactGitOutput } from './git-runner'
import { parseHistory, parseStatus } from './parsers'
import { GitOperationCoordinator } from './operation-coordinator'
import { initializeRepository, cloneRepository } from './repository-setup'
import { validateBranchName, validateBranchRef, validateOid, validateToken, validateRemoteName, validateRemoteUrl } from './input-validation'
import { GitRemoteWorkflow, type GitTransferHooks } from './remote-workflow'
import { requireOrdinaryIndex } from './working-tree-safety'
import { gitDiagnostics, commitGuidance } from './diagnostics'

/** Required for every working-tree mutation; supplied by the main-process document manager. */
export type GitWorkingTreeGuard = (repo: GitRepository, operation: (signal: AbortSignal) => Promise<void>, signal: AbortSignal) => Promise<void>

export function isInsideRepository (root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
}

export function validateRepositoryPath (value: unknown): asserts value is string {
  if (typeof value !== 'string' || value === '' || value.includes('\0') || value.includes('\ufffd') ||
    path.posix.isAbsolute(value) || path.win32.isAbsolute(value) ||
    value.split(/[\\/]/).some(p => p === '..' || p.toLowerCase() === '.git')) {
    throw new GitError('Invalid repository-relative path.')
  }
}

/** Git repository services have no Electron/UI dependencies. Registration is authorization. */
export class RepositoryService {
  private readonly repositories = new Map<string, GitRepository>()
  private readonly operations = new GitOperationCoordinator()
  private readonly remoteWorkflow: GitRemoteWorkflow

  constructor (private readonly runner: GitRunner) {
    this.remoteWorkflow = new GitRemoteWorkflow(runner,
      async (repo, signal) => await this.statusFor(repo, signal),
      async (repo, signal) => {
        if ((await this.discover(repo.root, signal)).id !== repo.id) {
          throw new GitError('Repository location changed. Reattach before continuing.')
        }
      })
  }

  list (): GitRepository[] {
    return [...this.repositories.values()].map(repo => ({ ...repo }))
  }

  async discover (directory: string, signal?: AbortSignal): Promise<GitRepository> {
    const cwd = await fs.realpath(directory)
    const run = async (args: string[]): Promise<string> => {
      const result = await this.runner.run([ 'rev-parse', ...args ], { cwd, signal })
      // Strip only Git's final newline, not whitespace in a directory name.
      return result.stdout.toString('utf8').replace(/\r?\n$/, '')
    }
    if (await run(['--is-inside-work-tree']) !== 'true') {
      throw new GitError('Select a working-tree repository, not a bare repository.')
    }
    const root = await fs.realpath(await run(['--show-toplevel']))
    const gitDir = await fs.realpath(await run(['--absolute-git-dir']))
    const commonDir = await fs.realpath(await run([ '--path-format=absolute', '--git-common-dir' ]))
    const id = createHash('sha256').update(JSON.stringify([ root, gitDir, commonDir ])).digest('hex')
    return { id, root, gitDir, commonDir }
  }

  /** Only call after the native trust/enable dialog or validated local trust restoration. */
  register (repository: GitRepository): void {
    this.repositories.set(repository.id, { ...repository })
  }

  remove (id: string): void {
    const repo = this.get(id)
    if (this.operations.busy(repo.commonDir)) {
      throw new GitError('Wait for the current Git operation to finish before disabling this repository.')
    }
    this.repositories.delete(id)
  }

  get (id: string): GitRepository {
    const repo = this.repositories.get(id)
    if (repo === undefined) {
      throw new GitError('This repository is not enabled. Attach it first.')
    }
    return { ...repo }
  }

  cancel (id: string): void {
    this.get(id)
    this.operations.cancel(id)
  }

  async shutdown (): Promise<void> {
    await this.operations.shutdown()
  }

  async initialize (directory: string, initialBranch: string, signal: AbortSignal): Promise<GitRepository> {
    const root = await fs.realpath(directory)
    return await this.operations.run(`setup:${root}`, root, async signal => {
      await initializeRepository(this.runner, root, initialBranch, signal)
      return await this.discoverSetup(root, signal)
    }, signal)
  }

  async clone (parent: string, folderName: string, url: string, branch: string|undefined, signal: AbortSignal): Promise<GitRepository> {
    const root = await fs.realpath(parent)
    return await this.operations.run(`setup:${path.join(root, folderName)}`, root, async signal => {
      const destination = await cloneRepository(this.runner, root, folderName, url, branch, signal)
      return await this.discoverSetup(destination, signal)
    }, signal)
  }

  private async discoverSetup (directory: string, signal: AbortSignal): Promise<GitRepository> {
    const repo = await this.discover(directory, signal)
    if (repo.root !== directory || repo.gitDir !== path.join(directory, '.git') || repo.commonDir !== repo.gitDir) {
      throw new GitError('Setup left an unexpected repository layout. No trust was granted; inspect the destination and attach it explicitly if appropriate.')
    }
    return repo
  }

  private async withRepository<T> (id: string, operation: (repo: GitRepository, signal: AbortSignal) => Promise<T>): Promise<T> {
    const repo = this.get(id)
    return await this.operations.run(repo.commonDir, id, async signal => {
      // A moved/replaced .git file must not redirect authorization to another repo.
      if ((await this.discover(repo.root, signal)).id !== repo.id) {
        throw new GitError('Repository location changed. Disable and reattach it before continuing.')
      }
      return await operation(repo, signal)
    })
  }

  private async statusFor (repo: GitRepository, signal: AbortSignal): Promise<GitStatus> {
    const result = await this.runner.run([ 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--ignore-submodules=none' ], { cwd: repo.root, signal })
    const status = parseStatus(result.stdout)
    const index = await this.runner.run([ 'ls-files', '--stage', '-z' ], { cwd: repo.root, signal })
    status.indexToken = createHash('sha256').update(status.head ?? '').update(index.stdout).digest('hex')
    return status
  }

  async status (id: string): Promise<GitStatus> {
    return await this.withRepository(id, async (repo, signal) => await this.statusFor(repo, signal))
  }

  async workflowStatus (id: string): Promise<{ status: GitStatus, workflow: GitWorkflow }> {
    return await this.withRepository(id, async (repo, signal) => {
      const status = await this.statusFor(repo, signal)
      return { status, workflow: await this.remoteWorkflow.state(repo, signal, status) }
    })
  }

  async diagnostics (id: string) {
    return await this.withRepository(id, async (repo, signal) => await gitDiagnostics(this.runner, repo, signal))
  }

  async testConnection (id: string, remote: string, token: string): Promise<void> {
    validateRemoteName(remote); validateToken(token)
    await this.withRepository(id, async (repo, signal) => await this.remoteWorkflow.testConnection(repo, remote, token, signal))
  }

  async recover (id: string, action: 'continue'|'abort', token: string, guard: GitWorkingTreeGuard, confirmAbort: () => Promise<boolean>): Promise<void> {
    validateToken(token)
    await this.withRepository(id, async (repo, signal) => await this.remoteWorkflow.recover(repo, action, token, guard, confirmAbort, signal))
  }

  async previewTransfer (request: GitTransferRequest): Promise<GitTransferPreview> {
    return await this.withRepository(request.repositoryId, async (repo, signal) => await this.remoteWorkflow.preview(repo, request, signal))
  }

  async transfer (request: GitTransferRequest, guard: GitWorkingTreeGuard, hooks: GitTransferHooks): Promise<GitTransferResult> {
    return await this.withRepository(request.repositoryId, async (repo, signal) => await this.remoteWorkflow.transfer(repo, request, guard, hooks, signal))
  }

  async remotes (id: string): Promise<GitRemote[]> {
    return await this.withRepository(id, async (repo, signal) => await this.remotesFor(repo, signal))
  }

  private async remotesFor (repo: GitRepository, signal: AbortSignal): Promise<GitRemote[]> {
    const names = await this.runner.run(['remote'], { cwd: repo.root, signal })
    const remotes: GitRemote[] = []
    const config = await this.runner.run([ 'config', '--local', '-z', '--get-regexp', '^remote\\.' ], { cwd: repo.root, signal, allowedExitCodes: [ 0, 1 ] })
    for (const name of names.stdout.toString('utf8').split('\n').filter(Boolean)) {
      const urls = async (push: boolean, fallback: string[] = []): Promise<string[]> => {
        const result = await this.runner.run([ 'remote', 'get-url', '--all', ...(push ? ['--push'] : []), '--', name ], { cwd: repo.root, signal, allowedExitCodes: [ 0, 2 ] })
        if (result.code === 0) {
          return result.stdout.toString('utf8').replace(/\r?\n$/, '').split('\n').map(redactGitOutput)
        }
        // Some Git versions list global/included remotes but reject get-url for
        // them. Display their configured values safely; editing stays external.
        const raw = await this.runner.run([ 'config', '--includes', '-z', '--get-all', `remote.${name}.${push ? 'pushurl' : 'url'}` ], { cwd: repo.root, signal, allowedExitCodes: [ 0, 1 ] })
        const configured = raw.stdout.toString('utf8').split('\0').filter(Boolean).map(redactGitOutput)
        return configured.length > 0 ? configured : fallback
      }
      const fetchUrls = await urls(false)
      const pushUrls = await urls(true, fetchUrls)
      remotes.push({ name, url: fetchUrls[0] ?? '', fetchUrls, pushUrls, configToken: createHash('sha256').update(name).update(config.stdout).digest('hex') })
    }
    return remotes
  }

  async setRemote (id: string, name: string, fetchUrl?: string, pushUrl?: string, configToken?: string): Promise<void> {
    validateRemoteName(name)
    if (fetchUrl !== undefined) {
      validateRemoteUrl(fetchUrl)
    }
    if (pushUrl !== undefined && pushUrl !== '') {
      validateRemoteUrl(pushUrl)
    }
    if (fetchUrl === undefined && pushUrl === undefined) {
      throw new GitError('Enter a fetch or push URL to change.')
    }
    await this.withRepository(id, async (repo, signal) => {
      const existing = (await this.remotesFor(repo, signal)).find(remote => remote.name === name)
      if (existing === undefined) {
        if (configToken !== undefined || fetchUrl === undefined) {
          throw new GitError('Remote configuration changed, or a new remote needs a fetch URL. Refresh and review.')
        }
        await this.runner.run([ 'remote', 'add', '--', name, fetchUrl ], { cwd: repo.root, signal })
      } else {
        if (configToken !== existing.configToken) {
          throw new GitError('Remote configuration changed. Refresh and review before editing it.')
        }
        if (existing.fetchUrls.length > 1 || existing.pushUrls.length > 1) {
          throw new GitError('This remote has multiple URLs. Edit its configuration in an external Git client to preserve that advanced setup.')
        }
        for (const key of [ 'url', 'pushurl' ]) {
          const args = [ '-z', '--get-all', `remote.${name}.${key}` ]
          const local = await this.runner.run([ 'config', '--local', ...args ], { cwd: repo.root, signal, allowedExitCodes: [ 0, 1 ] })
          const effective = await this.runner.run([ 'config', '--includes', ...args ], { cwd: repo.root, signal, allowedExitCodes: [ 0, 1 ] })
          if (!local.stdout.equals(effective.stdout)) {
            throw new GitError('This remote inherits URLs from global or included configuration. Edit that advanced setup in an external Git client.')
          }
        }
        if (fetchUrl !== undefined) {
          await this.runner.run([ 'remote', 'set-url', '--', name, fetchUrl ], { cwd: repo.root, signal })
        }
      }
      if (pushUrl === '') {
        await this.runner.run([ 'config', '--local', '--unset-all', `remote.${name}.pushurl` ], { cwd: repo.root, signal, allowedExitCodes: [ 0, 5 ] })
      } else if (pushUrl !== undefined) {
        await this.runner.run([ 'remote', 'set-url', '--push', '--', name, pushUrl ], { cwd: repo.root, signal })
      }
    })
  }

  private async branchesFor (repo: GitRepository, signal: AbortSignal): Promise<GitBranch[]> {
    const result = await this.runner.run([ 'for-each-ref', '--sort=refname', '--format=%(refname)%00%(objectname)%00%(upstream:short)%00%(if)%(worktreepath)%(then)1%(else)0%(end)%00%(symref)', 'refs/heads/', 'refs/remotes/' ], { cwd: repo.root, signal })
    return result.stdout.toString('utf8').split('\n').filter(Boolean).flatMap(record => {
      const [ ref, oid, upstream, worktree, symbolic ] = record.split('\0')
      if (symbolic !== '') {
        return []
      }
      validateBranchRef(ref); validateOid(oid)
      return [{ ref, name: ref.replace(/^refs\/(heads|remotes)\//, ''), oid, upstream, remote: ref.startsWith('refs/remotes/'), checkedOut: worktree === '1' }]
    })
  }

  async branches (id: string): Promise<GitBranch[]> {
    return await this.withRepository(id, async (repo, signal) => await this.branchesFor(repo, signal))
  }

  private async requireBranch (repo: GitRepository, ref: string, oid: string, signal: AbortSignal): Promise<GitBranch> {
    validateBranchRef(ref); validateOid(oid)
    const branch = (await this.branchesFor(repo, signal)).find(branch => branch.ref === ref)
    if (branch === undefined || branch.oid !== oid) {
      throw new GitError('The selected branch changed. Refresh and review before continuing.')
    }
    return branch
  }

  async setUpstream (id: string, name: string, oid: string, upstream: string|null, upstreamOid?: string): Promise<void> {
    validateBranchName(name); validateOid(oid)
    await this.withRepository(id, async (repo, signal) => {
      await this.requireBranch(repo, `refs/heads/${name}`, oid, signal)
      if (upstream !== null) {
        if (!upstream.startsWith('refs/remotes/')) {
          throw new GitError('Select a remote-tracking branch for the upstream.')
        }
        validateOid(upstreamOid)
        await this.requireBranch(repo, upstream, upstreamOid, signal)
      }
      await this.runner.run([ 'branch', ...(upstream === null ? ['--unset-upstream'] : [`--set-upstream-to=${upstream}`]), '--', name ], { cwd: repo.root, signal })
    })
  }

  private async assertNoOperation (repo: GitRepository): Promise<void> {
    for (const marker of [ 'MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer', 'BISECT_LOG' ]) {
      try {
        await fs.access(path.join(repo.gitDir, marker))
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          continue
        } throw err
      }
      throw new GitError('Finish or abort the ongoing merge/rebase/cherry-pick/bisect in an external Git client before changing branches.')
    }
  }

  private async changeBranch (id: string, indexToken: string, guard: GitWorkingTreeGuard, operation: (repo: GitRepository, signal: AbortSignal) => Promise<void>): Promise<void> {
    validateToken(indexToken)
    await this.withRepository(id, async (repo, signal) => await guard(repo, async signal => {
      // Recheck AFTER Save and Continue and I/O drain; no implicit stash/discard.
      if ((await this.discover(repo.root, signal)).id !== repo.id) {
        throw new GitError('Repository location changed. Reattach before continuing.')
      }
      const status = await this.statusFor(repo, signal)
      if (status.indexToken !== indexToken) {
        throw new GitError('HEAD or staged changes changed. Refresh and review before switching branches.')
      }
      await this.assertNoOperation(repo)
      await requireOrdinaryIndex(this.runner, repo, signal)
      if (status.files.length > 0) {
        throw new GitError('Commit or otherwise resolve all staged, unstaged and untracked changes before switching branches. Nothing was stashed or discarded.')
      }
      await operation(repo, signal)
    }, signal))
  }

  async createBranch (id: string, name: string, indexToken: string, guard: GitWorkingTreeGuard): Promise<void> {
    validateBranchName(name)
    await this.changeBranch(id, indexToken, guard, async (repo, signal) => {
      await this.runner.run([ 'check-ref-format', `refs/heads/${name}` ], { cwd: repo.root, signal })
      const status = await this.statusFor(repo, signal)
      if (status.head === null) {
        throw new GitError('Create the first commit before creating another branch.')
      }
      await this.runner.run([ 'switch', '--no-guess', '--no-overwrite-ignore', '--no-recurse-submodules', '--create', name ], { cwd: repo.root, signal, timeoutMs: 120000 })
    })
  }

  async switchBranch (id: string, ref: string, oid: string, indexToken: string, localName: string|undefined, guard: GitWorkingTreeGuard): Promise<void> {
    validateBranchRef(ref); validateOid(oid)
    if (ref.startsWith('refs/remotes/')) {
      validateBranchName(localName)
    }
    await this.changeBranch(id, indexToken, guard, async (repo, signal) => {
      const branch = await this.requireBranch(repo, ref, oid, signal)
      if (branch.remote) {
        await this.runner.run([ 'check-ref-format', `refs/heads/${localName!}` ], { cwd: repo.root, signal })
      }
      await this.runner.run(branch.remote
        ? [ 'switch', '--no-overwrite-ignore', '--no-recurse-submodules', '--track', '--create', localName!, '--', ref ]
        : [ 'switch', '--no-guess', '--no-overwrite-ignore', '--no-recurse-submodules', '--', branch.name ], { cwd: repo.root, signal, timeoutMs: 120000 })
    })
  }

  async stage (id: string, paths: string[]): Promise<void> {
    await this.withRepository(id, async (repo, signal) => {
      const status = await this.statusFor(repo, signal)
      const selected = this.selectedPaths(status, paths, false)
      // A staged rename's old name is no longer in the index. Only stage the
      // selected destination, never other files which happen to match a glob.
      await this.runner.run([ 'add', '--', ...selected ], { cwd: repo.root, signal })
    })
  }

  async unstage (id: string, paths: string[]): Promise<void> {
    await this.withRepository(id, async (repo, signal) => {
      const status = await this.statusFor(repo, signal)
      const selected = this.selectedPaths(status, paths)
      const args = status.head === null
        ? [ 'rm', '--cached', '-f', '--', ...selected ]
        : [ 'restore', '--staged', '--', ...selected ]
      await this.runner.run(args, { cwd: repo.root, signal })
    })
  }

  private selectedPaths (status: GitStatus, paths: string[], includeOriginal = true): string[] {
    if (paths.length === 0 || paths.length > 500) {
      throw new GitError('Select between 1 and 500 files.')
    }
    const selected = new Set<string>()
    for (const filePath of paths) {
      validateRepositoryPath(filePath)
      const file = status.files.find(file => file.path === filePath)
      if (file === undefined) {
        throw new GitError('The file status changed. Refresh and review your selection.')
      }
      selected.add(file.path)
      if (includeOriginal && file.originalPath !== undefined) {
        validateRepositoryPath(file.originalPath)
        selected.add(file.originalPath)
      }
    }
    return [...selected]
  }

  async commit (id: string, message: string, indexToken: string): Promise<void> {
    if (message.trim() === '' || message.length > 65536 || message.includes('\0')) {
      throw new GitError('Enter a commit message (up to 65536 characters).')
    }
    await this.withRepository(id, async (repo, signal) => {
      const status = await this.statusFor(repo, signal)
      if (status.indexToken !== indexToken) {
        throw new GitError('The staged changes or HEAD changed. Refresh and review them before committing.')
      }
      if (status.files.some(file => file.conflict)) {
        throw new GitError('Resolve all conflicts before committing.')
      }
      if (!status.files.some(file => file.index !== '.' && file.index !== '?')) {
        throw new GitError('There are no staged changes to commit.')
      }
      for (const marker of [ 'MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer', 'BISECT_LOG' ]) {
        try {
          await fs.access(path.join(repo.gitDir, marker))
        } catch {
          continue
        }
        throw new GitError('Finish or abort the ongoing merge/rebase/cherry-pick/bisect in an external Git client before committing here.')
      }
      // No paths, -a, --amend, --no-verify, or signing override: commit precisely the index.
      try {
        await this.runner.run([ 'commit', '--file=-' ], { cwd: repo.root, signal, input: message, timeoutMs: 120000 })
      } catch (err) {
        if (err instanceof GitError) {throw new GitError(err.message + commitGuidance(err.message), err.code)}
        throw err
      }
    })
  }

  private async historyRevisions (repo: GitRepository, signal: AbortSignal, filePath?: string): Promise<{ token: string, tips: string[] }> {
    const head = await this.runner.run([ 'rev-parse', '--verify', '--quiet', 'HEAD' ], { cwd: repo.root, signal, allowedExitCodes: [ 0, 1 ] })
    const refs = await this.runner.run([ 'for-each-ref', '--sort=refname', '--format=%(objectname) %(refname)' ], { cwd: repo.root, signal })
    const tips = new Set<string>()
    const records = filePath === undefined
      ? [ head.stdout.toString('utf8'), ...refs.stdout.toString('utf8').split('\n') ]
      : [head.stdout.toString('utf8')]
    for (const record of records) {
      const oid = record.split(' ')[0].trim()
      if (oid === '') {
        continue
      }
      if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(oid)) {
        throw new GitError('Invalid history revision.')
      }
      tips.add(oid)
    }
    const hash = createHash('sha256').update(JSON.stringify([ repo.id, filePath ?? null ])).update(head.stdout).update(refs.stdout)
    // Fetch --deepen can change ancestry without moving HEAD or any ref.
    // Grafts (legacy repositories) can also change the traversed graph.
    for (const metadata of [ 'shallow', 'info/grafts' ]) {
      hash.update(`\0${metadata}\0`)
      let handle
      try {
        handle = await fs.open(path.join(repo.commonDir, metadata), 'r')
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          continue
        }
        throw err
      }
      try {
        let bytes = 0
        for await (const raw of handle.createReadStream({ autoClose: false, signal })) {
          const chunk: unknown = raw
          if (!Buffer.isBuffer(chunk)) {
            throw new GitError('Invalid Git ancestry metadata.')
          }
          bytes += chunk.length
          if (bytes > 8 * 1024 * 1024) {
            throw new GitError('Git ancestry metadata is too large to inspect.')
          }
          hash.update(chunk)
        }
      } finally {
        await handle.close()
      }
    }
    const token = hash.digest('hex')
    return { token, tips: [...tips] }
  }

  async history (id: string, skip: number, filePath?: string, revisionToken?: string): Promise<GitHistory> {
    if (!Number.isSafeInteger(skip) || skip < 0 || skip > 1000000) {
      throw new GitError('Invalid history offset.')
    }
    if (filePath !== undefined) {
      validateRepositoryPath(filePath)
    }
    if ((skip > 0 || revisionToken !== undefined) && (typeof revisionToken !== 'string' || !/^[0-9a-f]{64}$/.test(revisionToken))) {
      throw new GitError('Invalid history revision token. Refresh history before loading more.')
    }
    return await this.withRepository(id, async (repo, signal) => {
      const revisions = await this.historyRevisions(repo, signal, filePath)
      if (revisionToken !== undefined && revisionToken !== revisions.token) {
        throw new GitError('Git history changed. Refresh history before loading more.')
      }
      if (revisions.tips.length === 0) {
        return { commits: [], hasMore: false, revisionToken: revisions.token }
      }
      // Feed resolved OIDs over stdin (not moving ref names or --all), avoiding
      // command-line limits in repositories with many refs. The token also binds
      // ref labels, so external changes invalidate rather than silently shift pages.
      const args = [ 'log', '--stdin', '--topo-order', '--date=iso-strict', '--no-show-signature', '-z', '--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%D', '--max-count=51', `--skip=${skip}` ]
      if (filePath !== undefined) {
        args.push('--follow', '--', filePath)
      }
      const result = await this.runner.run(args, { cwd: repo.root, signal, input: `${revisions.tips.join('\n')}\n` })
      if ((await this.historyRevisions(repo, signal, filePath)).token !== revisions.token) {
        throw new GitError('Git history changed. Refresh history before loading more.')
      }
      const commits = parseHistory(result.stdout)
      return { commits: commits.slice(0, 50), hasMore: commits.length > 50, revisionToken: revisions.token }
    })
  }

  async diff (id: string, filePath: string, target: GitDiffTarget): Promise<string> {
    validateRepositoryPath(filePath)
    return await this.withRepository(id, async (repo, signal) => {
      const status = await this.statusFor(repo, signal)
      const file = status.files.find(file => file.path === filePath)
      if (file === undefined) {
        throw new GitError('The file status changed. Refresh the changes list.')
      }
      if (file.index === '?' && target === 'worktree') {
        const absolute = path.join(repo.root, filePath)
        const metadata = await fs.lstat(absolute)
        if (!metadata.isFile()) {
          return 'Untracked link or special file. Preview is unavailable.'
        }
        if (!isInsideRepository(repo.root, await fs.realpath(absolute))) {
          throw new GitError('The file resolves outside the repository.')
        }
        if (metadata.size > 1024 * 1024) {
          return 'File exceeds the 1 MiB preview limit.'
        }
        const handle = await fs.open(absolute, 'r')
        try {
          const buffer = Buffer.alloc(1024 * 1024 + 1)
          const { bytesRead } = await handle.read(buffer)
          if (bytesRead > 1024 * 1024) {
            return 'File exceeds the 1 MiB preview limit.'
          }
          const content = buffer.subarray(0, bytesRead)
          return content.includes(0) ? 'Binary file. Preview is unavailable.' : content.toString('utf8').split('\n').map(line => `+${line}`).join('\n')
        } finally {
          await handle.close()
        }
      }
      const args = [ 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames' ]
      if (target === 'index') {
        args.push('--cached')
      }
      args.push('--', filePath)
      if (file.originalPath !== undefined) {
        args.push(file.originalPath)
      }
      return (await this.runner.run(args, { cwd: repo.root, signal, maxBytes: 2 * 1024 * 1024 })).stdout.toString('utf8')
    })
  }

  async compareCommits (id: string, from: string, to: string): Promise<string> {
    validateOid(from); validateOid(to)
    return await this.withRepository(id, async (repo, signal) => {
      return (await this.runner.run([ 'diff', '--stat', '--patch', '--no-ext-diff', '--no-textconv', '--no-color', `${from}^{commit}`, `${to}^{commit}`, '--' ], { cwd: repo.root, signal, maxBytes: 2 * 1024 * 1024 })).stdout.toString('utf8')
    })
  }

  async commitDiff (id: string, oid: string): Promise<string> {
    if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(oid)) {
      throw new GitError('Invalid commit ID.')
    }
    return await this.withRepository(id, async (repo, signal) => {
      return (await this.runner.run([ 'show', '--format=fuller', '--stat', '--patch', '--no-ext-diff', '--no-textconv', '--no-color', '--no-show-signature', '--diff-merges=first-parent', oid, '--' ], {
        cwd: repo.root, signal, maxBytes: 2 * 1024 * 1024
      })).stdout.toString('utf8')
    })
  }
}
