import { cleanup, render, screen } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Live, Sample, Snapshot, TaskProcess } from '../wire.ts'

// uPlot draws on a canvas, which a DOM shim does not really have, and how uPlot renders is uPlot's
// problem anyway. What this file is for is the wiring: does a push reach the numbers.
vi.mock('./Chart.tsx', () => ({ default: () => <div data-testid="chart" /> }))

// The bridge is a module singleton that waits for a MessagePort the host transfers. Rather than fake a
// port, capture the listener the app registers and call it: that is the push, as the app receives it.
let pushTo: ((payload: unknown) => void) | null = null
let subscribeFails = false
vi.mock('./bridge.ts', () => ({
  api: { get: vi.fn(async () => ({})), post: vi.fn(async () => ({ ended: 1 })) },
  connected: Promise.resolve({}),
  ui: { toast: vi.fn(async () => {}), copy: vi.fn(), openTask: vi.fn(async () => {}) },
  onSelect: vi.fn(),
  onAppearance: vi.fn(),
  subscribe: vi.fn(async (_channel: string, listener: (payload: unknown) => void) => {
    if (subscribeFails) throw new Error('no such channel')
    pushTo = listener
  }),
}))

const { default: App } = await import('./App.tsx')
const { api } = await import('./bridge.ts')

const sample = (over: Partial<Sample> = {}): Sample => ({
  at: 1_700_000_000_000,
  cpu: { total: 0.2, user: 0.12, sys: 0.08, cores: [0.4, 0.1], load: [1.5, 2.5, 3.5] },
  memory: {
    total: 34_359_738_368,
    used: 27_487_790_694,
    free: 1_073_741_824,
    available: 6_871_947_674,
    active: 20_000_000_000,
    swapTotal: 7_516_192_768,
    swapUsed: 1_073_741_824,
  },
  net: { up: 2_048, down: 4_096 },
  disk: { read: 8_192, write: 1_024 },
  gpu: { util: 0.35, memory: 1_073_741_824 },
  ...over,
})

const live = (over: Partial<Live> = {}): Live => ({
  sample: sample(),
  processes: [
    { key: 'node', name: 'node', cpu: 72, memory: 2_147_483_648, count: 45, pid: null, energy: 12.5 },
    { key: 'Finder', name: 'Finder', cpu: 1.5, memory: 104_857_600, count: 1, pid: 501, energy: 88.25 },
  ],
  iface: 'en0',
  address: '192.168.1.8',
  volumes: [{ mount: '/', type: 'APFS', size: 994_662_584_320, used: 914_404_171_776, available: 80_258_412_544 }],
  processCount: 838,
  battery: { charge: 0.82, charging: false, acConnected: true, health: 0.81, cycles: 719, minutesLeft: null },
  tasks: null,
  orphans: null,
  ...over,
})

const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  ...live(),
  machine: {
    hostname: 'test.local',
    platform: 'darwin',
    release: '25.5.0',
    arch: 'arm64',
    chip: 'Apple M2 Pro',
    cores: 12,
    performanceCores: 8,
    efficiencyCores: 4,
    memory: 34_359_738_368,
  },
  history: [sample()],
  period: 1_000,
  ...over,
})

beforeEach(() => {
  pushTo = null
  subscribeFails = false
})

// Explicitly, because the library's auto-cleanup only registers itself when vitest's globals are on.
// Without it every assertion here reads the previous test's DOM as well as its own, which shows up as
// "found multiple elements" rather than as anything that looks like a missing teardown.
afterEach(cleanup)

