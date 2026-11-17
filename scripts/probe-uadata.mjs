import { app, BrowserWindow } from 'electron'

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 600, height: 400 })
  await win.loadURL('https://httpbin.org/headers')
  const steps = await win.webContents.executeJavaScript(`(() => {
    const out = {};
    const a = navigator.userAgentData;
    const b = navigator.userAgentData;
    out.sameObjectAcrossAccess = a === b;
    const proto = Object.getPrototypeOf(a);
    out.brandsDescriptor = Object.getOwnPropertyDescriptor(proto, 'brands') ? {
      configurable: Object.getOwnPropertyDescriptor(proto, 'brands').configurable,
      hasGetter: typeof Object.getOwnPropertyDescriptor(proto, 'brands').get
    } : null;
    // Hypothesis 1: patch the class prototype.
    try {
      const major = (String(navigator.userAgent).match(/Chrome\\/(\\d{1,4})/) || [])[1];
      Object.defineProperty(proto, 'brands', {
        configurable: true,
        get() {
          const engine = Object.getOwnPropertyDescriptor(proto, 'brands');
          void engine;
          return [
            { brand: 'Chromium', version: major },
            { brand: 'Google Chrome', version: major },
            { brand: 'Not:A-Brand', version: '8' }
          ];
        }
      });
      out.afterProtoPatch = JSON.stringify(navigator.userAgentData.brands);
    } catch (e) { out.protoPatchError = String(e); }
    return out;
  })()`)
  console.log(JSON.stringify(steps, null, 2))
  app.exit(0)
})
