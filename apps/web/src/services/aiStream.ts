import type { AiStreamEvent, ChatIdentity, ChatRequest, SseDoneEvent, SseErrorEvent } from '../types/ai'
import { AiProtocolError, isCompletion, isGatewayError, isIdentity, isRecord, matchesRequest } from './aiValidation'

// The Java relay limits upstream events to 256 KiB and streams to 8 MiB.
const MAX_EVENT_BYTES = 256 * 1024 + 4
const MAX_STREAM_BYTES = 8 * 1024 * 1024

function invalidEvent(): never {
  throw new AiProtocolError('The AI API returned an invalid stream event.')
}

function readEvent(name: string, data: string): AiStreamEvent {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    invalidEvent()
  }
  if (!isRecord(value) || !isIdentity(value)) invalidEvent()
  switch (name) {
    case 'start':
      return { type: 'start', data: value }
    case 'delta':
      if (typeof value.delta === 'string') return { type: 'delta', data: { ...value, delta: value.delta } }
      break
    case 'done':
      if (isCompletion(value)) return { type: 'done', data: value }
      break
    case 'error':
      if (value.status === 'failed' && isGatewayError(value)) {
        return { type: 'error', data: { ...value, status: 'failed' } }
      }
  }
  return invalidEvent()
}

export interface AiStreamOptions {
  signal?: AbortSignal
  onEvent?: (event: AiStreamEvent) => void
}

export async function readAiStream(
  body: ReadableStream<Uint8Array>,
  request: Pick<ChatRequest, 'provider' | 'model'>,
  { signal, onEvent }: AiStreamOptions = {},
): Promise<SseDoneEvent | SseErrorEvent> {
  const reader = body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })

  const decoder = new TextDecoder('utf-8', { fatal: true })
  let streamBytes = 0
  let eventBytes = 0
  let line = ''
  let name = ''
  let data: string[] = []
  let identity: ChatIdentity | undefined

  try {
    while (true) {
      signal?.throwIfAborted()
      const chunk = await reader.read().catch(() => {
        signal?.throwIfAborted()
        throw new AiProtocolError('The AI stream was interrupted.', true)
      })
      signal?.throwIfAborted()
      if (chunk.done) throw new AiProtocolError('The AI stream ended without a terminal event.', true)

      const bytes = chunk.value
      for (let offset = 0; offset < bytes.length;) {
        const newline = bytes.indexOf(10, offset)
        const end = newline < 0 ? bytes.length : newline + 1
        const length = end - offset
        eventBytes += length
        streamBytes += length
        if (eventBytes > MAX_EVENT_BYTES || streamBytes > MAX_STREAM_BYTES) {
          throw new AiProtocolError('The AI stream exceeded its size limit.')
        }
        try {
          line += decoder.decode(bytes.subarray(offset, end), { stream: true })
        } catch {
          throw new AiProtocolError('The AI stream contained invalid UTF-8.')
        }
        offset = end
        if (newline < 0) break

        const fieldLine = line.replace(/\r?\n$/, '')
        line = ''
        if (fieldLine !== '') {
          const colon = fieldLine.indexOf(':')
          const field = colon < 0 ? fieldLine : fieldLine.slice(0, colon)
          const value = colon < 0 ? '' : fieldLine.slice(colon + 1).replace(/^ /, '')
          if (field === 'event') name = value
          if (field === 'data') data.push(value)
          continue
        }

        eventBytes = 0
        const event = data.length ? readEvent(name, data.join('\n')) : undefined
        name = ''
        data = []
        if (!event) continue

        const { request_id, provider, model } = event.data
        if (event.type === 'start') {
          if (identity || !matchesRequest(event.data, request)) invalidEvent()
          identity = { request_id, provider, model }
        } else if (!identity || identity.request_id !== request_id
          || identity.provider !== provider || identity.model !== model) {
          invalidEvent()
        }
        onEvent?.(event)
        signal?.throwIfAborted()
        if (event.type === 'done' || event.type === 'error') return event
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}
