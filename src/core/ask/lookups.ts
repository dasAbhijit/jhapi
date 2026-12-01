/**
 * Ask's read-only lookups. Gemini never gets the data in bulk: it calls these by name, the app runs them on
 * the device's copy of the sheet, and only the results go back. Every number in an answer comes from here.
 *
 * What may leave the device: dates, amounts in rupees, display names (the bank's payee name when none is
 * set), categories, bank names without digits, holding and goal names and types, and figures worked out
 * from them. Never: account or card numbers, reference numbers, balances, notes, email text, the sheet's
 * address or secret code.
 */
import { aliasMap, senderKey, shownName, type Alias } from '../aliases'
import { changes, type View } from '../changes'
import type { ISODate } from '../dates'
import type { FundBuy } from '../fundBuys'
import { viewGoal, type Goal } from '../goalPlan'
import { CLASS_LABELS, HOLDING_TYPES, valueHolding, type Holding } from '../holdings'
import { loanStatus } from '../loans'
import type { Snapshot as NetWorthSnapshot } from '../networth'
import { accountName, counts, type Txn } from '../records'

export interface AskData {
  transactions: Txn[]
  holdings: Holding[]
  goals: Goal[]
  names: Alias[]
  netWorth: NetWorthSnapshot[]
  fundBuys: FundBuy[]
  lastInboxRun: string
  pulledAt: string
}

/** What one lookup sent, for "What Gemini saw". */
export interface Seen {
  name: string
  /** A short description of the arguments, e.g. "1 Nov – 30 Nov, by category, money out". */
  about: string
  rows: number
}

/** A suggested change for the owner to Apply or Dismiss. */
export type Suggestion =
  | { kind: 'category'; id: string; payee: string; counterparties: string[]; category: string; rule: boolean; txnIds: string[]; totalPaise: number }
  | { kind: 'name'; id: string; payee: string; counterparty: string; showAs: string; rows: number }

/** A link back into Transactions, e.g. "See 34 Food transactions". */
export interface AskLink {
  label: string
  q: string
}

export interface LookupResult {
  result: unknown
  seen: Seen
  link?: AskLink
  suggestion?: Suggestion
}

/** Amounts go out in rupees with paise, never as paise. */
const rs = (paise: number) => Math.round(paise) / 100
const NOT_SPENDING = new Set(['Transfer', 'Investments', 'Refund'])
const isDate = (s: unknown): s is ISODate => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
const str = (s: unknown) => (typeof s === 'string' ? s.trim() : '')
const num = (s: unknown) => (typeof s === 'number' && Number.isFinite(s) ? s : null)
const short = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

function range(args: Record<string, unknown>, today: ISODate): { from: ISODate; to: ISODate } {
  const to = isDate(args.to) ? args.to : today
  const from = isDate(args.from) ? args.from : (`${today.slice(0, 7)}-01` as ISODate)
  return from <= to ? { from, to } : { from: to, to: from }
}

