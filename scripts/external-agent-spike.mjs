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

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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

/* ------------------------------------------------------------------ entry */

const argv = process.argv.slice(2);
const mode = argv.includes('--serve') ? 'serve' : 'selftest';
const fromIndex = argv.indexOf('--from-http');
const options = { fromHttp: fromIndex === -1 ? null : argv[fromIndex + 1] };

if (mode === 'serve') serve(options);
else await selftest();
