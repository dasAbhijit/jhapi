/**
 * Ask's change tools. Gemini can propose any change the app can make: add, edit or remove a holding or a goal,
 * set which holdings are set aside for which goal, correct, add or remove transactions, rename payees, add
 * category rules, update prices or read email now. Nothing changes here: each tool builds a proposal card with
 * the exact records to save and a plain description; the owner taps Apply (or Dismiss).
 *
 * Proposals are checked like the app's own forms: a bad value is sent back to Gemini as an error to fix,
 * not shown to the owner.
 */
import { aliasMap, senderKey, shownName } from '../aliases'
import type { ISODate } from '../dates'
import { readTags, type Goal, type GoalTag } from '../goalPlan'
import { blankHolding, HOLDING_TYPES, valueHolding, type Holding, type HoldingType } from '../holdings'
import { formatRupees } from '../money'
import { accountName, type Rule, type Txn } from '../records'
import type { AskData, LookupResult } from './lookups'

export type Op =
  | { op: 'holding'; holding: Holding }
  | { op: 'goal'; goal: Goal }
  | { op: 'txns'; txns: Txn[] }
  | { op: 'rule'; rule: Rule; applyToPast: boolean }
  | { op: 'name'; counterparty: string; showAs: string }
  | { op: 'prices' }
  | { op: 'inbox' }

/** A change for the owner to Apply or Dismiss. */
export interface Proposal {
  id: string
  title: string
  /** What changes, one line each ("Category: Food → Bills"). */
  lines: string[]
  /** Where to see the record in the app. */
  link?: { label: string; to: string }
  ops: Op[]
  /** The id of the record added or changed, so a later proposal can refer to it. */
  recordId?: string
}

const rs = (p: number | null) => (p === null ? '—' : formatRupees(p))
const isDate = (s: unknown): s is ISODate => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s))
const str = (s: unknown) => (typeof s === 'string' ? s.trim() : '')
const has = (a: Record<string, unknown>, k: string) => a[k] !== undefined && a[k] !== null && a[k] !== ''

class Bad extends Error {}
const bad = (m: string): never => {
  throw new Bad(m)
}
function money(v: unknown, what: string): number {
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[₹,\s]/g, ''))
  if (!Number.isFinite(n) || n < 0) bad(`${what} must be an amount in rupees, 0 or more.`)
  return Math.round(n * 100)
}
function num(v: unknown, what: string, min: number, max: number): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < min || n > max) bad(`${what} must be a number from ${min} to ${max}.`)
  return n
}
function date(v: unknown, what: string): ISODate {
  if (!isDate(v)) bad(`${what} must be a date as YYYY-MM-DD.`)
  return v as ISODate
}

const TYPE_LIST = Object.entries(HOLDING_TYPES).map(([k, t]) => `${k} (${t.label})`).join(', ')

