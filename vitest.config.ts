import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // The extension glue is tested against a stand-in for the editor API.
  resolve: { alias: { vscode: fileURLToPath(new URL('./test/fakes/vscode.ts', import.meta.url)) } },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 40000,
    hookTimeout: 40000,
    pool: 'forks',
    // These tests drive real child processes and timers; running files one at a
    // time keeps their intervals meaningful.
    fileParallelism: false,
    globalSetup: ['./test/globalSetup.ts'],
  },
})
