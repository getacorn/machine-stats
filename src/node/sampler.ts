// The sampling loop.
//
// One lane, because there no longer needs to be more than one. The previous version of this plugin read
// the machine with `top`, `iostat`, `vm_stat`, `netstat` and `nettop`, which cost 0.79 seconds of CPU per
// process table and needed three cadences to stay affordable. `systeminformation` answers the same
// questions in about 160 milliseconds all told, and answers two the spawns could not: per-core load, and
// the same numbers on Linux and Windows.
//
// The loop runs from boot rather than on demand, because the question people ask a machine monitor is
// "what happened while I wasn't looking", and a loop that starts when the pane opens can only ever
// answer "nothing yet". But a sample starts about six processes, and on a Mac that is short of memory
// each start holds up everything else the node is doing. So the loop has two paces: every second while
// a pane is watching, and every ten seconds the rest of the time, which still leaves half an hour of
// history for whoever opens the pane next.
import si from 'systeminformation'
import { hostname, loadavg, networkInterfaces, platform, release } from 'node:os'
import type { Battery, Live, Machine, Sample, Volume } from '../wire.ts'
import { battery, type RawBattery } from './battery.ts'
import { volumes, type RawFs } from './disk.ts'
import { startEnergy, type EnergyReader } from './energy.ts'
import { readGpu } from './gpu.ts'
import { readProcesses, topRows } from './processes.ts'
import { createTaskReader, type TaskPath } from './tasks.ts'

const PERIOD_MS = 1_000
/** The pace with no pane open. The rail redraws every 30 seconds, so this is fresh enough for it. */
const IDLE_MS = 10_000
/** How long one sign of a watcher keeps the fast pace. A pane says so every five seconds, so two can
 *  go missing before the loop slows down. */
const WATCH_MS = 15_000

export const sampleDelay = (watchedUntil: number, now: number): number => (now < watchedUntil ? PERIOD_MS : IDLE_MS)
/** Enumerating filesystems costs half a second, against about twenty milliseconds for everything else
 *  put together, and a volume's capacity changes over hours. So it rides a slower lane. Throughput does
 *  not: `fsStats` is a rate and costs nothing.
 *
 *  The battery rides the same lane, for the same reason and one more: reading it costs 27 milliseconds,
 *  which would be a sixth again on the fast lane's whole budget, to watch a number that moves once every
 *  few minutes. The cost is that plugging the machine in takes up to ten seconds to show. */
const SLOW_MS = 10_000
/** About three minutes of history at PERIOD_MS, and half an hour at IDLE_MS. In memory and lost on reload, which is the right trade
 *  for a live readout: persisting it would mean a schema and a growing file, to redraw a chart nobody
 *  was watching. */
const HISTORY = 180

type Listener = (live: Live) => void

export type Sampler = {
  machine: Machine
  history: () => Sample[]
  live: () => Live | null
  period: number
  onSample: (listener: Listener) => void
  /** A pane is open. Keeps the fast pace, and the energy reader, for the next WATCH_MS. */
  watch: () => void
  stop: () => void
}

export async function readMachine(): Promise<Machine> {
  // Keep these reads sequential. On macOS both spawn system tools, and running them together blocks
  // the event loop inside acorn's permission-scoped plugin worker. The route is registered first, but
  // once this read starts the worker cannot answer even `/rail` until both calls finish.
  const cpu = await si.cpu()
  const mem = await si.mem()
  return {
    hostname: hostname(),
    platform: platform(),
    release: release(),
    arch: process.arch,
    chip: [cpu.manufacturer, cpu.brand].filter(Boolean).join(' ').trim() || null,
    cores: cpu.cores,
    // Apple silicon and recent Intel report a split; everything else reports zero, which is "no such
    // thing" rather than "none of them".
    performanceCores: cpu.performanceCores || null,
    efficiencyCores: cpu.efficiencyCores || null,
    memory: mem.total,
  }
}

function addressOf(iface: string | null | undefined): string | null {
  if (!iface) return null
  const addresses = networkInterfaces()[iface] ?? []
  const external = addresses.filter((entry) => !entry.internal)
  return external.find((entry) => entry.family === 'IPv4')?.address ?? external[0]?.address ?? null
}

