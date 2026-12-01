import { describe, expect, it } from 'vitest'
import { blankHolding, type Holding } from '../holdings'
import type { Txn } from '../records'
import { GeminiError, httpStreamer, runTurn, systemPrompt, testKey, type Content, type GenerateRequest, type Part, type Streamer } from './gemini'
import { runLookup, toolDeclarations, type AskData } from './lookups'

const txn = (p: Partial<Txn>): Txn => ({
  id: p.id ?? 't', date: '2026-11-10', time: '12:00:00', account: 'axis-bank-1111', direction: 'debit', amountPaise: 48000, counterparty: 'SWIGGY', category: 'Food', channel: 'upi',
  reference: '600000000001', balancePaise: 12_345_600, status: 'verified', source: 'email', note: 'secret note', emailId: 'gm1', template: 'axis.upi', updatedAt: '2026-11-10T07:00:00.000Z', deleted: false, ...p,
})
const fund = (p: Partial<Holding>): Holding => ({ ...blankHolding('mf', p.id ?? 'f'), ...p })

const DATA: AskData = {
  transactions: [
    txn({ id: 'a', date: '2026-11-03', amountPaise: 48000 }),
    txn({ id: 'b', date: '2026-11-12', amountPaise: 52000, account: 'icici-credit_card-4444', reference: '700000000002' }),
    txn({ id: 'c', date: '2026-10-05', amountPaise: 30000 }),
    txn({ id: 'd', date: '2026-11-05', counterparty: 'NETFLIX', category: 'Uncategorised', amountPaise: 64900 }),
    txn({ id: 'e', date: '2026-10-05', counterparty: 'NETFLIX', category: 'Uncategorised', amountPaise: 64900 }),
    txn({ id: 'f', date: '2026-09-05', counterparty: 'NETFLIX', category: 'Uncategorised', amountPaise: 64900 }),
    txn({ id: 'g', date: '2026-11-01', direction: 'credit', counterparty: 'ACME PAYROLL', category: 'Salary', amountPaise: 15_000_000 }),
    txn({ id: 'h', date: '2026-11-02', counterparty: 'OWN ACCOUNT', category: 'Transfer', amountPaise: 5_000_000 }),
    txn({ id: 'i', date: '2026-11-04', status: 'receipt', amountPaise: 99900 }),
  ],
  holdings: [
    fund({ id: 'f1', name: 'Example Flexi Cap Fund', units: '100', pricePaise: 10000, priceDate: '2026-11-14', investedPaise: 900000, monthlyPaise: 500000, notes: 'Folio 123456789 · from CAS' }),
    fund({ id: 'l1', type: 'home_loan', name: 'Home loan', investedPaise: 50_00_000_00, ratePct: 8.5, tenureMonths: 240, startDate: '2025-01-05' }),
  ],
  goals: [{ id: 'g1', name: 'College', costTodayPaise: 25_00_000_00, targetYear: 2036, inflationPct: 6, returnPct: null, sipPaise: 0, topUpPct: 10, tags: [{ holdingId: 'f1', pct: 100 }], notes: 'private', updatedAt: '', deleted: false }],
  names: [{ id: 'n1', name: 'SWIGGY', showAs: 'Swiggy', updatedAt: '', deleted: false }],
  netWorth: [],
  fundBuys: [],
  lastInboxRun: '2026-11-17T09:00:00.000Z',
  pulledAt: '2026-11-17T09:05:00.000Z',
}
const TODAY = '2026-11-17'