export function proposalTools() {
  return [
    {
      name: 'propose_category',
      description: "Propose moving all of a payee's transactions to a category, optionally with a rule for future ones.",
      parameters: { type: 'object', properties: { payee: { type: 'string' }, category: { type: 'string' }, rule: { type: 'boolean' } }, required: ['payee', 'category'] },
    },
    {
      name: 'propose_display_name',
      description: "Propose a friendlier name to show for a payee (the bank's name stays underneath).",
      parameters: { type: 'object', properties: { payee: { type: 'string' }, show_as: { type: 'string' } }, required: ['payee', 'show_as'] },
    },
    {
      name: 'propose_rule',
      description: 'Propose a category rule: transactions whose payee contains the text go to the category. Optionally recategorise past ones too.',
      parameters: { type: 'object', properties: { contains: { type: 'string' }, category: { type: 'string' }, apply_to_past: { type: 'boolean' } }, required: ['contains', 'category'] },
    },
    {
      name: 'propose_transaction_edit',
      description: 'Propose correcting one transaction (by its id from find_transactions): category, payee, amount, date, direction, note, whether it counts, or removing it.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          category: { type: 'string' },
          payee: { type: 'string', description: "The payee name as stored (to show a different name for all of a payee's transactions, use propose_display_name)." },
          amount_rupees: { type: 'number' },
          date: { type: 'string', description: 'YYYY-MM-DD' },
          direction: { type: 'string', enum: ['out', 'in'] },
          note: { type: 'string' },
          counted: { type: 'boolean', description: 'false to leave it out of totals (e.g. a duplicate or a refund pair).' },
          remove: { type: 'boolean' },
        },
        required: ['id'],
      },
    },
    {
      name: 'propose_new_transaction',
      description: 'Propose adding a transaction by hand (cash, or one no email reported).',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'YYYY-MM-DD' },
          amount_rupees: { type: 'number' },
          direction: { type: 'string', enum: ['out', 'in'] },
          payee: { type: 'string' },
          category: { type: 'string' },
          account: { type: 'string', description: 'e.g. "Axis Bank", "ICICI Card" or "Cash". Default Cash.' },
          note: { type: 'string' },
        },
        required: ['date', 'amount_rupees', 'direction', 'payee'],
      },
    },
    {
      name: 'propose_holding',
      description: `Propose adding a holding (asset or loan), editing one (give its id from holdings_summary or loans_summary; only the fields given change) or removing one. Types: ${TYPE_LIST}.`,
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Existing holding to edit or remove. Leave out to add a new one.' },
          type: { type: 'string', enum: Object.keys(HOLDING_TYPES) },
          name: { type: 'string' },
          institution: { type: 'string', description: 'Bank, fund house, broker or lender.' },
          code: { type: 'string', description: 'Fund: AMFI scheme code or ISIN. Stock/ETF/SGB: NSE symbol. Used for daily prices.' },
          units: { type: 'string', description: 'Decimal, e.g. "123.456".' },
          price_rupees: { type: 'number' },
          invested_rupees: { type: 'number', description: 'Money put in. Loans: the amount borrowed. EPF/PPF/SSY: the balance on start_date. Property: the purchase price.' },
          value_rupees: { type: 'number', description: 'Current value typed by the owner (manual types, or to override). Loans: amount owed now. Property: the latest valuation (set value_date to the valuation date, today if not said).' },
          value_date: { type: 'string' },
          rate_pct: { type: 'number', description: 'Interest rate, % a year. Property: expected growth % a year, applied from the latest valuation.' },
          start_date: { type: 'string', description: 'Deposit date; EPF/PPF/SSY balance date (1 April); loans: first EMI date; property: purchase date.' },
          maturity_date: { type: 'string' },
          monthly_rupees: { type: 'number', description: 'Ongoing monthly SIP or contribution; RD instalment.' },
          tenure_months: { type: 'number', description: 'Loan or RD length in months.' },
          compounding: { type: 'string', enum: ['monthly', 'quarterly', 'half-yearly', 'yearly'] },
          payout: { type: 'boolean', description: 'Interest is paid out, not added.' },
          notes: { type: 'string' },
          remove: { type: 'boolean' },
        },
      },
    },
    {
      name: 'propose_goal',
      description: 'Propose adding a goal, editing one (give its id from goals_summary; only the fields given change) or removing one. "shares" replaces which holdings are set aside for it.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          cost_today_rupees: { type: 'number' },
          target_year: { type: 'number' },
          inflation_pct: { type: 'number' },
          return_pct: { type: 'number', description: 'Expected yearly return; leave out to use the holdings\' usual returns.' },
          monthly_sip_rupees: { type: 'number', description: "The goal's own SIP, on top of the set-aside holdings' SIPs." },
          top_up_pct: { type: 'number', description: 'Yearly SIP top-up, % (default 10).' },
          shares: { type: 'array', items: { type: 'object', properties: { holding_id: { type: 'string' }, pct: { type: 'number' } }, required: ['holding_id', 'pct'] } },
          notes: { type: 'string' },
          remove: { type: 'boolean' },
        },
      },
    },
    {
      name: 'propose_goal_share',
      description: 'Propose setting aside a share of one holding for one goal (0 removes it), leaving the goal\'s other holdings as they are.',
      parameters: { type: 'object', properties: { goal_id: { type: 'string' }, holding_id: { type: 'string' }, pct: { type: 'number' } }, required: ['goal_id', 'holding_id', 'pct'] },
    },
    {
      name: 'propose_app_action',
      description: 'Propose running an app action: update_prices (fetch fund NAVs and stock prices now) or read_email_now (check the inbox for new bank and fund emails now).',
      parameters: { type: 'object', properties: { action: { type: 'string', enum: ['update_prices', 'read_email_now'] } }, required: ['action'] },
    },
  ]
}

