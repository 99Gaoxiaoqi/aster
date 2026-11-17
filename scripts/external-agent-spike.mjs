#!/usr/bin/env node
/**
 * external-agent-spike.mjs - what it would take for Claude Code or Cursor to drive Aster's tabs.
 *
 * This is a spike, not a feature: nothing here is wired into Aster, and the file is not imported by the
 * app. It exists to answer one question with a running process instead of a paragraph:
 *
 *   **Can our own MCP client complete a handshake and make a tool call against a server whose tools
 *   are "list the tabs", "read the text of a tab" and "take a screenshot"?**
 *
 * If the transport is right, the remaining work is plumbing and permissions, both of which are decisions
 * rather than unknowns. If the transport is wrong, every estimate after it is wrong too - which is why the
 * spike comes before the plan, and not after.
 *
 * Two modes:
 *
 *   node scripts/external-agent-spike.mjs --selftest   spawn the server, drive it, assert, exit 0/1
 *   node scripts/external-agent-spike.mjs --serve      be the server on stdin/stdout (an external agent
 *                                                      would configure this as its MCP command)
 *
 * Framing is newline-delimited JSON, matching `encodeMessage` in `src/agent/mcp.ts`. The tools return
 * **canned data by default** and say so in every result: a spike that pretends to read real tabs would be
 * mistaken for a working integration in exactly the way tonight's other defects were mistaken for working
 * code. `--from-http <url>` points the tools at a local endpoint that would exist once Aster exposes one;
 * that is the seam Cindy's side would fill.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SERVER_INFO = { name: 'aster-tabs-spike', version: '0.1.0-spike' };

/**
 * The three tools, and why these three.
 *
 * They are the read-only half of what an external agent needs to be useful, and they are the half that does
 * not require the approval flow to be designed first. A spike that starts with `click` and `type` has to
 * answer "who approved this" before it can answer "does the transport work".
 */
const TOOLS = [
  {
    name: 'list_tabs',
    description:
      'List the tabs Aster currently has open: id, title, url, and whether the tab belongs to the user or to an agent. Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_tab',
    description:
      'Read the visible text of a tab. Omit tabId for the active tab. Read-only, and cheaper than a screenshot for prose.',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'string', description: 'Tab id from list_tabs. Omit for the active tab.' } },
      additionalProperties: false,
    },
  },
  {
    name: 'screenshot_tab',
    description:
      'Capture a tab as an image. Returns dimensions and a size in bytes; the image itself is only included when the caller can accept images.',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'string' } },
      additionalProperties: false,
    },
  },
];

/** Canned answers, shaped like the real thing, and labelled as canned in every response. */
const CANNED = {
  tabs: [
    { id: '1', title: 'Aster', url: 'aster://newtab', owner: 'user', active: true },
    { id: '7', title: 'Example Domain', url: 'https://example.com/', owner: 'agent', active: false },
  ],
  text: 'Example Domain\n\nThis domain is for use in illustrative examples in documents.',
};

const SPIKE_NOTE = 'spike-data: canned, not read from a running Aster';

const textContent = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });

const callTool = async (name, args, options) => {
  if (options.fromHttp !== null) {
    const response = await fetch(options.fromHttp, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tool: name, arguments: args }),
    });
    if (!response.ok) throw new Error('the local endpoint answered ' + response.status);
    return textContent({ ...(await response.json()), note: 'from the local endpoint' });
  }

  if (name === 'list_tabs') return textContent({ tabs: CANNED.tabs, note: SPIKE_NOTE });
  if (name === 'read_tab') return textContent({ tabId: args.tabId ?? '1', text: CANNED.text, note: SPIKE_NOTE });
  if (name === 'screenshot_tab') {
    return textContent({ tabId: args.tabId ?? '1', width: 1280, height: 800, bytes: 184320, note: SPIKE_NOTE });
  }
  throw new Error('unknown tool ' + name);
};

/* ------------------------------------------------------------------ server mode */

