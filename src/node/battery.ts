// Battery, on the machines that have one.
//
// `systeminformation`'s `battery()` answers this everywhere, so unlike the GPU there is no
// platform-specific detour here. What it does not do is clean up after the platform, and there are two
// numbers worth a tested function rather than three lines in the sampler:
//
//   1. **`timeRemaining` is 65535 when the platform does not know.** That is macOS's own "unknown"
//      sentinel handed straight through, and drawn as-is it reads as 45 days of runtime.
//   2. **Health is not reported, only implied.** It is the charge the battery can hold now against the
//      charge it shipped with, and the design figure is zero on plenty of Linux and Windows machines,
//      so it has to be allowed to be missing rather than dividing by nothing.
import type { Battery } from '../wire.ts'

/** The fields of `si.battery()` this reads. Named here so a test can build one without the other ten. */
export type RawBattery = {
  hasBattery: boolean
  percent: number
  isCharging: boolean
  acConnected: boolean
  cycleCount: number
  maxCapacity: number
  designedCapacity: number
  timeRemaining: number
}

/** macOS reports this in place of a number when it has not worked one out yet. */
const UNKNOWN_MINUTES = 65_535

export function battery(raw: RawBattery | null | undefined): Battery | null {
  if (!raw?.hasBattery) return null
  const designed = raw.designedCapacity
  const left = raw.timeRemaining
  return {
    charge: Math.min(1, Math.max(0, raw.percent / 100)),
    charging: raw.isCharging,
    acConnected: raw.acConnected,
    // Capped at one: a battery a few charges old can hold slightly more than its design figure, and
    // "104% health" reads as a bug rather than as good news.
    health: designed > 0 && raw.maxCapacity > 0 ? Math.min(1, raw.maxCapacity / designed) : null,
    cycles: raw.cycleCount > 0 ? raw.cycleCount : null,
    // Only while actually running down. On AC the figure is either the sentinel or a leftover, and
    // neither is the time to empty.
    minutesLeft: !raw.acConnected && left > 0 && left < UNKNOWN_MINUTES ? left : null,
  }
}
