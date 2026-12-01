// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Snapshot } from '../core/networth'
import { NetWorthChart } from './NetWorthChart'

const snap = (date: string, lakh: number): Snapshot => ({
  date, netPaise: lakh * 1e7, holdingsPaise: lakh * 1e7, bankPaise: 0, liabilitiesPaise: 0, byClass: { retirement: 0, market: lakh * 1e7, deposits: 0, gold_other: 0 },
})
const SNAPS = [snap('2026-11-20', 50), snap('2026-11-21', 51), snap('2026-11-22', 49), snap('2026-11-23', 52)]

afterEach(cleanup)

describe('net worth chart', () => {
  it('shows the change over the range, then any day with the arrow keys', () => {
    render(<NetWorthChart snapshots={SNAPS} today="2026-11-23" />)
    expect(screen.getByText(/\+₹2,00,000 \(\+4\.0%\) over 1M/)).toBeInTheDocument()
    expect(screen.getByText('20 Nov')).toBeInTheDocument() // first date on the axis
    const chart = screen.getByRole('img')
    fireEvent.keyDown(chart, { key: 'ArrowLeft' })
    expect(screen.getByText('Sun, 22 Nov')).toBeInTheDocument()
    expect(screen.getByText(/−₹1,00,000 \(−2\.0%\) since Fri, 20 Nov · −₹2,00,000 that day/)).toBeInTheDocument()
    expect(screen.getByText(/Holdings ₹49L · bank ₹0 · loans ₹0/)).toBeInTheDocument()
    fireEvent.keyDown(chart, { key: 'Escape' })
    expect(screen.getByText(/over 1M/)).toBeInTheDocument()
  })

  it('a tap or drag picks the nearest day', () => {
    render(<NetWorthChart snapshots={SNAPS} today="2026-11-23" />)
    const chart = screen.getByRole('img')
    chart.getBoundingClientRect = () => ({ left: 0, top: 0, width: 340, height: 170, right: 340, bottom: 170, x: 0, y: 0, toJSON: () => ({}) })
    // Plot area is x 4..284 for 4 points: the second point is at about x 97.
    fireEvent.pointerDown(chart, { clientX: 100, pointerId: 1, pointerType: 'touch' })
    expect(screen.getByText('Sat, 21 Nov')).toBeInTheDocument()
    expect(screen.getByText(/\+₹1,00,000 \(\+2\.0%\) since Fri, 20 Nov/)).toBeInTheDocument()
  })
})
