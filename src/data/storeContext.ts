import { createContext, useContext } from 'react'
import type { Holding } from '../core/holdings'
import type { Goal } from '../core/goalPlan'
import type { Rule, Txn } from '../core/records'
import type { GeminiSettings, Snapshot } from './localStore'
import type { SheetConfig } from './sheetClient'

export interface Store {
  config: SheetConfig | null
  data: Snapshot | null
  pendingCount: number
  syncing: boolean
  readingInbox: boolean
  error: string | null
  notice: string | null
  connect(url: string, token: string): Promise<void>
  disconnect(): void
  sync(): Promise<void>
  readInbox(): Promise<void>
  refreshPrices(): Promise<void>
  refreshingPrices: boolean
  saveTxn(t: Txn): void
  /** Save several transactions in one go (bulk edits). */
  saveTxns(ts: Txn[]): void
  /** Show the bank's name `counterparty` as `showAs`; empty `showAs` removes the display name. */
  setDisplayName(counterparty: string, showAs: string): void
  saveHolding(h: Holding): void
  /** Save several holdings in one go (CAS import). */
  saveHoldings(hs: Holding[]): void
  saveGoal(g: Goal): void
  /** Save several goals in one go (the funds-and-goals screen). */
  saveGoals(gs: Goal[]): void
  /** Save a category rule; with `apply`, also recategorise other transactions from the same payee. */
  saveRule(r: Rule, apply?: boolean): void
  resolveReview(id: string, resolved: boolean): void
  clearNotice(): void
  /** The Gemini key and Ask settings on this device. */
  gemini: GeminiSettings
  setGemini(g: GeminiSettings | null): void
}

export const Ctx = createContext<Store | null>(null)

export function useStore(): Store {
  const s = useContext(Ctx)
  if (!s) throw new Error('useStore outside StoreProvider')
  return s
}
