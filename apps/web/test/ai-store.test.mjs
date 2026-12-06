import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { AxiosError } from 'axios'
import { createServer } from 'vite'

const storage = new Map()
let sessionMessage
globalThis.window = {
  BroadcastChannel: class {
    addEventListener(_name, listener) { sessionMessage = listener }
    postMessage() {}
  },
  localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  },
}
const server = await createServer({
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  appType: 'custom',
})
after(async () => {
  delete globalThis.window
  await server.close()
})
const { useAi } = await server.ssrLoadModule('/src/stores/ai.ts')
const { useAuth } = await server.ssrLoadModule('/src/stores/auth.ts')
const { useWorkspace } = await server.ssrLoadModule('/src/stores/workspace.ts')
const { apiClient } = await server.ssrLoadModule('/src/services/apiClient.ts')
const { prepareConversationContext, prepareContinuationContext, estimateMessageTokens, contextCapacity } =
  await server.ssrLoadModule('/src/services/conversation-context.ts')

const ai = useAi.getState
const auth = useAuth.getState
const provider = { name: 'ollama', status: 'available' }
const model = { provider: 'ollama', name: 'mistral:small', installed: true, generation_allowed: true }
const alternate = { ...model, name: 'gemma:2b' }
const restricted = { ...model, name: 'restricted', generation_allowed: false }
const selection = ({ provider, name }) => ({ provider, name })
const status = { status: 'AVAILABLE', defaultProvider: 'ollama', defaultModel: model.name }
const identity = { request_id: 'c'.repeat(32), provider: 'ollama', model: model.name }
const completion = {
  ...identity, status: 'completed', finish_reason: 'stop', generation_duration_ms: 25,
  usage: { prompt_tokens: 4, completion_tokens: 3 },
}
const chat = { ...completion, message: { role: 'assistant', content: '  An answer\n' } }
const csrf = { headerName: 'X-CSRF-TOKEN', token: 'mock-token' }
const response = (config, data, status = 200) => ({ config, status, data, headers: {}, statusText: '' })
const httpError = (config, status, data) => new AxiosError(
  'INTERNAL_SECRET', undefined, config, undefined, response(config, data, status),
)
const frame = (type, data) => 'event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n'
const start = frame('start', identity)
const delta = (text) => frame('delta', { ...identity, delta: text })
const done = frame('done', completion)

function mockApi(overrides = {}) {
  apiClient.defaults.adapter = async (config) => {
    const route = config.url.split('/').at(-1)
    if (overrides[route]) return overrides[route](config)
    switch (route) {
      case 'csrf': return response(config, csrf)
      case 'login': {
        const { email } = JSON.parse(config.data)
        return response(config, { id: email, email, roles: [], permissions: [] })
      }
      case 'logout': return response(config, undefined, 204)
      case 'status': return response(config, status)
      case 'providers': return response(config, { providers: [provider] })
      case 'models': return response(config, { providers: [provider], models: [alternate, model, restricted] })
      case 'chat': return response(config, chat)
      default: assert.fail(config.url)
    }
  }
}

const signIn = (id = 'first') => auth().signIn(id + '@example.test', 'mock-password')
async function prepare() {
  await signIn()
  assert.equal(await ai().refreshDiscovery(), true)
}

function deferredRoute() {
  const entered = Promise.withResolvers()
  const result = Promise.withResolvers()
  return {
    entered: entered.promise,
    resolve: result.resolve,
    reject: result.reject,
    handler(config) { entered.resolve(config); return result.promise },
  }
}

function streamMock(t, opening, close = true) {
  const entered = Promise.withResolvers()
  let source
  let cancelled = false
  const enqueue = (text) => source.enqueue(new TextEncoder().encode(text))
  const body = new ReadableStream({
    start(controller) {
      source = controller
      if (opening) enqueue(opening)
      if (close) source.close()
    },
    cancel() { cancelled = true },
  })
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url, config) => {
    entered.resolve(config)
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
  })
  return { entered: entered.promise, enqueue, cancelled: () => cancelled, calls: () => fetchMock.mock.callCount() }
}

const lengthDone = frame('done', { ...completion, finish_reason: 'length' })
const failed = frame('error', { ...identity, status: 'failed', code: 'generation_timeout', message: 'Timeout' })
const payload = async (stream) => JSON.parse((await stream.entered).body)