describe('the pane', () => {
  it('draws the machine and its current readings', () => {
    render(() => <App snapshot={snapshot()} />)
    expect(screen.getByText('Apple M2 Pro')).toBeTruthy()
    expect(screen.getByText('20%')).toBeTruthy()
    // 27.49 GB of 34.36 GB is 80%, and it has to be computed from `used` rather than from `free`.
    expect(screen.getByText('80%')).toBeTruthy()
    // Scoped, because the current rate and the window's peak are the same number on a first sample and
    // an unscoped query cannot say which one it found.
    expect(document.querySelector('#ms-network .ms-value')?.textContent).toContain('2.0 KB/s')
    expect(document.querySelector('#ms-network .ms-value')?.textContent).toContain('4.0 KB/s')
    expect(document.querySelector('#ms-gpu .ms-value')?.textContent).toBe('35%')
  })

  it('updates every number when a sample arrives on the channel', async () => {
    render(() => <App snapshot={snapshot()} />)
    // The bug this test exists for: the push shape was one level deeper than the frame read, so every
    // static value rendered and every live one stayed a dash. Nothing about the layout was wrong, which
    // is why looking at it did not help.
    await Promise.resolve()
    expect(pushTo).toBeTypeOf('function')
    pushTo!(live({ sample: sample({ cpu: { total: 0.91, user: 0.7, sys: 0.21, cores: [0.9], load: [9, 8, 7] } }) }))
    expect(screen.getByText('91%')).toBeTruthy()
    expect(screen.queryByText('20%')).toBeNull()
  })

  it('keeps drawing when the host has no channel for it', async () => {
    subscribeFails = true
    render(() => <App snapshot={snapshot()} />)
    await Promise.resolve()
    await Promise.resolve()
    // No banner and no badge: a host without the channel is a version difference, not something the
    // reader did. The pane falls back to polling and just carries on.
    expect(screen.getByText('Apple M2 Pro')).toBeTruthy()
    expect(screen.queryByText('polling')).toBeNull()
    expect(screen.queryByText('live')).toBeNull()
  })

  it('shows the address and the disk', () => {
    render(() => <App snapshot={snapshot()} />)
    expect(screen.getByText('192.168.1.8')).toBeTruthy()
    expect(document.querySelector('#ms-disk .ms-value')?.textContent).toContain('8.0 KB/s')
    // 80.2 billion bytes free is 75 GiB, and every figure in this plugin is binary. Asserted on the row
    // rather than by text, because the number and its unit are separate nodes.
    expect(document.querySelector('#ms-disk .ms-volume')?.textContent).toContain('75 GB free')
    const meter = document.querySelector('#ms-disk .ui-meter') as HTMLElement
    expect(meter.dataset.tone).toBe('danger')
  })

  it('spells out the core split rather than abbreviating it', () => {
    render(() => <App snapshot={snapshot()} />)
    expect(screen.getByText(/12 cores \(8 performance, 4 efficiency\)/)).toBeTruthy()
  })

  it('reports a grouped application as one row with its instance count', () => {
    render(() => <App snapshot={snapshot()} />)
    // The point of grouping: forty-five node processes at 1.6% each say nothing, and one row at 72%
    // says everything.
    const first = document.querySelector('tbody tr')
    expect(first?.textContent).toContain('node')
    expect(first?.textContent).toContain('×45')
    expect(screen.getByText('72.0%')).toBeTruthy()
    expect(screen.getByText('2.0 GB')).toBeTruthy()
    expect(screen.getByText(/2 of 838 processes/)).toBeTruthy()
  })

  const rowNames = () => [...document.querySelectorAll('tbody tr td:first-child')].map((cell) => cell.textContent?.trim())
  // Scoped to the sort control: "Memory" is also a card title and a column header, and an unscoped
  // query cannot say which of the three it found.
  const sortBy = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('.ms-sort button')].find((button) => button.textContent === label)!.click()

  it('sorts the table', () => {
    render(() => <App snapshot={snapshot()} />)
    // Busiest first by default, which is the question the table is usually opened to answer.
    expect(rowNames()[0]).toContain('node')
    sortBy('Name')
    expect(rowNames()[0]).toContain('Finder')
    sortBy('Memory')
    expect(rowNames()[0]).toContain('node')
  })

  it('offers an Energy sort, and ranks the hungriest first', () => {
    render(() => <App snapshot={snapshot()} />)
    sortBy('Energy')
    // Finder is quieter than node on CPU and costs more energy. That gap is the whole reason the column
    // exists rather than being read off the CPU one.
    expect(rowNames()[0]).toContain('Finder')
  })

  it('hides the Energy sort where nothing measured it', () => {
    const rows = live().processes.map((row) => ({ ...row, energy: null }))
    render(() => <App snapshot={snapshot({ processes: rows })} />)
    const labels = [...document.querySelectorAll('.ms-sort button')].map((button) => button.textContent)
    expect(labels).toEqual(['CPU', 'Memory', 'Name'])
  })

  it('hides the battery card on a machine that has no battery', () => {
    render(() => <App snapshot={snapshot({ battery: null })} />)
    expect(document.getElementById('ms-battery')).toBeNull()
  })

  it('shows the charge, and names the state the machine is in', () => {
    render(() => <App snapshot={snapshot()} />)
    expect(document.querySelector('#ms-battery .ms-value')?.textContent).toBe('82%')
    // Plugged in and not charging is its own state, not a fault. Reading it as one costs an afternoon.
    expect(document.querySelector('#ms-battery .ms-detail')?.textContent).toBe('Plugged in, not charging')
  })

  it('counts down in words while running on the battery', () => {
    const cell = { charge: 0.34, charging: false, acConnected: false, health: 0.81, cycles: 719, minutesLeft: 134 }
    render(() => <App snapshot={snapshot({ battery: cell })} />)
    expect(document.querySelector('#ms-battery .ms-detail')?.textContent).toBe('2h 14m left')
  })

  it('hides the GPU card where there is no reader for it', () => {
    render(() => <App snapshot={snapshot({ sample: sample({ gpu: null }) })} />)
    // A card reading 0% would be a lie about a number nobody measured.
    expect(document.getElementById('ms-gpu')).toBeNull()
    expect(document.getElementById('ms-cpu')).toBeTruthy()
  })

  it('hides the Tasks card where processes cannot be traced to tasks', () => {
    render(() => <App snapshot={snapshot()} item="tasks" />)
    expect(document.getElementById('ms-tasks')).toBeNull()
  })

  it('shows the Tasks card only while the rail has it selected', () => {
    const traced = snapshot({ tasks: [{ id: 'feat', title: 'Add search', cpu: 60, memory: 1, count: 1, top: [] }] })
    render(() => <App snapshot={traced} item="cpu" />)
    expect(document.getElementById('ms-tasks')).toBeNull()
  })
})

