import { isAxiosError } from 'axios'
import { create } from 'zustand'
import { getHealth, getModules, getSystemStatus } from '../services/backend'
import type { BackendStatus, ModuleResponse, SystemStatusResponse } from '../types/api'

type Connection = 'CHECKING' | BackendStatus | 'DISCONNECTED' | 'UNKNOWN'

export const connectionLabels: Record<Connection, string> = {
  CHECKING: 'Checking…',
  UP: 'Connected',
  OUT_OF_SERVICE: 'Out of service',
  DISCONNECTED: 'Disconnected',
  UNKNOWN: 'Unknown',
}

interface BackendState {
  connection: Connection
  system: SystemStatusResponse | null
  modules: ModuleResponse[] | null
  lastConnectedAt: number | null
  refreshing: boolean
  errors: string[]
  refresh: () => Promise<void>
  cancelRefresh: () => void
}

let activeRequest: AbortController | undefined

function requestError(endpoint: string, reason: unknown): string {
  if (isAxiosError(reason)) {
    const status = reason.response?.status
    return status ? `${endpoint} returned HTTP ${status}.` : `${endpoint} could not be reached.`
  }
  return reason instanceof Error ? reason.message : `${endpoint} request failed.`
}

export const useBackend = create<BackendState>((set) => ({
  connection: 'CHECKING',
  system: null,
  modules: null,
  lastConnectedAt: null,
  refreshing: false,
  errors: [],
  refresh: async () => {
    if (activeRequest) return

    const request = new AbortController()
    activeRequest = request
    set({ refreshing: true })

    const [health, system, modules] = await Promise.allSettled([
      getHealth(request.signal),
      getSystemStatus(request.signal),
      getModules(request.signal),
    ])
    if (request.signal.aborted) return

    const errors = [
      [health, 'Health check'],
      [system, 'System status'],
      [modules, 'Module list'],
    ] as const
    const messages = errors.flatMap(([result, endpoint]) =>
      result.status === 'rejected' ? [requestError(endpoint, result.reason)] : [],
    )

    let connection: Connection = 'UNKNOWN'
    if (health.status === 'fulfilled') {
      connection = health.value.status
    } else if (system.status === 'fulfilled') {
      connection = system.value.backend
    } else if (isAxiosError(health.reason) && !health.reason.response
      && isAxiosError(system.reason) && !system.reason.response
      && modules.status === 'rejected' && isAxiosError(modules.reason) && !modules.reason.response) {
      connection = 'DISCONNECTED'
    }

    activeRequest = undefined
    set((state) => ({
      connection,
      system: system.status === 'fulfilled' ? system.value : null,
      modules: modules.status === 'fulfilled' ? modules.value : null,
      lastConnectedAt: connection === 'UP' ? Date.now() : state.lastConnectedAt,
      refreshing: false,
      errors: messages,
    }))
  },
  cancelRefresh: () => {
    activeRequest?.abort()
    activeRequest = undefined
    set({ refreshing: false })
  },
}))
