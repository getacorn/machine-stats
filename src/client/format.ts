// Display formatting. Kept in one place because a number that reads `0.42` in one card and `42%` in the
// next is how a chart ends up drawn at a hundred times its proper height.

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const

export function bytes(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return '—'
  let scaled = value
  let unit = 0
  while (scaled >= 1024 && unit < UNITS.length - 1) {
    scaled /= 1024
    unit += 1
  }
  return `${scaled >= 10 || unit === 0 ? Math.round(scaled) : scaled.toFixed(1)} ${UNITS[unit]}`
}

export const rate = (value: number | null | undefined): string =>
  value === null || value === undefined || !Number.isFinite(value) ? '—' : `${bytes(value)}/s`

export const percent = (value: number | null | undefined, digits = 0): string =>
  value === null || value === undefined || !Number.isFinite(value) ? '—' : `${(value * 100).toFixed(digits)}%`

export const decimal = (value: number | null | undefined, digits = 2): string =>
  value === null || value === undefined || !Number.isFinite(value) ? '—' : value.toFixed(digits)

/** Three steps, because the host's own badge vocabulary has three and a fourth would be a colour nobody
 *  can name. */
export const tone = (fraction: number): 'ok' | 'warn' | 'bad' =>
  fraction >= 0.9 ? 'bad' : fraction >= 0.75 ? 'warn' : 'ok'

/** A token's resolved value, read off `:root` where the appearance push wrote it. uPlot takes colours as
 *  JS options rather than from CSS, so they have to be read rather than referenced. */
export const token = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888'

/** Minutes as a person says them: "2h 14m", "40m". Nothing smaller than a minute, because a battery
 *  estimate that counted seconds would be claiming a precision it does not have. */
export const duration = (minutes: number | null | undefined): string => {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes < 0) return '—'
  const whole = Math.round(minutes)
  const hours = Math.floor(whole / 60)
  return hours ? `${hours}h ${whole % 60}m` : `${whole}m`
}
