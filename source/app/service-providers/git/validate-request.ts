import type { GitRequest } from '@dts/common/git'
import { GitError } from './git-runner'
import { validateRepositoryPath } from './repository-service'

export function validateGitRequest (value: unknown): asserts value is GitRequest {
  if (typeof value !== 'object' || value === null || !('command' in value)) {
    throw new GitError('Invalid Git request.')
  }
  const req = value as Record<string, unknown>
  if (typeof req.command !== 'string') {
    throw new GitError('Invalid Git command.')
  }
  if ([ 'availability', 'list', 'attach', 'configure-executable', 'help' ].includes(req.command)) {
    return
  }
  if (typeof req.repositoryId !== 'string' || !/^[0-9a-f]{64}$/.test(req.repositoryId)) {
    throw new GitError('Invalid repository ID.')
  }
  switch (req.command) {
    case 'status': case 'disable': case 'open-history': case 'cancel': return
    case 'stage': case 'unstage':
      if (!Array.isArray(req.paths) || req.paths.length === 0 || req.paths.length > 500) {
        throw new GitError('Select between 1 and 500 files.')
      }
      req.paths.forEach(validateRepositoryPath)
      return
    case 'commit':
      if (typeof req.message !== 'string' || req.message.trim() === '' || req.message.length > 65536 || req.message.includes('\0') || typeof req.indexToken !== 'string' || !/^[0-9a-f]{64}$/.test(req.indexToken)) {
        throw new GitError('Invalid commit request.')
      }
      return
    case 'diff':
      validateRepositoryPath(req.path)
      if (req.target !== 'worktree' && req.target !== 'index') {
        throw new GitError('Invalid comparison target.')
      }
      return
    case 'history':
      if (typeof req.skip !== 'number' || !Number.isSafeInteger(req.skip) || req.skip < 0 || req.skip > 1000000) {
        throw new GitError('Invalid history offset.')
      }
      if (req.path !== undefined) {
        validateRepositoryPath(req.path)
      }
      if ((req.skip > 0 || req.revisionToken !== undefined) && (typeof req.revisionToken !== 'string' || !/^[0-9a-f]{64}$/.test(req.revisionToken))) {
        throw new GitError('Invalid history revision token. Refresh history before loading more.')
      }
      return
    case 'commit-diff':
      if (typeof req.oid !== 'string' || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(req.oid)) {
        throw new GitError('Invalid commit ID.')
      }
      return
    default: throw new GitError('Unknown Git operation.')
  }
}
