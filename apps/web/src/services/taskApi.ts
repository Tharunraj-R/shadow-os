import { apiClient, csrfHeaders } from './apiClient'

export interface ServerTask {
  id: string
  title: string
  completed: boolean
  createdAt: string
  updatedAt: string
}

export interface ServerActivity {
  id: string
  taskId: string | null
  message: string
  createdAt: string
}

export interface TaskQuery {
  search: string
  completed?: boolean
  page: number
}

interface Page<T> {
  items: T[]
  page: number
  size: number
  total: number
  hasNext: boolean
}

export interface ImportTask {
  sourceId: string
  title: string
  completed: boolean
}

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const validTitle = (title: string) => title.trim().length > 0 && title.length <= 200 && !title.includes('\0')
const isUuid = (value: unknown): value is string => typeof value === 'string' && uuidPattern.test(value)
const isDate = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value))
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function isTask(value: unknown): value is ServerTask {
  return isObject(value) && isUuid(value.id) && typeof value.title === 'string'
    && typeof value.completed === 'boolean' && isDate(value.createdAt) && isDate(value.updatedAt)
}

function isActivity(value: unknown): value is ServerActivity {
  return isObject(value) && isUuid(value.id) && (value.taskId === null || isUuid(value.taskId))
    && typeof value.message === 'string' && isDate(value.createdAt)
}

export function readPage<T>(value: unknown, isItem: (entry: unknown) => entry is T): Page<T> {
  if (!isObject(value) || !Array.isArray(value.items) || !value.items.every(isItem)
    || !isCount(value.page) || !isCount(value.size) || value.size < 1 || value.size > 100
    || value.items.length > value.size || !isCount(value.total) || typeof value.hasNext !== 'boolean') {
    throw new Error('The API returned an invalid page.')
  }
  return { items: value.items, page: value.page, size: value.size, total: value.total, hasNext: value.hasNext }
}

export async function readTasks(query: TaskQuery, signal: AbortSignal) {
  const { data } = await apiClient.get<unknown>('/api/v1/tasks', { params: query, signal })
  return readPage(data, isTask)
}

export async function readActivity(page: number, signal: AbortSignal) {
  const { data } = await apiClient.get<unknown>('/api/v1/activity', { params: { page }, signal })
  return readPage(data, isActivity)
}

type Write =
  | { type: 'create'; title: string }
  | { type: 'patch'; id: string; patch: { title?: string; completed?: boolean } }
  | { type: 'delete'; id: string }
  | { type: 'import'; tasks: ImportTask[] }

export async function writeTask(operation: Write, signal: AbortSignal) {
  const config = await csrfHeaders(signal)
  const path = '/api/v1/tasks'
  switch (operation.type) {
    case 'create': {
      const { status, data } = await apiClient.post<unknown>(path, { title: operation.title }, config)
      if (status !== 201 || !isTask(data)) throw new Error('The API returned an invalid task response.')
      break
    }
    case 'patch': {
      const { status, data } = await apiClient.patch<unknown>(`${path}/${encodeURIComponent(operation.id)}`, operation.patch, config)
      if (status !== 200 || !isTask(data)) throw new Error('The API returned an invalid task response.')
      break
    }
    case 'delete': {
      const { status } = await apiClient.delete(`${path}/${encodeURIComponent(operation.id)}`, config)
      if (status !== 204) throw new Error('The API returned an invalid deletion response.')
      break
    }
    case 'import': {
      const { status, data } = await apiClient.post<unknown>(`${path}/import`, { tasks: operation.tasks }, config)
      if (status !== 200 || !isObject(data) || !isCount(data.imported) || !isCount(data.skipped)
        || data.imported + data.skipped !== operation.tasks.length) {
        throw new Error('The API returned an invalid import response.')
      }
      return { imported: data.imported, skipped: data.skipped }
    }
  }
}

export type { Write }
