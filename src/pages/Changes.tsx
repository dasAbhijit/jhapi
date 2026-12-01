import { Link, useSearchParams } from 'react-router-dom'
import type { Change, PriceHealth, View } from '../core/changes'
import { HOLDING_TYPES } from '../core/holdings'
import { formatRupees } from '../core/money'
import { healthOf, viewOf } from '../data/changesView'
import { useStore } from '../data/storeContext'
import { NotConnected, SyncLine } from '../ui/bits'

const VIEWS: { key: View; label: string; chart: string; list: string; movers: string }[] = [
  { key: 'week', label: 'Week', chart: 'Each day, last 7 days', list: 'Day by day', movers: 'Biggest moves this week' },
  { key: 'month', label: 'Month', chart: 'Each week, last 4 weeks', list: 'Week by week', movers: 'Biggest moves this month' },
  { key: 'year', label: 'Year', chart: 'Each month, last 12 months', list: 'Month by month', movers: 'Biggest moves this year' },
]

const signed = (p: number) => (p > 0 ? '+' : '') + formatRupees(p)

/** One line: are prices updating? Links to the Prices screen. */
export function PriceStatus({ health }: { health: PriceHealth }) {
  const ok = health.state === 'ok' && health.stale.length === 0
  const last = health.last
  const time = last ? new Date(last.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''
  const text =
    health.state === 'no trigger'
      ? 'Prices are not updating: the morning job is missing. Run Set up in the sheet.'
      : health.state === 'never'
        ? 'Prices have not been updated yet.'
        : health.state === 'late'
          ? `Prices last updated ${time}; this morning's run has not happened.`
          : `Prices updated ${time} · ${last!.priced} of ${last!.wanted} priced${health.stale.length ? ` · ${health.stale.length} out of date` : ''}`
  return (
    <Link to="/prices" className="status-line">
      <span className={ok ? 'dot ok' : 'dot warn'} aria-hidden="true" />
      {text}
    </Link>
  )
}

function Bars({ rows, caption }: { rows: Change[]; caption: string }) {
  const W = 340
  const H = 190
  const top = 10
  const bottom = 26
  const known = rows.filter((r) => r.totalPaise !== null)
  const hi = Math.max(0, ...known.map((r) => Math.max(r.marketPaise, 0) + Math.max(r.putInPaise, 0) + Math.max(r.byHandPaise, 0)))
  const lo = Math.min(0, ...known.map((r) => Math.min(r.marketPaise, 0) + Math.min(r.putInPaise, 0) + Math.min(r.byHandPaise, 0)))
  const span = hi - lo || 1
  const y = (v: number) => top + ((hi - v) / span) * (H - top - bottom)
  const slot = W / rows.length
  const bw = Math.min(28, slot * 0.6)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="bars" role="img" aria-label={caption}>
      <line x1="0" x2={W} y1={y(0)} y2={y(0)} className="bars-zero" />
      {rows.map((r, i) => {
        const cx = slot * i + slot / 2
        const x = cx - bw / 2
        // Stack upwards from zero for gains and downwards for losses: market first, then money put in, then by hand.
        const parts: { v: number; cls: string }[] = [
          { v: r.marketPaise, cls: r.marketPaise >= 0 ? 'up' : 'down' },
          { v: r.putInPaise, cls: 'put' },
          { v: r.byHandPaise, cls: 'hand' },
        ]
        let pos = 0
        let neg = 0
        return (
          <g key={r.period.first}>
            {r.totalPaise === null ? (
              <text x={cx} y={y(0) - 6} textAnchor="middle" className="bars-note">no data</text>
            ) : r.totalPaise === 0 && r.marketPaise === 0 ? (
              <text x={cx} y={y(0) - 6} textAnchor="middle" className="bars-note">–</text>
            ) : (
              parts.map((p, k) => {
                if (p.v === 0) return null
                const from = p.v > 0 ? pos : neg
                const to = from + p.v
                if (p.v > 0) pos = to
                else neg = to
                return <rect key={k} x={x} y={y(Math.max(from, to))} width={bw} height={Math.max(1, Math.abs(y(from) - y(to)))} rx="2" className={`bx ${p.cls}`} />
              })
            )}
            <text x={cx} y={H - 8} textAnchor="middle" className="bars-label">{r.period.label}</text>
          </g>
        )
      })}
    </svg>
  )
}