const serve = (options) => {
  const write = (message) => process.stdout.write(JSON.stringify(message) + '\n');
  let buffer = '';

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
      if (line === '') continue;

      let request;
      try {
        request = JSON.parse(line);
      } catch {
        // A server that swallows an unparsable line looks identical to a server that received nothing.
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'the request was not JSON' } });
        continue;
      }

      // A notification has no id and must not be answered; answering one is a protocol error that some
      // clients report as "the server crashed".
      if (request.id === undefined) continue;

      const reply = (result) => write({ jsonrpc: '2.0', id: request.id, result });
      const fail = (code, message) => write({ jsonrpc: '2.0', id: request.id, error: { code, message } });

      if (request.method === 'initialize') {
        reply({
          protocolVersion: request.params?.protocolVersion ?? '2025-06-18',
          serverInfo: SERVER_INFO,
          capabilities: { tools: {} },
        });
      } else if (request.method === 'tools/list') {
        reply({ tools: TOOLS });
      } else if (request.method === 'tools/call') {
        const name = request.params?.name;
        const args = request.params?.arguments ?? {};
        Promise.resolve(callTool(name, args, options)).then(reply, (error) =>
          fail(-32000, error instanceof Error ? error.message : String(error)),
        );
      } else {
        fail(-32601, 'this spike does not implement ' + request.method);
      }
    }
  });
};

/* ------------------------------------------------------------------ client mode */

/**
 * Drives the server exactly the way `src/agent/mcp-client.ts` drives a stdio server: newline-delimited
 * JSON, `initialize`, `notifications/initialized`, then tools.
 */
const selftest = async () => {
  const self = fileURLToPath(import.meta.url);
  const child = spawn(process.execPath, [self, '--serve'], { stdio: ['pipe', 'pipe', 'pipe'] });

  const pending = new Map();
  let buffer = '';
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
      if (line === '') continue;
      const message = JSON.parse(line);
      const resolve = pending.get(message.id);
      if (resolve !== undefined) {
        pending.delete(message.id);
        resolve(message);
      }
    }
  });

  let nextId = 1;
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      // A client that waits forever on a server that never answers is the failure this timeout names.
      setTimeout(() => reject(new Error('no answer to ' + method + ' within 5000 ms')), 5000).unref?.();
    });

  const checks = [];
  const check = (name, condition, detail = '') => {
    checks.push({ name, ok: Boolean(condition), detail });
  };

  try {
    const init = await request('initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'aster-spike-selftest', version: '0.1.0' },
      capabilities: {},
    });
    check('initialize answers with a protocol version', typeof init.result?.protocolVersion === 'string', init.result?.protocolVersion);
    check('the server names itself', init.result?.serverInfo?.name === SERVER_INFO.name);

    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

    const listed = await request('tools/list', {});
    const names = (listed.result?.tools ?? []).map((tool) => tool.name);
    check('tools/list returns the three read-only tools', names.join(',') === 'list_tabs,read_tab,screenshot_tab', names.join(','));
    check(
      'every tool declares an input schema',
      (listed.result?.tools ?? []).every((tool) => tool.inputSchema?.type === 'object'),
    );

    const tabs = await request('tools/call', { name: 'list_tabs', arguments: {} });
    const tabsPayload = JSON.parse(tabs.result?.content?.[0]?.text ?? '{}');
    check('list_tabs returns tabs and says they are canned', Array.isArray(tabsPayload.tabs) && tabsPayload.note === SPIKE_NOTE);

    const read = await request('tools/call', { name: 'read_tab', arguments: { tabId: '7' } });
    const readPayload = JSON.parse(read.result?.content?.[0]?.text ?? '{}');
    check('read_tab echoes the tab it was asked for', readPayload.tabId === '7');

    // A call that cannot work must come back as an error the client can show, not as silence.
    const bad = await request('tools/call', { name: 'click', arguments: {} });
    check('an unknown tool is an error, not an empty result', typeof bad.error?.message === 'string', bad.error?.message);
  } catch (error) {
    check('the session completed', false, error instanceof Error ? error.message : String(error));
  } finally {
    child.stdin.end();
    child.kill();
  }

  const failed = checks.filter((entry) => !entry.ok);
  for (const entry of checks) {
    console.log((entry.ok ? 'ok    ' : 'FAIL  ') + entry.name + (entry.detail ? '  [' + entry.detail + ']' : ''));
  }
  if (stderr.trim() !== '') console.log('\nserver stderr:\n' + stderr.trim());
  console.log(
    '\n' +
      (failed.length === 0
        ? 'transport verified: handshake, tool listing, tool calls, and an error path all work over stdio.'
        : failed.length + ' check(s) failed.'),
  );
  console.log(
    'not verified by this spike: that the tools reach a real tab. Every result above says "spike-data" for that\n' +
      'reason. Wiring them to Aster is the part that needs a channel and an approval decision.',
  );
  process.exit(failed.length === 0 ? 0 : 1);
};

/* ------------------------------------------------------------------ permissions mode */

