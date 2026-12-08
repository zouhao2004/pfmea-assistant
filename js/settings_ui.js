/* ============================================================
   settings_ui.js — 设置弹窗（模型配置 / 版本更新 / 通用设置）
   ------------------------------------------------------------
   设计约束：
   1) 打开/关闭不触碰当前任务：只切 class，不调 renderAll、不 reload；
   2) 三个分区切换只显示对应内容，互不重复按钮；
   3) 通用设置改动即时写盘并即时生效，不需要点“完成”；
   4) 危险操作（清缓存 / 清密钥）一律二次确认并说明影响范围。
   ============================================================ */

const SET_SEC_TITLE = { model: '模型配置', version: '版本更新', general: '通用设置' };
let setSec = 'model';

/* ---------- 打开 / 关闭 ---------- */
function setOpen(sec) {
  const m = document.getElementById('settingsModal');
  if (!m) return;
  if (sec) setSecSwitch(sec, true);
  else setSecSwitch(setSec, true);
  m.classList.remove('hidden');
  document.body.classList.add('set-open');
  setHeadVer();
  /* 模型分区：同步一次表单（显示当前启用模型与测试结果占位） */
  if (setSec === 'model') {
    try { mmOpen(mdlActiveId(), true); } catch (e) { }
  }
}

function setClose() {
  const m = document.getElementById('settingsModal');
  if (!m) return;
  m.classList.add('hidden');
  document.body.classList.remove('set-open');
  /* 关掉时把模型表单的临时改动丢掉，避免“看起来存了其实没存” */
  try { if (typeof mmEditing !== 'undefined') mmEditing = null; } catch (e) { }
  try { aiInitBar(); } catch (e) { }
}

function setHeadVer() {
  const el = document.getElementById('setHeadVer');
  if (el) el.textContent = 'v' + APP_VERSION;
}

/* ---------- 分区切换 ---------- */
function setSecSwitch(sec, silent) {
  if (!SET_SEC_TITLE[sec]) sec = 'model';
  setSec = sec;
  document.querySelectorAll('#setNav .set-navitem').forEach(b => {
    const on = b.dataset.setsec === sec;
    b.classList.toggle('active', on);
    b.setAttribute('aria-current', on ? 'true' : 'false');
  });
  document.querySelectorAll('#setBody .set-sec').forEach(p => {
    p.classList.toggle('active', p.dataset.setpane === sec);
  });
  const body = document.getElementById('setBody');
  if (body) {
    body.scrollTop = 0;
    /* 模型分区改用“表单内滚动 + 底部按钮常驻”，其他分区仍是整页滚动 */
    body.classList.toggle('fit-model', sec === 'model');
  }
  if (sec === 'version') renderVersionList();
  if (sec === 'general') renderGeneral();
  if (sec === 'model' && !silent) {
    try { mmOpen(mdlActiveId(), true); } catch (e) { }
  }
  if (sec === 'model' && silent) {
    try { mmFillList(); } catch (e) { }
  }
}

/* ---------- 版本更新 ---------- */
function verTypeCls(t) {
  if (t === '新增功能') return 't-new';
  if (t === '体验优化') return 't-opt';
  return 't-fix';
}

function renderVersionList() {
  const cur = document.getElementById('verCur');
  const sub = document.getElementById('verCurSub');
  const date = document.getElementById('verCurDate');
  const latest = verLatest();
  const list = APP_VERSIONS.slice().sort((a, b) => verCmp(b.v, a.v));
  if (cur) cur.textContent = APP_VERSION;
  if (sub) {
    const t = list.find(x => x.v === APP_VERSION);
    sub.textContent = (t ? t.type : '') + ' · 共 ' + list.length + ' 个版本记录';
  }
  if (date) date.textContent = APP_VERSION_DATE;
  const box = document.getElementById('verList');
  if (!box) return;
  box.innerHTML = list.map(v => {
    const isCur = v.v === APP_VERSION || (latest && v.v === latest.v && v.v === APP_VERSION);
    return '<div class="ver-item' + (isCur ? ' cur' : '') + '">' +
      '<div class="ver-item-top">' +
      '<span class="ver-no">' + esc(v.v) + '</span>' +
      (isCur ? '<span class="ver-cur-tag">当前</span>' : '') +
      '<span class="ver-type ' + verTypeCls(v.type) + '">' + esc(v.type) + '</span>' +
      '<span class="ver-date">' + esc(v.date) + '</span>' +
      '</div>' +
      '<ul class="ver-ul">' + v.items.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>' +
      '</div>';
  }).join('');
}