async function limitAnswer(t, text = 'Café 🙂\n```ts\nconst n') {
  streamMock(t, start + delta(text) + lengthDone)
  await ai().generateStream('Original prompt')
  assert.equal(ai().messages.at(-1).finishReason, 'length')
}

test('Normal and Short explicitly reserve and send the selected budget for both transports', async (t) => {
  await prepare()
  assert.equal(ai().responseBudget, 256)
  const requests = []
  mockApi({ chat: (config) => { requests.push(JSON.parse(config.data)); return response(config, chat) } })
  for (const budget of [256, 128]) {
    assert.equal(ai().selectResponseBudget(budget), true)
    await ai().generateJson('JSON prompt')
    assert.equal(requests.at(-1).options.max_tokens, budget)
    const stream = streamMock(t, start + delta('A reply'), false)
    const run = ai().generateStream('Stream prompt')
    assert.equal((await payload(stream)).options.max_tokens, budget)
    assert.equal(ai().selectResponseBudget(budget === 128 ? 256 : 128), false)
    stream.enqueue(done)
    await run
    assert.equal(ai().lastCompletion.outputBudget, budget)
  }
  ai().clearConversation()
  assert.equal(ai().responseBudget, 128)
  assert.equal(ai().lastCompletion, null)
  assert.deepEqual(ai().selectedModel, selection(model))
  await signIn('replacement')
  assert.equal(ai().responseBudget, 256)
})

test('rejects Long, Extended and invalid budgets and recalculates input capacity', async () => {
  await prepare()
  for (const [tokens, budget] of [[128, 1664], [256, 1536], [512, 1280], [1024, 768]]) {
    assert.equal(contextCapacity({ max_tokens: tokens }).inputBudget, budget)
  }
  for (const tokens of [512, 1024, -1, 129, NaN]) assert.equal(ai().selectResponseBudget(tokens), false)
  mockApi({ chat: () => assert.fail('Unsupported output dispatched') })
  assert.equal((await ai().generateJson('Prompt', { max_tokens: 512 })).error.kind, 'invalid_request')
  assert.equal((await ai().generateStream('Prompt', { max_tokens: 1024 })).error.kind, 'invalid_request')
  const prompt = '!'.repeat(1550)
  assert.equal(prepareConversationContext([], prompt, { options: { max_tokens: ai().responseBudget } }).error, 'context_budget')
  ai().selectResponseBudget(128)
  assert.equal(prepareConversationContext([], prompt, { options: { max_tokens: ai().responseBudget } }).stats.inputBudget, 1664)
})

test('explicit Retry replays failed and interrupted turns and retains old content on failure', async (t) => {
  await prepare()
  for (const terminal of [failed, '']) {
    ai().clearConversation()
    const originalRequest = streamMock(t, start + delta('recoverable') + terminal)
    const result = await ai().generateStream('Original prompt')
    assert.equal(result.error.kind, terminal ? 'timeout' : 'interrupted')
    assert.equal((await payload(originalRequest)).messages.at(-1).content, 'Original prompt')
    ai().selectResponseBudget(128)
    const broken = streamMock(t, start + delta('bad replacement') + failed)
    await ai().respondAgain('retry')
    assert.equal((await payload(broken)).options.max_tokens, 128)
    assert.equal(ai().messages.at(-1).content, 'recoverable')
    const retry = streamMock(t, start + delta('replacement') + done)
    assert.equal((await ai().respondAgain('retry')).status, 'completed')
    assert.deepEqual((await payload(retry)).messages, [{ role: 'user', content: 'Original prompt' }])
    assert.equal(ai().messages.length, 2)
    assert.equal(ai().messages.at(-1).content, 'replacement')
  }
})

test('Regenerate sends the latest prompt with prior complete turns and restores the answer on early failure', async (t) => {
  await prepare()
  await ai().generateJson('Earlier')
  await ai().generateJson('Latest')
  const original = ai().messages
  streamMock(t, start + failed)
  assert.equal((await ai().respondAgain('regenerate')).status, 'failed')
  assert.equal(ai().messages, original)
  const pending = streamMock(t, start, false)
  const run = ai().respondAgain('regenerate')
  assert.deepEqual((await payload(pending)).messages, original.slice(0, -1).map(({ role, content }) => ({ role, content })))
  assert.equal(ai().messages, original)
  assert.equal((await ai().respondAgain('regenerate')).reason, 'busy')
  ai().cancelGeneration()
  assert.equal((await run).status, 'cancelled')
  assert.equal(ai().messages, original)
  const replacement = streamMock(t, start + delta('New answer') + done)
  await ai().respondAgain('regenerate')
  assert.equal((await payload(replacement)).messages.at(-1).content, 'Latest')
  assert.deepEqual(ai().messages.slice(0, -1), original.slice(0, -1))
  assert.equal(ai().messages.at(-1).content, 'New answer')
})

