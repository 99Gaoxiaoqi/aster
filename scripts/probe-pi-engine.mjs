#!/usr/bin/env node
/**
 * Does the engine load where our agent runs?
 *
 * The suite cannot answer this: it runs from a copy of the tree without node_modules, so an import there fails
 * for a reason unrelated to the question. This runs in the repository, against the real package.
 *
 * It states the rule directly instead of importing src/agent/pi-probe.ts, because node cannot import TypeScript
 * and a script that needs a build step to answer one question will not be run.
 *
 * Usage: node scripts/probe-pi-engine.mjs
 */
const report = async () => {
  try {
    const engine = await import('@earendil-works/pi-coding-agent')
    if (typeof engine.createAgentSession !== 'function') {
      return { loaded: false, version: null, problem: 'the package loaded but createAgentSession is not a function' }
    }
    const version = typeof engine.version === 'string' ? engine.version : null
    return { loaded: true, version, problem: null }
  } catch (error) {
    return { loaded: false, version: null, problem: error.message }
  }
}

console.log(JSON.stringify(await report(), null, 2))
