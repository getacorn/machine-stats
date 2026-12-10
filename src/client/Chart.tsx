// A uPlot chart, wrapped for Solid.
//
// uPlot rather than a hand-rolled SVG because it brings the parts that are tedious and easy to get
// subtly wrong: a time axis, a value axis, a cursor that reads off the series under the pointer, and
// redraws that stay cheap when a new point arrives every second. It is 45 kB and has no dependencies.
//
// The integration rule is: Solid owns the element, uPlot owns everything inside it. No reactive
// primitive reaches into the canvas — updates go through `setData`, which is uPlot's own fast path.
import { createEffect, onCleanup, onMount } from 'solid-js'
import uPlot from 'uplot'
import { onAppearance } from './bridge.ts'
import { token } from './format.ts'

export type ChartSeries = {
  label: string
  /** A host appearance token, resolved at build time of the chart rather than referenced in CSS: uPlot
   *  takes colours as JS options. */
  token: string
  /** Fill under the line. Off for anything stacked or paired, where two fills would hide each other. */
  fill?: boolean
}

export type ChartProps = {
  series: ChartSeries[]
  /** X values in seconds, then one array of Y values per series. */
  data: () => uPlot.AlignedData
  height: number
  /** Fixed y range, for a chart whose scale is meaningful — CPU is 0 to 1 whatever the readings are. */
  range?: [number, number]
  /** Y axis tick labels. */
  format: (value: number) => string
}

export default function Chart(props: ChartProps) {
  let host!: HTMLDivElement
  let chart: uPlot | null = null

  const options = (width: number): uPlot.Options => ({
    width,
    height: props.height,
    padding: [8, 0, 0, 0],
    // No drag-to-zoom and no y cursor: this is a readout, and a chart that can be left zoomed into an
    // empty range is a chart that looks broken.
    cursor: { drag: { x: false, y: false }, y: false },
    legend: { show: false },
    scales: { x: { time: true }, y: props.range ? { range: props.range } : {} },
    axes: [
      { stroke: token('--text-faint'), grid: { show: false }, ticks: { show: false }, font: '10px var(--font-mono)' },
      {
        stroke: token('--text-faint'),
        grid: { stroke: token('--border'), width: 1 },
        ticks: { show: false },
        font: '10px var(--font-mono)',
        size: 44,
        values: (_self, ticks) => ticks.map((tick) => props.format(tick)),
      },
    ],
    series: [
      {},
      ...props.series.map((series) => {
        const stroke = token(series.token)
        return {
          label: series.label,
          stroke,
          width: 1.5,
          // uPlot takes a fill as its own colour, so the transparency has to be baked in rather than
          // left to CSS.
          ...(series.fill ? { fill: `${stroke}22` } : {}),
          points: { show: false },
        }
      }),
    ],
  })

  const build = (): void => {
    chart?.destroy()
    chart = new uPlot(options(host.clientWidth || 320), props.data(), host)
  }

  onMount(() => {
    build()
    // The frame is a pane and panes get resized. uPlot needs an explicit width, so the element's own
    // width is what feeds it.
    const observer = new ResizeObserver(() => chart?.setSize({ width: host.clientWidth || 320, height: props.height }))
    observer.observe(host)
    // A theme switch changes every colour, and uPlot bakes its colours in at construction, so the chart
    // is rebuilt rather than restyled. Rare enough that rebuilding is the cheap answer.
    onAppearance(() => build())
    onCleanup(() => {
      observer.disconnect()
      chart?.destroy()
      chart = null
    })
  })

  createEffect(() => {
    const data = props.data()
    chart?.setData(data)
  })

  return <div class="ms-chart" ref={host} />
}