describe('lookups', () => {
  it('spending by category this month leaves out transfers, money in and receipts', () => {
    const r = runLookup('spending_by', { group: 'category' }, DATA, TODAY)
    expect(r.result).toMatchObject({ from: '2026-11-01', to: '2026-11-17', total_rupees: 480 + 520 + 649, count: 3 })
    expect((r.result as { groups: unknown[] }).groups).toEqual([{ category: 'Food', rupees: 1000, count: 2 }, { category: 'Uncategorised', rupees: 649, count: 1 }])
    expect(r.seen).toEqual({ name: 'spending_by', about: '1 Nov 2026 – 17 Nov 2026, by category, money out', rows: 2 })
    expect(runLookup('spending_by', { group: 'account', direction: 'in' }, DATA, TODAY).result).toMatchObject({ groups: [{ account: 'Axis Bank', rupees: 150000, count: 1 }] })
  })

  it('finds transactions by display name, with a link into Transactions', () => {
    const r = runLookup('find_transactions', { from: '2026-10-01', text: 'swiggy' }, DATA, TODAY)
    expect(r.result).toMatchObject({ matches: 3, total_rupees: 1300, shown: 3 })
    expect((r.result as { transactions: unknown[] }).transactions[0]).toEqual({ id: 'b', date: '2026-11-12', rupees: 520, direction: 'out', payee: 'Swiggy', category: 'Food', account: 'ICICI Card' })
    expect(r.link).toEqual({ label: 'See 3 “swiggy” transactions', q: 'swiggy' })
  })

  it('spots regular payments', () => {
    const r = runLookup('recurring_payments', {}, DATA, TODAY)
    expect((r.result as { payments: unknown[] }).payments).toEqual([{ payee: 'NETFLIX', category: 'Uncategorised', usual_rupees: 649, cycle: 'monthly', times: 3, last: '2026-11-05' }])
  })

  it('summarises holdings, loans and goals', () => {
    expect(runLookup('holdings_summary', {}, DATA, TODAY).result).toMatchObject({ total_rupees: 10000, holdings: [{ name: 'Example Flexi Cap Fund', value_rupees: 10000, monthly_sip_rupees: 5000, how: 'units × latest price' }] })
    expect((runLookup('loans_summary', {}, DATA, TODAY).result as { loans: { emi_rupees: number }[] }).loans[0].emi_rupees).toBeGreaterThan(40000)
    expect(runLookup('goals_summary', {}, DATA, TODAY).result).toMatchObject({ goals: [{ name: 'College', sip_now_rupees: 5000, yearly_top_up_pct: 10, holdings_set_aside: [{ holding: 'Example Flexi Cap Fund', share_pct: 100 }] }] })
  })

  it('never sends account digits, references, balances, notes or email IDs', () => {
    const all = ['today', 'spending_by', 'find_transactions', 'recurring_payments', 'holdings_summary', 'loans_summary', 'goals_summary', 'portfolio_changes']
      .flatMap((n) => [runLookup(n, { from: '2025-01-01', group: 'account' }, DATA, TODAY), runLookup(n, { from: '2025-01-01', group: 'payee' }, DATA, TODAY)])
    const out = JSON.stringify(all.map((r) => r.result))
    for (const secret of ['1111', '4444', '600000000001', '700000000002', '123456', 'secret note', 'gm1', 'private', 'Folio', '123456789']) expect(out).not.toContain(secret)
  })

  it('a proposal is a card, not a change', () => {
    const r = runLookup('propose_category', { payee: 'NETFLIX', category: 'Subscriptions', rule: true }, DATA, TODAY, () => 's1')
    expect(r.suggestion).toMatchObject({ title: 'NETFLIX → Subscriptions', lines: ['3 transactions (₹1,947) move to Subscriptions', 'Future ones from this payee go there too'] })
    expect(r.suggestion!.ops.map((o) => o.op)).toEqual(['txns', 'rule'])
    expect(r.result).toMatchObject({ shown: true })
    expect(runLookup('propose_display_name', { payee: 'Swiggy', show_as: 'Swiggy food' }, DATA, TODAY, () => 's2').suggestion).toMatchObject({ title: 'Show Swiggy as “Swiggy food”', ops: [{ op: 'name', counterparty: 'SWIGGY', showAs: 'Swiggy food' }] })
    expect(runLookup('propose_category', { payee: 'NOBODY', category: 'Food' }, DATA, TODAY).result).toMatchObject({ shown: false, error: expect.stringMatching(/No transactions/) })
  })

  it('offers the suggestion tools only when allowed', () => {
    expect(toolDeclarations(false).map((t) => t.name)).not.toContain('propose_holding')
    expect(toolDeclarations(true).map((t) => t.name)).toEqual(expect.arrayContaining(['propose_holding', 'propose_goal', 'propose_goal_share', 'propose_transaction_edit', 'propose_new_transaction', 'propose_rule', 'propose_app_action']))
  })
})

/** A fake Gemini: replies in turn, and records each request. */
function fake(replies: (Part[][] | Error)[]) {
  const requests: { model: string; body: GenerateRequest }[] = []
  let i = 0
  const stream: Streamer = async function* (model, body) {
    requests.push({ model, body: structuredClone(body) })
    const r = replies[i++]
    if (!r) throw new Error('no more replies')
    if (r instanceof Error) throw r
    for (const chunk of r) yield chunk
  }
  return { stream, requests }
}

