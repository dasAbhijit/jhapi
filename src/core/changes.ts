/**
 * How the portfolio changed: the last week day by day, the last month week by week, and the last year
 * month by month. Read from the daily snapshots in the Net worth tab.
 *
 * - The script saves a snapshot at about 7 AM, before markets open, so the snapshot dated D shows prices
 *   as of the close of D − 1. Each bar is labelled with that market day: weekends come out flat.
 * - The portfolio is the holdings' assets (loans and bank balances are left out).
 * - Each change is split into:
 *   - money put in: fund purchases from emails (by when their units landed), and monthly contributions
 *     to EPF, PPF, SSY and RDs;
 *   - added or removed by hand: holdings that appear or disappear between the two snapshots;
 *   - market: the rest.
 */
import type { ISODate } from './dates'
import type { FundBuy } from './fundBuys'
import { HOLDING_TYPES, type Holding } from './holdings'
import type { Snapshot } from './networth'

export type View = 'week' | 'month' | 'year'

export interface Period {
  /** Short label under the bar ("Tue 25", "17 Nov", "Mar"). */
  label: string
  /** Longer label for the list ("Tue, 25 Nov", "Week of 17 Nov", "March 2026"). */
  long: string
  /** First and last market day in the period. */
  first: ISODate
  last: ISODate
  /** The period is still going (this week or month so far). */
  partial: boolean
}

const DAY = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10) as ISODate
export const addDays = (d: ISODate, n: number) => iso(Date.parse(d) + n * DAY)
const dow = (d: ISODate) => new Date(Date.parse(d)).getUTCDay() // 0 = Sunday
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const dm = (d: ISODate) => `${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]}`

/** The periods of a view, oldest first. The latest complete market day is yesterday. */
export function periods(view: View, today: ISODate): Period[] {
  const y = addDays(today, -1)
  if (view === 'week') {
    return Array.from({ length: 7 }, (_, i) => {
      const d = addDays(y, i - 6)
      return { label: `${WD[dow(d)]} ${Number(d.slice(8, 10))}`, long: `${WD[dow(d)]}, ${dm(d)}${d === y ? ' (yesterday)' : ''}`, first: d, last: d, partial: false }
    })
  }
  if (view === 'month') {
    // Weeks run Monday to Sunday: the last 4 complete weeks, then this week so far if it has started.
    const thisMonday = addDays(y, -((dow(y) + 6) % 7))
    const complete = dow(y) === 0 // yesterday was Sunday: this week is done
    const lastFull = complete ? thisMonday : addDays(thisMonday, -7)
    const out: Period[] = []
    for (let k = 3; k >= 0; k--) {
      const first = addDays(lastFull, -7 * k)
      out.push({ label: dm(first), long: `Week of ${dm(first)}`, first, last: addDays(first, 6), partial: false })
    }
    if (!complete) out.push({ label: dm(thisMonday), long: 'This week (so far)', first: thisMonday, last: y, partial: true })
    return out
  }
  // Months: the last 11 complete months and this month so far (or 12 complete months on the 1st).
  const yy = Number(y.slice(0, 4))
  const mm = Number(y.slice(5, 7))
  const lastIsComplete = addDays(y, 1).slice(5, 7) !== y.slice(5, 7)
  const out: Period[] = []
  for (let k = 11; k >= 0; k--) {
    const m0 = (mm - 1 - k + 120) % 12
    const year = yy + Math.floor((mm - 1 - k) / 12)
    const first = `${year}-${String(m0 + 1).padStart(2, '0')}-01` as ISODate
    const next = m0 === 11 ? `${year + 1}-01-01` : `${year}-${String(m0 + 2).padStart(2, '0')}-01`
    const last = k === 0 ? y : addDays(next as ISODate, -1)
    const partial = k === 0 && !lastIsComplete
    out.push({ label: MON[m0], long: `${MONTH[m0]} ${year}${partial ? ' (so far)' : ''}`, first, last, partial })
  }
  return out
}

/** The snapshot that shows prices as of the close of market day `d`: the latest one dated on or before d + 1. */
export function closeOf(snaps: Snapshot[], d: ISODate): Snapshot | null {
  const limit = addDays(d, 1)
  let best: Snapshot | null = null
  for (const s of snaps) if (s.date <= limit && (!best || s.date > best.date)) best = s
  return best
}

