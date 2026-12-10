// Which mounted filesystems are worth showing, and how full they actually are.
//
// Two things make this less obvious than it sounds, and both are why it is a tested function rather than
// three lines in the sampler:
//
//   1. **APFS volumes share free space.** Every volume in a container reports the container's `available`
//      against its own `used`, so a Mac's read-only system volume claims 13% full while the data volume
//      beside it claims 92%. Neither is the number anyone means. `size - available` is.
//   2. **macOS mounts eight of them.** `/System/Volumes/Preboot`, `xarts`, `iSCPreboot`, `Hardware`,
//      `Update`, `VM` — none of which a person put there or can act on. They are filtered out, and what
//      is left is the volumes someone would recognise in Finder.
import type { Volume } from '../wire.ts'

export type RawFs = {
  fs: string
  type: string
  mount: string
  size: number
  available: number
}

/** Smaller than this and it is a boot or recovery partition rather than somewhere files live. */
const MIN_SIZE = 1024 ** 3

export function volumes(list: readonly RawFs[]): Volume[] {
  const kept: Volume[] = []
  const seen = new Set<string>()
  for (const entry of list) {
    if (!entry.mount || entry.size < MIN_SIZE) continue
    // The root volume always shows; anything else under `/System/` is the operating system's own
    // plumbing. A user volume mounted at `/Volumes/...` or a home-directory mount is kept.
    if (entry.mount !== '/' && entry.mount.startsWith('/System/')) continue
    // One row per container, not per volume. Volumes sharing a size and a free figure are the same
    // physical space seen twice, and the first one wins because `/` is listed before its siblings.
    const container = `${entry.size}:${entry.available}`
    if (seen.has(container)) continue
    seen.add(container)
    kept.push({
      mount: entry.mount,
      type: entry.type,
      size: entry.size,
      used: Math.max(0, entry.size - entry.available),
      available: entry.available,
    })
  }
  return kept.sort((a, b) => b.size - a.size)
}
