import path from 'path'
import { GitError } from './git-runner'

export function validateBranchName (value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024 ||
    /^[/-]/.test(value) || /[\x00-\x20\x7f~^:?*\[\\]/.test(value) || value.includes('@{')) {
    throw new GitError('Enter a valid Git branch name, not an option or revision expression.')
  }
}

export function validateBranchRef (value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^refs\/(heads|remotes)\//.test(value)) {
    throw new GitError('Select a local or remote-tracking branch.')
  }
  validateBranchName(value.replace(/^refs\/(heads|remotes)\//, ''))
}

export function validateOid (value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(value)) {
    throw new GitError('Invalid branch revision. Refresh and try again.')
  }
}

export function validateToken (value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    throw new GitError('Invalid configuration/state token. Refresh and try again.')
  }
}

export function validateRemoteName (value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value) || value.endsWith('.lock')) {
    throw new GitError('Remote names must start with a letter or number and contain only letters, numbers, dots, underscores and hyphens.')
  }
}

/** No remote helpers, credentials in URLs, option injection or insecure transports. */
export function validateRemoteUrl (value: unknown): asserts value is string {
  if (typeof value !== 'string' || value === '' || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new GitError('Enter an HTTPS/SSH URL or an absolute local repository path, without control characters or credentials.')
  }
  if (path.isAbsolute(value)) {
    return
  }
  if (/\s/.test(value)) {
    throw new GitError('Remote URLs must not contain whitespace.')
  }
  if (value.includes('\\')) {throw new GitError('Use forward slashes in remote URLs.')}
  if (/^[a-zA-Z0-9][a-zA-Z0-9._-]*@[a-zA-Z0-9][a-zA-Z0-9._-]*:[^/].*$/.test(value) && !value.includes('::')) {
    return
  }
  try {
    const url = new URL(value)
    if ((url.protocol === 'https:' || url.protocol === 'ssh:') && url.hostname !== '' && !url.hostname.startsWith('-') && url.pathname !== '' &&
      url.password === '' && (url.protocol !== 'https:' || url.username === '') &&
      (url.username === '' || /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(url.username)) && url.search === '' && url.hash === '') {
      return
    }
  } catch { /* Report the same safe error for every invalid input. */ }
  throw new GitError('Use HTTPS or SSH without embedded credentials, query strings or fragments. Remote-helper and other URL schemes are not supported.')
}

export function validateFolderName (value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200 || value === '.' || value === '..' ||
    value.toLowerCase() === '.git' || /[<>:"/\\|?*\x00-\x1f\x7f]/.test(value) || /[. ]$/.test(value) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) {
    throw new GitError('Enter a new folder name without path separators or reserved characters.')
  }
}
