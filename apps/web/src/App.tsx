import { useEffect } from 'react'
import { CircleHelp } from 'lucide-react'
import { BrowserRouter, Link, Navigate, Outlet, Route, Routes } from 'react-router-dom'
import { WorkspaceLayout } from './layouts/WorkspaceLayout'
import { AuthPage } from './pages/AuthPage'
import { CommandCenter } from './pages/CommandCenter'
import { LocalTasksPage } from './pages/LocalTasksPage'
import { ModulePage } from './pages/ModulePage'
import { SecurityPage } from './pages/SecurityPage'
import { SettingsPage } from './pages/SettingsPage'
import { ShadowBrainPage } from './pages/ShadowBrainPage'
import { modules } from './routes/navigation'
import { useAuth } from './stores/auth'

function RequireSession() {
  const status = useAuth((state) => state.status)
  const accountId = useAuth((state) => state.profile?.id)
  if (status === 'checking') return <main className="p-6" role="status">Checking session…</main>
  return status === 'authenticated' ? <Outlet key={accountId} /> : <Navigate to="/login" replace />
}

export default function App() {
  const restore = useAuth((state) => state.restore)
  useEffect(() => { void restore() }, [restore])
  return <BrowserRouter>
    <Routes>
      <Route path="/login" element={<AuthPage key="login" />} />
      <Route path="/register" element={<AuthPage key="registration" registration />} />
      <Route path="/local" element={<LocalTasksPage />} />
      <Route element={<RequireSession />}>
        <Route element={<WorkspaceLayout />}>
          <Route index element={<CommandCenter />} />
          <Route path="/brain" element={<ShadowBrainPage />} />
          {modules.filter(({ path }) => path !== '/brain').map(({ path, name, icon }) => <Route key={path} path={path}
            element={path === '/security' ? <SecurityPage /> : <ModulePage name={name} icon={icon} />} />)}
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<section className="panel module-page">
            <CircleHelp size={24} aria-hidden="true" />
            <h1>Page unavailable</h1>
            <Link className="secondary-button" to="/">Back to Overview</Link>
          </section>} />
        </Route>
      </Route>
    </Routes>
  </BrowserRouter>
}
