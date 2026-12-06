import { SlidersHorizontal } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Panel } from '../components/Panel'
import { useWorkspace } from '../stores/workspace'
import type { Preferences } from '../types/workspace'

const options: { key: keyof Preferences; title: string; detail: string }[] = [
  { key: 'compact', title: 'Compact layout', detail: 'Reduce spacing between workspace panels and navigation items.' },
  { key: 'reduceMotion', title: 'Reduce motion', detail: 'Turn off workspace transitions.' },
]

export function SettingsPage() {
  const preferences = useWorkspace((state) => state.preferences)
  const setPreference = useWorkspace((state) => state.setPreference)

  return <>
    <h1>Settings</h1>
    <p className="page-description">Preferences are saved in this browser.</p>
    <p><Link className="secondary-button" to="/security">Account and security settings</Link></p>
    <Panel title="Appearance" icon={SlidersHorizontal} id="appearance">
      {options.map(({ key, title, detail }) => <label key={key} className="preference">
        <span><strong>{title}</strong><small>{detail}</small></span>
        <input type="checkbox" checked={preferences[key]} onChange={(event) => setPreference(key, event.target.checked)} />
      </label>)}
    </Panel>
  </>
}
