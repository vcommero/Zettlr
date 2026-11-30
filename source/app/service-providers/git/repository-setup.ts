import { promises as fs } from 'fs'
import path from 'path'
import { GitError, type GitRunner } from './git-runner'
import { validateBranchName, validateFolderName, validateRemoteUrl } from './input-validation'

async function outsideRepository (runner: GitRunner, directory: string, signal: AbortSignal): Promise<string> {
  const root = await fs.realpath(directory)
  if (!(await fs.stat(root)).isDirectory()) {
    throw new GitError('Select a directory.')
  }
  try {
    await fs.lstat(path.join(root, '.git'))
    throw new GitError('This location already has Git metadata. Attach it instead; existing metadata will not be overwritten.')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err
    }
  }
  // Git understands bare repositories, linked worktrees and ownership checks.
  // Never interpret an ownership/config error as permission to initialize.
  const containing = await runner.run([ 'rev-parse', '--absolute-git-dir' ], { cwd: root, signal, allowedExitCodes: [ 0, 128 ] })
  if (containing.code === 0) {
    throw new GitError('This location is already inside a Git repository. Attach it instead; nested setup is not supported.')
  }
  if (!containing.stderr.startsWith('fatal: not a git repository')) {
    throw new GitError('Git could not safely inspect the destination. Resolve repository ownership/configuration errors in an external Git client first.')
  }
  return root
}

export async function initializeRepository (runner: GitRunner, directory: string, initialBranch: string, signal: AbortSignal): Promise<void> {
  validateBranchName(initialBranch)
  const root = await outsideRepository(runner, directory, signal)
  await runner.run([ 'check-ref-format', `refs/heads/${initialBranch}` ], { cwd: root, signal })
  if (signal.aborted) {
    throw new GitError('Repository setup cancelled.')
  }
  // Reserve metadata exclusively: never reinitialize an existing .git directory/file.
  try {await fs.mkdir(path.join(root, '.git'))} catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {throw new GitError('Git metadata appeared during setup. Nothing was reinitialized; inspect the folder and attach it if appropriate.')}
    throw err
  }
  try {
    await runner.run([ 'init', `--initial-branch=${initialBranch}` ], { cwd: root, signal })
  } catch (err) {
    throw new GitError(`Initialization did not complete. Partial Git metadata may remain in ${root}; inspect it before retrying. ${err instanceof GitError ? err.message : ''}`)
  }
}

export async function cloneRepository (runner: GitRunner, parent: string, folderName: string, url: string, branch: string|undefined, signal: AbortSignal): Promise<string> {
  validateFolderName(folderName); validateRemoteUrl(url)
  if (branch !== undefined) {
    validateBranchName(branch)
  }
  const root = await outsideRepository(runner, parent, signal)
  if (branch !== undefined) {
    await runner.run([ 'check-ref-format', `refs/heads/${branch}` ], { cwd: root, signal })
  }
  if (signal.aborted) {
    throw new GitError('Repository setup cancelled.')
  }
  const destination = path.join(root, folderName)
  // New directory only, even if an existing destination looks empty. Never clean
  // up after a failure: a concurrent process/user may have added unfamiliar files.
  try {
    await fs.mkdir(destination)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new GitError('The destination already exists. Choose a new folder name; no files were changed.')
    }
    throw err
  }
  try {
    await runner.run([
      '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always',
      '-c', 'protocol.ssh.allow=always', '-c', 'protocol.file.allow=always',
      'clone', '--no-local', '--no-recurse-submodules', '--origin=origin',
      ...(branch === undefined ? [] : [`--branch=${branch}`]), '--', url, destination
    ], { cwd: root, signal, timeoutMs: 300000 })
    return destination
  } catch (err) {
    throw new GitError(`Clone did not complete. Partial files may remain in ${destination}; inspect them before retrying. ${err instanceof GitError ? err.message : ''}`)
  }
}
