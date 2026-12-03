import { Link } from 'react-router-dom'
import { CLASS_LABELS, HOLDING_TYPES, summarise } from '../core/holdings'
import { formatRupees, formatShort } from '../core/money'
import { useStore } from '../data/storeContext'
import { todayIST } from '../data/summary'
import { NotConnected, SyncLine } from '../ui/bits'
import { healthOf, viewOf } from '../data/changesView'
import { PriceStatus } from './Changes'

const BADGE = { calc: 'CALC', price: 'PRICE', manual: 'MANUAL', loan: 'EMI', estimate: 'EST' } as const

export default function Portfolio() {
  const { config, data, refreshPrices, refreshingPrices } = useStore()
  if (!config) return <NotConnected />
  const today = todayIST()
  const s = summarise(data?.holdings ?? [], today)
  const waiting = (data?.fundBuys ?? []).filter((b) => b.status === 'not matched').length
  const week = viewOf(data, 'week')
  const yesterday = week.rows[week.rows.length - 1]

  return (
    <div className="page">
      <div className="title-row">
        <h1>Portfolio</h1>
        <span className="btn-row">
          <Link className="btn small" to="/goals">Goals</Link>
          <Link className="btn small" to="/portfolio/import">Import CAS</Link>
          <Link className="btn primary small" to="/portfolio/new">+ Add</Link>
        </span>
      </div>
      <SyncLine />
      {waiting > 0 && (
        <Link className="banner warn tap" to="/goals/funds">
          {waiting} fund purchase{waiting === 1 ? '' : 's'} from emails not added to a holding yet. See which ›
        </Link>
      )}
      <header className="hero">
        <span className="hero-label">Net worth from holdings</span>
        <span className="hero-value">{formatRupees(s.netPaise)}</span>
        <span className="hero-sub">
          Assets {formatShort(s.assetsPaise)} · Owed {formatShort(-s.liabilitiesPaise)}
        </span>
      </header>
      {s.byClass.some((g) => g.items.some((x) => x.holding.code)) && <PriceStatus health={healthOf(data)} />}
      {week.totalPaise !== null && (
        <Link to="/portfolio/changes" className="card change-card">
          <span className="kv">
            <span>Last 7 days</span>
            <strong className={week.totalPaise < 0 ? 'amt neg' : 'amt pos-text'}>{week.totalPaise > 0 ? '+' : ''}{formatRupees(week.totalPaise)}</strong>
          </span>
          <span className="row-sub">
            Market {week.marketPaise >= 0 ? '+' : ''}{formatRupees(week.marketPaise)} · put in {formatRupees(week.putInPaise)}
            {yesterday.totalPaise !== null ? ` · ${yesterday.period.label}: ${yesterday.totalPaise >= 0 ? '+' : ''}${formatRupees(yesterday.totalPaise)}` : ''} · See changes ›
          </span>
        </Link>
      )}
      {s.byClass.length === 0 ? (
        <section className="card stack">
          <p className="muted">
            Add your EPF, PPF, FDs, mutual funds, gold, property and loans. Values are worked out from rates, dates and prices, or you type them. You can also add rows in the sheet's Holdings tab.
          </p>
          <Link className="btn primary" to="/portfolio/new">Add your first holding</Link>
          <Link className="btn" to="/portfolio/import">Import mutual funds from a CAS</Link>
        </section>
      ) : (
        <div className="grid">
          {s.byClass.map((g) => (
            <section key={g.cls} className="card flush">
              <div className="card-head">
                <h2>{CLASS_LABELS[g.cls]}</h2>
                <strong className={g.totalPaise < 0 ? 'amt neg' : 'amt'}>{formatRupees(g.totalPaise)}</strong>
              </div>
              {g.items.map(({ holding: h, valuation: v }) => (
                <Link key={h.id} to={`/portfolio/${encodeURIComponent(h.id)}`} className="row">
                  <span className="row-main">
                    <span className="row-title">{h.name}</span>
                    <span className="row-sub">
                      <span className="badge">{BADGE[v.method]}</span> {HOLDING_TYPES[h.type].label}
                      {v.missing ? ` · ${v.missing}` : v.detail ? ` · ${v.detail}` : ''}
                    </span>
                  </span>
                  <span className={v.valuePaise < 0 ? 'amt neg' : 'amt'}>{v.missing && v.valuePaise === 0 ? '—' : formatRupees(v.valuePaise)}</span>
                </Link>
              ))}
            </section>
          ))}
        </div>
      )}
      {s.byClass.some((g) => g.items.some((x) => x.holding.code)) && (
        <button type="button" className="btn" disabled={refreshingPrices} onClick={() => void refreshPrices()}>
          {refreshingPrices ? 'Updating prices…' : 'Update prices now'}
        </button>
      )}
      <p className="muted small">CALC = from rate and dates · PRICE = units × price (updated every morning for funds with an AMFI code and stocks with a symbol) · EMI = from the loan schedule · EST = property grown from your latest valuation at your expected rate · MANUAL = the value you entered. Estimates, not statements.</p>
    </div>
  )
}