/* ---------- 通用设置 ---------- */
const SET_SEC_GROUPS = [
  { sec: 'interface', title: '界面显示' },
  { sec: 'work', title: '工作习惯' },
  { sec: 'ai', title: 'AI 辅助行为' }
];

function setStoreLabel(s) {
  if (s === 'localStorage') return '保存在本机浏览器';
  if (s === 'task') return '保存在任务数据';
  return '仅作界面默认值';
}

function segHtml(d) {
  return '<div class="seg" data-seg="' + d.k + '">' +
    d.opts.map(o => '<button type="button" data-segv="' + o[0] + '"' +
      (setGet(d.k) === o[0] ? ' class="on"' : '') + '>' + esc(o[1]) + '</button>').join('') +
    '</div>';
}

function swHtml(d) {
  return '<label class="sw"><input type="checkbox" data-sw="' + d.k + '"' +
    (setGet(d.k) ? ' checked' : '') + ' /><span class="sw-track"></span></label>';
}

function renderGeneral() {
  const box = document.getElementById('genList');
  if (!box) return;
  let h = '';
  SET_SEC_GROUPS.forEach(g => {
    const defs = SET_DEFS.filter(d => d.sec === g.sec);
    if (!defs.length) return;
    h += '<div class="gen-group"><div class="gen-gtitle">' + esc(g.title) + '</div>' +
      defs.map(d => '<div class="gen-row">' +
        '<div class="gen-main">' +
        '<div class="gen-label">' + esc(d.label) +
        '<span class="gen-store" title="保存位置">' + esc(setStoreLabel(d.store)) + '</span></div>' +
        '<div class="gen-hint">' + esc(d.hint) + '</div>' +
        '</div>' +
        '<div class="gen-ctl">' + (d.type === 'switch' ? swHtml(d) : segHtml(d)) + '</div>' +
        '</div>').join('') +
      '</div>';
  });

  /* 数据与本机存储：只有概况 + 4 个动作，不展示任何业务正文 */
  h += '<div class="gen-group"><div class="gen-gtitle">数据与本机存储</div>' +
    '<div class="store-box" id="storeInfo">正在读取本机存储概况…</div>' +
    '<div class="store-acts">' +
    '<button class="btn btn-ghost" id="btnSaveNow">立即保存当前任务</button>' +
    '<button class="btn btn-ghost danger" id="btnClearTasks">清除本机任务缓存</button>' +
    '<button class="btn btn-ghost danger" id="btnClearKeys">清除模型配置与 API Key</button>' +
    '<button class="btn btn-ghost" id="btnResetUi">恢复默认界面设置</button>' +
    '</div></div>';

  /* 关于 */
  h += '<div class="gen-group"><div class="gen-gtitle">关于</div>' +
    '<div class="gen-row"><div class="gen-main">' +
    '<div class="gen-label">应用名称</div>' +
    '<div class="gen-hint">PFMEA智能分析助手 — 基于作业指导票的 PFMEA 生成、失效分析与一致性校核</div>' +
    '</div></div>' +
    '<div class="gen-row"><div class="gen-main">' +
    '<div class="gen-label">当前版本</div>' +
    '<div class="gen-hint">v' + esc(APP_VERSION) + '（' + esc(APP_VERSION_DATE) + '）</div>' +
    '</div><div class="gen-ctl"><button class="btn btn-ghost btn-mini" id="btnGotoVer">查看版本记录</button></div></div>' +
    '<div class="gen-row"><div class="gen-main">' +
    '<div class="gen-label">适用范围</div>' +
    '<div class="gen-hint">汽车零部件 / 家电制造的过程 FMEA 编制辅助；输入为作业指导票、PFMEA 空白模板与可选历史 PFMEA、当前 PFMEA。</div>' +
    '</div></div>' +
    '<div class="gen-row"><div class="gen-main">' +
    '<div class="gen-label">使用边界</div>' +
    '<div class="gen-hint">只生成辅助初稿，S 严重度为建议值须人工确认，O/D/AP/RPN 不自动评分；不替代工程师作最终风险判断，导出前须完成人工审核。</div>' +
    '</div></div>' +
    '</div>';

  box.innerHTML = h;
  bindGeneral();
  refreshStoreInfo();
}