/** `loadTasks` is absent on a host that did not grant the task list, and the pane's Tasks card goes with it. */
export function createSampler(machine: Machine, onError: (error: unknown) => void, loadTasks?: () => Promise<TaskPath[]>): Sampler {
  const history: Sample[] = []
  const listeners = new Set<Listener>()
  let latest: Live | null = null
  let mounted: Volume[] = []
  let power: Battery | null = null
  let slowAt = 0
  let slowBusy = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = true
  let watchedUntil = 0
  // Its own long-lived `top`, on its own five-second cadence, because that is what makes it affordable.
  // See energy.ts: started once it costs a tenth of a second every five, where respawning it would cost
  // eight-tenths every time. It runs only while a pane is watching, since nothing else draws its column.
  let energy: EnergyReader | null = null
  const owners = loadTasks ? createTaskReader(loadTasks, machine.cores) : null

  // The slow lane. Started rather than awaited, so a half-second filesystem walk never delays the
  // numbers that are supposed to be live, and guarded against overlapping itself.
  const readSlow = async (): Promise<void> => {
    if (slowBusy) return
    slowBusy = true
    try {
      // Settled rather than all. These two share a lane because they are both slow and both change
      // over minutes, and for no other reason: a battery reader that throws on some machine must not
      // also empty the disk card's volume list, which `Promise.all` would do.
      // The task list rides here too: tasks come and go over minutes, and the first second after boot
      // counting everything as Acorn's own is a fair price for not asking the host every second.
      const [fs, cell] = await Promise.allSettled([si.fsSize(), si.battery(), owners?.refresh()])
      if (fs.status === 'fulfilled') mounted = volumes(fs.value as RawFs[])
      if (cell.status === 'fulfilled') power = battery(cell.value as RawBattery)
      slowAt = Date.now()
    } finally {
      slowBusy = false
    }
  }

  const sample = async (): Promise<void> => {
    if (Date.now() - slowAt > SLOW_MS) void readSlow().catch(onError)

    const [load, mem, net, iface, fs, procs, gpu] = await Promise.all([
      si.currentLoad(),
      si.mem(),
      si.networkStats(),
      si.networkInterfaceDefault(),
      si.fsStats(),
      readProcesses(),
      readGpu(),
    ])

    // `networkStats()` reports per interface and already differences its own counters, so there is no
    // previous sample to keep here. The default interface is the one a reader means by "the network";
    // when there is no default route, everything is summed, because a machine on no network still has
    // loopback traffic worth drawing.
    const active = net.find((entry) => entry.iface === iface)
    const up = active ? active.tx_sec : net.reduce((sum, entry) => sum + Math.max(0, entry.tx_sec), 0)
    const down = active ? active.rx_sec : net.reduce((sum, entry) => sum + Math.max(0, entry.rx_sec), 0)

    const point: Sample = {
      at: Date.now(),
      cpu: {
        total: load.currentLoad / 100,
        user: load.currentLoadUser / 100,
        sys: load.currentLoadSystem / 100,
        cores: load.cpus.map((core) => core.load / 100),
        // From `node:os` rather than from the library's single `avgLoad`, because there are three of
        // them and the shape of the curve between them is the whole point. Zeroes on Windows, which has
        // no load average to report.
        load: loadavg() as [number, number, number],
      },
      memory: {
        total: mem.total,
        // `available`, not `free`. See wire.ts: an operating system fills spare memory with cache on
        // purpose, so `total - free` reports a healthy machine at 99%.
        used: Math.max(0, mem.total - mem.available),
        free: mem.free,
        available: mem.available,
        active: mem.active,
        swapTotal: mem.swaptotal,
        swapUsed: mem.swapused,
      },
      // A first sample can report a negative rate while the library establishes its own baseline.
      net: { up: Math.max(0, up), down: Math.max(0, down) },
      disk: { read: Math.max(0, fs.rx_sec ?? 0), write: Math.max(0, fs.wx_sec ?? 0) },
      gpu,
    }

    // After the main reads rather than beside them, because it splits their process list. It costs one
    // `tmux` call, about 13 milliseconds, plus an `lsof` only for processes it has not seen before.
    const split = owners ? await owners.read(procs.list).catch((error: unknown) => (onError(error), null)) : null

    history.push(point)
    while (history.length > HISTORY) history.shift()

    latest = {
      sample: point,
      processes: topRows(procs.list, energy?.latest()),
      iface: iface || null,
      // From `node:os` rather than another library call: it is free, and the answer is a fact about this
      // process's own host either way. The first non-internal IPv4 is what a person means by "my address";
      // a machine with only IPv6 gets that instead of nothing.
      address: addressOf(iface),
      volumes: mounted,
      processCount: procs.all,
      battery: power,
      tasks: split?.tasks ?? null,
      orphans: split?.orphans ?? null,
    }
    for (const listener of listeners) listener(latest)
  }

  const tick = async (): Promise<void> => {
    timer = null
    try {
      await sample()
    } catch (error) {
      onError(error)
    }
    if (!running) return
    const now = Date.now()
    if (now >= watchedUntil) {
      energy?.stop()
      energy = null
    }
    // Self-scheduling rather than a fixed interval: a sample takes a measurable fraction of a period, and
    // a fixed interval would queue ticks behind one another until the machine was mostly measuring itself.
    timer = setTimeout(() => void tick(), sampleDelay(watchedUntil, now))
  }

  void tick()

  return {
    machine,
    history: () => history,
    live: () => latest,
    period: PERIOD_MS,
    onSample: (listener) => void listeners.add(listener),
    watch: () => {
      if (!running) return
      watchedUntil = Date.now() + WATCH_MS
      energy ??= startEnergy((error) => onError(error))
      // A timer means the loop is waiting out the idle pace, so sample now. No timer means a sample is
      // in flight, and it picks the fast pace up when it ends.
      if (timer) {
        clearTimeout(timer)
        void tick()
      }
    },
    stop: () => {
      running = false
      energy?.stop()
      energy = null
      if (timer) clearTimeout(timer)
      timer = null
      listeners.clear()
      history.length = 0
      latest = null
      mounted = []
      power = null
      slowAt = 0
    },
  }
}
