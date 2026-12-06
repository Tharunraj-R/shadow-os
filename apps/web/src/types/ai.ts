import type { AiEngineStatus } from './api'

export type { AiEngineStatus } from './api'
export type AiProviderName = 'ollama'
export type AiProviderStatus = 'available' | 'unavailable' | 'timeout' | 'invalid_response' | 'interrupted'
export type ModelAvailability = boolean
export type ModelGenerationEligibility = boolean

export interface AiProvider {
  name: AiProviderName
  status: AiProviderStatus
}

export interface AiModel {
  provider: AiProviderName
  name: string
  installed: ModelAvailability
  generation_allowed: ModelGenerationEligibility
}

export interface AiStatusResponse {
  status: AiEngineStatus
  defaultProvider: AiProviderName
  defaultModel: string
}

export interface AiProvidersResponse { providers: AiProvider[] }
export interface AiModelsResponse extends AiProvidersResponse { models: AiModel[] }

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface ChatOptions {
  temperature?: number | null
  context_window?: number | null
  max_tokens?: number | null
}

export interface ChatRequest {
  provider?: AiProviderName
  model?: string
  messages: readonly ChatMessage[]
  options?: ChatOptions
}

export interface TokenUsage {
  prompt_tokens: number | null
  completion_tokens: number | null
}

export type GenerationStatus = 'completed' | 'failed'
export type FinishReason = string | null

export interface AiGatewayError {
  code: string
  message: string
  request_id: string
}

export interface AiSecurityProblem {
  type: string
  title: string
  status: number
  detail: string
  instance?: string
}

export type AiApiError = AiGatewayError | AiSecurityProblem

export interface ChatIdentity {
  request_id: string
  provider: AiProviderName
  model: string
}

export interface ChatCompletion extends ChatIdentity {
  status: 'completed'
  finish_reason: FinishReason
  generation_duration_ms: number
  usage: TokenUsage | null
}

export interface ChatResponse extends ChatCompletion {
  message: ChatMessage & { role: 'assistant' }
}

export interface SseStartEvent { type: 'start'; data: ChatIdentity }
export interface SseDeltaEvent { type: 'delta'; data: ChatIdentity & { delta: string } }
export interface SseDoneEvent { type: 'done'; data: ChatCompletion }
export interface SseErrorEvent { type: 'error'; data: ChatIdentity & AiGatewayError & { status: 'failed' } }
export type AiStreamEvent = SseStartEvent | SseDeltaEvent | SseDoneEvent | SseErrorEvent
