import { useAgentChat } from '@cloudflare/ai-chat/react'
import { useAgent } from 'agents/react'
import { getToolName, isToolUIPart, type UIMessage } from 'ai'
import { Component, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { MAX_MESSAGE_LENGTH } from '../shared/chat'
import type { CaptureStatus, Digest } from '../shared/digest'
import { formatBytes } from '../shared/format'
import { hasSavedCapture, setHasSavedCapture } from '../lib/session'
import { formatArguments, statesNumbers } from '../lib/toolText'
import { Answer } from './Answer'
import { ToolResult } from './ToolResult'

const SUGGESTIONS = [
  'Which host is sending the most data, and where?',
  'Is anything here scanning the network?',
  'Explain the high severity flags.',
  'What should I look at first?',
]

const TOOL_LABELS: Record<string, string> = {
  getCaptureSummary: 'Capture summary',
  listTopHosts: 'Top hosts',
  getHost: 'Host details',
  listFlows: 'Flows',
  listFlags: 'Flags',
  getPortActivity: 'Port activity',
  getTimeline: 'Timeline',
}

const UNREACHABLE_AFTER_MS = 6000

interface Props {
  sessionId: string
  /** The capture opened on this page, or null when there is only a saved one. */
  digest: Digest | null
  /** Every address in the open capture. */
  openIps: Set<string> | null
  onSelectIp: ((ip: string) => void) | null
  onTrySample: () => void
  onNewSession: () => void
  onDeleted: () => void
}

/** Docked beside the page on wide screens. On narrow ones it slides over the page. */
export function ChatPanel(props: Props) {
  const { sessionId, digest, onSelectIp, onTrySample, onNewSession, onDeleted } = props
  const [open, setOpen] = useState(false)
  const [deleted, setDeleted] = useState(false)
  const active = digest !== null || (hasSavedCapture() && !deleted)

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <>
      <button type="button" className="chat-open" aria-expanded={open} onClick={() => setOpen(true)}>
        Ask the capture
      </button>
      {open && <div className="chat-backdrop" onClick={() => setOpen(false)} />}
      <aside className={`chat-dock${open ? ' is-open' : ''}`} aria-label="Chat about this capture">
        <button type="button" className="chat-close" aria-label="Close chat" onClick={() => setOpen(false)}>
          ×
        </button>
        {active ? (
          <ChatErrorBoundary key={sessionId}>
            <Suspense fallback={<p className="chat-empty">Loading your session...</p>}>
              <Chat
                {...props}
                onSelectIp={
                  onSelectIp &&
                  ((ip) => {
                    setOpen(false)
                    onSelectIp(ip)
                  })
                }
                onNewSession={() => {
                  setDeleted(false)
                  onNewSession()
                }}
                onDeleted={() => {
                  setDeleted(true)
                  onDeleted()
                }}
              />
            </Suspense>
          </ChatErrorBoundary>
        ) : (
          <div className="chat-empty">
            {deleted && <p role="status">Your data was deleted from the server.</p>}
            <h2>Ask the capture</h2>
            <p>Open a .pcap file, then ask about it in plain language. Try the sample to see how it works.</p>
            <button type="button" className="upload-button" onClick={onTrySample}>
              Try a sample
            </button>
            <PrivacyNote />
          </div>
        )}
      </aside>
    </>
  )
}

function PrivacyNote() {
  return (
    <p className="chat-privacy">
      Only addresses, ports, counts and flags are sent. The file and packet contents stay in your browser.
    </p>
  )
}

type ChatProps = Omit<Props, 'onTrySample'>

