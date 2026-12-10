import { describe, expect, it } from 'vitest'
import { battery, type RawBattery } from './battery.ts'

// A real reading off an M2 Pro, sitting plugged in at full.
const raw = (over: Partial<RawBattery> = {}): RawBattery => ({
  hasBattery: true,
  percent: 100,
  isCharging: false,
  acConnected: true,
  cycleCount: 719,
  maxCapacity: 88_611,
  designedCapacity: 109_944,
  timeRemaining: 65_535,
  ...over,
})

describe('battery', () => {
  it('reads charge and health as fractions of one', () => {
    const cell = battery(raw())
    expect(cell?.charge).toBe(1)
    expect(cell?.health).toBeCloseTo(0.806, 3)
    expect(cell?.cycles).toBe(719)
  })

  it('says nothing rather than 65535 minutes when the platform has not worked it out', () => {
    // macOS hands back its own "unknown" sentinel, which drawn as-is reads as 45 days of runtime.
    expect(battery(raw({ acConnected: false, timeRemaining: 65_535 }))?.minutesLeft).toBeNull()
    expect(battery(raw({ acConnected: false, timeRemaining: 0 }))?.minutesLeft).toBeNull()
    expect(battery(raw({ acConnected: false, timeRemaining: 134 }))?.minutesLeft).toBe(134)
  })

  it('ignores time remaining on AC, where it is not the time to empty', () => {
    expect(battery(raw({ timeRemaining: 134 }))?.minutesLeft).toBeNull()
  })

  it('allows health to be missing rather than dividing by nothing', () => {
    // Plenty of Linux and Windows machines report no design capacity at all.
    expect(battery(raw({ designedCapacity: 0 }))?.health).toBeNull()
  })

  it('caps health at full, because a slightly-over-design battery is not 104% healthy', () => {
    expect(battery(raw({ maxCapacity: 114_000 }))?.health).toBe(1)
  })

  it('reports nothing at all on a machine with no battery', () => {
    expect(battery(raw({ hasBattery: false }))).toBeNull()
    expect(battery(null)).toBeNull()
  })
})
