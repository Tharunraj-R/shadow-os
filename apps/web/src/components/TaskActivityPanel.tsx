import { Activity } from 'lucide-react'
import { Panel } from './Panel'
import { useTasks } from '../stores/tasks'
import { useWorkspace } from '../stores/workspace'

const activityTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })

export function TaskActivityPanel({ browserOnly = false }: { browserOnly?: boolean }) {
  const { activity, mode: serverMode, loading: serverLoading, writing, activityPage, activityHasNext, setActivityPage } = useTasks()
  const mode = browserOnly ? 'local' : serverMode
  const loading = !browserOnly && serverLoading
  const browserActivity = useWorkspace((state) => state.activity)
  const items = mode === 'local'
    ? browserActivity.map(({ id, text, at }) => ({ id, text, date: new Date(at) }))
    : activity.map(({ id, message, createdAt }) => ({ id, text: message, date: new Date(createdAt) }))

  return <Panel title="Recent activity" icon={Activity} id="activity">
    <div aria-busy={loading}>
      {loading ? <p role="status" className="empty-state">Loading activity…</p>
        : mode === 'unavailable' ? <p className="empty-state">Database activity is unavailable.</p>
        : items.length === 0 ? <p className="empty-state">Task updates will appear here.</p>
        : <ul className="entry-list" aria-label="Recent task updates">{items.map((item) => <li key={item.id}>
          <p className="wrap-anywhere">{item.text}</p>
          <time dateTime={item.date.toISOString()}>{activityTime.format(item.date)}</time>
        </li>)}</ul>}
    </div>
    {mode === 'postgres' && (activityPage > 0 || activityHasNext) && <div className="mt-3 flex flex-wrap items-center gap-2">
      <button type="button" className="secondary-button" disabled={loading || writing || activityPage === 0} onClick={() => setActivityPage(activityPage - 1)}>Newer</button>
      <span>Page {activityPage + 1}</span>
      <button type="button" className="secondary-button" disabled={loading || writing || !activityHasNext || activityPage >= 10000} onClick={() => setActivityPage(activityPage + 1)}>Older</button>
    </div>}
  </Panel>
}
