// What the node half sends and the frame reads. Shared so the two halves cannot drift, which they did
// once already: the node pushed `{ channel, latest }`, core delivers a frame as "everything beside
// `channel`", and so the frame received `{ latest: … }`, looked for `point`, found nothing, and drew a
// dash in place of every live number. A shared type would have caught it at build time.

export const PLUGIN_ID = 'machine-stats'

/** The channel the node half broadcasts on and the frame subscribes to. Declared in the manifest's
 *  `permissions.events`, and owned by this plugin — core refuses a broadcast on anyone else's. */
export const CHANNEL = `plugin:${PLUGIN_ID}:sample`

/** Fractions of one, never percentages. Percent formatting is a display decision and belongs at the
 *  edge; a number that is sometimes 0.42 and sometimes 42 is the classic source of a chart drawn at 100
 *  times its proper height. */
export type Cpu = {
  total: number
  user: number
  sys: number
  /** Per logical core, in the order the platform reports them. */
  cores: number[]
  /** One, five, and fifteen minute averages. Zeroes on Windows, which has no such thing. */
  load: [number, number, number]
}

export type Memory = {
  total: number
  /** What a person means by "used": the total less what is available for a new process to claim.
   *  `total - free` is the arithmetic alternative and it reports a healthy machine at 99%, because an
   *  operating system fills spare memory with cache on purpose. */
  used: number
  free: number
  available: number
  active: number
  swapTotal: number
  swapUsed: number
}

/** Bytes per second on the default interface, plus how to reach the machine. */
export type Net = { up: number; down: number }

/** Bytes per second across every disk. Per-volume throughput is not something a cross-platform reader
 *  offers, and the aggregate is what "is the disk busy" actually asks. */
export type Disk = { read: number; write: number }

/** One mounted filesystem worth showing. `used` is `size - available` rather than the volume's own
 *  `used`: on APFS every volume in a container reports its own slice against the container's shared free
 *  space, so the read-only system volume claims 13% while the data volume beside it claims 92%. */
export type Volume = {
  mount: string
  type: string
  size: number
  used: number
  available: number
}

/** Absent wherever there is no reader for it, which today is everywhere except macOS. */
export type Gpu = { util: number; memory: number | null }

/** Absent on a machine with no battery, which is every desktop. Fractions of one, like everything else
 *  here. `health` is what the battery can hold now against what it shipped able to hold, and is null
 *  where the platform does not report a design capacity. */
export type Battery = {
  charge: number
  charging: boolean
  /** Plugged in. True without `charging` is the normal state of a laptop sitting at full, and of one
   *  macOS is holding at 80% on purpose. */
  acConnected: boolean
  health: number | null
  cycles: number | null
  /** Minutes to empty, and only while running on the battery. Null on AC, and null while the platform
   *  is still working the figure out. */
  minutesLeft: number | null
}

export type Sample = {
  at: number
  cpu: Cpu
  memory: Memory
  net: Net
  disk: Disk
  gpu: Gpu | null
}

/** One row of the process table. `count` is above one when rows are grouped by name, which is how forty
 *  renderer helpers become one line that says what the application is actually costing. */
export type ProcessRow = {
  key: string
  name: string
  cpu: number
  memory: number
  count: number
  /** The pid, when the row is a single process. Null for a group of several. */
  pid: number | null
  /** Energy impact, summed over the group. The number Activity Monitor shows under that name: a blend
   *  of CPU, idle wake-ups, GPU, and disk, unitless and only comparable against itself. Null wherever
   *  there is no reader for it, which today is everywhere except macOS. */
  energy: number | null
}

/** One process inside a task, by pid rather than grouped by name, because each one can be killed. */
export type TaskProcess = {
  pid: number
  name: string
  /** Percent of one core, like `ProcessRow.cpu`. */
  cpu: number
  memory: number
  /** False for the processes Acorn runs a task through: an agent and its CLI, and a terminal's shell.
   *  Killing one of those breaks the task's own session, so Acorn should stop it instead. */
  killable: boolean
}

/** Everything one task is running, summed over its process trees. `id` is null for the row that holds
 *  Acorn itself: the node, its helpers, and anything of its own that matches no task. */
export type TaskLoad = {
  id: string | null
  title: string
  cpu: number
  memory: number
  count: number
  /** The heaviest processes in the task, by CPU and then memory. */
  top: TaskProcess[]
}

/** A dev tool whose parent has exited, such as a `vite` server that outlived its terminal, with its
 *  whole tree summed. Found by the same rules claude-load uses. */
export type OrphanLoad = {
  pid: number
  name: string
  /** The working folder, which is how the orphan is traced back to a task or worktree. */
  path: string
  /** The task's title when the folder is inside one, or else the folder's own name. */
  label: string
  taskId: string | null
  cpu: number
  memory: number
  count: number
}

export type Machine = {
  hostname: string
  platform: string
  release: string
  arch: string
  chip: string | null
  cores: number
  performanceCores: number | null
  efficiencyCores: number | null
  memory: number
}

/** Everything that changes. This is the push payload, spread beside `channel` on the wire. */
export type Live = {
  sample: Sample
  processes: ProcessRow[]
  iface: string | null
  /** The machine's own address on that interface. */
  address: string | null
  /** Read on a slower lane than the rest: capacity changes over hours, and enumerating filesystems costs
   *  half a second against everything else's twenty milliseconds put together. */
  volumes: Volume[]
  /** How many processes the machine is running, against how many rows are in `processes`. The table is
   *  a top-N view and says so rather than implying it is the whole list. */
  processCount: number
  /** On the volumes' slow lane rather than in `Sample`: charge moves over minutes, so three minutes of
   *  history would be a flat line, and a chart of a flat line is a chart worth not drawing. */
  battery: Battery | null
  /** Null where processes cannot be traced to tasks, which is Windows: there is no cheap way to read
   *  another process's working folder there. */
  tasks: TaskLoad[] | null
  orphans: OrphanLoad[] | null
}

/** The one-off read a frame does on mount: the static facts plus the history behind the charts. */
export type Snapshot = Live & {
  machine: Machine
  history: Sample[]
  /** Milliseconds between samples, so a chart can label its own time axis without guessing. */
  period: number
}
