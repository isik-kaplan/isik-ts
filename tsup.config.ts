import { defineConfig } from 'tsup'

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'hooks/index': 'src/hooks/index.ts',
    'drf/index': 'src/drf/index.ts',
    'allauth/index': 'src/allauth/index.ts',
    'webauthn/index': 'src/webauthn/index.ts',
    'webpush/index': 'src/webpush/index.ts',
    'testing/index': 'src/testing/index.ts',
    'node/index': 'src/node/index.ts',
    'codegen/index': 'src/codegen/index.ts',
    'debug/index': 'src/debug/index.ts',
    'release/index': 'src/release/index.ts',
    'richtext/index': 'src/richtext/index.ts',
    'richtext/tiptap/index': 'src/richtext/tiptap.ts',
    'sync/index': 'src/sync/index.ts',
    'sync/react/index': 'src/sync/react.ts',
    'next/middleware/index': 'src/next/middleware.ts',
    'next/request/index': 'src/next/request.ts',
    'next/session/index': 'src/next/session.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
})
