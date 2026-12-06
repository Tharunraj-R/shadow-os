import { useRef } from 'react'
import { Bell, ChevronRight, Command, Menu, PanelLeftClose, PanelLeftOpen, Settings, X } from 'lucide-react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { AccountMenu } from '../components/AccountMenu'
import { useRouteFocus } from '../hooks/useRouteFocus'
import { useBackendPolling } from '../hooks/useBackendPolling'
import { modules, overview, settings } from '../routes/navigation'
import { connectionLabels, useBackend } from '../stores/backend'
import { useWorkspace } from '../stores/workspace'

function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  const renderLink = ({ path, name, icon: Icon }: typeof overview) =>
    <NavLink key={path} to={path} end aria-label={name} title={name} onClick={onNavigate}>
      <Icon size={17} aria-hidden="true" /><span>{name}</span>
    </NavLink>

  return <nav className="side-nav" aria-label="Workspace">
    {renderLink(overview)}
    <p>MODULES</p>
    {modules.map(renderLink)}
    <div className="nav-settings">{renderLink(settings)}</div>
  </nav>
}

export function WorkspaceLayout() {
  useBackendPolling()
  const connection = useBackend((state) => state.connection)
  const collapsed = useWorkspace((state) => state.collapsed)
  const toggle = useWorkspace((state) => state.toggleSidebar)
  const preferences = useWorkspace((state) => state.preferences)
  const main = useRouteFocus()
  const drawer = useRef<HTMLDialogElement>(null)
  const { pathname } = useLocation()
  const label = [overview, ...modules, settings].find((item) => item.path === pathname)?.name ?? 'Page unavailable'
  const CollapseIcon = collapsed ? PanelLeftOpen : PanelLeftClose

  return <div className="workspace" data-collapsed={collapsed} data-compact={preferences.compact} data-reduced-motion={preferences.reduceMotion}>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <aside className="desktop-sidebar">
      <div className="brand"><Command size={20} aria-hidden="true" /><span>Shadow <strong>OS</strong></span></div>
      <Navigation />
      <AccountMenu />
    </aside>
    <dialog ref={drawer} className="mobile-drawer" aria-label="Workspace navigation">
      <header className="flex items-center justify-between border-b border-line">
        <div className="brand"><Command size={20} aria-hidden="true" />Shadow OS</div>
        <button className="icon-button mr-3" aria-label="Close navigation" onClick={() => drawer.current?.close()}><X size={19} /></button>
      </header>
      <Navigation onNavigate={() => drawer.current?.close()} />
      <AccountMenu onNavigate={() => drawer.current?.close()} />
    </dialog>
    <div className="workspace-body" data-brain={pathname === '/brain'}>
      <header className="topbar">
        <div className="flex min-w-0 items-center gap-3">
          <button className="icon-button desktop-toggle" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed} onClick={toggle}><CollapseIcon size={18} /></button>
          <button className="icon-button mobile-toggle" aria-label="Open navigation" aria-haspopup="dialog" onClick={() => drawer.current?.showModal()}><Menu size={19} /></button>
          <span className="hidden text-muted sm:inline">Workspace</span>
          <ChevronRight className="hidden text-muted sm:block" size={14} aria-hidden="true" />
          <span className="truncate font-medium">{label}</span>
        </div>
        <div className="flex items-center gap-2">
          <Link className="icon-button" to="/#approvals" aria-label="View approvals" title="View approvals"><Bell size={18} /></Link>
          <Link className="icon-button" to="/settings" aria-label="Settings" title="Settings"><Settings size={18} /></Link>
        </div>
      </header>
      <main id="main-content" ref={main} tabIndex={-1} className="main-content"><Outlet /></main>
      <footer className="status-bar">
        <span><i aria-hidden="true" />Signed-in workspace</span>
        <span>Backend <strong className="connection-status" data-status={connection}>{connectionLabels[connection]}</strong></span>
      </footer>
    </div>
  </div>
}
