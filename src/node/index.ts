// The plugin's node half.
//
// Three routes and a sampler. Everything expensive lives in sampler.ts; this file is the seam with the
// host: it registers a fetch handler, pushes each sample onto this plugin's own channel, and tears both
// down on dispose so a reload does not leave a timer spawning processes from an instance that is no
// longer registered.
import { CHANNEL, PLUGIN_ID, type Snapshot } from '../wire.ts'
import { createSampler, readMachine, type Sampler } from './sampler.ts'
import { killTree, taskPaths, type TaskPath } from './tasks.ts'

// The two members of `NodePluginContext` this file uses, spelled out here because `acorn-plugin-types`
// is not published. Add a member only after checking it against the host's own type: the context is a
// revocable proxy with one member per contribution kind, so reaching for one it does not carry is a
// `TypeError` at the call site rather than a load failure. `ctx.log` was such a member until the host
// dropped it, and the calls below went to `console` for that reason.
type PluginContext = {
  routes: { fetch: (handler: (request: Request, context: { userId: string }) => Promise<Response> | Response) => void }
  events: { send: (frame: { channel: string } & Record<string, unknown>) => void }
  // Present only for the grants the manifest asks for: `tasks` and `projects:read`.
  core?: {
    tasks?: { active: () => Promise<{ id: string; title: string; projectId: string; branch: string | null; worktreePath: string | null }[]> }
    projects?: { checkouts: () => Promise<{ id: string; path: string }[]> }
  }
}

// Prefixed, because a plugin's output lands in the node's own log beside every other plugin's.
const warn = (message: string, error: unknown): void =>
  console.warn(`[${PLUGIN_ID}] ${message}`, error instanceof Error ? error.message : error)

let ctx: PluginContext | null = null
let sampler: Sampler | null = null
// Settles when the sampler exists, or when the machine read has failed and it never will. `/snapshot`
// awaits it, so the second `readMachine` spends spawning subprocesses is a slow response rather than a
// wrong one. Already settled before an `init`, which is what makes a request to a disposed plugin fall
// through to the 503 below instead of hanging.
let started: Promise<void> = Promise.resolve()
// One warning, not one per second: an older host refuses this channel, and frames there poll instead.
let pushRefused = false

const push = (live: Record<string, unknown>): void => {
  if (pushRefused || !ctx) return
  try {
    // Spread, not nested. Core delivers a frame to a plugin's frames as "everything beside `channel`",
    // so `{ channel, live }` would arrive as `{ live: … }` and a reader looking for `sample` would find
    // nothing. That was a real bug here once: every static value rendered and every live one was a dash.
    ctx.events.send({ channel: CHANNEL, ...live })
  } catch (error) {
    pushRefused = true
    warn('live push refused, so frames will poll instead:', error)
  }
}

export async function handle(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url)
  if (request.method === 'POST' && pathname === '/kill') return kill(request)
  if (request.method !== 'GET') return new Response('not found', { status: 404 })

  // Answered without the sampler, because `railItems` already draws a dash for every figure it has no
  // reading for. Both routes used to refuse while `sampler` was null, which was wrong here twice over:
  // the rail re-fetches on its declared 30-second cadence, so one 404 in the second the machine read
  // takes left "unavailable" under the source for half a minute, and a machine this read fails on left
  // it there for good.
  if (pathname === '/rail') return Response.json({ items: railItems() })

  // An open pane calls this every few seconds. It is what keeps the sampler at one sample a second.
  if (pathname === '/watch') {
    sampler?.watch()
    return Response.json({})
  }

  if (pathname === '/snapshot') {
    // Waited on rather than refused, for the other half of the same bug. This is the frame's one
    // blocking read, and its entry treats any failure as a permanent startup error: a pane opened
    // during boot drew "could not start" and stayed that way, since nothing retries.
    await started
    if (!sampler) return new Response('this machine could not be read', { status: 503 })
    sampler.watch()
    const live = sampler.live()
    const body: Partial<Snapshot> = {
      machine: sampler.machine,
      history: sampler.history(),
      period: sampler.period,
      ...(live ?? {}),
    }
    return Response.json(body)
  }

  return new Response('not found', { status: 404 })
}

// The pane's Kill button. The body comes from the frame, so it is checked here before anything else;
// `killTree` then checks the pid against what the pane was actually shown.
async function kill(request: Request): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { pid?: unknown; name?: unknown } | null
  const pid = body?.pid
  const name = body?.name
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 1 || typeof name !== 'string' || !name || name.length > 256) {
    return Response.json({ error: 'A kill needs a pid and the name of the process.' }, { status: 400 })
  }
  const result = await killTree(pid, name, sampler?.live() ?? null)
  if ('ended' in result) console.info(`[${PLUGIN_ID}] the pane killed ${name} (${pid}), ${result.ended} processes in all`)
  return Response.json(result)
}

