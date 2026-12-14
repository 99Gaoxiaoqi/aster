/// <reference types="vite/client" />

/**
 * True only when the renderer is built with `ASTER_PANEL_FIXTURE=1`.
 *
 * `electron.vite.config.ts` replaces it with a literal, so in a normal build this is `false` and the
 * branch that imports `dev/panel-fixture.ts` is removed together with the chunk. See `docs/panel-fixture.md`.
 */
declare const __ASTER_PANEL_FIXTURE__: boolean
