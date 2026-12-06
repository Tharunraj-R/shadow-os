import { isAxiosError } from 'axios'
import { create } from 'zustand'
import { readActivity, readTasks, writeTask } from '../services/taskApi'
import type { ServerActivity, ServerTask, TaskQuery, Write } from '../services/taskApi'

type Mode = 'checking' | 'postgres' | 'local' | 'unavailable'

interface TaskState {
  mode: Mode
  tasks: ServerTask[]
  activity: ServerActivity[]
  activityPage: number
  activityHasNext: boolean
  setActivityPage: (page: number) => void
  query: TaskQuery
  hasNext: boolean
  loading: boolean
  writing: boolean
  error: string
  notice: string
  reset: () => void
  refresh: () => Promise<void>
  useBrowser: () => void
  setQuery: (query: Partial<TaskQuery>) => void
  mutate: (operation: Write) => Promise<boolean>
}

let generation = 0
let pendingWrite: AbortController | undefined
let pending: AbortController | undefined

function errorMessage(error: unknown) {
  if (isAxiosError<{ detail?: string }>(error)) {
    const detail = error.response?.data?.detail
    if (typeof detail === 'string') return detail
    return error.response ? `Task API returned HTTP ${error.response.status}.` : 'Task API could not be reached.'
  }
  return error instanceof Error ? error.message : 'Task request failed.'
}

export const useTasks = create<TaskState>((set, get) => ({
  mode: 'checking',
  tasks: [],
  activity: [],
  activityPage: 0,
  activityHasNext: false,
  query: { search: '', page: 0 },
  hasNext: false,
  loading: true,
  writing: false,
  error: '',
  notice: '',
  reset: () => {
    generation++
    pendingWrite?.abort()
    pendingWrite = undefined
    pending?.abort()
    pending = undefined
    set({ mode: 'checking', tasks: [], activity: [], activityPage: 0, activityHasNext: false,
      query: { search: '', page: 0 }, hasNext: false, loading: true, writing: false, error: '', notice: '' })
  },
  setActivityPage: (page) => {
    set({ activityPage: page })
    void get().refresh()
  },
  useBrowser: () => set({ mode: 'local', error: '', notice: '', hasNext: false }),
  setQuery: (query) => {
    set((state) => ({ query: { ...state.query, page: 0, ...query } }))
    if (get().mode !== 'local') void get().refresh()
  },
  refresh: async () => {
    pending?.abort()
    const request = new AbortController()
    pending = request
    set({ loading: true, error: '' })
    try {
      const [tasks, activity] = await Promise.all([
        readTasks(get().query, request.signal),
        readActivity(get().activityPage, request.signal),
      ])
      if (request.signal.aborted) return
      if (tasks.page > 0 && tasks.items.length === 0) {
        get().setQuery({ page: 0 })
        return
      }
      set({ mode: 'postgres', tasks: tasks.items, hasNext: tasks.hasNext, activity: activity.items, activityHasNext: activity.hasNext })
    } catch (error) {
      if (request.signal.aborted) return
      set({ mode: 'unavailable', tasks: [], hasNext: false, activity: [], error: errorMessage(error) })
    } finally {
      if (pending === request) {
        pending = undefined
        set({ loading: false })
      }
    }
  },
  mutate: async (operation) => {
    if (get().writing || get().mode !== 'postgres') return false
    const authGeneration = generation
    const write = new AbortController()
    pendingWrite = write
    set({ writing: true, error: '', notice: '' })
    try {
      const result = await writeTask(operation, write.signal)
      if (generation !== authGeneration) return false
      if (result) set({ notice: `Imported ${result.imported}. Skipped ${result.skipped} previously imported entries.` })
      set({ activityPage: 0 })
      await get().refresh()
      return generation === authGeneration
    } catch (error) {
      if (generation !== authGeneration) return false
      if (isAxiosError(error) && (!error.response || error.response.status === 503)) {
        if (get().mode === 'postgres') set({ mode: 'unavailable', tasks: [], activity: [], hasNext: false })
      }
      set({ error: errorMessage(error) })
      return false
    } finally {
      if (pendingWrite === write) {
        pendingWrite = undefined
        set({ writing: false })
      }
    }
  },
}))
