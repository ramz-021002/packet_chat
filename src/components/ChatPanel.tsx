import { useAgentChat } from '@cloudflare/ai-chat/react'
import { useAgent } from 'agents/react'
import { getToolName, isToolUIPart, type UIMessage } from 'ai'
import { Component, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { MAX_MESSAGE_LENGTH } from '../shared/chat'
import type { CaptureStatus, Digest } from '../shared/digest'
import { formatBytes } from '../shared/format'
import { Answer } from './Answer'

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

interface Props {
  sessionId: string
  /** The capture opened on this page, or null when there is only a saved one. */
  digest: Digest | null
  /** Every address in the open capture. */
  openIps: Set<string> | null
  onSelectIp: ((ip: string) => void) | null
  onNewSession: () => void
  onDeleted: () => void
}

export function ChatPanel(props: Props) {
  return (
    <section className="card chat-card" aria-label="Chat about this capture">
      <ChatErrorBoundary key={props.sessionId}>
        <Suspense fallback={<p>Loading your session...</p>}>
          <Chat {...props} />
        </Suspense>
      </ChatErrorBoundary>
    </section>
  )
}

function Chat({ sessionId, digest, openIps, onSelectIp, onNewSession, onDeleted }: Props) {
  const [connected, setConnected] = useState(false)
  const [status, setStatus] = useState<CaptureStatus | null>(null)
  const [notice, setNotice] = useState('')
  const [draft, setDraft] = useState('')
  const logRef = useRef<HTMLDivElement | null>(null)

  const agent = useAgent({
    agent: 'PacketAgent',
    name: sessionId,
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
        if (digest) setNotice('')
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
    if (log) log.scrollTop = log.scrollHeight
  }, [messages, busy, error])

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
    void sendMessage({ text })
  }

  async function deleteData() {
    if (!window.confirm('Delete the capture summary and this conversation from the server? This cannot be undone.')) {
      return
    }
    try {
      setStatus(await call<CaptureStatus>('clearSession'))
      chat.clearHistory()
      setNotice('Your data was deleted from the server.')
      onDeleted()
    } catch (reason) {
      setNotice(messageOf(reason, 'Could not delete the data. Try again.'))
    }
  }

  return (
    <>
      <div className="chat-header">
        <div>
          <h2>Ask about this capture</h2>
          <p>{describeStatus(status, digest !== null)}</p>
        </div>
        <div className="chat-header-actions">
          <button type="button" className="export-btn" onClick={onNewSession}>
            New session
          </button>
          <button type="button" className="export-btn" onClick={() => void deleteData()} disabled={!connected}>
            Delete my data
          </button>
        </div>
      </div>

      {notice && (
        <p className="status" role="status">
          {notice}
        </p>
      )}

      <div className="chat-log" ref={logRef} role="log" aria-label="Conversation">
        {messages.map((message) => (
          <Message key={message.id} message={message} knownIps={knownIps} onSelectIp={onSelectIp} />
        ))}
        {busy && <p className="chat-working">Working on it...</p>}
        {error && (
          <p className="status error" role="alert">
            {messageOf(error, 'Something went wrong. Try again.')}
          </p>
        )}
      </div>

      {status?.loaded && messages.length === 0 && (
        <div className="chat-suggestions">
          {SUGGESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              className="export-btn"
              disabled={!canAsk}
              onClick={() => ask(suggestion)}
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}

      <form
        className="chat-form"
        onSubmit={(event) => {
          event.preventDefault()
          ask(draft)
        }}
      >
        <input
          type="text"
          value={draft}
          maxLength={MAX_MESSAGE_LENGTH}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={status?.loaded ? 'Ask about hosts, ports, flags or timing' : 'Open a capture to start'}
          aria-label="Your question"
          disabled={!status?.loaded}
        />
        {busy ? (
          <button type="button" className="upload-button" onClick={() => void stop()}>
            Stop
          </button>
        ) : (
          <button type="submit" className="upload-button" disabled={!canAsk || draft.trim() === ''}>
            Ask
          </button>
        )}
      </form>
      <p className="chat-privacy">
        Only a summary is sent: addresses, ports, counts and flags. The file and packet contents stay in your
        browser. Answers come from an AI model, so check anything important.
      </p>
    </>
  )
}

function Message({
  message,
  knownIps,
  onSelectIp,
}: { message: UIMessage } & Pick<Props, 'onSelectIp'> & { knownIps: Set<string> | null }) {
  const text = message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
  if (message.role === 'user') {
    return <div className="chat-message chat-message--user">{text}</div>
  }

  const tools = message.parts.filter(isToolUIPart)
  return (
    <div className="chat-message">
      {tools.length > 0 && (
        <ul className="chat-tools" aria-label="Data used for this answer">
          {tools.map((part) => {
            const name = getToolName(part)
            const failed = part.state === 'output-error'
            return (
              <li key={part.toolCallId}>
                <details>
                  <summary>
                    {TOOL_LABELS[name] ?? name}
                    {describeArguments(part.input)}
                    {failed ? ' (failed)' : part.state === 'output-available' ? '' : ' (running)'}
                  </summary>
                  <pre>
                    {failed ? part.errorText : JSON.stringify(part.output ?? part.input ?? {}, null, 2)}
                  </pre>
                </details>
              </li>
            )
          })}
        </ul>
      )}
      {text && <Answer text={text} knownIps={knownIps} onSelectIp={onSelectIp} />}
    </div>
  )
}

function describeArguments(input: unknown): string {
  if (typeof input !== 'object' || input === null) return ''
  const used = Object.entries(input).filter(([, value]) => value !== null && value !== '')
  return used.length > 0 ? `: ${used.map(([key, value]) => `${key} ${String(value)}`).join(', ')}` : ''
}

function describeStatus(status: CaptureStatus | null, isOpen: boolean): string {
  if (!status) return 'Connecting to your session...'
  if (!status.loaded || !status.summary) return 'Open a .pcap file or try the sample to start.'
  const { totalPackets, hosts, bytes } = status.summary
  const size = `${totalPackets.toLocaleString()} packets, ${hosts.toLocaleString()} hosts, ${formatBytes(bytes)}`
  return isOpen
    ? `Ready: ${size}.`
    : `Restored from your last visit: ${size}. Open the file again to see its graph and packets.`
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
        <p className="status error" role="alert">
          The chat could not load. Reload the page to try again. The rest of the page still works.
        </p>
      )
    }
    return this.props.children
  }
}
