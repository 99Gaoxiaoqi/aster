const WebSocket = require('D:/tmp/aster-l74/node_modules/ws');

async function main() {
  const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  const shell = targets.find((t) => t.url.endsWith('/out/renderer/index.html'));
  const socket = new WebSocket(shell.webSocketDebuggerUrl);
  let nextId = 1;
  const pending = new Map();
  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    entry(message);
  });
  await new Promise((resolve) => socket.once('open', resolve));
  const send = (method, params) => new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const answer = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (answer.result && answer.result.exceptionDetails) {
      return { error: answer.result.exceptionDetails.text, detail: (answer.result.exceptionDetails.exception || {}).description };
    }
    return answer.result && answer.result.result ? answer.result.result.value : null;
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // 1. Dismiss the first-run wizard (a fresh profile asks once).
  console.log('dismiss: ' + JSON.stringify(await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '不再导入');
    if (!button) return 'no wizard';
    button.click();
    return 'clicked';
  })()`)));
  await sleep(600);

  // 2. Give the window something to organize: three urls from three different purposes.
  console.log('tabs: ' + JSON.stringify(await evaluate(`(async () => {
    for (const url of ['https://item.jd.com/100012043978.html', 'https://github.com/microsoft/vscode', 'https://stackoverflow.com/questions/11227809']) {
      await window.aster.tabs.create({ url, active: false });
    }
    const tabs = await window.aster.tabs.list();
    return tabs.map((t) => ({ id: t.id, url: t.url.slice(0, 40), groupId: t.groupId }));
  })()`)));
  await sleep(800);

  // 3. The trigger exists, and is the one this lane added.
  console.log('trigger: ' + JSON.stringify(await evaluate(`(() => {
    const buttons = [...document.querySelectorAll('button.group-new')];
    return buttons.map((b) => b.getAttribute('aria-label'));
  })()`)));

  // 4. Open it.
  console.log('open: ' + JSON.stringify(await evaluate(`(() => {
    const button = [...document.querySelectorAll('button.group-new')].find((b) => /整理|Organize/.test(b.getAttribute('aria-label') || ''));
    if (!button) return 'no organize button';
    button.click();
    return 'clicked';
  })()`)));
  await sleep(2500);
  console.log('dialog: ' + JSON.stringify(await evaluate(`(() => {
    const dialog = document.querySelector('.overlay .dialog');
    if (!dialog) return 'no dialog';
    return { text: dialog.innerText, buttons: [...dialog.querySelectorAll('button')].map((b) => b.textContent.trim()) };
  })()`)));
  socket.close();
}
main().catch((error) => { console.log('ERR ' + error.message); process.exit(1); });