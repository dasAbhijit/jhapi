import { describe, expect, it } from 'vitest'
import { addDays, changes, closeOf, landedOn, periods, priceHealth, type PriceRun } from './changes'
import type { ISODate } from './dates'
import type { FundBuy } from './fundBuys'
import { blankHolding, type Holding } from './holdings'
import type { Snapshot } from './networth'

const snap = (date: string, values: Record<string, number>): Snapshot => {
  const holdingsPaise = Object.values(values).reduce((s, v) => s + v, 0)
  return { date: date as ISODate, netPaise: holdingsPaise, holdingsPaise, bankPaise: 0, liabilitiesPaise: 0, byClass: { retirement: 0, market: holdingsPaise, deposits: 0, gold_other: 0 }, values }
}
const h = (p: Partial<Holding>): Holding => ({ ...blankHolding(p.type ?? 'mf', p.id ?? 'f'), ...p })
const buy = (p: Partial<FundBuy>): FundBuy => ({
  id: 'e#0', date: '2026-11-27', fund: '', folio: '', isin: '', units: '10', navPaise: null, amountPaise: 1_400_000, source: 'coin', holdingId: 'f', status: 'added', note: '', updatedAt: '2026-11-28T06:00:00.000Z', ...p,
})

describe('periods', () => {
  it('week: the last 7 market days, ending yesterday', () => {
    const p = periods('week', '2026-12-01')
    expect(p.map((x) => x.label)).toEqual(['Tue 24', 'Wed 25', 'Thu 26', 'Fri 27', 'Sat 28', 'Sun 29', 'Mon 30'])
    expect(p[6]).toMatchObject({ first: '2026-11-30', last: '2026-11-30', long: 'Mon, 30 Nov (yesterday)' })
  })

  it('month: 4 complete Monday–Sunday weeks, then this week so far', () => {
    const p = periods('month', '2026-12-03') // Thursday; yesterday is Wednesday 2 Dec
    expect(p.map((x) => [x.first, x.last])).toEqual([
      ['2026-11-02', '2026-11-08'], ['2026-11-09', '2026-11-15'], ['2026-11-16', '2026-11-22'], ['2026-11-23', '2026-11-29'], ['2026-11-30', '2026-12-02'],
    ])
    expect(p[4]).toMatchObject({ long: 'This week (so far)', partial: true })
  })

  it('year: 12 complete months on the 1st, otherwise 11 and this month so far', () => {
    const onFirst = periods('year', '2026-12-01')
    expect(onFirst.map((x) => x.label)).toEqual(['Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'])
    expect(onFirst[0]).toMatchObject({ first: '2025-12-01', last: '2025-12-31', long: 'December 2025' })
    expect(onFirst[11]).toMatchObject({ first: '2026-11-01', last: '2026-11-30', partial: false })
    const mid = periods('year', '2026-12-15')
    expect(mid[11]).toMatchObject({ first: '2026-12-01', last: '2026-12-14', long: 'December 2026 (so far)', partial: true })
    expect(mid[0].first).toBe('2026-01-01')
  })
})

describe('reading snapshots', () => {
  it('the close of a day is the next morning\'s snapshot (or the latest before it)', () => {
    const s = [snap('2026-11-27', { f: 1 }), snap('2026-11-28', { f: 2 })]
    expect(closeOf(s, '2026-11-27' as ISODate)?.date).toBe('2026-11-28')
    expect(closeOf(s, '2026-11-30' as ISODate)?.date).toBe('2026-11-28')
    expect(closeOf(s, '2026-11-25' as ISODate)).toBeNull()
  })

  it('units added after 7 AM in India count from that day; before 7 AM, from the day before', () => {
    expect(landedOn('2026-11-28T06:00:00.000Z')).toBe('2026-11-28') // 11:30 IST
    expect(landedOn('2026-11-28T00:30:00.000Z')).toBe('2026-11-27') // 06:00 IST
  })
})

