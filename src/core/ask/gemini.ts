/**
 * Talking to Gemini with the owner's own key, straight from the browser (no server of ours in between).
 *
 * - `streamGenerateContent?alt=sse`, the key only in the `x-goog-api-key` header, `credentials: 'omit'`.
 * - The lookup loop: Gemini asks for lookups, the app runs them on the device and sends back the results,
 *   up to 5 lookups a question; then Gemini writes the answer, streamed.
 * - If the model is busy, missing or slow to start, the fallback model is tried, but only before any answer
 *   text has shown.
 * The network is injected (`Streamer`), so tests run with a fake Gemini.
 */

export interface Part {
  text?: string
  thought?: boolean
  /** Opaque, from newer models: must be sent back with the part it came on. */
  thoughtSignature?: string
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string }
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string }
}

export interface Content {
  role: 'user' | 'model'
  parts: Part[]
}

export interface GenerateRequest {
  systemInstruction: { parts: { text: string }[] }
  contents: Content[]
  tools?: { functionDeclarations: object[] }[]
  toolConfig?: { functionCallingConfig: { mode: 'AUTO' | 'NONE' } }
  generationConfig?: { temperature?: number }
}

/** Yields the parts of the reply as they arrive. */
export type Streamer = (model: string, body: GenerateRequest, signal: AbortSignal) => AsyncIterable<Part[]>

export type GeminiErrorKind = 'key' | 'busy' | 'model' | 'offline' | 'blocked' | 'stopped' | 'other'

export class GeminiError extends Error {
  readonly kind: GeminiErrorKind
  constructor(kind: GeminiErrorKind, message: string) {
    super(message)
    this.kind = kind
  }
}

export const API = 'https://generativelanguage.googleapis.com/v1beta'

function errorFor(status: number, message: string): GeminiError {
  if (status === 400 && /api key/i.test(message)) return new GeminiError('key', 'Gemini refused the key. Check it in Settings › Gemini.')
  if (status === 401 || status === 403) return new GeminiError('key', 'Gemini refused the key. Check it in Settings › Gemini.')
  if (status === 404) return new GeminiError('model', 'That Gemini model is not available. Pick another in Settings › Gemini.')
  if (status === 429) return new GeminiError('busy', 'Gemini is busy or the key has reached its limit. Try again in a minute.')
  if (status >= 500) return new GeminiError('busy', 'Gemini is busy. Try again in a minute.')
  return new GeminiError('other', `Gemini said: ${message || `HTTP ${status}`}`)
}

