import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

export function Panel({ title, icon: Icon, action, children, id }: {
  title: string
  icon: LucideIcon
  action?: ReactNode
  children: ReactNode
  id: string
}) {
  return <section className="panel" id={id} tabIndex={-1} aria-labelledby={id + "-title"}>
    <header className="panel-header">
      <h2 id={id + "-title"}><Icon size={17} aria-hidden="true" />{title}</h2>
      {action}
    </header>
    {children}
  </section>
}