function refreshStoreInfo() {
  const el = document.getElementById('storeInfo');
  if (!el) return;
  setStorageInfo().then(i => {
    if (!document.getElementById('storeInfo')) return;
    el.innerHTML =
      '已保存任务 <b>' + i.tasks + '</b> 个 · 当前任务文件 <b>' + i.files + '</b> 个 · PFMEA 建议行 <b>' + i.rows + '</b> 行<br>' +
      '模型条目 <b>' + i.modelCount + '</b> 个 · 本次会话密钥 <b>' + i.keyCount + '</b> 个' +
      (i.usage ? ' · 浏览器已用约 <b>' + i.usage + '</b>' + (i.quota ? '（配额 ' + i.quota + '）' : '') : '') +
      '<br>任务数据存于 IndexedDB，设置项存于 localStorage，密钥只存于 sessionStorage（关闭标签页即失效）。';
  }).catch(e => {
    if (el) el.textContent = '读取存储概况失败：' + ((e && e.message) || e);
  });
}

function bindGeneral() {
  const box = document.getElementById('genList');
  if (!box) return;

  box.querySelectorAll('[data-sw]').forEach(inp => {
    inp.onchange = () => {
      const k = inp.dataset.sw;
      const ok = setSet(k, inp.checked);
      if (!ok) { inp.checked = !inp.checked; return; }
      const d = SET_INDEX[k];
      toast('已' + (inp.checked ? '开启' : '关闭') + '：' + (d ? d.label : k) + '（已保存到本机浏览器）', 'ok');
      if (k === 'ui.showHints' || k === 'ui.density' || k === 'ui.fontSize') {
        try { renderAll(); } catch (e) { }
      }
    };
  });

  box.querySelectorAll('[data-seg]').forEach(seg => {
    const k = seg.dataset.seg;
    seg.querySelectorAll('[data-segv]').forEach(btn => {
      btn.onclick = () => {
        const ok = setSet(k, btn.dataset.segv);
        if (!ok) return;
        seg.querySelectorAll('[data-segv]').forEach(b => b.classList.toggle('on', b === btn));
        const d = SET_INDEX[k];
        toast('已设为' + (d ? d.label : '') + '：' + btn.textContent + '（已保存到本机浏览器）', 'ok');
        try { renderAll(); } catch (e) { }
      };
    });
  });

  const save = document.getElementById('btnSaveNow');
  if (save) save.onclick = async () => {
    const ok = saveTask(true);
    await flushSave();
    if (State.saveError) toast('保存失败：' + State.saveError, 'err');
    else toast('当前任务已保存到本机数据库（' + fmtWhen(State.task.updatedAt) + '）', 'ok');
    try { renderTaskList(); } catch (e) { }
    refreshStoreInfo();
  };

  const clrT = document.getElementById('btnClearTasks');
  if (clrT) clrT.onclick = () => {
    modalConfirm('清除本机所有任务缓存？',
      '将删除本机 IndexedDB 中保存的<b>全部任务</b>（文件清单、解析结果、PFMEA 初稿、人工确认与审核意见、校核结果）。' +
      '<br><br>影响范围：<b>仅本机浏览器</b>；已导出的 xlsx 文件、企业模板、作业指导票原件都不受影响。' +
      '<br>设置项与模型配置<b>不会</b>被清除。此操作<b>不可撤销</b>，建议先导出需要保留的结果。',
      async () => {
        const r = await clearAllTasks();
        if (!r.ok) { toast('清除失败：' + r.reason, 'err'); return; }
        toast('已清除本机 ' + r.n + ' 个任务，当前为新的空白任务', 'ok');
        try { renderAll(); } catch (e) { }
        refreshStoreInfo();
      }, '确认清除', true);
  };

  const clrK = document.getElementById('btnClearKeys');
  if (clrK) clrK.onclick = () => {
    modalConfirm('清除模型配置与 API Key？',
      '将删除本机保存的<b>全部自定义模型配置</b>（接口地址、模型名称、温度、超时等）以及本次会话中的 <b>API Key</b>，' +
      '当前模型会回落到内置的云模型代理（未配置时不可用）。' +
      '<br><br>影响范围：<b>仅本机浏览器</b>；任务数据、解析结果、PFMEA 内容与导出文件<b>不受影响</b>。' +
      '清除后需重新填写才能再用自定义接口。',
      () => {
        const n = clearAllModels();
        toast('已清除 ' + n + ' 个自定义模型配置与全部 API Key，当前使用内置云模型', 'ok');
        try { mmOpen(mdlActiveId(), true); aiInitBar(); aiInitBar(true); } catch (e) { }
        refreshStoreInfo();
      }, '确认清除', true);
  };

  const rst = document.getElementById('btnResetUi');
  if (rst) rst.onclick = () => {
    modalConfirm('恢复默认界面设置？',
      '将字体大小、表格密度、辅助说明、侧栏默认状态恢复为默认值；<b>工作习惯与 AI 辅助行为开关保持不变</b>，任务数据不受影响。',
      () => {
        setResetUi();
        renderGeneral();
        try { renderAll(); } catch (e) { }
        toast('界面设置已恢复默认（任务数据与模型配置未改动）', 'ok');
      }, '恢复默认', false);
  };

  const gv = document.getElementById('btnGotoVer');
  if (gv) gv.onclick = () => setSecSwitch('version');
}

