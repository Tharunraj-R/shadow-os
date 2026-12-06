import { useRef } from 'react'
import { ChevronUp, Shield, UserRound } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAuth } from '../stores/auth'
import { SignOutButton } from './SignOutButton'

export function AccountMenu({ onNavigate }: { onNavigate?: () => void }) {
  const profile = useAuth((state) => state.profile)
  const menu = useRef<HTMLDetailsElement>(null)
  const summary = useRef<HTMLElement>(null)
  if (!profile) return null

  const roles = profile.roles.join(', ') || 'No role assigned'
  function closeMenu() {
    if (menu.current) menu.current.open = false
  }

  function followLink() {
    closeMenu()
    onNavigate?.()
  }

  return <details ref={menu} className="sidebar-account" onBlur={(event) => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) closeMenu()
  }} onKeyDown={(event) => {
    if (event.key === 'Escape' && menu.current?.open) {
      event.preventDefault()
      closeMenu()
      summary.current?.focus()
    }
  }}>
    <summary ref={summary} aria-label={`Account menu for ${profile.email}, ${roles}`} title="Account menu">
      <UserRound className="shrink-0 text-violet-300" size={19} aria-hidden="true" />
      <span className="account-summary">
        <span className="block truncate">{profile.email}</span>
        <span className="block truncate text-xs text-muted">{roles}</span>
      </span>
      <ChevronUp className="account-chevron shrink-0 text-muted" size={15} aria-hidden="true" />
    </summary>
    <div className="account-options">
      <div className="border-b border-line px-2 pb-2 wrap-anywhere">
        <p className="font-medium">{profile.email}</p>
        <p className="text-xs text-muted">{roles}</p>
      </div>
      <Link className="account-option" to="/security#account" onClick={followLink}>
        <UserRound size={17} aria-hidden="true" /> Account
      </Link>
      <Link className="account-option" to="/security" onClick={followLink}>
        <Shield size={17} aria-hidden="true" /> Security Settings
      </Link>
      <SignOutButton className="account-option" />
    </div>
  </details>
}