describe('changes', () => {
  // Snapshots dated the morning after each market day. On the 28th's close a ₹14,000 purchase landed.
  const snaps = [
    snap('2026-11-24', { f: 100_000_00, g: 50_000_00 }),
    snap('2026-11-25', { f: 101_000_00, g: 50_000_00 }), // Tue 24: +1,000
    snap('2026-11-26', { f: 100_500_00, g: 49_800_00 }), // Wed 25: −700
    snap('2026-11-27', { f: 100_500_00, g: 49_800_00 }), // Thu 26: 0
    snap('2026-11-28', { f: 101_000_00, g: 49_800_00 }), // Fri 27: +500
    snap('2026-11-29', { f: 115_400_00, g: 49_800_00 }), // Sat 28: +14,400, of which ₹14,000 put in
    snap('2026-11-30', { f: 115_400_00, g: 49_800_00, p: 20_000_00 }), // Sun 29: a holding added by hand
    snap('2026-12-01', { f: 116_000_00, g: 50_000_00, p: 20_000_00 }), // Mon 30: +800
  ]
  const holdings = [h({ id: 'f', name: 'Flexi', pricePaise: 10000 }), h({ id: 'g', name: 'Gold' }), h({ id: 'p', type: 'property', name: 'Plot' })]
  const buys = [buy({ updatedAt: '2026-11-28T06:00:00.000Z' })]

  it('splits each day into market, money put in and holdings added by hand', () => {
    const c = changes('week', '2026-12-01', snaps, buys, holdings)
    expect(c.rows.map((r) => [r.period.label, r.totalPaise, r.marketPaise, r.putInPaise, r.byHandPaise])).toEqual([
      ['Tue 24', 1_000_00, 1_000_00, 0, 0],
      ['Wed 25', -700_00, -700_00, 0, 0],
      ['Thu 26', 0, 0, 0, 0],
      ['Fri 27', 500_00, 500_00, 0, 0],
      ['Sat 28', 14_400_00, 400_00, 14_000_00, 0],
      ['Sun 29', 20_000_00, 0, 0, 20_000_00],
      ['Mon 30', 800_00, 800_00, 0, 0],
    ])
    expect(c).toMatchObject({ nowPaise: 186_000_00, startPaise: 150_000_00, totalPaise: 36_000_00, marketPaise: 2_000_00, putInPaise: 14_000_00, byHandPaise: 20_000_00 })
    // Biggest moves: market only, without the money put in.
    expect(c.movers.map((m) => [m.holding.id, m.changePaise])).toEqual([['f', 2_000_00]])
    expect(c.since).toBe('2026-11-24')
  })

  it('a period before the first snapshot has no figure; totals use the periods that have one', () => {
    const c = changes('month', '2026-12-01', snaps, buys, holdings)
    // 1 Dec 2026 is a Tuesday: four complete weeks, then this week so far (Monday 30 Nov).
    expect(c.rows.map((r) => r.period.long)).toEqual(['Week of 2 Nov', 'Week of 9 Nov', 'Week of 16 Nov', 'Week of 23 Nov', 'This week (so far)'])
    // History starts with the 24 Nov snapshot (the close of the 23rd), so only this week has a figure.
    expect(c.rows.map((r) => r.totalPaise)).toEqual([null, null, null, null, 800_00])
    expect(c.totalPaise).toBe(800_00)
    // On a Monday the week just ended is complete, so there is no "so far" bar.
    expect(periods('month', '2026-11-30').map((p) => p.long)).toEqual(['Week of 2 Nov', 'Week of 9 Nov', 'Week of 16 Nov', 'Week of 23 Nov'])
  })

  it('a sale takes money out at the fund\'s price; monthly contributions count as put in', () => {
    const s = [snap('2026-11-30', { e: 500_000_00, f: 50_000_00 }), snap('2026-12-02', { e: 510_000_00, f: 49_000_00 })]
    const hs = [h({ id: 'e', type: 'epf', monthlyPaise: 10_000_00, startDate: '2026-04-01' }), h({ id: 'f', pricePaise: 100_00 })]
    const sold = [buy({ units: '-10', amountPaise: null, updatedAt: '2026-12-01T09:00:00.000Z' })]
    const c = changes('week', '2026-12-02', s, sold, hs)
    const day = c.rows.find((r) => r.period.first === '2026-12-01')!
    expect(day).toMatchObject({ totalPaise: 9_000_00, putInPaise: 10_000_00 - 1_000_00, marketPaise: 0 })
  })
})

