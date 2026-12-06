import { create } from 'zustand'
import {
  aiError, getAiModels, getAiProviders, getAiStatus, safeAiError,
  sendChatMessage, streamChatMessage, streamFailure,
} from '../services/aiApi'
import type { SafeAiError } from '../services/aiApi'
import {
  LOCAL_CONTEXT_WINDOW, LOCAL_OUTPUT_LIMIT, NORMAL_OUTPUT_BUDGET, isBlankAiMessage, localChatOptions,
  prepareContinuationContext, prepareConversationContext, supportedResponseBudget,
} from '../services/conversation-context'
import type { ConversationMessage, ResponseBudget } from '../services/conversation-context'
import type {
  AiEngineStatus, AiModel, AiProvider, ChatCompletion, ChatIdentity, ChatOptions,
} from '../types/ai'
import { authenticatedSession, useAuth } from './auth'

type ModelIdentity = Pick<AiModel, 'provider' | 'name'>
export type ResponseAction = 'retry' | 'regenerate' | 'continue'
type Operation = 'send' | ResponseAction
type AssistantMessage = Extract<ConversationMessage, { role: 'assistant' }>
type Generation =
  | { status: 'idle' }
  | { status: 'loading'; id: number; operation: Operation }
  | { status: 'generating'; id: number; operation: Operation; request: ChatIdentity }
  | { status: 'completed'; metadata: ChatCompletion }
  | { status: 'cancelled'; error: SafeAiError }
  | { status: 'failed'; error: SafeAiError }

type GenerationResult =
  | { status: 'completed' }
  | { status: 'rejected'; reason: 'busy' }
  | { status: 'failed'; error: SafeAiError }
  | { status: 'cancelled' | 'discarded' }

interface DiscoveryState {
  engineStatus: AiEngineStatus | null
  providers: readonly AiProvider[]
  models: readonly AiModel[]
  defaultModel: ModelIdentity | null
  selectedModel: ModelIdentity | null
  discoveryLoading: boolean
  discoveryError: SafeAiError | null
}

interface ConversationState {
  messages: readonly ConversationMessage[]
  fragments: readonly string[]
  generation: Generation
  lastReportedUsage: ChatCompletion | null
  lastCompletion: { metadata: ChatCompletion; outputBudget: number } | null
}

interface AiState extends DiscoveryState, ConversationState {
  responseBudget: ResponseBudget
  selectResponseBudget: (tokens: number) => boolean
  respondAgain: (action: ResponseAction) => Promise<GenerationResult>
  loadStatus: () => Promise<boolean>
  loadModels: () => Promise<boolean>
  refreshDiscovery: () => Promise<boolean>
  selectModel: (model: ModelIdentity) => boolean
  resetDiscovery: () => void
  generateJson: (prompt: string, options?: ChatOptions) => Promise<GenerationResult>
  generateStream: (prompt: string, options?: ChatOptions) => Promise<GenerationResult>
  cancelGeneration: () => boolean
  clearConversation: () => void
  reset: () => void
}

const initialDiscovery: DiscoveryState = {
  engineStatus: null, providers: [], models: [], defaultModel: null, selectedModel: null,
  discoveryLoading: false, discoveryError: null,
}
const initialConversation: ConversationState = {
  messages: [], fragments: [], generation: { status: 'idle' }, lastReportedUsage: null, lastCompletion: null,
}

export function isEligibleModel(model: AiModel) {
  return model.installed === true && model.generation_allowed === true
}

export function eligibleModel(models: readonly AiModel[], selection: ModelIdentity | null) {
  return models.find((model) => isEligibleModel(model)
    && model.provider === selection?.provider && model.name === selection.name)
}

function identity(model: ModelIdentity): ModelIdentity {
  return { provider: model.provider, name: model.name }
}

export function responseActions(message: AssistantMessage): ResponseAction[] {
  if (message.status === 'completed') return ['regenerate']
  if (message.errorKind) {
    return ['authentication', 'forbidden', 'provider_disabled', 'restricted_model', 'invalid_request', 'request_too_large', 'context_budget']
      .includes(message.errorKind) ? [] : ['retry']
  }
  if (message.status === 'cancelled') return ['retry']
  if (message.finishReason === 'length') return isBlankAiMessage(message.content)
    ? ['regenerate'] : ['continue', 'regenerate']
  return []
}