export const PROPOSAL_NAMES = proposalTools().map((t) => t.name)

const HOLDING_FIELDS: [string, keyof Holding, 'text' | 'money' | 'date' | 'pct' | 'int' | 'units' | 'bool' | 'enum', string][] = [
  ['name', 'name', 'text', 'Name'],
  ['institution', 'institution', 'text', 'Institution'],
  ['code', 'code', 'text', 'Code'],
  ['units', 'units', 'units', 'Units'],
  ['price_rupees', 'pricePaise', 'money', 'Price'],
  ['invested_rupees', 'investedPaise', 'money', 'Invested'],
  ['value_rupees', 'valuePaise', 'money', 'Value'],
  ['value_date', 'valueDate', 'date', 'Value as of'],
  ['rate_pct', 'ratePct', 'pct', 'Rate %'],
  ['start_date', 'startDate', 'date', 'Start'],
  ['maturity_date', 'maturityDate', 'date', 'Maturity'],
  ['monthly_rupees', 'monthlyPaise', 'money', 'Monthly'],
  ['tenure_months', 'tenureMonths', 'int', 'Months'],
  ['compounding', 'compounding', 'enum', 'Compounding'],
  ['payout', 'payout', 'bool', 'Interest paid out'],
  ['notes', 'notes', 'text', 'Notes'],
]

function show(v: unknown, kind: string): string {
  if (v === null || v === undefined || v === '') return '—'
  if (kind === 'money') return rs(v as number)
  if (kind === 'bool') return v ? 'yes' : 'no'
  return String(v)
}

function holdingProposal(args: Record<string, unknown>, data: AskData, today: ISODate, newId: () => string): Proposal {
  const id = str(args.id)
  const base = id ? data.holdings.find((h) => h.id === id && !h.deleted) : undefined
  if (id && !base) bad(`There is no holding with id ${id}. Use holdings_summary or loans_summary for ids.`)
  if (base && args.remove === true) {
    return { id: newId(), title: `Remove ${base.name}`, lines: [`${HOLDING_TYPES[base.type].label}, worth ${rs(valueHolding(base, today).valuePaise)} today`, 'It is marked deleted in the sheet; goals stop counting it.'], ops: [{ op: 'holding', holding: { ...base, deleted: true } }] }
  }
  let type: HoldingType
  if (has(args, 'type')) {
    if (!(str(args.type) in HOLDING_TYPES)) bad(`type must be one of: ${Object.keys(HOLDING_TYPES).join(', ')}.`)
    type = str(args.type) as HoldingType
  } else if (base) {
    type = base.type
  } else {
    type = bad('A new holding needs a type.')
  }
  const h: Holding = base ? { ...base, type } : { ...blankHolding(type, newId()), name: HOLDING_TYPES[type].label }
  const lines: string[] = []
  if (base && type !== base.type) lines.push(`Type: ${HOLDING_TYPES[base.type].label} → ${HOLDING_TYPES[type].label}`)
  for (const [arg, key, kind, label] of HOLDING_FIELDS) {
    if (!has(args, arg)) continue
    const v = args[arg]
    let next: unknown
    if (kind === 'text') next = String(v).trim().slice(0, key === 'notes' ? 2000 : 300)
    else if (kind === 'money') next = money(v, label)
    else if (kind === 'date') next = date(v, label)
    else if (kind === 'pct') next = num(v, label, 0, 100)
    else if (kind === 'int') next = Math.round(num(v, label, 1, 1200))
    else if (kind === 'units') {
      if (!/^\d+(\.\d{1,6})?$/.test(String(v).trim())) bad('units must be a number like 123.456.')
      next = String(v).trim()
    } else if (kind === 'bool') next = v === true
    else if (kind === 'enum') {
      if (!['monthly', 'quarterly', 'half-yearly', 'yearly'].includes(String(v))) bad('compounding must be monthly, quarterly, half-yearly or yearly.')
      next = String(v)
    }
    if (base && base[key] === next) continue
    lines.push(base ? `${label}: ${show(base[key], kind)} → ${show(next, kind)}` : `${label}: ${show(next, kind)}`)
    ;(h as unknown as Record<string, unknown>)[key] = next
  }
  // Units given in full count as of today: purchase emails up to today are already in them.
  if (h.units && h.units !== base?.units) h.unitsDate = today
  if (base && lines.length === 0) bad('Nothing would change: give the fields to change.')
  const v = valueHolding(h, today)
  lines.push(v.missing ? `Value: not worked out yet (${v.missing})` : `Value today: ${rs(Math.abs(v.valuePaise))}`)
  return {
    id: newId(),
    title: base ? `Change ${base.name}` : `Add ${HOLDING_TYPES[type].label}: ${h.name}`,
    lines,
    link: base ? { label: 'Open the holding', to: `/portfolio/${encodeURIComponent(base.id)}` } : undefined,
    ops: [{ op: 'holding', holding: h }],
    recordId: h.id,
  }
}

