<template>
  <WindowChrome
    v-bind:title="trans('Version Control')" v-bind:titlebar="true" v-bind:menubar="false"
    v-bind:disable-vibrancy="true"
  >
    <main id="git-history">
      <p v-if="git.error !== ''" role="alert">
        {{ git.error }}
        <button v-on:click="git.clearError()">
          {{ trans('Dismiss') }}
        </button>
      </p>
      <label>
        {{ trans('Repository') }}
        <select v-bind:value="git.selectedId" v-bind:disabled="loading || git.busy" v-on:change="selectRepository">
          <option v-for="repo in git.repositories" v-bind:key="repo.id" v-bind:value="repo.id">{{ repo.root }}</option>
        </select>
      </label>
      <p v-if="stale" role="status">
        {{ trans('Repository changed. Refresh to see the latest saved state.') }}
      </p>
      <form class="git-buttons" v-on:submit.prevent="refreshAll">
        <label>{{ trans('File history (repository-relative path on current branch; blank for all branches)') }} <input v-model="filePath"></label>
        <button v-bind:disabled="loading || git.busy || git.selectedId === ''">
          {{ trans('Refresh') }}
        </button>
      </form>
      <div class="git-history-panes">
        <section v-bind:aria-label="trans('Commit history')" v-bind:aria-busy="loading">
          <details v-if="git.snapshot !== undefined">
            <summary>{{ trans('Saved file changes') }} · {{ git.snapshot.status.files.length }}</summary>
            <div v-for="file in git.snapshot.status.files.slice(savedPage * 100, (savedPage + 1) * 100)" v-bind:key="file.path" class="git-saved-file">
              <span>{{ file.path }}</span>
              <button v-if="file.index !== '.' && file.index !== '?'" v-on:click="showFile(file.path, 'index')">
                {{ trans('Index versus HEAD') }}
              </button>
              <button v-if="file.worktree !== '.'" v-on:click="showFile(file.path, 'worktree')">
                {{ trans('Working tree versus index') }}
              </button>
            </div>
            <div v-if="git.snapshot.status.files.length > 100" class="git-buttons">
              <button v-bind:disabled="savedPage === 0" v-on:click="savedPage--">
                {{ trans('Previous files') }}
              </button>
              <button v-bind:disabled="(savedPage + 1) * 100 >= git.snapshot.status.files.length" v-on:click="savedPage++">
                {{ trans('Next files') }}
              </button>
            </div>
          </details>
          <p v-if="loading" role="status">
            {{ trans('Loading…') }}
          </p>
          <p v-if="!loading && commits.length === 0">
            {{ trans('No commits to display.') }}
          </p>
          <label><input v-model="fullList" type="checkbox"> {{ trans('Show all loaded commits (accessible list)') }}</label>
          <div
            ref="historyViewport" class="history-viewport" tabindex="0"
            v-bind:aria-label="trans('Scrollable commit list')" v-on:scroll="historyScroll = ($event.target as HTMLElement).scrollTop"
          >
            <ol v-bind:style="{ paddingTop: `${historyRange.start * 54}px`, paddingBottom: `${(commits.length - historyRange.end) * 54}px` }">
              <li v-for="(commit, i) in visibleCommits" v-bind:key="commit.oid">
                <svg v-bind:width="graphWidth" height="54" aria-hidden="true">
                  <path
                    v-for="(d, j) in graph[i + historyRange.start].paths" v-bind:key="j" v-bind:d="d"
                    fill="none" stroke="currentColor"
                  ></path>
                  <circle
                    v-bind:cx="10 + graph[i + historyRange.start].lane * 16" cy="27" r="4"
                    fill="currentColor"
                  ></circle>
                </svg>
                <button v-on:click="showCommit(commit)">
                  <span>{{ commit.subject }}</span>
                  <small>{{ commit.oid.slice(0, 8) }} · {{ commit.author }} · {{ commit.date }} {{ commit.refs }}</small>
                </button>
              </li>
            </ol>
          </div>
          <p v-if="commits.length >= 2000">
            {{ trans('History view is limited to 2,000 loaded commits. Filter by file or use an external client for older history.') }}
          </p>
          <button v-if="hasMore && commits.length < 2000" v-bind:disabled="loading" v-on:click="loadHistory(true)">
            {{ trans('Load More') }}
          </button>
        </section>
        <section v-bind:aria-label="trans('Commit diff')">
          <h2>{{ (selected?.subject ?? diffLabel) || trans('Select a commit or changed file') }}</h2>
          <p v-if="selected !== undefined">
            {{ trans('Parents: %s', selected.parents.join(', ') || '—') }}
          </p>
          <p>{{ trans('Read-only source diff. Merge commits are compared with their first parent. Large diffs must be inspected in an external client.') }}</p>
          <form class="git-buttons" v-on:submit.prevent="compare">
            <label>{{ trans('Base commit (full ID)') }} <input v-model="baseOid" maxlength="64" required></label>
            <label>{{ trans('Compare commit (full ID)') }} <input v-model="compareOid" maxlength="64" required></label>
            <button v-bind:disabled="comparing || !baseOid || !compareOid">
              {{ trans('Compare Commits') }}
            </button>
          </form>
          <div v-if="selected" class="git-buttons">
            <button v-on:click="baseOid = selected.oid">
              {{ trans('Use selected as base') }}
            </button>
            <button v-on:click="compareOid = selected.oid">
              {{ trans('Use selected as comparison') }}
            </button>
          </div>
          <GitDiffView v-bind:patch="diff"></GitDiffView>
        </section>
      </div>
    </main>
  </WindowChrome>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import GitDiffView from '@common/vue/git/GitDiffView.vue'
