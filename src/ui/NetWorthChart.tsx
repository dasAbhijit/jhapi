import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { inRange, type Range, type Snapshot } from '../core/networth'
import { formatRupees, formatShort } from '../core/money'

const RANGES: Range[] = ['1M', '3M', '6M', '1Y', 'FY', 'All']
const H = 170
const PAD = { top: 12, right: 56, bottom: 24, left: 4 }

const dayLabel = (d: string, withYear = false) =>
  new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: withYear ? undefined : 'short', day: 'numeric', month: 'short', year: withYear ? 'numeric' : undefined })
const axisDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
const signed = (p: number) => `${p >= 0 ? '+' : '−'}${formatRupees(Math.abs(p)).replace(/^−/, '')}`

/** The chart's width in pixels, so lines and labels are drawn crisp at any size. */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null)
  const [w, setW] = useState(340)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setW(Math.max(200, Math.round(el.getBoundingClientRect().width)))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

/**
 * Net worth over time from the script's daily snapshots. Drag across the chart (or hover, or use the arrow
 * keys) to read any day: its net worth, what it is made of, and the change since the start of the range.
 */
export function NetWorthChart({ snapshots, today }: { snapshots: Snapshot[]; today: string }) {
  const [range, setRange] = useState<Range>('1M')
  const [sel, setSel] = useState<number | null>(null)
  const [box, W] = useWidth<HTMLDivElement>()
  const pts = inRange(snapshots, range, today)
  const first = pts[0]
  const last = pts.at(-1)

  const min = Math.min(...pts.map((p) => p.netPaise))
  const max = Math.max(...pts.map((p) => p.netPaise))
  const span = max - min || Math.max(1, Math.abs(max) * 0.02)
  const lo = max === min ? min - span / 2 : min
  const innerW = W - PAD.left - PAD.right
  const innerH = H - PAD.top - PAD.bottom
  const x = (i: number) => PAD.left + (pts.length === 1 ? innerW / 2 : (i / (pts.length - 1)) * innerW)
  const y = (v: number) => PAD.top + innerH - ((v - lo) / (max === min ? span : max - min)) * innerH
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.netPaise).toFixed(1)}`).join(' ')
  const area = pts.length > 1 ? `${x(0).toFixed(1)},${PAD.top + innerH} ${line} ${x(pts.length - 1).toFixed(1)},${PAD.top + innerH}` : ''

  const i = sel !== null && sel < pts.length ? sel : null
  const shown = i !== null ? pts[i] : last
  const change = first && shown ? shown.netPaise - first.netPaise : 0
  const pct = first && first.netPaise > 0 ? (change / first.netPaise) * 100 : null
  const over = range === 'All' ? 'all time' : range === 'FY' ? 'this financial year' : range

  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - r.left) / r.width) * W
    const k = pts.length === 1 ? 0 : Math.round(((px - PAD.left) / innerW) * (pts.length - 1))
    setSel(Math.min(pts.length - 1, Math.max(0, k)))
  }
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      const cur = i ?? pts.length - 1
      setSel(Math.min(pts.length - 1, Math.max(0, cur + (e.key === 'ArrowRight' ? 1 : -1))))
    } else if (e.key === 'Escape') {
      setSel(null)
    }
  }

  return (
    <div className="nw-chart">
      <div className="chip-row" role="radiogroup" aria-label="Time range">
        {RANGES.map((r) => (
          <button key={r} type="button" role="radio" aria-checked={range === r} className="range-chip" onClick={() => { setRange(r); setSel(null) }}>
            {r}
          </button>
        ))}
      </div>
      {pts.length < 2 ? (
        <p className="row-sub">The chart fills in as the sheet saves your net worth each morning.</p>
      ) : (
        <>
          <div className="nw-readout" aria-live="polite">
            {i === null ? (
              <p className={change < 0 ? 'nw-change neg' : 'nw-change'}>
                {signed(change)}
                {pct !== null ? ` (${change >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)}%)` : ''} over {over}
                <span className="nw-hint"> · drag across the chart to see any day</span>
              </p>
            ) : (
              <>
                <p className="nw-day">
                  <strong>{dayLabel(shown!.date, range === 'All' || range === '1Y')}</strong> · {formatRupees(shown!.netPaise)}
                </p>
                <p className={change < 0 ? 'nw-change neg' : 'nw-change'}>
                  {signed(change)}
                  {pct !== null ? ` (${change >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)}%)` : ''} since {dayLabel(first!.date)}
                  {i > 0 ? ` · ${signed(shown!.netPaise - pts[i - 1].netPaise)} that day` : ''}
                </p>
                <p className="row-sub">
                  Holdings {formatShort(shown!.holdingsPaise)} · bank {formatShort(shown!.bankPaise)} · loans {formatShort(-shown!.liabilitiesPaise)}
                </p>
              </>
            )}
          </div>
          <div ref={box} className="nw-box">
            <svg
              width={W}
              height={H}
              viewBox={`0 0 ${W} ${H}`}
              className="nw-svg"
              role="img"
              tabIndex={0}
              aria-label={`Net worth from ${formatRupees(first!.netPaise)} on ${dayLabel(first!.date)} to ${formatRupees(last!.netPaise)} on ${dayLabel(last!.date)}. Use the arrow keys to read each day.`}
              onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); pick(e) }}
              onPointerMove={(e) => { if (e.pointerType === 'mouse' || e.buttons || e.pressure > 0) pick(e) }}
              onPointerLeave={(e) => { if (e.pointerType === 'mouse') setSel(null) }}
              onPointerUp={(e) => { if (e.pointerType !== 'mouse') setTimeout(() => setSel(null), 2500) }}
              onKeyDown={onKey}
              onBlur={() => setSel(null)}
            >
              <defs>
                <linearGradient id="nw-fill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
                </linearGradient>
              </defs>
              {/* Grid: high and low */}
              <line x1={PAD.left} x2={PAD.left + innerW} y1={y(max)} y2={y(max)} className="nw-grid" />
              <line x1={PAD.left} x2={PAD.left + innerW} y1={y(lo)} y2={y(lo)} className="nw-grid" />
              <text x={W - 2} y={y(max) + 4} textAnchor="end" className="nw-axis">{formatShort(max)}</text>
              {max !== min && <text x={W - 2} y={y(min) + 4} textAnchor="end" className="nw-axis">{formatShort(min)}</text>}
              <polygon points={area} fill="url(#nw-fill)" />
              <polyline points={line} fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
              {pts.length <= 45 && pts.map((p, k) => <circle key={p.date} cx={x(k)} cy={y(p.netPaise)} r={1.8} className="nw-dot" />)}
              <circle cx={x(pts.length - 1)} cy={y(last!.netPaise)} r={4} className="nw-end" />
              <text x={PAD.left} y={H - 6} className="nw-axis">{axisDay(first!.date)}</text>
              <text x={PAD.left + innerW} y={H - 6} textAnchor="end" className="nw-axis">{axisDay(last!.date)}</text>
              {i !== null && (
                <g className="nw-cursor">
                  <line x1={x(i)} x2={x(i)} y1={PAD.top - 4} y2={PAD.top + innerH} />
                  <circle cx={x(i)} cy={y(pts[i].netPaise)} r={5.5} />
                </g>
              )}
            </svg>
          </div>
        </>
      )}
    </div>
  )
}
