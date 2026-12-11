const WebSocket = require('D:/tmp/aster-l74/node_modules/ws');
async function main() {
  const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  const shell = targets.find((t) => t.url.endsWith('/out/renderer/index.html'));
  const socket = new WebSocket(shell.webSocketDebuggerUrl);
  let nextId = 1; const pending = new Map();
  socket.on('message', (raw) => { const m = JSON.parse(raw.toString()); const e = pending.get(m.id); if (!e) return; pending.delete(m.id); e(m); });
  await new Promise((r) => socket.once('open', r));
  const send = (method, params) => new Promise((r) => { const id = nextId++; pending.set(id, r); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => {
    const a = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (a.result && a.result.exceptionDetails) return { ERROR: (a.result.exceptionDetails.exception || {}).description };
    return a.result && a.result.result ? a.result.result.value : null;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const snapshot = () => evaluate(`(async () => {
    const tabs = await window.aster.tabs.list();
    const groups = await window.aster.groups.list();
    return { tabs: tabs.map((t) => t.id + ':' + t.url.slice(8, 26) + ':' + (t.groupId || '-')), groups: groups.map((g) => g.id + '=' + g.name) };
  })()`);

  const before = await snapshot();
  await evaluate(`[...document.querySelectorAll('button.group-new')].find((b) => /整理/.test(b.getAttribute('aria-label') || '')).click()`);
  await sleep(15000);
  const ready = await evaluate(`(() => { const d = document.querySelector('.overlay .dialog'); return d ? d.innerText : 'no dialog'; })()`);
  const clicked = await evaluate(`(() => { const d = document.querySelector('.overlay .dialog'); const b = [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '取消'); if (!b) return 'no cancel'; b.click(); return 'clicked'; })()`);
  await sleep(800);
  const after = await snapshot();
  const identical = JSON.stringify(before) === JSON.stringify(after);
  console.log('O2 before  : ' + JSON.stringify(before));
  console.log('O2 dialog  : ' + JSON.stringify(ready));
  console.log('O2 cancel  : ' + JSON.stringify(clicked));
  console.log('O2 after   : ' + JSON.stringify(after));
  console.log('O2 identical: ' + identical);
  console.log('O2 overlay gone: ' + JSON.stringify(await evaluate(`document.querySelector('.overlay') === null`)));
  socket.close();
}
main().catch((e) => { console.log('ERR ' + e.message); process.exit(1); });