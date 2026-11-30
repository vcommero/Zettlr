import { promises as fs } from 'fs'
import path from 'path'
import { createHash } from 'crypto'
import type { GitRepository } from '@dts/common/git'
import { GitError } from './git-runner'

/** Bounded operation metadata, also bound into native recovery approvals. */
export async function operationMetadata (repo: GitRepository): Promise<Map<string, string>> {
  const values = new Map<string, string>()
  const names = [ 'MERGE_HEAD', 'MERGE_MSG', 'MERGE_MODE', 'MERGE_AUTOSTASH', 'ORIG_HEAD', 'REBASE_HEAD' ]
  for (const dir of [ 'rebase-merge', 'rebase-apply' ]) {
    for (const name of [ 'orig-head', 'onto', 'head-name', 'git-rebase-todo', 'done', 'autostash', 'rebasing', 'applying', 'interactive', 'stopped-sha', 'update-refs' ]) {
      names.push(`${dir}/${name}`)
    }
  }
  for (const name of names) {
    try {
      const location = path.join(repo.gitDir, name)
      const info = await fs.lstat(location)
      if (!info.isFile() || info.size > 1024 * 1024) {throw new GitError('Unsupported Git operation metadata. Inspect it in an external Git client.')}
      const file = await fs.open(location, 'r')
      try {
        // Read at most the bound even if a file grows after stat.
        const buffer = Buffer.alloc(1024 * 1024 + 1)
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
        if (bytesRead > 1024 * 1024) {throw new GitError('Git operation metadata is too large. Use an external Git client.')}
        values.set(name, buffer.subarray(0, bytesRead).toString('utf8'))
      } finally {await file.close()}
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {throw err}
    }
  }
  return values
}

export function operationFingerprint (values: Map<string, string>): string {
  return createHash('sha256').update(JSON.stringify([...values])).digest('hex')
}
