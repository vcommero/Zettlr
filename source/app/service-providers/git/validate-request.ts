import type { GitRequest } from '@dts/common/git'
import { GitError } from './git-runner'
import { validateRepositoryPath } from './repository-service'
import { validateBranchName, validateBranchRef, validateOid, validateToken, validateRemoteName, validateRemoteUrl, validateFolderName } from './input-validation'

export function validateGitRequest (value: unknown): asserts value is GitRequest {
  if (typeof value !== 'object' || value === null || !('command' in value)) {
    throw new GitError('Invalid Git request.')
  }
  const req = value as Record<string, unknown>
  if (typeof req.command !== 'string') {
    throw new GitError('Invalid Git command.')
  }
  if ([ 'availability', 'list', 'attach', 'configure-executable', 'help', 'cancel-setup' ].includes(req.command)) {
    return
  }
  if (req.command === 'open-guide') {
    if (typeof req.guide !== 'string' || ![ 'ssh', 'https', 'identity', 'signing' ].includes(req.guide)) {throw new GitError('Invalid setup guide.')}
    return
  }
  if (req.command === 'initialize') {
    validateBranchName(req.initialBranch); return
  }
  if (req.command === 'clone') {
    validateRemoteUrl(req.url); validateFolderName(req.folderName)
    if (req.branch !== undefined) {
      validateBranchName(req.branch)
    }
    return
  }
  if (typeof req.repositoryId !== 'string' || !/^[0-9a-f]{64}$/.test(req.repositoryId)) {
    throw new GitError('Invalid repository ID.')
  }
  switch (req.command) {
    case 'diagnostics': return
    case 'test-connection': validateRemoteName(req.remote); validateToken(req.token); return
    case 'continue-operation': case 'abort-operation': validateToken(req.token); return
    case 'fetch': case 'pull': case 'push': case 'sync':
      validateRemoteName(req.remote); validateToken(req.token)
      if (req.command !== 'fetch' || req.branch !== undefined) {
        validateBranchName(req.branch)
      }
      if (req.publish !== undefined && (typeof req.publish !== 'boolean' || (req.command !== 'push' && req.command !== 'sync'))) {
        throw new GitError('Invalid publish request.')
      }
      if (req.policy !== undefined && (typeof req.policy !== 'string' || ![ 'ff-only', 'merge', 'rebase', 'rebase-merges' ].includes(req.policy))) {
        throw new GitError('Invalid pull policy.')
      }
      return
    case 'create-branch': validateBranchName(req.name); validateToken(req.indexToken); return
    case 'switch-branch':
      validateBranchRef(req.ref); validateOid(req.oid); validateToken(req.indexToken)
      if (req.localName !== undefined) {
        validateBranchName(req.localName)
      }
      if (typeof req.ref === 'string' && req.ref.startsWith('refs/remotes/') && req.localName === undefined) {
        throw new GitError('Enter a local name for the tracking branch.')
      }
      return
    case 'set-upstream':
      validateBranchName(req.branch); validateOid(req.oid)
      if (req.upstream !== null) {
        validateBranchRef(req.upstream); validateOid(req.upstreamOid)
      }
      return
    case 'set-remote':
      validateRemoteName(req.name)
      if (req.fetchUrl !== undefined) {
        validateRemoteUrl(req.fetchUrl)
      }
      if (req.pushUrl !== undefined && req.pushUrl !== '') {
        validateRemoteUrl(req.pushUrl)
      }
      if (req.configToken !== undefined) {
        validateToken(req.configToken)
      }
      if (req.fetchUrl === undefined && req.pushUrl === undefined) {
        throw new GitError('Enter a fetch or push URL to change.')
      }
      return
    case 'open-history': if (req.path !== undefined) {validateRepositoryPath(req.path)}; return
    case 'compare-commits': validateOid(req.from); validateOid(req.to); return
    case 'status': case 'disable': case 'cancel': return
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
