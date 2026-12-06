import { ArrowUp, Radio, Sparkles } from 'lucide-react'
import { Panel } from './Panel'
import { useWorkspace } from '../stores/workspace'

export function AssistantPanel() {
  const draft = useWorkspace((state) => state.draft)
  const setDraft = useWorkspace((state) => state.setDraft)

  return <Panel title="Shadow Assistant" icon={Sparkles} id="assistant" action={<span className="tag">Unavailable</span>}>
    <div className="assistant-body">
      <div className="symbol violet"><Radio size={22} aria-hidden="true" /></div>
      <div><h3>Assistant service is unavailable</h3><p>You can draft a prompt here. Sending requires a connected AI service.</p></div>
    </div>
    <div className="composer">
      <label className="sr-only" htmlFor="prompt">Draft a prompt</label>
      <textarea id="prompt" placeholder="Draft a prompt…" value={draft} maxLength={2000} onChange={(event) => setDraft(event.target.value)} />
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-muted">Draft stored in this browser</span>
        <div className="flex items-center gap-2">
          {draft && <button className="secondary-button" onClick={() => {
            if (window.confirm('Clear the assistant draft saved in this browser?')) setDraft('')
          }}>Clear</button>}
          <button className="icon-button" disabled aria-label="Send prompt"><ArrowUp size={18} /></button>
        </div>
      </div>
    </div>
  </Panel>
}
