import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { ArrowUp, ArrowUpRight, BrainCircuit, CalendarDays, Code2, GraduationCap, Lightbulb, Plus, RefreshCw, ShieldCheck, Square } from 'lucide-react'
import { aiError } from '../services/aiApi'
import {
  AI_MESSAGE_CHARACTER_LIMIT, contextCapacity, isBlankAiMessage, localChatOptions, prepareContinuationContext,
  prepareConversationContext, responseLengths, supportedResponseBudget,
} from '../services/conversation-context'
import { eligibleModel, isEligibleModel, responseActions, useAi } from '../stores/ai'
import { authenticatedSession, useAuth } from '../stores/auth'
import type { AiEngineStatus } from '../types/ai'
import './shadow-brain.css'

const engineLabels: Record<AiEngineStatus, string> = {
  AVAILABLE: 'Engine available',
  DEGRADED: 'Engine degraded',
  UNAVAILABLE: 'Engine unavailable',
  NOT_CONFIGURED: 'Engine not configured',
}

const suggestions = [
  { icon: Code2, title: 'Write code', prompt: 'Help me write a TypeScript function that groups items by a property.' },
  { icon: Lightbulb, title: 'Explore ideas', prompt: 'Help me brainstorm three ideas for a small weekend project.' },
  { icon: GraduationCap, title: 'Learn anything', prompt: 'Explain how DNS works using a practical example.' },
  { icon: CalendarDays, title: 'Plan your work', prompt: 'Help me plan a focused workday with time for deep work and breaks.' },
]

const actionLabels = { retry: 'Retry', regenerate: 'Regenerate', continue: 'Continue response' }

export function ShadowBrainPage() {
  const sessionVersion = useAuth(() => authenticatedSession()?.version)
  return <BrainChat key={sessionVersion} />
}