/** The market day whose close first includes units added at `appliedAt`: the day itself if after 7 AM in India, else the day before. */
export function landedOn(appliedAt: string): ISODate | null {
  const t = Date.parse(appliedAt)
  if (!Number.isFinite(t)) return null
  const ist = t + 5.5 * 3_600_000
  const day = iso(ist)
  return new Date(ist).getUTCHours() >= 7 ? day : addDays(day, -1)
}

export interface Change {
  period: Period
  /** null when there is no snapshot that far back. */
  totalPaise: number | null
  marketPaise: number
  putInPaise: number
  byHandPaise: number
}

export interface Mover {
  holding: Holding
  changePaise: number
  pct: number | null
}

export interface ChangesView {
  view: View
  rows: Change[]
  /** Value at the end of the latest period, and the totals over the whole view. */
  nowPaise: number | null
  startPaise: number | null
  totalPaise: number | null
  marketPaise: number
  putInPaise: number
  byHandPaise: number
  movers: Mover[]
  /** The first usable snapshot's date: history starts here. */
  since: ISODate | null
  /** Snapshots exist but none has each holding's value yet (the sheet's script needs updating, or its first run is due). */
  waitingForValues: boolean
}

const CONTRIBUTES = new Set(['epf', 'ppf', 'ssy', 'rd'])

/**
 * Money put into one holding (or all) between two snapshots: what the later one has that the earlier one
 * did not. A snapshot dated D includes units that landed up to market day D − 1, and contributions dated up
 * to D.
 */
function putIn(fromSnap: ISODate, toSnap: ISODate, buys: FundBuy[], holdings: Holding[], only?: string): number {
  let sum = 0
  const from = addDays(fromSnap, -1)
  const to = addDays(toSnap, -1)
  for (const b of buys) {
    if (b.status !== 'added' || (only && b.holdingId !== only)) continue
    const d = landedOn(b.updatedAt)
    if (!d || d <= from || d > to) continue
    if (b.units.startsWith('-')) {
      // A sale: the email has no amount; estimate it at the fund's current price.
      const h = holdings.find((x) => x.id === b.holdingId)
      if (h?.pricePaise) sum -= Math.round(Number(b.units.slice(1)) * h.pricePaise)
    } else if (b.amountPaise) {
      sum += b.amountPaise
    }
  }
  // Monthly contributions land on the 1st (the EPF/PPF calculators add them then).
  for (const h of holdings) {
    if (h.deleted || !h.monthlyPaise || !CONTRIBUTES.has(h.type) || (only && h.id !== only)) continue
    for (let d = addDays(fromSnap, 1); d <= toSnap; d = addDays(d, 1)) if (d.endsWith('-01') && (!h.startDate || d > h.startDate)) sum += h.monthlyPaise
  }
  return sum
}

function between(a: Snapshot | null, b: Snapshot | null, buys: FundBuy[], holdings: Holding[]) {
  if (!a || !b || !a.values || !b.values) return { total: null, market: 0, put: 0, hand: 0 }
  const total = b.holdingsPaise - a.holdingsPaise
  let hand = 0
  for (const [id, v] of Object.entries(b.values)) if (!(id in a.values)) hand += v
  for (const [id, v] of Object.entries(a.values)) if (!(id in b.values)) hand -= v
  const put = a.date === b.date ? 0 : putIn(a.date, b.date, buys, holdings)
  return { total, market: total - put - hand, put, hand }
}

