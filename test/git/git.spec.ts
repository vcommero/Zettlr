import { strict as assert } from 'assert'
import { promises as fs } from 'fs'
import path from 'path'
import { GitRunner, checkGit, findGitExecutable, gitEnvironment, redactGitOutput } from '../../source/app/service-providers/git/git-runner'
import { RepositoryService, validateRepositoryPath, isInsideRepository } from '../../source/app/service-providers/git/repository-service'
import { parseStatus } from '../../source/app/service-providers/git/parsers'
import { validateGitRequest } from '../../source/app/service-providers/git/validate-request'
import { GitOperationCoordinator } from '../../source/app/service-providers/git/operation-coordinator'
import { layoutGitGraph } from '../../source/common/util/git-graph'
import type { GitRepository, GitCommit } from '../../source/types/common/git'

describe('Git integration', function () {
  this.timeout(20000)
  let temp: string
  let root: string
  let runner: GitRunner
  let service: RepositoryService
  let repo: GitRepository
  const git = async (...args: string[]): Promise<string> => (await runner.run(args, { cwd: root })).stdout.toString('utf8')
  const write = async (file: string, content: string): Promise<void> => { await fs.writeFile(path.join(root, file), content) }
  const commit = async (message: string): Promise<void> => { await service.commit(repo.id, message, (await service.status(repo.id)).indexToken) }

  beforeEach(async () => {
    // Workspace-contained fixtures also run in restricted sandboxes. Never touch user Git config.
    const cache = path.resolve('.yarn')
    await fs.mkdir(cache, { recursive: true })
    temp = await fs.mkdtemp(path.join(cache, 'zettlr-git-test-'))
    root = path.join(temp, 'repository')
    const home = path.join(temp, 'home')
    await fs.mkdir(root)
    await fs.mkdir(home)
    const globalConfig = path.join(home, 'gitconfig')
    await fs.writeFile(globalConfig, '')
    runner = new GitRunner(await findGitExecutable(), {
      ...gitEnvironment(), HOME: home, XDG_CONFIG_HOME: home,
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig
    })
    await git('init', '--initial-branch=main')
    await git('config', 'user.name', 'Zettlr Test')
    await git('config', 'user.email', 'zettlr-test@example.invalid')
    await git('config', 'commit.gpgSign', 'false')
    await git('config', 'core.autocrlf', 'false')
    service = new RepositoryService(runner)
    repo = await service.discover(root)
    service.register(repo)
  })

  afterEach(async () => {
    await service?.shutdown()
    if (temp !== undefined) await fs.rm(temp, { recursive: true, force: true })
  })


  it('follows file renames and compares arbitrary pinned commits without touching files', async () => {
    await write('old.md', 'original\n'); await service.stage(repo.id, ['old.md']); await commit('original')
    const before = (await git('rev-parse', 'HEAD')).trim()
    await git('mv', 'old.md', 'new.md'); await commit('rename')
    await write('new.md', 'changed\n'); await service.stage(repo.id, ['new.md']); await commit('changed')
    const after = (await git('rev-parse', 'HEAD')).trim()
    const history = await service.history(repo.id, 0, 'new.md')
    assert.deepEqual(history.commits.map(commit => commit.subject), ['changed', 'rename', 'original'])
    const patch = await service.compareCommits(repo.id, before, after)
    assert.match(patch, /original/); assert.match(patch, /changed/)
    assert.equal(await fs.readFile(path.join(root, 'new.md'), 'utf8'), 'changed\n')
    await assert.rejects(service.compareCommits(repo.id, '--all', after), /Invalid/)
  })

  it('discovers containing repositories and reports unborn branches', async () => {
    const nested = path.join(root, 'subdirectory')
    await fs.mkdir(nested)
    assert.equal((await service.discover(nested)).id, repo.id)
    const status = await service.status(repo.id)
    assert.equal(status.branch, 'main')
    assert.equal(status.head, null)
    assert.deepEqual(status.files, [])
    const history = await service.history(repo.id, 0)
    assert.deepEqual(history.commits, [])
    assert.equal(history.hasMore, false)
    assert.match(history.revisionToken, /^[0-9a-f]{64}$/)
  })

  it('requires registration and forgets disabled repositories', async () => {
    service.remove(repo.id)
    await assert.rejects(service.status(repo.id), /not enabled/)
    assert.deepEqual(service.list(), [])
  })

  it('stages literal filenames without expanding pathspecs', async () => {
    const names = ['a[b].md', '-leading.md', 'spaces and ünicode.md']
    if (process.platform !== 'win32') names.push('line\nbreak.md', ':(glob)*.md')
    await write('ab.md', 'not selected')
    for (const name of names) await write(name, 'selected')
    await service.stage(repo.id, names)
    const status = await service.status(repo.id)
    assert.deepEqual(status.files.filter(f => f.index === 'A').map(f => f.path).sort(), names.sort())
    assert.equal(status.files.find(f => f.path === 'ab.md')?.index, '?')
    await commit('literal paths')
    assert.deepEqual((await service.status(repo.id)).files.map(f => f.path), ['ab.md'])
  })

  it('unstages initial additions without removing files', async () => {
    await write('new.md', 'staged')
    await service.stage(repo.id, ['new.md'])
    await write('new.md', 'more edits')
    await service.unstage(repo.id, ['new.md'])
    assert.equal(await fs.readFile(path.join(root, 'new.md'), 'utf8'), 'more edits')
    assert.equal((await service.status(repo.id)).files[0].index, '?')
  })

  it('commits exactly the index, preserving partially staged working-tree changes', async () => {
    await write('note.md', 'initial\n')
    await service.stage(repo.id, ['note.md'])
    await commit('initial')
    await write('note.md', 'staged\n')
    await git('add', '--', 'note.md') // External client staging must be preserved.
    await write('note.md', 'unstaged\n')
    const status = await service.status(repo.id)
    assert.equal(status.files[0].index, 'M')
    assert.equal(status.files[0].worktree, 'M')
    assert.match(await service.diff(repo.id, 'note.md', 'index'), /\+staged/)
    assert.match(await service.diff(repo.id, 'note.md', 'worktree'), /\+unstaged/)
    await commit('only staged')
    assert.equal(await git('show', 'HEAD:note.md'), 'staged\n')
    assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), 'unstaged\n')
  })

  it('rejects stale commits even if the status letters have not changed', async () => {
    await write('note.md', 'first\n')
    await service.stage(repo.id, ['note.md'])
    const before = await service.status(repo.id)
    await write('note.md', 'second\n')
    await git('add', '--', 'note.md')
    await assert.rejects(service.commit(repo.id, 'stale', before.indexToken), /changed/)
    assert.equal((await service.status(repo.id)).head, null)
  })

  it('handles staged renames and subsequent edits without losing the source', async () => {
    await write('old name.md', 'same content\n')
    await service.stage(repo.id, ['old name.md'])
    await commit('initial')
    await git('mv', 'old name.md', 'new name.md')
    assert.equal((await service.status(repo.id)).files[0].originalPath, 'old name.md')
    await write('new name.md', 'same content\nmore\n')
    await service.stage(repo.id, ['new name.md'])
    await service.unstage(repo.id, ['new name.md'])
    assert.equal(await fs.readFile(path.join(root, 'new name.md'), 'utf8'), 'same content\nmore\n')
    assert.equal((await service.status(repo.id)).files.some(f => f.index !== '.' && f.index !== '?'), false)
  })

  it('supports deletion and restoring only the index', async () => {
    await write('note.md', 'content')
    await service.stage(repo.id, ['note.md'])
    await commit('initial')
    await fs.unlink(path.join(root, 'note.md'))
    await service.stage(repo.id, ['note.md'])
    assert.equal((await service.status(repo.id)).files[0].index, 'D')
    await service.unstage(repo.id, ['note.md'])
    assert.equal((await service.status(repo.id)).files[0].worktree, 'D')
    await assert.rejects(fs.access(path.join(root, 'note.md')))
  })

  it('recognizes worktrees, detached HEAD, and shared metadata', async () => {
    await write('note.md', 'content')
    await service.stage(repo.id, ['note.md'])
    await commit('initial')
    const worktree = path.join(temp, 'worktree')
    await git('worktree', 'add', '--detach', worktree, 'HEAD')
    const linked = await service.discover(worktree)
    service.register(linked)
    assert.notEqual(linked.id, repo.id)
    assert.notEqual(linked.gitDir, repo.gitDir)
    assert.equal(linked.commonDir, repo.commonDir)
    assert.equal((await service.status(linked.id)).branch, null)
    assert.equal((await service.history(linked.id, 0)).commits.length, 1)
  })

  it('shows history metadata and source diffs without treating metadata as HTML', async () => {
    await write('note.md', 'content\n')
    await service.stage(repo.id, ['note.md'])
    await commit('<script>alert(1)</script>\n\nbody')
    const history = await service.history(repo.id, 0)
    assert.equal(history.commits[0].subject, '<script>alert(1)</script>')
    assert.deepEqual(history.commits[0].parents, [])
    assert.match(await service.commitDiff(repo.id, history.commits[0].oid), /\+content/)
    assert.equal((await service.history(repo.id, 0, 'note.md')).commits.length, 1)
    assert.equal((await service.history(repo.id, 1, undefined, history.revisionToken)).commits.length, 0)
  })

  it('paginates history without losing the next commit', async () => {
    for (let i = 0; i < 53; i++) await git('commit', '--allow-empty', '-m', `commit ${i}`)
    const first = await service.history(repo.id, 0)
    const second = await service.history(repo.id, 50, undefined, first.revisionToken)
    assert.equal(first.commits.length, 50)
    assert.equal(first.hasMore, true)
    assert.equal(second.commits.length, 3)
    assert.equal(second.hasMore, false)
    assert.equal(new Set([...first.commits, ...second.commits].map(c => c.oid)).size, 53)
  })

  it('rejects stale history pages after external commits and ref-label changes', async () => {
    await git('commit', '--allow-empty', '-m', 'initial')
    const first = await service.history(repo.id, 0)
    await git('commit', '--allow-empty', '-m', 'external client commit')
    await assert.rejects(service.history(repo.id, 1, undefined, first.revisionToken), /history changed/)
    const refreshed = await service.history(repo.id, 0)
    assert.equal(refreshed.commits[0].subject, 'external client commit')
    assert.notEqual(first.revisionToken, refreshed.revisionToken)
    await git('tag', 'new-label')
    await assert.rejects(service.history(repo.id, 1, undefined, refreshed.revisionToken), /history changed/)
  })

  it('rejects pages if refs change during the history command', async () => {
    await git('commit', '--allow-empty', '-m', 'initial')
    const run = runner.run.bind(runner)
    runner.run = async (args, options) => {
      if (args[0] === 'log') await run(['commit', '--allow-empty', '-m', 'concurrent change'], { cwd: root })
      return await run(args, options)
    }
    await assert.rejects(service.history(repo.id, 0), /history changed/)
  })

  it('invalidates history when shallow ancestry changes without moving refs', async () => {
    await git('commit', '--allow-empty', '-m', 'first')
    await git('commit', '--allow-empty', '-m', 'second')
    const full = await service.history(repo.id, 0)
    assert.equal(full.commits.length, 2)
    await fs.writeFile(path.join(repo.commonDir, 'shallow'), `${full.commits[0].oid}\n`)
    await assert.rejects(service.history(repo.id, 1, undefined, full.revisionToken), /history changed/)
    const shallow = await service.history(repo.id, 0)
    assert.equal(shallow.commits.length, 1)
    await fs.unlink(path.join(repo.commonDir, 'shallow'))
    await assert.rejects(service.history(repo.id, 1, undefined, shallow.revisionToken), /history changed/)
  })

  it('binds pagination tokens to the file filter and requires a token for subsequent pages', async () => {
    await write('note.md', 'content')
    await service.stage(repo.id, ['note.md'])
    await commit('initial')
    const whole = await service.history(repo.id, 0)
    const filtered = await service.history(repo.id, 0, 'note.md')
    assert.notEqual(whole.revisionToken, filtered.revisionToken)
    await assert.rejects(service.history(repo.id, 1), /revision token/)
    await assert.rejects(service.history(repo.id, 1, 'note.md', whole.revisionToken), /history changed/)
    assert.equal((await service.history(repo.id, 1, 'note.md', filtered.revisionToken)).commits.length, 0)
  })

  it('does not invalidate history for unsaved-to-Git working-tree edits', async () => {
    await write('note.md', 'initial')
    await service.stage(repo.id, ['note.md'])
    await commit('initial')
    const first = await service.history(repo.id, 0)
    await write('note.md', 'uncommitted edit')
    await service.stage(repo.id, ['note.md'])
    const next = await service.history(repo.id, 1, undefined, first.revisionToken)
    assert.equal(first.revisionToken, next.revisionToken)
  })

  it('includes all branches in repository history but only HEAD for file history', async () => {
    await write('note.md', 'base')
    await service.stage(repo.id, ['note.md'])
    await commit('base')
    await git('checkout', '-b', 'side')
    await write('note.md', 'side')
    await service.stage(repo.id, ['note.md'])
    await commit('side')
    await git('tag', '-a', 'annotated', '-m', 'annotated tag')
    await git('checkout', 'main')
    assert.equal((await service.history(repo.id, 0)).commits.length, 2)
    assert.equal((await service.history(repo.id, 0, 'note.md')).commits.length, 1)
    // Git permits tags pointing at trees rather than commits; they must not break browsing.
    await git('tag', 'tree-tag', 'HEAD^{tree}')
    assert.equal((await service.history(repo.id, 0)).commits.length, 2)
  })

  it('disables external diff tools and handles binary and untracked files', async () => {
    await write('note.md', 'initial')
    await service.stage(repo.id, ['note.md'])
    await commit('initial')
    await git('config', 'diff.external', 'zettlr-this-program-must-not-run')
    await write('note.md', 'modified')
    assert.match(await service.diff(repo.id, 'note.md', 'worktree'), /modified/)
    await fs.writeFile(path.join(root, 'binary.md'), Buffer.from([0, 1, 2]))
    assert.match(await service.diff(repo.id, 'binary.md', 'worktree'), /Binary/)
    await write('new.md', 'new')
    assert.equal(await service.diff(repo.id, 'new.md', 'worktree'), '+new')
  })

  it('redacts credentials from displayed remote URLs without network access', async () => {
    await git('remote', 'add', 'origin', 'https://secret:password@example.invalid/repo.git')
    const remotes = await service.remotes(repo.id)
    assert.equal(remotes[0].name, 'origin')
    assert.equal(remotes[0].url, 'https://[redacted]@example.invalid/repo.git')
  })

  it('reports index lock contention without removing the lock', async () => {
    await write('note.md', 'new')
    const lock = path.join(repo.gitDir, 'index.lock')
    await fs.writeFile(lock, 'external operation')
    await assert.rejects(service.stage(repo.id, ['note.md']), /index.lock/)
    assert.equal(await fs.readFile(lock, 'utf8'), 'external operation')
  })

  it('bounds output and accepts cancellation before spawning', async () => {
    await assert.rejects(runner.run(['--version'], { cwd: root, maxBytes: 1 }), /too large/)
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(runner.run(['--version'], { cwd: root, signal: controller.signal }), /cancelled/)
  })

  it('terminates running Git helpers on timeout and cancellation', async function () {
    if (process.platform === 'win32') this.skip() // POSIX fixture; Windows taskkill needs platform testing.
    const args = ['-c', 'alias.zettlr-wait=!sleep 30', 'zettlr-wait']
    await assert.rejects(runner.run(args, { cwd: root, timeoutMs: 100 }), /timed out/)
    const controller = new AbortController()
    const operation = runner.run(args, { cwd: root, signal: controller.signal })
    const timer = setTimeout(() => controller.abort(), 100)
    try { await assert.rejects(operation, /cancelled/) } finally { clearTimeout(timer) }
  })

  it('does not run configured filesystem monitors for status', async () => {
    await git('config', 'core.fsmonitor', 'zettlr-this-program-must-not-run')
    await write('note.md', 'new')
    assert.equal((await service.status(repo.id)).files[0].path, 'note.md')
  })

  it('retains conflicts and refuses commits during an unfinished merge', async () => {
    await write('note.md', 'base\n')
    await service.stage(repo.id, ['note.md'])
    await commit('base')
    await git('checkout', '-b', 'side')
    await write('note.md', 'side\n')
    await service.stage(repo.id, ['note.md'])
    await commit('side')
    await git('checkout', 'main')
    await write('note.md', 'main\n')
    await service.stage(repo.id, ['note.md'])
    await commit('main')
    await assert.rejects(git('merge', 'side'))
    assert.equal((await service.status(repo.id)).files[0].conflict, true)
    await assert.rejects(commit('unresolved'), /conflicts/)
    await write('note.md', 'resolved\n')
    await service.stage(repo.id, ['note.md'])
    await assert.rejects(commit('resolved'), /ongoing merge/)
    assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), 'resolved\n')
  })

  it('reports missing Git without throwing and rejects relative overrides', async () => {
    const availability = await checkGit(path.join(temp, 'no-git-executable'))
    assert.equal(availability.available, false)
    assert.equal((await checkGit()).available, true)
    await assert.rejects(findGitExecutable('./git'), /absolute/)
  })
})

