// GPU utilization on macOS.
//
// `systeminformation`'s `graphics()` reports the controller and its model on Apple silicon but no
// utilization — there is no cross-platform reader for it. `ioreg` has one, it needs no root, and it
// costs 19 milliseconds, so it is worth the platform-specific detour. Everywhere else this returns null
// and the GPU card hides itself, which is the honest outcome: a card reading 0% is a lie about a number
// nobody measured.
//
// Not included, on any platform: GPU clock and temperature. Those come from `powermetrics`, which needs
// root, and a plugin that asked for a sudo password to draw a thermometer would be a bad trade.
import { execFile } from 'node:child_process'
import { platform } from 'node:os'
import type { Gpu } from '../wire.ts'

const TIMEOUT_MS = 4_000

/** Pulled out of the spawn so a test can feed it real captured output. This is the only parser left in
 *  the package, which is the point of taking a dependency for the rest. */
export function parseIoreg(stdout: string): Gpu | null {
  const util = /"Device Utilization %"=(\d+)/.exec(stdout)
  if (!util?.[1]) return null
  const memory = /"In use system memory"=(\d+)/.exec(stdout)
  return {
    util: Math.min(1, Number(util[1]) / 100),
    memory: memory?.[1] ? Number(memory[1]) : null,
  }
}

export const gpuSupported = (): boolean => platform() === 'darwin'

export function readGpu(): Promise<Gpu | null> {
  if (!gpuSupported()) return Promise.resolve(null)
  return new Promise((resolve) => {
    // A fixed argv and no shell. Nothing here takes request input, and the absence of a shell is what
    // keeps that true if something later tries.
    execFile('ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator'], { timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      resolve(error && !stdout ? null : parseIoreg(stdout))
    })
  })
}