function BrainChat() {
  const { engineStatus, providers, selectedModel, models, discoveryLoading, discoveryError, messages, fragments,
    generation, lastCompletion, responseBudget, selectResponseBudget, respondAgain,
    refreshDiscovery, selectModel, generateStream, cancelGeneration, clearConversation } = useAi()
  const [draft, setDraft] = useState('')
  const composer = useRef<HTMLTextAreaElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const confirmation = useRef<HTMLDialogElement>(null)
  const follow = useRef(true)
  const composing = useRef(false)

  const active = generation.status === 'loading' || generation.status === 'generating'
  const operation = active ? generation.operation : undefined
  const options = useMemo(() => localChatOptions(responseBudget), [responseBudget])
  const eligible = Boolean(eligibleModel(models, selectedModel))
  const characterCount = draft.length > AI_MESSAGE_CHARACTER_LIMIT * 2
    ? undefined : [...draft].length
  const overLimit = characterCount === undefined || characterCount > AI_MESSAGE_CHARACTER_LIMIT
  const preview = useMemo(() => {
    if (overLimit || isBlankAiMessage(draft)) return
    return prepareConversationContext(messages, draft, { provider: selectedModel?.provider, model: selectedModel?.name, options })
  }, [draft, messages, options, overLimit, selectedModel])
  const stats = preview && 'stats' in preview ? preview.stats : undefined
  const budget = stats ?? contextCapacity(options)
  const draftError = preview && 'error' in preview ? aiError(preview.error).message : undefined
  const canSend = eligible && !active && !discoveryLoading && Boolean(stats)
  const usage = lastCompletion?.metadata.usage
  const latest = messages.at(-1)
  const latestPrompt = messages.at(-2)
  const actions = latest?.role === 'assistant' && latestPrompt?.role === 'user' ? responseActions(latest) : []
  const continuationBlocked = actions.includes('continue') && latest && latestPrompt
    && 'error' in prepareContinuationContext(messages.slice(0, -2), latestPrompt.content, latest.content, {
      provider: selectedModel?.provider, model: selectedModel?.name, options,
    })
  const streamedText = active ? fragments.join('') : ''
  const needsConfirmation = messages.length > 0 || draft.length > 0 || active
  const generationError = generation.status === 'failed' ? generation.error.message : undefined
  const engineLabel = discoveryLoading ? 'Checking engine…'
    : engineStatus ? engineLabels[engineStatus] : 'Engine status unknown'
  const modelStatus = discoveryLoading ? 'Refreshing model list…'
    : active ? 'Model selection is locked during generation.'
      : discoveryError ? ''
        : providers.some((provider) => provider.status !== 'available') ? 'Ollama model discovery is unavailable.'
          : models.length === 0 ? 'No installed models found.'
            : !eligible ? 'No eligible installed models found.' : ''

  useEffect(() => {
    if (!useAi.getState().discoveryLoading) void refreshDiscovery()
  }, [refreshDiscovery])

  useLayoutEffect(() => {
    const input = composer.current
    if (!input) return
    input.style.height = 'auto'
    input.style.height = `${input.scrollHeight}px`
  }, [draft])

  useLayoutEffect(() => {
    const area = transcript.current
    if (!area) return
    if (messages.length === 0) area.scrollTop = 0
    else if (follow.current) area.scrollTop = area.scrollHeight
  }, [messages, streamedText, active, draft, discoveryError])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSend || composing.current) return
    const previousMessages = useAi.getState().messages
    follow.current = true
    void generateStream(draft)
    // The store appends the prompt synchronously once local validation succeeds.
    if (useAi.getState().messages !== previousMessages) {
      setDraft('')
      composer.current?.focus()
    }
  }

  function handleEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || composing.current
        || event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    event.currentTarget.form?.requestSubmit()
  }

  function startConversation() {
    confirmation.current?.close()
    clearConversation()
    setDraft('')
    follow.current = true
    if (transcript.current) transcript.current.scrollTop = 0
    composer.current?.focus({ preventScroll: true })
  }

  return <section className="brain-chat" aria-labelledby="brain-title">
    <header className="brain-header">
      <div className="brain-heading">
        <div className="symbol violet"><BrainCircuit size={22} aria-hidden="true" /></div>
        <h1 id="brain-title">Shadow Brain</h1>
      </div>
      <button type="button" className="secondary-button brain-action" aria-label="New conversation"
        aria-haspopup={needsConfirmation ? 'dialog' : undefined}
        onClick={() => needsConfirmation ? confirmation.current?.showModal() : startConversation()}>
        <Plus size={17} aria-hidden="true" />
        <span className="brain-new-full">New conversation</span>
        <span className="brain-new-compact">New chat</span>
      </button>
      <div className="brain-details">
        <span className="brain-chip" role="status" data-ready={!discoveryLoading && engineStatus === 'AVAILABLE'}>
          <i aria-hidden="true" />{engineLabel}
        </span>
        <div className="brain-chip brain-model">
          <label htmlFor="brain-model">Model</label>
          <select id="brain-model" value={selectedModel?.name ?? ''}
            aria-describedby="brain-model-status"
            disabled={active || discoveryLoading || models.length === 0}
            onChange={(event) => {
              const model = models.find(({ name }) => name === event.target.value)
              if (model) selectModel(model)
            }}>
            <option value="" disabled>None selected</option>
            {models.map((model) => <option key={model.name} value={model.name} disabled={!isEligibleModel(model)}>
              {!model.installed ? `Not installed · ${model.name}`
                : !model.generation_allowed ? `Policy restricted · ${model.name}` : model.name}
            </option>)}
          </select>
        </div>
        <div className="brain-chip brain-length">
          <label htmlFor="brain-length">Response length</label>
          <select id="brain-length" value={responseBudget} disabled={active} aria-describedby="brain-length-hint"
            onChange={(event) => selectResponseBudget(Number(event.target.value))}>
            {responseLengths.map(({ label, tokens }) =>
              <option key={tokens} value={tokens} disabled={!supportedResponseBudget(tokens)}>{label} ({tokens})</option>)}
          </select>
          <span id="brain-length-hint" className="sr-only">Maximum output tokens. The AI Engine defaults to a 256-token ceiling.</span>
        </div>
        <span className="brain-chip brain-privacy"><ShieldCheck size={15} aria-hidden="true" /> Local AI</span>
        <button type="button" className="icon-button" onClick={() => void refreshDiscovery()}
          aria-label="Refresh AI availability" title="Refresh AI availability" disabled={active || discoveryLoading}>
          <RefreshCw size={15} aria-hidden="true" />
        </button>
      </div>
      <p id="brain-model-status" className="brain-model-status" role="status">{modelStatus}</p>
    </header>

    <div className="brain-transcript" ref={transcript} role="region" aria-label="Conversation"
      tabIndex={messages.length ? 0 : undefined} onScroll={(event) => {
        const area = event.currentTarget
        follow.current = area.scrollHeight - area.scrollTop - area.clientHeight < 48
      }}>
      {messages.length === 0 ? <div className="brain-welcome">
        <div className="brain-emblem"><BrainCircuit size={37} aria-hidden="true" /></div>
        <h2>How can I assist you?</h2>
        <p>Start a conversation with your local AI or try one of these prompts.</p>
        <div className="brain-suggestions">
          {suggestions.map(({ icon: Icon, title, prompt }) => <button key={title} type="button"
            onClick={() => { setDraft(prompt); composer.current?.focus() }}>
            <Icon size={18} aria-hidden="true" />
            <span>{title}</span>
            <ArrowUpRight size={15} aria-hidden="true" />
          </button>)}
        </div>
      </div> : <ol className="brain-messages">
        {messages.map((message, index) => {
          const latestTurn = index === messages.length - 1 && message.role === 'assistant'
          const updating = latestTurn && active && operation !== 'send'
          const content = updating && operation === 'continue' ? message.content + streamedText
            : updating && !isBlankAiMessage(streamedText) ? streamedText : message.content
          return <li key={index} className="brain-message" data-role={message.role}>
            <span>{message.role === 'user' ? 'You' : 'Shadow'}</span>
            {content && <p>{content}</p>}
            {!updating && message.role === 'assistant' && message.status !== 'completed' &&
              <small>{message.errorKind === 'interrupted' ? 'Response interrupted'
                : message.errorKind ? 'Generation failed'
                  : message.finishReason === 'length' ? 'Response limit reached' : 'Generation stopped'}</small>}
            {!updating && message.role === 'assistant' && (content || latestTurn && actions.length > 0) &&
              <div className="brain-response-actions">
                {content && <CopyResponse key={content} text={content} />}
                {latestTurn && actions.map((action) => <button key={action} type="button" className="secondary-button brain-copy"
                  disabled={active || discoveryLoading || !eligible || (action === 'continue' && Boolean(continuationBlocked))}
                  aria-describedby={action === 'continue' && continuationBlocked ? 'brain-continuation-limit' : undefined}
                  onClick={() => { follow.current = true; void respondAgain(action) }}>
                  {actionLabels[action]}
                </button>)}
              </div>}
            {!updating && latestTurn && continuationBlocked && <small id="brain-continuation-limit">
              {aiError('continuation_limit').message}
            </small>}
            {!updating && message.role === 'assistant' && message.status === 'completed' && !message.content &&
              <small>The model returned an empty response.</small>}
          </li>
        })}
        {active && operation === 'send' && streamedText && <li className="brain-message" data-role="assistant">
          <span>Shadow</span><p>{streamedText}</p>
        </li>}
      </ol>}
    </div>

    <div className="brain-footer">
      <div className="brain-status" role="status" aria-atomic="true">
        {active && (operation === 'retry' ? 'Retrying response…'
          : operation === 'regenerate' ? 'Regenerating response…'
            : operation === 'continue' ? 'Continuing response…'
              : generation.status === 'loading' ? 'Waiting for the model…' : 'Generating response…')}
        {generation.status === 'idle' && 'Ready for a message.'}
        {generation.status === 'completed' && (generation.metadata.finish_reason === 'length'
          ? 'Response limit reached.' : 'Response ready.')}
        {generation.status === 'failed' && (generation.error.kind === 'interrupted'
          ? 'Response interrupted.' : 'Generation failed.')}
        {generation.status === 'cancelled' && 'Generation stopped.'}
      </div>
      {discoveryError && <p className="brain-error" role="alert">Model discovery failed. {discoveryError.message}</p>}
      {generationError && <p className="brain-error" role="alert">{generationError}</p>}
      <details className="brain-context">
        <summary>
          {stats ? `Context · ${stats.estimatedInputTokens.toLocaleString()} / ${budget.inputBudget.toLocaleString()} estimated input tokens`
            : `Context · ${budget.inputBudget.toLocaleString()} estimated input token budget`}
          {!!stats?.excludedMessages && <span className="brain-context-warning"> · {stats.excludedMessages} older messages excluded</span>}
        </summary>
        <div>
          {stats && <p>{stats.includedMessages} included (with draft) · {stats.excludedMessages} excluded · {stats.visibleMessages} in transcript</p>}
          <p>{budget.contextWindow.toLocaleString()} tokens of total context at the server default.
            {' '}{budget.reservedOutputTokens} reserved for the reply and {budget.reservedSystemTokens} set aside for server instructions and formatting.</p>
          <p>Shadow sends the newest complete turns that fit with your draft. Older turns and unfinished replies stay visible in the conversation.</p>
          {!stats && <p>Enter a draft that fits to preview the next request.</p>}
          <p>Long and Extended exceed the AI Engine's default 256-token output ceiling.</p>
          {lastCompletion && <p>Last request ({lastCompletion.metadata.model})
            {' · '}{lastCompletion.outputBudget} token output budget
            {' · '}{lastCompletion.metadata.generation_duration_ms.toLocaleString()} ms
            {lastCompletion.metadata.finish_reason && ` · Finish reason ${lastCompletion.metadata.finish_reason}`}
            {usage?.prompt_tokens != null && ` · ${usage.prompt_tokens.toLocaleString()} input tokens`}
            {usage?.completion_tokens != null && ` · ${usage.completion_tokens.toLocaleString()} output tokens`}
            {usage?.prompt_tokens != null && usage.completion_tokens != null
              && ` · ${(usage.prompt_tokens + usage.completion_tokens).toLocaleString()} total tokens`}
          </p>}
        </div>
      </details>
      <form className="brain-composer" onSubmit={submit}>
        <label className="sr-only" htmlFor="brain-prompt">Message Shadow</label>
        <textarea id="brain-prompt" ref={composer} value={draft} placeholder="Message Shadow..." rows={1}
          aria-describedby="brain-input-hint" aria-invalid={Boolean(overLimit || draftError) || undefined}
          onChange={(event) => setDraft(event.target.value)} onKeyDown={handleEnter}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false }} />
        <div className="brain-composer-bar">
          <p id="brain-input-hint" data-invalid={Boolean(overLimit || draftError)}>
            {overLimit ? 'Shorten your message to 4,096 characters.'
              : draftError || (!eligible ? 'An eligible local model is required to send.'
                : 'Enter to send · Shift+Enter for a new line')}
          </p>
          {active ? <button type="button" className="secondary-button brain-action brain-stop" aria-label="Stop generation"
            onClick={() => { cancelGeneration(); composer.current?.focus({ preventScroll: true }) }}>
            <Square size={14} aria-hidden="true" /> Stop
          </button> : <button type="submit" className="primary-button brain-send" disabled={!canSend}
            aria-label="Send message" title="Send message">
            <ArrowUp size={20} aria-hidden="true" />
          </button>}
        </div>
      </form>
    </div>

    <dialog ref={confirmation} className="brain-confirmation" aria-labelledby="brain-confirm-title"
      aria-describedby="brain-confirm-description">
      <h2 id="brain-confirm-title">Start a new conversation?</h2>
      <p id="brain-confirm-description">This clears the current messages and draft.
        {active && ' Starting a new conversation cancels the active request.'}</p>
      <div>
        <button type="button" className="secondary-button" autoFocus
          onClick={() => confirmation.current?.close()}>Keep conversation</button>
        <button type="button" className="primary-button" onClick={startConversation}>Start new</button>
      </div>
    </dialog>
  </section>
}

function CopyResponse({ text }: { text: string }) {
  const [feedback, setFeedback] = useState<'copied' | 'failed'>()

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setFeedback('copied')
    } catch {
      setFeedback('failed')
    }
  }

  return <>
    <button type="button" className="secondary-button brain-copy" onClick={() => void copy()}>Copy response</button>
    <small role="status" aria-atomic="true">{feedback === 'copied' ? 'Response copied.'
      : feedback === 'failed' ? 'Could not copy response.' : ''}</small>
  </>
}