describe('Git input boundaries and graph', () => {
  it('serializes shared-worktree operations and cancels queued work without running it', async () => {
    const coordinator = new GitOperationCoordinator()
    let finish = (): void => {}
    const gate = new Promise<void>(resolve => { finish = resolve })
    const events: string[] = []
    const first = coordinator.run('common', 'worktree-1', async () => { events.push('first'); await gate; events.push('done') })
    const cancelled = coordinator.run('common', 'worktree-2', async () => { events.push('must not run') })
    const last = coordinator.run('common', 'worktree-1', async () => { events.push('last') })
    coordinator.cancel('worktree-2')
    const rejected = assert.rejects(cancelled, /cancelled/)
    assert.equal(coordinator.busy('common'), true)
    finish()
    await Promise.all([first, rejected, last])
    assert.deepEqual(events, ['first', 'done', 'last'])
    assert.equal(coordinator.busy('common'), false)
    await coordinator.shutdown()
    await assert.rejects(coordinator.run('common', 'worktree-1', async () => {}), /disabled/)
  })

  it('strips inherited Git redirection variables while retaining the SSH agent', () => {
    const env = gitEnvironment({ GIT_DIR: '/bad', GIT_WORK_TREE: '/bad', GIT_INDEX_FILE: '/bad', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'bad', GIT_SSH_COMMAND: 'bad', SSH_AUTH_SOCK: '/agent', PATH: '/bin' })
    assert.equal(env.GIT_DIR, undefined)
    assert.equal(env.GIT_INDEX_FILE, undefined)
    assert.equal(env.GIT_CONFIG_KEY_0, undefined)
    assert.equal(env.GIT_SSH_COMMAND, undefined)
    assert.equal(env.SSH_AUTH_SOCK, '/agent')
    assert.equal(env.GIT_TERMINAL_PROMPT, '0')
  })

  it('rejects invalid IPC, paths, refs, offsets and arbitrary commands', () => {
    const repositoryId = 'a'.repeat(64)
    for (const value of [null, {}, { command: 'exec', repositoryId }, { command: 'stage', repositoryId, paths: ['../escape'] }, { command: 'history', repositoryId, skip: -1 }, { command: 'commit-diff', repositoryId, oid: '--exec=bad' }]) assert.throws(() => validateGitRequest(value))
    for (const value of ['/etc/passwd', 'C:\\file', '..\\escape', 'dir/../escape', '.git/config', 'a/\0b']) assert.throws(() => validateRepositoryPath(value))
    assert.doesNotThrow(() => validateGitRequest({ command: 'stage', repositoryId, paths: [':(glob)*.md'] }))
    assert.equal(isInsideRepository('/notes', '/notes-extra/file'), false)
    assert.throws(() => validateGitRequest({ command: 'history', repositoryId, skip: 50 }), /revision token/)
    assert.throws(() => validateGitRequest({ command: 'history', repositoryId, skip: 0, revisionToken: '--exec' }), /revision token/)
    assert.doesNotThrow(() => validateGitRequest({ command: 'history', repositoryId, skip: 50, revisionToken: 'b'.repeat(64) }))
  })

  it('parses conflicts and rename paths with whitespace verbatim', () => {
    const oid = 'a'.repeat(40)
    const status = parseStatus(Buffer.from(`# branch.oid ${oid}\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -3\x002 R. N... 100644 100644 100644 ${oid} ${oid} R100 new\nname.md\0old name.md\0u UU N... 100644 100644 100644 100644 ${oid} ${oid} ${oid} conflict.md\0`))
    assert.equal(status.files[0].path, 'new\nname.md')
    assert.equal(status.files[0].originalPath, 'old name.md')
    assert.equal(status.files[1].conflict, true)
    assert.equal(status.ahead, 2)
    assert.equal(status.behind, 3)
  })

  it('preserves merge graph lanes across appended pages', () => {
    const make = (oid: string, parents: string[]): GitCommit => ({ oid, parents, subject: '', author: '', date: '', refs: '' })
    const commits = [make('merge', ['left', 'right']), make('left', ['base']), make('right', ['base']), make('base', [])]
    const all = layoutGitGraph(commits)
    assert.deepEqual(all.slice(0, 2), layoutGitGraph(commits.slice(0, 2)))
    assert.equal(all[0].paths.length, 3)
    assert.equal(all[3].lane, 0)
    assert.ok(all.every(row => row.paths.every(p => !p.includes('-6'))))
  })

  it('redacts tokens in errors', () => {
    const output = redactGitOutput('https://user:pass@example.invalid?token=secret ghp_abc123')
    assert.ok(!output.includes('secret'))
    assert.ok(!output.includes('abc123'))
    assert.ok(!output.includes('pass'))
  })
})