const base = (stream: Streamer, extra: Partial<Parameters<typeof runTurn>[0]> = {}) => ({
  history: [] as Content[], question: 'How much on food this month?', system: systemPrompt(TODAY), tools: toolDeclarations(true), stream, model: 'gemini-flash-latest',
  fallbackModel: 'gemini-flash-lite-latest', signal: new AbortController().signal,
  runTool: (name: string, args: Record<string, unknown>) => runLookup(name, args, DATA, TODAY).result as Record<string, unknown>, ...extra,
})

describe('proposals', () => {
  const run = (name: string, args: Record<string, unknown>, data = DATA) => {
    let n = 0
    return runLookup(name, args, data, TODAY, () => `new${++n}`)
  }

  it('adds a holding, valued from what was given; units given count as of today', () => {
    const r = run('propose_holding', { type: 'mf', name: 'Example Index Fund', code: 'INF000A01AB1', units: '100.5', price_rupees: 50, invested_rupees: 4000, monthly_rupees: 2000 })
    expect(r.suggestion).toMatchObject({ title: 'Add Mutual fund: Example Index Fund', lines: expect.arrayContaining(['Units: 100.5', 'Price: ₹50', 'Monthly: ₹2,000', 'Value today: ₹5,025']) })
    const op = r.suggestion!.ops[0] as { op: 'holding'; holding: Holding }
    expect(op.holding).toMatchObject({ type: 'mf', units: '100.5', pricePaise: 5000, investedPaise: 400000, monthlyPaise: 200000, unitsDate: TODAY, deleted: false })
  })

  it('edits only the fields given, shows before and after, and refuses bad values', () => {
    const r = run('propose_holding', { id: 'f1', units: '120', rate_pct: 12 })
    expect(r.suggestion).toMatchObject({ title: 'Change Example Flexi Cap Fund', lines: ['Units: 100 → 120', 'Rate %: — → 12', 'Value today: ₹12,000'], link: { to: '/portfolio/f1' } })
    expect((r.suggestion!.ops[0] as { holding: Holding }).holding).toMatchObject({ id: 'f1', name: 'Example Flexi Cap Fund', units: '120', ratePct: 12, notes: 'Folio 123456789 · from CAS' })
    expect(run('propose_holding', { id: 'f1', units: 'lots' }).result).toMatchObject({ shown: false, error: 'units must be a number like 123.456.' })
    expect(run('propose_holding', { id: 'nope' }).result).toMatchObject({ shown: false })
    expect(run('propose_holding', { name: 'No type' }).result).toMatchObject({ error: 'A new holding needs a type.' })
    expect(run('propose_holding', { id: 'f1', remove: true }).suggestion).toMatchObject({ title: 'Remove Example Flexi Cap Fund', ops: [{ op: 'holding', holding: { id: 'f1', deleted: true } }] })
  })

  it('adds a goal with holdings set aside, and refuses more than 100% of a holding', () => {
    const r = run('propose_goal', { name: 'Car', cost_today_rupees: 800000, target_year: 2030, monthly_sip_rupees: 5000, shares: [{ holding_id: 'f1', pct: 0 }] })
    expect(r.suggestion).toMatchObject({ title: 'Add the goal Car' })
    expect(run('propose_goal', { name: 'Car', cost_today_rupees: 800000, shares: [{ holding_id: 'f1', pct: 50 }] }).result).toMatchObject({ error: expect.stringMatching(/150% across goals/) })
    expect(run('propose_goal', { name: 'Car', cost_today_rupees: 800000, shares: [{ holding_id: 'l1', pct: 10 }] }).result).toMatchObject({ error: expect.stringMatching(/is a loan/) })
    const edit = run('propose_goal', { id: 'g1', top_up_pct: 5, target_year: 2035 })
    expect(edit.suggestion!.lines).toEqual(['Target year: 2036 → 2035', 'Yearly top-up %: 10 → 5'])
  })

  it('sets one holding aside for one goal', () => {
    const r = run('propose_goal_share', { goal_id: 'g1', holding_id: 'f1', pct: 60 })
    expect(r.suggestion).toMatchObject({ title: 'Example Flexi Cap Fund for College: 100% → 60%', ops: [{ op: 'goal', goal: { id: 'g1', tags: [{ holdingId: 'f1', pct: 60 }] } }] })
  })

  it('corrects, leaves out or removes a transaction, and adds one by hand', () => {
    const r = run('propose_transaction_edit', { id: 'a', category: 'Groceries', amount_rupees: 450, counted: false })
    expect(r.suggestion!.lines).toEqual(['Category: Food → Groceries', 'Amount: ₹480 → ₹450', 'Left out of totals'])
    expect((r.suggestion!.ops[0] as { txns: Txn[] }).txns[0]).toMatchObject({ id: 'a', category: 'Groceries', amountPaise: 45000, status: 'ignored', reference: '600000000001' })
    expect(run('propose_transaction_edit', { id: 'a', remove: true }).suggestion).toMatchObject({ ops: [{ op: 'txns', txns: [{ id: 'a', deleted: true }] }] })
    const add = run('propose_new_transaction', { date: '2026-11-15', amount_rupees: 200, direction: 'out', payee: 'Chai stall', category: 'Food', account: 'axis bank' })
    expect(add.suggestion).toMatchObject({ title: 'Add payment to Chai stall, ₹200', lines: ['Date: 2026-11-15', 'Category: Food', 'Account: Axis Bank'] })
    expect((add.suggestion!.ops[0] as { txns: Txn[] }).txns[0]).toMatchObject({ account: 'axis-bank-1111', status: 'manual', source: 'app', direction: 'debit', amountPaise: 20000 })
  })

  it('adds a rule, and runs app actions', () => {
    expect(run('propose_rule', { contains: 'netflix', category: 'Subscriptions', apply_to_past: true }).suggestion).toMatchObject({ lines: [expect.any(String), '3 past transactions move too'], ops: [{ op: 'rule', applyToPast: true, rule: { contains: 'netflix', category: 'Subscriptions' } }] })
    expect(run('propose_app_action', { action: 'update_prices' }).suggestion!.ops).toEqual([{ op: 'prices' }])
  })

  it('lookups give the ids proposals need', () => {
    const h = runLookup('holdings_summary', {}, DATA, TODAY).result as { holdings: { id: string; type: string }[] }
    expect(h.holdings[0]).toMatchObject({ id: 'f1', type: 'mf' })
    const g = runLookup('goals_summary', {}, DATA, TODAY).result as { goals: { id: string; holdings_set_aside: { holding_id: string }[] }[] }
    expect(g.goals[0]).toMatchObject({ id: 'g1', holdings_set_aside: [{ holding_id: 'f1' }] })
  })
})

