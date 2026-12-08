/* ============================================================
   tests/cdp.js — 极简 Chromium DevTools Protocol 驱动
   ------------------------------------------------------------
   用途：在没有 Playwright/Puppeteer 的环境中，用本机 Edge/Chrome
   的 headless 模式驱动真实浏览器，做资源加载与流程验证。

   自动探测浏览器路径；也可用环境变量指定：
     CHROME_PATH="C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
   ============================================================ */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function detectBrowser() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const cands = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
  ];
  for (const c of cands) { if (fs.existsSync(c)) return c; }
  return null;
}

let WebSocket;
try { WebSocket = require('ws'); } catch (e) { WebSocket = null; }

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function fetchJson(url, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch (e) { }
    await sleep(250);
  }
  throw new Error('无法连接浏览器调试端口：' + url + '\n（如果没装依赖，先在 tests/ 下执行 npm i ws）');
}

async function launch(opts) {
  opts = opts || {};
  if (!WebSocket) {
    throw new Error('缺少 ws 依赖。请在 tests/ 目录执行：npm install ws');
  }
  const exe = detectBrowser();
  if (!exe) throw new Error('未找到 Chrome/Edge，请用 CHROME_PATH 环境变量指定可执行文件路径');

  const port = opts.port || 9333;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pfmea-prof-'));
  const args = [
    '--headless=new', '--remote-debugging-port=' + port,
    '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--hide-scrollbars', '--window-size=1680,980',
    '--allow-file-access-from-files', '--disable-web-security',
    '--no-proxy-server', '--proxy-bypass-list=*',
    '--disable-features=PrivateNetworkAccessChecks,BlockInsecurePrivateNetworkRequests',
    'about:blank'
  ];
  const proc = spawn(exe, args, { stdio: 'ignore', detached: false });
  const list = await fetchJson('http://127.0.0.1:' + port + '/json/list');
  const page = list.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });

  let id = 0;
  const pending = new Map();
  const events = [];
  const listeners = [];
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) p.rej(new Error(JSON.stringify(msg.error)));
      else p.res(msg.result);
    } else if (msg.method) {
      events.push(msg);
      listeners.forEach(fn => fn(msg));
    }
  });
  const send = (method, params) => new Promise((res, rej) => {
    const mid = ++id;
    pending.set(mid, { res, rej });
    ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');

  const api = {
    send,
    on: fn => listeners.push(fn),
    async goto(url, waitMs) {
      const loaded = new Promise(res => {
        const h = m => { if (m.method === 'Page.loadEventFired') { listeners.splice(listeners.indexOf(h), 1); res(); } };
        listeners.push(h);
      });
      await send('Page.navigate', { url });
      await Promise.race([loaded, sleep(15000)]);
      await sleep(waitMs || 400);
    },
    async eval(expr, awaitPromise) {
      const r = await send('Runtime.evaluate', {
        expression: expr, returnByValue: true, awaitPromise: awaitPromise !== false,
        userGesture: true, allowUnsafeEvalBlockedByCSP: true
      });
      if (r.exceptionDetails) {
        const d = r.exceptionDetails;
        throw new Error('页面异常：' + (d.exception && (d.exception.description || d.exception.value) || d.text));
      }
      return r.result && r.result.value;
    },
    logs: () => events.filter(e => e.method === 'Runtime.consoleAPICalled' || e.method === 'Log.entryAdded'),
    async shot(file) {
      const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    },
    async viewport(w, h) {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    },
    async close() {
      try { ws.close(); } catch (e) { }
      try { proc.kill(); } catch (e) { }
      await sleep(200);
    }
  };
  return api;
}

module.exports = { launch, sleep, detectBrowser };
