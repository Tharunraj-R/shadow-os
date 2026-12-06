import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { AxiosError } from 'axios'
import { createServer } from 'vite'

const server = await createServer({
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  appType: 'custom',
})
after(() => server.close())
const { readAiStream } = await server.ssrLoadModule('/src/services/aiStream.ts')
const {
  getAiStatus, getAiProviders, getAiModels, sendChatMessage, streamChatMessage,
} = await server.ssrLoadModule('/src/services/aiApi.ts')
const { apiClient } = await server.ssrLoadModule('/src/services/apiClient.ts')
const { useAuth } = await server.ssrLoadModule('/src/stores/auth.ts')

const identity = { request_id: 'a'.repeat(32), provider: 'ollama', model: 'qwen:2b' }
const completion = { ...identity, status: 'completed', finish_reason: null, usage: null, generation_duration_ms: 3.5 }
const request = { messages: [{ role: 'user', content: 'Hello' }], model: identity.model }
const provider = { name: 'ollama', status: 'available' }
const model = { provider: 'ollama', name: identity.model, installed: true, generation_allowed: false }
const csrf = { headerName: 'X-CSRF-TOKEN', token: 'test-csrf' }
const encoder = new TextEncoder()
const frame = (type, data) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
const start = frame('start', identity)
const done = frame('done', completion)
const response = (config, data, status = 200) => ({ config, status, data, headers: {}, statusText: '' })
const profile = (id) => ({ id, email: `${id}@example.test`, roles: [], permissions: [] })

function stream(...chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
      controller.close()
    },
  })
}

async function signIn(id) {
  apiClient.defaults.adapter = async (config) =>
    response(config, config.url.endsWith('/csrf') ? csrf : profile(id))
  await useAuth.getState().signIn(`${id}@example.test`, 'test-password')
}

test('parses byte-split UTF-8, CRLF, multiline data and multiple events per chunk', async () => {
  const delta = '  café 🤖\n next '
  const startFrame = `event: start\r\ndata: {"request_id":"${identity.request_id}",\r\ndata: "model":"${identity.model}","provider":"ollama"}\r\n\r\n`
  const bytes = encoder.encode(startFrame + frame('delta', { ...identity, delta }))
  const body = stream(...Array.from(bytes, (byte) => Uint8Array.of(byte)), done + 'ignored after terminal')
  const events = []
  assert.deepEqual(await readAiStream(body, request, { onEvent: (event) => events.push(event) }),
    { type: 'done', data: completion })
  assert.deepEqual(events.map(({ type }) => type), ['start', 'delta', 'done'])
  assert.equal(events[1].data.delta, delta)
  assert.equal(body.locked, false)

  const failed = { ...identity, status: 'failed', code: 'generation_timeout', message: 'The AI request timed out.' }
  assert.deepEqual(await readAiStream(stream(start + frame('error', failed)), request),
    { type: 'error', data: failed })
})

test('rejects incomplete, malformed, oversized, out-of-order and mismatched streams', async () => {
  const malformed = [
    [start, /without a terminal/],
    [done, /invalid stream event/],
    [start + start, /invalid stream event/],
    [start + frame('delta', { ...identity, model: 'other', delta: 'hi' }), /invalid stream event/],
    [start + frame('done', { ...completion, request_id: 'b'.repeat(32) }), /invalid stream event/],
    [start + frame('done', { ...completion, usage: { prompt_tokens: -1 } }), /invalid stream event/],
    [start + 'event: delta\ndata: {\n\n', /invalid stream event/],
    [start + 'x'.repeat(256 * 1024 + 5), /size limit/],
  ]
  for (const [payload, error] of malformed) {
    const body = stream(payload)
    await assert.rejects(readAiStream(body, request), error)
    assert.equal(body.locked, false)
  }
  await assert.rejects(readAiStream(stream(Uint8Array.of(0xff)), request), /invalid UTF-8/)
  const comments = ':'.padEnd(128 * 1024, ' ') + '\n\n'
  await assert.rejects(readAiStream(stream(...Array(65).fill(comments)), request), /size limit/)
})

