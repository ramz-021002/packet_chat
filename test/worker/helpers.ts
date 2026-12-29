import { env, exports } from 'cloudflare:workers'
import { buildSampleCapture } from '../../scripts/sampleCapture'
import { buildDigest } from '../../src/client/capture/buildDigest'
import { computeFlags } from '../../src/client/capture/flags'
import { parsePcapFileToGraph } from '../../src/client/capture/pcapGraph'

const graph = parsePcapFileToGraph(buildSampleCapture())
const digest = buildDigest(graph, computeFlags(graph), new Date('2026-01-15T12:00:00Z'))

/** A fresh copy each time, so a test can break it on purpose. */
export const sampleDigest = () => structuredClone(digest)

export function newAgent() {
  const name = crypto.randomUUID()
  return { name, stub: env.PacketAgent.getByName(name) }
}

const ORIGIN = 'https://app.test'

export function fetchApp(path: string, init: RequestInit = {}) {
  return exports.default.fetch(new Request(`${ORIGIN}${path}`, init))
}

interface ChatResponse {
  type: string
  id: string
  body: string
  done: boolean
  error?: boolean
}

export interface TestClient {
  send(frame: unknown): void
  /** Resolves with the code when the server closes the connection. */
  closed: Promise<number>
  /** Sends one question and waits for the end of the answer. */
  ask(text: string, message?: object): Promise<{ refused: boolean; body: string }>
  /** Calls an agent method over the socket. */
  call(method: string, ...args: unknown[]): Promise<{ success: boolean; result?: unknown; error?: string }>
}

/** Opens a session the way the browser does, through the Worker. */
export async function connect(name: string, visitor = crypto.randomUUID()): Promise<TestClient> {
  const response = await fetchApp(`/agents/packet-agent/${name}`, {
    headers: { Upgrade: 'websocket', Origin: ORIGIN, 'CF-Connecting-IP': visitor },
  })
  const socket = response.webSocket
  if (!socket) throw new Error(`No WebSocket, status ${response.status}`)
  socket.accept()

  const send = (frame: unknown) => socket.send(typeof frame === 'string' ? frame : JSON.stringify(frame))
  const closed = new Promise<number>((resolve) => socket.addEventListener('close', (event) => resolve(event.code)))
  return {
    send,
    closed,
    call: (method, ...args) =>
      new Promise((resolve) => {
        const id = crypto.randomUUID()
        const listen = (event: MessageEvent) => {
          const frame = JSON.parse(String(event.data))
          if (frame.type !== 'rpc' || frame.id !== id) return
          socket.removeEventListener('message', listen)
          resolve(frame)
        }
        socket.addEventListener('message', listen)
        send({ type: 'rpc', id, method, args })
      }),
    ask: (text, message) =>
      new Promise((resolve) => {
        const id = crypto.randomUUID()
        let body = ''
        const listen = (event: MessageEvent) => {
          const frame = JSON.parse(String(event.data)) as ChatResponse
          if (frame.type !== 'cf_agent_use_chat_response' || frame.id !== id) return
          body += frame.body
          if (!frame.done) return
          socket.removeEventListener('message', listen)
          resolve({ refused: frame.error === true, body })
        }
        socket.addEventListener('message', listen)
        send(chatFrame([{ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }], ...message }], id))
      }),
  }
}

export function chatFrame(messages: unknown[], id: string = crypto.randomUUID(), extra: object = {}) {
  return {
    type: 'cf_agent_use_chat_request',
    id,
    init: { method: 'POST', body: JSON.stringify({ messages, trigger: 'submit-message', ...extra }) },
  }
}
