// Per-process energy impact on macOS.
//
// This is the number Activity Monitor calls "Energy Impact" and iStat calls "using significant energy":
// a weighted blend of CPU, idle wake-ups, GPU, and disk, which is a better answer to "what is draining
// my battery" than CPU alone. Nothing cross-platform reports it, and `powermetrics` — the other way to
// get it — needs root. `top` has it, needs no root, and exposes it as the `power` stat.
//
// The catch, and the reason this file spawns a long-lived process rather than reading on demand:
//
//   1. **`top` costs 0.8 seconds of CPU to start and 0.1 to take another sample.** Respawning it every
//      few seconds is what ruled `top` out of this plugin in the first place. Started once and left
//      streaming, it costs about 0.1 seconds every five, which is a fraction of what the main loop
//      already spends.
//   2. **The first frame is all zeroes.** `power` is a rate, and the first sample has no earlier one to
//      difference against. Drawn as-is it is a table of nothing, so it gets dropped.
import { spawn } from 'node:child_process'
import { platform } from 'node:os'

/** Every process, not a top-N slice. Rows are summed per application name downstream, and a slice would
 *  silently under-count an application whose helpers each sit below the cut. Printing all 790 costs the
 *  same as printing 30: the scan is the expense, not the output. */
const ARGS = ['-l', '0', '-s', '5', '-stats', 'pid,power']

/** Absolute, and not by name on `PATH`. A GUI-launched process inherits a trimmed environment, and this
 *  plugin has already been bitten once by a reader that resolved to nothing and reported no data rather
 *  than an error. */
const TOP = '/usr/bin/top'

/** Energy impact, keyed by pid. Unitless and only comparable against itself, exactly as in Activity
 *  Monitor. */
export type Energy = Map<number, number>

/** Pulled out of the spawn so a test can feed it real captured output, as in gpu.ts. Returns a frame
 *  when one closes, and null the rest of the time.
 *
 *  `top` streams a header block, a `PID POWER` line, one row per process, and then the next header. So a
 *  frame is closed by the arrival of the one after it. */
export function createParser(): (chunk: string) => Energy | null {
  let buffer = ''
  let rows: Energy = new Map()
  let collecting = false
  let dropFirst = true
  return (chunk) => {
    buffer += chunk
    const lines = buffer.split('\n')
    // The last piece has no newline yet, so it is the start of the next line rather than a whole one.
    buffer = lines.pop() ?? ''
    let closed: Energy | null = null
    for (const line of lines) {
      if (line.startsWith('Processes:')) {
        if (collecting) {
          closed = dropFirst ? null : rows
          dropFirst = false
        }
        rows = new Map()
        collecting = false
        continue
      }
      if (line.startsWith('PID')) {
        collecting = true
        continue
      }
      if (!collecting) continue
      const match = /^(\d+)\s+([\d.]+)/.exec(line)
      if (match) rows.set(Number(match[1]), Number(match[2]))
    }
    return closed
  }
}

export type EnergyReader = {
  /** Empty until the second frame arrives, and empty again if `top` dies. Empty means "not measured",
   *  which is what hides the column rather than drawing a row of zeroes. */
  latest: () => Energy
  stop: () => void
}

export const energySupported = (): boolean => platform() === 'darwin'

export function startEnergy(onError: (error: unknown) => void): EnergyReader | null {
  if (!energySupported()) return null
  let latest: Energy = new Map()
  const parse = createParser()
  // A fixed argv and no shell, as in gpu.ts. Nothing here takes request input, and the absence of a
  // shell is what keeps that true if something later tries.
  const child = spawn(TOP, ARGS, { stdio: ['ignore', 'pipe', 'ignore'] })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    const frame = parse(chunk)
    if (frame) latest = frame
  })
  // Cleared rather than kept on either path. Stale energy numbers next to live CPU ones look current
  // and are not, and a frozen column is worse than an absent one.
  //
  // ponytail: no restart. If `top` dies the column disappears until the node restarts. Add a backoff
  // respawn if that turns out to happen to anyone.
  child.on('error', (error) => {
    latest = new Map()
    onError(error)
  })
  child.on('exit', () => {
    latest = new Map()
  })
  return {
    latest: () => latest,
    stop: () => void child.kill(),
  }
}