function Chat({ sessionId, digest, openIps, onSelectIp, onNewSession, onDeleted }: ChatProps) {
  const [connected, setConnected] = useState(false)
  const [status, setStatus] = useState<CaptureStatus | null>(null)
  const [notice, setNotice] = useState('')
  const [draft, setDraft] = useState('')
  const [unreachable, setUnreachable] = useState(false)
  const logRef = useRef<HTMLDivElement | null>(null)
  // Follow new text only until the reader scrolls up.
  const following = useRef(true)
  const lastScrollTop = useRef(0)

  const agent = useAgent({
    agent: 'PacketAgent',
    name: sessionId,
    maxReconnectionDelay: 30_000,
    onOpen: () => setConnected(true),
    onClose: () => setConnected(false),
  })
  const chat = useAgentChat({ agent, syncMessagesToServer: false })
  const { messages, sendMessage, stop, error, clearError } = chat
  const busy = chat.status === 'submitted' || chat.isStreaming

  // Send the digest of a newly opened capture, or ask what the session already holds.
  const { call } = agent
  useEffect(() => {
    let current = true
    const request = digest ? call<CaptureStatus>('loadCapture', [digest]) : call<CaptureStatus>('getStatus')
    request.then(
      (next) => {
        if (!current) return
        setStatus(next)
        setHasSavedCapture(next.loaded)
        setNotice('')
      },
      (reason: unknown) => {
        if (current) setNotice(messageOf(reason, 'Could not reach the session. Reload the page to try again.'))
      },
    )
    return () => {
      current = false
    }
  }, [digest, call])

  useEffect(() => {
    const log = logRef.current
    if (log && following.current) log.scrollTop = log.scrollHeight
  }, [messages, busy, error])

  function trackScroll(log: HTMLDivElement) {
    // Only moving up stops following. New text also adds distance from the bottom, but nobody scrolled.
    if (log.scrollHeight - log.clientHeight - log.scrollTop < 8) following.current = true
    else if (log.scrollTop < lastScrollTop.current) following.current = false
    lastScrollTop.current = log.scrollTop
  }

  // A refused WebSocket gives the page no reason, so after a while explain what it may be.
  useEffect(() => {
    if (connected) return
    const timer = setTimeout(() => setUnreachable(true), UNREACHABLE_AFTER_MS)
    return () => {
      clearTimeout(timer)
      setUnreachable(false)
    }
  }, [connected])

  const knownIps = useMemo(() => {
    if (!status?.loaded) return null
    return new Set([...status.hostIps, ...(openIps ?? [])])
  }, [status, openIps])

  const canAsk = connected && !busy && status?.loaded === true

  function ask(question: string) {
    const text = question.trim()
    if (!text || !canAsk) return
    clearError()
    setDraft('')
    following.current = true
    void sendMessage({ text })
  }

  async function deleteData() {
    if (!window.confirm('Delete the capture summary and this conversation from the server? This cannot be undone.')) {
      return
    }
    try {
      await call<CaptureStatus>('clearSession')
      chat.clearHistory()
      setHasSavedCapture(false)
      onDeleted()
    } catch (reason) {
      setNotice(messageOf(reason, 'Could not delete the data. Try again.'))
    }
  }

  return (
    <>
      <header className="chat-header">
        <h2>Ask the capture</h2>
        <div className="chat-header-actions">
          <button type="button" onClick={onNewSession}>
            New session
          </button>
          <button type="button" onClick={() => void deleteData()} disabled={!connected}>
            Delete my data
          </button>
        </div>
        <p className={`chat-status${connected && status?.loaded ? ' is-ready' : ''}`}>
          {describeStatus(status, connected)}
        </p>
      </header>

      <div
        className="chat-log"
        ref={logRef}
        onScroll={(event) => trackScroll(event.currentTarget)}
        role="log"
        aria-label="Conversation"
        tabIndex={0}
      >
        {messages.length === 0 && status?.loaded && (
          <div className="chat-start">
            <p>Every answer comes from the capture&apos;s own data, and you can open the rows behind it.</p>
            <ul>
              {SUGGESTIONS.map((suggestion) => (
                <li key={suggestion}>
                  <button type="button" disabled={!canAsk} onClick={() => ask(suggestion)}>
                    {suggestion}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {messages.map((message) => (
          <Message key={message.id} message={message} knownIps={knownIps} onSelectIp={onSelectIp} />
        ))}
        {busy && <p className="chat-working">{describeProgress(messages.at(-1))}</p>}
        {error && (
          <p className="chat-error" role="alert">
            {messageOf(error, 'Something went wrong. Try again.')}
          </p>
        )}
        {notice && (
          <p className="chat-error" role="alert">
            {notice}
          </p>
        )}
        {unreachable && (
          <p className="chat-error" role="alert">
            The chat cannot be reached right now. Today&apos;s free limit may be used up, or the connection failed.
            It keeps trying, and the rest of the page still works.
          </p>
        )}
      </div>

      <form
        className="chat-form"
        onSubmit={(event) => {
          event.preventDefault()
          ask(draft)
        }}
      >
        <textarea
          rows={1}
          value={draft}
          maxLength={MAX_MESSAGE_LENGTH}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            // Enter sends and Shift+Enter adds a line. Enter that picks a word in an input method does neither.
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            ask(draft)
          }}
          placeholder="Ask about this capture"
          aria-label="Your question"
          disabled={!status?.loaded}
        />
        {busy ? (
          <button type="button" onClick={() => void stop()}>
            Stop
          </button>
        ) : (
          <button type="submit" disabled={!canAsk || draft.trim() === ''}>
            Ask
          </button>
        )}
      </form>
      <PrivacyNote />
    </>
  )
}

function Message({
  message,
  knownIps,
  onSelectIp,
}: { message: UIMessage } & Pick<Props, 'onSelectIp'> & { knownIps: Set<string> | null }) {
  const text = message.parts
    .flatMap((part) => (part.type === 'text' && part.text.trim() ? [part.text] : []))
    .join('\n\n')
  if (message.role === 'user') {
    return <div className="chat-question">{text}</div>
  }

  const tools = message.parts.filter(isToolUIPart)
  const names = [...new Set(tools.map((part) => toolLabel(getToolName(part))))]
  return (
    <div className="chat-reply">
      {text && <Answer text={text} knownIps={knownIps} onSelectIp={onSelectIp} />}
      {tools.length === 0 && statesNumbers(text) && (
        <p className="chat-unchecked">Nothing was looked up for this answer. Check its numbers before you rely on them.</p>
      )}
      {tools.length > 0 && (
        <details className="chat-sources">
          <summary>
            Based on <strong>{names.join(', ')}</strong>
          </summary>
          {tools.map((part) => (
            <section key={part.toolCallId}>
              <h3>
                {toolLabel(getToolName(part))}
                <span>{formatArguments(part.input)}</span>
              </h3>
              {part.state === 'output-available' && <ToolResult value={part.output} />}
              {part.state === 'output-error' && <p>This lookup failed: {part.errorText}</p>}
            </section>
          ))}
        </details>
      )}
    </div>
  )
}

function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name
}

function describeProgress(last: UIMessage | undefined): string {
  const part = last?.role === 'assistant' ? last.parts.at(-1) : undefined
  if (part && isToolUIPart(part)) return `Checking ${toolLabel(getToolName(part)).toLowerCase()}`
  return part?.type === 'text' ? 'Writing' : 'Thinking'
}

function describeStatus(status: CaptureStatus | null, connected: boolean): string {
  if (!connected) return status ? 'Reconnecting...' : 'Connecting...'
  if (!status) return 'Reading the capture...'
  if (!status.loaded || !status.summary) return 'No capture loaded'
  const { totalPackets, hosts, bytes } = status.summary
  return `${totalPackets.toLocaleString()} packets, ${hosts.toLocaleString()} hosts, ${formatBytes(bytes)}`
}

function messageOf(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback
}

/** Keeps the rest of the page working if the chat cannot load. */
class ChatErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (this.state.failed) {
      return (
        <p className="chat-empty" role="alert">
          The chat could not load. Today&apos;s free limit may be used up, or the connection failed. The rest of
          the page still works.
        </p>
      )
    }
    return this.props.children
  }
}
