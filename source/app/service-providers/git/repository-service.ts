import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'
import type { GitRepository, GitStatus, GitHistory, GitRemote, GitDiffTarget } from '@dts/common/git'
import type { GitRunner } from './git-runner'
import { GitError, redactGitOutput } from './git-runner'
import { parseHistory, parseStatus } from './parsers'
import { GitOperationCoordinator } from './operation-coordinator'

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

  constructor (private readonly runner: GitRunner) {}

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

  async remotes (id: string): Promise<GitRemote[]> {
    return await this.withRepository(id, async (repo, signal) => {
      const names = await this.runner.run(['remote'], { cwd: repo.root, signal })
      const remotes: GitRemote[] = []
      for (const name of names.stdout.toString('utf8').split('\n').filter(Boolean)) {
        const url = await this.runner.run([ 'remote', 'get-url', '--', name ], { cwd: repo.root, signal })
        remotes.push({ name, url: redactGitOutput(url.stdout.toString('utf8').trim()) })
      }
      return remotes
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
      for (const marker of [ 'MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD' ]) {
        try {
          await fs.access(path.join(repo.gitDir, marker))
        } catch {
          continue
        }
        throw new GitError('Finish or abort the ongoing merge/rebase/cherry-pick in an external Git client before committing here.')
      }
      // No paths, -a, --amend, --no-verify, or signing override: commit precisely the index.
      await this.runner.run([ 'commit', '--file=-' ], { cwd: repo.root, signal, input: message, timeoutMs: 120000 })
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
        args.push('--', filePath)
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
