import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { GeminiError, httpStreamer, runTurn, systemPrompt } from '../core/ask/gemini'
import { runLookup, toolDeclarations, type AskData, type Suggestion } from '../core/ask/lookups'
import { endRun, getSession, resetSession, setSession, startRun, stopRun, testStreamer, updateMessage, useAskSession, type AskMessage } from '../data/askSession'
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
  propose_category: 'Proposed category',
  propose_display_name: 'Proposed name',
  propose_rule: 'Proposed rule',
  propose_transaction_edit: 'Proposed correction',
  propose_new_transaction: 'Proposed transaction',
  propose_holding: 'Proposed holding change',
  propose_goal: 'Proposed goal change',
  propose_goal_share: 'Proposed set-aside',
  propose_app_action: 'Proposed action',
}

/** Applies a proposal to the answer's working copy of the data, so later proposals can build on it. */
function foldIn(d: AskData, p: Suggestion) {
  for (const o of p.ops) {
    if (o.op === 'holding') d.holdings = [...d.holdings.filter((h) => h.id !== o.holding.id), o.holding]
    else if (o.op === 'goal') d.goals = [...d.goals.filter((g) => g.id !== o.goal.id), o.goal]
    else if (o.op === 'txns') {
      const ids = new Set(o.txns.map((t) => t.id))
      d.transactions = [...d.transactions.filter((t) => !ids.has(t.id)), ...o.txns]
    }
  }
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
        <li>Gemini can <strong>propose</strong> changes (add a holding or goal, set funds aside, correct a transaction, add a rule…). Each is a card; nothing changes until you tap <strong>Apply</strong>.</li>
      </ul>
      <p className="banner warn stacked">
        <span>On Gemini's free tier, Google may use what is sent to improve its products, and people may read it. Turning on billing for the key's Google Cloud project stops that. A key made just for Jhapi is best.</span>
      </p>
      <button type="button" className="btn primary" onClick={onDone}>Got it</button>
    </section>
  )
}

function SuggestionCard({ s, state, onApply, onDismiss }: { s: Suggestion; state: string; onApply: () => void; onDismiss: () => void }) {
  return (
    <div className="suggestion" role="group" aria-label={`Suggested change: ${s.title}`}>
      <strong>{s.title}</strong>
      <ul className="tight">
        {s.lines.map((l, i) => <li key={i}>{l}</li>)}
      </ul>
      {state === 'open' ? (
        <span className="btn-row">
          <button type="button" className="btn primary small" onClick={onApply}>Apply</button>
          {s.link && <Link className="btn small" to={s.link.to}>{s.link.label}</Link>}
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
      {m.done && m.suggestions.filter((x) => x.state === 'open').length > 1 && (
        <button type="button" className="btn primary small" onClick={() => m.suggestions.filter((x) => x.state === 'open').forEach((x) => onApply(x.s.id))}>
          Apply all {m.suggestions.filter((x) => x.state === 'open').length}
        </button>
      )}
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
  const { config, data, gemini, setGemini, saveTxns, saveRule, setDisplayName, saveHolding, saveGoal, refreshPrices, readInbox } = useStore()
  const session = useAskSession()
  const [draft, setDraft] = useState('')
  const end = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' })
  }, [session.messages])
  // Leaving the tab does not stop the answer: it is kept with the conversation, not the screen.
  const busy = session.running

  if (!config) return <NotConnected />

  const ask = async (question: string) => {
    const q = question.trim()
    if (!q || getSession().running || !data) return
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
    const signal = startRun()
    if (!signal) return
    // A working copy: each proposal in this answer builds on the ones before it (add a fund, then set it aside for a goal).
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
        signal,
        // Room for lookups plus a few proposals in one answer.
        maxLookups: 10,
        onText: (text) => updateMessage(answerId, (m) => ({ ...m, text, working: undefined })),
        onLookup: (name) => updateMessage(answerId, (m) => ({ ...m, working: name })),
        runTool: (name, args) => {
          const out = runLookup(name, args, askData, today)
          if (out.suggestion) foldIn(askData, out.suggestion)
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
      endRun()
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
    if (!hit || hit.x.state !== 'open') return
    for (const o of hit.x.s.ops) {
      if (o.op === 'holding') saveHolding(o.holding)
      else if (o.op === 'goal') saveGoal(o.goal)
      else if (o.op === 'txns') saveTxns(o.txns)
      else if (o.op === 'rule') saveRule(o.rule, o.applyToPast)
      else if (o.op === 'name') setDisplayName(o.counterparty, o.showAs)
      else if (o.op === 'prices') void refreshPrices()
      else if (o.op === 'inbox') void readInbox()
    }
    mark(sid, 'applied', `The owner applied: ${hit.x.s.title}.`)
  }
  const dismiss = (sid: string) => {
    const hit = findSuggestion(sid)
    if (hit) mark(sid, 'dismissed', `The owner dismissed: ${hit.x.s.title}.`)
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
            <button type="button" className="btn" onClick={stopRun}>Stop</button>
          ) : (
            <button type="submit" className="btn primary" disabled={!draft.trim()}>Send</button>
          )}
        </form>
      )}
    </div>
  )
}
