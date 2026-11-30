<template>
  <section id="sidebar-git" v-bind:aria-label="trans('Version Control')" v-bind:aria-busy="git.busy">
    <h1>{{ trans('Version Control') }}</h1>
    <p v-if="git.error !== ''" role="alert">
      {{ git.error }}
      <button v-on:click="git.clearError()">
        {{ trans('Dismiss') }}
      </button>
    </p>
    <p v-if="git.busy" role="status">
      {{ trans('Git operation in progress…') }}
    </p>
    <button v-if="git.busy && !git.settingUp && git.selectedId !== ''" v-on:click="git.cancel()">
      {{ trans('Cancel operation') }}
    </button>
    <GitSetup></GitSetup>
    <template v-if="git.repositories.length > 0 && git.availability.available">
      <label>
        {{ trans('Repository') }}
        <select v-bind:value="git.selectedId" v-bind:disabled="git.busy" v-on:change="selectRepository">
          <option v-for="repo in git.repositories" v-bind:key="repo.id" v-bind:value="repo.id">{{ repo.root }}</option>
        </select>
      </label>
      <div class="git-buttons">
        <button v-bind:disabled="git.busy" v-on:click="git.refresh()">
          {{ trans('Refresh') }}
        </button>
        <button v-bind:disabled="git.busy" v-on:click="git.act({ command: 'open-history', repositoryId: git.selectedId })">
          {{ trans('History and Diffs…') }}
        </button>
        <button v-bind:disabled="git.busy" v-on:click="git.act({ command: 'disable', repositoryId: git.selectedId })">
          {{ trans('Disable for Repository') }}
        </button>
      </div>
    </template>
    <template v-if="git.snapshot !== undefined">
      <p>{{ git.snapshot.status.branch ?? trans('Detached HEAD') }} · {{ git.snapshot.status.head?.slice(0, 8) ?? trans('No commits yet') }}</p>
      <p v-if="git.snapshot.status.upstream !== null">
        {{ git.snapshot.status.upstream }} · ↑{{ git.snapshot.status.ahead }} ↓{{ git.snapshot.status.behind }}
        <small>{{ trans('Based on the latest fetch, not live remote state.') }}</small>
      </p>
      <p>{{ trans('Whole repository. Git compares saved files; unsaved editor changes are not included.') }}</p>
      <p v-if="git.snapshot.unsavedFiles.length > 0" role="status">
        {{ trans('Unsaved files: %s', String(git.snapshot.unsavedFiles.length)) }}
      </p>
      <details v-if="git.snapshot.remotes.length > 0">
        <summary>{{ trans('Remotes') }}</summary>
        <p v-for="remote in git.snapshot.remotes" v-bind:key="remote.name">
          {{ remote.name }}: {{ trans('Fetch') }} {{ remote.fetchUrls.join(', ') }} · {{ trans('Push') }} {{ remote.pushUrls.join(', ') }}
        </p>
      </details>
      <RepositoryControls></RepositoryControls>
      <RemoteControls></RemoteControls>
      <section v-for="group in groups" v-bind:key="group.name">
        <h2>{{ group.name }} · {{ group.files.length }}</h2>
        <ul class="git-files">
          <li v-for="file in group.files.slice(page(group) * 100, (page(group) + 1) * 100)" v-bind:key="file.path">
            <span class="git-status" v-bind:title="trans('Index / working tree')">{{ file.index }}{{ file.worktree }}</span>
            <button class="git-path" v-bind:disabled="git.busy" v-on:click="showDiff(file.path, group.target)">
              {{ file.path }}
            </button>
            <button v-bind:disabled="git.busy" v-on:click="git.act({ command: group.action, repositoryId: git.selectedId, paths: [file.path] })">
              {{ group.action === 'stage' ? trans('Stage') : trans('Unstage') }}
            </button>
          </li>
        </ul>
        <div v-if="group.files.length > 100" class="git-buttons">
          <button v-bind:disabled="page(group) === 0" v-on:click="pages[group.name] = page(group) - 1">
            {{ trans('Previous files') }}
          </button>
          <span>{{ trans('Page %s of %s', String(page(group) + 1), String(Math.ceil(group.files.length / 100))) }}</span>
          <button v-bind:disabled="(page(group) + 1) * 100 >= group.files.length" v-on:click="pages[group.name] = page(group) + 1">
            {{ trans('Next files') }}
          </button>
        </div>
      </section>
      <p>{{ trans('Commit includes all %s staged files across the whole repository, including files on other pages. Review them before committing.', String(staged.length)) }}</p>
      <form v-on:submit.prevent="commit">
        <label>
          {{ trans('Commit message') }}
          <textarea
            v-model="message" v-bind:disabled="git.busy" maxlength="65536"
            rows="3"
          ></textarea>
        </label>
        <button type="submit" v-bind:disabled="git.busy || git.snapshot.workflow.operation !== 'none' || message.trim() === '' || staged.length === 0 || conflicts.length > 0">
          {{ trans('Commit Staged Changes') }}
        </button>
      </form>
      <details v-if="diff !== ''" open>
        <summary>{{ diffLabel }}</summary>
        <pre tabindex="0">{{ diff }}</pre>
      </details>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { trans } from '@common/i18n-renderer'
