<template>
  <div class="git-diff-view">
    <div class="git-buttons">
      <label>{{ trans('Diff layout') }} <select v-model="layout"><option value="unified">{{ trans('Unified source') }}</option><option value="split">{{ trans('Side by side') }}</option></select></label>
      <label v-if="layout === 'split'"><input v-model="wordLevel" type="checkbox"> {{ trans('Highlight changed words') }}</label>
    </div>
    <pre v-if="layout === 'unified'" tabindex="0">{{ patch }}</pre>
    <template v-else>
      <p>{{ trans('Left: before / removed (−). Right: after / added (+). Source only, read-only. Unchanged word edges are not highlighted.') }}</p>
      <p v-if="rows.length > 10000" role="status">
        {{ trans('Showing the first 10,000 diff rows. Use unified source or an external client for the rest.') }}
      </p>
      <div
        ref="viewport" class="split-viewport" tabindex="0"
        v-bind:aria-label="trans('Side-by-side source comparison')" v-on:scroll="scroll = ($event.target as HTMLElement).scrollTop"
      >
        <table>
          <thead>
            <tr>
              <th scope="col">
                −
              </th><th scope="col">
                {{ trans('Before') }}
              </th><th scope="col">
                +
              </th><th scope="col">
                {{ trans('After') }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr aria-hidden="true" v-bind:style="{ height: `${range.start * 24}px` }">
              <td colspan="4"></td>
            </tr>
            <tr v-for="(row, i) in visible" v-bind:key="range.start + i" v-bind:class="row.kind">
              <td>{{ row.oldLine ?? '' }}</td>
              <td v-if="row.kind === 'meta'" colspan="3">
                <code>{{ row.left }}</code>
              </td>
              <template v-else>
                <td><code><span v-for="(part, j) in parts(row.left, row.right, row.kind)" v-bind:key="j" v-bind:class="{ changed: part.changed }">{{ part.text }}</span></code></td>
                <td>{{ row.newLine ?? '' }}</td>
                <td><code><span v-for="(part, j) in parts(row.right, row.left, row.kind)" v-bind:key="j" v-bind:class="{ changed: part.changed }">{{ part.text }}</span></code></td>
              </template>
            </tr>
            <tr aria-hidden="true" v-bind:style="{ height: `${(limit - range.end) * 24}px` }">
              <td colspan="4"></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>{{ trans('The split view renders a scrollable window of rows. Unified source exposes the complete patch for search, copying and assistive technologies.') }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { trans } from '@common/i18n-renderer'
import { splitGitDiff, changedWords, gitVisibleRange } from '@common/util/git-diff'
const props = defineProps<{ patch: string }>()
const layout = ref('unified'), wordLevel = ref(true), scroll = ref(0)
const viewport = ref<HTMLElement>()
const rows = computed(() => splitGitDiff(props.patch))
const limit = computed(() => Math.min(10000, rows.value.length))
const range = computed(() => gitVisibleRange(limit.value, scroll.value, viewport.value?.clientHeight ?? 600, 24))
const visible = computed(() => rows.value.slice(range.value.start, range.value.end))
const parts = (text: string, other: string, kind: string): Array<{ text: string, changed: boolean }> => kind === 'change' && wordLevel.value ? changedWords(text, other) : [{ text, changed: false }]
watch(() => props.patch, () => { scroll.value = 0; if (viewport.value) {viewport.value.scrollTop = 0} })
</script>

<style scoped>
.split-viewport { overflow: auto; height: 55vh; }
table { border-collapse: collapse; min-width: 100%; font-size: 13px; }
td, th { padding: 0 8px; height: 24px; line-height: 24px; white-space: pre; }
td:first-child, td:nth-child(3) { opacity: .75; text-align: right; }
code { font: inherit; font-family: monospace; }
.change td:nth-child(2) { background: rgba(210, 65, 65, .12); }
.change td:nth-child(4) { background: rgba(45, 165, 80, .12); }
.changed { font-weight: bold; text-decoration: underline; background: rgba(180, 150, 0, .25); }
.meta { font-style: italic; }
pre { white-space: pre; overflow: auto; }
</style>
