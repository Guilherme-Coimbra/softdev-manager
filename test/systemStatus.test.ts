import { describe, expect, it } from 'vitest'
import { DISK_LOW_BYTES, DISK_WARN_BYTES, parseLxss, readSystemStatus, windowsDrives } from '../src/core/systemStatus'

const GB = 1024 ** 3
const mounts = [
  'C:\\134 /mnt/c 9p rw 0 0',
  'D:\\134 /mnt/d drvfs rw 0 0',
  '/dev/sdd / ext4 rw 0 0',
  'tmpfs /mnt/wsl tmpfs rw 0 0',
].join('\n')

const registry = [
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss',
  '    DefaultDistribution    REG_SZ    {f5b0}',
  '',
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{0f76}',
  '    DistributionName    REG_SZ    docker-desktop',
  '    BasePath    REG_SZ    \\\\?\\C:\\Users\\me\\AppData\\Local\\Docker\\wsl\\main',
  '    VhdFileName    REG_SZ    ext4.vhdx',
  '',
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{f5b0}',
  '    DistributionName    REG_SZ    Ubuntu-24.04',
  '    BasePath    REG_SZ    C:\\Users\\me\\AppData\\Local\\wsl\\{f5b0}',
  '    VhdFileName    REG_SZ    ext4.vhdx',
  '',
].join('\r\n')

const stat = (bytes: Record<string, { total: number; free: number; used?: number }>) => async (path: string) => {
  const v = bytes[path] ?? bytes['*']
  return { blocks: v.total / 4096, bavail: v.free / 4096, bfree: v.free / 4096, bsize: 4096 }
}

describe('system status', () => {
  it('SS1 finds the Windows drives WSL mounts and ignores the rest', () => {
    expect(windowsDrives(mounts)).toEqual([
      { letter: 'C', path: '/mnt/c' },
      { letter: 'D', path: '/mnt/d' },
    ])
  })

  it('SS2 reads the WSL disk files from the registry, with and without the \\\\?\\ prefix', () => {
    expect(parseLxss(registry)).toEqual([
      { name: 'docker-desktop', file: '/mnt/c/Users/me/AppData/Local/Docker/wsl/main/ext4.vhdx' },
      { name: 'Ubuntu-24.04', file: '/mnt/c/Users/me/AppData/Local/wsl/{f5b0}/ext4.vhdx' },
    ])
    expect(parseLxss('')).toEqual([])
  })

  it('SS3 under WSL reports the Windows drives, the Linux disk, the disk files and what compaction could reclaim', async () => {
    const status = await readSystemStatus({
      env: { WSL_DISTRO_NAME: 'Ubuntu-24.04' },
      mounts,
      registry,
      fileSize: async (path) => (path.includes('Docker') ? 0.1 * GB : 286 * GB),
      statfsImpl: stat({
        '/mnt/c': { total: 476 * GB, free: 2.6 * GB },
        '/mnt/d': { total: 500 * GB, free: 200 * GB },
        '/': { total: 1007 * GB, free: 820 * GB },
      }),
      memory: { total: 16 * GB, free: 8 * GB },
    })
    expect(status.host).toEqual({ kind: 'wsl', name: 'Ubuntu-24.04' })
    expect(status.volumes.map((volume) => [volume.label, volume.level])).toEqual([['C:', 'low'], ['D:', 'ok']])
    expect(status.volumes[0].usedBytes).toBeCloseTo(473.4 * GB, -6)
    expect(status.linux).toMatchObject({ totalBytes: 1007 * GB })
    expect(Math.round((status.linux?.usedBytes ?? 0) / GB)).toBe(187)
    expect(status.wslFiles).toEqual([
      { name: 'docker-desktop', current: false, sizeBytes: 0.1 * GB },
      { name: 'Ubuntu-24.04', current: true, sizeBytes: 286 * GB },
    ])
    expect(Math.round((status.reclaimableBytes ?? 0) / GB)).toBe(99)
    expect(status.memory.level).toBe('ok')
  })

  it('SS4 off WSL reports the home volume; thresholds and memory levels apply', async () => {
    const status = await readSystemStatus({
      env: {},
      version: 'Linux version 6.1',
      home: '/home/x',
      statfsImpl: stat({ '*': { total: 100 * GB, free: DISK_WARN_BYTES - 1 } }),
      memory: { total: 16 * GB, free: 0.5 * GB },
    })
    expect(status.host.kind).toBe('linux')
    expect(status.volumes).toHaveLength(1)
    expect(status.volumes[0].level).toBe('warn')
    expect(status.linux).toBeUndefined()
    expect(DISK_LOW_BYTES).toBeLessThan(DISK_WARN_BYTES)
    expect(status.memory.level).toBe('low')
  })
})
