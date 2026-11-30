<template>
  <section v-bind:aria-label="trans('Remote operations')">
    <p v-if="git.snapshot?.workflow.operation !== 'none'" role="status">
      {{ trans('An unfinished Git operation is present. Resolve and stage conflict files, then Continue, or Abort to discard resolution edits. Advanced operations require an external Git client. Transfers and normal commits are blocked until it is complete.') }}
    </p>
    <div v-if="git.snapshot?.workflow.operation === 'merge' || git.snapshot?.workflow.operation === 'rebase'" class="git-buttons">
      <button v-bind:disabled="git.busy" v-on:click="recover('continue-operation')">
        {{ trans('Continue Merge / Rebase') }}
      </button>
      <button v-bind:disabled="git.busy" v-on:click="recover('abort-operation')">
        {{ trans('Abort Merge / Rebase…') }}
      </button>
      <small>{{ trans('Continue never resumes Sync or pushes automatically. Resolve conflicts in the editor and stage only your intended resolutions.') }}</small>
    </div>
    <p v-if="git.progress !== undefined" role="status">
      {{ labels[git.progress] }}
    </p>
    <p v-if="git.completed.length > 0" role="status">
      {{ trans('Completed steps: %s', git.completed.map(step => labels[step]).join(', ')) }}
    </p>
    <fieldset v-bind:disabled="git.busy || git.snapshot?.workflow.operation !== 'none'">
      <legend>{{ trans('Fetch / Pull / Push / Sync') }}</legend>
      <label>{{ trans('Remote') }}
        <select v-model="remote">
          <option value="">{{ trans('Select a remote') }}</option>
          <option v-for="item in git.snapshot?.remotes ?? []" v-bind:key="item.name" v-bind:value="item.name">{{ item.name }}</option>
        </select>
      </label>
      <label>{{ trans('Remote branch') }} <input v-model="branch" maxlength="1024"></label>
      <label>{{ trans('Pull policy (this operation only)') }}
        <select v-model="policy">
          <option value="">{{ trans('Use Git configuration; ask on unconfigured divergence') }}</option>
          <option value="ff-only">{{ trans('Fast-forward only') }}</option>
          <option value="merge">{{ trans('Merge') }}</option>
          <option value="rebase">{{ trans('Rebase local commits') }}</option>
          <option value="rebase-merges">{{ trans('Rebase preserving merges') }}</option>
        </select>
      </label>
      <p>{{ trans('Configured policy: %s', git.snapshot?.workflow.unsupportedPolicy ? trans('Advanced/interactive — use an explicit override or external client') : git.snapshot?.workflow.pullPolicy ?? trans('Not configured')) }}</p>
      <label><input v-model="publish" type="checkbox"> {{ trans('After push, set this branch’s upstream to the selected destination') }}</label>
      <div class="git-buttons">
        <button v-bind:disabled="remote === ''" v-on:click="run('fetch')">
          {{ trans('Fetch…') }}
        </button>
        <button v-bind:disabled="!canIntegrate" v-on:click="run('pull')">
          {{ trans('Pull…') }}
        </button>
        <button v-bind:disabled="!canIntegrate" v-on:click="run('push')">
          {{ trans('Push / Publish…') }}
        </button>
        <button v-bind:disabled="!canIntegrate" v-on:click="run('sync')">
          {{ trans('Sync…') }}
        </button>
      </div>
    </fieldset>
    <small>{{ trans('Sync pulls then pushes; conflicts or failed editor reloads stop publication. Push sends commits only. Incoming changes require clean saved files; no automatic stash or force-push. First publication to an empty remote uses Push / Publish, not Sync.') }}</small>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { trans } from '@common/i18n-renderer'
import { useGitStore } from 'source/pinia/git'
import type { GitPullPolicy, GitTransferRequest, GitTransferStep } from '@dts/common/git'
const git = useGitStore()
const remote = ref('')
const branch = ref('')
const policy = ref<GitPullPolicy|''>('')
const publish = ref(false)
const labels: Record<GitTransferStep, string> = { fetch: trans('Fetch'), integrate: trans('Integration / editor reload'), push: trans('Push') }
const canIntegrate = computed(() => remote.value !== '' && branch.value !== '' && git.snapshot?.status.branch != null && git.snapshot.status.head !== null)
async function recover (command: 'continue-operation'|'abort-operation'): Promise<void> {
  if (git.snapshot !== undefined) {await git.act({ command, repositoryId: git.selectedId, token: git.snapshot.workflow.token })}
}
function defaults (): void {
  remote.value = git.snapshot?.workflow.upstream?.remote ?? git.snapshot?.remotes[0]?.name ?? ''
  branch.value = git.snapshot?.workflow.upstream?.branch ?? git.snapshot?.status.branch ?? ''
  publish.value = git.snapshot?.workflow.upstream === null
  policy.value = ''
}
watch(() => JSON.stringify([ git.selectedId, git.snapshot?.status.branch, git.snapshot?.workflow.upstream?.remote, git.snapshot?.workflow.upstream?.branch, git.snapshot?.remotes.map(item => item.name) ]), defaults, { immediate: true })
async function run (command: GitTransferRequest['command']): Promise<void> {
  if (git.snapshot === undefined) {
    return
  }
  await git.act({ command, repositoryId: git.selectedId, remote: remote.value, branch: command === 'fetch' ? undefined : branch.value,
    token: git.snapshot.workflow.token, publish: command === 'push' || command === 'sync' ? publish.value : undefined,
    policy: command === 'pull' || command === 'sync' ? policy.value || undefined : undefined })
}
</script>

<style scoped>
fieldset { margin: 12px 0; min-width: 0; }
label, small { display: block; }
input:not([type=checkbox]), select { width: 100%; box-sizing: border-box; }
</style>