export function changes(view: View, today: ISODate, allSnaps: Snapshot[], buys: FundBuy[], holdings: Holding[]): ChangesView {
  const ps = periods(view, today)
  // Only snapshots with each holding's value: without them, a holding added by hand (or by a CAS import)
  // cannot be told from a market move, so older snapshots are not used.
  const snaps = allSnaps.filter((s) => s.values && Object.keys(s.values).length > 0)
  const rows: Change[] = ps.map((p) => {
    const start = addDays(p.first, -1)
    const a = closeOf(snaps, start)
    const b = closeOf(snaps, p.last)
    // Before the first snapshot there is nothing to compare (between gives null).
    const r = between(a, b, buys, holdings)
    return { period: p, totalPaise: r.total, marketPaise: r.market, putInPaise: r.put, byHandPaise: r.hand }
  })
  const known = rows.filter((r) => r.totalPaise !== null)
  const first = known[0]?.period ?? null
  const startSnap = first ? closeOf(snaps, addDays(first.first, -1)) : null
  const endSnap = closeOf(snaps, ps[ps.length - 1].last)
  const sum = (f: (r: Change) => number) => known.reduce((s, r) => s + f(r), 0)

  const movers: Mover[] = []
  if (startSnap?.values && endSnap?.values && first) {
    for (const h of holdings) {
      const v0 = startSnap.values[h.id]
      const v1 = endSnap.values[h.id]
      if (v0 === undefined || v1 === undefined) continue
      const c = v1 - v0 - putIn(startSnap.date, endSnap.date, buys, holdings, h.id)
      if (c !== 0) movers.push({ holding: h, changePaise: c, pct: v0 > 0 ? Math.round((c / v0) * 1000) / 10 : null })
    }
    movers.sort((x, y) => Math.abs(y.changePaise) - Math.abs(x.changePaise))
  }
  const sorted = [...snaps].sort((x, y) => (x.date < y.date ? -1 : 1))
  return {
    view,
    rows,
    nowPaise: endSnap?.holdingsPaise ?? null,
    startPaise: startSnap?.holdingsPaise ?? null,
    totalPaise: known.length ? sum((r) => r.totalPaise!) : null,
    marketPaise: sum((r) => r.marketPaise),
    putInPaise: sum((r) => r.putInPaise),
    byHandPaise: sum((r) => r.byHandPaise),
    movers: movers.slice(0, 3),
    since: sorted[0]?.date ?? null,
    waitingForValues: allSnaps.length > 0 && snaps.length === 0,
  }
}

// ---------- Are prices updating? ----------

export interface PriceRun {
  at: string
  updated: number
  wanted: number
  priced: number
  notes: string
}

export interface PriceHealth {
  state: 'ok' | 'late' | 'never' | 'no trigger'
  /** The latest run, if any. */
  last: PriceRun | null
  /** The last 7 days (today first): the run that day, or null if none ran. */
  days: { date: ISODate; run: PriceRun | null }[]
  /** Holdings with a price source whose price is more than 3 working days old (or missing). */
  stale: { holding: Holding; priceDate: ISODate | '' }[]
}

/** Working days between two dates (Monday to Friday), not counting `from`. */
function workingDaysBetween(from: ISODate, to: ISODate): number {
  let n = 0
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) if (dow(d) !== 0 && dow(d) !== 6) n++
  return n
}

export function priceHealth(runs: PriceRun[], triggers: string[] | null, holdings: Holding[], hasSource: (h: Holding) => boolean, now: string): PriceHealth {
  const istDay = (t: string) => iso(Date.parse(t) + 5.5 * 3_600_000)
  const today = istDay(now)
  const hourIST = new Date(Date.parse(now) + 5.5 * 3_600_000).getUTCHours()
  const sorted = [...runs].sort((a, b) => (a.at < b.at ? 1 : -1))
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(today, -i)
    return { date, run: sorted.find((r) => istDay(r.at) === date) ?? null }
  })
  const last = sorted[0] ?? null
  // The morning run is due by about 7:30; before then, yesterday's run is enough.
  const due = hourIST >= 8 ? today : addDays(today, -1)
  let state: PriceHealth['state'] = 'ok'
  if (triggers && !triggers.includes('refreshPrices')) state = 'no trigger'
  else if (!last) state = 'never'
  else if (istDay(last.at) < due) state = 'late'
  const stale = holdings
    .filter((h) => !h.deleted && HOLDING_TYPES[h.type].method === 'price' && hasSource(h))
    .filter((h) => !h.priceDate || workingDaysBetween(h.priceDate, today) > 3)
    .map((h) => ({ holding: h, priceDate: h.priceDate }))
  return { state, last, days, stale }
}