export default function Changes() {
  const { config, data } = useStore()
  const [params, setParams] = useSearchParams()
  if (!config) return <NotConnected />
  const view = (['week', 'month', 'year'].includes(params.get('view') ?? '') ? params.get('view') : 'week') as View
  const meta = VIEWS.find((v) => v.key === view)!
  const c = viewOf(data, view)
  const health = healthOf(data)
  const pct = c.startPaise ? (c.marketPaise / c.startPaise) * 100 : null
  const hasAny = c.totalPaise !== null

  return (
    <div className="page">
      <div className="title-row">
        <h1>Changes</h1>
        <Link className="link-btn" to="/portfolio">Portfolio</Link>
      </div>
      <div className="seg" role="tablist" aria-label="Period">
        {VIEWS.map((v) => (
          <button key={v.key} type="button" role="tab" aria-selected={v.key === view} className={v.key === view ? 'on' : ''} onClick={() => setParams({ view: v.key }, { replace: true })}>
            {v.label}
          </button>
        ))}
      </div>
      <PriceStatus health={health} />
      <SyncLine />

      <header className="hero">
        <span className="hero-label">Portfolio (holdings, without loans)</span>
        <span className="hero-value">{c.nowPaise === null ? '—' : formatRupees(c.nowPaise)}</span>
        <span className="hero-sub">
          {hasAny
            ? `${signed(c.totalPaise!)} ${view === 'week' ? 'in the last 7 days' : view === 'month' ? 'in these weeks' : 'in these months'}`
            : c.waitingForValues
              ? "Changes start once the sheet saves each holding's value every morning (the updated script does). Until then, holdings you add would look like market gains, so nothing is shown."
              : 'No history for this period yet'}
        </span>
        {hasAny && (
          <div className="hero-split">
            <span>
              <small>Market</small>
              <strong className={c.marketPaise >= 0 ? 'up-text' : 'down-text'}>
                {signed(c.marketPaise)}
                {pct !== null ? ` (${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(2)}%)` : ''}
              </strong>
            </span>
            <span>
              <small>Money you put in</small>
              <strong>{signed(c.putInPaise)}</strong>
            </span>
            {c.byHandPaise !== 0 && (
              <span>
                <small>Added or removed by you</small>
                <strong>{signed(c.byHandPaise)}</strong>
              </span>
            )}
          </div>
        )}
      </header>

      <section className="card flush">
        <div className="card-head"><h2>{meta.chart}</h2></div>
        <div className="pad"><Bars rows={c.rows} caption={meta.chart} /></div>
        <div className="legend pad">
          <span><i className="bx up" />Market up</span>
          <span><i className="bx down" />Market down</span>
          <span><i className="bx put" />Money you put in</span>
          {c.byHandPaise !== 0 && <span><i className="bx hand" />Added by you</span>}
        </div>
      </section>

      <section className="card flush">
        <div className="card-head"><h2>{meta.list}</h2></div>
        {[...c.rows].reverse().map((r) => (
          <div key={r.period.first} className="row">
            <span className="row-main">
              <span className="row-title">{r.period.long}</span>
              <span className="row-sub">
                {r.totalPaise === null
                  ? 'No history yet'
                  : r.totalPaise === 0 && r.marketPaise === 0
                    ? 'No change (market closed or no new prices)'
                    : [`Market ${signed(r.marketPaise)}`, r.putInPaise ? `put in ${signed(r.putInPaise)}` : '', r.byHandPaise ? `by you ${signed(r.byHandPaise)}` : ''].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className={`amt ${r.totalPaise && r.totalPaise < 0 ? 'neg' : r.totalPaise ? 'pos-text' : ''}`}>{r.totalPaise ? signed(r.totalPaise) : '—'}</span>
          </div>
        ))}
      </section>

      {c.movers.length > 0 && (
        <section className="card flush">
          <div className="card-head"><h2>{meta.movers}</h2></div>
          {c.movers.map((m) => (
            <Link key={m.holding.id} to={`/portfolio/${encodeURIComponent(m.holding.id)}`} className="row">
              <span className="row-main">
                <span className="row-title">{m.holding.name}</span>
                <span className="row-sub">{HOLDING_TYPES[m.holding.type].label}{m.pct !== null ? ` · ${m.pct >= 0 ? '+' : '−'}${Math.abs(m.pct)}%` : ''}</span>
              </span>
              <span className={m.changePaise < 0 ? 'amt neg' : 'amt pos-text'}>{signed(m.changePaise)}</span>
            </Link>
          ))}
        </section>
      )}

      <p className="muted small">
        Market = how values moved. Money you put in = fund purchases from emails and monthly EPF/PPF/RD contributions. From the snapshot the sheet saves every morning at about 7, which has the previous day's closing prices, so each bar is that market day.
        {c.since ? ` History starts on ${new Date(`${c.since}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}.` : ''}
      </p>
    </div>
  )
}