import GitSetup from '@common/vue/git/GitSetup.vue'
import RepositoryControls from '@common/vue/git/RepositoryControls.vue'
import RemoteControls from '@common/vue/git/RemoteControls.vue'
import { gitRequest, useGitStore } from 'source/pinia/git'
import type { GitDiffTarget, GitProgress } from '@dts/common/git'

const git = useGitStore()
const message = computed({
  get: () => git.messages[git.selectedId] ?? '',
  set: value => {
    git.messages[git.selectedId] = value
  }
})
const pages = ref<Record<string, number>>({})
const page = (group: { name: string, files: unknown[] }): number => Math.max(0, Math.min(pages.value[group.name] ?? 0, Math.ceil(group.files.length / 100) - 1))
const diff = ref('')
const diffLabel = ref('')
const files = computed(() => git.snapshot?.status.files ?? [])
const staged = computed(() => files.value.filter(f => !f.conflict && f.index !== '.' && f.index !== '?'))
const conflicts = computed(() => files.value.filter(f => f.conflict))
const groups = computed(() => [
  { name: trans('Conflicts'), files: conflicts.value, action: 'stage' as const, target: 'worktree' as const },
  { name: trans('Staged Changes'), files: staged.value, action: 'unstage' as const, target: 'index' as const },
  { name: trans('Changes'), files: files.value.filter(f => !f.conflict && f.worktree !== '.'), action: 'stage' as const, target: 'worktree' as const }
])

function selectRepository (event: Event): void {
  void git.select((event.target as HTMLSelectElement).value)
}
watch(() => git.selectedId, () => {
  diff.value = ''; pages.value = {}
})
let diffSequence = 0
async function showDiff (path: string, target: GitDiffTarget): Promise<void> {
  const id = git.selectedId, sequence = ++diffSequence
  try {
    const result = await gitRequest<string>({ command: 'diff', repositoryId: id, path, target })
    if (id !== git.selectedId || sequence !== diffSequence) {
      return
    }
    diffLabel.value = `${path}: ${target === 'index' ? trans('Index versus HEAD') : trans('Working tree versus index')}`
    diff.value = result || trans('No text differences.')
  } catch (err) {
    if (id === git.selectedId && sequence === diffSequence) {git.error = err instanceof Error ? err.message : String(err)}
  }
}
async function commit (): Promise<void> {
  if (git.snapshot === undefined) {
    return
  }
  const id = git.selectedId
  const draft = message.value
  if (await git.act({ command: 'commit', repositoryId: id, message: draft, indexToken: git.snapshot.status.indexToken }) && git.messages[id] === draft) {
    git.messages[id] = ''
  }
}
let stopListening: (() => void)|undefined
let stopProgress: (() => void)|undefined
onMounted(() => {
  void git.refresh()
  stopListening = window.ipc.on('git-provider-changed', () => {
    void git.refresh()
  })
  stopProgress = window.ipc.on('git-provider-progress', (_event, value: GitProgress) => git.reportProgress(value))
  window.addEventListener('focus', git.refresh)
})
onBeforeUnmount(() => {
  stopListening?.()
  stopProgress?.()
  diffSequence++
  window.removeEventListener('focus', git.refresh)
})
</script>

<style lang="less" scoped>
#sidebar-git {
  overflow-wrap: anywhere;
  h2 { font-size: 14px; margin-top: 16px; }
  select, textarea { width: 100%; box-sizing: border-box; }
  small { display: block; }
  .git-files { padding: 0; list-style: none; }
  li { display: flex; align-items: center; gap: 6px; margin: 5px 0; }
  .git-status { font-family: monospace; white-space: pre; }
  .git-path { flex: 1; min-width: 0; text-align: left; overflow-wrap: anywhere; }
  pre { overflow: auto; white-space: pre; max-height: 40vh; }
  button:disabled { opacity: 0.5; }
}
</style>