test('explicit Continue preserves chronology, Unicode, code, whitespace and per-request usage across segments', async (t) => {
  await prepare()
  await ai().generateJson('Earlier')
  await limitAnswer(t)
  const initial = ai().messages
  const segment = ' = 1\n```\n日本語 🙂'
  const continuation = streamMock(t, start + delta(segment) + lengthDone)
  const run = ai().respondAgain('continue')
  assert.equal((await ai().respondAgain('continue')).reason, 'busy')
  await run
  const request = await payload(continuation)
  assert.deepEqual(request.messages.map(({ role }) => role), ['user', 'assistant', 'user', 'assistant', 'user'])
  assert.deepEqual(request.messages.slice(0, -1), initial.map(({ role, content }) => ({ role, content })))
  assert.match(request.messages.at(-1).content, /^Continue your previous answer/)
  const combined = initial.at(-1).content + segment
  assert.equal(ai().messages.at(-1).content, combined)
  assert.equal(ai().messages.at(-1).continuationBoundary, initial.at(-1).content.length)
  assert.equal(ai().messages.length, initial.length)
  assert.equal(ai().lastCompletion.metadata.finish_reason, 'length')
  assert.deepEqual(ai().lastCompletion.metadata.usage, completion.usage)
  const next = streamMock(t, start + delta('\nLast line') + frame('done', { ...completion, usage: null }))
  await ai().respondAgain('continue')
  assert.equal((await payload(next)).messages.at(-2).content, combined)
  assert.equal(ai().messages.at(-1).content, combined + '\nLast line')
  assert.equal(ai().messages.at(-1).status, 'completed')
  assert.equal(ai().lastCompletion.metadata.usage, null)
})

test('Continue omits older turns first and rejects an oversized required suffix without sending', async (t) => {
  const older = [{ role: 'user', content: 'Earlier' }, { role: 'assistant', status: 'completed', content: '!'.repeat(1500) }]
  const prepared = prepareContinuationContext(older, 'Prompt', 'Partial', {})
  assert.equal(prepared.stats.excludedMessages, 2)
  assert.equal(prepared.request.messages.length, 3)
  assert.equal(prepareContinuationContext([], 'Prompt', '!'.repeat(1536), {}).error, 'context_budget')
  await prepare()
  await limitAnswer(t, 'a'.repeat(4097))
  t.mock.method(globalThis, 'fetch', async () => assert.fail('Oversized continuation dispatched'))
  assert.equal((await ai().respondAgain('continue')).error.kind, 'continuation_limit')
  assert.equal(ai().messages.at(-1).content.length, 4097)
})

test('failure or Stop during Continue keeps accumulated content', async (t) => {
  await prepare()
  await limitAnswer(t, 'First')
  streamMock(t, start + delta('\nPartial') + failed)
  await ai().respondAgain('continue')
  assert.equal(ai().messages.at(-1).content, 'First\nPartial')
  await limitAnswer(t, 'Second')
  const stream = streamMock(t, start + delta('\nMore'), false)
  const run = ai().respondAgain('continue')
  await stream.entered
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(ai().cancelGeneration(), true)
  assert.equal((await run).status, 'cancelled')
  assert.equal(stream.cancelled(), true)
  assert.equal(ai().messages.at(-1).content, 'Second\nMore')
  assert.equal(ai().messages.at(-1).status, 'cancelled')
})

test('Retry expires the session on 401 and cannot replay a CSRF rejection', async (t) => {
  await prepare()
  streamMock(t, start + failed)
  await ai().generateStream('Prompt')
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }))
  assert.equal((await ai().respondAgain('retry')).error.kind, 'forbidden')
  const blocked = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }))
  assert.equal((await ai().respondAgain('retry')).error.kind, 'invalid_request')
  assert.equal(blocked.mock.callCount(), 0)
  streamMock(t, start + failed)
  await ai().generateStream('Another prompt')
  ai().selectResponseBudget(128)
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }))
  assert.equal((await ai().respondAgain('retry')).status, 'discarded')
  assertCleared()
  assert.equal(ai().responseBudget, 256)
})

