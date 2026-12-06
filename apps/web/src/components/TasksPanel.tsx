import { useEffect, useState } from 'react'
import { ListTodo } from 'lucide-react'
import { Panel } from './Panel'
import { useTasks } from '../stores/tasks'
import { useWorkspace } from '../stores/workspace'
import { validTitle } from '../services/taskApi'
import { TaskImport } from './TaskImport'

const storageLabels = {
  checking: 'Checking storage…',
  postgres: 'PostgreSQL connected',
  local: 'Local browser storage',
  unavailable: 'Database unavailable',
}

export function TasksPanel({ browserOnly = false }: { browserOnly?: boolean }) {
  const { mode: serverMode, tasks, query, hasNext, loading: serverLoading, writing: serverWriting, error, notice, refresh, setQuery, mutate, useBrowser } = useTasks()
  const local = useWorkspace()
  const [accountTitle, setAccountTitle] = useState('')
  const [browserTitle, setBrowserTitle] = useState('')
  const mode = browserOnly ? 'local' : serverMode
  const browserMode = mode === 'local'
  const title = browserMode ? browserTitle : accountTitle
  const setTitle = browserMode ? setBrowserTitle : setAccountTitle
  const loading = !browserOnly && serverLoading
  const writing = !browserOnly && serverWriting
  const [editing, setEditing] = useState<{ id: string; title: string }>()
  const [accountSearch, setAccountSearch] = useState(query.search)
  const [browserSearch, setBrowserSearch] = useState('')
  const [browserCompleted, setBrowserCompleted] = useState<boolean>()
  const [preview, setPreview] = useState(false)

  useEffect(() => { if (!browserOnly) void refresh() }, [browserOnly, refresh])
  useEffect(() => {
    if (browserMode || accountSearch === query.search) return
    const timer = window.setTimeout(() => setQuery({ search: accountSearch }), 250)
    return () => window.clearTimeout(timer)
  }, [accountSearch, query.search, setQuery, browserMode])

  const search = browserMode ? browserSearch : accountSearch
  const completed = browserMode ? browserCompleted : query.completed
  const canWrite = !writing && !loading && (browserMode || mode === 'postgres')
  const canFilter = mode === 'postgres' || browserMode
  const localMatches = local.tasks.filter((task) => task.title.toLowerCase().includes(browserSearch.trim().toLowerCase())
    && (browserCompleted === undefined || task.done === browserCompleted))
  const shown = browserMode ? localMatches.map((task) => ({ ...task, completed: task.done })) : tasks

  return <Panel title="Tasks" icon={ListTodo} id="tasks" action={<span role="status" className="tag">{storageLabels[mode]}</span>}>
    <div className="flex flex-wrap items-center gap-2">
      {!browserOnly && <button type="button" className="secondary-button" disabled={loading || writing} onClick={() => void refresh()}>Refresh tasks and activity</button>}
      {mode === 'unavailable' && <button type="button" className="secondary-button" disabled={loading || writing} onClick={useBrowser}>Use browser storage</button>}
      {mode === 'postgres' && local.tasks.length > 0 && <button type="button" className="secondary-button" disabled={writing} onClick={() => setPreview(!preview)}>
        {preview ? 'Close import preview' : 'Preview browser task import'}
      </button>}
    </div>
    {mode === 'postgres' && preview && <TaskImport tasks={local.tasks} disabled={!canWrite} onImport={(entries) => mutate({ type: 'import', tasks: entries })} />}
    {!browserOnly && notice && <p role="status" className="my-2 text-sm text-cyan-200">{notice}</p>}
    {!browserOnly && error && <p role="alert" className="my-2 text-sm text-red-200">{error}</p>}
    {canFilter && <>
      <div className="task-form">
        <input aria-label="Search tasks" value={search} maxLength={200} onChange={(event) => {
          if (browserMode) setBrowserSearch(event.target.value)
          else setAccountSearch(event.target.value)
        }} placeholder="Search tasks…" />
        <select aria-label="Completion status" className="secondary-button bg-slate-900" value={completed === undefined ? 'all' : String(completed)}
          onChange={(event) => {
            const value = event.target.value === 'all' ? undefined : event.target.value === 'true'
            if (browserMode) setBrowserCompleted(value)
            else setQuery({ completed: value })
          }}>
          <option value="all">All tasks</option>
          <option value="false">Open</option>
          <option value="true">Completed</option>
        </select>
      </div>
      <form className="task-form" onSubmit={async (event) => {
        event.preventDefault()
        if (!canWrite || !validTitle(title)) return
        if (browserMode) {
          local.addTask(title)
          setTitle('')
        } else if (await mutate({ type: 'create', title: title.trim() })) {
          setTitle('')
        }
      }}>
        <input aria-label="New task title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} placeholder="Add a task…" required />
        <button className="primary-button" disabled={!canWrite || !validTitle(title)}>Add task</button>
      </form>
    </>}
    <div aria-busy={loading || writing}>
      {loading && <p role="status" className="empty-state">Loading tasks…</p>}
      {writing && <p role="status" className="text-sm text-muted">Saving…</p>}
      {!loading && canFilter && shown.length === 0 && <p className="empty-state">No matching tasks.</p>}
      {canFilter && shown.length > 0 && <ul className="entry-list">{shown.map((task) => <li key={task.id}>
        {editing?.id === task.id ? <form className="task-form" onSubmit={async (event) => {
          event.preventDefault()
          if (!canWrite || !validTitle(editing.title)) return
          if (browserMode) {
            local.editTask(task.id, editing.title.trim())
            setEditing(undefined)
          } else if (await mutate({ type: 'patch', id: task.id, patch: { title: editing.title.trim() } })) {
            setEditing(undefined)
          }
        }}>
          <input aria-label="Edit task title" maxLength={200} value={editing.title} onChange={(event) => setEditing({ id: task.id, title: event.target.value })} />
          <button className="primary-button" disabled={!canWrite || !validTitle(editing.title)}>Save</button>
          <button type="button" className="secondary-button" onClick={() => setEditing(undefined)}>Cancel</button>
        </form> : <>
          <label className="flex items-start gap-3">
            <input type="checkbox" checked={task.completed} disabled={!canWrite} onChange={() => {
              if (browserMode) local.toggleTask(task.id)
              else void mutate({ type: 'patch', id: task.id, patch: { completed: !task.completed } })
            }} />
            <span className={task.completed ? 'line-through wrap-anywhere' : 'wrap-anywhere'}>{task.title}</span>
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="secondary-button" disabled={!canWrite} onClick={() => setEditing({ id: task.id, title: task.title })}>Edit</button>
            <button type="button" className="secondary-button" disabled={!canWrite} onClick={() => {
              if (!window.confirm(`Delete “${task.title}”?`)) return
              if (browserMode) local.deleteTask(task.id)
              else void mutate({ type: 'delete', id: task.id })
            }}>Delete</button>
          </div>
        </>}
      </li>)}</ul>}
    </div>
    {mode === 'postgres' && (hasNext || query.page > 0) && <div className="mt-3 flex flex-wrap items-center gap-2">
      <button type="button" className="secondary-button" disabled={loading || writing || query.page === 0} onClick={() => setQuery({ page: query.page - 1 })}>Previous</button>
      <span>Page {query.page + 1}</span>
      <button type="button" className="secondary-button" disabled={loading || writing || !hasNext || query.page >= 10000} onClick={() => setQuery({ page: query.page + 1 })}>Next</button>
    </div>}
  </Panel>
}
