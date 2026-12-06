import axios from 'axios'

const options = {
  timeout: 8_000,
  headers: { Accept: 'application/json' },
}

export const publicApiClient = axios.create({
  ...options,
  baseURL: import.meta.env.VITE_API_BASE_URL?.trim() || 'http://localhost:8080',
})

export const apiClient = axios.create({
  ...options,
  baseURL: 'http://localhost:8080',
  withCredentials: true,
  allowAbsoluteUrls: false,
})

export function coreApiPath(path: string) {
  const base = apiClient.defaults.baseURL?.replace(/\/+$/, '') ?? ''
  return `${base.endsWith('/api/v1') ? '' : '/api/v1'}${path}`
}

export async function csrfHeaders(signal?: AbortSignal) {
  const { data } = await apiClient.get<{ headerName?: unknown; token?: unknown } | null>(coreApiPath('/auth/csrf'), { signal })
  if (typeof data?.headerName !== 'string' || data.headerName.toLowerCase() !== 'x-csrf-token'
      || typeof data.token !== 'string' || !data.token) {
    throw new Error('The API returned an invalid CSRF token.')
  }
  return { signal, headers: { 'X-CSRF-TOKEN': data.token } }
}
