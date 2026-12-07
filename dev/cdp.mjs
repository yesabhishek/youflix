// Tiny DevTools-protocol driver for testing the real extension in a headless
// Chromium/Brave started with --load-extension and --remote-debugging-port.
//   node dev/cdp.mjs <port> '<json steps>'
// Steps: ["goto",url] ["wait",ms] ["eval",js] ["evalx",js (extension world)] ["move",x,y] ["click",x,y] ["key",key,modifiers?] ["wheel",x,y,dy,mods] ["down",x,y] ["up",x,y] ["shot",path] ["size",w,h]
import fs from 'node:fs';

const [port, stepsJson] = process.argv.slice(2);
const steps = JSON.parse(stepsJson);
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
let page = list.find((t) => t.type === 'page');
if (!page) page = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0;
const pending = new Map();
const contexts = [];
ws.addEventListener('message', (m) => {
  const d = JSON.parse(m.data);
  if (d.method === 'Runtime.executionContextCreated') contexts.push(d.params.context);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
});
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send('Page.enable');
await send('Runtime.enable');

const KEYS = { ' ': ['Space', 32], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39], ArrowUp: ['ArrowUp', 38], ArrowDown: ['ArrowDown', 40], Escape: ['Escape', 27] };
for (const [op, ...a] of steps) {
  if (op === 'size') await send('Emulation.setDeviceMetricsOverride', { width: a[0], height: a[1], deviceScaleFactor: 1, mobile: false });
  else if (op === 'goto') { await send('Page.navigate', { url: a[0] }); await sleep(1500); }
  else if (op === 'wait') await sleep(a[0]);
  else if (op === 'init') await send('Page.addScriptToEvaluateOnNewDocument', { source: a[0] }); // runs in the page before its scripts, for this run's navigations
  else if (op === 'eval' || op === 'evalx') {
    // evalx runs inside the extension's isolated world (where window.YF lives).
    const ext = op === 'evalx' ? contexts.filter((c) => c.auxData && c.auxData.type === 'isolated' && /youflix/i.test(c.name)).pop() : null;
    if (op === 'evalx' && !ext) { console.log('eval: no Youflix isolated context'); continue; }
    const r = await send('Runtime.evaluate', { expression: a[0], awaitPromise: true, returnByValue: true, ...(ext ? { contextId: ext.id } : {}) });
    const v = r.result && (r.result.exceptionDetails ? `EXCEPTION ${JSON.stringify(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text)}` : r.result.result.value);
    console.log('eval:', typeof v === 'string' ? v : JSON.stringify(v, null, 1));
  } else if (op === 'move' || op === 'click') {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a[0], y: a[1] });
    if (op === 'click') {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a[0], y: a[1], button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: a[0], y: a[1], button: 'left', clickCount: 1 });
    }
  } else if (op === 'wheel') { // ["wheel", x, y, deltaY, modifiers]  (modifiers 2 = Ctrl: a trackpad pinch)
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: a[0], y: a[1], deltaX: 0, deltaY: a[2], modifiers: a[3] || 0 });
  } else if (op === 'down' || op === 'up') {
    await send('Input.dispatchMouseEvent', { type: op === 'down' ? 'mousePressed' : 'mouseReleased', x: a[0], y: a[1], button: 'left', clickCount: 1 });
  } else if (op === 'key') {
    const [code, kc] = KEYS[a[0]] || [`Key${a[0].toUpperCase()}`, a[0].toUpperCase().charCodeAt(0)];
    const base = { key: a[0], code, windowsVirtualKeyCode: kc, modifiers: a[1] || 0 }; // modifiers: 8 = Shift
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: a[0].length === 1 ? a[0] : undefined });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  } else if (op === 'shot') {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(a[0], Buffer.from(r.result.data, 'base64'));
    console.log('shot:', a[0]);
  }
}
ws.close();