/**
 * The permission model itself, compiled from `src/agent/external-permissions.ts` and imported by the server.
 *
 * Compiled rather than re-implemented, and that is the point of the whole mode: a demo that carried its own
 * copy of the rules would pass while the shipped module was wrong, and would keep passing after somebody
 * changed one of them. The single-file compile is three seconds and needs nothing that is not already in
 * `node_modules`.
 */
const compilePermissions = () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const source = path.join(repo, 'src', 'agent', 'external-permissions.ts');
  const tsc = path.join(repo, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!existsSync(tsc)) throw new Error('cannot compile the permission model: ' + tsc + ' is missing (dependencies not installed)');

  const outDir = mkdtempSync(path.join(os.tmpdir(), 'aster-extperm-'));
  // Run from the output directory so that the repository's tsconfig.json is not picked up: TypeScript
  // refuses to load a project file when files are named on the command line (TS5112), and the flags below
  // are the whole configuration this compile needs.
  const build = spawnSync(
    process.execPath,
    [tsc, source, '--outDir', outDir, '--module', 'esnext', '--target', 'es2022', '--moduleResolution', 'bundler', '--skipLibCheck'],
    { cwd: outDir, encoding: 'utf8' },
  );
  if (build.status !== 0) {
    throw new Error('compiling external-permissions.ts failed:\n' + (build.stdout || '') + (build.stderr || ''));
  }

  const emitted = readdirSync(outDir).filter((name) => name.endsWith('.js'));
  if (emitted.length !== 1) throw new Error('expected one compiled file in ' + outDir + ', found ' + emitted.join(', '));
  // Renamed to .mjs because the temp directory has no package.json: a `.js` there is CommonJS, and the
  // compiler emits ESM. Same bytes, different extension, or the import below fails on the first `export`.
  const file = path.join(outDir, 'external-permissions.mjs');
  renameSync(path.join(outDir, emitted[0]), file);
  return { file, dir: outDir };
};

/** The tabs this demo reasons about: one of each owner, and the external one is active only for the client. */
const PERMISSION_TABS = [
  { id: '1', title: 'Mail', url: 'https://mail.example.com/inbox', owner: 'user', active: true },
  { id: '2', title: 'Docs', url: 'https://example.com/docs', owner: 'agent' },
  { id: '7', title: 'Example Domain', url: 'https://example.com/', owner: 'external', active: true },
];

const PERMISSION_TOOLS = [
  ...TOOLS,
  {
    name: 'navigate_tab',
    description: 'Send a tab to a URL. Write: refused unless a person has granted this session that exact origin.',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'string' }, url: { type: 'string' } },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'click',
    description: 'Click an element in a tab. Write: refused unless a person has granted the tab\'s origin.',
    inputSchema: { type: 'object', properties: { tabId: { type: 'string' }, selector: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'type_text',
    description: 'Type into a tab. Write: refused unless a person has granted the tab\'s origin.',
    inputSchema: { type: 'object', properties: { tabId: { type: 'string' }, text: { type: 'string' } }, additionalProperties: false },
  },
];

/**
 * The permission-enforcing server: the same framing as `--serve`, but every call is put to `decide()` first.
 *
 * A refusal comes back as an MCP **tool error** (`isError: true`) rather than as a successful result with no
 * effect, because those two are indistinguishable to anything reading only for success - which is exactly
 * the failure this model exists to prevent. (An unknown *tool* stays a protocol error, as in `--serve`.)
 */
