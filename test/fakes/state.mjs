// The fake world is one JSON file shared by the test, the fake gh and the fake
// claude processes. Writes are atomic (tmp + rename) and every read-modify-write
// holds a lock directory, so concurrent sessions cannot lose or tear an update.
import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs'

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

export function lock(path) {
  const dir = `${path}.lock`
  const deadline = Date.now() + 5000
  for (;;) {
    try {
      mkdirSync(dir)
      return () => {
        try {
          rmdirSync(dir)
        } catch {
          // already released
        }
      }
    } catch (err) {
      // The world was deleted (the test is over), or nobody releases: give up, never spin.
      if (err.code !== 'EEXIST' || Date.now() > deadline) {
        process.stderr.write(`fake world unavailable: ${path}\n`)
        process.exit(1)
      }
      try {
        if (Date.now() - statSync(dir).mtimeMs > 2000) rmdirSync(dir) // holder was killed
      } catch {
        // released meanwhile
      }
      pause(2)
    }
  }
}

export function writeJson(path, value) {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2))
  renameSync(tmp, path)
}

export function updateJson(path, mutate, initial) {
  const release = lock(path)
  try {
    let current = initial
    try {
      current = JSON.parse(readFileSync(path, 'utf8'))
    } catch (err) {
      if (initial === undefined) throw err
    }
    const result = mutate(current)
    writeJson(path, result === undefined ? current : result)
  } finally {
    release()
  }
}
