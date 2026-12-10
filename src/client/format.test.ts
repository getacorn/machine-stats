import { describe, expect, it } from 'vitest'
import { bytes, decimal, duration, percent, rate, tone } from './format.ts'

describe('bytes', () => {
  it('scales in binary units and keeps one decimal where it matters', () => {
    expect(bytes(512)).toBe('512 B')
    expect(bytes(1024)).toBe('1.0 KB')
    expect(bytes(1536)).toBe('1.5 KB')
    // Past ten, a decimal is noise on a number that changes every second.
    expect(bytes(11 * 1024)).toBe('11 KB')
    expect(bytes(34_359_738_368)).toBe('32 GB')
  })

  it('says nothing rather than zero when there is nothing to say', () => {
    // A dash reads as "not measured". A zero reads as "measured, and it is zero", which is a different
    // and sometimes wrong claim.
    expect(bytes(null)).toBe('—')
    expect(bytes(undefined)).toBe('—')
    expect(bytes(Number.NaN)).toBe('—')
    expect(bytes(-1)).toBe('—')
  })
})

describe('percent', () => {
  it('takes a fraction, never a percentage', () => {
    expect(percent(0.42)).toBe('42%')
    expect(percent(1)).toBe('100%')
    expect(percent(0.421, 1)).toBe('42.1%')
    expect(percent(null)).toBe('—')
  })
})

describe('rate and decimal', () => {
  it('formats per-second and load figures', () => {
    expect(rate(2048)).toBe('2.0 KB/s')
    expect(rate(null)).toBe('—')
    expect(decimal(6.912)).toBe('6.91')
    expect(decimal(undefined)).toBe('—')
  })
})

describe('tone', () => {
  it('has three steps, matching the host badge vocabulary', () => {
    expect(tone(0.5)).toBe('ok')
    expect(tone(0.75)).toBe('warn')
    expect(tone(0.9)).toBe('bad')
    expect(tone(1)).toBe('bad')
  })
})

describe('duration', () => {
  it('says hours and minutes the way a person does', () => {
    expect(duration(134)).toBe('2h 14m')
    expect(duration(40)).toBe('40m')
    expect(duration(60)).toBe('1h 0m')
  })

  it('says nothing when there is nothing to say', () => {
    expect(duration(null)).toBe('—')
    expect(duration(-1)).toBe('—')
  })
})