const percent = (value: number): string => `${Math.round(value * 100)}%`

const bytes = (value: number): string => {
  if (!Number.isFinite(value)) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let scaled = value
  let unit = 0
  while (scaled >= 1024 && unit < units.length - 1) {
    scaled /= 1024
    unit += 1
  }
  return `${scaled >= 10 || unit === 0 ? Math.round(scaled) : scaled.toFixed(1)} ${units[unit]}`
}

/** Hours and minutes, the way a person says them. The third formatter in this file duplicated from the
 *  frame's, for the same reason as the other two: the two halves build into separate bundles. */
const minutes = (value: number): string => (value >= 60 ? `${Math.floor(value / 60)}h ${value % 60}m` : `${value}m`)

// The rail rows: the metric and its current value, so the rail is the at-a-glance strip and the pane is
// the detail. `fields` rather than `subtitle` so the numbers line up down the list.
function railItems(): { id: string; title: string; icon: string; fields: string[] }[] {
  const live = sampler?.live()
  const sample = live?.sample
  const rows = [
    { id: 'cpu', title: 'CPU', icon: 'cpu', fields: sample ? [percent(sample.cpu.total), `load ${sample.cpu.load[0].toFixed(2)}`] : ['—'] },
    {
      id: 'memory',
      title: 'Memory',
      icon: 'memory-stick',
      fields: sample ? [percent(sample.memory.used / sample.memory.total), `${bytes(sample.memory.available)} free`] : ['—'],
    },
    {
      id: 'disk',
      title: 'Disk',
      icon: 'hard-drive',
      fields: sample ? [`R ${bytes(sample.disk.read)}/s`, `W ${bytes(sample.disk.write)}/s`] : ['—'],
    },
    {
      id: 'network',
      title: 'Network',
      icon: 'network',
      fields: sample ? [`↑ ${bytes(sample.net.up)}/s`, `↓ ${bytes(sample.net.down)}/s`] : ['—'],
    },
  ]
  if (sample?.gpu) rows.push({ id: 'gpu', title: 'GPU', icon: 'gauge', fields: [percent(sample.gpu.util), sample.gpu.memory ? bytes(sample.gpu.memory) : ''] })
  const power = live?.battery
  if (power) {
    rows.push({
      id: 'battery',
      title: 'Battery',
      icon: power.charging ? 'battery-charging' : 'battery',
      fields: [percent(power.charge), power.acConnected ? 'on AC' : power.minutesLeft ? `${minutes(power.minutesLeft)} left` : 'on battery'],
    })
  }
  const tasks = live?.tasks
  if (tasks) {
    const busy = tasks.filter((task) => task.id !== null).length
    const orphans = live?.orphans?.length ?? 0
    rows.push({
      id: 'tasks',
      title: 'Tasks',
      icon: 'layers',
      fields: [busy === 1 ? '1 running' : `${busy} running`, orphans ? `${orphans} orphaned` : ''],
    })
  }
  return rows
}

// Undefined on a host that withheld either grant. The pane then has no Tasks card, rather than one that
// counts every agent as Acorn's own.
function loadTasks(context: PluginContext): (() => Promise<TaskPath[]>) | undefined {
  const tasks = context.core?.tasks
  const projects = context.core?.projects
  if (!tasks || !projects) return undefined
  return async () => {
    const [active, checkouts] = await Promise.all([tasks.active(), projects.checkouts()])
    return taskPaths(active, checkouts)
  }
}

export default {
  name: 'machine-stats',

  init(pluginContext: PluginContext): void {
    ctx = pluginContext
    ctx.routes.fetch(handle)
    // Held, not awaited. `init` runs inside the node's boot, and a plugin that blocks it on a
    // subprocess has made every other plugin wait to find out this machine's model name. `/snapshot`
    // is the one caller that has to wait, and it does its own waiting on this.
    started = readMachine()
      .then((machine) => {
        // The sampler starts its own timer, so building one for a context the host has already let go
        // would leave a loop nobody can stop: `dispose` has run, `sampler` is null, and there is no
        // second call to clear the timeout. A reload during the half-second `readMachine` takes is
        // exactly when that happens.
        if (ctx !== pluginContext) return
        sampler = createSampler(machine, (error) => warn('sample failed:', error), loadTasks(pluginContext))
        sampler.onSample(push)
      })
      .catch((error: unknown) => warn('could not read this machine:', error))
  },

  dispose(): void {
    sampler?.stop()
    sampler = null
    ctx = null
    pushRefused = false
    // Back to settled, so a request that arrives after a dispose is answered rather than left waiting
    // on a read whose `then` has already been told to stand down.
    started = Promise.resolve()
  },
}
