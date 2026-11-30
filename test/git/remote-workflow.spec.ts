import { strict as assert } from 'assert'
import { promises as fs } from 'fs'
import path from 'path'
import { GitRunner, GitError, findGitExecutable, gitEnvironment } from '../../source/app/service-providers/git/git-runner'
import { RepositoryService, type GitWorkingTreeGuard } from '../../source/app/service-providers/git/repository-service'
import type { GitTransferHooks } from '../../source/app/service-providers/git/remote-workflow'
import { validateGitRequest } from '../../source/app/service-providers/git/validate-request'
import type { GitRepository, GitTransferRequest, GitTransferStep, GitPullPolicy } from '../../source/types/common/git'

describe('Git remote workflows (isolated local bare remotes)', function () {
  this.timeout(20000)
  let temp: string, root: string, peer: string, bare: string
  let runner: GitRunner, service: RepositoryService, repo: GitRepository
  let choice: GitPullPolicy|undefined
  let choices: number, guards: number
  let steps: GitTransferStep[]
  let events: string[]
  let onPrepare: (() => Promise<void>)|undefined
  let onReconcile: (() => Promise<void>)|undefined
  const git = async (cwd: string, ...args: string[]): Promise<string> => (await runner.run(args, { cwd })).stdout.toString('utf8').trim()
  const commit = async (cwd: string, file: string, text: string): Promise<string> => {
    await fs.writeFile(path.join(cwd, file), text)
    await git(cwd, 'add', '--', file); await git(cwd, 'commit', '-m', file)
    return await git(cwd, 'rev-parse', 'HEAD')
  }
  const incoming = async (file = 'incoming.md', text = 'incoming'): Promise<string> => {
    const oid = await commit(peer, file, text)
    await git(peer, 'push', 'origin', 'main')
    return oid
  }
  const request = async (command: GitTransferRequest['command'], options: Partial<GitTransferRequest> = {}): Promise<GitTransferRequest> => ({
    command, repositoryId: repo.id, remote: 'origin', branch: 'main', token: (await service.workflowStatus(repo.id)).workflow.token, ...options
  })
  const guard: GitWorkingTreeGuard = async (_repo, action, signal) => {
    guards++; events.push('prepare'); await onPrepare?.()
    try {await action(signal)} finally {events.push('reconcile'); await onReconcile?.()}
  }
  const hooks: GitTransferHooks = {
    progress: step => { steps.push(step); events.push(step) },
    choosePolicy: async () => { choices++; return choice }
  }
  const transfer = async (command: GitTransferRequest['command'], options: Partial<GitTransferRequest> = {}) => await service.transfer(await request(command, options), guard, hooks)

  beforeEach(async () => {
    temp = await fs.mkdtemp(path.resolve('.yarn/git-remote-test-'))
    root = path.join(temp, 'notes'); peer = path.join(temp, 'peer'); bare = path.join(temp, 'remote.git')
    await fs.mkdir(root)
    const config = path.join(temp, 'gitconfig')
    await fs.writeFile(config, '[user]\nname = Test Author\nemail = test@example.invalid\n[commit]\ngpgSign = false\n[core]\nautocrlf = false\n')
    runner = new GitRunner(await findGitExecutable(), { ...gitEnvironment(), HOME: temp, XDG_CONFIG_HOME: temp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config, GIT_CEILING_DIRECTORIES: path.dirname(temp) })
    await git(temp, 'init', '--bare', '--initial-branch=main', bare)
    await git(root, 'init', '--initial-branch=main')
    await commit(root, 'note.md', 'initial\n')
    await git(root, 'remote', 'add', 'origin', bare); await git(root, 'push', '-u', 'origin', 'main')
    await git(temp, 'clone', '--', bare, peer)
    service = new RepositoryService(runner); repo = await service.discover(root); service.register(repo)
    choices = 0; guards = 0; steps = []; events = []; choice = 'merge'; onPrepare = undefined; onReconcile = undefined
  })
  afterEach(async () => { await service.shutdown(); await fs.rm(temp, { recursive: true, force: true }) })

  it('fetches remote-tracking refs only, preserving working files, index, local branches and tags', async () => {
    const old = await git(root, 'rev-parse', 'HEAD')
    const next = await incoming('note.md', 'remote text')
    await git(peer, 'tag', 'remote-tag'); await git(peer, 'push', 'origin', 'refs/tags/remote-tag')
    await fs.writeFile(path.join(root, 'note.md'), 'staged text'); await git(root, 'add', '--', 'note.md')
    await fs.writeFile(path.join(root, 'note.md'), 'unstaged text')
    await git(root, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/heads/*')
    await git(root, 'config', 'remote.origin.tagOpt', '--tags')
    const before = (await service.status(repo.id)).indexToken
    assert.deepEqual((await transfer('fetch')).completed, ['fetch'])
    assert.equal(await git(root, 'rev-parse', 'HEAD'), old)
    assert.equal(await git(root, 'rev-parse', 'refs/remotes/origin/main'), next)
    assert.equal((await service.status(repo.id)).indexToken, before)
    assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), 'unstaged text')
    assert.equal(await git(root, 'tag'), '')
    assert.equal(guards, 0)
  })

  it('pulls a fast-forward through the guard, without requiring a merge/rebase decision', async () => {
    const oid = await incoming('note.md', 'new branch text')
    assert.deepEqual((await transfer('pull')).completed, ['fetch', 'integrate'])
    assert.equal(await git(root, 'rev-parse', 'HEAD'), oid)
    assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), 'new branch text')
    assert.equal(guards, 1); assert.equal(choices, 0)
  })

  it('syncs local commits only after integration and editor reconciliation succeed', async () => {
    const head = await commit(root, 'local.md', 'local')
    assert.deepEqual((await transfer('sync')).completed, ['fetch', 'integrate', 'push'])
    assert.equal(await git(bare, 'rev-parse', 'refs/heads/main'), head)
    assert.ok(events.indexOf('push') > events.indexOf('reconcile'))
  })

  it('publishes exactly the reviewed commit and configures upstream only by explicit choice', async () => {
    await git(root, 'checkout', '-b', 'writing')
    const head = await commit(root, 'writing.md', 'committed')
    await fs.writeFile(path.join(root, 'writing.md'), 'not committed')
    assert.deepEqual((await transfer('push', { branch: 'writing', publish: true })).completed, ['push'])
    assert.equal(await git(bare, 'rev-parse', 'refs/heads/writing'), head)
    assert.equal(await git(bare, 'show', 'refs/heads/writing:writing.md'), 'committed')
    assert.equal(await git(root, 'config', '--get', 'branch.writing.remote'), 'origin')
    assert.equal(await git(root, 'config', '--get', 'branch.writing.merge'), 'refs/heads/writing')
    assert.equal(guards, 0)
  })

  it('never turns configured mirror/force/tag refspecs into extra publication', async () => {
    const head = await commit(root, 'local.md', 'local')
    await git(root, 'branch', 'private')
    await git(root, 'tag', '-a', '-m', 'private', 'private-tag')
    await git(root, 'config', 'remote.origin.mirror', 'true')
    await git(root, 'config', 'remote.origin.push', '+refs/heads/*:refs/heads/*')
    await git(root, 'config', 'push.followTags', 'true')
    await transfer('push')
    assert.equal(await git(bare, 'rev-parse', 'refs/heads/main'), head)
    assert.equal(await git(bare, 'for-each-ref', '--format=%(refname)', 'refs/tags/', 'refs/heads/private'), '')
  })

  it('reports push rejection without forcing, retrying or changing upstreams', async () => {
    await git(root, 'checkout', '-b', 'unpublished')
    const local = await commit(root, 'local.md', 'local')
    const remote = await incoming()
    await assert.rejects(transfer('push', { publish: true }), /Completed steps: none/)
    assert.equal(await git(bare, 'rev-parse', 'refs/heads/main'), remote)
    assert.equal(await git(root, 'rev-parse', 'HEAD'), local)
    const config = await runner.run([ 'config', '--get', 'branch.unpublished.remote' ], { cwd: root, allowedExitCodes: [0, 1] })
    assert.equal(config.code, 1)
  })

  it('asks on unconfigured divergence and merges without changing Git configuration', async () => {
    await commit(root, 'local.md', 'local'); await incoming()
    await transfer('pull')
    assert.equal(choices, 1)
    assert.equal((await git(root, 'rev-list', '--parents', '-n', '1', 'HEAD')).split(' ').length, 3)
    const config = await runner.run([ 'config', '--get', 'pull.rebase' ], { cwd: root, allowedExitCodes: [0, 1] })
    assert.equal(config.code, 1)
  })

  it('respects configured rebase and branch-level precedence over global policy', async () => {
    const old = await commit(root, 'local.md', 'local'); const remote = await incoming()
    await git(root, 'config', '--global', 'pull.rebase', 'false')
    await git(root, 'config', 'branch.main.rebase', 'yes')
    await transfer('pull')
    assert.equal(choices, 0)
    assert.notEqual(await git(root, 'rev-parse', 'HEAD'), old)
    assert.equal(await git(root, 'rev-parse', 'HEAD^'), remote)
  })

  it('stops configured fast-forward-only divergence without silently choosing a policy', async () => {
    const old = await commit(root, 'local.md', 'local'); await incoming()
    await git(root, 'config', 'pull.ff', 'only')
    await assert.rejects(transfer('sync'), /Completed steps: fetch/)
    assert.equal(await git(root, 'rev-parse', 'HEAD'), old)
    assert.equal(choices, 0); assert.ok(!steps.includes('push'))
  })

  it('can cancel the unconfigured divergence choice after fetch, without integrating', async () => {
    const old = await commit(root, 'local.md', 'local'); await incoming(); choice = undefined
    await assert.rejects(transfer('sync'), /Pull cancelled/)
    assert.equal(await git(root, 'rev-parse', 'HEAD'), old)
    assert.ok(!steps.includes('push'))
  })

  it('revalidates repository state after waiting for the native divergence choice', async () => {
    await commit(root, 'local.md', 'local'); await incoming()
    const before = await git(root, 'rev-parse', 'HEAD')
    const current = await request('pull')
    await assert.rejects(service.transfer(current, guard, {
      ...hooks, choosePolicy: async () => { await git(root, 'config', 'pull.ff', 'only'); return 'merge' }
    }), /state changed during integration preparation/)
    assert.equal(await git(root, 'rev-parse', 'HEAD'), before)
  })

  it('respects a configured no-fast-forward merge even without divergence', async () => {
    const incomingHead = await incoming()
    await git(root, 'config', 'pull.ff', 'false')
    await transfer('pull')
    assert.notEqual(await git(root, 'rev-parse', 'HEAD'), incomingHead)
    assert.equal((await git(root, 'rev-list', '--parents', '-n', '1', 'HEAD')).split(' ').length, 3)
  })

  for (const policy of ['merge', 'rebase'] as const) {
    it(`retains ${policy} conflicts and never pushes or claims rollback`, async () => {
      await commit(root, 'note.md', 'local conflict\n')
      const remote = await incoming('note.md', 'remote conflict\n')
      await assert.rejects(transfer('sync', { policy }), /Completed steps: fetch/)
      assert.ok(events.includes('reconcile'))
      assert.ok(!steps.includes('push'))
      assert.equal(await git(bare, 'rev-parse', 'refs/heads/main'), remote)
      assert.ok((await service.status(repo.id)).files.some(file => file.conflict))
      assert.equal((await service.workflowStatus(repo.id)).workflow.operation, policy)
    })
  }

  it('rejects dirty files saved during editor preparation rather than stashing them', async () => {
    await incoming()
    onPrepare = async () => { await fs.writeFile(path.join(root, 'note.md'), 'saved from editor') }
    await assert.rejects(transfer('sync'), /staged, unstaged and untracked/)
    assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), 'saved from editor')
    assert.ok(!steps.includes('push'))
  })

  it('rechecks HEAD/index and configuration after editor preparation', async () => {
    await incoming()
    onPrepare = async () => { await git(root, 'config', 'pull.ff', 'only') }
    await assert.rejects(transfer('sync'), /configuration changed while preparing/)
    assert.ok(!steps.includes('push'))
  })

  it('never publishes if editor reconciliation fails after successful integration', async () => {
    await commit(root, 'local.md', 'local'); const remote = await incoming()
    onReconcile = async () => { throw new Error('reload failed') }
    await assert.rejects(transfer('sync', { policy: 'merge' }), /Completed steps: fetch/)
    assert.ok(!steps.includes('push'))
    assert.equal(await git(bare, 'rev-parse', 'refs/heads/main'), remote)
    assert.notEqual(await git(root, 'rev-parse', 'HEAD'), remote) // Actual merge completed; no false rollback.
  })

  it('does not push unreviewed commits introduced by an external client during reconciliation', async () => {
    const remote = await incoming()
    onReconcile = async () => { await commit(root, 'external.md', 'external') }
    await assert.rejects(transfer('sync'), /publication stopped/)
    assert.equal(await git(bare, 'rev-parse', 'refs/heads/main'), remote)
  })

  it('does not silently publish to a changed destination after integration', async () => {
    await incoming()
    onReconcile = async () => { await git(root, 'config', 'remote.origin.pushurl', path.join(temp, 'different.git')) }
    await assert.rejects(transfer('sync'), /publication stopped/)
    assert.ok(!steps.includes('push'))
  })

  it('honors cancellation after fetch but before integration/publication', async () => {
    await incoming()
    onPrepare = async () => { service.cancel(repo.id) }
    await assert.rejects(transfer('sync'), /cancelled/)
    assert.ok(!steps.includes('push'))
  })

  it('refuses advanced interactive policy instead of starting an invisible editor', async () => {
    await commit(root, 'local.md', 'local'); await incoming()
    await git(root, 'config', 'pull.rebase', 'interactive')
    await assert.rejects(transfer('pull'), /unsupported\/interactive/)
    assert.equal(choices, 0)
  })

  it('protects ignored files from incoming/replayed content', async () => {
    await commit(root, '.gitignore', 'ignored.md\n'); await git(root, 'push', 'origin', 'main'); await git(peer, 'pull', '--ff-only')
    await fs.writeFile(path.join(peer, 'ignored.md'), 'incoming')
    await git(peer, 'add', '-f', '--', 'ignored.md'); await git(peer, 'commit', '-m', 'track ignored'); await git(peer, 'push', 'origin', 'main')
    await commit(root, 'local.md', 'local')
    await fs.writeFile(path.join(root, 'ignored.md'), 'preserve me')
    await assert.rejects(transfer('pull', { policy: 'rebase' }), /overwrite ignored files/)
    assert.equal(await fs.readFile(path.join(root, 'ignored.md'), 'utf8'), 'preserve me')
  })

  it('does not overwrite hidden edits behind advanced index flags', async () => {
    await incoming('note.md', 'incoming replacement')
    await git(root, 'update-index', '--assume-unchanged', '--', 'note.md')
    await fs.writeFile(path.join(root, 'note.md'), 'hidden edits')
    assert.deepEqual((await service.status(repo.id)).files, [])
    await assert.rejects(transfer('pull'), /assume-unchanged/)
    assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), 'hidden edits')
  })

  it('rejects stale configuration, unsafe URLs/helpers and invalid IPC before contacting a source', async () => {
    const stale = await request('fetch')
    await git(root, 'config', 'remote.origin.url', 'https://user:secret@example.invalid/repo.git')
    await assert.rejects(service.previewTransfer(stale), /configuration changed/)
    await assert.rejects(transfer('fetch'), /embedded credentials/)
    for (const bad of [ { remote: '--all' }, { branch: 'HEAD~1' }, { token: 'bad' }, { policy: '--exec=bad' }, { publish: 'true' } ]) {
      assert.throws(() => validateGitRequest({ command: 'sync', repositoryId: repo.id, remote: 'origin', branch: 'main', token: 'a'.repeat(64), ...bad }))
    }
  })

  it('gives redacted credential guidance without retrying a failed transfer', async () => {
    const normal = runner.run.bind(runner)
    let attempts = 0
    runner.run = async (args, options) => {
      if (args.includes('fetch')) { attempts++; throw new GitError('Authentication failed for https://user:secret@example.invalid/notes.git') }
      return await normal(args, options)
    }
    await assert.rejects(transfer('fetch'), error => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /credential manager/)
      assert.ok(!error.message.includes('secret'))
      return true
    })
    assert.equal(attempts, 1)
  })

  it('reports publication as completed if follow-up local upstream configuration fails', async () => {
    const head = await commit(root, 'local.md', 'local')
    const normal = runner.run.bind(runner)
    runner.run = async (args, options) => {
      if (args[0] === 'config' && args[1] === '--local' && args[2] === 'branch.main.remote') {throw new GitError('local config lock contention')}
      return await normal(args, options)
    }
    await assert.rejects(transfer('push', { publish: true }), /Completed steps: push/)
    assert.equal(await git(bare, 'rev-parse', 'refs/heads/main'), head)
  })
  for (const policy of ['merge', 'rebase'] as const) {
    it(`continues a resolved ${policy} without publishing or opening a message editor`, async () => {
      await commit(root, 'note.md', 'local conflict\n'); const remote = await incoming('note.md', 'remote conflict\n')
      await assert.rejects(transfer('sync', { policy }))
      await fs.writeFile(path.join(root, 'note.md'), 'resolved\n'); await git(root, 'add', '--', 'note.md')
      const state = (await service.workflowStatus(repo.id)).workflow
      await service.recover(repo.id, 'continue', state.token, guard, async () => false)
      assert.equal((await service.workflowStatus(repo.id)).workflow.operation, 'none')
      assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), 'resolved\n')
      assert.equal(await git(bare, 'rev-parse', 'refs/heads/main'), remote)
    })

    it(`aborts a ${policy} only after destructive confirmation and reconciles editors`, async () => {
      const before = await commit(root, 'note.md', 'local conflict\n'); await incoming('note.md', 'remote conflict\n')
      await assert.rejects(transfer('pull', { policy }))
      const token = (await service.workflowStatus(repo.id)).workflow.token
      await assert.rejects(service.recover(repo.id, 'abort', token, guard, async () => false), /Abort cancelled/)
      let confirmed = 0
      await service.recover(repo.id, 'abort', token, guard, async () => { confirmed++; return true })
      assert.equal(confirmed, 1)
      assert.equal(await git(root, 'rev-parse', 'HEAD'), before)
      assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), 'local conflict\n')
      assert.equal((await service.workflowStatus(repo.id)).workflow.operation, 'none')
      assert.ok(events.includes('reconcile'))
    })
  }

  it('refuses unresolved, unstaged and stale resolutions before continuation', async () => {
    await commit(root, 'note.md', 'local\n'); await incoming('note.md', 'remote\n')
    await assert.rejects(transfer('pull', { policy: 'merge' }))
    let token = (await service.workflowStatus(repo.id)).workflow.token
    await assert.rejects(service.recover(repo.id, 'continue', token, guard, async () => false), /Resolve conflicts/)
    await fs.writeFile(path.join(root, 'note.md'), 'resolved\n'); await git(root, 'add', '--', 'note.md')
    await assert.rejects(service.recover(repo.id, 'continue', token, guard, async () => false), /changed/)
    token = (await service.workflowStatus(repo.id)).workflow.token
    await fs.appendFile(path.join(repo.gitDir, 'MERGE_MSG'), 'external message change')
    await assert.rejects(service.recover(repo.id, 'continue', token, guard, async () => false), /changed/)
  })

  it('protects untracked files and refuses externally owned autostashes on abort', async () => {
    await commit(root, 'note.md', 'local\n'); await incoming('note.md', 'remote\n')
    await assert.rejects(transfer('pull', { policy: 'merge' }))
    await fs.writeFile(path.join(root, 'keep.md'), 'preserve me')
    let token = (await service.workflowStatus(repo.id)).workflow.token
    await assert.rejects(service.recover(repo.id, 'abort', token, guard, async () => true), /untracked/)
    await fs.rm(path.join(root, 'keep.md'))
    await fs.writeFile(path.join(repo.gitDir, 'MERGE_AUTOSTASH'), 'a'.repeat(40))
    token = (await service.workflowStatus(repo.id)).workflow.token
    await assert.rejects(service.recover(repo.id, 'abort', token, guard, async () => true), /autostash/)
  })

  it('does not execute externally edited interactive rebase todo commands', async () => {
    await commit(root, 'note.md', 'local\n'); await incoming('note.md', 'remote\n')
    await assert.rejects(transfer('pull', { policy: 'rebase' }))
    await fs.writeFile(path.join(root, 'note.md'), 'resolved\n'); await git(root, 'add', '--', 'note.md')
    await fs.appendFile(path.join(repo.gitDir, 'rebase-merge', 'git-rebase-todo'), '\nexec echo unsafe\n')
    const token = (await service.workflowStatus(repo.id)).workflow.token
    await assert.rejects(service.recover(repo.id, 'continue', token, guard, async () => false), /todo commands/)
  })

  it('inspects configuration without invoking helpers or exposing their contents', async () => {
    await git(root, 'config', 'credential.helper', '!echo ghp_privatecredential')
    await git(root, 'config', 'commit.gpgsign', 'true')
    const result = await service.diagnostics(repo.id)
    assert.equal(result.nameConfigured, true)
    assert.equal(result.emailConfigured, true)
    assert.equal(result.signingEnabled, true)
    assert.equal(result.credentialHelperConfigured, true)
    assert.ok(!JSON.stringify(result).includes('privatecredential'))
  })

  it('explicit connection tests do not fetch objects or update refs/files', async () => {
    await incoming()
    const before = await git(root, 'for-each-ref', '--format=%(refname) %(objectname)')
    const status = await service.workflowStatus(repo.id)
    await service.testConnection(repo.id, 'origin', status.workflow.token)
    assert.equal(await git(root, 'for-each-ref', '--format=%(refname) %(objectname)'), before)
    await git(root, 'config', 'remote.origin.url', 'https://user:secret@example.invalid/test.git')
    await assert.rejects(service.testConnection(repo.id, 'origin', status.workflow.token), /changed/)
  })

  it('preserves unrelated ignored files while continuing a rebase', async () => {
    await commit(root, 'note.md', 'local\n'); await incoming('note.md', 'remote\n')
    await assert.rejects(transfer('pull', { policy: 'rebase' }))
    await fs.writeFile(path.join(repo.gitDir, 'info', 'exclude'), 'cache.bin\n')
    await fs.writeFile(path.join(root, 'cache.bin'), 'keep cache')
    await fs.writeFile(path.join(root, 'note.md'), 'resolved\n'); await git(root, 'add', '--', 'note.md')
    const token = (await service.workflowStatus(repo.id)).workflow.token
    await service.recover(repo.id, 'continue', token, guard, async () => false)
    assert.equal(await fs.readFile(path.join(root, 'cache.bin'), 'utf8'), 'keep cache')
  })

  it('rechecks untracked hazards after waiting for destructive abort approval', async () => {
    await commit(root, 'note.md', 'local\n'); await incoming('note.md', 'remote\n')
    await assert.rejects(transfer('pull', { policy: 'merge' }))
    const token = (await service.workflowStatus(repo.id)).workflow.token
    await assert.rejects(service.recover(repo.id, 'abort', token, guard, async () => {
      await fs.writeFile(path.join(root, 'keep.md'), 'external edits'); return true
    }), /Working files changed/)
    assert.equal(await fs.readFile(path.join(root, 'keep.md'), 'utf8'), 'external edits')
    assert.equal((await service.workflowStatus(repo.id)).workflow.operation, 'merge')
  })

})
