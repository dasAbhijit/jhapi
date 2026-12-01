/**
 * The Ask conversation, kept in memory on this device until New chat or a reload. Not saved to the sheet.
 * Module-level so it survives switching tabs; components subscribe to it.
 */
import { useSyncExternalStore } from 'react'
import type { Content, Streamer } from '../core/ask/gemini'
import type { AskLink, Seen, Suggestion } from '../core/ask/lookups'

export type SuggestionState = 'open' | 'applied' | 'dismissed'

export interface AskMessage {
  id: string
  role: 'user' | 'answer'
  text: string
  /** Answers only. */
  seen: Seen[]
  links: AskLink[]
  suggestions: { s: Suggestion; state: SuggestionState }[]
  /** While the answer streams: the lookup running now. */
  working?: string
  done: boolean
  error?: string
  model?: string
}

export interface AskSession {
  messages: AskMessage[]
  /** The conversation in Gemini's format. */
  history: Content[]
  /** What the owner did with suggestions since the last question, told to Gemini with the next one. */
  notes: string[]
  /** A question is being answered. It keeps going when the owner switches tabs. */
  running: boolean
}

let session: AskSession = { messages: [], history: [], notes: [], running: false }
/** The answer in progress, so Stop works from any visit to the Ask tab. Not tied to the screen. */
let controller: AbortController | null = null

/** Starts a question: returns its signal, or null if one is already running. */
export function startRun(): AbortSignal | null {
  if (controller) return null
  controller = new AbortController()
  setSession((s) => ({ ...s, running: true }))
  return controller.signal
}

export function endRun() {
  controller = null
  setSession((s) => ({ ...s, running: false }))
}

export function stopRun() {
  controller?.abort()
}
const listeners = new Set<() => void>()

export function getSession(): AskSession {
  return session
}

export function setSession(next: AskSession | ((s: AskSession) => AskSession)) {
  session = typeof next === 'function' ? next(session) : next
  listeners.forEach((l) => l())
}

export function updateMessage(id: string, change: (m: AskMessage) => AskMessage) {
  setSession((s) => ({ ...s, messages: s.messages.map((m) => (m.id === id ? change(m) : m)) }))
}

let fakeNetwork: Streamer | null = null

/** Tests only: answer with a fake Gemini instead of the network. */
export function setTestStreamer(s: Streamer | null) {
  fakeNetwork = s
}

export function testStreamer(): Streamer | null {
  return fakeNetwork
}

export function resetSession() {
  controller?.abort()
  controller = null
  setSession({ messages: [], history: [], notes: [], running: false })
}

export function useAskSession(): AskSession {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => session,
  )
}