describe('the Tasks card', () => {
  const vite = { pid: 202, name: 'vite', cpu: 30, memory: 209_715_200, killable: true }
  const esbuild = { pid: 203, name: 'esbuild', cpu: 10, memory: 20_971_520, killable: true }
  const claude = { pid: 201, name: 'claude', cpu: 20, memory: 419_430_400, killable: false }
  const feat = (top: TaskProcess[]) => ({
    id: 'feat',
    title: 'Add search',
    cpu: 60,
    memory: 650_117_120,
    count: 3,
    top,
  })
  const withTasks = (top = [vite, claude, esbuild]) =>
    snapshot({
      tasks: [feat(top), { id: null, title: 'Acorn', cpu: 5, memory: 314_572_800, count: 2, top: [] }],
      orphans: [{ pid: 500, name: 'node', path: '/repo/apps/site', label: 'Main', taskId: 'main', cpu: 0, memory: 230_686_720, count: 2 }],
    })
  const card = () => document.getElementById('ms-tasks')!
  const button = (label: string) => [...card().querySelectorAll<HTMLButtonElement>('button')].filter((entry) => entry.textContent === label)

  it('lists each task with its load, and the orphans under it', () => {
    render(() => <App snapshot={withTasks()} item="tasks" />)
    expect(card().textContent).toContain('Add search')
    expect(card().textContent).toContain('60.0%')
    expect(card().textContent).toContain('1 task running something')
    // Acorn's own row is there to read, but there is no task to open for it.
    expect(card().textContent).toContain('Acorn')
    expect(button('Open')).toHaveLength(1)
    expect(card().textContent).toContain('Orphaned')
    expect(card().textContent).toContain('+1')
  })

  it('offers Kill only for the processes the node half marked killable', () => {
    render(() => <App snapshot={withTasks()} item="tasks" />)
    // One Kill for the orphan before anything is expanded.
    expect(button('Kill')).toHaveLength(1)
    card().querySelector<HTMLButtonElement>('.ms-disclosure')!.click()
    expect(card().textContent).toContain('claude')
    expect(button('Kill')).toHaveLength(3)
  })

  it('kills the process that was confirmed, even after the rows re-sort', async () => {
    render(() => <App snapshot={withTasks()} item="tasks" />)
    await Promise.resolve()
    card().querySelector<HTMLButtonElement>('.ms-disclosure')!.click()
    // The first Kill in the expanded task is vite's.
    button('Kill')[0]!.click()
    // A push lands between the two clicks and puts esbuild where vite was.
    pushTo!(live({ tasks: withTasks([esbuild, vite, claude]).tasks }))
    button('Yes, kill')[0]!.click()
    expect(api.post).toHaveBeenCalledWith('/v1/p/machine-stats/kill', { pid: 202, name: 'vite' })
  })
})
