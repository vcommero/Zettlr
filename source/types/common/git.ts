/** Shared Git IPC contracts. No renderer may submit arbitrary Git arguments. */
export interface GitAvailability {
  available: boolean
  executable: string
  version?: string
  reason?: string
}

export interface GitRepository {
  id: string
  root: string
  gitDir: string
  commonDir: string
}

export interface GitFileStatus {
  path: string
  originalPath?: string
  index: string
  worktree: string
  conflict: boolean
}

export interface GitStatus {
  branch: string|null
  head: string|null
  upstream: string|null
  ahead: number
  behind: number
  files: GitFileStatus[]
  /** Detect changes to the staged snapshot between review and commit. */
  indexToken: string
}

export interface GitCommit {
  oid: string
  parents: string[]
  author: string
  date: string
  subject: string
  refs: string
}

export interface GitHistory {
  commits: GitCommit[]
  hasMore: boolean
  /** Ref/HEAD/ancestry fingerprint scoped to this repository and optional file filter. */
  revisionToken: string
}

export interface GitRemote {
  name: string
  url: string
  fetchUrls: string[]
  pushUrls: string[]
  /** Fingerprint of local remote configuration, never credentials themselves. */
  configToken: string
}

export interface GitBranch {
  ref: string
  name: string
  oid: string
  remote: boolean
  upstream: string
  checkedOut: boolean
}

export interface GitSnapshot {
  repository: GitRepository
  status: GitStatus
  remotes: GitRemote[]
  branches: GitBranch[]
  unsavedFiles: string[]
  workflow: GitWorkflow
}

export type GitPullPolicy = 'ff-only'|'merge'|'rebase'|'rebase-merges'
export type GitTransferStep = 'fetch'|'integrate'|'push'
export interface GitWorkflow {
  token: string
  operation: 'none'|'merge'|'rebase'|'other'
  upstream: { remote: string, branch: string }|null
  pullPolicy: GitPullPolicy|null
  unsupportedPolicy: boolean
}
export interface GitTransferRequest {
  command: 'fetch'|'pull'|'push'|'sync'
  repositoryId: string
  remote: string
  branch?: string
  token: string
  publish?: boolean
  /** One-operation override; does not change Git configuration. */
  policy?: GitPullPolicy
}
export interface GitTransferPreview {
  currentBranch: string|null
  head: string|null
  fetchUrl: string
  pushUrl: string
  policy: GitPullPolicy|null
}
export interface GitTransferResult { completed: GitTransferStep[] }
export interface GitProgress { repositoryId: string, step: GitTransferStep }

export interface GitDiagnostics {
  nameConfigured: boolean
  emailConfigured: boolean
  credentialHelperConfigured: boolean
  signingEnabled: boolean
  signingKeyConfigured: boolean
  signingFormat: 'openpgp'|'ssh'|'x509'|'other'
  sshAgentEnvironment: boolean
}

export type GitDiffTarget = 'worktree'|'index'

type Commands<C extends string, P = unknown> = { [K in C]: { command: K } & P }[C]

export type GitRequest =
  | { command: 'diagnostics', repositoryId: string }
  | { command: 'test-connection', repositoryId: string, remote: string, token: string }
  | { command: 'open-guide', guide: 'ssh'|'https'|'identity'|'signing' }
  | GitTransferRequest
  | { command: 'continue-operation'|'abort-operation', repositoryId: string, token: string }
  | Commands<'availability'|'list'|'attach'|'configure-executable'|'help'|'cancel-setup'>
  | { command: 'initialize', initialBranch: string }
  | { command: 'clone', url: string, folderName: string, branch?: string }
  | Commands<'status'|'disable'|'cancel', { repositoryId: string }>
  | Commands<'stage'|'unstage', { repositoryId: string, paths: string[] }>
  | { command: 'commit', repositoryId: string, message: string, indexToken: string }
  | { command: 'open-history', repositoryId: string, path?: string }
  | { command: 'compare-commits', repositoryId: string, from: string, to: string }
  | { command: 'diff', repositoryId: string, path: string, target: GitDiffTarget }
  | { command: 'history', repositoryId: string, skip: number, path?: string, revisionToken?: string }
  | { command: 'commit-diff', repositoryId: string, oid: string }
  | { command: 'create-branch', repositoryId: string, name: string, indexToken: string }
  | { command: 'switch-branch', repositoryId: string, ref: string, oid: string, localName?: string, indexToken: string }
  | { command: 'set-upstream', repositoryId: string, branch: string, oid: string, upstream: string|null, upstreamOid?: string }
  | { command: 'set-remote', repositoryId: string, name: string, fetchUrl?: string, pushUrl?: string, configToken?: string }

export type GitResult<T> = { ok: true, value: T }|{ ok: false, error: string }
