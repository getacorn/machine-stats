// Turning a machine's whole process list into a table worth reading.
//
// `ps` hands back every process — 831 of them on the machine this was written on — which
// is both more than a pane can show and more than is worth pushing over a socket every second. Two
// things happen here, and both are borrowed from `bottom`, whose process widget is the best of its kind:
//
//   1. **Grouping by name.** A browser is forty renderer helpers, and forty rows of 1% each say nothing
//      while one row of 40% says everything. This is `bottom`'s Tab, made the default rather than a
//      toggle, because "which application is eating my CPU" is the question people actually have.
//   2. **A top-N cut taken three times.** The busiest by CPU, the largest by memory, and the hungriest
//      by energy are different sets, and a table that only ranked one of them would answer a third of
//      the question. Energy is not just CPU restated: a video call with modest CPU and constant idle
//      wake-ups outranks a compiler that is merely busy.
import { execFile } from 'node:child_process'
import { platform } from 'node:os'
import si from 'systeminformation'
import type { ProcessRow } from '../wire.ts'
import type { Energy } from './energy.ts'

/** One process, narrowed to what is used here. `ps` and `systeminformation`'s `processes().list` both
 *  give these fields. */
export type RawProcess = {
  pid: number
  /** The parent, which is what tasks.ts walks to find which task a process belongs to. */
  ppid: number
  name: string
  /** Percent of one core, so it can exceed 100 on a busy multi-threaded process. */
  cpu: number
  /** Resident set size in **kilobytes**, which is what `ps` reports and what this library passes
   *  through. Every row was a thousandth of its real size until that was noticed: a browser reading
   *  4 MB looks plausible enough that nobody checks. */
  memRss: number
}

const KB = 1024
const TIMEOUT_MS = 4_000

/** One line per process: pid, parent pid, CPU percent, resident kilobytes, then the executable's path.
 *  The path goes last because it can hold spaces ("/Applications/Google Chrome.app/…"). */
export function parsePs(stdout: string): RawProcess[] {
  const list: RawProcess[] = []
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/.exec(line)
    if (!match) continue
    const path = match[5]!.trim()
    list.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      cpu: Number(match[3]),
      memRss: Number(match[4]),
      name: path.slice(path.lastIndexOf('/') + 1),
    })
  }
  return list
}

/** The whole process list. `ps` directly on macOS and Linux, because `systeminformation`'s
 *  `processes()` checks whether paths from that same `ps` output exist on disk. acorn's plugin worker
 *  may not read those paths, so the check throws inside a child-process callback, where nothing can
 *  catch it, and the worker dies a second after boot. Windows has no `ps` and takes the library's
 *  separate path there. */
export function readProcesses(): Promise<{ list: RawProcess[]; all: number }> {
  if (platform() === 'win32') {
    return si.processes().then((procs) => ({
      list: procs.list.map((entry) => ({ pid: entry.pid, ppid: entry.parentPid, name: entry.name, cpu: entry.cpu, memRss: entry.memRss })),
      all: procs.all,
    }))
  }
  return new Promise((resolve, reject) => {
    // A fixed argv and no shell, as in gpu.ts. LC_ALL=C keeps the CPU column's decimal point a point.
    execFile(
      'ps',
      ['-axo', 'pid=,ppid=,pcpu=,rss=,comm='],
      { timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } },
      (error, stdout) => {
        if (error && !stdout) return reject(error)
        const list = parsePs(stdout)
        resolve({ list, all: list.length })
      },
    )
  })
}

/** How many rows each ranking contributes. The union of two rankings lands near thirty, which is about
 *  4 kB on the wire once a second — enough to answer both questions and small enough not to think about
 *  again. */
export const ROWS = 20

/** Sum by name, keeping a count. `memRss` is resident set size, so summing it over-counts pages that
 *  two processes of the same application share — the alternative is per-process rows that under-state
 *  every application, and over-stating a browser by its shared framework is the smaller lie. */
export function groupByName(list: readonly RawProcess[], energy?: Energy): ProcessRow[] {
  const groups = new Map<string, ProcessRow>()
  for (const entry of list) {
    const name = entry.name?.trim() || 'unknown'
    // Null, not zero, where there is no reading. Summed over a group, null plus a number is that number,
    // so an application shows the energy of the helpers that were measured and stays null only when none
    // of them were.
    const power = energy?.get(entry.pid) ?? null
    const existing = groups.get(name)
    if (existing) {
      existing.cpu += entry.cpu
      existing.memory += entry.memRss * KB
      existing.count += 1
      // Rounded as it is summed. Adding tenths in binary floating point turns 11 into 11.000000000002,
      // and there is no reason to spend seventeen characters a row on the wire saying so.
      if (power !== null) existing.energy = Math.round(((existing.energy ?? 0) + power) * 10) / 10
      // A group has no single pid to name, and reporting one of several would send a reader to the wrong
      // process.
      existing.pid = null
      continue
    }
    groups.set(name, { key: name, name, cpu: entry.cpu, memory: entry.memRss * KB, count: 1, pid: entry.pid, energy: power })
  }
  return [...groups.values()]
}

/** The union of the top `rows` by CPU, by memory, and by energy, so all three questions are answerable
 *  from one push. Usually lands near thirty-five rows, which the frame sorts within.
 *
 *  ponytail: no way to reach the 400th process by name. Add a route that searches the full list if
 *  anyone asks; the machine already has the data, it just is not worth pushing every second. */
export function topRows(list: readonly RawProcess[], energy?: Energy, rows = ROWS): ProcessRow[] {
  const grouped = groupByName(list, energy)
  const byCpu = [...grouped].sort((a, b) => b.cpu - a.cpu).slice(0, rows)
  const byMemory = [...grouped].sort((a, b) => b.memory - a.memory).slice(0, rows)
  // Skipped entirely where nothing was measured, so a machine with no energy reader gets the same two
  // rankings it had before rather than a third one sorting nulls.
  const byEnergy = energy?.size ? [...grouped].sort((a, b) => (b.energy ?? 0) - (a.energy ?? 0)).slice(0, rows) : []
  const merged = new Map<string, ProcessRow>()
  for (const row of [...byCpu, ...byMemory, ...byEnergy]) merged.set(row.key, row)
  return [...merged.values()]
}
