import { afterEach, expect, it, vi } from 'vitest'

// Stubbed because the two routes are being tested for what they do while the real thing is still
// running, and the real thing spawns subprocesses. `readMachine` is held open by hand so the boot
// window is a state the test can stand in rather than a second it has to race.
const machine = { hostname: 'nell', platform: 'darwin', release: '15.0', arch: 'arm64', chip: null, cores: 8, performanceCores: null, efficiencyCores: null, memory: 16 }

let release: (value: typeof machine) => void
let reject: (error: Error) => void

vi.mock('./sampler.ts', () => ({
  readMachine: vi.fn(() => new Promise((resolve, no) => {
    release = resolve
    reject = no
  })),
  createSampler: vi.fn(() => ({
    machine,
    period: 1_000,
    live: () => null,
    history: () => [],
    onSample: () => {},
    watch: () => {},
    stop: () => {},
  })),
}))

const { default: plugin, handle } = await import('./index.ts')

const start = (): void => plugin.init({ routes: { fetch: () => {} }, events: { send: () => {} } })
const get = (path: string): Promise<Response> => handle(new Request(`http://node${path}`))

afterEach(() => {
  plugin.dispose()
  vi.restoreAllMocks()
})

it('answers the rail before the machine has been read', async () => {
  start()
  // The bug this file exists for. A 404 here reads as "unavailable" under the source, and the rail
  // re-fetches on its declared 30-second cadence, so one refusal in the second `readMachine` takes
  // sits there for half a minute.
  const response = await get('/rail')
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id: 'cpu', fields: ['—'] })]) })
})

it('holds a snapshot open until the machine has been read', async () => {
  start()
  const pending = get('/snapshot')
  release(machine)
  const response = await pending
  // The other half. The frame reads this once on mount and treats any failure as permanent, so a pane
  // opened during boot used to draw "could not start" and stay that way.
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ machine, period: 1_000 })
})

it('says a snapshot is unavailable when the machine cannot be read', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  start()
  const pending = get('/snapshot')
  reject(new Error('no'))
  expect((await pending).status).toBe(503)
})

it('refuses a kill that does not name a pid and a process', async () => {
  start()
  const post = (body: unknown) => handle(new Request('http://node/kill', { method: 'POST', body: JSON.stringify(body) }))
  // The body comes from the frame, so the pid 1 and a missing name both stop here, before any signal.
  expect((await post({ pid: 1, name: 'launchd' })).status).toBe(400)
  expect((await post({ pid: 500 })).status).toBe(400)
  expect((await post('not json')).status).toBe(400)
})
