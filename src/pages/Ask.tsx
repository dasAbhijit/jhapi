import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { GeminiError, httpStreamer, runTurn, systemPrompt } from '../core/ask/gemini'
import { runLookup, toolDeclarations, type AskData, type Suggestion } from '../core/ask/lookups'
import { formatRupees } from '../core/money'
import { getSession, resetSession, setSession, testStreamer, updateMessage, useAskSession, type AskMessage } from '../data/askSession'
import { FALLBACK_MODEL } from '../data/localStore'
import { useStore } from '../data/storeContext'
import { todayIST } from '../data/summary'
import { AnswerText } from '../ui/AnswerText'
import { NotConnected } from '../ui/bits'

const CHIPS = [
  'How much did I spend on food this month, compared with last month?',
  'What are my regular payments and subscriptions?',
  'How did my portfolio do this week?',
  'Am I on track for my goals?',
  'Who did I pay the most last month?',
]

const LOOKUP_LABEL: Record<string, string> = {
  today: 'Dates and data range',
  spending_by: 'Spending totals',
  find_transactions: 'Transactions',
  recurring_payments: 'Regular payments',
  holdings_summary: 'Holdings',
  loans_summary: 'Loans',
  goals_summary: 'Goals',
  portfolio_changes: 'Portfolio changes',
  suggest_category: 'Suggested category',
  suggest_display_name: 'Suggested name',
}

let nextId = 0
const id = () => `m${Date.now().toString(36)}${(nextId++).toString(36)}`

function Intro({ onDone }: { onDone: () => void }) {
  return (
    <section className="card stack" aria-labelledby="ask-intro">
      <h2 id="ask-intro">What Gemini sees</h2>
      <p className="muted">
        Ask sends your question to Google's Gemini with your own key. Gemini does not get your data in bulk: it asks for lookups (spending by category, your holdings, your goals…), Jhapi works them out on this device, and only those results go to Gemini.
      </p>
      <ul className="tight">
        <li><strong>Sent:</strong> dates, amounts, payee display names, categories, bank names without numbers, holding and goal names, and totals worked out from them.</li>
        <li><strong>Never sent:</strong> account or card numbers, reference numbers, balances, notes, email text, your sheet's address or secret code.</li>
        <li>Under every answer, <em>What Gemini saw</em> lists each lookup and how many rows went out.</li>
      </ul>
      <p className="banner warn stacked">
        <span>On Gemini's free tier, Google may use what is sent to improve its products, and people may read it. Turning on billing for the key's Google Cloud project stops that. A key made just for Jhapi is best.</span>
      </p>
      <button type="button" className="btn primary" onClick={onDone}>Got it</button>
    </section>
  )
}

function SuggestionCard({ s, state, onApply, onDismiss }: { s: Suggestion; state: string; onApply: () => void; onDismiss: () => void }) {
  const nav = useNavigate()
  const what =
    s.kind === 'category'
      ? `Move ${s.txnIds.length} transaction${s.txnIds.length === 1 ? '' : 's'} from ${s.payee} (${formatRupees(s.totalPaise)}) to ${s.category}${s.rule ? ', and file future ones there too' : ''}.`
      : `Show ${s.payee} as “${s.showAs}” (${s.rows} transaction${s.rows === 1 ? '' : 's'}). The bank's name stays underneath.`
  return (
    <div className="suggestion" role="group" aria-label="Suggested change">
      <strong>Suggested change</strong>
      <span>{what}</span>
      {state === 'open' ? (
        <span className="btn-row">
          <button type="button" className="btn primary small" onClick={onApply}>Apply</button>
          <button type="button" className="btn small" onClick={() => nav(`/transactions?q=${encodeURIComponent(s.payee)}`)}>Review in Transactions</button>
          <button type="button" className="btn small" onClick={onDismiss}>Dismiss</button>
        </span>
      ) : (
        <span className={state === 'applied' ? 'pos-text' : 'muted'}>{state === 'applied' ? 'Applied. It syncs to your sheet like any edit.' : 'Dismissed.'}</span>
      )}
    </div>
  )
}

