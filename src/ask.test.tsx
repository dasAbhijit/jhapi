// @vitest-environment jsdom
/**
 * Ask end to end: the real screens and store on the built cloud/Code.gs with fake Google, and a fake
 * Gemini that asks for lookups and suggests a change. Checks what is sent, and that Apply reaches the sheet.
 */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { makeEnv, passAuth } from './cloud/fakeGoogle'
import type { GenerateRequest, Part, Streamer } from './core/ask/gemini'
import { NAMES_TAB } from './core/sheetRows'
import { resetSession, setTestStreamer } from './data/askSession'
import { LocalStore, memoryKV } from './data/localStore'
import type { Transport } from './data/sheetClient'
import { StoreProvider } from './data/store'

const URL = 'https://script.google.com/macros/s/AKfyc-test_123/exec'

function setup() {
  const env = makeEnv()
  env.fn('setup')()
  env.messages.push({
    id: 'm1',
    from: 'Axis Bank Alerts <alerts@axis.bank.in>',
    subject: 'INR 480.00 was debited from your A/c no. XX1111.',
    date: '2026-11-16T15:15:25Z',
    body: 'Amount Debited: INR 480.00 Account Number: XX1111 Date & Time: 16-11-26, 20:45:24 IST Transaction Info: UPI/P2M/600000000001/SWIGGY If this transaction was not initiated by you:',
    auth: passAuth('axis.bank.in'),
  })
  env.fn('readInbox')()
  const local = new LocalStore(memoryKV())
  local.setConfig({ url: URL, token: env.props.JHAPI_TOKEN })
  const transport: Transport = async (_url, body) => JSON.stringify(env.call(JSON.parse(body)))
  render(
    <MemoryRouter initialEntries={['/settings']}>
      <StoreProvider local={local} transport={transport}>
        <App />
      </StoreProvider>
    </MemoryRouter>,
  )
  return { env, local }
}