function checkShares(goalId: string, tags: GoalTag[], data: AskData) {
  for (const t of tags) {
    const h = data.holdings.find((x) => x.id === t.holdingId && !x.deleted)
    if (!h) bad(`There is no holding with id ${t.holdingId}.`)
    if (HOLDING_TYPES[h!.type].cls === 'liabilities') bad(`${h!.name} is a loan; only assets can be set aside for a goal.`)
    const others = data.goals.filter((g) => !g.deleted && g.id !== goalId).reduce((s, g) => s + (g.tags.find((x) => x.holdingId === t.holdingId)?.pct ?? 0), 0)
    if (others + t.pct > 100) bad(`${h!.name} would be set aside ${others + t.pct}% across goals; other goals already have ${others}%.`)
  }
}

function goalProposal(args: Record<string, unknown>, data: AskData, today: ISODate, newId: () => string): Proposal {
  const id = str(args.id)
  const base = id ? data.goals.find((g) => g.id === id && !g.deleted) : undefined
  if (id && !base) bad(`There is no goal with id ${id}. Use goals_summary for ids.`)
  if (base && args.remove === true) return { id: newId(), title: `Remove the goal ${base.name}`, lines: ['Its holdings are no longer set aside for it.'], ops: [{ op: 'goal', goal: { ...base, deleted: true } }] }
  const g: Goal = base
    ? { ...base }
    : { id: newId(), name: '', costTodayPaise: 0, targetYear: Number(today.slice(0, 4)) + 10, inflationPct: 6, returnPct: null, sipPaise: 0, topUpPct: 10, tags: [], notes: '', updatedAt: '', deleted: false }
  const lines: string[] = []
  const set = <K extends keyof Goal>(key: K, next: Goal[K], label: string, fmt: (v: Goal[K]) => string = (v) => String(v ?? '—')) => {
    if (base && base[key] === next) return
    lines.push(base ? `${label}: ${fmt(base[key])} → ${fmt(next)}` : `${label}: ${fmt(next)}`)
    g[key] = next
  }
  if (has(args, 'name')) set('name', str(args.name).slice(0, 200), 'Name')
  if (has(args, 'cost_today_rupees')) set('costTodayPaise', money(args.cost_today_rupees, 'Cost today'), 'Cost today', (v) => rs(v as number))
  if (has(args, 'target_year')) set('targetYear', Math.round(num(args.target_year, 'Target year', Number(today.slice(0, 4)), 2200)), 'Target year')
  if (has(args, 'inflation_pct')) set('inflationPct', num(args.inflation_pct, 'Inflation', 0, 30), 'Inflation %')
  if (has(args, 'return_pct')) set('returnPct', num(args.return_pct, 'Expected return', 0, 30), 'Expected return %')
  if (has(args, 'monthly_sip_rupees')) set('sipPaise', money(args.monthly_sip_rupees, 'Monthly SIP'), "Goal's own monthly SIP", (v) => rs(v as number))
  if (has(args, 'top_up_pct')) set('topUpPct', num(args.top_up_pct, 'Yearly top-up', 0, 100), 'Yearly top-up %')
  if (has(args, 'notes')) set('notes', str(args.notes).slice(0, 2000), 'Notes')
  if (Array.isArray(args.shares)) {
    const tags: GoalTag[] = readTags((args.shares as { holding_id?: unknown; pct?: unknown }[]).map((s) => `${str(s.holding_id)}:${Number(s.pct)}`).join('; '))
    checkShares(g.id, tags, data)
    const name = (hid: string) => data.holdings.find((h) => h.id === hid)?.name ?? hid
    const fmt = (ts: GoalTag[]) => (ts.length ? ts.map((t) => `${name(t.holdingId)} ${t.pct}%`).join(', ') : 'none')
    if (!base || fmt(base.tags) !== fmt(tags)) lines.push(base ? `Set aside: ${fmt(base.tags)} → ${fmt(tags)}` : `Set aside: ${fmt(tags)}`)
    g.tags = tags
  }
  if (!base && (!g.name || g.costTodayPaise <= 0)) bad('A new goal needs a name and its cost today.')
  if (base && lines.length === 0) bad('Nothing would change: give the fields to change.')
  return {
    id: newId(),
    title: base ? `Change the goal ${base.name}` : `Add the goal ${g.name}`,
    lines,
    link: base ? { label: 'Open the goal', to: `/goals/${encodeURIComponent(base.id)}` } : undefined,
    ops: [{ op: 'goal', goal: g }],
    recordId: g.id,
  }
}

