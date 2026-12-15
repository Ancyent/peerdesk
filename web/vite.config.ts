import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const deployConfig = path.resolve(__dirname, '../deploy/config.json')

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'runtime-config',
      configureServer(server) {
        server.middlewares.use('/config.json', (_req, res) => {
          res.setHeader('Content-Type', 'application/json')
          res.setHeader('Cache-Control', 'no-cache')
          res.end(fs.readFileSync(deployConfig, 'utf-8'))
        })
      },
    },
  ],
  resolve: {
    alias: {
      '@pd/ui': path.resolve(__dirname, '../shared/ui'),
      '@pd/auth': path.resolve(__dirname, '../shared/auth'),
      '@pd/clipboard': path.resolve(__dirname, '../shared/clipboard'),
      '@pd/audio': path.resolve(__dirname, '../shared/audio'),
      '@pd/viewer': path.resolve(__dirname, '../shared/viewer'),
      '@pd/machines': path.resolve(__dirname, '../shared/machines'),
    },
    // shared/ui has no node_modules of its own; its bare `react`/`react-dom`
    // imports (and any subpath — jsx-runtime, compiler-runtime, server, ...)
    // must resolve against web's own copy rather than rolldown's build-time
    // resolver failing to walk up past web/. `dedupe` handles this for every
    // subpath via the package's normal `exports` conditions, unlike pinning
    // a fixed list of exact resolved files.
    dedupe: ['react', 'react-dom', '@xterm/xterm', '@xterm/addon-fit'],
  },
  test: {
    include: [
      'src/**/*.{test,spec}.{ts,tsx}',
      // shared/auth has no test runner of its own; web is the single place
      // its suite executes. Do not delete this pattern to "tidy" the config
      // — that silently drops shared/auth's tests from `npm test`.
      '../shared/auth/**/*.{test,spec}.ts',
      // Same for shared/clipboard: its protocol, state and hook tests run here.
      '../shared/clipboard/**/*.{test,spec}.{ts,tsx}',
      // And shared/audio: the remote-audio hook and the SDP helper.
      '../shared/audio/**/*.{test,spec}.{ts,tsx}',
      // And shared/viewer: the stats, geometry, picker, error-key and
      // peer-ID helpers both viewers render through.
      '../shared/viewer/**/*.{test,spec}.{ts,tsx}',
      // And shared/machines: what the machine list shows and finds.
      '../shared/machines/**/*.{test,spec}.{ts,tsx}',
    ],
  },
  server: {
    fs: {
      allow: [path.resolve(__dirname, '..')],
    },
    proxy: {
      '/api': {
        target: process.env.VITE_PROXY_API ?? 'http://localhost:8000',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/api/, ''),
      },
      '/ws': {
        target: process.env.VITE_PROXY_WS ?? 'ws://localhost:8001',
        ws: true,
        changeOrigin: true,
      },
    },
  },
})
