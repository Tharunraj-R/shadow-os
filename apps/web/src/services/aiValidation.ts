import type {
  AiApiError, AiGatewayError, AiModel, AiModelsResponse, AiProvider, AiProvidersResponse,
  AiStatusResponse, ChatCompletion, ChatIdentity, ChatRequest, ChatResponse, TokenUsage,
} from '../types/ai'
import { isAiEngineStatus } from './backend'

const modelPattern = /^(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*(?::[A-Za-z0-9][A-Za-z0-9._-]*)?$/
const requestIdPattern = /^[a-f0-9]{32}$/
const errorIdPattern = /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/
const providerStatuses = ['available', 'unavailable', 'timeout', 'invalid_response', 'interrupted']

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isModelName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && modelPattern.test(value)
}

function isProvider(value: unknown): value is AiProvider {
  return isRecord(value) && value.name === 'ollama'
    && typeof value.status === 'string' && providerStatuses.includes(value.status)
}

function isModel(value: unknown): value is AiModel {
  return isRecord(value) && value.provider === 'ollama' && isModelName(value.name)
    && value.installed === true && typeof value.generation_allowed === 'boolean'
}

export function isStatus(value: unknown): value is AiStatusResponse {
  return isRecord(value) && isAiEngineStatus(value.status)
    && value.defaultProvider === 'ollama' && isModelName(value.defaultModel)
}

export function isProviders(value: unknown): value is AiProvidersResponse {
  return isRecord(value) && Array.isArray(value.providers)
    && value.providers.length === 1 && value.providers.every(isProvider)
}

export function isModels(value: unknown): value is AiModelsResponse {
  return isRecord(value) && Array.isArray(value.models) && value.models.every(isModel) && isProviders(value)
}

export function isIdentity(value: unknown): value is ChatIdentity {
  return isRecord(value) && typeof value.request_id === 'string' && requestIdPattern.test(value.request_id)
    && value.provider === 'ollama' && isModelName(value.model)
}

export function matchesRequest(identity: ChatIdentity, request: Pick<ChatRequest, 'provider' | 'model'>) {
  return identity.provider === (request.provider ?? 'ollama')
    && (request.model === undefined || request.model === identity.model)
}

function isTokenCount(value: unknown): boolean {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
}

function isUsage(value: unknown): value is TokenUsage {
  return isRecord(value) && isTokenCount(value.prompt_tokens) && isTokenCount(value.completion_tokens)
}

export function isCompletion(value: unknown): value is ChatCompletion {
  return isRecord(value) && value.status === 'completed'
    && (value.finish_reason === null
      || (typeof value.finish_reason === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value.finish_reason)))
    && typeof value.generation_duration_ms === 'number'
    && Number.isFinite(value.generation_duration_ms) && value.generation_duration_ms >= 0
    && (value.usage === null || isUsage(value.usage)) && isIdentity(value)
}

export function isChatResponse(value: unknown): value is ChatResponse {
  return isRecord(value) && isRecord(value.message) && value.message.role === 'assistant'
    && typeof value.message.content === 'string' && isCompletion(value)
}

export function isGatewayError(value: unknown): value is AiGatewayError {
  return isRecord(value) && typeof value.code === 'string' && typeof value.message === 'string'
    && typeof value.request_id === 'string' && errorIdPattern.test(value.request_id)
}

export function readApiError(value: unknown, status: number): AiApiError | undefined {
  if (isGatewayError(value)) return value
  if (isRecord(value) && typeof value.type === 'string' && typeof value.title === 'string'
    && value.status === status && typeof value.detail === 'string'
    && (value.instance === undefined || typeof value.instance === 'string')) {
    const { type, title, detail, instance } = value
    return { type, title, status, detail, ...(instance === undefined ? {} : { instance }) }
  }
}

export class AiProtocolError extends Error {
  override name = 'AiProtocolError'
  readonly interrupted: boolean

  constructor(message: string, interrupted = false) {
    super(message)
    this.interrupted = interrupted
  }
}