/** The tools Gemini is offered, in its function-declaration format. */
export function toolDeclarations(suggestions: boolean) {
  const dateRange = {
    from: { type: 'string', description: 'First day, YYYY-MM-DD. Default: the 1st of this month.' },
    to: { type: 'string', description: 'Last day, YYYY-MM-DD. Default: today.' },
  }
  const tools: { name: string; description: string; parameters?: object }[] = [
    { name: 'today', description: "Today's date, the Indian financial year, and how far back the data goes. Call this first when dates matter." },
    {
      name: 'spending_by',
      description: 'Totals of money out (spending, excluding transfers between own accounts, investments and refunds) or money in, grouped. Top 20 groups.',
      parameters: {
        type: 'object',
        properties: {
          ...dateRange,
          group: { type: 'string', enum: ['category', 'payee', 'month', 'account'], description: 'How to group.' },
          direction: { type: 'string', enum: ['out', 'in'], description: 'Money out (default) or in.' },
        },
      },
    },
    {
      name: 'find_transactions',
      description: 'Individual transactions, newest first, at most 50, with the total and count of all matches.',
      parameters: {
        type: 'object',
        properties: {
          ...dateRange,
          text: { type: 'string', description: 'Part of the payee or category name.' },
          category: { type: 'string', description: 'Exact category, e.g. Food.' },
          min: { type: 'number', description: 'Smallest amount in rupees.' },
          max: { type: 'number', description: 'Largest amount in rupees.' },
          direction: { type: 'string', enum: ['out', 'in', 'any'] },
        },
      },
    },
    { name: 'recurring_payments', description: 'Payees paid on a regular cycle in the last year (subscriptions, rent, SIPs, EMIs) with the usual amount and cycle.' },
    { name: 'holdings_summary', description: 'Investments and other assets: value per class and per holding, with how each value was found.' },
    { name: 'loans_summary', description: 'Loans and dues: outstanding amount, EMI, rate and EMIs left.' },
    { name: 'goals_summary', description: "Goals: cost today and in the target year, money set aside, SIP now (with yearly top-up), SIP needed, on track or behind, chance of reaching it." },
    {
      name: 'portfolio_changes',
      description: 'How the portfolio (holdings, without loans) changed: the last 7 days day by day, the last 4 weeks week by week, or the last 12 months month by month; each split into market move and money put in; biggest movers.',
      parameters: { type: 'object', properties: { period: { type: 'string', enum: ['week', 'month', 'year'] } } },
    },
  ]
  if (suggestions) {
    tools.push(
      {
        name: 'suggest_category',
        description: "Suggest moving all of a payee's transactions to a category (and optionally a rule for future ones). The owner sees a card and decides; nothing changes until they tap Apply.",
        parameters: {
          type: 'object',
          properties: { payee: { type: 'string', description: 'The payee name as the lookups showed it.' }, category: { type: 'string' }, rule: { type: 'boolean', description: 'Also file future transactions from this payee under it.' } },
          required: ['payee', 'category'],
        },
      },
      {
        name: 'suggest_display_name',
        description: "Suggest a friendlier name to show for a payee (the bank's name stays underneath). The owner decides; nothing changes until Apply.",
        parameters: { type: 'object', properties: { payee: { type: 'string' }, show_as: { type: 'string' } }, required: ['payee', 'show_as'] },
      },
    )
  }
  return tools
}

export const LOOKUP_NAMES = ['today', 'spending_by', 'find_transactions', 'recurring_payments', 'holdings_summary', 'loans_summary', 'goals_summary', 'portfolio_changes']
export const SUGGESTION_NAMES = ['suggest_category', 'suggest_display_name']

