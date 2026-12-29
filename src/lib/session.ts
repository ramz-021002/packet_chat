import { z } from 'zod'

const KEY = 'packet-chat-session'
const SAVED_KEY = 'packet-chat-saved'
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
  setHasSavedCapture(false)
  return id
}

/**
 * Whether the server holds a capture for this session. Until it does, the page has
 * nothing to restore, so it does not connect and uses none of the daily allowance.
 */
export function hasSavedCapture(): boolean {
  return localStorage.getItem(SAVED_KEY) === 'yes'
}

export function setHasSavedCapture(saved: boolean): void {
  if (saved) localStorage.setItem(SAVED_KEY, 'yes')
  else localStorage.removeItem(SAVED_KEY)
}
