import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ cpu: vi.fn(), mem: vi.fn() }))

vi.mock('systeminformation', () => ({ default: { cpu: mocks.cpu, mem: mocks.mem } }))

const { readMachine, sampleDelay } = await import('./sampler.ts')

beforeEach(() => {
  mocks.cpu.mockReset()
  mocks.mem.mockReset()
})

it('finishes the CPU read before starting the memory read', async () => {
  let finishCpu: (value: {
    manufacturer: string
    brand: string
    cores: number
    performanceCores: number
    efficiencyCores: number
  }) => void = () => {}
  mocks.cpu.mockImplementation(() => new Promise((resolve) => { finishCpu = resolve }))
  mocks.mem.mockResolvedValue({ total: 32 })

  const reading = readMachine()
  await vi.waitFor(() => expect(mocks.cpu).toHaveBeenCalledOnce())
  expect(mocks.mem).not.toHaveBeenCalled()

  finishCpu({ manufacturer: 'Apple', brand: 'M2 Pro', cores: 12, performanceCores: 8, efficiencyCores: 4 })
  await expect(reading).resolves.toMatchObject({ chip: 'Apple M2 Pro', memory: 32 })
  expect(mocks.mem).toHaveBeenCalledOnce()
})

it('samples every second while a pane is watching, and every ten seconds once it stops', () => {
  expect(sampleDelay(5_000, 4_999)).toBe(1_000)
  expect(sampleDelay(5_000, 5_000)).toBe(10_000)
})
