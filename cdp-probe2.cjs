const WebSocket = require('D:/tmp/aster-l74/node_modules/ws');
async function main() {
  const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  const shell = targets.find((t) => t.url.endsWith('/out/renderer/index.html'));
  const socket = new WebSocket(shell.webSocketDebuggerUrl);
  let nextId = 1; const pending = new Map();
  socket.on('message', (raw) => { const m = JSON.parse(raw.toString()); const e = pending.get(m.id); if (!e) return; pending.delete(m.id); e(m); });
  await new Promise((r) => socket.once('open', r));
  const send = (method, params) => new Promise((r) => { const id = nextId++; pending.set(id, r); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => { const a = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (a.result && a.result.exceptionDetails) return { error: a.result.exceptionDetails.text }; return a.result && a.result.result ? a.result.result.value : null; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 6; i += 1) {
    await sleep(2000);
    const text = await evaluate(`(() => { const d = document.querySelector('.overlay .dialog'); return d ? d.innerText : 'no dialog'; })()`);
    console.log(`t+${(i + 1) * 2}s: ` + JSON.stringify(text));
    if (typeof text === 'string' && !text.includes('正在')) break;
  }
  socket.close();
}
main().catch((e) => { console.log('ERR ' + e.message); process.exit(1); });