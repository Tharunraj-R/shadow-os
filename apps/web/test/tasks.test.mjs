import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import { AxiosError } from 'axios'
import { createServer } from 'vite'

const server = await createServer({
  server: { middlewareMode: true, watch: null, hmr: false, ws: false },
  appType: 'custom',
})
after(() => server.close())
const { useTasks } = await server.ssrLoadModule('/src/stores/tasks.ts')
const { apiClient } = await server.ssrLoadModule('/src/services/apiClient.ts')
const { isTask, readPage, validTitle } = await server.ssrLoadModule('/src/services/taskApi.ts')
assert.equal(apiClient.defaults.withCredentials, true)
const createdAt = new Date().toISOString()
const task = { id: randomUUID(), title: 'Example', completed: false, createdAt, updatedAt: createdAt }
const page = (items) => ({ items, page: 0, size: 20, total: items.length, hasNext: false })
const response = (config, status, data) => ({ config, status, data, headers: {}, statusText: '' })
const fail = (config, status, detail) => {
  throw new AxiosError('Mock response', undefined, config, undefined, response(config, status, { detail }))
}

test('validates task fields, pagination and titles', () => {
  assert.deepEqual(readPage(page([task]), isTask).items, [task])
  assert.throws(() => readPage(page([{ ...task, completed: 'false' }]), isTask), /invalid page/)
  assert.throws(() => readPage({ ...page([]), size: 101 }, isTask), /invalid page/)
  assert.equal(validTitle('a'.repeat(200)), true)
  assert.equal(validTitle('a'.repeat(201)), false)
  assert.equal(validTitle('   '), false)
})

test('loads tasks and activity, authorizes writes, and never falls back after failed writes', async () => {
  apiClient.defaults.adapter = async (config) => response(config, 200,
    page(config.url.endsWith('/tasks') ? [task] : []))
  await useTasks.getState().refresh()
  assert.equal(useTasks.getState().mode, 'postgres')
  assert.deepEqual(useTasks.getState().tasks, [task])

  const csrf = randomUUID()
  apiClient.defaults.adapter = async (config) => {
    if (config.url.endsWith('/csrf')) return response(config, 200, { headerName: 'X-CSRF-TOKEN', token: csrf })
    assert.equal(config.headers.get('Authorization'), undefined)
    assert.equal(config.headers.get('X-CSRF-TOKEN'), csrf)
    assert.equal(config.method, 'patch')
    assert.deepEqual(JSON.parse(config.data), { completed: true })
    fail(config, 503, 'PostgreSQL is unavailable.')
  }
  assert.equal(await useTasks.getState().mutate({ type: 'patch', id: task.id, patch: { completed: true } }), false)
  assert.equal(useTasks.getState().mode, 'unavailable')
  assert.equal(useTasks.getState().error, 'PostgreSQL is unavailable.')
  assert.equal(useTasks.getState().writing, false)
  assert.equal(JSON.stringify(useTasks.getState()).includes(csrf), false)
})

test('keeps the task API unavailable until the user chooses browser storage', async () => {
  apiClient.defaults.adapter = async (config) => fail(config, 503, 'PostgreSQL is not configured.')
  await useTasks.getState().refresh()
  assert.equal(useTasks.getState().mode, 'unavailable')
  useTasks.getState().useBrowser()
  assert.equal(useTasks.getState().mode, 'local')
  useTasks.getState().setQuery({ search: 'test' })
  assert.equal(useTasks.getState().query.search, 'test')
  assert.equal(useTasks.getState().loading, false)
})

test('rejects failed logout and clears only private state on successful logout', async (t) => {
  const storage = new Map()
  let notifyOtherTab
  globalThis.window = {
    BroadcastChannel: class {
      addEventListener(_name, listener) { notifyOtherTab = listener }
      postMessage(message) { assert.equal(message, 'changed') }
    },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  }
  t.after(() => { delete globalThis.window })
  const { useAuth } = await server.ssrLoadModule('/src/stores/auth.ts')
  const { useWorkspace } = await server.ssrLoadModule('/src/stores/workspace.ts')
  const profile = { id: randomUUID(), email: 'session@example.test', roles: ['USER'], permissions: ['TASK_ACCESS'] }
  const csrf = randomUUID()
  let rejectLogout = true
  let logoutRequests = 0
  apiClient.defaults.adapter = async (config) => {
    assert.equal(config.withCredentials, true)
    if (config.url.endsWith('/me')) return response(config, 200, profile)
    if (config.url.endsWith('/csrf')) return response(config, 200, { headerName: 'X-CSRF-TOKEN', token: csrf })
    assert.equal(config.url, '/api/v1/auth/logout')
    assert.equal(config.method, 'post')
    assert.equal(config.headers.get('X-CSRF-TOKEN'), csrf)
    logoutRequests++
    if (rejectLogout) fail(config, 403, 'CSRF token expired.')
    return response(config, 204)
  }
  await useAuth.getState().restore()
  assert.deepEqual(useAuth.getState().profile, profile)
  useTasks.setState({ tasks: [task], activity: [{ message: 'Private activity' }] })
  useWorkspace.setState({ collapsed: true, draft: 'Browser draft' })
  useWorkspace.getState().addTask('Browser task')
  useWorkspace.getState().setPreference('compact', true)
  useWorkspace.getState().setPreference('reduceMotion', true)
  const localSnapshot = storage.get('shadow-os-workspace')
  const persisted = JSON.parse(localSnapshot).state
  assert.deepEqual(Object.keys(persisted).sort(), ['activity', 'collapsed', 'draft', 'preferences', 'tasks'])
  assert.deepEqual(persisted.preferences, { compact: true, reduceMotion: true })
  assert.equal(persisted.draft, 'Browser draft')
  assert.equal(persisted.tasks[0].title, 'Browser task')
  assert.equal(persisted.activity[0].text, 'Created task: Browser task')
  assert.equal(localSnapshot.includes(profile.email), false)
  assert.equal(localSnapshot.includes(task.id), false)
  assert.equal(localSnapshot.includes('Private activity'), false)
  assert.equal(localSnapshot.includes(csrf), false)

  await assert.rejects(useAuth.getState().signOut())
  assert.equal(useAuth.getState().signingOut, false)
  assert.deepEqual(useAuth.getState().profile, profile)
  assert.deepEqual(useTasks.getState().tasks, [task])
  assert.equal(storage.get('shadow-os-workspace'), localSnapshot)

  rejectLogout = false
  await Promise.all([useAuth.getState().signOut(), useAuth.getState().signOut()])
  assert.equal(logoutRequests, 2)
  assert.equal(useAuth.getState().status, 'guest')
  assert.equal(useAuth.getState().profile, null)
  assert.equal(useAuth.getState().signingOut, false)
  assert.deepEqual(useTasks.getState().tasks, [])
  assert.deepEqual(useTasks.getState().activity, [])
  assert.equal(storage.get('shadow-os-workspace'), localSnapshot)
  await useWorkspace.persist.rehydrate()
  for (const key of Object.keys(persisted)) assert.deepEqual(useWorkspace.getState()[key], persisted[key])

  await useAuth.getState().restore()
  useTasks.setState({ tasks: [task] })
  notifyOtherTab({ data: 'changed' })
  assert.equal(useAuth.getState().profile, null)
  assert.deepEqual(useTasks.getState().tasks, [])
  assert.equal(storage.get('shadow-os-workspace'), localSnapshot)
})

