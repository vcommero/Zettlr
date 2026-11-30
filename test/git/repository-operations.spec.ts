import { strict as assert } from 'assert'
import { promises as fs } from 'fs'
import path from 'path'
import { RepositoryService, type GitWorkingTreeGuard } from '../../source/app/service-providers/git/repository-service'
import { GitRunner, GitError, findGitExecutable, gitEnvironment } from '../../source/app/service-providers/git/git-runner'
import { validateGitRequest } from '../../source/app/service-providers/git/validate-request'
import type { GitRepository } from '../../source/types/common/git'

describe('Repository setup and branch operations', function () {
  this.timeout(20000)
  let temp: string
  let root: string
  let runner: GitRunner
  let service: RepositoryService
  let repo: GitRepository
  let guarded: boolean
  let onPrepare: (() => Promise<void>)|undefined
  const signal = (): AbortSignal => new AbortController().signal
  const git = async (...args: string[]): Promise<string> => (await runner.run(args, { cwd: root })).stdout.toString('utf8').trim()
  const token = async (): Promise<string> => (await service.status(repo.id)).indexToken
  const guard: GitWorkingTreeGuard = async (_repo, action, signal) => {
    guarded = true
    await onPrepare?.()
    await action(signal)
  }
  const target = async (name: string) => {
    const branch = (await service.branches(repo.id)).find(branch => branch.name === name)
    assert.ok(branch)
    return branch
  }
  const switchTo = async (name: string, localName?: string): Promise<void> => {
    const branch = await target(name)
    await service.switchBranch(repo.id, branch.ref, branch.oid, await token(), localName, guard)
  }
  beforeEach(async () => {
    temp = await fs.mkdtemp(path.resolve('.yarn/git-operations-test-'))
    root = path.join(temp, 'repo')
    await fs.mkdir(root)
    const config = path.join(temp, 'gitconfig')
    await fs.writeFile(config, '[user]\nname = Test Author\nemail = author@example.invalid\n[commit]\ngpgSign = false\n')
    runner = new GitRunner(await findGitExecutable(), { ...gitEnvironment(), HOME: temp, XDG_CONFIG_HOME: temp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config, GIT_CEILING_DIRECTORIES: path.dirname(temp) })
    service = new RepositoryService(runner)
    repo = await service.initialize(root, 'main', signal())
    service.register(repo)
    await fs.writeFile(path.join(root, 'note.md'), 'main\n')
    await git('add', '--', 'note.md')
    await git('commit', '-m', 'initial')
    guarded = false
    onPrepare = undefined
  })
  afterEach(async () => { await service.shutdown(); await fs.rm(temp, { recursive: true, force: true }) })

  it('initializes a chosen branch without changing existing content or granting trust', async () => {
    const directory = path.join(temp, 'new notes')
    await fs.mkdir(directory)
    await fs.writeFile(path.join(directory, 'existing.md'), 'keep me')
    const initialized = await service.initialize(directory, 'writing/drafts', signal())
    assert.equal(await fs.readFile(path.join(directory, 'existing.md'), 'utf8'), 'keep me')
    assert.ok(!service.list().some(repo => repo.id === initialized.id))
    service.register(initialized)
    assert.equal((await service.status(initialized.id)).branch, 'writing/drafts')
  })

  it('refuses existing, containing, linked-worktree and bare repositories during setup', async () => {
    const child = path.join(root, 'child')
    await fs.mkdir(child)
    for (const directory of [root, child]) await assert.rejects(service.initialize(directory, 'other', signal()), /already (inside|has)/)
    const worktree = path.join(temp, 'worktree')
    await git('worktree', 'add', '-b', 'linked', '--', worktree)
    await assert.rejects(service.initialize(worktree, 'other', signal()), /already has/)
    const bare = path.join(temp, 'bare.git')
    await git('init', '--bare', bare)
    await assert.rejects(service.initialize(bare, 'other', signal()), /already inside/)
    assert.equal(await git('branch', '--show-current'), 'main')
  })

  it('clones a local bare remote into a new folder with an explicit branch', async () => {
    await git('branch', 'writing')
    const bare = path.join(temp, 'remote with spaces.git')
    await git('clone', '--bare', '--', root, bare)
    const cloned = await service.clone(temp, 'new clone', bare, 'writing', signal())
    assert.ok(!service.list().some(repo => repo.id === cloned.id))
    service.register(cloned)
    assert.equal((await service.status(cloned.id)).branch, 'writing')
    assert.equal((await service.status(cloned.id)).upstream, 'origin/writing')
    assert.equal(await fs.readFile(path.join(cloned.root, 'note.md'), 'utf8'), 'main\n')
  })

  it('never overwrites existing clone destinations, including empty ones', async () => {
    const destination = path.join(temp, 'existing')
    await fs.mkdir(destination)
    await assert.rejects(service.clone(temp, 'existing', root, undefined, signal()), /already exists/)
    await fs.writeFile(path.join(destination, 'keep.md'), 'keep')
    await assert.rejects(service.clone(temp, 'existing', root, undefined, signal()), /already exists/)
    assert.equal(await fs.readFile(path.join(destination, 'keep.md'), 'utf8'), 'keep')
  })

  it('reports partial clone failures without cleaning up the destination', async () => {
    await assert.rejects(service.clone(temp, 'failed', path.join(temp, 'missing'), undefined, signal()), /Partial files may remain/)
    assert.ok((await fs.stat(path.join(temp, 'failed'))).isDirectory())
    await assert.rejects(service.clone(temp, 'failed', root, undefined, signal()), /already exists/)
  })

  it('blocks remote-helper rewrites instead of executing configured helper protocols', async () => {
    await git('config', '--global', 'url.ext::not-a-command.insteadOf', 'https://example.invalid/')
    await assert.rejects(service.clone(temp, 'rewritten', 'https://example.invalid/notes.git', undefined, signal()), /transport 'ext' not allowed/)
  })

  it('honors cancellation before setup without creating metadata or a destination', async () => {
    const controller = new AbortController(); controller.abort()
    await assert.rejects(service.clone(temp, 'cancelled', root, undefined, controller.signal), /cancelled/)
    await assert.rejects(fs.access(path.join(temp, 'cancelled')))
  })

  it('retains partial initialization metadata and unrelated files on failure', async () => {
    const directory = path.join(temp, 'failed-init')
    await fs.mkdir(directory)
    await fs.writeFile(path.join(directory, 'existing.md'), 'preserve')
    const faulty = new GitRunner(runner.executable)
    faulty.run = async (args, options) => {
      if (args[0] === 'init') {throw new GitError('simulated init failure')}
      return await runner.run(args, options)
    }
    const temporary = new RepositoryService(faulty)
    try {
      await assert.rejects(temporary.initialize(directory, 'main', signal()), /Partial Git metadata may remain/)
      assert.ok((await fs.stat(path.join(directory, '.git'))).isDirectory())
      assert.equal(await fs.readFile(path.join(directory, 'existing.md'), 'utf8'), 'preserve')
      assert.deepEqual(temporary.list(), [])
    } finally {await temporary.shutdown()}
  })

  it('creates/switches local branches only through the document guard', async () => {
    await service.createBranch(repo.id, 'writing/draft', await token(), guard)
    assert.equal(guarded, true)
    assert.equal(await git('branch', '--show-current'), 'writing/draft')
    await switchTo('main')
    assert.equal(await git('branch', '--show-current'), 'main')
    assert.equal((await target('main')).checkedOut, true)
  })

  it('refuses hidden index flags rather than risking unreported working-tree edits', async () => {
    await git('update-index', '--skip-worktree', '--', 'note.md')
    await fs.writeFile(path.join(root, 'note.md'), 'hidden edits')
    await assert.rejects(service.createBranch(repo.id, 'new', await token(), guard), /skip-worktree/)
    assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), 'hidden edits')
  })

  it('revalidates dirtiness after document preparation, preserving staged/unstaged/untracked files', async () => {
    onPrepare = async () => { await fs.writeFile(path.join(root, 'note.md'), 'saved editor edits') }
    await assert.rejects(service.createBranch(repo.id, 'other', await token(), guard), /Commit or otherwise resolve/)
    assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), 'saved editor edits')
    onPrepare = undefined
    await git('add', '--', 'note.md')
    await assert.rejects(service.createBranch(repo.id, 'other', await token(), guard), /Commit or otherwise resolve/)
    assert.match(await git('diff', '--cached'), /saved editor edits/)
    await git('commit', '-m', 'saved')
    await fs.writeFile(path.join(root, 'untracked.md'), 'untracked')
    await assert.rejects(service.createBranch(repo.id, 'other', await token(), guard), /untracked/)
  })

  it('does not overwrite ignored files when the destination branch tracks them', async () => {
    await fs.writeFile(path.join(root, '.gitignore'), 'ignored.md\n')
    await git('add', '--', '.gitignore'); await git('commit', '-m', 'ignore file')
    await git('checkout', '-b', 'tracks-ignored')
    await fs.writeFile(path.join(root, 'ignored.md'), 'tracked branch contents')
    await git('add', '-f', '--', 'ignored.md'); await git('commit', '-m', 'track ignored')
    await git('checkout', 'main')
    await fs.writeFile(path.join(root, 'ignored.md'), 'local ignored contents')
    assert.deepEqual((await service.status(repo.id)).files, [])
    await assert.rejects(switchTo('tracks-ignored'), /would be overwritten/)
    assert.equal(await fs.readFile(path.join(root, 'ignored.md'), 'utf8'), 'local ignored contents')
  })

  it('rejects stale HEAD/index and moved target refs after the guard', async () => {
    await git('branch', 'other')
    const oldToken = await token()
    onPrepare = async () => { await git('commit', '--allow-empty', '-m', 'external') }
    await assert.rejects(service.createBranch(repo.id, 'new', oldToken, guard), /HEAD or staged changes changed/)
    const branch = await target('other')
    onPrepare = async () => { await git('branch', '-f', 'other', 'HEAD') }
    await assert.rejects(service.switchBranch(repo.id, branch.ref, branch.oid, await token(), undefined, guard), /selected branch changed/)
    assert.equal(await git('branch', '--show-current'), 'main')
  })

  it('refuses duplicate names, ongoing operations and branches checked out in another worktree', async () => {
    await assert.rejects(service.createBranch(repo.id, 'main', await token(), guard), /already exists/)
    await fs.writeFile(path.join(repo.gitDir, 'MERGE_HEAD'), await git('rev-parse', 'HEAD'))
    await assert.rejects(service.createBranch(repo.id, 'new', await token(), guard), /ongoing/)
    await fs.unlink(path.join(repo.gitDir, 'MERGE_HEAD'))
    const worktree = path.join(temp, 'linked')
    await git('worktree', 'add', '-b', 'other', '--', worktree)
    assert.equal((await target('other')).checkedOut, true)
    await assert.rejects(switchTo('other'), /already (checked out|used by worktree)/)
  })

  it('creates an explicitly named local branch tracking a remote branch and edits upstreams', async () => {
    await service.setRemote(repo.id, 'origin', root)
    const oid = await git('rev-parse', 'HEAD')
    await git('update-ref', 'refs/remotes/origin/notes', oid)
    await switchTo('origin/notes', 'local-notes')
    assert.equal((await service.status(repo.id)).upstream, 'origin/notes')
    await service.setUpstream(repo.id, 'local-notes', oid, null)
    assert.equal((await service.status(repo.id)).upstream, null)
    await service.setUpstream(repo.id, 'local-notes', oid, 'refs/remotes/origin/notes', oid)
    assert.equal((await service.status(repo.id)).upstream, 'origin/notes')
    await assert.rejects(service.setUpstream(repo.id, 'local-notes', 'a'.repeat(40), null), /selected branch changed/)
  })

  it('supports detached HEAD without silently discarding its commit when creating a branch', async () => {
    await git('checkout', '--detach')
    await git('commit', '--allow-empty', '-m', 'detached work')
    const oid = await git('rev-parse', 'HEAD')
    await service.createBranch(repo.id, 'rescued', await token(), guard)
    assert.equal(await git('rev-parse', 'refs/heads/rescued'), oid)
  })

  it('adds/updates fetch and push URLs, detects stale configuration and resets only push override', async () => {
    await service.setRemote(repo.id, 'origin', 'https://example.invalid/notes.git', 'git@example.invalid:notes.git')
    const initial = (await service.remotes(repo.id))[0]
    assert.deepEqual(initial.pushUrls, ['git@example.invalid:notes.git'])
    await service.setRemote(repo.id, 'origin', 'https://example.invalid/new.git', undefined, initial.configToken)
    await assert.rejects(service.setRemote(repo.id, 'origin', undefined, '', initial.configToken), /configuration changed/)
    const current = (await service.remotes(repo.id))[0]
    await service.setRemote(repo.id, 'origin', undefined, '', current.configToken)
    assert.deepEqual((await service.remotes(repo.id))[0].pushUrls, ['https://example.invalid/new.git'])
    assert.equal(await git('config', '--get', 'remote.origin.fetch'), '+refs/heads/*:refs/remotes/origin/*')
  })

  it('preserves advanced multiple-URL remotes instead of silently replacing configuration', async () => {
    await service.setRemote(repo.id, 'origin', 'https://example.invalid/one.git')
    await git('remote', 'set-url', '--add', 'origin', 'https://example.invalid/two.git')
    const remote = (await service.remotes(repo.id))[0]
    await assert.rejects(service.setRemote(repo.id, 'origin', 'https://example.invalid/new.git', undefined, remote.configToken), /multiple URLs/)
    assert.equal((await service.remotes(repo.id))[0].fetchUrls.length, 2)
  })

  it('does not override inherited URL configuration with a local remote edit', async () => {
    await git('config', '--global', 'remote.inherited.url', 'ssh://git@example.invalid/notes.git')
    const remote = (await service.remotes(repo.id)).find(remote => remote.name === 'inherited')!
    await assert.rejects(service.setRemote(repo.id, 'inherited', 'https://example.invalid/new.git', undefined, remote.configToken), /inherits URLs/)
    assert.equal(await git('config', '--global', '--get', 'remote.inherited.url'), 'ssh://git@example.invalid/notes.git')
    assert.match(remote.url, /\[redacted\]/) // SSH credentials are also redacted for display.
  })

  it('validates setup, branch, remote and path boundaries before any mutation', () => {
    const repositoryId = repo.id
    for (const request of [
      { command: 'initialize', initialBranch: '--exec=bad' },
      { command: 'clone', url: 'ext::bad', folderName: 'clone' },
      { command: 'clone', url: 'https://token@example.invalid/repo', folderName: 'clone' },
      { command: 'clone', url: 'https://example.invalid/repo', folderName: '../escape' },
      { command: 'set-remote', repositoryId, name: '--bad', fetchUrl: root },
      { command: 'switch-branch', repositoryId, ref: 'HEAD~1', oid: 'a'.repeat(40), indexToken: 'b'.repeat(64) },
      { command: 'set-upstream', repositoryId, branch: '@{-1}', oid: 'a'.repeat(40), upstream: null }
    ]) assert.throws(() => validateGitRequest(request))
    for (const url of ['https://github.com/example/repo.git', 'ssh://git@example.invalid:22/notes.git', 'git@github.com:example/repo.git', path.join(temp, 'local notes')]) {
      assert.doesNotThrow(() => validateGitRequest({ command: 'clone', url, folderName: 'clone' }))
    }
  })
})
