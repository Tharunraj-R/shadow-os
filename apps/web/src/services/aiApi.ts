import { isAxiosError } from 'axios'
import type { AiApiError, ChatRequest } from '../types/ai'
import { authenticatedSession, expireSession } from '../stores/auth'
import { apiClient, coreApiPath, csrfHeaders } from './apiClient'
import { readAiStream } from './aiStream'
import type { AiStreamOptions } from './aiStream'
import {
  AiProtocolError, isChatResponse, isModels, isProviders, isStatus, matchesRequest, readApiError,
} from './aiValidation'

export { AiProtocolError } from './aiValidation'
export type { AiStreamOptions } from './aiStream'

const discoveryHeaders = { Accept: 'application/json' }
const generationTimeout = 340_000 // Java allows a configured deadline of up to 330 seconds.

export class AiRequestError extends Error {
  override name = 'AiRequestError'
  readonly status?: number
  // Diagnostic payload for transport callers. Display safeAiError(error).message instead.
  readonly details?: AiApiError
  readonly transport?: 'network' | 'timeout'

  constructor(message: string, status?: number, details?: AiApiError, transport?: 'network' | 'timeout') {
    super(message)
    this.status = status
    this.details = details
    this.transport = transport
  }
}

const messages = {
  authentication: 'Sign in to use AI.',
  forbidden: 'You do not have access to this AI operation.',
  invalid_request: 'Enter a valid AI message and generation options.',
  model_unavailable: 'Select an installed AI model to continue.',
  restricted_model: 'This model is restricted from generation.',
  provider_disabled: 'This AI provider is disabled.',
  request_too_large: 'The AI request exceeds supported limits. Shorten your message and try again.',
  context_budget: 'This message alone exceeds the estimated context budget. Shorten it or send one section at a time.',
  continuation_limit: 'The prompt and current answer exceed continuation limits. Try Short or start a new request for the remaining section.',
  capacity: 'AI generation capacity is occupied. Try again later.',
  unavailable: 'The AI Engine is unavailable.',
  timeout: 'The AI request timed out.',
  network: 'The AI service could not be reached. Check your connection.',
  invalid_response: 'The AI service returned an invalid response.',
  interrupted: 'The AI response stream was interrupted.',
  cancelled: 'AI generation was cancelled.',
  unknown: 'The AI request could not be completed.',
} as const

type ErrorKind = keyof typeof messages

export interface SafeAiError {
  kind: ErrorKind
  message: string
}

export function aiError(kind: ErrorKind): SafeAiError {
  return { kind, message: messages[kind] }
}

const gatewayKinds = new Map<string, ErrorKind>([
  ['invalid_request', 'invalid_request'], ['model_not_installed', 'model_unavailable'],
  ['model_disallowed', 'restricted_model'], ['provider_disabled', 'provider_disabled'],
  ['provider_not_configured', 'provider_disabled'], ['ai_not_configured', 'provider_disabled'],
  ['request_too_large', 'request_too_large'], ['capacity_occupied', 'capacity'],
  ['ai_unavailable', 'unavailable'], ['provider_unavailable', 'unavailable'],
  ['generation_timeout', 'timeout'], ['discovery_timeout', 'timeout'],
  ['invalid_upstream_response', 'invalid_response'], ['generation_interrupted', 'interrupted'],
])

const statusKinds = new Map<number, ErrorKind>([
  [400, 'invalid_request'], [401, 'authentication'], [403, 'forbidden'],
  [408, 'timeout'], [413, 'request_too_large'], [422, 'invalid_request'],
  [429, 'capacity'], [503, 'unavailable'], [504, 'timeout'],
])

function gatewayKind(status?: number, code?: string): ErrorKind {
  if (status === 401) return 'authentication'
  return (code && gatewayKinds.get(code)) || (status && statusKinds.get(status)) || 'unknown'
}

export function safeAiError(error: unknown): SafeAiError {
  if (error instanceof AiRequestError) {
    const code = error.details && 'code' in error.details ? error.details.code : undefined
    return aiError(error.transport ?? gatewayKind(error.status, code))
  }
  if (error instanceof AiProtocolError) return aiError(error.interrupted ? 'interrupted' : 'invalid_response')
  if (error instanceof DOMException && error.name === 'TimeoutError') return aiError('timeout')
  if (error instanceof DOMException && error.name === 'AbortError') return aiError('cancelled')
  return aiError('unknown')
}

function httpError(status: number, data?: unknown) {
  const details = readApiError(data, status)
  const code = details && 'code' in details ? details.code : undefined
  return new AiRequestError(messages[gatewayKind(status, code)], status, details)
}

