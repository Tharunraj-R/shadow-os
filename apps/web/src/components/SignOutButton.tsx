import { useState } from 'react'
import { LogOut } from 'lucide-react'
import { authError, useAuth } from '../stores/auth'

export function SignOutButton({ className = 'secondary-button gap-2' }: { className?: string }) {
  const signOut = useAuth((state) => state.signOut)
  const signingOut = useAuth((state) => state.signingOut)
  const [error, setError] = useState('')

  return <div>
    <button type="button" className={className} disabled={signingOut} onClick={async () => {
      setError('')
      try {
        await signOut()
      } catch (cause) {
        setError(authError(cause))
      }
    }}>
      <LogOut size={17} aria-hidden="true" />
      {signingOut ? 'Signing out…' : 'Sign Out'}
    </button>
    {error && <p role="alert" className="mt-2 wrap-anywhere text-sm text-red-300">{error}</p>}
  </div>
}
