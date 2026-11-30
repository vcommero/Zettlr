<template>
  <section class="git-setup" v-bind:aria-label="trans('Git setup')">
    <p v-if="!git.availability.available" role="status">
      {{ git.availability.reason ?? trans('Checking for Git…') }}
    </p>
    <p v-else>
      {{ trans('Git version: %s', git.availability.version ?? '') }}
    </p>
    <div class="git-buttons">
      <button v-bind:disabled="git.busy" v-on:click="git.refresh()">
        {{ trans('Check Again') }}
      </button>
      <button v-bind:disabled="git.busy" v-on:click="git.act({ command: 'help' })">
        {{ trans('Installation Help') }}
      </button>
      <button v-bind:disabled="git.busy" v-on:click="git.act({ command: 'configure-executable' })">
        {{ trans('Configure Git Path…') }}
      </button>
      <button v-bind:disabled="git.busy || !git.availability.available" v-on:click="git.act({ command: 'attach' })">
        {{ trans('Attach Repository…') }}
      </button>
    </div>
    <details>
      <summary>{{ trans('Initialize or clone a repository') }}</summary>
      <fieldset v-bind:disabled="git.busy || !git.availability.available" v-bind:aria-label="trans('Repository setup controls')">
        <form v-on:submit.prevent="git.act({ command: 'initialize', initialBranch })">
          <label>{{ trans('Initial branch') }} <input v-model="initialBranch" maxlength="1024" required></label>
          <button v-bind:disabled="git.busy || !git.availability.available" type="submit">
            {{ trans('Initialize Repository…') }}
          </button>
        </form>
        <form v-on:submit.prevent="clone">
          <label>{{ trans('Repository URL or absolute local path') }} <input
            v-model="url" maxlength="4096" required
            autocomplete="off"
          ></label>
          <label>{{ trans('New folder name') }} <input v-model="folderName" maxlength="200" required></label>
          <label>{{ trans('Branch (optional)') }} <input v-model="branch" maxlength="1024"></label>
          <button v-bind:disabled="git.busy || !git.availability.available" type="submit">
            {{ trans('Clone Repository…') }}
          </button>
        </form>
      </fieldset>
      <p>{{ trans('Choose an existing folder to initialize, or a parent folder for a new clone. Setup refuses existing repositories and existing clone destinations. HTTPS/SSH and absolute local paths are supported; submodules are not initialized.') }}</p>
      <button v-if="git.settingUp" v-on:click="git.cancel()">
        {{ trans('Cancel setup') }}
      </button>
    </details>
    <details>
      <summary>{{ trans('GitHub and authentication') }}</summary>
      <p>{{ trans('Use Git with an existing SSH key and SSH agent, or HTTPS with a Git credential manager. Configure these tools outside Zettlr. Supported HTTPS credential managers can sign in through your browser. Zettlr does not store tokens or private keys.') }}</p>
      <p>{{ trans('Register your public SSH key with GitHub and verify the host key normally. Do not disable host-key verification. For HTTPS, install a credential manager supported by your operating system and configure it for Git.') }}</p>
      <p>{{ trans('Commit name/email, signing, authentication, and permission to push are separate settings. No connection test or network access runs automatically.') }}</p>
    </details>
  </section>
</template>

<script setup lang="ts">
import { trans } from '@common/i18n-renderer'
import { ref } from 'vue'
import { useGitStore } from 'source/pinia/git'
const git = useGitStore()
const initialBranch = ref('main')
const url = ref('')
const folderName = ref('')
const branch = ref('')
async function clone (): Promise<void> {
  await git.act({ command: 'clone', url: url.value.trim(), folderName: folderName.value, branch: branch.value === '' ? undefined : branch.value })
}
</script>

<style lang="less">
.git-buttons { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
.git-setup { overflow-wrap: anywhere; }
.git-setup form { margin: 12px 0; }
.git-setup fieldset { border: 0; padding: 0; min-width: 0; }
.git-setup label { display: block; }
.git-setup input { width: 100%; box-sizing: border-box; }
</style>
