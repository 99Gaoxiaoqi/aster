import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    /** Same constant as the renderer's: the dev-only capture in `ipc/test-hooks.ts` is compiled out of a
     *  normal build, so its code (and the marker string) is not in the main bundle either. */
    define: { __ASTER_PANEL_FIXTURE__: JSON.stringify(process.env.ASTER_PANEL_FIXTURE === '1') },
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          agent: resolve('src/agent/index.ts'),
          // Spawned by a coding-agent CLI as its MCP server; runs as Node (ELECTRON_RUN_AS_NODE).
          'mcp-bridge': resolve('src/agent/mcp-bridge.ts'),
          // Run by the subscription manager: compiling a filter list must not block the main thread.
          'adblock-worker': resolve('src/main/adblock-worker.ts'),
          // Reads another browser for Import/Welcome off the main thread (snapshots, counts, session).
          'import-worker': resolve('src/main/import/import-worker.ts')
        }
      }
    }
  },
  preload: {
    // This package is bundled into the shell preload rather than required at runtime: the preload is
    // sandboxed, where a node_modules require does not exist. Only its browser-action entry is needed.
    plugins: [externalizeDepsPlugin({ exclude: ['electron-chrome-extensions'] })],
    build: {
      rollupOptions: {
        // One preload per trust boundary, named for the surface it is injected into. The shell's is the big one;
        // a page preload exposes a single named entry and nothing else, so "what a web page can reach" is a
        // file you can read rather than a branch inside a 111-channel object.
        input: {
          index: resolve('src/preload/index.ts'),
          page: resolve('src/preload/page.ts'),
          // Registered on each browsing session as a frame preload: runs before page scripts in every frame.
          'page-identity': resolve('src/preload/page-identity-frame.ts'),
          // Injected into extension contexts only: the five Chrome APIs Electron has no backend for.
          'extension-shims': resolve('src/preload/extension-shims.ts')
        }
      }
    }
  },
  renderer: {
    root: 'src/renderer',
    plugins: [react()],
    /**
     * Dev-only scene setter for the agent panel (`docs/panel-fixture.md`).
     *
     * A compile-time constant rather than a runtime flag, because the requirement is that the entry does
     * not exist in a normal build: a literal `false` here lets Rollup drop the branch in `main.tsx` and
     * never emit the chunk it imports. `scripts/check-fixture-absent.mjs` proves both directions.
     */
    define: { __ASTER_PANEL_FIXTURE__: JSON.stringify(process.env.ASTER_PANEL_FIXTURE === '1') },
    build: {
      rollupOptions: {
        // Two documents, not two apps. The new-tab page is a tab and cannot reach the shell, so it gets its
        // own html entry - served by the aster:// handler with its data baked in, never through a preload.
        input: {
          index: resolve('src/renderer/index.html'),
          newtab: resolve('src/renderer/newtab.html'),
          // The Little Window's own document: one header and the page rectangle, not the shell.
          little: resolve('src/renderer/little.html')
        }
      }
    }
  }
})
