// The pane.
//
// Numbers, simple charts, and a process table. The table is the centre of it: "which application is
// eating my CPU" is the question people actually have, and grouping by name is what turns forty-five
// node processes into one row that answers it.
//
// Separate from index.tsx so it can be rendered in a test. The entry injects a stylesheet and waits for
// a MessagePort; neither is something a test wants, and the last version of this frame shipped broken
// precisely because nothing could render it.
import { createMemo, createSignal, For, Index, onCleanup, onMount, Show } from 'solid-js'
import type uPlot from 'uplot'
import { CHANNEL, PLUGIN_ID, type Battery, type Live, type Sample, type Snapshot } from '../wire.ts'
import { api, onSelect, subscribe } from './bridge.ts'
import Chart from './Chart.tsx'
import Tasks from './Tasks.tsx'
import { bytes, decimal, duration, percent, rate, tone } from './format.ts'

const ROUTE = `/v1/p/${PLUGIN_ID}`
const POLL_MS = 2_000
// How often an open pane tells the node half it is watching. The node keeps its fast pace for three of
// these, so two can go missing.
const WATCH_MS = 5_000
const HISTORY = 180
const CARDS = ['cpu', 'memory', 'disk', 'network', 'gpu', 'battery', 'tasks'] as const

type SortKey = 'cpu' | 'memory' | 'energy' | 'name'

// ── Charts ────────────────────────────────────────────────────────────────────────────────────────

const times = (history: Sample[]): number[] => history.map((sample) => sample.at / 1_000)

const align = (history: Sample[], ...pick: ((sample: Sample) => number)[]): uPlot.AlignedData =>
  [times(history), ...pick.map((read) => history.map(read))] as uPlot.AlignedData

// `.ui-meter`'s own tone vocabulary, which is not quite the badge's: a disk at 90% is worth a colour, and
// `danger` is the name the host stylesheet uses for it.
const volumeTone = (share: number): 'danger' | 'warn' | undefined =>
  share >= 0.9 ? 'danger' : share >= 0.75 ? 'warn' : undefined

// The battery reads the other way round from every other number on this pane: low is the bad one. And
// low while plugged in is not bad at all, it is a machine charging, so the colour only applies on
// battery power.
const chargeTone = (power: Battery): 'warn' | 'bad' | undefined =>
  power.acConnected || power.charge > 0.2 ? undefined : power.charge <= 0.1 ? 'bad' : 'warn'

// One line of plain words for the state the machine is actually in, which is what someone glances at the
// card for. "Plugged in, not charging" is its own state and worth saying: it is what macOS does when it
// is holding the charge back on purpose, and reading it as a fault costs someone an afternoon.
const chargeStatus = (power: Battery): string => {
  if (power.charging) return 'Charging'
  if (power.acConnected) return power.charge >= 0.95 ? 'Charged' : 'Plugged in, not charging'
  return power.minutesLeft ? `${duration(power.minutesLeft)} left` : 'On battery'
}

// ── The app ───────────────────────────────────────────────────────────────────────────────────────

