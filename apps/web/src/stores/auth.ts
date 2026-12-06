import { isAxiosError } from 'axios'
import type { InternalAxiosRequestConfig } from 'axios'
import { create } from 'zustand'
import { apiClient, csrfHeaders } from '../services/apiClient'
import { useTasks } from './tasks'

export interface Profile {
  id: string
  email: string
  roles: string[]
  permissions: string[]
}

type Status = 'checking' | 'guest' | 'authenticated'
interface AuthState {
  status: Status
  profile: Profile | null
  signingOut: boolean
  restore: () => Promise<void>
  signIn: (email: string, password: string) => Promise<void>
  register: (email: string, password: string) => Promise<void>
  signOut: () => Promise<void>
}

let restoring: Promise<void> | undefined
let sessionVersion = 0
let sessionController = new AbortController()
const requestVersions = new WeakMap<InternalAxiosRequestConfig, number>()
const sessionChanges = typeof window !== 'undefined' && typeof window.BroadcastChannel !== 'undefined'
  ? new window.BroadcastChannel('shadow-os-session-changes') : undefined

function setSession(profile: Profile | null) {
  const previous = sessionController
  sessionVersion++
  sessionController = new AbortController()
  useTasks.getState().reset()
  useAuth.setState({ status: profile ? 'authenticated' : 'guest', profile, signingOut: false })
  previous.abort()
}

export function authenticatedSession() {
  if (useAuth.getState().status !== 'authenticated') return undefined
  return { version: sessionVersion, signal: sessionController.signal }
}

export function expireSession(version: number) {
  if (version === sessionVersion && useAuth.getState().status === 'authenticated') setSession(null)
}

export function authError(error: unknown) {
  if (isAxiosError<{ detail?: string }>(error)) {
    return error.response?.data?.detail || 'The authentication API could not be reached.'
  }
  return error instanceof Error ? error.message : 'The request could not be completed.'
}

export const useAuth = create<AuthState>((set, get) => ({
  status: 'checking',
  profile: null,
  signingOut: false,
  restore: () => {
    const version = sessionVersion
    restoring ??= apiClient.get<Profile>('/api/v1/auth/me')
      .then(({ data }) => {
        if (version === sessionVersion) setSession(data)
      })
      .catch(() => {
        if (version === sessionVersion) setSession(null)
      })
      .finally(() => { restoring = undefined })
    return restoring
  },
  signIn: async (email, password) => {
    const config = await csrfHeaders()
    const { data } = await apiClient.post<Profile>('/api/v1/auth/login', { email, password }, config)
    setSession(data)
    sessionChanges?.postMessage('changed')
  },
  register: async (email, password) => {
    await apiClient.post('/api/v1/auth/register', { email, password }, await csrfHeaders())
  },
  signOut: async () => {
    if (get().signingOut || get().status !== 'authenticated') return
    const version = sessionVersion
    set({ signingOut: true })
    try {
      const config = await csrfHeaders()
      if (version !== sessionVersion) return
      await apiClient.post('/api/v1/auth/logout', undefined, config)
      if (version === sessionVersion) {
        setSession(null)
        sessionChanges?.postMessage('changed')
      }
    } finally {
      if (version === sessionVersion) set({ signingOut: false })
    }
  },
}))

sessionChanges?.addEventListener('message', (event) => {
  if (event.data === 'changed') setSession(null)
})

apiClient.interceptors.request.use((config) => {
  requestVersions.set(config, sessionVersion)
  return config
}, undefined, { synchronous: true })

apiClient.interceptors.response.use(undefined, (error: unknown) => {
  if (isAxiosError(error) && error.response?.status === 401
      && error.config && error.config.url !== '/api/v1/auth/login') {
    const version = requestVersions.get(error.config)
    if (version !== undefined) expireSession(version)
  }
  return Promise.reject(error)
})