function fakeGemini(replies: Part[][][]) {
  const requests: GenerateRequest[] = []
  let i = 0
  const stream: Streamer = async function* (_model, body) {
    requests.push(structuredClone(body))
    for (const chunk of replies[i++] ?? [[{ text: 'No more.' }]]) yield chunk
  }
  return { stream, requests }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-17T12:00:00Z'))
  resetSession()
})
afterEach(() => {
  cleanup()
  setTestStreamer(null)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Ask', () => {
  it('saves a tested key, explains what is sent, answers from lookups, and applies a suggestion to the sheet', async () => {
    const user = userEvent.setup()
    const { env, local } = setup()
    await screen.findByText('Transactions in the sheet')

    // Save the key: it is tested first, with the key only in a header.
    const calls: { url: string; init: RequestInit }[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response('{"models":[]}', { status: 200 })
    })
    await user.type(screen.getByLabelText('Gemini API key'), 'AIza-test-key-1234')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Saved. The key works.')).toBeInTheDocument()
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1')
    expect(calls[0].init.headers).toEqual({ 'x-goog-api-key': 'AIza-test-key-1234' })
    expect(local.gemini().key).toBe('AIza-test-key-1234')
    expect(screen.getByText(/ending …1234/)).toBeInTheDocument()

    const g = fakeGemini([
      [[{ functionCall: { name: 'find_transactions', args: { text: 'swiggy', from: '2026-11-01' } } }]],
      [[{ functionCall: { name: 'propose_display_name', args: { payee: 'SWIGGY', show_as: 'Swiggy' } } }]],
      [[{ text: 'You paid **₹480** to SWIGGY this month:\n\n- 16 Nov, Food' }]],
      [[{ text: 'Done, it shows as Swiggy now.' }]],
    ])
    setTestStreamer(g.stream)

    await user.click(screen.getByRole('link', { name: 'Ask' }))
    expect(screen.getByRole('heading', { name: 'What Gemini sees' })).toBeInTheDocument()
    expect(screen.getByText(/free tier/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Got it' }))
    expect(local.gemini().seenIntro).toBe(true)

    await user.type(screen.getByLabelText('Your question'), 'How much did I pay Swiggy this month?')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    const answer = (await screen.findByText(/to SWIGGY this month/)).closest('.bubble') as HTMLElement
    expect(within(answer).getByText('₹480').tagName).toBe('STRONG')
    expect(within(answer).getByText('16 Nov, Food').tagName).toBe('LI')
    expect(within(answer).getByText('What Gemini saw (2 lookups)')).toBeInTheDocument()
    expect(within(answer).getByText(/Transactions: 1 Nov 2026 – 17 Nov 2026, "swiggy" · 1 row/)).toBeInTheDocument()
    expect(within(answer).getByRole('link', { name: 'See 1 “swiggy” transaction' }).getAttribute('href')).toBe('/transactions?q=swiggy')
    expect(within(answer).getByText(/not financial advice/)).toBeInTheDocument()

    // What went to Gemini: results only; never the account digits, reference or the sheet's details.
    const sent = JSON.stringify(g.requests)
    for (const secret of ['1111', '600000000001', URL, env.props.JHAPI_TOKEN, 'AIza-test-key']) expect(sent).not.toContain(secret)
    expect(sent).toContain('"payee":"SWIGGY"')

    // The suggestion changes nothing until Apply; then it syncs like any edit.
    expect(env.tab(NAMES_TAB).slice(1)).toEqual([])
    await user.click(within(answer).getByRole('button', { name: 'Apply' }))
    expect(within(answer).getByText(/Applied/)).toBeInTheDocument()
    await waitFor(() => expect(env.tab(NAMES_TAB).slice(1).map((r) => r.slice(1, 3))).toEqual([['SWIGGY', 'Swiggy']]))

    // Gemini is told with the next question, which also carries the conversation.
    await user.type(screen.getByLabelText('Your question'), 'Thanks')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText('Done, it shows as Swiggy now.')).toBeInTheDocument()
    const last = g.requests.at(-1)!.contents
    expect(last.at(-1)!.parts[0].text).toMatch(/^\(The owner applied: Show SWIGGY as “Swiggy”\.\)\n\nThanks$/)
    expect(last[0].parts[0].text).toBe('How much did I pay Swiggy this month?')

    // New chat starts again.
    await user.click(screen.getByRole('button', { name: 'New chat' }))
    expect(screen.queryByText('Done, it shows as Swiggy now.')).toBeNull()
    expect(screen.getByRole('button', { name: /How did my portfolio do this week/ })).toBeInTheDocument()
  })

  it('adds a fund and a goal that uses it in one answer; Apply all saves both to the sheet', async () => {
    const user = userEvent.setup()
    const { env, local } = setup()
    await screen.findByText('Transactions in the sheet')
    local.setGemini({ key: 'AIza-x', model: 'gemini-flash-latest', suggestions: true, seenIntro: true })
    cleanup()
    // A fake Gemini that reads the new fund's id from the first result and uses it in the goal.
    let round = 0
    setTestStreamer(async function* (_m, body) {
      round++
      if (round === 1) yield [{ functionCall: { name: 'propose_holding', args: { type: 'mf', name: 'New Index Fund', units: '10', price_rupees: 100, monthly_rupees: 3000 } } }]
      else if (round === 2) {
        const id = String(body.contents.at(-1)!.parts[0].functionResponse!.response.id)
        yield [{ functionCall: { name: 'propose_goal', args: { name: 'Car', cost_today_rupees: 800000, target_year: 2030, shares: [{ holding_id: id, pct: 100 }] } } }]
      } else yield [{ text: 'I proposed the fund and the goal; apply them when ready.' }]
    })
    const transport: Transport = async (_url, body) => JSON.stringify(env.call(JSON.parse(body)))
    render(
      <MemoryRouter initialEntries={['/ask']}>
        <StoreProvider local={local} transport={transport}>
          <App />
        </StoreProvider>
      </MemoryRouter>,
    )
    await user.type(screen.getByLabelText('Your question'), 'Add my new index fund and a car goal for 2030 funded by it')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText(/I proposed the fund and the goal/)
    expect(screen.getByRole('group', { name: 'Suggested change: Add Mutual fund: New Index Fund' })).toBeInTheDocument()
    const goalCard = screen.getByRole('group', { name: 'Suggested change: Add the goal Car' })
    expect(within(goalCard).getByText('Set aside: New Index Fund 100%')).toBeInTheDocument()
    expect(env.tab('Goals').slice(1)).toEqual([])

    await user.click(screen.getByRole('button', { name: 'Apply all 2' }))
    expect(screen.getAllByText(/Applied\. It syncs/)).toHaveLength(2)
    await waitFor(() => {
      const fund = env.tab('Holdings').slice(1).find((r) => r[1] === 'New Index Fund')
      expect(fund?.slice(2, 7)).toEqual(['Mutual fund', '', '', '10', 100])
      const goal = env.tab('Goals').slice(1).find((r) => r[1] === 'Car')
      expect(goal?.[7]).toBe(`${fund![0]}:100`)
    })
  })

  it('keeps answering while the owner looks at another tab, and Stop still works after coming back', async () => {
    const user = userEvent.setup()
    const { local } = setup()
    await screen.findByText('Transactions in the sheet')
    local.setGemini({ key: 'AIza-x', model: 'gemini-flash-latest', suggestions: true, seenIntro: true })
    cleanup()

    // Gemini answers only when the test lets it.
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    setTestStreamer(async function* () {
      await gate
      yield [{ text: 'Your portfolio was flat this week.' }]
    })
    render(
      <MemoryRouter initialEntries={['/ask']}>
        <StoreProvider local={local} transport={async () => '{"ok":false}'}>
          <App />
        </StoreProvider>
      </MemoryRouter>,
    )
    await user.click(screen.getByRole('button', { name: /How did my portfolio do this week/ }))
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument()

    // Away to Transactions while Gemini is still working, then back.
    await user.click(screen.getByRole('link', { name: 'Transactions' }))
    release()
    await new Promise((r) => setTimeout(r, 20))
    await user.click(screen.getByRole('link', { name: 'Ask' }))
    expect(await screen.findByText('Your portfolio was flat this week.')).toBeInTheDocument()
    expect(screen.queryByText('Stopped.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()

    // A slow answer can still be stopped after leaving and coming back.
    setTestStreamer(async function* (_m, _b, signal) {
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
      yield []
    })
    await user.type(screen.getByLabelText('Your question'), 'And last month?')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await user.click(screen.getByRole('link', { name: 'Home' }))
    await user.click(screen.getByRole('link', { name: 'Ask' }))
    await user.click(screen.getByRole('button', { name: 'Stop' }))
    expect(await screen.findByText('Stopped.')).toBeInTheDocument()
    expect(screen.getByText('Your portfolio was flat this week.')).toBeInTheDocument()
  })

  it('without a key, points to Settings; errors read plainly', async () => {
    const user = userEvent.setup()
    const { local } = setup()
    await screen.findByText('Transactions in the sheet')
    await user.click(screen.getByRole('link', { name: 'Ask' }))
    expect(screen.getByRole('link', { name: 'Add a Gemini key' })).toBeInTheDocument()
    cleanup()

    local.setGemini({ key: 'AIza-x', model: 'gemini-flash-latest', suggestions: false, seenIntro: true })
    const { GeminiError } = await import('./core/ask/gemini')
    setTestStreamer(async function* () {
      yield* []
      throw new GeminiError('key', 'Gemini refused the key. Check it in Settings › Gemini.')
    })
    render(
      <MemoryRouter initialEntries={['/ask']}>
        <StoreProvider local={local} transport={async () => '{"ok":false}'}>
          <App />
        </StoreProvider>
      </MemoryRouter>,
    )
    await user.click(screen.getByRole('button', { name: /Who did I pay the most last month/ }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/refused the key/)
    expect(screen.getByRole('link', { name: 'Open Settings' })).toBeInTheDocument()
  })
})