export const useAi = create<AiState>((set, get) => {
  let discovery: AbortController | undefined
  let active: { controller: AbortController; cancelled: boolean; stop: () => void } | undefined
  let nextId = 0

  async function discover(scope: 'status' | 'models' | 'all') {
    if (active) return false
    const previous = discovery
    const request = new AbortController()
    discovery = request
    set({ discoveryLoading: true, discoveryError: null })
    previous?.abort()
    const { signal } = request
    try {
      signal.throwIfAborted()
      const [status, providers, models] = await Promise.all([
        scope === 'models' ? undefined : getAiStatus(signal),
        scope === 'status' ? undefined : getAiProviders(signal),
        scope === 'status' ? undefined : getAiModels(signal),
      ])
      if (discovery !== request) return false
      discovery = undefined
      set((state) => {
        const defaultModel = status
          ? { provider: status.defaultProvider, name: status.defaultModel }
          : state.defaultModel
        const installed = models?.models ?? state.models
        const selected = eligibleModel(installed, state.selectedModel)
          ?? eligibleModel(installed, defaultModel)
          ?? installed.find(isEligibleModel)
        return {
          engineStatus: status?.status ?? state.engineStatus,
          providers: providers?.providers ?? state.providers,
          models: installed, defaultModel, selectedModel: selected ? identity(selected) : null,
          discoveryLoading: false,
        }
      })
      return true
    } catch (error) {
      if (discovery !== request) return false
      discovery = undefined
      set({
        ...(scope === 'status' ? {} : { models: [], providers: [], selectedModel: null }),
        discoveryLoading: false, discoveryError: safeAiError(error),
      })
      request.abort()
      return false
    }
  }

  async function generate(
    mode: 'json' | 'stream', input: string, options?: ChatOptions, kind: Operation = 'send',
  ): Promise<GenerationResult> {
    if (active || discovery) return { status: 'rejected', reason: 'busy' }
    const state = get()
    const model = eligibleModel(state.models, state.selectedModel)
    let prompt = input
    let original: AssistantMessage | undefined
    let history = state.messages
    function reject(kind: SafeAiError['kind']): GenerationResult {
      const error = aiError(kind)
      set({ generation: { status: 'failed', error }, fragments: [] })
      return { status: 'failed', error }
    }
    if (!authenticatedSession() || useAuth.getState().signingOut) return reject('authentication')
    if (!model) return reject('model_unavailable')
    if (kind !== 'send') {
      const target = history.at(-1)
      const user = history.at(-2)
      if (target?.role !== 'assistant' || user?.role !== 'user' || !responseActions(target).includes(kind)) {
        return reject('invalid_request')
      }
      original = target
      prompt = user.content
      history = history.slice(0, -2)
    }
    const requestOptions = localChatOptions(state.responseBudget, options)
    const outputBudget = requestOptions.max_tokens ?? state.responseBudget
    if (outputBudget > LOCAL_OUTPUT_LIMIT || (requestOptions.context_window ?? LOCAL_CONTEXT_WINDOW) > LOCAL_CONTEXT_WINDOW) {
      return reject('invalid_request')
    }
    const settings = { provider: model.provider, model: model.name, options: requestOptions }
    const prepared = kind === 'continue' && original
      ? prepareContinuationContext(history, prompt, original.content, settings)
      : prepareConversationContext(history, prompt, settings)
    if ('error' in prepared) return reject(kind === 'continue' ? 'continuation_limit' : prepared.error)
    const { request } = prepared

    const operation = { controller: new AbortController(), cancelled: false, stop }
    active = operation
    const id = ++nextId
    const { signal } = operation.controller
    const staleResult = (): GenerationResult => ({ status: operation.cancelled ? 'cancelled' : 'discarded' })
    const prefix: readonly ConversationMessage[] = original
      ? state.messages.slice(0, -1) : [...state.messages, { role: 'user', content: prompt }]
    set({
      messages: original ? state.messages : prefix, fragments: [], lastCompletion: null,
      generation: { status: 'loading', id, operation: kind },
    })

    function settle(outcome: Omit<AssistantMessage, 'role' | 'content'>, text: string) {
      const boundary = kind === 'continue' ? original?.content.length : undefined
      const content = boundary !== undefined ? (original?.content ?? '') + text : text
      return [...prefix, {
        role: 'assistant' as const, ...outcome, content,
        ...(boundary === undefined ? {} : { continuationBoundary: boundary }),
      }]
    }

    function stop() {
      const text = get().fragments.join('')
      const retainOriginal = original && (kind === 'retry' || kind === 'regenerate' && isBlankAiMessage(text))
      set({
        generation: { status: 'cancelled', error: aiError('cancelled') },
        messages: retainOriginal ? state.messages : settle({ status: 'cancelled' }, text),
      })
    }

    function fail(error: SafeAiError): GenerationResult {
      active = undefined
      const text = get().fragments.join('')
      let messages: readonly ConversationMessage[] = settle({ status: 'incomplete', errorKind: error.kind }, text)
      if (original && kind !== 'continue' && (kind === 'retry' || isBlankAiMessage(text))) {
        messages = kind === 'regenerate' && !['authentication', 'forbidden'].includes(error.kind)
          ? state.messages
          : [...prefix, { ...original, status: 'incomplete', errorKind: error.kind }]
      }
      set({
        generation: { status: 'failed', error },
        messages,
      })
      return { status: 'failed', error }
    }

    try {
      signal.throwIfAborted()
      const result = mode === 'json'
        ? await sendChatMessage(request, signal)
          .then((data) => ({ type: 'done' as const, data, content: data.message.content }))
        : await streamChatMessage(request, {
          signal,
          onEvent: (event) => {
            if (active !== operation) return
            if (event.type === 'start') {
              const { request_id, provider, model } = event.data
              set({ generation: { status: 'generating', id, operation: kind, request: { request_id, provider, model } } })
            } else if (event.type === 'delta') {
              set((current) => ({ fragments: [...current.fragments, event.data.delta] }))
            }
          },
        }).then((event) => ({ ...event, content: undefined }))
      if (active !== operation) return staleResult()
      if (result.type === 'error') return fail(streamFailure(result.data.code))

      const { request_id, provider, model, finish_reason, generation_duration_ms, usage } = result.data
      const metadata: ChatCompletion = {
        request_id, provider, model, finish_reason, generation_duration_ms, status: 'completed',
        usage: usage && { prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens },
      }
      const content = result.content ?? get().fragments.join('')
      if (original && isBlankAiMessage(content)) {
        return fail(aiError('invalid_response'))
      }
      active = undefined
      set((current) => ({
        fragments: mode === 'json' ? [content] : current.fragments,
        generation: { status: 'completed', metadata },
        lastCompletion: { metadata, outputBudget },
        lastReportedUsage: usage && (usage.prompt_tokens !== null || usage.completion_tokens !== null)
          ? metadata : current.lastReportedUsage,
        messages: settle({
          status: finish_reason === 'length' ? 'incomplete' : 'completed', finishReason: finish_reason,
        }, content),
      }))
      return { status: 'completed' }
    } catch (error) {
      return active === operation ? fail(safeAiError(error)) : staleResult()
    }
  }

  return {
    ...initialDiscovery,
    ...initialConversation,
    responseBudget: NORMAL_OUTPUT_BUDGET,
    selectResponseBudget: (tokens) => {
      if (active || !authenticatedSession() || !supportedResponseBudget(tokens)) return false
      set({ responseBudget: tokens })
      return true
    },
    respondAgain: (action) => generate('stream', '', undefined, action),
    loadStatus: () => discover('status'),
    loadModels: () => discover('models'),
    refreshDiscovery: () => discover('all'),
    selectModel: (selection) => {
      if (active || discovery) return false
      const model = eligibleModel(get().models, selection)
      if (!model) return false
      set({ selectedModel: identity(model) })
      return true
    },
    resetDiscovery: () => {
      const previous = discovery
      discovery = undefined
      set(initialDiscovery)
      previous?.abort()
    },
    generateJson: (prompt, options) => generate('json', prompt, options),
    generateStream: (prompt, options) => generate('stream', prompt, options),
    cancelGeneration: () => {
      const previous = active
      if (!previous) return false
      previous.cancelled = true
      active = undefined
      previous.stop()
      previous.controller.abort()
      return true
    },
    clearConversation: () => {
      const previous = active
      active = undefined
      set(initialConversation)
      previous?.controller.abort()
    },
    reset: () => {
      const previousDiscovery = discovery
      const previousGeneration = active
      discovery = undefined
      active = undefined
      set({ ...initialDiscovery, ...initialConversation, responseBudget: NORMAL_OUTPUT_BUDGET })
      previousDiscovery?.abort()
      previousGeneration?.controller.abort()
    },
  }
})

let sessionVersion = authenticatedSession()?.version
useAuth.subscribe(() => {
  const next = authenticatedSession()?.version
  if (next === sessionVersion) return
  sessionVersion = next
  useAi.getState().reset()
})
