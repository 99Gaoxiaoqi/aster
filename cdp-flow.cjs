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
    return { tabs: tabs.map((t) => t.id + ':' + (t.groupId || '-')), groups: groups.map((g) => g.id + '=' + g.name) };
  })()`);

  const before = await snapshot();
  console.log('before      : ' + JSON.stringify(before));

  // O2: cancel. Expect the same ids, same groups, and no new group.
  console.log('cancel      : ' + JSON.stringify(await evaluate(`(() => {
    const dialog = document.querySelector('.overlay .dialog');
    const button = [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === '取消');
    if (!button) return 'no cancel';
    button.click();
    return 'clicked';
  })()`)));
  await sleep(700);
  console.log('after cancel: ' + JSON.stringify(await snapshot()));
  console.log('dialog gone : ' + JSON.stringify(await evaluate(`document.querySelector('.overlay') === null`)));

  // Reopen and apply.
  console.log('reopen      : ' + JSON.stringify(await evaluate(`(() => {
    const button = [...document.querySelectorAll('button.group-new')].find((b) => /整理/.test(b.getAttribute('aria-label') || ''));
    button.click();
    return 'clicked';
  })()`)));
  await sleep(15000);
  console.log('ready       : ' + JSON.stringify(await evaluate(`(() => { const d = document.querySelector('.overlay .dialog'); return d ? d.innerText : 'no dialog'; })()`)));
  console.log('apply       : ' + JSON.stringify(await evaluate(`(() => {
    const d = document.querySelector('.overlay .dialog');
    const b = [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '应用');
    if (!b) return 'no apply';
    b.click();
    return 'clicked';
  })()`)));
  await sleep(1200);
  console.log('after apply : ' + JSON.stringify(await snapshot()));
  console.log('applied text: ' + JSON.stringify(await evaluate(`(() => { const d = document.querySelector('.overlay .dialog'); return d ? d.innerText : 'no dialog'; })()`)));

  // O4: undo.
  console.log('undo        : ' + JSON.stringify(await evaluate(`(() => {
    const d = document.querySelector('.overlay .dialog');
    const b = [...d.querySelectorAll('button')].find((x) => x.textContent.trim() === '撤销');
    if (!b) return 'no undo';
    b.click();
    return 'clicked';
  })()`)));
  await sleep(1200);
  console.log('after undo  : ' + JSON.stringify(await snapshot()));
  socket.close();
}
main().catch((e) => { console.log('ERR ' + e.message); process.exit(1); });