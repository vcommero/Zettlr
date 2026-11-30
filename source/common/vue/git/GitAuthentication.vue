<template>
  <details>
    <summary>{{ trans('GitHub, identity and authentication setup') }}</summary>
    <label>{{ trans('Connection method') }}
      <select v-model="method"><option value="https">HTTPS</option><option value="ssh">SSH</option></select>
    </label>
    <ol v-if="method === 'https'">
      <li>{{ trans('Install a credential manager supported by your operating system, such as Git Credential Manager. Configure Git to use it outside Zettlr.') }}</li>
      <li>{{ trans('Set your remote to https://github.com/OWNER/REPOSITORY.git using Repository Controls. Never include a password or token in the URL.') }}</li>
      <li>{{ trans('Use Test Connection below. A compatible manager may open browser sign-in; authorize your account and organization if required. GitHub account passwords do not authenticate HTTPS Git operations.') }}</li>
      <li>{{ trans('For logout or an expired account, remove or update the entry in your credential manager, then test again. Zettlr has no separate GitHub session or stored token to clear.') }}</li>
    </ol>
    <ol v-else>
      <li>{{ trans('Create or select an SSH key outside Zettlr. Keep the private key private; register only its public key in your GitHub account.') }}</li>
      <li>{{ trans('Start your SSH agent and load the key before launching Zettlr. An existing system agent may work without SSH_AUTH_SOCK, especially on Windows.') }}</li>
      <li>{{ trans('Verify GitHub’s published host-key fingerprint through the official guide. Never disable host-key verification to fix a connection error.') }}</li>
      <li>{{ trans('Set your remote to git@github.com:OWNER/REPOSITORY.git and use Test Connection. Authorize organization SSO for the key if required.') }}</li>
    </ol>
    <button v-bind:disabled="git.busy" v-on:click="git.act({ command: 'open-guide', guide: method })">
      {{ trans('Open official setup guide') }}
    </button>
    <p>{{ trans('Commit identity is not login. Configure user.name and user.email with Git (globally or in this repository). Signing additionally requires a configured signing tool/key and a working passphrase agent; Zettlr never disables signing to make a commit succeed.') }}</p>
    <div class="git-buttons">
      <button v-bind:disabled="git.busy" v-on:click="git.act({ command: 'open-guide', guide: 'identity' })">
        {{ trans('Identity setup guide') }}
      </button>
      <button v-bind:disabled="git.busy" v-on:click="git.act({ command: 'open-guide', guide: 'signing' })">
        {{ trans('Signing setup guide') }}
      </button>
      <button v-bind:disabled="git.busy || checking || !git.snapshot" v-on:click="inspect">
        {{ trans('Check local configuration (offline)') }}
      </button>
    </div>
    <ul v-if="report" role="status">
      <li>{{ trans('Commit name configured: %s', yesNo(report.nameConfigured)) }}</li>
      <li>{{ trans('Commit email configured: %s', yesNo(report.emailConfigured)) }}</li>
      <li>{{ trans('Default HTTPS credential helper configured: %s', yesNo(report.credentialHelperConfigured)) }}</li>
      <li>{{ trans('SSH agent environment detected: %s', yesNo(report.sshAgentEnvironment)) }}</li>
      <li>{{ trans('Commit signing enabled: %s', yesNo(report.signingEnabled)) }} · {{ report.signingFormat }}</li>
      <li>{{ trans('Explicit signing key configured: %s', yesNo(report.signingKeyConfigured)) }}</li>
    </ul>
    <p>{{ trans('These checks do not execute helpers or validate credentials, keys or agents. URL-specific credential helpers may differ. Default signing keys may work without an explicit key setting.') }}</p>
    <label>{{ trans('Remote to test (read access only)') }}
      <select v-model="remote"><option value="">{{ trans('Select a remote') }}</option><option v-for="item in git.snapshot?.remotes ?? []" v-bind:key="item.name" v-bind:value="item.name">{{ item.name }}</option></select>
    </label>
    <button v-bind:disabled="git.busy || !git.snapshot || remote === ''" v-on:click="test">
      {{ trans('Test Connection…') }}
    </button>
    <p v-if="connected" role="status">
      {{ trans('Remote read access succeeded. This does not prove push permission; public repositories may allow reads without signing in.') }}
    </p>
    <p>{{ trans('No network access runs until you request a test, clone or transfer. Zettlr stores no tokens, passwords or private keys. Failed tests can also mean incorrect URLs, missing permissions, proxy/network problems or organization SSO restrictions.') }}</p>
  </details>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { trans } from '@common/i18n-renderer'
import { useGitStore, gitRequest } from 'source/pinia/git'
import type { GitDiagnostics } from '@dts/common/git'
const git = useGitStore()
const method = ref<'https'|'ssh'>('https')
const report = ref<GitDiagnostics>()
const checking = ref(false)
const connected = ref(false)
const remote = ref('')
const yesNo = (value: boolean): string => value ? trans('Yes') : trans('No')
watch(() => git.selectedId, () => { report.value = undefined; connected.value = false; remote.value = '' })
watch(remote, () => { connected.value = false })
async function inspect (): Promise<void> {
  const id = git.selectedId
  checking.value = true
  try {
    const value = await gitRequest<GitDiagnostics>({ command: 'diagnostics', repositoryId: id })
    if (id === git.selectedId) {report.value = value}
  } catch (err) {git.error = err instanceof Error ? err.message : String(err)} finally {checking.value = false}
}
async function test (): Promise<void> {
  connected.value = false
  if (git.snapshot !== undefined) {
    connected.value = await git.act({ command: 'test-connection', repositoryId: git.selectedId, remote: remote.value, token: git.snapshot.workflow.token })
  }
}
</script>