const serveWithPermissions = async (options) => {
  const file = options.permissionsModule ?? compilePermissions().file;
  const model = await import(pathToFileURL(file).href);

  let session = model.openSession('spike-session');
  if (options.grant !== null) {
    const at = options.grant.indexOf('=');
    const tier = options.grant.slice(0, at);
    const origin = options.grant.slice(at + 1);
    const outcome = model.grantOrigin(session, tier, origin);
    if (!outcome.accepted) {
      process.stderr.write('the launch-time grant was refused: ' + outcome.reason + '\n');
      process.exit(2);
    }
    session = outcome.session;
    process.stderr.write('[serve-permissions] ' + model.describeSession(session) + '\n');
  }

  const write = (message) => process.stdout.write(JSON.stringify(message) + '\n');
  let buffer = '';

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
      if (line === '') continue;

      let request;
      try {
        request = JSON.parse(line);
      } catch {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'the request was not JSON' } });
        continue;
      }
      if (request.id === undefined) continue;

      const reply = (result) => write({ jsonrpc: '2.0', id: request.id, result });
      const fail = (code, message) => write({ jsonrpc: '2.0', id: request.id, error: { code, message } });

      if (request.method === 'initialize') {
        reply({
          protocolVersion: request.params?.protocolVersion ?? '2025-06-18',
          serverInfo: { name: 'aster-tabs-permissions-spike', version: '0.1.0-spike' },
          capabilities: { tools: {} },
        });
      } else if (request.method === 'tools/list') {
        reply({ tools: PERMISSION_TOOLS });
      } else if (request.method === 'tools/call') {
        const name = request.params?.name;
        const args = request.params?.arguments ?? {};
        const decision = model.decide(
          session,
          { tool: name, url: args.url, tabId: args.tabId },
          PERMISSION_TABS.map((tab) => ({ id: tab.id, owner: tab.owner, url: tab.url, active: tab.active === true })),
        );

        if (!decision.allowed) {
          reply({ content: [{ type: 'text', text: decision.code + ': ' + decision.reason }], isError: true });
        } else if (name === 'list_tabs') {
          reply(textContent({ tabs: PERMISSION_TABS, note: SPIKE_NOTE }));
        } else if (name === 'navigate_tab') {
          reply(textContent({ navigated: args.url, note: SPIKE_NOTE, permission: decision.tier + ' ' + decision.origin }));
        } else if (name === 'read_tab') {
          reply(textContent({ tabId: args.tabId ?? '7', text: CANNED.text, note: SPIKE_NOTE }));
        } else if (name === 'screenshot_tab') {
          reply(textContent({ tabId: args.tabId ?? '7', width: 1280, height: 800, bytes: 184320, note: SPIKE_NOTE }));
        } else {
          reply(textContent({ tool: name, ok: true, note: SPIKE_NOTE, permission: decision.tier + ' ' + decision.origin }));
        }
      } else {
        fail(-32601, 'this spike does not implement ' + request.method);
      }
    }
  });
};

/** One stdio client, shaped like `src/agent/mcp-client.ts`: newline JSON, ids matched, a timeout that names itself. */
const connect = (extraArgs) => {
  const self = fileURLToPath(import.meta.url);
  const child = spawn(process.execPath, [self, '--serve-permissions', ...extraArgs], { stdio: ['pipe', 'pipe', 'pipe'] });

  const pending = new Map();
  let buffer = '';
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
      if (line === '') continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const resolve = pending.get(message.id);
      if (resolve !== undefined) {
        pending.delete(message.id);
        resolve(message);
      }
    }
  });

  let nextId = 1;
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      setTimeout(() => reject(new Error('no answer to ' + method + ' within 5000 ms')), 5000).unref?.();
    });

  const notify = (method) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  const close = () => {
    child.stdin.end();
    child.kill();
  };

  return { request, notify, close, stderr: () => stderr };
};

/**
 * Drives a real MCP session against the real permission module and reports what each call got.
 *
 * Eleven checks, in the order a client would meet them. The interesting ones are the refusals: a demo that
 * shows only the allowed navigation proves the transport again and nothing about permissions.
 */