import { gitVisibleRange } from '@common/util/git-diff'
import WindowChrome from '@common/vue/window/WindowChrome.vue'
import { trans } from '@common/i18n-renderer'
import { layoutGitGraph } from '@common/util/git-graph'
import { gitRequest, useGitStore } from 'source/pinia/git'
import type { GitCommit, GitHistory, GitDiffTarget } from '@dts/common/git'

const git = useGitStore()
const commits = ref<GitCommit[]>([])
const selected = ref<GitCommit>()
const filePath = ref(new URLSearchParams(window.location.search).get('gitFile') ?? '')
const baseOid = ref(''), compareOid = ref(''), comparing = ref(false)
const fullList = ref(false), savedPage = ref(0)
const historyViewport = ref<HTMLElement>(), historyScroll = ref(0)
const historyRange = computed(() => fullList.value ? { start: 0, end: commits.value.length } : gitVisibleRange(commits.value.length, historyScroll.value, historyViewport.value?.clientHeight ?? 600, 54))
const visibleCommits = computed(() => commits.value.slice(historyRange.value.start, historyRange.value.end))
const activePath = ref('')
const diff = ref('')
const diffLabel = ref('')
const stale = ref(false)
const hasMore = ref(false)
const loading = ref(false)
const revisionToken = ref<string>()
const graph = computed(() => layoutGitGraph(commits.value))
const graphWidth = computed(() => Math.max(20, ...graph.value.map(row => row.width)))
let sequence = 0
let stopListening: (() => void)|undefined
let stopChanges: (() => void)|undefined
let diffSequence = 0