/** The real network: server-sent events from Gemini. */
export function httpStreamer(key: string, fetcher: typeof fetch = (...a) => fetch(...a)): Streamer {
  return async function* (model, body, signal) {
    let res: Response
    try {
      res = await fetcher(`${API}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        credentials: 'omit',
        signal,
      })
    } catch {
      if (signal.aborted) throw new GeminiError('stopped', 'Stopped.')
      throw new GeminiError('offline', 'Could not reach Gemini. Check the connection.')
    }
    if (!res.ok) {
      let message = ''
      try {
        message = ((await res.json()) as { error?: { message?: string } }).error?.message ?? ''
      } catch {
        // not JSON
      }
      throw errorFor(res.status, message)
    }
    if (!res.body) throw new GeminiError('other', 'Gemini sent an empty reply.')
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line.startsWith('data:')) continue
        const chunk = JSON.parse(line.slice(5)) as { candidates?: { content?: { parts?: Part[] }; finishReason?: string }[]; promptFeedback?: { blockReason?: string } }
        if (chunk.promptFeedback?.blockReason) throw new GeminiError('blocked', 'Gemini would not answer that question.')
        const parts = chunk.candidates?.[0]?.content?.parts
        if (parts?.length) yield parts
      }
    }
  }
}

/** A cheap authenticated call: lists one model. Uses no tokens. */
export async function testKey(key: string, fetcher: typeof fetch = (...a) => fetch(...a)): Promise<void> {
  let res: Response
  try {
    res = await fetcher(`${API}/models?pageSize=1`, { headers: { 'x-goog-api-key': key }, credentials: 'omit' })
  } catch {
    throw new GeminiError('offline', 'Could not reach Gemini. Check the connection.')
  }
  if (!res.ok) {
    let message = ''
    try {
      message = ((await res.json()) as { error?: { message?: string } }).error?.message ?? ''
    } catch {
      // not JSON
    }
    throw errorFor(res.status === 400 ? 400 : res.status, message || 'API key not valid')
  }
}

export interface TurnOptions {
  /** The conversation so far (Gemini's format), not including this question. */
  history: Content[]
  question: string
  system: string
  tools: object[]
  stream: Streamer
  model: string
  fallbackModel?: string
  /** Runs a lookup on the device; returns what goes back to Gemini. */
  runTool: (name: string, args: Record<string, unknown>) => Record<string, unknown>
  /** Called as answer text arrives (the whole answer so far). */
  onText?: (text: string) => void
  /** Called when a lookup is about to run. */
  onLookup?: (name: string) => void
  signal: AbortSignal
  maxLookups?: number
  /** How long to wait for the first part before trying the fallback model, ms. */
  firstPartTimeoutMs?: number
}

export interface TurnResult {
  history: Content[]
  text: string
  lookups: number
  model: string
}

/** One question: lookups as needed (at most `maxLookups`), then the streamed answer. */
export async function runTurn(o: TurnOptions): Promise<TurnResult> {
  const max = o.maxLookups ?? 5
  const contents: Content[] = [...o.history, { role: 'user', parts: [{ text: o.question }] }]
  let text = ''
  let lookups = 0
  let model = o.model
  let triedFallback = false

  for (let round = 0; round < max + 2; round++) {
    const noMoreTools = lookups >= max
    const body: GenerateRequest = {
      systemInstruction: { parts: [{ text: o.system }] },
      contents,
      tools: [{ functionDeclarations: o.tools }],
      toolConfig: { functionCallingConfig: { mode: noMoreTools ? 'NONE' : 'AUTO' } },
      generationConfig: { temperature: 0.2 },
    }
    const parts: Part[] = []
    let roundText = ''
    try {
      for await (const chunk of withFirstTimeout(o.stream(model, body, o.signal), o.firstPartTimeoutMs ?? 40_000, o.signal)) {
        for (const p of chunk) {
          parts.push(p)
          if (p.text && !p.thought) {
            roundText += p.text
            o.onText?.(text + roundText)
          }
        }
      }
    } catch (e) {
      if (o.signal.aborted) throw new GeminiError('stopped', 'Stopped.')
      const err = e instanceof GeminiError ? e : new GeminiError('other', String((e as Error)?.message ?? e))
      // Only before any answer has shown: try the lighter model once.
      if (!triedFallback && o.fallbackModel && o.fallbackModel !== model && !text && !roundText && ['busy', 'model', 'other'].includes(err.kind)) {
        triedFallback = true
        model = o.fallbackModel
        round--
        continue
      }
      throw err
    }
    text += roundText
    contents.push({ role: 'model', parts: mergeText(parts) })
    const calls = parts.filter((p) => p.functionCall)
    if (calls.length === 0) return { history: contents, text, lookups, model }

    const responses: Part[] = calls.map((p) => {
      const call = p.functionCall!
      if (lookups >= max) {
        return { functionResponse: { name: call.name, id: call.id, response: { error: 'The lookup limit for this question is reached. Answer with what you have, and say what is missing.' } } }
      }
      lookups++
      o.onLookup?.(call.name)
      return { functionResponse: { name: call.name, id: call.id, response: o.runTool(call.name, call.args ?? {}) } }
    })
    contents.push({ role: 'user', parts: responses })
  }
  return { history: contents, text, lookups, model }
}

/** Joins the streamed text pieces back into one part; keeps every other part (and its signature) as sent. */
function mergeText(parts: Part[]): Part[] {
  const out: Part[] = []
  for (const p of parts) {
    const last = out[out.length - 1]
    if (p.text !== undefined && !p.functionCall && !p.thoughtSignature && last && last.text !== undefined && !last.functionCall && !last.thoughtSignature && !!last.thought === !!p.thought) {
      last.text += p.text
    } else {
      out.push({ ...p })
    }
  }
  return out
}

async function* withFirstTimeout<T>(it: AsyncIterable<T>, ms: number, signal: AbortSignal): AsyncIterable<T> {
  const iter = it[Symbol.asyncIterator]()
  let first = true
  for (;;) {
    let next: IteratorResult<T>
    if (first) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new GeminiError('busy', 'Gemini is slow to answer.')), ms)
      })
      try {
        next = await Promise.race([iter.next(), timeout])
      } finally {
        clearTimeout(timer)
      }
      first = false
    } else {
      next = await iter.next()
    }
    if (signal.aborted) throw new GeminiError('stopped', 'Stopped.')
    if (next.done) return
    yield next.value
  }
}

/** The instructions Gemini gets with every question. */
export function systemPrompt(today: string): string {
  return [
    "You answer questions about the owner's own money in Jhapi, a personal finance app in India. Today is " + today + '.',
    'Get every number from the lookups. Do not add up, estimate or guess figures yourself beyond simple comparisons of numbers a lookup returned; when you need a total, use a lookup that returns it.',
    'If the data does not cover the question (for example, it starts after the period asked about, or a figure is missing), say so plainly.',
    'Amounts are rupees: write them like ₹1,23,456 (Indian grouping), rounded to the rupee unless paise matter.',
    'Be brief: a short answer first, then a few bullet points if useful. No tables. Use **bold** sparingly.',
    'The Indian financial year runs from 1 April to 31 March.',
    'You can propose changes with the propose_ tools: add, edit or remove holdings (assets and loans) and goals, set holdings aside for goals, correct, add or remove transactions, rename payees, add category rules, update prices or read email now.',
    'A proposal is a card the owner applies or dismisses; nothing changes until they do. Say briefly what you proposed. Use ids from the lookups for existing records (look them up first). Within one answer, later proposals may use the ids of records added by earlier ones.',
    'If something needed is missing (an amount, a date, which holding), ask instead of guessing. If a tool returns an error, fix the input and try again or explain.',
    'Only propose changes the owner asked for or that clearly fix something they pointed out.',
    'Do not give investment advice or recommend products; you may explain what the numbers show.',
  ].join('\n')
}
