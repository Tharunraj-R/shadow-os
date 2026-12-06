import { Link } from 'react-router-dom'
import { TasksPanel } from '../components/TasksPanel'
import { TaskActivityPanel } from '../components/TaskActivityPanel'
import { useBackendPolling } from '../hooks/useBackendPolling'

export function LocalTasksPage() {
  useBackendPolling()
  return <main className="mx-auto grid max-w-3xl gap-4 px-4 py-8">
    <h1 className="text-2xl font-semibold">Browser-only tasks</h1>
    <p>Tasks and activity on this screen are stored in this browser profile.</p>
    <div><Link className="secondary-button" to="/">Back to workspace</Link></div>
    <TasksPanel browserOnly />
    <TaskActivityPanel browserOnly />
  </main>
}
