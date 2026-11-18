// Loads the shared scanner, which is imported by tests/i18n-catalog.test.ts as well.
//
// Node strips the types from a .mts file on import, so the script runs the SAME source the gate compiles -
// no second copy, no transpile step. This file used to carry its own scanner; it fell behind the gate within
// two hours and reported a phantom key out of a comment that documented the anti-pattern.
//
// The extension differs on purpose: TypeScript maps the gate's './i18n-keys.mjs' to this .mts source, but Node
// resolves files literally and needs the .mts name.
export { keysInSource, stripComments } from './i18n-keys.mts'