function Answer({ m, onApply, onDismiss }: { m: AskMessage; onApply: (sid: string) => void; onDismiss: (sid: string) => void }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="bubble answer" aria-live={m.done ? undefined : 'polite'}>
      {m.text ? <AnswerText text={m.text} /> : !m.error && <p className="muted">{m.working ? `Looking up: ${LOOKUP_LABEL[m.working] ?? m.working}…` : 'Thinking…'}</p>}
      {m.error && <p className="banner err" role="alert">{m.error}{m.error.includes('Settings') && <> <Link to="/settings">Open Settings</Link></>}</p>}
      {m.links.map((l) => (
        <Link key={l.q} className="btn small" to={`/transactions?q=${encodeURIComponent(l.q)}`}>{l.label}</Link>
      ))}
      {m.suggestions.map(({ s, state }) => (
        <SuggestionCard key={s.id} s={s} state={state} onApply={() => onApply(s.id)} onDismiss={() => onDismiss(s.id)} />
      ))}
      {m.done && (
        <>
          {m.seen.length > 0 && (
            <details className="seen">
              <summary>What Gemini saw ({m.seen.length} lookup{m.seen.length === 1 ? '' : 's'})</summary>
              <ul className="tight">
                {m.seen.map((x, i) => (
                  <li key={i}>{LOOKUP_LABEL[x.name] ?? x.name}: {x.about} · {x.rows} row{x.rows === 1 ? '' : 's'}</li>
                ))}
              </ul>
            </details>
          )}
          {m.text && (
            <div className="answer-foot">
              <span className="muted small">Model output from your data{m.model ? ` (${m.model})` : ''}, not financial advice.</span>
              <button type="button" className="link-btn small" onClick={() => void navigator.clipboard?.writeText(m.text).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy'}</button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

export default function Ask() {
  const { config, data, gemini, setGemini, saveTxns, saveRule, setDisplayName } = useStore()
  const session = useAskSession()
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const end = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' })
  }, [session.messages])
  useEffect(() => () => abort.current?.abort(), [])

  if (!config) return <NotConnected />

  const ask = async (question: string) => {
    const q = question.trim()
    if (!q || busy || !data) return
    const today = todayIST()
    const answerId = id()
    const before = getSession()
    const notes = before.notes
    setSession((s) => ({
      ...s,
      notes: [],
      messages: [...s.messages, { id: id(), role: 'user', text: q, seen: [], links: [], suggestions: [], done: true }, { id: answerId, role: 'answer', text: '', seen: [], links: [], suggestions: [], done: false }],
    }))
    setDraft('')
    setBusy(true)
    const ctrl = new AbortController()
    abort.current = ctrl
    const askData: AskData = {
      transactions: data.transactions, holdings: data.holdings, goals: data.goals, names: data.names, netWorth: data.netWorth, fundBuys: data.fundBuys ?? [],
      lastInboxRun: data.lastInboxRun, pulledAt: data.pulledAt,
    }
    try {
      const r = await runTurn({
        history: before.history,
        question: notes.length ? `(${notes.join(' ')})\n\n${q}` : q,
        system: systemPrompt(today),
        tools: toolDeclarations(gemini.suggestions),
        stream: testStreamer() ?? httpStreamer(gemini.key),
        model: gemini.model,
        fallbackModel: FALLBACK_MODEL,
        signal: ctrl.signal,
        onText: (text) => updateMessage(answerId, (m) => ({ ...m, text, working: undefined })),
        onLookup: (name) => updateMessage(answerId, (m) => ({ ...m, working: name })),
        runTool: (name, args) => {
          const out = runLookup(name, args, askData, today)
          updateMessage(answerId, (m) => ({
            ...m,
            seen: [...m.seen, out.seen],
            links: out.link && !m.links.some((l) => l.q === out.link!.q) ? [...m.links, out.link] : m.links,
            suggestions: out.suggestion ? [...m.suggestions, { s: out.suggestion, state: 'open' }] : m.suggestions,
          }))
          return out.result as Record<string, unknown>
        },
      })
      setSession((s) => ({ ...s, history: r.history }))
      updateMessage(answerId, (m) => ({ ...m, text: r.text || m.text, done: true, working: undefined, model: r.model, error: r.text ? undefined : 'Gemini sent no answer. Try asking again.' }))
    } catch (e) {
      const msg = e instanceof GeminiError ? e.message : 'Something went wrong talking to Gemini.'
      updateMessage(answerId, (m) => ({ ...m, done: true, working: undefined, error: msg }))
    } finally {
      setBusy(false)
      abort.current = null
    }
  }

  const findSuggestion = (sid: string) => {
    for (const m of getSession().messages) for (const x of m.suggestions) if (x.s.id === sid) return { m, x }
    return null
  }
  const mark = (sid: string, state: 'applied' | 'dismissed', note: string) => {
    const hit = findSuggestion(sid)
    if (!hit) return
    setSession((s) => ({ ...s, notes: [...s.notes, note] }))
    updateMessage(hit.m.id, (m) => ({ ...m, suggestions: m.suggestions.map((y) => (y.s.id === sid ? { ...y, state } : y)) }))
  }
  const apply = (sid: string) => {
    const hit = findSuggestion(sid)
    if (!hit || !data) return
    const s = hit.x.s
    if (s.kind === 'category') {
      if (s.rule) {
        for (const c of s.counterparties) saveRule({ id: crypto.randomUUID(), contains: c, category: s.category, updatedAt: '', deleted: false }, true)
      }
      const ids = new Set(s.txnIds)
      saveTxns(data.transactions.filter((t) => ids.has(t.id)).map((t) => ({ ...t, category: s.category })))
      mark(sid, 'applied', `The owner applied your suggestion: ${s.payee} → ${s.category}.`)
    } else {
      setDisplayName(s.counterparty, s.showAs)
      mark(sid, 'applied', `The owner applied your suggestion: show ${s.payee} as ${s.showAs}.`)
    }
  }
  const dismiss = (sid: string) => {
    const hit = findSuggestion(sid)
    if (hit) mark(sid, 'dismissed', `The owner dismissed your suggestion about ${hit.x.s.payee}.`)
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void ask(draft)
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) {
      e.preventDefault()
      void ask(draft)
    }
  }

  if (!gemini.key) {
    return (
      <div className="page">
        <h1>Ask</h1>
        <section className="card stack">
          <p>Ask questions about your spending, payees, subscriptions, holdings, loans and goals, answered by Google's Gemini with your own API key.</p>
          <p className="muted">Add a Gemini key in Settings first. It stays on this device and is sent only to Gemini.</p>
          <Link className="btn primary" to="/settings#gemini">Add a Gemini key</Link>
        </section>
      </div>
    )
  }

  return (
    <div className="page ask">
      <div className="title-row">
        <h1>Ask</h1>
        {session.messages.length > 0 && (
          <button type="button" className="link-btn" disabled={busy} onClick={resetSession}>New chat</button>
        )}
      </div>
      <p className="status-line"><span className="dot ok" aria-hidden="true" />{busy ? 'Answering…' : `Ready · ${gemini.model}`}</p>

      {!gemini.seenIntro && <Intro onDone={() => setGemini({ ...gemini, seenIntro: true })} />}

      {session.messages.length === 0 && gemini.seenIntro && (
        <div className="chips" aria-label="Suggestions">
          {CHIPS.map((c) => (
            <button key={c} type="button" className="chip" onClick={() => void ask(c)}>{c}</button>
          ))}
        </div>
      )}

      <div className="thread">
        {session.messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="bubble user">{m.text}</div>
          ) : (
            <Answer key={m.id} m={m} onApply={apply} onDismiss={dismiss} />
          ),
        )}
        <div ref={end} />
      </div>

      {gemini.seenIntro && (
        <form className="composer" onSubmit={submit}>
          <textarea
            className="input"
            aria-label="Your question"
            placeholder="Ask about your money…"
            rows={Math.min(5, Math.max(1, draft.split('\n').length))}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKey}
          />
          {busy ? (
            <button type="button" className="btn" onClick={() => abort.current?.abort()}>Stop</button>
          ) : (
            <button type="submit" className="btn primary" disabled={!draft.trim()}>Send</button>
          )}
        </form>
      )}
    </div>
  )
}
