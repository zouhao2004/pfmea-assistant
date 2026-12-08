/* ============================================================
   tests/verify-package.js — 打包体检
   ------------------------------------------------------------
   在真实 Edge 浏览器里打开 index.html，做四件事：
   1) 记录所有网络请求，报出 404 / 加载失败
   2) 捕获所有未处理异常与 console.error
   3) 点「生成示例」跑通 解析 → 生成初稿 → 校核 → 导出，验证核心流程
   4) 检查导出路径不含本机绝对路径

   用法：node tests/verify-package.js
   依赖：puppeteer-core 不需要；本脚本用内置 CDP 驱动（见 tests/cdp.js）
   ============================================================ */
const { launch, sleep } = require('./cdp');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const URL = 'file:///' + path.join(ROOT, 'index.html').replace(/\\/g, '/');
/* 导出会把文件落到浏览器的默认下载目录。这里显式指到系统临时目录，
   避免每次跑测试都在工程根目录留下一堆示例 xlsx。 */
const DL = path.join(require('os').tmpdir(), 'pfmea-verify-' + process.pid);
try { fs.mkdirSync(DL, { recursive: true }); } catch (e) { }

let pass = 0, fail = 0;
const failures = [];
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; failures.push(msg); console.log('  ✗ ' + msg + (extra ? '  ← ' + extra : '')); }
}

