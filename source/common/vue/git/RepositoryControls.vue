<template>
  <details>
    <summary>{{ trans('Branches and repository settings') }}</summary>
    <p>{{ trans('Branch switching requires a clean repository after saving editor buffers. No automatic stash, discard, fetch or push.') }}</p>
    <p v-if="git.snapshot?.status.branch === null" role="status">
      {{ trans('HEAD is detached. Create a branch before switching away to retain unreferenced commits.') }}
    </p>
    <fieldset v-bind:disabled="git.busy" v-bind:aria-label="trans('Branch and remote controls')">
      <form v-on:submit.prevent="switchBranch">
        <label>{{ trans('Branch') }}
          <select v-model="selectedRef" v-bind:disabled="git.busy">
            <option value="">{{ trans('Select a branch') }}</option>
            <option v-for="item in git.snapshot?.branches ?? []" v-bind:key="item.ref" v-bind:value="item.ref">
              {{ item.remote ? trans('Remote') : trans('Local') }}: {{ item.name }}{{ item.checkedOut ? ` · ${trans('checked out')}` : '' }}
            </option>
          </select>
        </label>
        <label v-if="target?.remote">{{ trans('New local tracking branch name') }} <input v-model="localName" required maxlength="1024"></label>
        <button v-bind:disabled="git.busy || target === undefined" type="submit">
          {{ trans('Switch Branch…') }}
        </button>
      </form>
      <form v-on:submit.prevent="createBranch">
        <label>{{ trans('New branch from current HEAD') }} <input v-model="newBranch" required maxlength="1024"></label>
        <button v-bind:disabled="git.busy || git.snapshot?.status.head === null" type="submit">
          {{ trans('Create and Switch…') }}
        </button>
      </form>
      <form v-if="currentBranch !== undefined" v-on:submit.prevent="setUpstream">
        <label>{{ trans('Upstream for current branch') }}
          <select v-model="upstreamRef" v-bind:disabled="git.busy">
            <option value="">{{ trans('Remove upstream') }}</option>
            <option v-for="item in remoteBranches" v-bind:key="item.ref" v-bind:value="item.ref">{{ item.name }}</option>
          </select>
        </label>
        <button v-bind:disabled="git.busy" type="submit">
          {{ trans('Set Upstream…') }}
        </button>
      </form>
      <form v-on:submit.prevent="setRemote">
        <label>{{ trans('Remote to configure') }}
          <select v-model="remoteName" v-bind:disabled="git.busy">
            <option value="">{{ trans('Add remote') }}</option>
            <option v-for="item in git.snapshot?.remotes ?? []" v-bind:key="item.name" v-bind:value="item.name">{{ item.name }}</option>
          </select>
        </label>
        <label v-if="remoteName === ''">{{ trans('New remote name') }} <input v-model="newRemoteName" required maxlength="128"></label>
        <label>{{ trans('Fetch URL (blank leaves existing URL unchanged)') }} <input
          v-model="fetchUrl" v-bind:required="remoteName === ''" maxlength="4096"
          autocomplete="off"
        ></label>
        <label>{{ trans('Push URL override (optional)') }} <input
          v-model="pushUrl" v-bind:disabled="resetPush" maxlength="4096"
          autocomplete="off"
        ></label>
        <label><input v-model="resetPush" type="checkbox"> {{ trans('Remove local push override; use fetch URL') }}</label>
        <button v-bind:disabled="git.busy" type="submit">
          {{ trans('Save Remote Configuration…') }}
        </button>
        <p>{{ trans('Existing URLs are displayed separately and are never copied from redacted text into configuration. Multiple-URL remotes must be edited in an external Git client.') }}</p>
      </form>
    </fieldset>
  </details>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { trans } from '@common/i18n-renderer'
import { useGitStore } from 'source/pinia/git'
const git = useGitStore()
const selectedRef = ref('')
const newBranch = ref('')
const localName = ref('')
const upstreamRef = ref('')
const remoteName = ref('')
const newRemoteName = ref('origin')
const fetchUrl = ref('')
const pushUrl = ref('')
const resetPush = ref(false)
const target = computed(() => git.snapshot?.branches.find(item => item.ref === selectedRef.value))
const currentBranch = computed(() => git.snapshot?.branches.find(item => item.ref === `refs/heads/${git.snapshot?.status.branch}`))
const remoteBranches = computed(() => git.snapshot?.branches.filter(item => item.remote) ?? [])
watch(() => git.selectedId, () => {
  selectedRef.value = ''; remoteName.value = ''; newBranch.value = ''
})
watch(remoteName, () => {
  fetchUrl.value = ''; pushUrl.value = ''; resetPush.value = false
})
watch(() => currentBranch.value?.upstream, value => {
  upstreamRef.value = remoteBranches.value.find(item => item.name === value)?.ref ?? ''
}, { immediate: true })
async function switchBranch (): Promise<void> {
  if (target.value === undefined || git.snapshot === undefined) {
    return
  }
  await git.act({ command: 'switch-branch', repositoryId: git.selectedId, ref: target.value.ref, oid: target.value.oid,
    localName: target.value.remote ? localName.value : undefined, indexToken: git.snapshot.status.indexToken })
}
async function createBranch (): Promise<void> {
  if (git.snapshot === undefined) {
    return
  }
  if (await git.act({ command: 'create-branch', repositoryId: git.selectedId, name: newBranch.value, indexToken: git.snapshot.status.indexToken })) {
    newBranch.value = ''
  }
}
async function setUpstream (): Promise<void> {
  if (currentBranch.value === undefined) {
    return
  }
  const upstream = remoteBranches.value.find(item => item.ref === upstreamRef.value)
  await git.act({ command: 'set-upstream', repositoryId: git.selectedId, branch: currentBranch.value.name, oid: currentBranch.value.oid,
    upstream: upstream?.ref ?? null, upstreamOid: upstream?.oid })
}
async function setRemote (): Promise<void> {
  const existing = git.snapshot?.remotes.find(item => item.name === remoteName.value)
  if (await git.act({ command: 'set-remote', repositoryId: git.selectedId, name: existing?.name ?? newRemoteName.value,
    configToken: existing?.configToken, fetchUrl: fetchUrl.value === '' ? undefined : fetchUrl.value,
    pushUrl: resetPush.value ? '' : pushUrl.value === '' ? undefined : pushUrl.value })) {
    fetchUrl.value = ''; pushUrl.value = ''; resetPush.value = false
  }
}
</script>

<style scoped>
form { margin: 14px 0; }
fieldset { border: 0; padding: 0; min-width: 0; }
label { display: block; }
input:not([type=checkbox]), select { width: 100%; box-sizing: border-box; }
</style>
