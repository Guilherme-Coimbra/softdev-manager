import { build } from 'esbuild'

await build({
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  logLevel: 'info',
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/cli.js',
})