test('logout, account replacement and new conversation discard pending response operations', async (t) => {
  for (const [action, reset] of [
    ['continue', () => auth().signOut()],
    ['regenerate', () => signIn('different')],
    ['regenerate', () => ai().clearConversation()],
  ]) {
    await prepare()
    await limitAnswer(t, 'Partial answer')
    ai().selectResponseBudget(128)
    const stream = streamMock(t, start, false)
    const run = ai().respondAgain(action)
    await stream.entered
    await reset()
    assert.equal((await run).status, 'discarded')
    assert.equal(stream.cancelled(), true)
    assert.deepEqual(ai().messages, [])
    assert.equal(ai().lastCompletion, null)
    assert.equal(ai().generation.status, 'idle')
  }
  assert.equal(ai().responseBudget, 128)
})

test('terminal events do not dispatch automatic recovery and model policy is checked again', async (t) => {
  await prepare()
  for (const terminal of [failed, lengthDone]) {
    const stream = streamMock(t, start + delta('Some text') + terminal)
    await ai().generateStream('Prompt')
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(stream.calls(), 1)
  }
  mockApi({
    models: (config) => response(config, { providers: [provider], models: [restricted] }),
  })
  await ai().refreshDiscovery()
  assert.equal(ai().selectModel(restricted), false)
  const never = t.mock.method(globalThis, 'fetch', async () => assert.fail('Restricted operation dispatched'))
  assert.equal((await ai().respondAgain('continue')).error.kind, 'model_unavailable')
  assert.equal(never.mock.callCount(), 0)
})

function assertCleared() {
  assert.equal(ai().generation.status, 'idle')
  assert.deepEqual(ai().messages, [])
  assert.deepEqual(ai().fragments, [])
  assert.equal(ai().lastReportedUsage, null)
  assert.equal(ai().engineStatus, null)
  assert.equal(ai().selectedModel, null)
  assert.equal(ai().defaultModel, null)
  assert.equal(ai().discoveryLoading, false)
  assert.equal(ai().discoveryError, null)
  assert.deepEqual(ai().models, [])
  assert.deepEqual(ai().providers, [])
}

beforeEach(() => {
  ai().reset()
  mockApi()
})

test('starts with empty AI state', assertCleared)

test('discovers engine, providers and installed models', async () => {
  await prepare()
  assert.equal(ai().engineStatus, 'AVAILABLE')
  assert.deepEqual(ai().providers, [provider])
  assert.deepEqual(ai().models, [alternate, model, restricted])
  assert.equal(ai().discoveryLoading, false)
})

test('prefers the eligible server default over the first listed model', async () => {
  await prepare()
  assert.deepEqual(ai().defaultModel, selection(model))
  assert.deepEqual(ai().selectedModel, selection(model))
})

test('rejects restricted and uninstalled models', async () => {
  await prepare()
  assert.equal(ai().selectModel(restricted), false)
  assert.equal(ai().selectModel({ ...model, name: 'missing' }), false)
  assert.deepEqual(ai().selectedModel, selection(model))
})

test('disables generation without an eligible model', async () => {
  await signIn()
  mockApi({
    models: (config) => response(config, { providers: [provider], models: [restricted] }),
    chat: () => assert.fail('Ineligible generation was dispatched'),
  })
  await ai().refreshDiscovery()
  assert.equal(ai().selectedModel, null)
  assert.equal((await ai().generateJson('Hello')).error.kind, 'model_unavailable')
  assert.deepEqual(ai().messages, [])
})

test('preserves eligible selections and falls back when they are removed', async () => {
  await prepare()
  assert.equal(ai().selectModel(alternate), true)
  await ai().refreshDiscovery()
  assert.deepEqual(ai().selectedModel, selection(alternate))
  mockApi({ models: (config) => response(config, { providers: [provider], models: [model] }) })
  await ai().loadModels()
  assert.deepEqual(ai().selectedModel, selection(model))
  ai().resetDiscovery()
  await ai().loadStatus()
  assert.deepEqual(ai().defaultModel, selection(model))
  assert.equal(ai().selectedModel, null)
})

