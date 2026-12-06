import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { SignOutButton } from '../components/SignOutButton'
import { apiClient } from '../services/apiClient'
import { authError, useAuth } from '../stores/auth'

type Permissions = { granted: string[]; futureCapabilities: { name: string; approvalRequired: boolean }[] }
type Session = { authenticatedAt: string; absoluteExpiresAt: string; idleTimeoutSeconds: number }
type AuditEvent = { id: string; actorId: string | null; event: string; createdAt: string }

export function SecurityPage() {
  const profile = useAuth((state) => state.profile)
  const [details, setDetails] = useState<{ permissions: Permissions; session: Session | null; events: AuditEvent[] | null }>()
  const [error, setError] = useState('')

  useEffect(() => {
    if (!profile) return
    const controller = new AbortController()
    const options = { signal: controller.signal }
    void Promise.all([
      apiClient.get<Permissions>('/api/v1/security/permissions', options),
      profile.permissions.includes('SESSION_READ') ? apiClient.get<Session>('/api/v1/security/sessions', options) : null,
      profile.permissions.includes('AUDIT_READ') ? apiClient.get<AuditEvent[]>('/api/v1/security/audit-logs', options) : null,
    ]).then(([permissions, session, events]) => {
      if (!controller.signal.aborted) setDetails({
        permissions: permissions.data, session: session?.data ?? null, events: events?.data ?? null,
      })
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(authError(cause))
    })
    return () => controller.abort()
  }, [profile])

  if (!profile) return null
  return <section className="panel module-page">
    <h1>Security settings</h1>
    <h2 id="account" tabIndex={-1}>Account</h2>
    <p className="wrap-anywhere">{profile.email}</p>
    <p className="wrap-anywhere">Account ID {profile.id}</p>
    <p>Roles {profile.roles.join(', ') || 'None'}</p>
    <div className="flex flex-wrap gap-2">
      <SignOutButton />
      <Link className="secondary-button" to="/local">Browser-only tasks</Link>
    </div>
    {error && <p role="alert">{error}</p>}
    {!details && !error && <p role="status">Loading security information…</p>}
    {details && <>
      <h2>Granted permissions</h2>
      <ul>{details.permissions.granted.map((permission) => <li key={permission}>{permission}</li>)}</ul>
      <h2>Future capabilities</h2>
      <ul>{details.permissions.futureCapabilities.map(({ name, approvalRequired }) =>
        <li key={name}>{name}{approvalRequired && ' · Approval required'}</li>)}</ul>
      {details.session && <>
        <h2>Current session</h2>
        <p>Signed in {new Date(details.session.authenticatedAt).toLocaleString()}</p>
        <p>Absolute expiration {new Date(details.session.absoluteExpiresAt).toLocaleString()}</p>
        <p>Idle timeout {Math.round(details.session.idleTimeoutSeconds / 60)} minutes</p>
      </>}
      {details.events && <>
        <h2>Security activity</h2>
        {details.events.length === 0 && <p>No recorded security activity.</p>}
        <ul className="entry-list">{details.events.map((event) => <li key={event.id}>
          <p className="wrap-anywhere">{event.event}</p>
          <time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString()}</time>
        </li>)}</ul>
      </>}
    </>}
  </section>
}
