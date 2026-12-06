import { useEffect } from 'react'
import { useBackend } from '../stores/backend'

export function useBackendPolling() {
  useEffect(() => {
    const { refresh, cancelRefresh } = useBackend.getState()
    void refresh()
    const timer = window.setInterval(() => void refresh(), 30_000)

    return () => {
      window.clearInterval(timer)
      cancelRefresh()
    }
  }, [])
}
