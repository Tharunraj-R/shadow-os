import type { AiEngineStatus, BackendStatus, DatabaseStatus, HealthResponse, ModuleResponse, SystemStatusResponse } from '../types/api'
import { publicApiClient } from './apiClient'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isBackendStatus(value: unknown): value is BackendStatus {
  return value === 'UP' || value === 'OUT_OF_SERVICE'
}

function isDatabaseStatus(value: unknown): value is DatabaseStatus {
  return value === 'UP' || value === 'DOWN' || value === 'NOT_CONFIGURED'
}

export function isAiEngineStatus(value: unknown): value is AiEngineStatus {
  return value === 'NOT_CONFIGURED' || value === 'AVAILABLE' || value === 'UNAVAILABLE' || value === 'DEGRADED'
}

function isModule(value: unknown): value is ModuleResponse {
  return isRecord(value) && typeof value.name === 'string'
    && value.name.trim().length > 0 && value.status === 'NOT_IMPLEMENTED'
}

export async function getHealth(signal: AbortSignal): Promise<HealthResponse> {
  const { data, status } = await publicApiClient.get<unknown>('/api/v1/health', {
    signal,
    validateStatus: (code) => code === 200 || code === 503,
  })
  const expected = status === 200 ? 'UP' : 'OUT_OF_SERVICE'
  if (!isRecord(data) || data.status !== expected) {
    throw new Error('Invalid health response.')
  }
  return { status: expected }
}

export async function getSystemStatus(signal: AbortSignal): Promise<SystemStatusResponse> {
  const { data } = await publicApiClient.get<unknown>('/api/v1/system/status', { signal })
  if (!isRecord(data) || !isBackendStatus(data.backend)
    || !isAiEngineStatus(data.aiEngine) || !isDatabaseStatus(data.database)) {
    throw new Error('Invalid system status response.')
  }
  return { backend: data.backend, aiEngine: data.aiEngine, database: data.database }
}

export async function getModules(signal: AbortSignal): Promise<ModuleResponse[]> {
  const { data } = await publicApiClient.get<unknown>('/api/v1/modules', { signal })
  if (!Array.isArray(data) || !data.every(isModule)
    || new Set(data.map(({ name }) => name)).size !== data.length) {
    throw new Error('Invalid module list response.')
  }
  return data
}
