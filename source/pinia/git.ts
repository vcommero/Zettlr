import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { GitAvailability, GitRepository, GitRequest, GitResult, GitSnapshot, GitProgress, GitTransferStep } from '@dts/common/git'

/** Shared, typed renderer boundary. Runtime authorization lives in the main process. */
export async function gitRequest<T> (request: GitRequest): Promise<T> {
  const result = await window.ipc.invoke('git-provider', request) as GitResult<T>
  if (!result.ok) {
    throw new Error(result.error)
  }
  return result.value
}

export const useGitStore = defineStore('git', () => {
  const availability = ref<GitAvailability>({ available: false, executable: '' })
  const repositories = ref<GitRepository[]>([])
  const selectedId = ref('')
  const snapshot = ref<GitSnapshot>()
  const busy = ref(false)
  const settingUp = ref(false)
  const error = ref('')
  const progress = ref<GitTransferStep>()
  const completed = ref<GitTransferStep[]>([])
  // Keep drafts when switching repositories or sidebar tabs; never clear on errors.
  const messages = ref<Record<string, string>>({})
  let pendingRefresh = false
  let operationError = ''

  async function refresh (): Promise<void> {
    if (busy.value) {
      pendingRefresh = true; return
    }
    busy.value = true
    error.value = operationError
    const selected = selectedId.value
    try {
      availability.value = await gitRequest<GitAvailability>({ command: 'availability' })
      if (!availability.value.available) {
        snapshot.value = undefined; return
      }
      repositories.value = await gitRequest<GitRepository[]>({ command: 'list' })
      if (!repositories.value.some(r => r.id === selectedId.value)) {
        selectedId.value = repositories.value[0]?.id ?? ''
      }
      const id = selectedId.value
      if (id === '') {
        snapshot.value = undefined
      } else {
        const value = await gitRequest<GitSnapshot>({ command: 'status', repositoryId: id })
        if (id === selectedId.value) {
          snapshot.value = value
        }
      }
    } catch (err) {
      snapshot.value = undefined
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      busy.value = false
      if (pendingRefresh || (selected !== selectedId.value && snapshot.value?.repository.id !== selectedId.value)) {
        pendingRefresh = false
        void refresh()
      }
    }
  }

  async function act (request: GitRequest): Promise<boolean> {
    if (busy.value) {
      return false
    }
    busy.value = true
    progress.value = undefined
    completed.value = []
    settingUp.value = request.command === 'initialize' || request.command === 'clone'
    operationError = ''
    error.value = ''
    let failure = ''
    try {
      const value = await gitRequest<unknown>(request)
      if (value === false) {
        return false
      } // Native Cancel is not a successful mutation.
      if ([ 'attach', 'initialize', 'clone' ].includes(request.command) && typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string') {
        selectedId.value = value.id
      }
      if (typeof value === 'object' && value !== null && 'completed' in value && Array.isArray(value.completed)) {
        completed.value = value.completed.filter((step): step is GitTransferStep => step === 'fetch' || step === 'integrate' || step === 'push')
      }
      return true
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err)
      operationError = failure
      return false
    } finally {
      busy.value = false
      settingUp.value = false
      progress.value = undefined
      pendingRefresh = false
      // Mutations can partially complete even when Git fails or is cancelled.
      await refresh()
      if (failure !== '') {
        error.value = failure
      }
    }
  }

  async function cancel (): Promise<void> {
    try {
      await gitRequest(settingUp.value ? { command: 'cancel-setup' } : { command: 'cancel', repositoryId: selectedId.value })
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    }
  }

  async function select (id: string): Promise<void> {
    selectedId.value = id
    snapshot.value = undefined
    completed.value = []
    await refresh()
  }

  function clearError (): void {
    operationError = ''
    error.value = ''
  }

  function reportProgress (value: GitProgress): void {
    if (busy.value && value.repositoryId === selectedId.value && [ 'fetch', 'integrate', 'push' ].includes(value.step)) {
      progress.value = value.step
    }
  }

  return { availability, repositories, selectedId, snapshot, busy, settingUp, error, messages, progress, completed, reportProgress, refresh, act, select, cancel, clearError }
})
