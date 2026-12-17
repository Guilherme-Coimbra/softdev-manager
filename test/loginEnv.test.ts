import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  captureLoginEnvironment,
  loginEnvironment,
  mergeLoginEnv,
  parseEnvDump,
  resolveExecutable,
} from '../src/core/loginEnv'

afterEach(() => {
  delete process.env.SOFTDEV_LOGIN_ENV
})

describe('login environment', () => {
  it('parses NUL-separated entries and keeps multiline values', () => {
    expect(parseEnvDump('A=one\nline\0B=2\0invalid\0=empty-key\0C=\0')).toEqual({
      A: 'one\nline',
      B: '2',
      C: '',
    })
  })

  it('drops profile output before the marker', () => {
    const output = 'welcome to the shell\n__SOFTDEV_LOGIN_ENV__PATH=/login/bin\0HOME=/home/me\0'
    expect(captureLoginEnvironment(() => output)).toEqual({
      PATH: '/login/bin',
      HOME: '/home/me',
    })
  })

  it('returns no login environment when disabled', () => {
    process.env.SOFTDEV_LOGIN_ENV = 'off'
    expect(loginEnvironment()).toEqual({})
  })

  it('uses the login environment as the base but keeps explicit process variables', () => {
    expect(
      mergeLoginEnv(
        { PATH: '/minimal', FOO: 'base', XDG_DATA_HOME: '/test' },
        { PATH: '/login/bin:/usr/bin', FOO: 'login', NEW: 'login' },
      ),
    ).toEqual({
      PATH: '/login/bin:/usr/bin',
      FOO: 'base',
      XDG_DATA_HOME: '/test',
      NEW: 'login',
    })
  })

  it('resolves a bare command through the given PATH, not the current one', () => {
    process.env.SOFTDEV_LOGIN_ENV = 'off'
    const dir = mkdtempSync(join(tmpdir(), 'sdm-login-env-'))
    try {
      const command = join(dir, 'claude')
      writeFileSync(command, '#!/bin/sh\n')
      chmodSync(command, 0o755)
      expect(resolveExecutable('claude', { PATH: dir })).toBe(command)
      expect(resolveExecutable('/absolute/claude', { PATH: dir })).toBe('/absolute/claude')
      expect(resolveExecutable('missing', { PATH: dir })).toBe('missing')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