async function selectRepository (event: Event): Promise<void> {
  await git.select((event.target as HTMLSelectElement).value)
  await loadHistory(false)
}
async function refreshAll (): Promise<void> {
  if (loading.value || git.busy) {
    return
  }
  await git.refresh()
  await loadHistory(false)
  stale.value = false
}
async function loadHistory (append: boolean): Promise<void> {
  const seq = ++sequence
  const id = git.selectedId
  if (id === '') {
    commits.value = []; return
  }
  loading.value = true
  git.error = ''
  if (!append) {
    historyScroll.value = 0; savedPage.value = 0
    if (historyViewport.value) {historyViewport.value.scrollTop = 0}
    baseOid.value = ''; compareOid.value = ''
    hasMore.value = false
    revisionToken.value = undefined
    commits.value = []; diff.value = ''; diffLabel.value = ''; selected.value = undefined; activePath.value = filePath.value; diffSequence++
  }
  try {
    const page = await gitRequest<GitHistory>({ command: 'history', repositoryId: id, skip: commits.value.length, path: activePath.value === '' ? undefined : activePath.value, revisionToken: append ? revisionToken.value : undefined })
    if (seq !== sequence || id !== git.selectedId) {
      return
    }
    commits.value = [ ...commits.value, ...page.commits ]
    hasMore.value = page.hasMore
    revisionToken.value = page.revisionToken
  } catch (err) {
    if (seq === sequence) {
      git.error = err instanceof Error ? err.message : String(err)
      if (append) {
        stale.value = true
        hasMore.value = false
      }
    }
  } finally {
    if (seq === sequence) {
      loading.value = false
    }
  }
}
async function compare (): Promise<void> {
  const seq = ++diffSequence
  comparing.value = true; selected.value = undefined; diff.value = ''
  diffLabel.value = `${baseOid.value} → ${compareOid.value}`
  try {
    const value = await gitRequest<string>({ command: 'compare-commits', repositoryId: git.selectedId, from: baseOid.value, to: compareOid.value })
    if (seq === diffSequence) {diff.value = value || trans('No text differences.')}
  } catch (err) {if (seq === diffSequence) {git.error = err instanceof Error ? err.message : String(err)}} finally {comparing.value = false}
}
async function showCommit (commit: GitCommit): Promise<void> {
  const seq = ++diffSequence
  selected.value = commit
  diff.value = ''
  try {
    const value = await gitRequest<string>({ command: 'commit-diff', repositoryId: git.selectedId, oid: commit.oid })
    if (seq === diffSequence) {
      diff.value = value
    }
  } catch (err) {
    if (seq === diffSequence) {git.error = err instanceof Error ? err.message : String(err)}
  }
}
async function showFile (path: string, target: GitDiffTarget): Promise<void> {
  const seq = ++diffSequence
  selected.value = undefined
  diff.value = ''
  diffLabel.value = `${path}: ${target === 'index' ? trans('Index versus HEAD') : trans('Working tree versus index')}`
  try {
    const value = await gitRequest<string>({ command: 'diff', repositoryId: git.selectedId, path, target })
    if (seq === diffSequence) {
      diff.value = value || trans('No text differences.')
    }
  } catch (err) {
    if (seq === diffSequence) {git.error = err instanceof Error ? err.message : String(err)}
  }
}
onMounted(async () => {
  const id = window.location.hash.slice(1)
  if (/^[0-9a-f]{64}$/.test(id)) {
    git.selectedId = id
  }
  stopListening = window.ipc.on('git-history-select', (_event, id: string, path?: string) => {
    filePath.value = path ?? ''
    void git.select(id).then(async () => await loadHistory(false))
  })
  stopChanges = window.ipc.on('git-provider-changed', () => {
    stale.value = true
  })
  window.addEventListener('focus', refreshAll)
  await git.refresh()
  await loadHistory(false)
})
onBeforeUnmount(() => {
  sequence++
  diffSequence++
  stopListening?.()
  stopChanges?.()
  window.removeEventListener('focus', refreshAll)
})
</script>

<style lang="less" scoped>
#git-history {
  padding: 16px; height: 100%; box-sizing: border-box; display: flex; flex-direction: column;
  .git-history-panes { display: grid; grid-template-columns: minmax(250px, 40%) minmax(0, 1fr); min-height: 0; flex: 1; gap: 16px; }
  section { min-width: 0; overflow: auto; }
  section:first-child { display: flex; flex-direction: column; }
  .history-viewport { flex: 1; min-height: 150px; overflow: auto; }
  details { max-height: 200px; overflow: auto; }
  ol { padding: 0; margin: 0; list-style: none; }
  li { display: flex; height: 54px; min-width: max-content; }
  svg { flex-shrink: 0; }
  li button { text-align: left; min-width: 0; max-width: 500px; overflow: hidden; }
  small, li span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  pre { white-space: pre; font-size: 13px; }
  h2 { font-size: 16px; }
  .git-saved-file { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; overflow-wrap: anywhere; }
}
</style>
