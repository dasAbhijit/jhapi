import { Link } from 'react-router-dom'
import { HOLDING_TYPES } from '../core/holdings'
import { priceKey } from '../core/prices'
import { useStore } from '../data/storeContext'
import { NotConnected } from '../ui/bits'
import { healthOf } from '../data/changesView'

const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
const time = (t: string) => new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })

export default function Prices() {
  const { config, data, refreshPrices, refreshingPrices } = useStore()
  if (!config) return <NotConnected />
  const health = healthOf(data)
  const priced = (data?.holdings ?? []).filter((h) => !h.deleted && HOLDING_TYPES[h.type].method === 'price')
  const stale = new Set(health.stale.map((s) => s.holding.id))
  const banner = {
    ok: { cls: 'ok-banner', title: 'Prices are updating', text: health.last ? `Last run ${day(health.last.at.slice(0, 10))} at ${time(health.last.at)}. The next is tomorrow at about 7 AM.` : '' },
    late: { cls: 'warn', title: "This morning's run has not happened", text: 'It usually runs at about 7 AM. If it is missing again tomorrow, open the sheet and run Set up (Jhapi menu), which adds the morning job back.' },
    never: { cls: 'warn', title: 'Prices have not been updated yet', text: 'Tap Update prices now, or open the sheet and run Set up so they update every morning.' },
    'no trigger': { cls: 'err', title: 'The morning price job is missing', text: 'Open the sheet, then Jhapi › Set up (or run setup in Apps Script). It adds the daily job back; nothing else changes.' },
  }[health.state]

  return (
    <div className="page">
      <div className="title-row">
        <h1>Prices</h1>
        <Link className="link-btn" to="/portfolio/changes">Changes</Link>
      </div>
      <div className={`banner ${banner.cls} stacked`} role="status">
        <strong>{banner.title}</strong>
        <span>{banner.text}</span>
      </div>

      <section className="card flush">
        <div className="card-head"><h2>Morning price runs</h2></div>
        {health.days.map(({ date, run }) => {
          const weekend = [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay())
          const ok = run !== null && run.priced === run.wanted
          return (
            <div key={date} className="row">
              <span className="row-main">
                <span className="row-title">{day(date)}{run ? ` · ${time(run.at)}` : ''}</span>
                <span className="row-sub">
                  {run
                    ? run.notes || (run.updated === 0 ? (weekend ? 'Weekend: no new prices; net worth saved' : 'No prices changed; net worth saved') : 'Prices updated; net worth saved')
                    : 'Did not run'}
                </span>
              </span>
              <span className="row-end">
                {run ? `${run.priced} of ${run.wanted}` : ''}
                <span className={ok ? 'badge ok' : 'badge warn'}>{ok ? 'OK' : 'CHECK'}</span>
              </span>
            </div>
          )
        })}
      </section>

      {priced.length > 0 && (
        <section className="card flush">
          <div className="card-head"><h2>Each holding's price</h2></div>
          {priced.map((h) => {
            const k = priceKey(h)
            return (
              <Link key={h.id} to={`/portfolio/${encodeURIComponent(h.id)}`} className="row">
                <span className="row-main">
                  <span className="row-title">{h.name}</span>
                  <span className="row-sub">{k ? `${k.source === 'amfi' ? 'AMFI' : 'Google Finance'} · ${k.key}` : 'No code or symbol: price is not updated'}</span>
                </span>
                <span className={stale.has(h.id) || !k ? 'amt warn-text' : 'amt'}>{h.priceDate ? day(h.priceDate) : '—'}{stale.has(h.id) ? ' · old' : ''}</span>
              </Link>
            )
          })}
        </section>
      )}

      <button type="button" className="btn" disabled={refreshingPrices} onClick={() => void refreshPrices()}>
        {refreshingPrices ? 'Updating prices…' : 'Update prices now'}
      </button>
      <p className="muted small">
        From the sheet's morning job. AMFI publishes fund NAVs in the evening, so a fund's price date is usually the last working day. A day without a run means the job did not run; a price more than 3 working days old is marked old.
      </p>
    </div>
  )
}