export function streamFailure(code: string): SafeAiError {
  return aiError(gatewayKind(undefined, code))
}
async function withSession<T>(
  callerSignal: AbortSignal | undefined,
  operation: (signal: AbortSignal, sessionVersion: number) => Promise<T>,
): Promise<T> {
  callerSignal?.throwIfAborted()
  const session = authenticatedSession()
  if (!session) throw new AiRequestError('Sign in to continue.', 401)
  const signal = callerSignal ? AbortSignal.any([callerSignal, session.signal]) : session.signal
  try {
    const result = await operation(signal, session.version)
    signal.throwIfAborted()
    return result
  } catch (error) {
    callerSignal?.throwIfAborted()
    if (signal.aborted && authenticatedSession()) signal.throwIfAborted()
    // The Axios interceptor already expired a current session on HTTP 401.
    if (isAxiosError(error) && error.response?.status === 401) throw httpError(401)
    if (error instanceof AiRequestError && error.status === 401) throw error
    signal.throwIfAborted()
    if (isAxiosError<unknown>(error)) {
      if (error.response) throw httpError(error.response.status, error.response.data)
      const transport = error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT' ? 'timeout' : 'network'
      throw new AiRequestError(messages[transport], undefined, undefined, transport)
    }
    throw error
  }
}

function readResponse<T>(status: number, data: unknown, isValid: (value: unknown) => value is T): T {
  if (status !== 200 || !isValid(data)) throw new AiProtocolError('The AI API returned an invalid response.')
  return data
}

function getJson<T>(endpoint: string, isValid: (value: unknown) => value is T, signal?: AbortSignal) {
  return withSession(signal, async (authenticatedSignal) => {
    const response = await apiClient.get<unknown>(coreApiPath(`/ai/${endpoint}`), {
      signal: authenticatedSignal, headers: discoveryHeaders,
    })
    return readResponse(response.status, response.data, isValid)
  })
}

export const getAiStatus = (signal?: AbortSignal) => getJson('status', isStatus, signal)
export const getAiProviders = (signal?: AbortSignal) => getJson('providers', isProviders, signal)
export const getAiModels = (signal?: AbortSignal) => getJson('models', isModels, signal)

export function sendChatMessage(request: ChatRequest, signal?: AbortSignal) {
  return withSession(signal, async (authenticatedSignal) => {
    const { provider, model } = request
    const body = JSON.stringify(request)
    const config = await csrfHeaders(authenticatedSignal)
    authenticatedSignal.throwIfAborted()
    const response = await apiClient.post<unknown>(coreApiPath('/ai/chat'), body, {
      ...config,
      timeout: generationTimeout,
      headers: { ...config.headers, ...discoveryHeaders, 'Content-Type': 'application/json' },
    })
    const chat = readResponse(response.status, response.data, isChatResponse)
    if (!matchesRequest(chat, { provider, model })) {
      throw new AiProtocolError('The AI response did not match the requested provider or model.')
    }
    return chat
  })
}

function cancelBody(body: ReadableStream<Uint8Array> | null) {
  if (body) void body.cancel().catch(() => {})
}

async function readErrorBody(response: Response, signal: AbortSignal): Promise<unknown> {
  const media = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
  if (!response.body || (media !== 'application/json' && media !== 'application/problem+json')) {
    cancelBody(response.body)
    return
  }
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let text = ''
  try {
    while (true) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      signal.throwIfAborted()
      if (chunk.done) return JSON.parse(text + decoder.decode()) as unknown
      size += chunk.value.byteLength
      if (size > 16 * 1024) return
      text += decoder.decode(chunk.value, { stream: true })
    }
  } catch {
    signal.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

export function streamChatMessage(request: ChatRequest, { signal, onEvent }: AiStreamOptions = {}) {
  return withSession(signal, async (authenticatedSignal, sessionVersion) => {
    const streamSignal = AbortSignal.any([authenticatedSignal, AbortSignal.timeout(generationTimeout)])
    const { provider, model } = request
    const body = JSON.stringify(request)
    const { headers } = await csrfHeaders(streamSignal)
    streamSignal.throwIfAborted()
    const response = await fetch(apiClient.getUri({ url: coreApiPath('/ai/chat/stream') }), {
      method: 'POST',
      credentials: apiClient.defaults.withCredentials ? 'include' : 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      signal: streamSignal,
      headers: { ...headers, Accept: 'text/event-stream', 'Content-Type': 'application/json' },
      body,
    }).catch(() => {
      streamSignal.throwIfAborted()
      throw new AiRequestError(messages.network, undefined, undefined, 'network')
    })
    if (streamSignal.aborted) {
      cancelBody(response.body)
      streamSignal.throwIfAborted()
    }
    if (response.status === 401) {
      cancelBody(response.body)
      expireSession(sessionVersion)
      throw httpError(401)
    }
    if (!response.ok) throw httpError(response.status, await readErrorBody(response, streamSignal))

    const media = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
    if (response.status !== 200 || media !== 'text/event-stream' || !response.body) {
      cancelBody(response.body)
      throw new AiProtocolError('The AI API did not return an event stream.')
    }
    return readAiStream(response.body, { provider, model }, { signal: streamSignal, onEvent })
  })
}
