import { describe, expect, it } from 'vitest'
import { volumes, type RawFs } from './disk.ts'

const GB = 1024 ** 3

// Real `fsSize()` output from a Mac, trimmed. Two things are going on in it and both are traps: nine
// mounts for one physical disk, and every APFS volume reporting the container's free space against its
// own used, so the system volume claims 13% while the data volume claims 92%.
const MAC: RawFs[] = [
  { fs: '/dev/disk3s1s1', type: 'APFS', mount: '/', size: 994 * GB, available: 80 * GB },
  { fs: '/dev/disk3s6', type: 'APFS', mount: '/System/Volumes/VM', size: 994 * GB, available: 80 * GB },
  { fs: '/dev/disk3s2', type: 'APFS', mount: '/System/Volumes/Preboot', size: 994 * GB, available: 80 * GB },
  { fs: '/dev/disk1s2', type: 'HFS', mount: '/System/Volumes/xarts', size: 500 * 1024 * 1024, available: 480 * 1024 * 1024 },
  { fs: '/dev/disk3s5', type: 'APFS', mount: '/System/Volumes/Data', size: 994 * GB, available: 80 * GB },
  { fs: 'OrbStack:/OrbStack', type: 'NFS', mount: '/Users/someone/OrbStack', size: 133 * GB, available: 76 * GB },
]

describe('volumes', () => {
  it('reports one row per container, not one per volume', () => {
    const rows = volumes(MAC)
    expect(rows.map((row) => row.mount)).toEqual(['/', '/Users/someone/OrbStack'])
  })

  it('computes used from what is available, not from what a volume claims', () => {
    // The whole reason this is a function. `/` says it uses 13% of the container and `/System/Volumes/Data`
    // says 92%; the honest answer is the container's, which is `size - available`.
    const root = volumes(MAC)[0]!
    expect(root.used).toBe(914 * GB)
    expect(root.used / root.size).toBeCloseTo(0.92, 2)
  })

  it('drops the operating system plumbing and anything too small to hold files', () => {
    const mounts = volumes(MAC).map((row) => row.mount)
    expect(mounts.some((mount) => mount.startsWith('/System/'))).toBe(false)
    expect(mounts).not.toContain('/System/Volumes/xarts')
  })

  it('keeps the largest first and survives an empty list', () => {
    expect(volumes(MAC).map((row) => row.size)).toEqual([994 * GB, 133 * GB])
    expect(volumes([])).toEqual([])
  })

  it('keeps a volume a person mounted themselves', () => {
    const external = [...MAC, { fs: '/dev/disk9s1', type: 'ExFAT', mount: '/Volumes/Backup', size: 2000 * GB, available: 500 * GB }]
    expect(volumes(external).map((row) => row.mount)).toContain('/Volumes/Backup')
  })
})