/* 清除全部任务：逐条从 IndexedDB 删除，并清空索引与最近任务 id */
async function clearAllTasks() {
  let n = 0;
  try {
    const metas = await listTasks();
    for (const m of metas) {
      await idbDelTask(m.id);
      n++;
    }
    try { await idbDo('tasks', 'readwrite', st => st.clear()); } catch (e) { }
    try { await idbDo('index', 'readwrite', st => st.clear()); } catch (e) { }
    lsDel('pfmea_task_index_v1');
    lsDel('pfmea_last_task_v1');
    lsDel('pfmea_assistant_task_v1');
    lsDel('pfmea_assistant_task_v1_fallback');
    /* 内存里也换成新任务，避免当前页还停在被删的任务上 */
    State.task = newTask();
    State.ui = defaultUi();
    State.saveError = '';
    return { ok: true, n };
  } catch (e) {
    return { ok: false, reason: (e && e.message) || String(e) };
  }
}

/* 清除全部自定义模型（内置云模型保留） */
function clearAllModels() {
  let n = 0;
  const all = mdlAll().filter(m => !m.builtin);
  all.forEach(m => { if (mdlDelete(m.id)) n++; });
  mdlSetActive('cloud:builtin');
  try { mdlKeyClear(); } catch (e) { }
  try { sessionStorage.removeItem('pfmea_model_keys_v1'); } catch (e) { }
  return n;
}

/* ---------- 事件绑定 ---------- */
function bindSettings() {
  const btn = document.getElementById('btnSettings');
  if (btn) btn.onclick = () => setOpen('model');

  const nav = document.getElementById('setNav');
  if (nav) nav.addEventListener('click', e => {
    const b = e.target.closest('[data-setsec]');
    if (!b) return;
    setSecSwitch(b.dataset.setsec, false);
  });

  const x = document.getElementById('setClose');
  if (x) x.onclick = setClose;
  const done = document.getElementById('setDone');
  if (done) done.onclick = setClose;

  /* 点遮罩关闭：只有点在遮罩本身（不在弹窗内）才关 */
  const m = document.getElementById('settingsModal');
  if (m) m.addEventListener('mousedown', e => {
    if (e.target === m) setClose();
  });

  /* Esc：设置弹窗优先关闭（比普通弹窗更高优先级由脚本顺序保证） */
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const sm = document.getElementById('settingsModal');
    if (sm && !sm.classList.contains('hidden')) {
      /* 若内部还有确认弹窗，先关它 */
      const cm = document.getElementById('modal');
      if (cm && !cm.classList.contains('hidden')) return;
      e.preventDefault();
      setClose();
    }
  });
}