test('switches the model for the next turn and keeps the existing conversation', async () => {
  await prepare()
  await ai().generateJson('First')
  const history = ai().messages
  let request
  mockApi({ chat: (config) => {
    request = JSON.parse(config.data)
    return response(config, { ...chat, model: alternate.name })
  } })
  assert.equal(ai().selectModel(alternate), true)
  assert.equal(ai().messages, history)
  assert.equal(ai().generation.metadata.model, model.name)
  assert.equal((await ai().generateJson('Second')).status, 'completed')
  assert.equal(request.model, alternate.name)
  assert.deepEqual(request.messages, [
    { role: 'user', content: 'First' }, chat.message, { role: 'user', content: 'Second' },
  ])
  ai().clearConversation()
  assert.deepEqual(ai().selectedModel, selection(alternate))
})

test('blocks generation during refresh and drops a catalog with malformed eligibility', async () => {
  await prepare()
  const route = deferredRoute()
  mockApi({ models: route.handler, chat: () => assert.fail('Generation was dispatched') })
  const refresh = ai().refreshDiscovery()
  const config = await route.entered
  assert.equal(ai().selectModel(alternate), false)
  assert.deepEqual(await ai().generateJson('During refresh'), { status: 'rejected', reason: 'busy' })
  route.resolve(response(config, {
    providers: [provider], models: [{ ...model, generation_allowed: 'true' }],
  }))
  assert.equal(await refresh, false)
  assert.equal(ai().discoveryError.kind, 'invalid_response')
  assert.equal(ai().selectedModel, null)
  assert.equal((await ai().generateJson('After refresh')).error.kind, 'model_unavailable')
})

test('generates JSON and includes complete conversation context on a second turn', async () => {
  await prepare()
  const bodies = []
  mockApi({ chat: (config) => {
    bodies.push(JSON.parse(config.data))
    return response(config, chat)
  } })
  assert.equal((await ai().generateJson(' First ')).status, 'completed')
  assert.deepEqual(ai().messages, [
    { role: 'user', content: ' First ' }, { ...chat.message, status: 'completed', finishReason: 'stop' },
  ])
  assert.equal((await ai().generateJson('Second', { max_tokens: 50 })).status, 'completed')
  assert.deepEqual(bodies[1], {
    provider: 'ollama', model: model.name, options: { max_tokens: 50 },
    messages: [{ role: 'user', content: ' First ' }, chat.message, { role: 'user', content: 'Second' }],
  })
})

test('generates SSE and preserves whitespace across fragments', async (t) => {
  await prepare()
  streamMock(t, start + delta(' first ') + delta('\n second ') + done)
  const states = []
  const unsubscribe = useAi.subscribe(({ generation }) => states.push(generation))
  t.after(unsubscribe)
  assert.equal((await ai().generateStream('Prompt')).status, 'completed')
  assert.equal(states[0].status, 'loading')
  assert.deepEqual(states[1].request, identity)
  assert.deepEqual(ai().fragments, [' first ', '\n second '])
  assert.equal(ai().messages.at(-1).content, ' first \n second ')
  assert.deepEqual(ai().generation.metadata, completion)
})

test('records length-limited completion and usage with an incomplete assistant message', async () => {
  await prepare()
  mockApi({ chat: (config) => response(config, { ...chat, finish_reason: 'length' }) })
  assert.equal((await ai().generateJson('Prompt')).status, 'completed')
  assert.equal(ai().generation.metadata.finish_reason, 'length')
  assert.deepEqual(ai().generation.metadata.usage, completion.usage)
  assert.equal(ai().messages.at(-1).status, 'incomplete')
  assert.equal(ai().messages.at(-1).finishReason, 'length')
})

test('fails on a terminal SSE error while retaining partial text', async (t) => {
  await prepare()
  streamMock(t, start + delta(' partial ') + frame('error', {
    ...identity, status: 'failed', code: 'generation_timeout', message: 'INTERNAL_SECRET',
  }))
  const result = await ai().generateStream('Prompt')
  assert.equal(result.error.kind, 'timeout')
  assert.equal(ai().generation.status, 'failed')
  assert.deepEqual(ai().messages.at(-1), { role: 'assistant', content: ' partial ', status: 'incomplete', errorKind: 'timeout' })
  assert.doesNotMatch(JSON.stringify(ai()), /INTERNAL_SECRET/)
})

