import { defineConfig } from 'tsup'

// The commands, isikk-gen-client and isikk-release: one ESM file each with a shebang, beside the entry it runs.
export default defineConfig({
  entry: { 'codegen/bin': 'src/codegen/bin.ts', 'release/bin': 'src/release/bin.ts' },
  format: ['esm'],
  banner: { js: '#!/usr/bin/env node' },
  sourcemap: true,
  clean: false,
  splitting: false,
})