test('abort cancels a pending read and releases the lock', async () => {
  const controller = new AbortController()
  let cancelled = false
  const body = new ReadableStream({
    start(source) { source.enqueue(encoder.encode(start)) },
    cancel() { cancelled = true },
  })
  const pending = readAiStream(body, request, { signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(cancelled, true)
  assert.equal(body.locked, false)
})

test('uses authenticated JSON transport, validates all discovery shapes and protects chat with CSRF', async () => {
  await assert.rejects(getAiStatus(), { status: 401 })
  await signIn('first')
  const status = { status: 'AVAILABLE', defaultProvider: 'ollama', defaultModel: identity.model }
  const chat = { ...completion, message: { role: 'assistant', content: 'Hello' } }
  apiClient.defaults.adapter = async (config) => {
    assert.equal(config.withCredentials, true)
    assert.equal(config.headers.get('Accept'), 'application/json')
    assert.equal(config.headers.get('Authorization'), undefined)
    switch (config.url) {
      case '/api/v1/ai/status': return response(config, status)
      case '/api/v1/ai/providers': return response(config, { providers: [provider] })
      case '/api/v1/ai/models': return response(config, { providers: [provider], models: [model] })
      case '/api/v1/auth/csrf': return response(config, csrf)
      case '/api/v1/ai/chat':
        assert.equal(config.method, 'post')
        assert.equal(config.headers.get('X-CSRF-TOKEN'), csrf.token)
        assert.deepEqual(JSON.parse(config.data), request)
        return response(config, chat)
      default: assert.fail(config.url)
    }
  }
  assert.deepEqual(await getAiStatus(), status)
  assert.deepEqual(await getAiProviders(), { providers: [provider] })
  assert.deepEqual(await getAiModels(), { providers: [provider], models: [model] })
  assert.deepEqual(await sendChatMessage(request), chat)

  apiClient.defaults.adapter = async (config) => response(config, { providers: [provider], models: [{ ...model, generation_allowed: 'false' }] })
  await assert.rejects(getAiModels(), { name: 'AiProtocolError' })
  let writes = 0
  apiClient.defaults.adapter = async (config) => {
    if (config.url.endsWith('/csrf')) return response(config, csrf)
    writes++
    const failure = { code: 'model_disallowed', message: 'The model is not enabled for generation.', request_id: identity.request_id }
    throw new AxiosError('Rejected', undefined, config, undefined, response(config, failure, 422))
  }
  await assert.rejects(sendChatMessage(request), { status: 422, details: { code: 'model_disallowed', message: 'The model is not enabled for generation.', request_id: identity.request_id } })
  assert.equal(writes, 1)
})

test('streams through the configured Core URL and aborts on account changes', async (t) => {
  await signIn('streaming')
  const previousBase = apiClient.defaults.baseURL
  apiClient.defaults.baseURL = previousBase + '/api/v1/'
  t.after(() => { apiClient.defaults.baseURL = previousBase })
  apiClient.defaults.adapter = async (config) => {
    assert.equal(apiClient.getUri(config), previousBase + '/api/v1/auth/csrf')
    assert.equal(config.headers.get('Accept'), 'application/json')
    return response(config, csrf)
  }
  let cancelled = false
  const body = new ReadableStream({
    start(source) { source.enqueue(encoder.encode(start)) },
    cancel() { cancelled = true },
  })
  t.mock.method(globalThis, 'fetch', async (url, config) => {
    assert.equal(url, previousBase + '/api/v1/ai/chat/stream')
    assert.equal(config.method, 'POST')
    assert.equal(config.credentials, 'include')
    assert.equal(config.redirect, 'error')
    assert.equal(config.headers.Accept, 'text/event-stream')
    assert.equal(config.headers['X-CSRF-TOKEN'], csrf.token)
    assert.deepEqual(JSON.parse(config.body), request)
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=UTF-8' } })
  })
  const events = []
  const started = Promise.withResolvers()
  const pending = streamChatMessage(request, { onEvent(event) { events.push(event.type); started.resolve() } })
  const rejected = assert.rejects(pending, { name: 'AbortError' })
  await started.promise
  await signIn('replacement')
  await rejected
  assert.equal(cancelled, true)
  assert.equal(body.locked, false)
  assert.deepEqual(events, ['start'])
})

test('handles Fetch HTTP errors and expires only the session that made the request', async (t) => {
  await signIn('old')
  const pendingFetch = Promise.withResolvers()
  const fetchStarted = Promise.withResolvers()
  const fetchMock = t.mock.method(globalThis, 'fetch', () => {
    fetchStarted.resolve()
    return pendingFetch.promise
  })
  const oldRequest = assert.rejects(streamChatMessage(request), { name: 'AbortError' })
  await fetchStarted.promise
  await signIn('new')
  pendingFetch.resolve(new Response(null, { status: 401 }))
  await oldRequest
  assert.equal(useAuth.getState().profile.id, 'new')

  const failure = { code: 'capacity_occupied', message: 'AI generation capacity is occupied.', request_id: identity.request_id }
  fetchMock.mock.mockImplementation(async () => Response.json(failure, { status: 429 }))
  await assert.rejects(streamChatMessage(request), { status: 429, details: failure })
  assert.equal(useAuth.getState().profile.id, 'new')

  fetchMock.mock.mockImplementation(async () => new Response(null, { status: 401 }))
  await assert.rejects(streamChatMessage(request), { status: 401 })
  assert.equal(useAuth.getState().status, 'guest')
  assert.equal(fetchMock.mock.callCount(), 3)
})