test('cancels a streaming request with its partial message intact', async (t) => {
  await prepare()
  const stream = streamMock(t, start + delta(' partial '), false)
  const fragment = Promise.withResolvers()
  const unsubscribe = useAi.subscribe((state) => { if (state.fragments.length) fragment.resolve() })
  t.after(unsubscribe)
  const pending = ai().generateStream('Prompt')
  await fragment.promise
  assert.equal(ai().cancelGeneration(), true)
  assert.equal((await pending).status, 'cancelled')
  assert.equal(stream.cancelled(), true)
  assert.equal(ai().generation.error.kind, 'cancelled')
  assert.deepEqual(ai().messages.at(-1), { role: 'assistant', status: 'cancelled', content: ' partial ' })
})

test('prevents concurrent generations without replacing active state', async () => {
  await prepare()
  const route = deferredRoute()
  mockApi({ chat: route.handler })
  const pending = ai().generateJson('Original')
  const config = await route.entered
  const active = ai().generation
  assert.deepEqual(await ai().generateStream('Second'), { status: 'rejected', reason: 'busy' })
  assert.equal(ai().selectModel(alternate), false)
  assert.equal(await ai().refreshDiscovery(), false)
  assert.deepEqual(ai().selectedModel, selection(model))
  assert.equal(ai().generation, active)
  route.resolve(response(config, chat))
  await pending
  assert.equal(ai().selectModel(alternate), true)
})

test('rejects late stream fragments and late errors after cancellation and a newer generation', async (t) => {
  await prepare()
  const fetch = deferredRoute()
  t.mock.method(globalThis, 'fetch', fetch.handler)
  const pending = ai().generateStream('Old stream')
  await fetch.entered
  ai().cancelGeneration()
  const route = deferredRoute()
  mockApi({ chat: route.handler })
  const oldJson = ai().generateJson('Old JSON')
  const config = await route.entered
  ai().cancelGeneration()
  mockApi()
  await ai().generateJson('New')
  const latest = ai().generation
  fetch.resolve(new Response(start + delta('late text') + done, {
    headers: { 'Content-Type': 'text/event-stream' },
  }))
  route.reject(httpError(config, 503))
  await Promise.all([pending, oldJson])
  assert.equal(ai().generation, latest)
  assert.deepEqual(ai().fragments, [chat.message.content])
})

test('successful logout cancels generation and clears all AI state', async () => {
  await prepare()
  const route = deferredRoute()
  mockApi({ chat: route.handler })
  const pending = ai().generateJson('Private prompt')
  const config = await route.entered
  await auth().signOut()
  assert.equal(config.signal.aborted, true)
  assertCleared()
  route.resolve(response(config, chat))
  assert.equal((await pending).status, 'discarded')
  assertCleared()
})

test('successful logout cancels model discovery', async () => {
  await prepare()
  const route = deferredRoute()
  mockApi({ models: route.handler })
  const pending = ai().refreshDiscovery()
  const config = await route.entered
  await auth().signOut()
  assert.equal(config.signal.aborted, true)
  route.resolve(response(config, { providers: [provider], models: [model] }))
  assert.equal(await pending, false)
  assertCleared()
})

test('account replacement discards pending generation and protects the replacement session from a late 401', async () => {
  await prepare()
  const route = deferredRoute()
  mockApi({ chat: route.handler })
  const pending = ai().generateJson('Previous account')
  const config = await route.entered
  await signIn('replacement')
  assertCleared()
  mockApi()
  await ai().refreshDiscovery()
  await ai().generateJson('Replacement account')
  const latest = ai()
  route.reject(httpError(config, 401))
  await pending
  assert.equal(auth().profile.id, 'replacement@example.test')
  assert.equal(ai(), latest)
})

test('authenticated HTTP 401 expires the session and clears AI state', async () => {
  await prepare()
  await ai().generateJson('Private prompt')
  mockApi({ chat: (config) => { throw httpError(config, 401) } })
  assert.equal((await ai().generateJson('Expired')).status, 'discarded')
  assert.equal(auth().status, 'guest')
  assertCleared()
})

test('cross-tab session invalidation clears discovery and conversation', async () => {
  await prepare()
  await ai().generateJson('Private prompt')
  sessionMessage({ data: 'changed' })
  assert.equal(auth().status, 'guest')
  assertCleared()
})