export function runLookup(name: string, args: Record<string, unknown>, data: AskData, today: ISODate, newId: () => string = () => crypto.randomUUID()): LookupResult {
  const names = aliasMap(data.names)
  const live = data.transactions.filter(counts)
  const display = (t: Txn) => shownName(t.counterparty, names).title || '(no name)'

  switch (name) {
    case 'today': {
      const first = live.reduce<string | null>((m, t) => (!m || t.date < m ? t.date : m), null)
      const y = Number(today.slice(0, 4))
      const fy = Number(today.slice(5, 7)) >= 4 ? `${y}-${String(y + 1).slice(2)}` : `${y - 1}-${String(y).slice(2)}`
      return {
        result: { today, financial_year: fy, transactions_from: first, transactions: live.length, last_synced: data.pulledAt || null, last_read_from_email: data.lastInboxRun || null },
        seen: { name, about: 'date and how far back the data goes', rows: 1 },
      }
    }
    case 'spending_by': {
      const { from, to } = range(args, today)
      const group = ['category', 'payee', 'month', 'account'].includes(str(args.group)) ? str(args.group) : 'category'
      const out = str(args.direction) !== 'in'
      const groups = new Map<string, { rupees: number; count: number }>()
      let total = 0
      let count = 0
      for (const t of live) {
        if (t.date < from || t.date > to || t.direction !== (out ? 'debit' : 'credit')) continue
        if (out ? NOT_SPENDING.has(t.category) : t.category === 'Transfer') continue
        const key = group === 'category' ? t.category || 'Uncategorised' : group === 'payee' ? display(t) : group === 'month' ? t.date.slice(0, 7) : accountName(t.account)
        const g = groups.get(key) ?? { rupees: 0, count: 0 }
        g.rupees += t.amountPaise
        g.count++
        groups.set(key, g)
        total += t.amountPaise
        count++
      }
      const rows = [...groups.entries()]
        .map(([k, g]) => ({ [group]: k, rupees: rs(g.rupees), count: g.count }))
        .sort((a, b) => (group === 'month' ? String(a.month).localeCompare(String(b.month)) : b.rupees - a.rupees))
        .slice(0, 20)
      return {
        result: { from, to, direction: out ? 'out' : 'in', group, total_rupees: rs(total), count, groups: rows },
        seen: { name, about: `${short(from)} – ${short(to)}, by ${group}, money ${out ? 'out' : 'in'}`, rows: rows.length },
      }
    }
    case 'find_transactions': {
      const { from, to } = range(args, today)
      const text = str(args.text).toLowerCase()
      const category = str(args.category).toLowerCase()
      const min = num(args.min)
      const max = num(args.max)
      const dir = str(args.direction)
      const hits = live
        .filter((t) => t.date >= from && t.date <= to)
        .filter((t) => !text || [display(t), t.counterparty, t.category].some((s) => s.toLowerCase().includes(text)))
        .filter((t) => !category || t.category.toLowerCase() === category)
        .filter((t) => (min === null || t.amountPaise >= min * 100) && (max === null || t.amountPaise <= max * 100))
        .filter((t) => (dir === 'out' ? t.direction === 'debit' : dir === 'in' ? t.direction === 'credit' : true))
        .sort((a, b) => (a.date === b.date ? b.time.localeCompare(a.time) : b.date.localeCompare(a.date)))
      const rows = hits.slice(0, 50).map((t) => ({
        date: t.date, rupees: rs(t.amountPaise), direction: t.direction === 'debit' ? 'out' : 'in', payee: display(t), category: t.category, account: accountName(t.account),
      }))
      const q = str(args.text) || str(args.category)
      return {
        result: { from, to, matches: hits.length, total_rupees: rs(hits.reduce((s, t) => s + t.amountPaise, 0)), shown: rows.length, transactions: rows },
        seen: { name, about: `${short(from)} – ${short(to)}${q ? `, "${q}"` : ''}`, rows: rows.length },
        link: q && hits.length ? { label: `See ${hits.length} “${q}” transaction${hits.length === 1 ? '' : 's'}`, q } : undefined,
      }
    }
    case 'recurring_payments': {
      const since = new Date(Date.parse(today) - 400 * 86_400_000).toISOString().slice(0, 10)
      const by = new Map<string, Txn[]>()
      for (const t of live) {
        if (t.direction !== 'debit' || t.date < since || t.category === 'Transfer') continue
        const k = senderKey(t.counterparty, names)
        if (!k) continue
        by.set(k, [...(by.get(k) ?? []), t])
      }
      const rows: { payee: string; category: string; usual_rupees: number; cycle: string; times: number; last: string }[] = []
      for (const ts of by.values()) {
        if (ts.length < 3) continue
        const dates = [...new Set(ts.map((t) => t.date))].sort()
        if (dates.length < 3) continue
        const gaps = dates.slice(1).map((d, i) => (Date.parse(d) - Date.parse(dates[i])) / 86_400_000).sort((a, b) => a - b)
        const gap = gaps[Math.floor(gaps.length / 2)]
        const cycle = gap >= 5 && gap <= 9 ? 'weekly' : gap >= 25 && gap <= 35 ? 'monthly' : gap >= 85 && gap <= 95 ? 'quarterly' : gap >= 350 && gap <= 380 ? 'yearly' : ''
        if (!cycle) continue
        const amounts = ts.map((t) => t.amountPaise).sort((a, b) => a - b)
        // A regular payment repeats a steady amount: most payments within 15% of the usual one.
        const usual = amounts[Math.floor(amounts.length / 2)]
        const steady = amounts.filter((a) => Math.abs(a - usual) <= usual * 0.15).length
        if (steady < 3 || steady < amounts.length * 0.6) continue
        const last = ts.reduce((m, t) => (t.date > m.date ? t : m))
        rows.push({ payee: display(last), category: last.category, usual_rupees: rs(usual), cycle, times: ts.length, last: last.date })
      }
      rows.sort((a, b) => b.usual_rupees - a.usual_rupees)
      return { result: { since, payments: rows.slice(0, 30) }, seen: { name, about: 'regular payments in the last year', rows: Math.min(rows.length, 30) } }
    }
    case 'holdings_summary': {
      const assets = data.holdings.filter((h) => !h.deleted && HOLDING_TYPES[h.type].cls !== 'liabilities')
      const rows = assets.map((h) => {
        const v = valueHolding(h, today)
        return {
          name: h.name, type: HOLDING_TYPES[h.type].label, class: CLASS_LABELS[HOLDING_TYPES[h.type].cls], value_rupees: rs(v.valuePaise),
          invested_rupees: h.investedPaise === null ? null : rs(h.investedPaise), monthly_sip_rupees: h.monthlyPaise ? rs(h.monthlyPaise) : null,
          how: { calc: 'calculated from rate and dates', price: 'units × latest price', manual: 'value typed by the owner', loan: 'loan schedule' }[v.method], as_of: v.asOf || null,
          missing: v.missing ?? null,
        }
      })
      const classes = new Map<string, number>()
      for (const r of rows) classes.set(r.class, (classes.get(r.class) ?? 0) + r.value_rupees)
      return {
        result: { total_rupees: rs(rows.reduce((s, r) => s + r.value_rupees * 100, 0)), by_class: [...classes].map(([c, v]) => ({ class: c, rupees: Math.round(v * 100) / 100 })), holdings: rows },
        seen: { name, about: 'value of each holding', rows: rows.length },
      }
    }
    case 'loans_summary': {
      const loans = data.holdings.filter((h) => !h.deleted && HOLDING_TYPES[h.type].cls === 'liabilities')
      const rows = loans.map((h) => {
        const v = valueHolding(h, today)
        let emi = null
        if (HOLDING_TYPES[h.type].method === 'loan' && h.investedPaise && h.ratePct !== null && h.tenureMonths && h.startDate) {
          const s = loanStatus({ principalPaise: h.investedPaise, ratePct: h.ratePct, months: h.tenureMonths, firstEmiDate: h.startDate }, today)
          emi = { emi_rupees: rs(s.emiPaise), rate_pct: s.ratePct, emis_left: s.emisLeft, next_emi: s.nextEmiDate, interest_paid_rupees: rs(s.interestPaidPaise) }
        }
        return { name: h.name, type: HOLDING_TYPES[h.type].label, outstanding_rupees: rs(-v.valuePaise), ...emi }
      })
      return { result: { loans: rows }, seen: { name, about: 'each loan', rows: rows.length } }
    }
    case 'goals_summary': {
      const rows = data.goals
        .filter((g) => !g.deleted)
        .map((g) => {
          const v = viewGoal(g, data.holdings, today)
          return {
            name: g.name, target_year: g.targetYear, cost_today_rupees: rs(g.costTodayPaise), cost_then_rupees: rs(v.plan.futureCostPaise), inflation_pct: g.inflationPct,
            set_aside_rupees: rs(v.fundedTodayPaise), sip_now_rupees: rs(v.totalSipPaise), yearly_top_up_pct: v.topUpPct, sip_needed_to_start_rupees: rs(v.plan.sipNeededPaise),
            expected_return_pct: v.returnPct, on_track: v.plan.onTrack, chance_pct: Math.round(v.forecast.chance * 100),
            holdings_set_aside: v.parts.map((p) => ({ holding: p.holding.name, share_pct: p.pct })),
          }
        })
      return { result: { goals: rows }, seen: { name, about: 'each goal', rows: rows.length } }
    }
    case 'portfolio_changes': {
      const view = (['week', 'month', 'year'].includes(str(args.period)) ? str(args.period) : 'week') as View
      const c = changes(view, today, data.netWorth, data.fundBuys, data.holdings)
      const rows = c.rows.map((r) => ({
        period: r.period.long, change_rupees: r.totalPaise === null ? null : rs(r.totalPaise), market_rupees: rs(r.marketPaise), put_in_rupees: rs(r.putInPaise), added_by_owner_rupees: rs(r.byHandPaise),
      }))
      return {
        result: {
          period: view, history_starts: c.since, portfolio_now_rupees: c.nowPaise === null ? null : rs(c.nowPaise), change_rupees: c.totalPaise === null ? null : rs(c.totalPaise),
          market_rupees: rs(c.marketPaise), put_in_rupees: rs(c.putInPaise), rows, biggest_movers: c.movers.map((m) => ({ holding: m.holding.name, change_rupees: rs(m.changePaise), pct: m.pct })),
          note: c.waitingForValues
            ? "No usable history yet: the sheet has not started saving each holding's value every morning, so holdings added by hand cannot be told from market moves. Say that changes are not available yet; do not report gains."
            : c.totalPaise === null
              ? 'No history for this period yet.'
              : 'change = market + put_in + added_by_owner. Holdings the owner added or removed by hand are not gains.',
        },
        seen: { name, about: view === 'week' ? 'last 7 days' : view === 'month' ? 'last 4 weeks' : 'last 12 months', rows: rows.length },
      }
    }
    case 'suggest_category': {
      const payee = str(args.payee)
      const category = str(args.category)
      const key = senderKey(payee, names)
      const hits = data.transactions.filter((t) => !t.deleted && key && senderKey(t.counterparty, names) === key && t.category !== category)
      if (!payee || !category || hits.length === 0) {
        return { result: { shown: false, reason: hits.length === 0 ? 'no transactions from that payee to change' : 'payee and category are needed' }, seen: { name, about: `“${payee}” → ${category}`, rows: 0 } }
      }
      const suggestion: Suggestion = {
        kind: 'category', id: newId(), payee: shownName(hits[0].counterparty, names).title, counterparties: [...new Set(hits.map((t) => t.counterparty))], category, rule: args.rule === true,
        txnIds: hits.map((t) => t.id), totalPaise: hits.reduce((s, t) => s + t.amountPaise, 0),
      }
      return { result: { shown: true, transactions: hits.length, note: 'Shown to the owner as a card. Nothing has changed; they decide.' }, seen: { name, about: `“${payee}” → ${category}`, rows: hits.length }, suggestion }
    }
    case 'suggest_display_name': {
      const payee = str(args.payee)
      const showAs = str(args.show_as).slice(0, 100)
      const key = senderKey(payee, names)
      const hits = data.transactions.filter((t) => !t.deleted && key && senderKey(t.counterparty, names) === key)
      if (!showAs || hits.length === 0) return { result: { shown: false, reason: 'no transactions from that payee' }, seen: { name, about: `“${payee}” → “${showAs}”`, rows: 0 } }
      const suggestion: Suggestion = { kind: 'name', id: newId(), payee: shownName(hits[0].counterparty, names).title, counterparty: hits[0].counterparty, showAs, rows: hits.length }
      return { result: { shown: true, transactions: hits.length, note: 'Shown to the owner as a card. Nothing has changed; they decide.' }, seen: { name, about: `“${payee}” → “${showAs}”`, rows: hits.length }, suggestion }
    }
    default:
      return { result: { error: `There is no lookup called ${name}.` }, seen: { name, about: 'not a lookup Jhapi offers', rows: 0 } }
  }
}
