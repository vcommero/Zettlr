import { spawn } from 'child_process'
import { constants, promises as fs } from 'fs'
import path from 'path'
import type { GitAvailability } from '@dts/common/git'

export interface GitRunOptions {
  cwd: string
  signal?: AbortSignal
  timeoutMs?: number
  maxBytes?: number
  input?: string
  allowedExitCodes?: number[]
  /** Recovery uses the existing message without launching an invisible editor. */
  noEditor?: boolean
}

export interface GitOutput {
  stdout: Buffer
  stderr: string
  code: number
}

/** Never include an unredacted command line, environment, or document in errors. */
export function redactGitOutput (text: string): string {
  return text
    .replace(/((?:https?|ssh):\/\/)[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/([?&](?:access_token|token|password)=)[^\s&]+/gi, '$1[redacted]')
    .replace(/\b(?:github_pat_|gh[pousr]_)[a-zA-Z0-9_]+/g, '[redacted]')
    // Terminal escape sequences are not useful in GUI error messages.
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
}

export class GitError extends Error {
  constructor (message: string, public readonly code?: number) {
    super(redactGitOutput(message))
    this.name = 'GitError'
  }
}

/** Do not let the environment redirect Git to a different index/worktree/config. */
export function gitEnvironment (source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [ key, value ] of Object.entries(source)) {
    if (!key.toUpperCase().startsWith('GIT_')) {
      env[key] = value
    }
  }
  return {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: '',
    GIT_EDITOR: '',
    GIT_SEQUENCE_EDITOR: '',
    LC_ALL: 'C',
    LANG: 'C'
  }
}

/** Resolve an absolute executable, never search a repository's current directory. */
export async function findGitExecutable (override = ''): Promise<string> {
  if (override !== '') {
    if (!path.isAbsolute(override)) {
      throw new GitError('The Git executable path must be absolute.')
    }
    await fs.access(override, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    if (!(await fs.stat(override)).isFile()) {
      throw new GitError('The Git executable path is not a file.')
    }
    return override
  }
  const dirs = (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) {
      continue
    }
    const candidate = path.join(dir, process.platform === 'win32' ? 'git.exe' : 'git')
    try {
      return await findGitExecutable(candidate)
    } catch { /* Try the next absolute PATH entry. */ }
  }
  throw new GitError('Git was not found. Install Git or configure its executable path, then check again.')
}

/** Electron-free subprocess adapter. Callers own authorization and argument construction. */
export class GitRunner {
  constructor (readonly executable: string, private readonly environment: NodeJS.ProcessEnv = gitEnvironment()) {}

  async run (args: string[], options: GitRunOptions): Promise<GitOutput> {
    if (options.signal?.aborted === true) {
      throw new GitError('Git operation cancelled. Refresh repository state before retrying.')
    }
    return await new Promise((resolve, reject) => {
      const child = spawn(this.executable, [
        '--no-pager', '--literal-pathspecs',
        '-c', 'core.fsmonitor=false', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0',
        ...args
      ], {
        cwd: options.cwd, env: options.noEditor === true ? { ...this.environment, GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':' } : this.environment, shell: false,
        // A process group lets cancellation also stop hooks/filters on POSIX.
        detached: process.platform !== 'win32',
        windowsHide: true, stdio: [ 'pipe', 'pipe', 'pipe' ]
      })
      const out: Buffer[] = []
      const err: Buffer[] = []
      let bytes = 0
      let failure: GitError|undefined
      let killTimer: NodeJS.Timeout|undefined
      const killTree = (signal: NodeJS.Signals): void => {
        if (child.pid === undefined) {
          return
        }
        if (process.platform === 'win32') {
          // No shell and no PATH search for taskkill. Git can have helper children.
          const systemRoot = this.environment.SystemRoot ?? this.environment.SYSTEMROOT
          if (systemRoot !== undefined && path.isAbsolute(systemRoot)) {
            const killer = spawn(path.join(systemRoot, 'System32', 'taskkill.exe'), [ '/pid', String(child.pid), '/T', '/F' ], { shell: false, windowsHide: true, stdio: 'ignore' })
            killer.on('error', () => child.kill(signal))
          } else {
            child.kill(signal)
          }
        } else {
          try {
            process.kill(-child.pid, signal)
          } catch { /* The process group may have already exited. */ }
        }
      }
      const stop = (message: string): void => {
        if (failure !== undefined) {
          return
        }
        failure = new GitError(message)
        killTree('SIGTERM')
        killTimer = setTimeout(() => killTree('SIGKILL'), 1000)
      }
      const timeout = setTimeout(() => stop('Git operation timed out. Refresh repository state before retrying.'), options.timeoutMs ?? 30000)
      const cancel = (): void => stop('Git operation cancelled. Refresh repository state before retrying.')
      options.signal?.addEventListener('abort', cancel, { once: true })
      const collect = (target: Buffer[], chunk: Buffer): void => {
        bytes += chunk.length
        if (bytes > (options.maxBytes ?? 8 * 1024 * 1024)) {
          stop('Git output is too large to display. Narrow the selection or use an external Git client.')
        } else {
          target.push(chunk)
        }
      }
      child.stdout.on('data', (chunk: Buffer) => collect(out, chunk))
      child.stderr.on('data', (chunk: Buffer) => collect(err, chunk))
      child.on('error', () => {
        failure ??= new GitError('Could not start Git. Check the executable path and permissions.')
      })
      child.stdin.on('error', () => { /* Git may exit before consuming stdin; close reports the error. */ })
      child.on('close', code => {
        clearTimeout(timeout)
        if (killTimer !== undefined) {
          clearTimeout(killTimer)
        }
        options.signal?.removeEventListener('abort', cancel)
        const stderr = redactGitOutput(Buffer.concat(err).toString('utf8'))
        if (failure !== undefined) {
          reject(failure)
        } else if (!(options.allowedExitCodes ?? [0]).includes(code ?? -1)) {
          reject(new GitError(stderr || 'Git failed. Refresh repository state before retrying.', code ?? -1))
        } else {
          resolve({ stdout: Buffer.concat(out), stderr, code: code ?? -1 })
        }
      })
      child.stdin.end(options.input)
      // An abort between the initial check and listener registration must not be lost.
      if (options.signal?.aborted === true) {
        cancel()
      }
    })
  }
}

export async function checkGit (override = '', signal?: AbortSignal): Promise<GitAvailability> {
  try {
    const executable = await findGitExecutable(override)
    const { stdout } = await new GitRunner(executable).run(['--version'], { cwd: path.dirname(executable), timeoutMs: 5000, signal })
    const match = /git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(stdout.toString('utf8'))
    // --path-format=absolute requires Git 2.31. No bundled fallback.
    if (match === null || Number(match[1]) < 2 || (Number(match[1]) === 2 && Number(match[2]) < 31)) {
      return { available: false, executable, reason: 'Git 2.31 or newer is required. Please update Git.' }
    }
    return { available: true, executable, version: match[0].slice(12) }
  } catch (err) {
    return { available: false, executable: override, reason: err instanceof GitError ? err.message : 'Git was not found. Install Git or configure its executable path.' }
  }
}