(async () => {
  const b = await launch({ port: 9521 });
  const netFail = [];
  const errors = [];
  const consoleErrs = [];

  b.on(m => {
    if (m.method === 'Network.responseReceived') {
      const r = m.params.response;
      if (r.status >= 400) netFail.push(r.status + ' ' + r.url);
    }
    if (m.method === 'Network.loadingFailed') {
      netFail.push('FAILED ' + (m.params.errorText || '') + ' ' + (m.params.requestId || ''));
    }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      errors.push((d.exception && (d.exception.description || d.exception.value)) || d.text);
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrs.push((m.params.args || []).map(a => a.value || a.description || '').join(' '));
    }
  });

  await b.send('Network.enable');
  /* 下载落点：必须用 Browser.setDownloadBehavior（页级命令在 headless 下返回成功但不生效），
     两个都设一遍，任一失败不影响测试结论。 */
  try {
    await b.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true });
  } catch (e) { }
  try {
    await b.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DL });
  } catch (e) { }
  await b.goto(URL, 1500);

  console.log('\n=== 1. 资源加载（无 404）===');
  ok(netFail.length === 0, '所有资源加载成功（' + netFail.length + ' 个失败）', netFail.slice(0, 5));

  console.log('\n=== 2. 脚本初始化 ===');
  const boot = await b.eval(`(function(){
    return {
      state: typeof State !== 'undefined',
      version: typeof APP_VERSION !== 'undefined' ? APP_VERSION : null,
      xlsx: typeof XLSX !== 'undefined',
      jszip: typeof JSZip !== 'undefined',
      mammoth: typeof mammoth !== 'undefined',
      pdfjs: typeof pdfjsLib !== 'undefined',
      cloudSdk: typeof WorkBuddyCloud !== 'undefined',
      settings: typeof setGet === 'function',
      samples: typeof makeSampleFiles === 'function'
    };
  })()`, true);
  ok(boot.state, 'State 已初始化');
  ok(!!boot.version, '版本号可读：' + boot.version);
  ok(boot.xlsx && boot.jszip && boot.mammoth && boot.pdfjs, '四个解析库全部就绪（XLSX/JSZip/Mammoth/PDF.js）');
  ok(boot.cloudSdk, '云 SDK 本地版已加载（无 CDN）');
  ok(boot.settings && boot.samples, '设置与示例模块可用');
  ok(errors.length === 0, '无未捕获异常', errors.slice(0, 3));

  console.log('\n=== 3. 生成示例并解析 ===');
  await b.eval('document.getElementById("btnSample").click()');
  await sleep(400);
  await b.eval('document.getElementById("modalOk").click()');
  let ready = false;
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    const st = await b.eval(`(function(){return {files:State.task.files.length, ok:State.task.files.filter(f=>f.status==='ok'||f.status==='warn').length};})()`, true);
    if (st.files >= 4 && st.ok >= 3) { ready = true; break; }
  }
  const parsed = await b.eval(`(function(){
    return {
      files: State.task.files.map(f=>({cat:f.category, st:f.status, msg:(f.message||'').slice(0,30)})),
      ops: State.task.ops.length,
      opNames: State.task.ops.map(o=>o.opName),
      qualities: State.task.ops.reduce((n,o)=>n+(o.quality||[]).length,0)
    };
  })()`, true);
  ok(ready, '示例 4 个文件已生成并解析（工序 ' + parsed.ops + ' 道 / 质量要求 ' + parsed.qualities + ' 条）');
  ok(parsed.ops >= 4, '解析出 ≥4 道工序：' + parsed.opNames.join('、'));
  ok(parsed.qualities >= 4, '解析出 ' + parsed.qualities + ' 条质量管理项目');

  console.log('\n=== 4. 生成初稿 ===');
  await b.eval(`(function(){
    State.task.ops.forEach(o=>o.confirmed=true);
    renderAll();
  })()`);
  await sleep(300);
  const gen = await b.eval(`(function(){
    try { generatePfmea(); } catch(e) { return {err: String(e && e.message)}; }
    State.ui.step=3; renderAll();
    return {rows: State.task.rows.length, err: null};
  })()`, true);
  ok(!gen.err && gen.rows > 0, '生成 PFMEA 初稿 ' + gen.rows + ' 行' + (gen.err ? '（异常：' + gen.err + '）' : ''));
  await sleep(400);

  console.log('\n=== 5. 一致性校核 ===');
  const chk = await b.eval(`(function(){
    try { runCheck(); } catch(e) { return {err:String(e && e.message)}; }
    return {issues: State.task.issues.length, err: null};
  })()`, true);
  ok(!chk.err, '校核执行无异常' + (chk.err ? '：' + chk.err : '，产出 ' + chk.issues + ' 条问题记录'));

  console.log('\n=== 6. 按模板导出 ===');
  /* 模板导出走 runTplExport（异步）。直接调用并等待落盘，避免依赖按钮点击的下载行为。 */
  const exp = await b.eval(`(async function(){
    try {
      State.ui.step = 5; renderAll();
      await runTplExport(true);
      var last = (typeof TW !== 'undefined' && TW.last) ? TW.last : null;
      return {ok: !!last, fname: last && last.fname || '', err: null};
    } catch(e) { return {ok:false, fname:'', err: String(e && e.message)}; }
  })()`, true);
  ok(!exp.err && exp.ok, '按模板导出成功' + (exp.err ? '（异常：' + exp.err + '）' : '：' + exp.fname));
  const fname = exp.fname || '';
  const isAbs = /^[A-Za-z]:[\\/]/.test(fname) || fname.startsWith('/Users/') || fname.startsWith('file://');
  ok(!isAbs, '导出文件名不含本机绝对路径：' + (fname || '(未生成)'));

  console.log('\n=== 7. 设置弹窗 ===');
  await b.eval('setOpen("model")'); await sleep(500);
  const st = await b.eval(`(function(){
    var m=document.getElementById('settingsModal');
    return {open: !m.classList.contains('hidden'), sec: setSec,
      panes: document.querySelectorAll('.set-sec').length,
      versionRows: (document.querySelectorAll('#verList .ver-item')||[]).length};
  })()`, true);
  ok(st.open && st.sec === 'model', '设置弹窗可打开并落在模型分区');
  ok(st.panes === 3, '三个分区存在（模型配置 / 版本更新 / 通用设置）');
  await b.eval('setSecSwitch("version",true)'); await sleep(400);
  const ver = await b.eval('document.querySelectorAll("#verList .ver-item").length', true);
  ok(ver >= 5, '版本记录渲染 ' + ver + ' 条');
  await b.eval('setClose()');

  console.log('\n=== 8. 最终异常检查 ===');
  ok(errors.length === 0, '全流程无未捕获异常', errors.slice(0, 4));
  ok(consoleErrs.length === 0, '无 console.error', consoleErrs.slice(0, 4));
  ok(netFail.length === 0, '全流程无网络失败', netFail.slice(0, 4));

  await b.close();

  console.log('\n' + '─'.repeat(46));
  console.log(pass + ' 通过 / ' + fail + ' 失败' + (fail ? '：\n  - ' + failures.join('\n  - ') : ''));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('验证脚本自身异常：', e); process.exit(2); });
