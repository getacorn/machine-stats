import { describe, expect, it } from 'vitest'
import { groupByName, parsePs, ROWS, topRows, type RawProcess } from './processes.ts'

const KB = 1024

const process_ = (name: string, cpu: number, memKb: number, pid = 1): RawProcess =>
  ({ pid, ppid: 1, name, cpu, memRss: memKb })

describe('groupByName', () => {
  it('sums an application across its processes and counts them', () => {
    // The whole reason grouping is the default: forty renderer helpers at 1% each say nothing, and one
    // row at 40% says everything.
    const rows = groupByName([
      process_('Firefox', 10, 1_000, 1),
      process_('Firefox', 20, 2_000, 2),
      process_('Finder', 1, 500, 3),
    ])
    expect(rows).toHaveLength(2)
    const firefox = rows.find((row) => row.name === 'Firefox')!
    expect(firefox.cpu).toBe(30)
    expect(firefox.count).toBe(2)
    // Kilobytes in, bytes out. This was wrong once and every figure was a thousandth of its real size,
    // which is plausible enough that nobody checks: a browser reading 4 MB looks fine.
    expect(firefox.memory).toBe(3_000 * KB)
  })

  it('drops the pid from a group but keeps it for a lone process', () => {
    const rows = groupByName([process_('Firefox', 1, 1, 100), process_('Firefox', 1, 1, 101), process_('Finder', 1, 1, 200)])
    // Reporting one pid out of forty would send a reader to the wrong process.
    expect(rows.find((row) => row.name === 'Firefox')!.pid).toBeNull()
    expect(rows.find((row) => row.name === 'Finder')!.pid).toBe(200)
  })

  it('names a process with no name rather than dropping it', () => {
    const rows = groupByName([process_('', 5, 100), process_('   ', 5, 100)])
    expect(rows).toHaveLength(1)
    expect(rows[0]!.name).toBe('unknown')
    expect(rows[0]!.count).toBe(2)
  })

  it('handles an empty list', () => {
    expect(groupByName([])).toEqual([])
  })
})

describe('topRows', () => {
  it('answers both questions, not one of them', () => {
    // The busiest and the largest are different sets. A table that ranked only one would answer half the
    // question, which is why the cut is taken twice and merged.
    const list: RawProcess[] = [
      process_('busy', 90, 10, 1),
      process_('huge', 1, 9_000_000, 2),
      process_('quiet-and-small', 0.1, 10, 3),
    ]
    const rows = topRows(list, undefined, 1)
    expect(rows.map((row) => row.name).sort()).toEqual(['busy', 'huge'])
  })

  it('returns each application once even when it ranks in both', () => {
    const rows = topRows([process_('both', 90, 9_000_000, 1), process_('other', 1, 10, 2)], undefined, 2)
    expect(rows.filter((row) => row.name === 'both')).toHaveLength(1)
  })

  it('keeps the default cut small enough to push every second', () => {
    // Twenty from each ranking, so the union lands near thirty: about 4 kB on the wire once a second.
    // Ranked oppositely by the two measures on purpose: that is the case the union exists for, and a
    // list ordered the same way by both would hide a bug where one ranking was dropped.
    const list = Array.from({ length: 500 }, (_, index) => process_(`p${index}`, index, (500 - index) * 100, index))
    expect(topRows(list).length).toBeLessThanOrEqual(ROWS * 2)
    expect(topRows(list).length).toBeGreaterThan(ROWS)
  })
})

describe('energy', () => {
  const list: RawProcess[] = [
    process_('Chrome', 5, 100, 1),
    process_('Chrome', 5, 100, 2),
    process_('Chrome', 5, 100, 3),
    process_('idle', 0.1, 10, 4),
  ]

  it('sums an application over the helpers that were measured', () => {
    // `top` reports per process. One row per application is the whole point of this file, so the
    // energy of a browser is the energy of its renderers added up.
    const rows = groupByName(list, new Map([[1, 10], [2, 5]]))
    expect(rows.find((row) => row.name === 'Chrome')?.energy).toBe(15)
  })

  it('says nothing rather than zero for a process nobody measured', () => {
    // Zero would claim the process was measured and found idle, which is a different and wrong claim.
    const rows = groupByName(list, new Map([[1, 10]]))
    expect(rows.find((row) => row.name === 'idle')?.energy).toBeNull()
  })

  it('leaves every row unmeasured where there is no reader', () => {
    expect(groupByName(list).every((row) => row.energy === null)).toBe(true)
  })

  it('ranks by energy as well as by CPU and memory', () => {
    // A process can be modest on CPU and still be what is draining the battery: constant idle wake-ups
    // and GPU work both count and neither shows up in a CPU column.
    const wide: RawProcess[] = [
      process_('busy', 90, 10, 1),
      process_('huge', 1, 9_000_000, 2),
      process_('wakeful', 2, 20, 3),
    ]
    const rows = topRows(wide, new Map([[3, 400]]), 1)
    expect(rows.map((row) => row.name).sort()).toEqual(['busy', 'huge', 'wakeful'])
  })
})

describe('parsePs', () => {
  it('keeps a path with spaces whole and names the process by its last segment', () => {
    // Captured from `ps -axo pid=,ppid=,pcpu=,rss=,comm=` on macOS. The spaced path is the case the library
    // tripped over, and a blank line is what `ps` leaves at the end.
    const list = parsePs(
      [
        '    1     0   0.6  20144 /sbin/launchd',
        '  579     1  12.5  12880 /Library/Application Support/org.pqrs/Karabiner-Core-Service.app/Contents/MacOS/Karabiner-Core-Service',
        '',
      ].join('\n'),
    )
    expect(list).toEqual([
      { pid: 1, ppid: 0, cpu: 0.6, memRss: 20144, name: 'launchd' },
      { pid: 579, ppid: 1, cpu: 12.5, memRss: 12880, name: 'Karabiner-Core-Service' },
    ])
  })
})
