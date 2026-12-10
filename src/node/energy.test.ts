import { describe, expect, it } from 'vitest'
import { createParser } from './energy.ts'

// Real `top -l 0 -s 5 -stats pid,power` output, trimmed to three processes a frame. The header block is
// kept because the parser has to walk past it to find the rows.
const frame = (stamp: string, rows: string): string =>
  [
    'Processes: 781 total, 5 running, 776 sleeping, 6124 threads ',
    stamp,
    'Load Avg: 10.64, 10.20, 12.15 ',
    'CPU usage: 23.11% user, 15.55% sys, 61.33% idle ',
    'PhysMem: 31G used (4955M wired, 15G compressor), 116M unused.',
    '',
    'PID    POWER',
    rows,
  ].join('\n') + '\n'

const first = frame('2026/08/26 15:33:26', ['1082   0.0  ', '34372  0.0  ', '407    0.0  '].join('\n'))
const second = frame('2026/08/26 15:33:31', ['1082   95.2 ', '34372  83.7 ', '407    21.6 '].join('\n'))
const third = frame('2026/08/26 15:33:36', ['1082   104.9', '34372  88.9 ', '407    26.9 '].join('\n'))

describe('createParser', () => {
  it('drops the first frame, which is all zeroes', () => {
    // `power` is a rate, and the first sample has no earlier one to difference against. Drawn as-is it
    // is a table claiming every application on the machine uses no energy.
    const parse = createParser()
    expect(parse(first)).toBeNull()
    expect(parse(second)).toBeNull()
    // The second frame only closes when the third one starts, which is how top delimits them.
    expect(parse(third)).toEqual(new Map([[1082, 95.2], [34372, 83.7], [407, 21.6]]))
  })

  it('reassembles a frame split across chunks', () => {
    // A pipe hands over whatever it has, which is regularly half a line.
    const parse = createParser()
    const whole = first + second + third
    const cuts = [whole.slice(0, 137), whole.slice(137, 400), whole.slice(400)]
    const frames = cuts.map(parse).filter(Boolean)
    expect(frames.at(-1)).toEqual(new Map([[1082, 95.2], [34372, 83.7], [407, 21.6]]))
  })

  it('keeps the newest frame when several arrive at once', () => {
    const parse = createParser()
    parse(first)
    expect(parse(second + third + frame('2026/08/26 15:33:41', '1082   50.0 '))).toEqual(
      new Map([[1082, 104.9], [34372, 88.9], [407, 26.9]]),
    )
  })

  it('ignores the header block rather than reading numbers out of it', () => {
    // "Processes: 781 total" and "Load Avg" are full of digits, and a looser parser reads them as pids.
    const parse = createParser()
    parse(first)
    parse(second)
    const rows = parse(third)
    expect([...(rows?.keys() ?? [])].sort((a, b) => a - b)).toEqual([407, 1082, 34372])
  })
})