describe('the owner\'s first week (regressions)', () => {
  const noValues = (date: string, total: number): Snapshot => ({ ...snap(date, {}), holdingsPaise: total, netPaise: total, values: undefined })

  it('holdings added before snapshots kept each holding\'s value are not counted as market gains', () => {
    // A CAS import on the 26th and EPF/NPS/PPF added on the 27th, with the old script (no per-holding values).
    const old = [noValues('2026-11-26', 0), noValues('2026-11-27', 33_05_645_00), noValues('2026-11-28', 68_25_589_00), noValues('2026-12-01', 68_25_589_00)]
    const c = changes('week', '2026-12-02', old, [], [])
    expect(c.totalPaise).toBeNull()
    expect(c.marketPaise).toBe(0)
    expect(c.rows.every((r) => r.totalPaise === null)).toBe(true)
    expect(c.waitingForValues).toBe(true)

    // Once the new script saves values, history starts there.
    const later = [...old, snap('2026-12-02', { f: 33_05_645_00, e: 35_19_944_00 }), snap('2026-12-03', { f: 33_10_000_00, e: 35_19_944_00 })]
    const d = changes('week', '2026-12-04', later, [], [])
    expect(d.since).toBe('2026-12-02')
    expect(d.totalPaise).toBe(4_355_00)
    expect(d.marketPaise).toBe(4_355_00)
    expect(d.waitingForValues).toBe(false)
  })

  it('a purchase that landed after the latest snapshot is not counted until a snapshot shows it', () => {
    const s = [snap('2026-11-30', { f: 100_000_00 }), snap('2026-12-01', { f: 100_100_00 })]
    // Units added at 2 PM on 1 Dec: the 2 Dec snapshot will have them; it is past midnight and it does not exist yet.
    const late = [buy({ amountPaise: 44_840_00, updatedAt: '2026-12-01T08:30:00.000Z' })]
    const c = changes('week', '2026-12-02', s, late, [h({ id: 'f' })])
    const tue = c.rows.find((r) => r.period.first === '2026-12-01')!
    expect(tue).toMatchObject({ totalPaise: 0, marketPaise: 0, putInPaise: 0 })
    // The next morning's snapshot has the units: the money shows as put in, not as a market gain.
    const next = changes('week', '2026-12-03', [...s, snap('2026-12-02', { f: 144_940_00 })], late, [h({ id: 'f' })])
    expect(next.rows.find((r) => r.period.first === '2026-12-01')).toMatchObject({ totalPaise: 44_840_00, putInPaise: 44_840_00, marketPaise: 0 })
  })
})

describe('price health', () => {
  const run = (at: string, p: Partial<PriceRun> = {}): PriceRun => ({ at, updated: 3, wanted: 3, priced: 3, notes: '', ...p })
  const fund = h({ id: 'f', code: '100001', units: '1', pricePaise: 100, priceDate: '2026-11-28' })
  const stale = h({ id: 's', type: 'stock', code: 'TCS', units: '1', pricePaise: 100, priceDate: '2026-11-20' })
  const always = () => true

  it('ok when today\'s run happened; late when it did not; the last 7 days by date', () => {
    const runs = [run('2026-12-01T01:34:00.000Z'), run('2026-11-30T01:33:00.000Z'), run('2026-11-28T01:35:00.000Z')]
    const ok = priceHealth(runs, ['readInbox', 'refreshPrices'], [fund], always, '2026-12-01T06:00:00.000Z')
    expect(ok.state).toBe('ok')
    expect(ok.days.map((d) => [d.date, d.run !== null])).toEqual([
      ['2026-12-01', true], ['2026-11-30', true], ['2026-11-29', false], ['2026-11-28', true], ['2026-11-27', false], ['2026-11-26', false], ['2026-11-25', false],
    ])
    expect(priceHealth(runs.slice(1), null, [], always, '2026-12-01T06:00:00.000Z').state).toBe('late')
    // Before 8 AM in India, yesterday's run is enough.
    expect(priceHealth(runs.slice(1), null, [], always, '2026-12-01T01:00:00.000Z').state).toBe('ok')
  })

  it('says when the morning trigger is missing or nothing ever ran', () => {
    expect(priceHealth([run('2026-12-01T01:34:00.000Z')], ['readInbox'], [], always, '2026-12-01T06:00:00.000Z').state).toBe('no trigger')
    expect(priceHealth([], ['readInbox', 'refreshPrices'], [], always, '2026-12-01T06:00:00.000Z').state).toBe('never')
  })

  it('flags prices more than 3 working days old', () => {
    const r = priceHealth([], null, [fund, stale, h({ id: 'x', type: 'ppf' })], always, '2026-12-01T06:00:00.000Z')
    expect(r.stale.map((x) => x.holding.id)).toEqual(['s'])
    expect(addDays('2026-12-01' as ISODate, -1)).toBe('2026-11-30')
  })
})