const permissionsDemo = async () => {
  const compiled = compilePermissions();
  const checks = [];
  const check = (name, ok, detail = '') => checks.push({ name, ok: Boolean(ok), detail });
  const textOf = (message) => message.result?.content?.[0]?.text ?? '';
  const call = (client, name, args) => client.request('tools/call', { name, arguments: args ?? {} });

  // A person granted write for one origin before the client connected. This is the app's job in the real
  // product; here it is a launch argument precisely because the client must not be able to do it.
  const one = connect(['--permissions-module', compiled.file, '--grant', 'write=https://example.com']);
  const two = connect(['--permissions-module', compiled.file]);

  try {
    for (const client of [one, two]) {
      const init = await client.request('initialize', {
        protocolVersion: '2025-06-18',
        clientInfo: { name: 'aster-permissions-demo', version: '0.1.0' },
        capabilities: {},
      });
      client.notify('notifications/initialized');
      if (client === one) {
        check('initialize answers with the permissions server', init.result?.serverInfo?.name === 'aster-tabs-permissions-spike', init.result?.serverInfo?.name);
      }
    }

    const listed = await one.request('tools/list', {});
    const names = (listed.result?.tools ?? []).map((tool) => tool.name);
    check(
      'the client is offered three read tools and three write tools',
      names.join(',') === 'list_tabs,read_tab,screenshot_tab,navigate_tab,click,type_text',
      names.join(','),
    );

    const tabs = await call(one, 'list_tabs');
    const tabPayload = JSON.parse(textOf(tabs) || '{}');
    const owners = (tabPayload.tabs ?? []).map((tab) => tab.owner).join(',');
    check('list_tabs shows one tab of each owner, so ownership is visible', owners === 'user,agent,external', owners);

    const own = await call(one, 'read_tab', { tabId: '7' });
    check("reading the client's own tab is allowed without a grant", !own.result?.isError && textOf(own).includes('Example Domain'));

    const userTab = await call(one, 'read_tab', { tabId: '1' });
    check("reading the user's tab is refused, and the refusal says which code", userTab.result?.isError === true && textOf(userTab).includes('user-tab-not-granted'), textOf(userTab).slice(0, 60));

    const allowed = await call(one, 'navigate_tab', { url: 'https://example.com/login' });
    check('the granted origin navigates for real over stdio', !allowed.result?.isError && textOf(allowed).includes('navigated'), textOf(allowed).slice(0, 60));

    const suffix = await call(one, 'navigate_tab', { url: 'https://example.com.evil.tld/' });
    check('a lookalike origin is refused', suffix.result?.isError === true && textOf(suffix).includes('origin-not-granted'), textOf(suffix).slice(0, 60));

    const downgrade = await call(one, 'navigate_tab', { url: 'http://example.com/' });
    check('a scheme downgrade is refused', downgrade.result?.isError === true, textOf(downgrade).slice(0, 60));

    const local = await call(one, 'navigate_tab', { url: 'file:///C:/Windows/win.ini' });
    check('a file URL is refused and named as such', local.result?.isError === true && textOf(local).includes('file'), textOf(local).slice(0, 60));

    const userWrite = await call(one, 'click', { tabId: '1' });
    check("a write on the user's tab is refused even with a grant", userWrite.result?.isError === true && textOf(userWrite).includes('not-your-tab'), textOf(userWrite).slice(0, 60));

    const selfGrant = await call(one, 'grant', { tier: 'write', origin: 'https://evil.tld' });
    check('the client cannot grant itself a permission: there is no such tool', selfGrant.result?.isError === true && textOf(selfGrant).includes('unknown-tool'), textOf(selfGrant).slice(0, 60));

    const second = await call(two, 'navigate_tab', { url: 'https://example.com/' });
    check('a second session starts without the first one\'s grant', second.result?.isError === true && textOf(second).includes('origin-not-granted'), textOf(second).slice(0, 60));
  } catch (error) {
    check('the two sessions completed', false, error instanceof Error ? error.message : String(error));
  } finally {
    one.close();
    two.close();
  }

  const failed = checks.filter((entry) => !entry.ok);
  for (const entry of checks) {
    console.log((entry.ok ? 'ok    ' : 'FAIL  ') + entry.name + (entry.detail ? '  [' + entry.detail + ']' : ''));
  }
  const stderr = one.stderr() + two.stderr();
  if (stderr.trim() !== '') console.log('\nserver stderr:\n' + stderr.trim());
  console.log(
    '\n' +
      (failed.length === 0
        ? 'permissions verified over a real stdio session: every refusal came back as an error with a reason, and no grant crossed a session boundary.'
        : failed.length + ' check(s) failed.'),
  );
  console.log(
    'not verified by this demo: that the allowed navigation moved a real tab. The decision is the shipped\n' +
      'module and the transport is real; the browser effect is still spike data, and the one call that would prove\n' +
      'it - an aster:mcp:start channel wired to browser-manager - does not exist yet.',
  );
  process.exit(failed.length === 0 ? 0 : 1);
};

/* ------------------------------------------------------------------ entry */

const argv = process.argv.slice(2);
const fromIndex = argv.indexOf('--from-http');
const moduleIndex = argv.indexOf('--permissions-module');
const grantIndex = argv.indexOf('--grant');
const options = {
  fromHttp: fromIndex === -1 ? null : argv[fromIndex + 1],
  permissionsModule: moduleIndex === -1 ? null : argv[moduleIndex + 1],
  grant: grantIndex === -1 ? null : argv[grantIndex + 1],
};

if (argv.includes('--serve')) {
  serve(options);
} else if (argv.includes('--serve-permissions')) {
  await serveWithPermissions(options);
} else if (argv.includes('--permissions')) {
  await permissionsDemo();
} else {
  await selftest();
}
