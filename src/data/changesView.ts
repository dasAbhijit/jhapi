/** The Changes and Prices screens' figures, from the device's copy of the sheet. */
import { changes, priceHealth, type ChangesView, type PriceHealth, type View } from '../core/changes'
import { priceKey } from '../core/prices'
import type { Snapshot } from './localStore'
import { todayIST } from './summary'

export function viewOf(data: Snapshot | null, view: View): ChangesView {
  return changes(view, todayIST(), data?.netWorth ?? [], data?.fundBuys ?? [], data?.holdings ?? [])
}

export function healthOf(data: Snapshot | null): PriceHealth {
  return priceHealth(data?.priceRuns ?? [], data?.triggers ?? null, data?.holdings ?? [], (h) => priceKey(h) !== null, new Date().toISOString())
}
