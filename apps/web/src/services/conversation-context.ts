import type { ChatMessage, ChatOptions, ChatRequest } from '../types/ai'
import type { SafeAiError } from './aiApi'

export type ConversationMessage =
  | (ChatMessage & { role: 'user' })
  | (ChatMessage & {
    role: 'assistant'
    status: 'completed' | 'incomplete' | 'cancelled'
    finishReason?: string | null
    errorKind?: SafeAiError['kind']
    continuationBoundary?: number
  })

// Core ChatInput and AI Engine schemas/chat.py. The engine can apply lower option ceilings.
export const AI_MESSAGE_CHARACTER_LIMIT = 4096
const MAX_MESSAGES = 32
const MAX_CONTENT_BYTES = 16_384
const MAX_BODY_BYTES = 65_536
const encoder = new TextEncoder()

// Python Settings supplies both defaults and ceilings. Discovery has no capability
// fields for deployment overrides or model-specific limits.
export const LOCAL_CONTEXT_WINDOW = 2048
export const LOCAL_OUTPUT_LIMIT = 256
export const NORMAL_OUTPUT_BUDGET = 256
export const responseLengths = [
  { label: 'Short', tokens: 128 },
  { label: 'Normal', tokens: NORMAL_OUTPUT_BUDGET },
  { label: 'Long', tokens: 512 },
  { label: 'Extended', tokens: 1024 },
] as const
export type ResponseBudget = typeof responseLengths[number]['tokens']

export function supportedResponseBudget(tokens: number): tokens is ResponseBudget {
  return tokens <= LOCAL_OUTPUT_LIMIT && responseLengths.some((length) => length.tokens === tokens)
}

export function localChatOptions(budget: ResponseBudget, options?: ChatOptions): ChatOptions {
  return { ...options, max_tokens: options?.max_tokens ?? budget }
}

export function isBlankAiMessage(content: string) {
  // oxlint-disable-next-line no-control-regex
  return /^[\p{White_Space}\u001C-\u001F]*$/u.test(content)
}

function messageError(content: string) {
  if (isBlankAiMessage(content) || /[\uD800-\uDFFF]/u.test(content)) return 'invalid_request'
  if (content.length > AI_MESSAGE_CHARACTER_LIMIT * 2 || [...content].length > AI_MESSAGE_CHARACTER_LIMIT) {
    return 'request_too_large'
  }
}

/**
 * Estimate each ASCII letter/digit run at one token per three characters, rounded up.
 * Charge other text by UTF-8 bytes so punctuation, code, Tamil and emoji get more room.
 * Allow eight tokens per message for its role and delimiters. Models and templates vary,
 * and even ASCII runs can use more tokens than estimated. Ollama usage is measured separately.
 */
export function estimateMessageTokens(content: string) {
  let tokens = 8
  for (const part of content.matchAll(/[A-Za-z0-9]+|[^A-Za-z0-9]+/g)) {
    const text = part[0]
    tokens += /^[A-Za-z0-9]/.test(text) ? Math.ceil(text.length / 3) : encoder.encode(text).byteLength
  }
  return tokens
}

export function contextCapacity(options?: ChatRequest['options']) {
  // Verified engine defaults. The current discovery response does not expose runtime overrides.
  const contextWindow = options?.context_window ?? LOCAL_CONTEXT_WINDOW
  const reservedOutputTokens = options?.max_tokens ?? NORMAL_OUTPUT_BUDGET
  // Allow room for server instructions, their framing, and the assistant generation prefix.
  // The actual instruction length and chat template are unavailable to the browser.
  const reservedSystemTokens = 256
  return {
    contextWindow, reservedOutputTokens, reservedSystemTokens,
    inputBudget: Math.max(0, contextWindow - reservedOutputTokens - reservedSystemTokens),
  }
}

type ContextError = 'invalid_request' | 'request_too_large' | 'context_budget'
type RequestSettings = Omit<ChatRequest, 'messages'>

function fitsHardLimits(request: ChatRequest) {
  if (request.messages.length > MAX_MESSAGES) return false
  let contentBytes = 0
  let supplementaryBytes = 0
  for (const { content } of request.messages) {
    contentBytes += encoder.encode(content).byteLength
    // Core reserializes for Python. A surrogate pair escaped by Jackson needs 12 bytes
    // compared with the browser's four UTF-8 bytes.
    supplementaryBytes += (content.match(/[\u{10000}-\u{10FFFF}]/gu)?.length ?? 0) * 8
  }
  const browserBytes = encoder.encode(JSON.stringify(request)).byteLength
  const gatewayBytes = encoder.encode(JSON.stringify({ ...request, options: request.options ?? {} })).byteLength
  return contentBytes <= MAX_CONTENT_BYTES && browserBytes <= MAX_BODY_BYTES
    && gatewayBytes + supplementaryBytes <= MAX_BODY_BYTES
}

export function prepareConversationContext(
  history: readonly ConversationMessage[], prompt: string, settings: RequestSettings,
) {
  return prepareContext(history, [{ role: 'user', content: prompt }], settings)
}

export function prepareContinuationContext(
  history: readonly ConversationMessage[], prompt: string, answer: string, settings: RequestSettings,
) {
  return prepareContext(history, [
    { role: 'user', content: prompt },
    { role: 'assistant', content: answer },
    { role: 'user', content: 'Continue your previous answer from where it ended. Do not repeat completed sections. Include any whitespace needed at the join.' },
  ], settings)
}

function prepareContext(history: readonly ConversationMessage[], required: ChatMessage[], settings: RequestSettings) {
  const budget = contextCapacity(settings.options)
  const { contextWindow, reservedOutputTokens, inputBudget } = budget
  const rejected = (error: ContextError) => ({ error } as const)
  if (!Number.isInteger(contextWindow) || contextWindow < 256 || contextWindow > 4096
      || !Number.isInteger(reservedOutputTokens) || reservedOutputTokens < 1 || reservedOutputTokens > 1024) {
    return rejected('invalid_request')
  }
  for (const { content } of required) {
    const error = messageError(content)
    if (error) return rejected(error)
  }

  let messages = required
  let estimatedInputTokens = required.reduce((total, message) => total + estimateMessageTokens(message.content), 0)
  if (!fitsHardLimits({ ...settings, messages })) return rejected('request_too_large')
  if (estimatedInputTokens > inputBudget) return rejected('context_budget')

  // Work backwards over complete adjacent pairs. Skip invalid or incomplete pairs.
  // Once an eligible pair exceeds the budget, omit it and all earlier history.
  for (let index = history.length - 1; index > 0; index--) {
    const assistant = history[index]
    const user = history[index - 1]
    if (assistant.role !== 'assistant' || assistant.status !== 'completed' || assistant.errorKind || assistant.finishReason === 'length'
        || user.role !== 'user' || messageError(user.content) || messageError(assistant.content)) continue
    const candidate: ChatMessage[] = [
      { role: 'user', content: user.content }, { role: 'assistant', content: assistant.content }, ...messages,
    ]
    const tokens = estimatedInputTokens + estimateMessageTokens(user.content) + estimateMessageTokens(assistant.content)
    if (!fitsHardLimits({ ...settings, messages: candidate }) || tokens > inputBudget) break
    messages = candidate
    estimatedInputTokens = tokens
    index--
  }

  return {
    request: { ...settings, messages },
    stats: {
      ...budget,
      visibleMessages: history.length,
      includedMessages: messages.length,
      excludedMessages: history.length - (messages.length - required.length),
      estimatedInputTokens,
    },
  }
}