describe('the lookup loop', () => {
  it('runs the lookups Gemini asks for, sends back only results, and streams the answer', async () => {
    const { stream, requests } = fake([
      [[{ functionCall: { name: 'spending_by', args: { group: 'category' } }, thoughtSignature: 'sig1' }]],
      [[{ text: 'You spent **₹1,000** on food' }], [{ text: ' so far this month.' }]],
    ])
    const shown: string[] = []
    const looked: string[] = []
    const r = await runTurn(base(stream, { onText: (t) => shown.push(t), onLookup: (n) => looked.push(n) }))
    expect(r.text).toBe('You spent **₹1,000** on food so far this month.')
    expect(shown).toEqual(['You spent **₹1,000** on food', 'You spent **₹1,000** on food so far this month.'])
    expect(looked).toEqual(['spending_by'])
    expect(r.lookups).toBe(1)
    // The second request carries the call (with its signature) and the result.
    const second = requests[1].body.contents
    expect(second[1]).toEqual({ role: 'model', parts: [{ functionCall: { name: 'spending_by', args: { group: 'category' } }, thoughtSignature: 'sig1' }] })
    expect(second[2].parts[0].functionResponse).toMatchObject({ name: 'spending_by', response: { total_rupees: 1649 } })
    // The whole conversation, as sent, never had a reference, account digits or a note in it.
    const sent = JSON.stringify(requests)
    for (const secret of ['600000000001', '1111', 'secret note', 'gm1']) expect(sent).not.toContain(secret)
    // The history ends with the answer, as one text part.
    expect(r.history.at(-1)).toEqual({ role: 'model', parts: [{ text: 'You spent **₹1,000** on food so far this month.' }] })
  })

  it('stops offering lookups after 5, and answers an unknown lookup with an error', async () => {
    const call = (name: string): Part[][] => [[{ functionCall: { name, args: {} } }]]
    const { stream, requests } = fake([call('today'), call('today'), call('drop_tables'), call('today'), call('today'), call('today'), [[{ text: 'Done.' }]]])
    const r = await runTurn(base(stream))
    expect(r.text).toBe('Done.')
    expect(r.lookups).toBe(5)
    expect(requests.map((q) => q.body.toolConfig?.functionCallingConfig.mode)).toEqual(['AUTO', 'AUTO', 'AUTO', 'AUTO', 'AUTO', 'NONE', 'NONE'])
    const unknown = requests[3].body.contents.at(-1)!.parts[0].functionResponse!
    expect(unknown.response).toEqual({ error: 'There is no lookup called drop_tables.' })
    const sixth = requests[6].body.contents.at(-1)!.parts[0].functionResponse!
    expect(String(sixth.response.error)).toMatch(/limit/)
  })

  it('tries the lighter model when the first is busy, but not once text has shown', async () => {
    const busy = new GeminiError('busy', 'busy')
    const a = fake([busy, [[{ text: 'Hi' }]]])
    expect((await runTurn(base(a.stream))).model).toBe('gemini-flash-lite-latest')
    expect(a.requests.map((q) => q.model)).toEqual(['gemini-flash-latest', 'gemini-flash-lite-latest'])

    const b = fake([[[{ functionCall: { name: 'today', args: {} } }]], busy])
    // A lookup ran but no text showed yet: the fallback is still allowed.
    await expect(runTurn(base(b.stream))).rejects.toThrow('no more replies')

    const keyErr = fake([new GeminiError('key', 'Gemini refused the key.')])
    await expect(runTurn(base(keyErr.stream))).rejects.toMatchObject({ kind: 'key' })
    expect(keyErr.requests).toHaveLength(1)
  })

  it('carries the earlier conversation', async () => {
    const history: Content[] = [{ role: 'user', parts: [{ text: 'Hi' }] }, { role: 'model', parts: [{ text: 'Hello' }] }]
    const { stream, requests } = fake([[[{ text: 'Sure.' }]]])
    await runTurn(base(stream, { history, question: 'And last month?' }))
    expect(requests[0].body.contents.map((c) => c.parts[0].text)).toEqual(['Hi', 'Hello', 'And last month?'])
  })
})

