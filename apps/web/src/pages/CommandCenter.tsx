import { BrainCircuit, Database, LayoutGrid, Plug, RefreshCw, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router-dom'
import { AssistantPanel } from '../components/AssistantPanel'
import { Panel } from '../components/Panel'
import { TasksPanel } from '../components/TasksPanel'
import { modules as moduleRoutes } from '../routes/navigation'
import { connectionLabels, useBackend } from '../stores/backend'
import { TaskActivityPanel } from '../components/TaskActivityPanel'
import type { AiEngineStatus, DatabaseStatus } from '../types/api'

const connectionTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' })
const databaseLabels: Record<DatabaseStatus, string> = {
  UP: 'Up',
  DOWN: 'Down',
  NOT_CONFIGURED: 'Not configured',
}
const aiLabels: Record<AiEngineStatus, string> = {
  NOT_CONFIGURED: 'Not configured',
  AVAILABLE: 'Available',
  UNAVAILABLE: 'Unavailable',
  DEGRADED: 'Degraded',
}

export function CommandCenter() {
  const { connection, system, modules, lastConnectedAt, refreshing, errors, refresh } = useBackend()
  const statusCards = [
    { title: 'Backend', label: connectionLabels[connection], status: connection, icon: Plug, tone: 'cyan' },
    { title: 'AI engine', label: system ? aiLabels[system.aiEngine] : 'Unknown', status: system?.aiEngine, icon: BrainCircuit, tone: 'violet' },
    { title: 'Database', label: system ? databaseLabels[system.database] : 'Unknown', status: system?.database, icon: Database, tone: 'cyan' },
  ]

  return <div className="dashboard">
    <section className="hero" aria-labelledby="command-center">
      <div className="hero-copy">
        <p className="eyebrow"><span /> LOCAL WORKSPACE</p>
        <h1 id="command-center">Command Center</h1>
        <p>Track your tasks, review workspace activity, and see which services are available.</p>
      </div>
      <div className="hero-diagram" aria-hidden="true"><div className="orbit outer" /><div className="orbit middle" /><div className="orbit inner" /><BrainCircuit size={43} strokeWidth={1.25} /></div>
    </section>
    <section className="status-grid" aria-label="System status" aria-busy={refreshing}>
      {statusCards.map(({ title, label, status, icon: Icon, tone }) => <article className="status-card" key={title}>
        <div className={`symbol ${tone}`}><Icon size={19} aria-hidden="true" /></div>
        <div><h2>{title}</h2><p className="connection-status" data-status={status}>{label}</p></div>
      </article>)}
    </section>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="text-sm text-muted" role="status">
        <p>Last successful connection{' '}
          {lastConnectedAt === null ? '—' :
            <time dateTime={new Date(lastConnectedAt).toISOString()}>{connectionTime.format(lastConnectedAt)}</time>}
        </p>
        {refreshing && <p>Refreshing backend data…</p>}
      </div>
      <button type="button" className="secondary-button gap-2" disabled={refreshing} onClick={() => void refresh()}>
        <RefreshCw size={16} aria-hidden="true" /> Refresh
      </button>
    </div>
    {errors.length > 0 && <ul role="alert" className="rounded-xl border border-red-400/30 bg-red-400/10 p-4 text-sm text-red-200">
      {errors.map((error) => <li key={error}>{error}</li>)}
    </ul>}
    <div className="dashboard-grid">
      <AssistantPanel />
      <TaskActivityPanel />
      <TasksPanel />
      <Panel title="Approvals" icon={ShieldCheck} id="approvals">

        <div className="empty-state">
          <p>AI action approvals are unavailable in the workspace.</p>
        </div>
      </Panel>
    </div>
    <Panel title="Backend modules" icon={LayoutGrid} id="backend-modules">
      {modules === null ? <p className="empty-state">{refreshing || connection === 'CHECKING' ? 'Loading modules…' : 'Module list unavailable.'}</p>
        : modules.length === 0 ? <p className="empty-state">The backend returned no modules.</p>
        : <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {modules.map((module) => {
            const route = moduleRoutes.find(({ name }) => name === module.name)
            return <li key={module.name} className="rounded-md border border-line p-3 text-sm">
              {route ? <Link className="font-medium hover:underline" to={route.path}>{module.name}</Link> : module.name}
              <p className="mt-1 text-xs text-muted">Not implemented</p>
            </li>
          })}
        </ul>}
    </Panel>
  </div>
}
