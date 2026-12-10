import { describe, expect, it } from 'vitest'
import { parseIoreg } from './gpu.ts'

// The only parser left in this plugin. Everything else the machine reports now comes from
// `systeminformation`, which is the point of taking the dependency — six regexes over other programs'
// output went away with it. This one stays because there is no cross-platform reader for GPU
// utilization, and `ioreg` has one that needs no root.
//
// The fixture is real output, captured on an Apple M2 Pro. If this starts returning null after a macOS
// upgrade, that is the check doing its job: the GPU card would otherwise just quietly disappear.
const IOREG = `"PerformanceStatistics" = {"In use system memory (driver)"=0,"Alloc system memory"=8788738048,"Tiler Utilization %"=30,"recoveryCount"=0,"lastRecoveryTime"=0,"Renderer Utilization %"=30,"TiledSceneBytes"=1507328,"Device Utilization %"=30,"SplitSceneCount"=0,"Allocated PB Size"=176291840,"In use system memory"=1390100480}`

describe('parseIoreg', () => {
  it('reads utilization and in-use memory', () => {
    const gpu = parseIoreg(IOREG)
    expect(gpu).not.toBeNull()
    expect(gpu!.util).toBeGreaterThanOrEqual(0)
    expect(gpu!.util).toBeLessThanOrEqual(1)
    // A fraction, not a percentage. Both halves of this plugin agree that a share of something is 0 to 1,
    // and a chart handed 30 instead of 0.3 draws at a hundred times its proper height.
    expect(gpu!.util).toBe(Number(/"Device Utilization %"=(\d+)/.exec(IOREG)![1]) / 100)
    expect(gpu!.memory).toBeGreaterThan(0)
  })

  it('clamps a utilization above 100', () => {
    // Reported over 100 on some controllers under load. A ring drawn past full looks like a rendering
    // bug rather than a busy GPU.
    expect(parseIoreg('"Device Utilization %"=140')!.util).toBe(1)
  })

  it('is null when there is nothing to read', () => {
    // No IOAccelerator, a non-macOS machine, or an ioreg that stopped reporting. The card hides itself
    // rather than showing a zero nobody measured.
    expect(parseIoreg('')).toBeNull()
    expect(parseIoreg('some other ioreg output entirely')).toBeNull()
  })

  it('reports memory as null when only utilization is there', () => {
    expect(parseIoreg('"Device Utilization %"=42')).toEqual({ util: 0.42, memory: null })
  })
})