describe('the network', () => {
  const sse = (chunks: object[]) => chunks.map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join('')

  it('sends the key only in a header, without cookies, and reads the event stream', async () => {
    let seen: { url: string; init: RequestInit } | null = null
    const fetcher = (async (url: string, init: RequestInit) => {
      seen = { url, init }
      return new Response(sse([{ candidates: [{ content: { parts: [{ text: 'Hel' }] } }] }, { candidates: [{ content: { parts: [{ text: 'lo' }] } }] }]), { status: 200 })
    }) as unknown as typeof fetch
    const parts: Part[] = []
    for await (const c of httpStreamer('AIza-test-key', fetcher)('gemini-flash-latest', { systemInstruction: { parts: [] }, contents: [] }, new AbortController().signal)) parts.push(...c)
    expect(parts.map((p) => p.text).join('')).toBe('Hello')
    expect(seen!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:streamGenerateContent?alt=sse')
    expect(seen!.url).not.toContain('AIza')
    expect(seen!.init.headers).toMatchObject({ 'x-goog-api-key': 'AIza-test-key' })
    expect(seen!.init.credentials).toBe('omit')
    expect(String(seen!.init.body)).not.toContain('AIza')
  })

  it('turns HTTP errors into plain messages', async () => {
    const reply = (status: number, message: string) => (async () => new Response(JSON.stringify({ error: { message } }), { status })) as unknown as typeof fetch
    const run = async (f: typeof fetch) => {
      for await (const _ of httpStreamer('k', f)('m', { systemInstruction: { parts: [] }, contents: [] }, new AbortController().signal)) void _
    }
    await expect(run(reply(400, 'API key not valid. Please pass a valid API key.'))).rejects.toMatchObject({ kind: 'key' })
    await expect(run(reply(429, 'quota'))).rejects.toMatchObject({ kind: 'busy' })
    await expect(run(reply(404, 'not found'))).rejects.toMatchObject({ kind: 'model' })
    await expect(testKey('k', reply(400, 'API key not valid'))).rejects.toMatchObject({ kind: 'key' })
    await expect(testKey('k', (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch)).resolves.toBeUndefined()
  })
})