test('failed logout preserves session, selection and conversation', async () => {
  await prepare()
  await ai().generateJson('Private prompt')
  mockApi({ logout: (config) => { throw httpError(config, 403) } })
  const snapshot = ai()
  await assert.rejects(auth().signOut())
  assert.equal(auth().status, 'authenticated')
  assert.equal(ai(), snapshot)
})

test('logout preserves browser-only tasks, activity, preferences and drafts', async () => {
  await prepare()
  useWorkspace.getState().addTask('Browser task')
  useWorkspace.getState().setPreference('compact', true)
  useWorkspace.getState().setDraft('Browser draft')
  const workspace = useWorkspace.getState()
  const persisted = storage.get('shadow-os-workspace')
  await ai().generateJson('Private prompt')
  await auth().signOut()
  assert.equal(useWorkspace.getState(), workspace)
  assert.equal(storage.get('shadow-os-workspace'), persisted)
  assertCleared()
})

test('clearing the conversation cancels generation and retains discovery', async () => {
  await prepare()
  const route = deferredRoute()
  mockApi({ chat: route.handler })
  const pending = ai().generateJson('Clear me')
  const config = await route.entered
  ai().clearConversation()
  assert.equal(config.signal.aborted, true)
  route.resolve(response(config, chat))
  await pending
  assert.equal(ai().generation.status, 'idle')
  assert.deepEqual(ai().messages, [])
  assert.deepEqual(ai().fragments, [])
  assert.deepEqual(ai().selectedModel, selection(model))
})

test('never persists AI state alongside browser workspace data', async () => {
  await prepare()
  const before = [...storage]
  await ai().generateJson('Only in memory')
  assert.equal(useAi.persist, undefined)
  assert.deepEqual([...storage], before)
  assert.equal(ai().messages[0].content, 'Only in memory')
})

test('maps recognized errors and suppresses arbitrary error text', async () => {
  await prepare()
  const failures = [
    [403, undefined, 'forbidden'], [422, 'invalid_request', 'invalid_request'],
    [422, 'model_not_installed', 'model_unavailable'], [422, 'model_disallowed', 'restricted_model'],
    [403, 'provider_disabled', 'provider_disabled'], [413, 'request_too_large', 'request_too_large'],
    [429, 'capacity_occupied', 'capacity'], [503, 'ai_unavailable', 'unavailable'],
    [504, 'generation_timeout', 'timeout'], [502, 'invalid_upstream_response', 'invalid_response'],
    [502, 'generation_interrupted', 'interrupted'], [500, '__proto__', 'unknown'],
  ]
  for (const [status, code, kind] of failures) {
    mockApi({ chat: (config) => { throw httpError(config, status, code
      ? { code, message: 'INTERNAL_SECRET', request_id: identity.request_id }
      : { type: 'about:blank', title: 'secret', status, detail: 'INTERNAL_SECRET' }) } })
    assert.equal((await ai().generateJson('Prompt')).error.kind, kind)
    assert.doesNotMatch(JSON.stringify(ai()), /INTERNAL_SECRET/)
  }
  mockApi({ chat: (config) => { throw new AxiosError('INTERNAL_SECRET', 'ERR_NETWORK', config) } })
  assert.equal((await ai().generateJson('Prompt')).error.kind, 'network')
  mockApi({ chat: (config) => { throw new AxiosError('INTERNAL_SECRET', 'ECONNABORTED', config) } })
  assert.equal((await ai().generateJson('Prompt')).error.kind, 'timeout')
  mockApi({ chat: (config) => response(config, { message: 'INTERNAL_SECRET' }) })
  assert.equal((await ai().generateJson('Prompt')).error.kind, 'invalid_response')
  await auth().signOut()
  assert.equal((await ai().generateJson('Prompt')).error.kind, 'authentication')
})

test('reports a stream ending before its terminal event as interrupted', async (t) => {
  await prepare()
  streamMock(t, start + delta('partial'))
  assert.equal((await ai().generateStream('Prompt')).error.kind, 'interrupted')
})

