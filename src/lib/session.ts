import { z } from 'zod'

const KEY = 'packet-chat-session'
const uuid = z.uuid()

/**
 * The session name is a random UUID, and knowing it is what gives access to the
 * session. It stays in this browser and is never shown or put in a link.
 */
export function getSessionId(): string {
  const saved = uuid.safeParse(localStorage.getItem(KEY))
  return saved.success ? saved.data : startNewSession()
}

export function startNewSession(): string {
  const id = crypto.randomUUID()
  localStorage.setItem(KEY, id)
  return id
}