test('clears private cache on HTTP 401 and ignores late responses from the previous account', async () => {
  const { useAuth } = await server.ssrLoadModule('/src/stores/auth.ts')
  const { useWorkspace } = await server.ssrLoadModule('/src/stores/workspace.ts')
  const browser = useWorkspace.getState()
  const first = { id: randomUUID(), email: 'first@example.test', roles: [], permissions: [] }
  const second = { ...first, id: randomUUID(), email: 'second@example.test' }
  const secondTask = { ...task, id: randomUUID(), title: 'Second account task' }
  let finishOldRead
  let rejectOldRequest
  apiClient.defaults.adapter = async (config) => {
    switch (config.url) {
      case '/api/v1/auth/me': return response(config, 200, first)
      case '/api/v1/auth/csrf': return response(config, 200, { headerName: 'X-CSRF-TOKEN', token: 'test' })
      case '/api/v1/auth/login': return response(config, 200, second)
      case '/api/v1/tasks': return new Promise((resolve) => { finishOldRead = () => resolve(response(config, 200, page([task]))) })
      case '/api/v1/activity': return response(config, 200, page([]))
      case '/api/v1/security/sessions':
        return new Promise((_resolve, reject) => {
          rejectOldRequest = () => reject(new AxiosError('Expired', undefined, config, undefined, response(config, 401)))
        })
      default: return fail(config, 401, 'Sign in to continue.')
    }
  }
  await useAuth.getState().restore()
  const oldRead = useTasks.getState().refresh()
  const oldRequest = assert.rejects(apiClient.get('/api/v1/security/sessions'))
  useTasks.setState({ tasks: [task], activity: [{ message: 'Private activity' }], query: { search: 'Private search', page: 2 } })
  await assert.rejects(apiClient.get('/api/v1/security/permissions'))
  assert.equal(useAuth.getState().status, 'guest')
  assert.equal(useAuth.getState().profile, null)
  assert.deepEqual(useTasks.getState().tasks, [])
  assert.deepEqual(useTasks.getState().activity, [])
  assert.deepEqual(useTasks.getState().query, { search: '', page: 0 })
  await useAuth.getState().signIn(second.email, 'test password')
  useTasks.setState({ tasks: [secondTask] })
  finishOldRead()
  rejectOldRequest()
  await Promise.all([oldRead, oldRequest])
  assert.deepEqual(useAuth.getState().profile, second)
  assert.deepEqual(useTasks.getState().tasks, [secondTask])
  assert.equal(useWorkspace.getState(), browser)
})

test('imports explicit browser copies with stable source IDs and reports duplicates', async () => {
  const { useWorkspace } = await server.ssrLoadModule('/src/stores/workspace.ts')
  useWorkspace.getState().addTask('Import example')
  const browser = useWorkspace.getState()
  const original = browser.tasks.at(-1)
  const entries = [{ sourceId: original.id, title: original.title, completed: original.done }]
  let imports = 0
  apiClient.defaults.adapter = async (config) => {
    if (config.url.endsWith('/csrf')) return response(config, 200, { headerName: 'X-CSRF-TOKEN', token: 'test' })
    if (config.url.endsWith('/import')) {
      assert.equal(config.headers.get('X-CSRF-TOKEN'), 'test')
      assert.deepEqual(JSON.parse(config.data), { tasks: entries })
      imports++
      return response(config, 200, { imported: imports === 1 ? 1 : 0, skipped: imports === 1 ? 0 : 1 })
    }
    return response(config, 200, page([]))
  }
  await useTasks.getState().refresh()
  assert.equal(imports, 0)
  const operation = { type: 'import', tasks: entries }
  assert.equal(await useTasks.getState().mutate(operation), true)
  assert.match(useTasks.getState().notice, /Imported 1\. Skipped 0/)
  assert.equal(await useTasks.getState().mutate(operation), true)
  assert.match(useTasks.getState().notice, /Imported 0\. Skipped 1/)
  assert.equal(useWorkspace.getState(), browser)
})
