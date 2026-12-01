import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { GeminiError, testKey } from '../core/ask/gemini'
import { useLock, type Lock } from '../data/lockContext'
import { useStore } from '../data/storeContext'

const GUIDE = 'https://github.com/dasAbhijit/jhapi/blob/main/docs/admin/setup.md'

export default function Settings() {
  const { config, connect, disconnect, data, sync, syncing, readInbox, readingInbox, error, saveRule, setDisplayName } = useStore()
  const lock = useLock()
  const rules = (data?.rules ?? []).filter((r) => !r.deleted)
  const names = (data?.names ?? []).filter((a) => !a.deleted).sort((a, b) => a.showAs.localeCompare(b.showAs))
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setErr(null)
    setBusy(true)
    try {
      await connect(url, token)
      setUrl('')
      setToken('')
    } catch (x) {
      setErr((x as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const fmt = (iso: string) => (iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'not yet')

  return (
    <div className="page">
      <h1>Settings</h1>
      <section className="card stack">
        <h2>Your Jhapi sheet</h2>
        {config ? (
          <>
            <p className="muted">
              Connected. Bank emails are read by the sheet's script every 10 minutes, and this app pulls the sheet every time it opens.
            </p>
            <ul className="plain">
              <li className="kv"><span>Last synced</span><strong>{fmt(data?.pulledAt ?? '')}</strong></li>
              <li className="kv"><span>Bank emails last read</span><strong>{fmt(data?.lastInboxRun ?? '')}</strong></li>
              <li className="kv"><span>Transactions in the sheet</span><strong>{data?.transactions.length ?? 0}</strong></li>
            </ul>
            {error && <p className="banner err" role="alert">{error}</p>}
            {(data?.problems.length ?? 0) > 0 && (
              <details>
                <summary>{data!.problems.length} row(s) in the sheet could not be read</summary>
                <ul>{data!.problems.map((p) => <li key={p}>{p}</li>)}</ul>
              </details>
            )}
            <div className="btn-row">
              <button type="button" className="btn" disabled={syncing} onClick={() => void sync()}>{syncing ? 'Syncing…' : 'Sync now'}</button>
              <button type="button" className="btn" disabled={readingInbox} onClick={() => void readInbox()}>{readingInbox ? 'Reading…' : 'Read bank emails now'}</button>
            </div>
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                if (window.confirm('Disconnect this device? The sheet keeps all data; this device forgets the address and code.')) disconnect()
              }}
            >
              Disconnect this device
            </button>
          </>
        ) : (
          <form className="stack" onSubmit={submit}>
            <p className="muted">
              Paste the web app URL and secret code from your Jhapi sheet. First time? Follow the <a href={GUIDE} target="_blank" rel="noreferrer">setup guide</a> (about 10 minutes on a laptop).
            </p>
            <label className="field">
              <span>Web app URL</span>
              <input className="input" type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="https://script.google.com/macros/s/…/exec" value={url} onChange={(e) => setUrl(e.target.value)} required />
            </label>
            <label className="field">
              <span>Secret code</span>
              <input className="input" type="password" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} required />
            </label>
            {err && <p className="banner err" role="alert">{err}</p>}
            <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
          </form>
        )}
      </section>
      {config && (
        <section className="card stack">
          <h2>Category rules</h2>
          <p className="muted">New bank emails whose payee contains the text get the category. Add one from any transaction (“Always use…”), or in the sheet's Rules tab.</p>
          {rules.length === 0 ? (
            <p className="muted">No rules yet.</p>
          ) : (
            <ul className="plain">
              {rules.map((r) => (
                <li key={r.id} className="kv">
                  <span>“{r.contains}” → <strong>{r.category}</strong></span>
                  <button type="button" className="link-btn" aria-label={`Remove rule for ${r.contains}`} onClick={() => saveRule({ ...r, deleted: true })}>Remove</button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {config && (
        <section className="card stack">
          <h2>Display names</h2>
          <p className="muted">Names you chose in place of the bank's. Set one from any transaction (“Show as”), or in the sheet's Names tab.</p>
          {names.length === 0 ? (
            <p className="muted">No display names yet.</p>
          ) : (
            <ul className="plain">
              {names.map((a) => (
                <li key={a.id} className="kv">
                  <span className="row-main">
                    <strong>{a.showAs}</strong>
                    <span className="row-raw">{a.name}</span>
                  </span>
                  <button type="button" className="link-btn" aria-label={`Remove display name for ${a.name}`} onClick={() => setDisplayName(a.name, '')}>Remove</button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {config && (
        <section className="card flush">
          <div className="card-head"><h2>Prices</h2></div>
          <Link to="/prices" className="row"><span className="row-main"><span className="row-title">Are prices updating?</span><span className="row-sub">The morning runs and each holding's price date</span></span><span aria-hidden="true">›</span></Link>
          <Link to="/portfolio/changes" className="row"><span className="row-main"><span className="row-title">Portfolio changes</span><span className="row-sub">Day by day, week by week, month by month</span></span><span aria-hidden="true">›</span></Link>
        </section>
      )}
      {lock && <PasskeyCard lock={lock} />}
      <GeminiCard />
      <section className="card stack">
        <h2>Privacy</h2>
        <p className="muted">
          Your data lives in your own Google Sheet, in your Google account, and on this device. The sheet's script only reads emails from your banks' alert addresses and never changes your mail.{' '}
          {lock?.status === 'on' ? 'The copy on this device is encrypted, and only your passkey opens it.' : 'Turn on the passkey lock to encrypt the copy on this device.'}
        </p>
      </section>
    </div>
  )
}

function PasskeyCard({ lock }: { lock: Lock }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const run = async (f: () => Promise<void>) => {
    setErr(null)
    setBusy(true)
    try {
      await f()
    } catch (x) {
      setErr((x as Error).message)
      setBusy(false)
    }
  }
  return (
    <section className="card stack">
      <h2>Passkey lock</h2>
      {lock.status === 'on' ? (
        <>
          <p className="muted">
            On. The copy of your data on this device is encrypted. Jhapi asks for your passkey every time it opens, and after {lock.autoLockMinutes} minutes in the background.
          </p>
          <p className="muted small">The passkey is “{lock.label}” in Passwords. Each device has its own.</p>
          <div className="btn-row">
            <button type="button" className="btn" disabled={busy} onClick={() => void run(lock.lockNow)}>Lock now</button>
            <button
              type="button"
              className="btn danger"
              disabled={busy}
              onClick={() => {
                if (window.confirm('Turn off the passkey lock? The copy on this device will be stored without encryption.')) void run(lock.disable)
              }}
            >
              Turn off
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted">
            Lock Jhapi with a passkey (Face ID or Touch ID). The copy of your data on this device is then encrypted, and only your passkey can open it. Your sheet is not changed.
          </p>
          {lock.supported ? (
            <button type="button" className="btn primary" disabled={busy} onClick={() => void run(lock.enable)}>
              {busy ? 'Waiting for passkey…' : 'Turn on passkey lock'}
            </button>
          ) : (
            <p className="muted">This browser can't make passkeys.</p>
          )}
          <p className="muted small">If you lose the passkey, this device forgets its copy and you reconnect with the web app URL and secret code. Nothing in the sheet is lost.</p>
        </>
      )}
      {err && <p className="banner err" role="alert">{err}</p>}
    </section>
  )
}

const MODELS = [
  { id: 'gemini-flash-latest', label: 'Gemini Flash (default)' },
  { id: 'gemini-flash-lite-latest', label: 'Gemini Flash-Lite (faster, lighter)' },
  { id: 'gemini-pro-latest', label: 'Gemini Pro (slower; may need billing)' },
]

/** The owner's Gemini key for Ask: on this device only, sent only to Gemini in a header. */
function GeminiCard() {
  const { gemini, setGemini } = useStore()
  const [key, setKey] = useState('')
  const [state, setState] = useState<{ busy?: boolean; ok?: string; err?: string }>({})
  const test = async (k: string) => {
    setState({ busy: true })
    try {
      await testKey(k)
      setState({ ok: 'The key works.' })
      return true
    } catch (e) {
      setState({ err: e instanceof GeminiError ? e.message : 'Could not check the key.' })
      return false
    }
  }
  const save = async (e: FormEvent) => {
    e.preventDefault()
    const k = key.trim()
    if (!k) return
    if (await test(k)) {
      setGemini({ ...gemini, key: k })
      setKey('')
      setState({ ok: 'Saved. The key works.' })
    }
  }
  return (
    <section className="card stack" id="gemini">
      <h2>Gemini (for Ask)</h2>
      {gemini.key ? (
        <p className="muted">A key is saved on this device (ending …{gemini.key.slice(-4)}). It is sent only to Google's Gemini, in a request header, and never to your sheet.</p>
      ) : (
        <p className="muted">
          Ask uses Google's Gemini with your own API key. Make a key just for Jhapi at{' '}
          <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google AI Studio</a>, in its own Google Cloud project, so you can see its use and switch it off on its own.
        </p>
      )}
      <form className="stack" onSubmit={(e) => void save(e)}>
        <label className="field">
          <span>{gemini.key ? 'Replace the key' : 'Gemini API key'}</span>
          <input className="input" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} placeholder="AIza…" />
        </label>
        <span className="btn-row">
          <button type="submit" className="btn primary" disabled={!key.trim() || state.busy}>{state.busy ? 'Checking…' : 'Save'}</button>
          {gemini.key && <button type="button" className="btn" disabled={state.busy} onClick={() => void test(gemini.key)}>Test key</button>}
          {gemini.key && (
            <button type="button" className="btn danger" onClick={() => { if (window.confirm('Remove the Gemini key from this device?')) { setGemini({ ...gemini, key: '' }); setState({}) } }}>
              Remove
            </button>
          )}
        </span>
      </form>
      {state.ok && <p className="banner ok-banner" role="status">{state.ok}</p>}
      {state.err && <p className="banner err" role="alert">{state.err}</p>}
      <label className="field">
        <span>Model</span>
        <select className="input" value={gemini.model} onChange={(e) => setGemini({ ...gemini, model: e.target.value })}>
          {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
      </label>
      <label className="check">
        <input type="checkbox" checked={gemini.suggestions} onChange={(e) => setGemini({ ...gemini, suggestions: e.target.checked })} /> Let Gemini propose changes: holdings, goals, which funds go to which goal, transaction corrections, names and rules (each is a card; nothing changes until you tap Apply)
      </label>
      <p className="muted small">On Gemini's free tier, Google may use what is sent to improve its products, and people may read it; turning on billing for the key's project stops that. If the chosen model is busy, Ask tries Flash-Lite.</p>
    </section>
  )
}
