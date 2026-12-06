import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'

export function useRouteFocus() {
  const { pathname, hash, key } = useLocation()
  const previousPath = useRef(pathname)
  const main = useRef<HTMLElement>(null)

  useEffect(() => {
    const changedPage = previousPath.current !== pathname
    previousPath.current = pathname
    const target = hash === '#approvals' || hash === '#account'
      ? main.current?.querySelector<HTMLElement>(hash)
      : changedPage ? main.current : null
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'start' })
  }, [pathname, hash, key])

  return main
}
