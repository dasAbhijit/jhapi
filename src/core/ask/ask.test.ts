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
    expect((r.result as { transactions: unknown[] }).transactions[0]).toEqual({ date: '2026-11-12', rupees: 520, direction: 'out', payee: 'Swiggy', category: 'Food', account: 'ICICI Card' })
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

  it('a suggestion is a card, not a change', () => {
    const r = runLookup('suggest_category', { payee: 'NETFLIX', category: 'Subscriptions', rule: true }, DATA, TODAY, () => 's1')
    expect(r.suggestion).toEqual({ kind: 'category', id: 's1', payee: 'NETFLIX', counterparties: ['NETFLIX'], category: 'Subscriptions', rule: true, txnIds: ['d', 'e', 'f'], totalPaise: 194700 })
    expect(r.result).toMatchObject({ shown: true, transactions: 3 })
    expect(runLookup('suggest_display_name', { payee: 'Swiggy', show_as: 'Swiggy food' }, DATA, TODAY, () => 's2').suggestion).toMatchObject({ kind: 'name', counterparty: 'SWIGGY', showAs: 'Swiggy food', rows: 4 })
    expect(runLookup('suggest_category', { payee: 'NOBODY', category: 'Food' }, DATA, TODAY).suggestion).toBeUndefined()
  })

  it('offers the suggestion tools only when allowed', () => {
    expect(toolDeclarations(false).map((t) => t.name)).not.toContain('suggest_category')
    expect(toolDeclarations(true).map((t) => t.name)).toContain('suggest_display_name')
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