/** Runs a propose_ tool. Returns null when `name` is not one. */
export function runProposal(name: string, args: Record<string, unknown>, data: AskData, today: ISODate, newId: () => string): LookupResult | null {
  if (!PROPOSAL_NAMES.includes(name)) return null
  const names = aliasMap(data.names)
  try {
    let p: Proposal
    switch (name) {
      case 'propose_category': {
        const payee = str(args.payee)
        const category = str(args.category)
        if (!payee || !category) bad('payee and category are needed.')
        const key = senderKey(payee, names)
        const hits = data.transactions.filter((t) => !t.deleted && key && senderKey(t.counterparty, names) === key && t.category !== category)
        if (hits.length === 0) bad('No transactions from that payee to change (or they already have that category).')
        const shown = shownName(hits[0].counterparty, names).title
        const ops: Op[] = [{ op: 'txns', txns: hits.map((t) => ({ ...t, category })) }]
        if (args.rule === true) for (const c of new Set(hits.map((t) => t.counterparty))) ops.push({ op: 'rule', rule: { id: newId(), contains: c, category, updatedAt: '', deleted: false }, applyToPast: false })
        p = {
          id: newId(), title: `${shown} → ${category}`,
          lines: [`${hits.length} transaction${hits.length === 1 ? '' : 's'} (${rs(hits.reduce((s, t) => s + t.amountPaise, 0))}) move to ${category}`, ...(args.rule === true ? ['Future ones from this payee go there too'] : [])],
          link: { label: 'Review in Transactions', to: `/transactions?q=${encodeURIComponent(shown)}` }, ops,
        }
        break
      }
      case 'propose_display_name': {
        const payee = str(args.payee)
        const showAs = str(args.show_as).slice(0, 100)
        const key = senderKey(payee, names)
        const hits = data.transactions.filter((t) => !t.deleted && key && senderKey(t.counterparty, names) === key)
        if (!showAs || hits.length === 0) bad('No transactions from that payee.')
        const shown = shownName(hits[0].counterparty, names).title
        p = { id: newId(), title: `Show ${shown} as “${showAs}”`, lines: [`${hits.length} transaction${hits.length === 1 ? '' : 's'}; the bank's name stays underneath`], link: { label: 'Review in Transactions', to: `/transactions?q=${encodeURIComponent(shown)}` }, ops: [{ op: 'name', counterparty: hits[0].counterparty, showAs }] }
        break
      }
      case 'propose_rule': {
        const contains = str(args.contains).slice(0, 200)
        const category = str(args.category).slice(0, 60)
        if (!contains || !category) bad('contains and category are needed.')
        const past = data.transactions.filter((t) => !t.deleted && t.counterparty.toLowerCase().includes(contains.toLowerCase()) && t.category !== category)
        p = {
          id: newId(), title: `Rule: “${contains}” → ${category}`,
          lines: [`Future transactions whose payee contains “${contains}” go to ${category}`, args.apply_to_past === true ? `${past.length} past transaction${past.length === 1 ? '' : 's'} move too` : 'Past transactions stay as they are'],
          ops: [{ op: 'rule', rule: { id: newId(), contains, category, updatedAt: '', deleted: false }, applyToPast: args.apply_to_past === true }],
        }
        break
      }
      case 'propose_transaction_edit': {
        const t = data.transactions.find((x) => x.id === str(args.id) && !x.deleted)
        if (!t) bad(`There is no transaction with id ${str(args.id)}. Use find_transactions for ids.`)
        const was = t!
        const shown = shownName(was.counterparty, names).title
        const head = `${shown}, ${rs(was.amountPaise)} on ${was.date}`
        if (args.remove === true) {
          p = { id: newId(), title: `Remove ${head}`, lines: ['Marked deleted in the sheet; it leaves every total.'], link: { label: 'Open the transaction', to: `/transactions/${encodeURIComponent(was.id)}` }, ops: [{ op: 'txns', txns: [{ ...was, deleted: true }] }] }
          break
        }
        const next: Txn = { ...was }
        const lines: string[] = []
        if (has(args, 'category') && str(args.category) !== was.category) { next.category = str(args.category).slice(0, 60); lines.push(`Category: ${was.category} → ${next.category}`) }
        if (has(args, 'payee') && str(args.payee) !== was.counterparty) { next.counterparty = str(args.payee).slice(0, 300); lines.push(`Payee: ${was.counterparty} → ${next.counterparty}`) }
        if (has(args, 'amount_rupees')) { const a = money(args.amount_rupees, 'Amount'); if (a <= 0) bad('Amount must be more than 0.'); if (a !== was.amountPaise) { next.amountPaise = a; lines.push(`Amount: ${rs(was.amountPaise)} → ${rs(a)}`) } }
        if (has(args, 'date')) { const d = date(args.date, 'Date'); if (d !== was.date) { next.date = d; lines.push(`Date: ${was.date} → ${d}`) } }
        if (has(args, 'direction')) { const d = str(args.direction) === 'in' ? 'credit' : 'debit'; if (d !== was.direction) { next.direction = d; lines.push(`Direction: ${was.direction === 'debit' ? 'money out' : 'money in'} → ${d === 'debit' ? 'money out' : 'money in'}`) } }
        if (has(args, 'note') && str(args.note) !== was.note) { next.note = str(args.note).slice(0, 2000); lines.push(`Note: ${next.note || '(none)'}`) }
        if (args.counted === false && was.status !== 'ignored') {
          next.status = 'ignored'
          lines.push('Left out of totals')
        } else if (args.counted === true && was.status === 'ignored') {
          next.status = was.source === 'email' ? 'verified' : 'manual'
          lines.push('Counted in totals again')
        }
        if (lines.length === 0) bad('Nothing would change: give the fields to change.')
        p = { id: newId(), title: `Correct ${head}`, lines, link: { label: 'Open the transaction', to: `/transactions/${encodeURIComponent(was.id)}` }, ops: [{ op: 'txns', txns: [next] }] }
        break
      }
      case 'propose_new_transaction': {
        const d = date(args.date, 'Date')
        const amount = money(args.amount_rupees, 'Amount')
        if (amount <= 0) bad('Amount must be more than 0.')
        const payee = str(args.payee).slice(0, 300)
        if (!payee) bad('payee is needed.')
        const want = str(args.account) || 'Cash'
        const keys = [...new Set(data.transactions.map((t) => t.account).filter(Boolean))].filter((k) => accountName(k).toLowerCase() === want.toLowerCase())
        const account = keys.length === 1 ? keys[0] : want
        const t: Txn = {
          id: newId(), date: d, time: '', account, direction: str(args.direction) === 'in' ? 'credit' : 'debit', amountPaise: amount, counterparty: payee, category: str(args.category).slice(0, 60) || 'Other',
          channel: 'other', reference: '', balancePaise: null, status: 'manual', source: 'app', note: str(args.note).slice(0, 2000), emailId: '', template: '', updatedAt: '', deleted: false,
        }
        p = {
          id: newId(), title: `Add ${t.direction === 'debit' ? 'payment to' : 'money from'} ${payee}, ${rs(amount)}`,
          lines: [`Date: ${d}`, `Category: ${t.category}`, `Account: ${keys.length === 1 ? accountName(account) : account}`, ...(t.note ? [`Note: ${t.note}`] : [])],
          ops: [{ op: 'txns', txns: [t] }],
          recordId: t.id,
        }
        break
      }
      case 'propose_holding':
        p = holdingProposal(args, data, today, newId)
        break
      case 'propose_goal':
        p = goalProposal(args, data, today, newId)
        break
      case 'propose_goal_share': {
        const g = data.goals.find((x) => x.id === str(args.goal_id) && !x.deleted)
        if (!g) bad(`There is no goal with id ${str(args.goal_id)}.`)
        const pct = Math.round(num(args.pct, 'pct', 0, 100))
        const hid = str(args.holding_id)
        const tags = [...g!.tags.filter((t) => t.holdingId !== hid), ...(pct > 0 ? [{ holdingId: hid, pct }] : [])]
        checkShares(g!.id, tags.filter((t) => t.holdingId === hid), data)
        const h = data.holdings.find((x) => x.id === hid)
        const before = g!.tags.find((t) => t.holdingId === hid)?.pct ?? 0
        if (before === pct) bad('Nothing would change.')
        p = { id: newId(), title: `${h?.name ?? hid} for ${g!.name}: ${before}% → ${pct}%`, lines: [pct ? `${pct}% of its value and SIP count towards ${g!.name}` : `It is no longer set aside for ${g!.name}`], link: { label: 'Open Funds & goals', to: '/goals/funds' }, ops: [{ op: 'goal', goal: { ...g!, tags } }] }
        break
      }
      case 'propose_app_action': {
        const a = str(args.action)
        if (a === 'update_prices') p = { id: newId(), title: 'Update prices now', lines: ['Fetch fund NAVs and stock prices, and save net worth'], ops: [{ op: 'prices' }] }
        else if (a === 'read_email_now') p = { id: newId(), title: 'Read email now', lines: ['Check the inbox for new bank and fund emails'], ops: [{ op: 'inbox' }] }
        else p = bad('action must be update_prices or read_email_now.')
        break
      }
      default:
        return null
    }
    return {
      result: { shown: true, title: p.title, changes: p.lines, id: p.recordId ?? null, note: 'Shown to the owner as a card. Nothing has changed yet; they tap Apply or Dismiss.' },
      seen: { name, about: p.title, rows: p.ops.reduce((s, o) => s + (o.op === 'txns' ? o.txns.length : 1), 0) },
      suggestion: p,
    }
  } catch (e) {
    if (!(e instanceof Bad)) throw e
    return { result: { shown: false, error: e.message }, seen: { name, about: `not shown: ${e.message}`, rows: 0 } }
  }
}
