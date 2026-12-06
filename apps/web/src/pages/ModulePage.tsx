import { Link } from 'react-router-dom'
import type { LucideIcon } from 'lucide-react'
import { useBackend } from '../stores/backend'

export function ModulePage({ name, icon: Icon }: { name: string; icon: LucideIcon }) {
  const module = useBackend((state) => state.modules?.find((item) => item.name === name))
  const refreshing = useBackend((state) => state.refreshing)

  return <section className="panel module-page">
    <div className="symbol violet"><Icon size={24} aria-hidden="true" /></div>
    <h1>{name}</h1>
    <p className="page-description" role="status">
      {module ? 'Not implemented' : refreshing ? 'Checking module status…' : 'Module status unavailable.'}
    </p>
    <Link className="secondary-button" to="/">Back to Overview</Link>
  </section>
}