test('rejects invalid or oversized drafts and trims older complete turns for JSON and SSE', async (t) => {
  await prepare()
  const bodies = []
  mockApi({ chat: (config) => {
    bodies.push(JSON.parse(config.data))
    return response(config, chat)
  } })
  assert.equal((await ai().generateJson('x'.repeat(4097))).error.kind, 'request_too_large')
  assert.equal((await ai().generateJson('\ud800')).error.kind, 'invalid_request')
  assert.equal((await ai().generateJson('\u0085\u001c')).error.kind, 'invalid_request')
  assert.equal((await ai().generateJson('😀'.repeat(4096))).error.kind, 'context_budget')
  assert.equal((await ai().generateStream('\x01'.repeat(4096))).error.kind, 'context_budget')
  assert.deepEqual(ai().messages, [])
  assert.equal(bodies.length, 0)
  for (let turn = 0; turn < 16; turn++) {
    assert.equal((await ai().generateJson(`Turn ${turn}`)).status, 'completed')
  }
  const history = ai().messages
  const stream = streamMock(t, start + delta(chat.message.content) + done)
  assert.equal((await ai().generateStream('Next')).status, 'completed')
  const streamed = JSON.parse((await stream.entered).body)
  assert.equal(streamed.messages.length, 31)
  assert.equal(streamed.messages[0].content, 'Turn 1')
  assert.deepEqual(streamed.messages.at(-1), { role: 'user', content: 'Next' })
  assert.deepEqual(ai().messages.slice(0, history.length), history)
  useAi.setState({ messages: history })
  assert.equal((await ai().generateJson('Next')).status, 'completed')
  assert.deepEqual(bodies.at(-1), streamed)
})

test('keeps the newest budget-fitting pairs and accounts for both configured reserves', () => {
  const user = content => Object.freeze({ role: 'user', content })
  const assistant = (content, status = 'completed', finishReason = 'stop') =>
    Object.freeze({ role: 'assistant', content, status, finishReason })
  const history = Object.freeze([
    user('Older short turn'), assistant('Older answer'),
    user('Large turn'), assistant('😀'.repeat(90)),
    user('Cancelled question'), assistant('Partial', 'cancelled'),
    user('Failed question'), assistant('Interrupted', 'incomplete'),
    user('Length-limited question'), assistant('Limited', 'completed', 'length'),
    user('Recent question'), assistant('Recent answer'),
    assistant('Orphan', 'completed'),
    user('Unanswered question'),
  ])
  const prompt = 'தமிழ் 😀\nconst x = 1;'
  const options = { context_window: 512, max_tokens: 64 }
  const { request, stats } = prepareConversationContext(history, prompt, { options })
  assert.deepEqual(request.messages, [
    { role: 'user', content: 'Recent question' },
    { role: 'assistant', content: 'Recent answer' },
    { role: 'user', content: prompt },
  ])
  assert.equal(stats.contextWindow, 512)
  assert.equal(stats.inputBudget, 192)
  assert.equal(stats.reservedOutputTokens, 64)
  assert.equal(stats.visibleMessages, history.length)
  assert.equal(stats.includedMessages, 3)
  assert.equal(stats.excludedMessages, history.length - 2)
  assert.equal(stats.estimatedInputTokens, request.messages.reduce((sum, { content }) => sum + estimateMessageTokens(content), 0))
  assert.ok(estimateMessageTokens('தமிழ் 😀') > estimateMessageTokens('English text'))
  assert.ok(estimateMessageTokens('a+b=c!') > estimateMessageTokens('abcdef'))
  assert.equal(prepareConversationContext(history, prompt, { options: { ...options, max_tokens: 255 } }).error, 'context_budget')
})

test('last measured usage survives later requests without token counts until reset', async () => {
  await prepare()
  await ai().generateJson('Measured')
  assert.deepEqual(ai().lastReportedUsage, completion)
  mockApi({ chat: config => response(config, { ...chat, usage: null }) })
  await ai().generateJson('Unmeasured')
  assert.deepEqual(ai().lastReportedUsage, completion)
  ai().clearConversation()
  assert.equal(ai().lastReportedUsage, null)
})

test('the newest overlapping refresh wins even after the older refresh fails late', async () => {
  await signIn()
  const route = deferredRoute()
  mockApi({ models: route.handler })
  const old = ai().refreshDiscovery()
  const config = await route.entered
  assert.equal(ai().discoveryLoading, true)
  mockApi({ models: (next) => response(next, { providers: [provider], models: [alternate] }) })
  assert.equal(await ai().refreshDiscovery(), true)
  assert.equal(config.signal.aborted, true)
  route.reject(httpError(config, 503))
  assert.equal(await old, false)
  assert.deepEqual(ai().selectedModel, selection(alternate))
  assert.equal(ai().discoveryError, null)
  assert.equal(ai().discoveryLoading, false)
})
