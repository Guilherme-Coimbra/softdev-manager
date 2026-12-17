import { describe, expect, it } from 'vitest'
import { guessWslDistro, isWsl } from '../src/core/platform'
import { readSystemStatus } from '../src/core/systemStatus'

const GB = 1024 ** 3

describe('platform', () => {
  it('PL1 detects WSL from the environment or from the kernel, since a service has no WSL variables', () => {
    expect(isWsl({ WSL_DISTRO_NAME: 'Ubuntu-24.04' }, '')).toBe(true)
    expect(isWsl({}, 'Linux version 6.18.58.1-microsoft-standard-WSL2')).toBe(true)
    expect(isWsl({}, 'Linux version 6.8.0-generic (buildd@lcy02)')).toBe(false)
  })

  it('PL2 finds the distribution without WSL_DISTRO_NAME', () => {
    const osRelease = 'NAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\n'
    expect(guessWslDistro(['docker-desktop', 'Ubuntu-24.04'], {}, osRelease)).toBe('Ubuntu-24.04')
    expect(guessWslDistro(['Debian', 'Ubuntu-22.04', 'Ubuntu-24.04'], {}, osRelease)).toBe('Ubuntu-24.04')
    expect(guessWslDistro(['Debian', 'Ubuntu-22.04'], {}, osRelease)).toBe('Ubuntu-22.04')
    expect(guessWslDistro(['Debian', 'Fedora'], {}, osRelease)).toBeUndefined()
    expect(guessWslDistro(['A', 'B'], { WSL_DISTRO_NAME: 'B' }, '')).toBe('B')
  })

  it('PL3 the status bar still names the distribution and its reclaimable space under a service', async () => {
    const registry = [
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{a}',
      '    DistributionName    REG_SZ    docker-desktop',
      '    BasePath    REG_SZ    \\\\?\\C:\\D',
      '    VhdFileName    REG_SZ    ext4.vhdx',
      '',
      'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{b}',
      '    DistributionName    REG_SZ    Ubuntu-24.04',
      '    BasePath    REG_SZ    C:\\U',
      '    VhdFileName    REG_SZ    ext4.vhdx',
    ].join('\r\n')
    const status = await readSystemStatus({
      env: {},
      version: 'Linux version 6.18-microsoft-standard-WSL2',
      mounts: 'C:\\134 /mnt/c 9p rw 0 0',
      osRelease: 'ID=ubuntu\nVERSION_ID="24.04"\n',
      registry,
      fileSize: async (path) => (path.includes('/U/') ? 286 * GB : 0.1 * GB),
      statfsImpl: async () => ({ blocks: 1000 * GB / 4096, bavail: 800 * GB / 4096, bfree: 800 * GB / 4096, bsize: 4096 }),
      memory: { total: 16 * GB, free: 8 * GB },
    })
    expect(status.host).toEqual({ kind: 'wsl', name: 'Ubuntu-24.04' })
    expect(Math.round((status.reclaimableBytes ?? 0) / GB)).toBe(86)
  })
})