export default function App(props: { snapshot: Snapshot; item?: string | undefined }) {
  const [history, setHistory] = createSignal<Sample[]>(props.snapshot.history ?? [])
  const [live, setLive] = createSignal<Live | null>(props.snapshot.sample ? props.snapshot : null)
  const [focused, setFocused] = createSignal<string | null>(props.item ?? null)
  const [sort, setSort] = createSignal<SortKey>('cpu')

  const machine = props.snapshot.machine
  const sample = () => live()?.sample ?? null

  const arrive = (next: Live): void => {
    if (!next?.sample) return
    setLive(next)
    // A new array rather than a push, so the charts' memos see a change. Three minutes of points is
    // small enough that copying it every second is not worth avoiding.
    setHistory((current) => [...current, next.sample].slice(-HISTORY))
  }

  onMount(() => {
    void subscribe(CHANNEL, (payload) => arrive(payload as Live)).catch((error) => {
      // No banner for this: a host without the channel is a version difference, not something the reader
      // did or can fix. The pane keeps working, one second staler.
      console.warn(`[${PLUGIN_ID}] no live channel, polling instead`, error)
      setInterval(() => void api.get<Snapshot>(`${ROUTE}/snapshot`).then(arrive).catch(() => {}), POLL_MS)
    })
    onSelect((item) => setFocused(item))
    // The node half samples every second only while a pane says it is on screen.
    const watching = setInterval(() => {
      if (document.visibilityState === 'visible') void api.get(`${ROUTE}/watch`).catch(() => {})
    }, WATCH_MS)
    onCleanup(() => clearInterval(watching))
  })

  // The rail's selection scrolls the card into view rather than swapping the pane's contents: all four
  // cards are cheap, and a reader who came in for memory usually wants to glance at CPU next. The Tasks
  // card is the exception, drawn only while its rail item is selected, so the scroll waits a microtask
  // for it to mount.
  const focus = createMemo(() => {
    const target = focused()
    if (!target || !CARDS.includes(target as (typeof CARDS)[number])) return null
    queueMicrotask(() => document.getElementById(`ms-${target}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
    return target
  })

  const rows = createMemo(() => {
    const key = sort()
    return [...(live()?.processes ?? [])].sort((a, b) => {
      if (key === 'name') return a.name.localeCompare(b.name)
      // An unmeasured row sorts as zero rather than dropping out. It is still a process someone can see
      // in the other columns, and hiding it would make the table's own row count wrong.
      if (key === 'energy') return (b.energy ?? 0) - (a.energy ?? 0)
      return b[key] - a[key]
    })
  })

  // macOS only, and only once `top` has taken its second sample. Everywhere else the tab and the column
  // stay away rather than offering a sort that would order every row identically.
  const hasEnergy = createMemo(() => rows().some((row) => row.energy !== null))

  const volumes = () => live()?.volumes ?? []
  const power = () => live()?.battery ?? null

  const memoryShare = () => {
    const current = sample()
    return current ? current.memory.used / current.memory.total : 0
  }

  return (
    <div class="ms-root">
      <header class="ms-head">
        <h1>{machine.chip ?? machine.hostname}</h1>
        <span class="ms-sub">
          {[
            // Spelled out. "8P + 4E" is only obvious to someone who already knows what it means, and the
            // per-core bars below are what actually show the work moving between the two kinds.
            machine.performanceCores && machine.efficiencyCores
              ? `${machine.cores} cores (${machine.performanceCores} performance, ${machine.efficiencyCores} efficiency)`
              : `${machine.cores} cores`,
            `${bytes(machine.memory)} RAM`,
            `${machine.platform} ${machine.release}`,
          ].join(' · ')}
        </span>
      </header>

      <div class="ms-cards">
        {/* CPU */}
        <section class="ui-card ms-card" id="ms-cpu" data-focused={String(focus() === 'cpu')}>
          <div class="ms-card-head">
            <h2 class="ms-card-title">CPU</h2>
            <span class="ms-detail">
              load {decimal(sample()?.cpu.load[0])} · {decimal(sample()?.cpu.load[1])} · {decimal(sample()?.cpu.load[2])}
            </span>
          </div>
          <div class="ms-value" data-tone={sample() ? tone(sample()!.cpu.total) : undefined}>{percent(sample()?.cpu.total)}</div>
          <Chart
            height={104}
            range={[0, 1]}
            format={(value) => percent(value)}
            series={[
              { label: 'User', token: '--viz-series-1', fill: true },
              { label: 'System', token: '--viz-series-2' },
            ]}
            data={() => align(history(), (s) => s.cpu.user, (s) => s.cpu.sys)}
          />
          <div class="ms-legend">
            <span class="ms-legend-item">
              <span class="ms-swatch" style={{ background: 'var(--viz-series-1)' }} />
              User <span class="ms-mono">{percent(sample()?.cpu.user)}</span>
            </span>
            <span class="ms-legend-item">
              <span class="ms-swatch" style={{ background: 'var(--viz-series-2)' }} />
              System <span class="ms-mono">{percent(sample()?.cpu.sys)}</span>
            </span>
          </div>
          <div class="ms-cores" title="One bar per logical core">
            <Index each={sample()?.cpu.cores ?? []}>
              {(load) => <span class="ms-core" style={{ '--core-load': String(load()) }} />}
            </Index>
          </div>
        </section>

        {/* Memory */}
        <section class="ui-card ms-card" id="ms-memory" data-focused={String(focus() === 'memory')}>
          <div class="ms-card-head">
            <h2 class="ms-card-title">Memory</h2>
            <span class="ms-detail">{bytes(sample()?.memory.available)} available</span>
          </div>
          <div class="ms-value" data-tone={tone(memoryShare())}>{percent(memoryShare())}</div>
          <div class="ms-detail">
            {bytes(sample()?.memory.used)} of {bytes(machine.memory)} in use
          </div>
          <Chart
            height={104}
            range={[0, 1]}
            format={(value) => percent(value)}
            series={[{ label: 'Used', token: '--viz-series-3', fill: true }]}
            data={() => align(history(), (s) => s.memory.used / s.memory.total)}
          />
          <Show when={sample()?.memory.swapTotal}>
            <div class="ms-detail">
              Swap {bytes(sample()?.memory.swapUsed)} of {bytes(sample()?.memory.swapTotal)}
            </div>
          </Show>
        </section>

        {/* Network */}
        <section class="ui-card ms-card" id="ms-network" data-focused={String(focus() === 'network')}>
          <div class="ms-card-head">
            <h2 class="ms-card-title">Network</h2>
            <span class="ms-detail">{live()?.iface ?? 'no default route'}</span>
          </div>
          <div class="ms-value">
            ↑ {rate(sample()?.net.up)} <span class="ms-detail">·</span> ↓ {rate(sample()?.net.down)}
          </div>
          <Chart
            height={104}
            format={(value) => bytes(value)}
            series={[
              { label: 'Up', token: '--viz-series-2' },
              { label: 'Down', token: '--viz-series-1' },
            ]}
            data={() => align(history(), (s) => s.net.up, (s) => s.net.down)}
          />
          <div class="ms-legend">
            <span class="ms-legend-item">
              <span class="ms-swatch" style={{ background: 'var(--viz-series-2)' }} />
              Up, peak <span class="ms-mono">{rate(Math.max(0, ...history().map((s) => s.net.up)))}</span>
            </span>
            <span class="ms-legend-item">
              <span class="ms-swatch" style={{ background: 'var(--viz-series-1)' }} />
              Down, peak <span class="ms-mono">{rate(Math.max(0, ...history().map((s) => s.net.down)))}</span>
            </span>
          </div>
          <div class="ms-detail">
            Address <span class="ms-mono">{live()?.address ?? '—'}</span>
          </div>
        </section>

        {/* Disk */}
        <section class="ui-card ms-card" id="ms-disk" data-focused={String(focus() === 'disk')}>
          <div class="ms-card-head">
            <h2 class="ms-card-title">Disk</h2>
            <span class="ms-detail">{volumes().length === 1 ? '1 volume' : `${volumes().length} volumes`}</span>
          </div>
          <div class="ms-value">
            R {rate(sample()?.disk.read)} <span class="ms-detail">·</span> W {rate(sample()?.disk.write)}
          </div>
          <Chart
            height={104}
            format={(value) => bytes(value)}
            series={[
              { label: 'Read', token: '--viz-series-2' },
              { label: 'Write', token: '--viz-series-1' },
            ]}
            data={() => align(history(), (s) => s.disk.read, (s) => s.disk.write)}
          />
          <div class="ms-legend">
            <span class="ms-legend-item">
              <span class="ms-swatch" style={{ background: 'var(--viz-series-2)' }} />
              Read, peak <span class="ms-mono">{rate(Math.max(0, ...history().map((s) => s.disk.read)))}</span>
            </span>
            <span class="ms-legend-item">
              <span class="ms-swatch" style={{ background: 'var(--viz-series-1)' }} />
              Write, peak <span class="ms-mono">{rate(Math.max(0, ...history().map((s) => s.disk.write)))}</span>
            </span>
          </div>
          <div class="ms-volumes">
            <Index each={volumes()}>
              {(volume) => (
                <div class="ms-volume">
                  <span class="ms-volume-name" title={volume().type}>{volume().mount}</span>
                  <span class="ui-meter" data-tone={volumeTone(volume().used / volume().size)}>
                    <span class="ui-meter-fill" style={{ '--meter-value': String(volume().used / volume().size) }} />
                  </span>
                  <span class="ms-mono ms-volume-free">{bytes(volume().available)} free</span>
                </div>
              )}
            </Index>
          </div>
        </section>

        {/* GPU, only where there is a reader for it. A card showing 0% would be a lie about a number
            nobody measured. */}
        <Show when={sample()?.gpu}>
          <section class="ui-card ms-card" id="ms-gpu" data-focused={String(focus() === 'gpu')}>
            <div class="ms-card-head">
              <h2 class="ms-card-title">GPU</h2>
              <span class="ms-detail">{bytes(sample()?.gpu?.memory)} in use</span>
            </div>
            <div class="ms-value">{percent(sample()?.gpu?.util)}</div>
            <Chart
              height={104}
              range={[0, 1]}
              format={(value) => percent(value)}
              series={[{ label: 'GPU', token: '--viz-series-1', fill: true }]}
              data={() => align(history(), (s) => s.gpu?.util ?? 0)}
            />
          </section>
        </Show>

        {/* Battery, on the machines that have one. No chart: three minutes of history is the whole
            window here, and a battery does not move far enough in three minutes to draw. */}
        <Show when={power()}>
          {(cell) => (
            <section class="ui-card ms-card" id="ms-battery" data-focused={String(focus() === 'battery')}>
              <div class="ms-card-head">
                <h2 class="ms-card-title">Battery</h2>
                <span class="ms-detail">{chargeStatus(cell())}</span>
              </div>
              <div class="ms-value" data-tone={chargeTone(cell())}>{percent(cell().charge)}</div>
              <span class="ui-meter">
                <span class="ui-meter-fill" style={{ '--meter-value': String(cell().charge) }} />
              </span>
              <span class="ms-detail">
                {[
                  cell().health === null ? null : `${percent(cell().health)} health`,
                  cell().cycles === null ? null : `${cell().cycles} cycles`,
                ].filter(Boolean).join(' · ') || 'No health figure reported'}
              </span>
            </section>
          )}
        </Show>
      </div>

      {/* Tasks, only while the rail has it selected, and only where the node half can trace processes to them. */}
      <Show when={focus() === 'tasks' && live()?.tasks}>
        {(tasks) => <Tasks tasks={tasks()} orphans={live()?.orphans ?? []} />}
      </Show>

      {/* Processes */}
      <section class="ui-card ms-card ms-processes">
        <div class="ms-process-head">
          <h2 class="ms-card-title">Processes</h2>
          <span class="ms-sort">
            <For each={[['cpu', 'CPU'], ['memory', 'Memory'], ...(hasEnergy() ? [['energy', 'Energy']] : []), ['name', 'Name']] as [SortKey, string][]}>
              {([key, label]) => (
                <button
                  class="ui-btn"
                  data-variant={sort() === key ? 'solid' : 'ghost'}
                  data-size="xs"
                  type="button"
                  onClick={() => setSort(key)}
                >
                  {label}
                </button>
              )}
            </For>
          </span>
          <span class="ms-count">
            {rows().length} of {live()?.processCount ?? 0} processes
          </span>
        </div>
        <div class="ui-table-scroll" data-scroll>
          <table class="ui-table" data-size="sm">
            <thead>
              <tr>
                <th>Application</th>
                <th class="ms-right">CPU</th>
                <th class="ms-right">Memory</th>
                <Show when={hasEnergy()}>
                  <th class="ms-right">Energy</th>
                </Show>
              </tr>
            </thead>
            <tbody>
              {/* `Index`, not `For`. These rows are rebuilt every second, and a keyed list would remount
                  each one, which throws away the reader's text selection mid-copy. */}
              <Index each={rows()}>
                {(row) => (
                  <tr>
                    <td>
                      {row().name}
                      <Show when={row().count > 1}>
                        <span class="ms-instances">×{row().count}</span>
                      </Show>
                    </td>
                    <td class="ms-right ms-mono">{percent(row().cpu / 100, 1)}</td>
                    <td class="ms-right ms-mono">{bytes(row().memory)}</td>
                    <Show when={hasEnergy()}>
                      {/* One decimal, because the second one is noise on a number that is a weighted
                          blend to begin with. A dash where this process was not measured. */}
                      <td class="ms-right ms-mono">{decimal(row().energy, 1)}</td>
                    </Show>
                  </tr>
                )}
              </Index>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
