import type { GitRepository } from '@dts/common/git'
import { GitError, type GitRunner } from './git-runner'

/** Status can hide edited files marked assume-unchanged or skip-worktree. */
export async function requireOrdinaryIndex (runner: GitRunner, repo: GitRepository, signal: AbortSignal): Promise<void> {
  const flags = await runner.run([ 'ls-files', '-v', '-z' ], { cwd: repo.root, signal })
  if (flags.stdout.toString('utf8').split('\0').some(record => /^[a-zS] /.test(record))) {
    throw new GitError('The index uses assume-unchanged/skip-worktree flags or sparse checkout. Use an external Git client and preserve hidden edits before changing the working tree.')
  }
}
