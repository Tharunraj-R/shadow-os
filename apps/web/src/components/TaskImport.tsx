import { useState } from 'react'
import { uuidPattern, validTitle } from '../services/taskApi'
import type { ImportTask } from '../services/taskApi'
import type { Task } from '../types/workspace'

interface Props {
  tasks: Task[]
  disabled: boolean
  onImport: (tasks: ImportTask[]) => Promise<boolean>
}

export function TaskImport({ tasks, disabled, onImport }: Props) {
  const [selected, setSelected] = useState<string[]>([])
  const entries = tasks.filter((task) => selected.includes(task.id) && uuidPattern.test(task.id) && validTitle(task.title))

  return <section aria-label="Browser task import" className="my-3 rounded-md border border-line p-3">
    <p>Select up to 100 browser tasks to copy. Their original copies stay in this browser.</p>
    <ul className="entry-list my-2 max-h-56 overflow-auto">{tasks.map((task) => {
      const checked = selected.includes(task.id)
      const valid = uuidPattern.test(task.id) && validTitle(task.title)
      return <li key={task.id}><label className="flex items-start gap-2">
        <input type="checkbox" checked={checked} disabled={!valid || (!checked && selected.length >= 100)} onChange={() => {
          setSelected((ids) => checked ? ids.filter((id) => id !== task.id) : [...ids, task.id])
        }} />
        <span className="wrap-anywhere">{task.title} ({valid ? (task.done ? 'completed' : 'open') : 'invalid entry'})</span>
      </label></li>
    })}</ul>
    <button type="button" className="secondary-button" disabled={disabled || entries.length === 0} onClick={async () => {
      if (window.confirm(`Copy ${entries.length} selected browser tasks to PostgreSQL?`)
        && await onImport(entries.map((task) => ({ sourceId: task.id, title: task.title, completed: task.done })))) {
        setSelected([])
      }
    }}>Import selected ({entries.length})</button>
  </section>
}
