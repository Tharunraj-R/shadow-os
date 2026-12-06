import { useState } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { authError, useAuth } from '../stores/auth'

export function AuthPage({ registration = false }: { registration?: boolean }) {
  const { profile, status, register, signIn } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  if (status === 'checking') return <main className="p-6" role="status">Checking session…</main>
  if (profile) return <Navigate to="/" replace />

  return <main className="mx-auto w-full max-w-lg px-4 py-12">
    <section className="panel module-page">
      <p className="text-cyan-200">Shadow OS</p>
      <h1>{registration ? 'Create an account' : 'Sign in'}</h1>
      {!registration && location.state?.registered === true && <p role="status">Account created. Sign in to continue.</p>}
      <form className="grid gap-4" onSubmit={async (event) => {
        event.preventDefault()
        if (busy) return
        const fields = new FormData(event.currentTarget)
        const email = String(fields.get('email'))
        const password = String(fields.get('password'))
        if (new TextEncoder().encode(password).length > 72) {
          setError('Use a password of at most 72 UTF-8 bytes.')
          return
        }
        setBusy(true)
        setError('')
        try {
          if (registration) {
            await register(email, password)
            navigate('/login', { replace: true, state: { registered: true } })
          } else {
            await signIn(email, password)
            navigate('/', { replace: true })
          }
        } catch (cause) {
          setError(authError(cause))
        } finally {
          setBusy(false)
        }
      }}>
        <label className="task-form grid">Email
          <input name="email" type="email" autoComplete="username" required maxLength={254} />
        </label>
        <label className="task-form grid">Password
          <input name="password" type="password" required maxLength={72}
            autoComplete={registration ? 'new-password' : 'current-password'}
            aria-describedby={registration ? 'password-requirements' : undefined} />
        </label>
        {registration && <p id="password-requirements">Use at least 15 characters and at most 72 UTF-8 bytes.</p>}
        {error && <p role="alert" className="text-red-200">{error}</p>}
        <button className="primary-button" disabled={busy}>
          {busy ? 'Please wait…' : registration ? 'Create account' : 'Sign in'}
        </button>
      </form>
      <div className="mt-4 flex flex-wrap gap-3">
        <Link className="secondary-button" to={registration ? '/login' : '/register'}>
          {registration ? 'Sign in' : 'Create an account'}
        </Link>
        <Link className="secondary-button" to="/local">Use browser-only tasks</Link>
      </div>
    </section>
  </main>
}
