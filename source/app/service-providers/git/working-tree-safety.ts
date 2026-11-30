import type { GitRepository } from '@dts/common/git'
import { GitError, type GitRunner } from './git-runner'

/** Prefix collision lookup without quadratic ignored-files × incoming-files work. */
export function gitPathsOverlap (ignored: string[], incoming: string[]): boolean {
  const normalize = (file: string): string => file.replace(/\/$/, '').normalize('NFC').toLowerCase()
  const targets = [...new Set(incoming.map(normalize))].sort()
  const exact = new Set(targets)
  return ignored.some(raw => {
    const file = normalize(raw)
    const segments = file.split('/')
    for (let i = 1; i <= segments.length; i++) {
      if (exact.has(segments.slice(0, i).join('/'))) {return true}
    }
    const prefix = `${file}/`
    let low = 0, high = targets.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (targets[mid] < prefix) {low = mid + 1} else {high = mid}
    }
    return targets[low]?.startsWith(prefix)
  })
}

/** Status can hide edited files marked assume-unchanged or skip-worktree. */
export async function requireOrdinaryIndex (runner: GitRunner, repo: GitRepository, signal: AbortSignal): Promise<void> {
  const flags = await runner.run([ 'ls-files', '-v', '-z' ], { cwd: repo.root, signal })
  if (flags.stdout.toString('utf8').split('\0').some(record => /^[a-zS] /.test(record))) {
    throw new GitError('The index uses assume-unchanged/skip-worktree flags or sparse checkout. Use an external Git client and preserve hidden edits before changing the working tree.')
  }
}
