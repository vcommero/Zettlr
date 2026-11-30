import type { GitDiagnostics, GitRepository } from '@dts/common/git'
import type { GitRunner } from './git-runner'

/** Read configuration only. Never invoke credential fill, signing or SSH here. */
export async function gitDiagnostics (runner: GitRunner, repo: GitRepository, signal: AbortSignal): Promise<GitDiagnostics> {
  const configured = async (key: string): Promise<boolean> => {
    const value = await runner.run([ 'config', '--includes', '--get', key ], { cwd: repo.root, signal, allowedExitCodes: [ 0, 1 ] })
    return value.code === 0 && value.stdout.toString('utf8').trim() !== ''
  }
  const signing = await runner.run([ 'config', '--includes', '--type=bool', '--get', 'commit.gpgsign' ], { cwd: repo.root, signal, allowedExitCodes: [ 0, 1 ] })
  const format = await runner.run([ 'config', '--includes', '--get', 'gpg.format' ], { cwd: repo.root, signal, allowedExitCodes: [ 0, 1 ] })
  const value = format.stdout.toString('utf8').trim() || 'openpgp'
  return {
    nameConfigured: await configured('user.name'), emailConfigured: await configured('user.email'),
    credentialHelperConfigured: await configured('credential.helper'),
    signingEnabled: signing.stdout.toString('utf8').trim() === 'true',
    signingKeyConfigured: await configured('user.signingkey'),
    signingFormat: value === 'openpgp' || value === 'ssh' || value === 'x509' ? value : 'other',
    sshAgentEnvironment: Boolean(process.env.SSH_AUTH_SOCK)
  }
}

export function commitGuidance (message: string): string {
  if (/author identity unknown|unable to auto-detect email|empty ident|no email was given/i.test(message)) {
    return ' Set your Git user.name and user.email (repository-local or global). These identify commits; they do not sign in to GitHub. Open Git setup diagnostics for guidance.'
  }
  if (/gpg failed|failed to sign|signing failed|couldn.t load public key|no secret key/i.test(message)) {
    return ' Check your configured signing tool, signing key and passphrase/agent outside Zettlr. SSH signing requires a compatible Git version. Signing was not disabled and hooks were not bypassed.'
  }
  if (/hook|pre-commit|commit-msg/i.test(message)) {
    return ' A configured hook rejected the commit. Inspect its output and resolve the cause; Zettlr will not bypass hooks.'
  }
  return ''
}
