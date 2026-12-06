// Run after npm run build with a dedicated Chrome DevTools session listening on port 9334.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

const model = 'qwen:2b'
const alternate = 'alternate:local'
const restricted = 'r'.repeat(128)
const identity = { request_id: 'a'.repeat(32), provider: 'ollama', model }
const provider = { name: 'ollama', status: 'available' }
const content = '<img src=x onerror=alert(1)>\n' + 'word'.repeat(250) + '\n' + 'Line\n'.repeat(100)
const json = {
  '/auth/me': { id: 'test', email: 'test@example.test', roles: [], permissions: [] },
  '/auth/csrf': { headerName: 'X-CSRF-TOKEN', token: 'mock-token' },
  '/ai/status': { status: 'AVAILABLE', defaultProvider: 'ollama', defaultModel: model },
  '/ai/providers': { providers: [provider] },
  '/ai/models': { providers: [provider], models: [model, restricted, alternate].map(name => ({
    provider: 'ollama', name, installed: true, generation_allowed: name !== restricted,
  })) },
}
let pending
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  if (path === '/api/v1/ai/chat/stream') {
    let body = ''
    for await (const chunk of req) body += chunk
    const request = JSON.parse(body)
    const requested = request.model
    const frame = (event, payload) => res.write(`event: ${event}\ndata: ${JSON.stringify({ ...identity, model: requested, ...payload })}\n\n`)
    pending = {
      model: requested, request,
      start() { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); frame('start', {}); frame('delta', { delta: content }) },
      delta() { frame('delta', { delta: '\n' + content }) },
      finish(reason) {
        frame('done', { status: 'completed', finish_reason: reason, generation_duration_ms: 1, usage: null })
        res.end()
      },
      fail() { frame('error', { status: 'failed', code: 'generation_timeout', message: 'timeout' }); res.end() },
      interrupt() { res.end() },
      get closed() { return res.destroyed },
    }
    return
  }
  if (path.startsWith('/api/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(json[path.slice(7)] ?? {}))
    return
  }
  const asset = path.startsWith('/assets/')
  const body = await readFile(new URL(asset ? '../dist' + path : '../dist/index.html', import.meta.url), asset ? undefined : 'utf8')
  res.writeHead(200, { 'Content-Type': asset ? (path.endsWith('.css') ? 'text/css' : 'text/javascript') : 'text/html' })
  res.end(asset ? body : body.replace('<head>', `<head><script>
    const local = url => new URL(url, location.href).pathname;
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...args) { return open.call(this, method, local(url), ...args) };
    const request = window.fetch;
    window.fetch = (url, ...args) => request(local(url), ...args);
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async text => { if (window.rejectCopy) throw Error(); window.copiedText = text }
    }});
  </script>`))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let ws
try {
  const pages = await (await fetch('http://127.0.0.1:9334/json/list')).json()
  ws = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  let id = 0
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const requestId = ++id
      const timeout = setTimeout(() => {
        ws.removeEventListener('message', receive)
        reject(new Error('DevTools timed out: ' + method))
      }, 5000)
      function receive(event) {
        const reply = JSON.parse(event.data)
        if (reply.id !== requestId) return
        clearTimeout(timeout)
        ws.removeEventListener('message', receive)
        if (reply.error) reject(reply.error)
        else resolve(reply.result)
      }
      ws.addEventListener('message', receive)
      ws.send(JSON.stringify({ id: requestId, method, params }))
    })
  }
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true })
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception.description)
    return result.result.value
  }
  async function until(predicate) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await predicate()) return
      await delay(30)
    }
    throw Error('Timed out waiting for ' + predicate)
  }
  async function click(label) {
    const { x, y } = await evaluate(`(() => { const target = [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent.trim()) === ${JSON.stringify(label)});
      target.scrollIntoView({ block: 'nearest' });
      const rect = target.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`)
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }
  const status = expected => until(() => evaluate(`document.querySelector('.brain-status')?.textContent === ${JSON.stringify(expected)}`))
  const button = label => evaluate(`Boolean(document.querySelector('button[aria-label="${label}"]'))`)
  async function send() {
    pending = undefined
    await click('Write code')
    await click('Send message')
    await until(() => pending)
    assert.equal(await button('Stop generation'), true)
  }
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await call('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/brain` })
  await until(() => evaluate("document.querySelector('#brain-model')?.value === 'qwen:2b'"))
  assert.equal(await evaluate("document.querySelector('#brain-length').value"), '256')
  assert.equal(await evaluate("document.querySelectorAll('#brain-length option:disabled').length"), 2)
  await evaluate("document.querySelector('#brain-length').focus()")
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 })
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 })
  await until(() => evaluate("document.querySelector('#brain-length').value === '128'"))
  assert.match(await evaluate("document.querySelector('.brain-context summary').textContent"), /1,664 estimated/)
  assert.equal(await evaluate("document.querySelector('#brain-model option:nth-child(3)').disabled"), true)
  await evaluate("document.querySelector('#brain-model').focus()")
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 })
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 })
  await until(() => evaluate(`document.querySelector('#brain-model').value === '${alternate}'`))
  await click('Refresh AI availability')
  await until(() => evaluate("!document.querySelector('#brain-model').disabled"))
  assert.equal(await evaluate("document.querySelector('#brain-model').value"), alternate)
  await click('New conversation')
  assert.equal(await evaluate('Boolean(document.querySelector(".brain-confirmation[open]"))'), false)
  await click('Write code')
  await until(() => evaluate("document.querySelector('#brain-prompt').value.length > 0"))
  await click('New conversation')
  await until(() => evaluate('Boolean(document.querySelector(".brain-confirmation[open]"))'))
  await click('Keep conversation')
  await send()
  assert.equal(pending.model, alternate)
  assert.equal(pending.request.options.max_tokens, 128)
  assert.equal(await evaluate("document.querySelector('#brain-length').disabled"), true)
  assert.equal(await evaluate("document.querySelector('#brain-model').disabled"), true)
  await click('Stop generation')
  await status('Generation stopped.')
  assert.equal(await evaluate("document.querySelector('#brain-model').disabled"), false)
  await until(() => pending.closed)
  await click('New conversation')
  await click('Start new')
  await send()
  pending.start()
  await status('Generating response…')
  assert.equal(await button('Stop generation'), true)
  assert.equal(await evaluate(`(() => {
    const transcript = document.querySelector('.brain-transcript')
    return transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 2
  })()`), true)
  await evaluate("document.querySelector('.brain-transcript').scrollTop = 20")
  await delay(70)
  const scrollTop = await evaluate("document.querySelector('.brain-transcript').scrollTop")
  pending.delta()
  await until(() => evaluate("document.querySelector('.brain-message[data-role=assistant] p').textContent.length > " + content.length))
  assert.equal(await evaluate("document.querySelector('.brain-transcript').scrollTop"), scrollTop)
  await click('Stop generation')
  await status('Generation stopped.')
  assert.equal(await evaluate("Boolean(document.querySelector('.brain-message img'))"), false)
  await click('Copy response')
  await until(() => evaluate('window.copiedText !== undefined'))
  assert.equal(await evaluate('window.copiedText'), content + '\n' + content)
  await evaluate('window.rejectCopy = true')
  await click('Copy response')
  await until(() => evaluate("document.querySelector('.brain-message [role=status]').textContent === 'Could not copy response.'"))
  for (const [width, height] of [[1440,900], [1280,720], [1024,768], [768,1024], [390,844], [320,844]]) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    const result = await evaluate(`(() => {
      const visible = selector => {
        const { left, top, right, bottom } = document.querySelector(selector).getBoundingClientRect()
        return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight
      }
      const transcript = document.querySelector('.brain-transcript')
      transcript.scrollTop = 40
      return {
        header: visible('.brain-header'), action: visible('[aria-label="New conversation"]'),
        selector: visible('#brain-model'),
        length: visible('#brain-length'),
        actions: [...document.querySelectorAll('.brain-response-actions button')].every(b => {
          const rect = b.getBoundingClientRect()
          return rect.left >= 0 && rect.right <= innerWidth
        }),
        composer: visible('.brain-composer'), scrolls: transcript.scrollTop > 0,
        overflow: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight,
      }
    })()`)
    assert.deepEqual(result, { header: true, action: true, selector: true, length: true, actions: true, composer: true, scrolls: true, overflow: false }, `${width} x ${height}`)
    console.log(`Layout passed at ${width} x ${height}`)
  }
  await click('Open navigation')
  assert.equal(await evaluate('Boolean(document.querySelector(".mobile-drawer[open]"))'), true)
  await click('Close navigation')
  await call('Emulation.setDeviceMetricsOverride', { width: 320, height: 400, deviceScaleFactor: 1, mobile: false })
  await evaluate("document.querySelector('#brain-prompt').focus()")
  await call('Input.insertText', { text: 'Continue with a new question' })
  await until(() => evaluate("document.querySelector('.brain-context-warning')?.textContent.includes('2 older messages excluded')"))
  await evaluate("document.querySelector('.brain-context summary').click()")
  assert.match(await evaluate("document.querySelector('.brain-context summary').textContent"), /estimated input tokens/)
  assert.match(await evaluate("document.querySelector('.brain-context > div').textContent"), /1 included.*2 excluded/)
  assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true)
  assert.equal(await evaluate(`(() => {
    const input = document.querySelector('#brain-prompt')
    input.scrollIntoView({ block: 'center' })
    const rect = input.getBoundingClientRect()
    return rect.top >= 0 && rect.bottom <= innerHeight
  })()`), true)
  await evaluate("document.querySelector('.brain-context summary').click()")
  console.log('Mobile navigation and short viewport fallback passed')
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false })
  await evaluate('window.scrollTo(0, 0)')
  for (const [complete, expected, action] of [
    [request => request.finish('stop'), 'Response ready.', 'Regenerate'],
    [request => request.finish('length'), 'Response limit reached.', 'Continue response'],
    [request => request.fail(), 'Generation failed.', 'Retry'],
    [request => request.interrupt(), 'Response interrupted.', 'Retry'],
  ]) {
    await click('New conversation')
    await click('Start new')
    await send()
    pending.start()
    await status('Generating response…')
    complete(pending)
    await status(expected)
    assert.equal(await evaluate("document.querySelector('.brain-message[data-role=assistant] p').textContent"), content)
    const original = pending.request.messages.at(-1)
    pending = undefined
    await click(action)
    await until(() => pending)
    assert.deepEqual(pending.request.messages[0], original)
    assert.equal(await evaluate("document.querySelectorAll('.brain-message[data-role=user]').length"), 1)
    if (action === 'Continue response') {
      assert.deepEqual(pending.request.messages.map(({ role }) => role), ['user', 'assistant', 'user'])
      assert.equal(pending.request.messages[1].content, content)
    }
    await click('Stop generation')
    await status('Generation stopped.')
  }
  await click('New conversation')
  await click('Start new')
  await send()
  await click('New conversation')
  assert.match(await evaluate("document.querySelector('.brain-confirmation p').textContent"), /cancels the active request/)
  await click('Start new')
  await until(() => pending.closed)
  await status('Ready for a message.')
  assert.equal(await evaluate("document.querySelector('#brain-length').value"), '128')
  assert.equal(await evaluate("document.querySelector('.brain-transcript').scrollTop"), 0)
  console.log('Lifecycle, scrolling, cancellation, reset, clipboard and plain-text rendering passed')
} finally {
  ws?.close()
  server.closeAllConnections()
  server.close()
}
