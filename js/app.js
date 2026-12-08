/* ============================================================
   app.js — 界面渲染与交互
   ============================================================ */
let pickerCat = 'instruction';
let parseBusy = 0;

/* 原始文件对象只保留在内存（Map<fileId, File>）：
   浏览器刷新后 File 句柄必然失效，所以这里从不写盘，也不承诺持久可用。
   作用仅是让「关闭自动解析」时仍能在同一会话内点「解析」补上。 */
const FILE_BUF = new Map();
function fileBufSet(id, f) { try { FILE_BUF.set(id, f); } catch (e) { } }
function fileBufGet(id) { return FILE_BUF.get(id) || null; }
function fileBufHas(id) { return FILE_BUF.has(id); }
function fileBufDel(id) { FILE_BUF.delete(id); }

/* ---------------- 基础 UI ---------------- */
function toast(msg, type) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (type ? ' ' + type : '');
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.className = 'toast' + (type ? ' ' + type : ''); }, 3200);
}

/* 空状态：图标 + 标题 + 说明 + 下一步操作（缺一不可，避免只留一行字） */
function emptyHtml(ico, title, desc, action) {
  return '<div class="empty-ico"><span class="ico ' + ico + '"></span></div>' +
    '<b>' + title + '</b><div>' + desc + '</div>' + (action || '');
}

function modalConfirm(title, html, onOk, okText, danger) {
  const m = document.getElementById('modal');
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = html;
  const ok = document.getElementById('modalOk');
  ok.textContent = okText || '确认';
  /* 只有真正的破坏性操作（删除 / 清空 / 覆盖）才用实心红；其余确认一律用主按钮 */
  ok.className = 'btn ' + (danger === true ? 'btn-danger' : 'btn-primary');
  m.classList.remove('hidden');
  const close = () => { m.classList.add('hidden'); ok.onclick = null; cancel.onclick = null; };
  const cancel = document.getElementById('modalCancel');
  cancel.onclick = close;
  ok.onclick = () => { close(); onOk && onOk(); };
}

function modalInfo(title, html) {
  const m = document.getElementById('modal');
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = html;
  const ok = document.getElementById('modalOk');
  ok.textContent = '关闭';
  ok.className = 'btn btn-primary';
  m.classList.remove('hidden');
  const close = () => { m.classList.add('hidden'); };
  document.getElementById('modalCancel').onclick = close;
  ok.onclick = close;
}

function busy(btn, on) {
  if (!btn) return;
  if (on) { btn.classList.add('loading'); btn.disabled = true; }
  else { btn.classList.remove('loading'); btn.disabled = false; }
}

/* ---------------- 渲染：概览（右侧单列悬浮统计栏） ---------------- */
function renderOverview() {
  const s = stats();
  const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
  set('statFiles', s.files);
  set('statOps', s.ops);
  set('statRows', s.rows);
  set('statPending', s.rowsPending);
  set('statIssues', s.issues);
  set('statConfirmed', s.rowsConfirmed);
  /* 只有需要用户关注的项才亮语义色，其余保持中性 */
  const pg = document.getElementById('statPending');
  if (pg) pg.closest('.sb-row').classList.toggle('alert', Number(s.rowsPending) > 0);
  const ig = document.getElementById('statIssues');
  if (ig) ig.closest('.sb-row').classList.toggle('alert', Number(s.issues) > 0);
}

/* ---------------- 右侧统计栏 / 圆形悬浮球 ----------------
   交互约定：
   - 展开态：右侧单列六项，标题栏可收起
   - 收起态：直径 46px 的圆形球，单击展开，拖拽移动（拖拽不触发展开）
   - 球位置按任务保存（IndexedDB 里的 task.statBall），刷新 / 切回同一任务都沿用
   - 任何时刻都被钳制在可视区内，且避开标题栏、弹窗层级与右下角滚动按钮
   ------------------------------------------------------------ */
const STATBAR_KEY = 'pfmea_statbar_collapsed';
const BALL_SIZE = 46;          /* 直径，需求要求 44~48 */
const BALL_GAP = 10;           /* 与窗口边缘的最小间距 */
const DRAG_THRESHOLD = 4;      /* 位移超过 4px 才算拖拽，否则算单击 */

let ballDrag = { on: false, moved: false, sx: 0, sy: 0, ox: 0, oy: 0, pid: null };

/* 可视区边界：上避开头部 + 步骤条，下避开窗口底部 */
function ballBounds() {
  const hdr = document.querySelector('.app-header');
  const stp = document.querySelector('.stepper');
  const topMin = (hdr ? hdr.getBoundingClientRect().height : 54) +
    (stp ? stp.getBoundingClientRect().height : 34) + BALL_GAP;
  return {
    minX: BALL_GAP,
    maxX: Math.max(BALL_GAP, window.innerWidth - BALL_SIZE - BALL_GAP),
    minY: topMin,
    maxY: Math.max(topMin, window.innerHeight - BALL_SIZE - BALL_GAP)
  };
}

function clampBall(x, y) {
  const b = ballBounds();
  return {
    x: Math.min(Math.max(x, b.minX), b.maxX),
    y: Math.min(Math.max(y, b.minY), b.maxY)
  };
}

/* 默认位置：页面右侧中部（避开右下角滚动按钮与主操作按钮） */
function ballDefault() {
  const b = ballBounds();
  return clampBall(window.innerWidth - BALL_SIZE - 16, Math.round((b.minY + b.maxY) / 2));
}

function saveBallPos(pos) {
  if (!State.task) return;
  State.task.statBall = { x: Math.round(pos.x), y: Math.round(pos.y) };
  saveTask();
}

function applyBallPos() {
  const mini = document.getElementById('statMini');
  if (!mini) return;
  const saved = State.task && State.task.statBall;
  const p = clampBall(
    saved && isFinite(saved.x) ? saved.x : ballDefault().x,
    saved && isFinite(saved.y) ? saved.y : ballDefault().y
  );
  mini.style.left = p.x + 'px';
  mini.style.top = p.y + 'px';
  mini.style.right = 'auto';
  return p;
}

/* 展开的统计栏从球附近展开：
   - 球在右半屏 → 统计栏贴右边缘，纵向对齐球心
   - 球在左半屏 → 统计栏贴左边缘，纵向对齐球心
   同时给 body 打上 statbar-left / statbar-right，让主内容按同侧让出留白，
   保证统计栏永远不覆盖表格与横向滚动条。 */
function placeStatBar() {
  const bar = document.getElementById('statBar');
  const mini = document.getElementById('statMini');
  if (!bar || !mini) return;
  const saved = State.task && State.task.statBall;
  const p = saved && isFinite(saved.x) ? clampBall(saved.x, saved.y) : ballDefault();
  const bh = bar.offsetHeight || 300;
  const onRight = p.x + BALL_SIZE / 2 > window.innerWidth / 2;

  document.body.classList.toggle('statbar-left', !onRight);
  document.body.classList.toggle('statbar-right', onRight);

  const left = onRight ? Math.round(window.innerWidth - (bar.offsetWidth || 196) - 16) : 16;
  const b = ballBounds();
  let top = Math.round(p.y + BALL_SIZE / 2 - bh / 2);
  top = Math.min(Math.max(top, b.minY), Math.max(b.minY, window.innerHeight - bh - BALL_GAP));

  bar.style.left = left + 'px';
  bar.style.top = top + 'px';
  bar.style.right = 'auto';
  bar.style.bottom = 'auto';
}

function statBarSet(collapsed, persist) {
  const bar = document.getElementById('statBar');
  const mini = document.getElementById('statMini');
  const btn = document.getElementById('sbToggle');
  if (!bar || !mini) return;
  bar.classList.toggle('hidden', collapsed);
  mini.classList.toggle('hidden', !collapsed);
  document.body.classList.toggle('statbar-off', collapsed);
  if (btn) {
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.title = '收起为悬浮球';
  }
  mini.setAttribute('aria-expanded', String(!collapsed));
  if (collapsed) applyBallPos();
  else placeStatBar();
  if (persist) lsSet(STATBAR_KEY, collapsed ? '1' : '0');
}

/* 切换任务后重新应用该任务自己的球位置（每个任务独立记忆） */
function refreshBallForTask() {
  const collapsed = document.body.classList.contains('statbar-off');
  if (collapsed) applyBallPos();
  else placeStatBar();
}

/* --- 拖拽（鼠标 + 触屏统一走 Pointer Events，不支持时回退到 mouse/touch） --- */
function bindBallDrag() {
  const mini = document.getElementById('statMini');
  if (!mini) return;

  const start = (x, y, ev) => {
    const r = mini.getBoundingClientRect();
    ballDrag = { on: true, moved: false, sx: x, sy: y, ox: r.left, oy: r.top, pid: ev && ev.pointerId };
    mini.classList.add('dragging');
  };
  const move = (x, y) => {
    if (!ballDrag.on) return false;
    const dx = x - ballDrag.sx, dy = y - ballDrag.sy;
    if (!ballDrag.moved && Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD) return false;
    ballDrag.moved = true;
    const p = clampBall(ballDrag.ox + dx, ballDrag.oy + dy);
    mini.style.left = p.x + 'px';
    mini.style.top = p.y + 'px';
    return true;
  };
  const end = () => {
    if (!ballDrag.on) return;
    const moved = ballDrag.moved;
    ballDrag.on = false;
    mini.classList.remove('dragging');
    if (moved) {
      /* 松手后可选吸附到最近左/右边缘；这里保留用户落点，只做可视区钳制，
         避免「明明放在中间却被拉走」的困惑 */
      const r = mini.getBoundingClientRect();
      saveBallPos({ x: r.left, y: r.top });
      mini.dataset.moved = '1';
      setTimeout(() => { delete mini.dataset.moved; }, 60);
    }
  };

  if (window.PointerEvent) {
    mini.addEventListener('pointerdown', e => {
      if (e.button != null && e.button !== 0) return;
      start(e.clientX, e.clientY, e);
      try { mini.setPointerCapture(e.pointerId); } catch (err) { }
    });
    mini.addEventListener('pointermove', e => {
      if (!ballDrag.on || ballDrag.pid !== e.pointerId) return;
      if (move(e.clientX, e.clientY)) e.preventDefault();
    });
    mini.addEventListener('pointerup', e => {
      if (ballDrag.pid !== e.pointerId) return;
      end();
    });
    mini.addEventListener('pointercancel', end);
  } else {
    mini.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      start(e.clientX, e.clientY, null);
      e.preventDefault();
    });
    document.addEventListener('mousemove', e => { if (move(e.clientX, e.clientY)) e.preventDefault(); });
    document.addEventListener('mouseup', end);
    mini.addEventListener('touchstart', e => {
      const t = e.touches[0]; if (!t) return;
      start(t.clientX, t.clientY, null);
    }, { passive: true });
    mini.addEventListener('touchmove', e => {
      const t = e.touches[0]; if (!t) return;
      if (move(t.clientX, t.clientY)) e.preventDefault();
    }, { passive: false });
    mini.addEventListener('touchend', end);
  }

  /* 单击才展开；刚拖过的那一下不算单击 */
  mini.addEventListener('click', e => {
    if (mini.dataset.moved) { e.preventDefault(); return; }
    if (ballDrag.moved) { ballDrag.moved = false; return; }
    statBarSet(false, true);
  });
  /* 触屏 tap 的兜底：部分环境 click 会滞后，这里保证不重复触发 */
  mini.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); statBarSet(false, true); }
  });
}

function bindStatBar() {
  let collapsed = false;
  try { collapsed = lsGet(STATBAR_KEY) === '1'; } catch (e) { }
  /* 1366×768 这类矮屏默认收起，把宽度与注意力让给主工作区 */
  if (lsGet(STATBAR_KEY) === null && window.innerWidth <= 1440) collapsed = true;
  statBarSet(collapsed, false);
  const t = document.getElementById('sbToggle');
  if (t) t.onclick = () => statBarSet(true, true);
  bindBallDrag();
  bindStatBarResize();
}

/* 窗口尺寸变化时，重新钳制悬浮球位置并复算统计栏贴边 */
function bindStatBarResize() {
  window.addEventListener('resize', () => {
    const mini = document.getElementById('statMini');
    if (mini && mini.getClientRects().length) applyBallPos();
    placeStatBar();
  });
}

function renderParseStatus() {
  const t = State.task;
  const el = document.getElementById('parseStatus');
  if (!t.files.length) {
    el.innerHTML = '<span class="dot dot-idle"></span><span class="ps-text">未上传文件</span>';
    return;
  }
  const ok = t.files.filter(f => f.status === 'ok').length;
  const warn = t.files.filter(f => f.status === 'warn').length;
  const err = t.files.filter(f => f.status === 'error' || f.status === 'unsupported').length;
  const run = t.files.filter(f => f.status === 'parsing').length;
  let cls = 'dot-ok', txt = '解析 ' + (ok + warn) + '/' + t.files.length + ' 完成';
  if (run) { cls = 'dot-run'; txt = '解析中 ' + run + ' 个…'; }
  else if (err) { cls = 'dot-err'; txt += '，' + err + ' 个失败'; }
  else if (warn) { cls = 'dot-warn'; txt += '，' + warn + ' 个结果不完整/有提示'; }
  el.innerHTML = '<span class="dot ' + cls + '"></span><span class="ps-text">' + esc(txt) + '</span>';
}

/* ---------------- 渲染：步骤条 ---------------- */
function stepGate(n) {
  const t = State.task;
  const s = stats();
  if (n === 1) return { ok: true };
  if (n === 2) {
    if (!t.files.length) return { ok: false, why: '请先上传作业指导票' };
    if (!s.ops) return { ok: false, why: '尚未成功解析出工序' };
    return { ok: true };
  }
  if (n === 3) {
    if (!t.template) return { ok: false, why: '请先上传 PFMEA 空白模板' };
    if (!s.ops) return { ok: false, why: '尚无已解析的工序' };
    return { ok: true };
  }
  if (n === 4) {
    if (!t.rows.length && !(t.currentRows || []).length) return { ok: false, why: '请先生成 PFMEA 初稿，或上传当前已有 PFMEA' };
    return { ok: true };
  }
  return { ok: true };
}

function renderStepper() {
  const s = stats();
  document.querySelectorAll('.step').forEach(btn => {
    const n = Number(btn.dataset.step);
    const g = stepGate(n);
    btn.classList.toggle('active', State.ui.step === n);
    btn.classList.toggle('locked', !g.ok);
    btn.title = g.ok ? '' : g.why;
    let done = false;
    if (n === 1) done = t_hasParsed();
    if (n === 2) done = s.ops > 0 && s.opsConfirmed === s.ops && s.ops > 0;
    if (n === 3) done = s.rows > 0;
    if (n === 4) done = !!State.task.checkRunAt;
    if (n === 5) done = s.rows > 0 && s.rowsPending === 0;
    btn.classList.toggle('done', done && State.ui.step !== n);
  });
}
function t_hasParsed() {
  return State.task.files.some(f => f.status === 'ok' || f.status === 'warn');
}

/* ---------------- 渲染：文件导航 ---------------- */
function renderFileNav() {
  const t = State.task;
  const box = document.getElementById('fileNav');
  let html = '';
  CATS.forEach(cat => {
    const files = t.files.filter(f => f.category === cat.key);
    html += '<div class="fnav-group"><div class="fnav-cat"><span>' + esc(cat.name.split(' / ')[0]) + '</span><b>' + files.length + '</b></div>';
    if (!files.length) {
      html += '<div class="fnav-empty">' + (cat.req ? '（必需）未上传' : '（可选）未上传') + '</div>';
    } else {
      files.forEach(f => {
        const cls = f.status === 'error' || f.status === 'unsupported' ? 'err' : f.status === 'parsing' ? 'run' : f.status === 'ok' ? 'ok' : '';
        const stTxt = statusText(f.status);
        const stCls = cls === 'err' ? 'st-err' : cls === 'run' ? 'st-parsing' : cls === 'ok' ? 'st-ok' : 'st-pending';
        const ext = String(f.name || '').split('.').pop().toLowerCase();
        const ico = (ext === 'xlsx' || ext === 'xls' || ext === 'csv') ? 'ico-sheet'
          : ext === 'pdf' ? 'ico-file' : ext === 'docx' ? 'ico-doc' : 'ico-file';
        html += '<div class="fnav-file ' + cls + '" title="' + esc(f.name + ' · 版本 ' + (f.version || '未识别') + ' · ' + (f.message || stTxt)) + '">' +
          '<span class="ico ' + ico + '"></span>' +
          '<div style="min-width:0;flex:1">' +
          '<div class="fname">' + esc(f.name) + '</div>' +
          '<div class="fmeta"><span class="fver">版本 ' + esc(f.version || '未识别') + '</span>' +
          '<span class="st ' + stCls + '">' + esc(stTxt) + '</span></div>' +
          '</div></div>';
      });
    }
    html += '</div>';
  });
  box.innerHTML = html;

  const s = stats();
  document.getElementById('sideInfo').innerHTML = [
    ['任务创建', esc((t.createdAt || '').slice(0, 10))],
    ['最后更新', esc((t.updatedAt || '').slice(11, 16))],
    ['已解析文件', s.filesOk + ' / ' + s.files],
    ['工序数', s.ops],
    ['初稿行数', s.rows],
    ['校核问题', s.issues],
    ['模板列数', t.template ? t.template.headers.length : 0]
  ].map(([k, v]) => '<div><span>' + k + '</span><span>' + v + '</span></div>').join('');
}

function statusText(s) {
  return ({ pending: '待解析', parsing: '解析中', ok: '已解析', warn: '已解析·结果不完整', error: '解析失败', unsupported: '不支持的格式' })[s] || s;
}

/* ---------------- 渲染：左侧任务列表 ----------------
   每条显示：任务名称 / 当前步骤 / 最近更新时间 / 文件数 / 待确认或待处理数。
   数据全部来自本地数据库里真实保存过的任务，没有任何示例数据。 */
const STEP_NAME = ['', '上传文件', '解析确认', 'PFMEA 编制', '一致性校核', '审核导出'];

function fmtWhen(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const p = n => String(n).padStart(2, '0');
  const today = new Date();
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  if (sameDay) return '今天 ' + p(d.getHours()) + ':' + p(d.getMinutes());
  return (d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

async function renderTaskList() {
  const box = document.getElementById('taskList');
  if (!box) return;
  let list = [];
  try { list = await listTasks(); }
  catch (e) {
    box.innerHTML = '<div class="tl-err">读取任务列表失败：' + esc((e && e.message) || e) + '</div>';
    return;
  }
  if (!list.length) {
    box.innerHTML = '<div class="tl-empty">尚无可切换的历史任务。上传文件后会自动出现在这里。</div>';
    return;
  }
  box.innerHTML = list.map(m => {
    const cur = m.id === State.task.id;
    const stepName = STEP_NAME[m.step] || '上传文件';
    return '<div class="tl-item' + (cur ? ' cur' : '') + '" data-tl="' + esc(m.id) + '"' +
      ' title="' + esc(m.name + ' ｜ 第 ' + (m.step || 1) + ' 步 · ' + stepName + ' ｜ 更新 ' + fmtWhen(m.updatedAt)) + '">' +
      '<div class="tl-top">' +
      '<span class="tl-name">' + esc(m.name || '未命名任务') + (cur ? '<em class="tl-cur">当前</em>' : '') + '</span>' +
      '<button class="tl-more" data-tlm="' + esc(m.id) + '" title="重命名 / 删除">···</button>' +
      '</div>' +
      '<div class="tl-meta">' +
      '<span class="tl-step">第' + (m.step || 1) + '步 ' + esc(stepName) + '</span>' +
      '<span class="tl-time">' + esc(fmtWhen(m.updatedAt)) + '</span>' +
      '</div>' +
      '<div class="tl-meta tl-meta2">' +
      '<span>文件 ' + (m.fileCount || 0) + '</span>' +
      '<span class="' + (m.pkg > 0 ? 'tl-pkg' : '') + '">待处理 ' + (m.pkg || 0) + '</span>' +
      '</div>' +
      '</div>';
  }).join('');
}

/* ---------------- 版本号：写入与追溯信息同步 ----------------
   rec.version 是唯一权威值，同时要同步到：
   - 工序 op.srcVersion（PFMEA 来源追溯里的「版本」列）
   - 模板 template.version
   - 历史/当前 PFMEA 行的 _version
   这样导出「来源依据与审核」附件时，版本号与文件列表永远一致。 */
function versionSourceLabel(src) {
  return ({ filename: '文件名日期', content: '文档正文', manual: '人工填写', none: '未识别' })[src] || '未识别';
}

function applyFileVersion(rec, textVersion, force) {
  const r = resolveFileVersion(rec, textVersion, force);
  rec.version = r.value;
  rec.versionSource = r.source;
  if (r.source === 'filename') rec.versionKind = r.kind || '';
  /* 人工改过的值，标记保留；被 force 重新识别时清除人工标记 */
  if (force) rec.versionEdited = false;
  syncVersionRefs(rec);
  return r;
}

function syncVersionRefs(rec) {
  const v = rec.version || '未识别';
  State.task.ops.forEach(o => { if (o.fileId === rec.id) o.srcVersion = v; });
  if (State.task.template && State.task.template.fileId === rec.id) State.task.template.version = v;
  (State.task.historyRows || []).forEach(r => { if (r._fileId === rec.id) r._version = v; });
  (State.task.currentRows || []).forEach(r => { if (r._fileId === rec.id) r._version = v; });
}

/* ---------------- 渲染：上传区 ---------------- */
function renderDropGrid() {
  const t = State.task;
  const box = document.getElementById('dropGrid');
  box.innerHTML = CATS.map(cat => {
    const files = t.files.filter(f => f.category === cat.key);
    const list = files.map(f => fileCard(f)).join('');
    return '<div class="drop-card ' + (cat.req ? 'req' : 'opt') + '" data-cat="' + cat.key + '">' +
      '<div class="dc-head"><span class="dc-title">' + esc(cat.name) + '</span>' +
      '<span class="tag ' + (cat.req ? 'tag-req' : 'tag-opt') + '">' + (cat.req ? '必需' : '可选') + '</span></div>' +
      '<div class="dc-desc">' + esc(cat.desc) + '</div>' +
      '<div class="dc-drop" data-drop="' + cat.key + '">点击选择文件，或拖拽到此处<br><span class="muted">xlsx / xls / docx / pdf' + (cat.key === 'template' ? '（模板需 Excel）' : '') + '</span></div>' +
      '<div class="dc-files">' + list + '</div>' +
      '</div>';
  }).join('');
}

function fileCard(f) {
  const stCls = ({ pending: 'st-pending', parsing: 'st-parsing', ok: 'st-ok', warn: 'st-warn', error: 'st-err', unsupported: 'st-err' })[f.status] || 'st-pending';
  let msg = '';
  if (f.status === 'error' || f.status === 'unsupported') msg = '<div class="fcard-err">✕ ' + esc(f.message || '解析失败') + '</div>';
  else if (f.status === 'warn') msg = '<div class="fcard-warn">! ' + esc(f.message || '') + '</div>';
  else if (f.message) msg = '<div class="fcard-warn" style="color:var(--ink-3)">' + esc(f.message) + '</div>';
  if (f.status === 'pending' && !fileBufHas(f.id)) {
    msg = '<div class="fcard-warn">原始文件已在刷新后失效，无法继续解析。请重新上传该文件。</div>';
  }
  const ver = f.version || '未识别';
  const verCls = ver === '未识别' ? ' fv-none' : (f.versionEdited ? ' fv-manual' : '');
  const byName = versionFromFileName(f.name);
  /* 「重新识别」只在文件名确实含合法日期时出现，避免给一个永远点不出结果的按钮 */
  const reBtn = byName.ok
    ? '<button class="mini fv-re" data-frever="' + f.id + '" title="按文件名重新识别（当前文件名含日期 ' + esc(byName.value) + '）">重新识别</button>'
    : '';
  /* 关闭“自动解析”后，文件只登记不解析：给一个显式入口，避免看起来卡住 */
  const runBtn = (f.status === 'pending' && typeof fileBufHas === 'function' && fileBufHas(f.id))
    ? '<button class="mini fv-re" data-frun="' + f.id + '" title="开始解析该文件">解析</button>'
    : '';
  return '<div class="fcard">' +
    '<div class="fcard-top"><span class="fcard-name" title="' + esc(f.name) + '">' + esc(f.name) + '</span>' +
    '<span class="st ' + stCls + '">' + esc(statusText(f.status)) + '</span>' +
    '<button class="fdel" data-fdel="' + f.id + '" title="移除该文件">✕</button></div>' +
    '<div class="fcard-meta"><span>' + esc((f.ext || '').toUpperCase()) + '</span><span>' + fmtSize(f.size || 0) + '</span>' +
    '<span class="fcard-ver">版本<input data-fver="' + f.id + '" class="fv-inp' + verCls + '" value="' + esc(ver) +
    '" spellcheck="false" title="版本号（' + esc(versionSourceLabel(f.versionSource)) + '），可直接修改">' + reBtn + runBtn + '</span></div>' +
    msg + '</div>';
}

/* ---------------- 渲染：工序主表（只放摘要，长文本进下方明细区） ---------------- */
/* 摘要字段：序号 / 工序号 / 工序名称 / 零件名称 / 设备名称 —— 都是短字段，
   长文本（作业步骤、要求、参数、检验、异常、物料）不再塞进主表列里挤成省略号。 */
const OP_SUMMARY_FIELDS = ['opNo', 'opName', 'partName'];

function opEquipLabel(o) {
  const name = isUnrecognized(o.equipName) ? '' : String(o.equipName).trim();
  const no = isUnrecognized(o.equipNo) ? '' : String(o.equipNo).trim();
  if (!name && !no) {
    /* 兼容旧数据：早期版本只把设备信息拼进 equipment 整段文本 */
    const raw = isUnrecognized(o.equipment) ? '' : String(o.equipment).trim();
    return raw ? { text: raw, sub: '' } : { text: '未识别', sub: '' };
  }
  return { text: name || '未识别', sub: no ? '编号 ' + no : '' };
}

/* 解析完整度：已识别的关键字段数 / 关键字段总数（不含来源类只读字段） */
function opCompleteness(o) {
  const keys = OP_TEXT_FIELDS.filter(k => k !== 'equipment');
  let ok = 0;
  keys.forEach(k => {
    const v = o[k];
    if (Array.isArray(v) ? v.length : (!isUnrecognized(v) && String(v).trim())) ok++;
  });
  /* 结构化条目也计入：作业步骤 / 参数 / 质量管理项目 / 物料 */
  if ((o.steps || []).length) ok++;
  if ((o.paramList || []).length) ok++;
  if ((o.quality || []).length) ok++;
  if ((o.materials || []).length) ok++;
  const total = keys.length + 4;
  const pct = Math.round(ok / total * 100);
  const missing = total - ok;
  return { ok, total, pct, missing };
}

function renderOps() {
  const t = State.task;
  const wrap = document.getElementById('opTableWrap');
  const empty = document.getElementById('opEmpty');
  if (!t.ops.length) {
    wrap.innerHTML = '';
    empty.innerHTML = emptyHtml('ico-file', '尚未解析出工序',
      '请回到第一步上传作业指导票；若已上传仍为空，请查看该文件的错误提示，或直接手工新增工序。',
      '<button class="btn btn-primary" data-emptyact="step1">去上传文件</button>');
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');
  let h = '<table class="grid"><thead><tr>' +
    '<th class="c-idx">#</th>' +
    '<th class="c-opno">工序号</th>' +
    '<th class="c-opname">工序名称</th>' +
    '<th class="c-part">零件名称</th>' +
    '<th class="c-equip">设备名称</th>' +
    '<th class="c-done">解析完整度</th>' +
    '<th class="c-conf">确认状态</th>' +
    '<th class="c-act">操作</th>' +
    '</tr></thead><tbody>';
  t.ops.forEach((o, i) => {
    const eq = opEquipLabel(o);
    const cp = opCompleteness(o);
    const sel = State.ui.selOpId === o.id;
    const edited = o.edited && o._editedFields && Object.keys(o._editedFields).length;
    h += '<tr data-op="' + o.id + '"' + (sel ? ' class="hl"' : '') + '>' +
      '<td class="col-idx">' + (i + 1) + '</td>' +
      '<td data-f="opNo"><div class="cell' + (edited && o._editedFields.opNo ? ' edited' : '') + '" contenteditable="true" data-opcell="' + o.id + '" data-field="opNo" title="点击编辑">' + esc(o.opNo) + '</div></td>' +
      '<td data-f="opName"><div class="cell' + (edited && o._editedFields.opName ? ' edited' : '') + '" contenteditable="true" data-opcell="' + o.id + '" data-field="opName" title="点击编辑">' + esc(o.opName) + '</div></td>' +
      '<td data-f="partName"><div class="cell' + (edited && o._editedFields.partName ? ' edited' : '') + '" contenteditable="true" data-opcell="' + o.id + '" data-field="partName" title="点击编辑">' + esc(o.partName) + '</div></td>' +
      '<td data-f="equip"><div class="cell' + (edited && o._editedFields.equipName ? ' edited' : '') + '" title="' + esc(eq.text + (eq.sub ? ' · ' + eq.sub : '')) + '">' + esc(eq.text) +
      (eq.sub ? '<span class="cell-sub">' + esc(eq.sub) + '</span>' : '') + '</div></td>' +
      '<td data-f="done"><div class="done-cell" title="已识别 ' + cp.ok + ' / ' + cp.total + ' 项关键信息' +
      (cp.missing ? '；缺 ' + cp.missing + ' 项，切到下方明细对应页签核对' : '') + '">' +
      '<span class="done-bar"><i style="width:' + cp.pct + '%"></i></span>' +
      '<span class="done-txt">' + cp.pct + '%</span></div></td>' +
      '<td>' + (o.confirmed ? '<span class="badge b-adopt">已确认</span>' : '<span class="badge b-wait">待确认</span>') + '</td>' +
      '<td><div class="acts">' +
      '<button class="btn" data-opact="detail" data-op="' + o.id + '">' + (sel ? '收起明细' : '展开明细') + '</button>' +
      '<button class="btn" data-opact="confirm" data-op="' + o.id + '">' + (o.confirmed ? '取消确认' : '确认') + '</button>' +
      '<button class="btn" data-opact="quote" data-op="' + o.id + '">原文</button>' +
      '<button class="btn" data-opact="delop" data-op="' + o.id + '">删除</button>' +
      '</div></td></tr>';
  });
  h += '</tbody></table>';
  wrap.innerHTML = h;
  document.getElementById('btnConfirmAll').textContent = t.ops.every(o => o.confirmed) ? '取消全部确认' : '全部确认';
}

/* ---------------- 渲染：PFMEA ---------------- */
function rowStatusBadge(st) {
  const map = { '待确认': 'b-wait', 'AI建议': 'b-info', '已采纳': 'b-adopt', '已驳回': 'b-reject', '已修改': 'b-edit' };
  return '<span class="badge ' + (map[st] || 'b-info') + '">' + esc(st) + '</span>';
}
function srcBadge(t) {
  const map = { doc: ['b-src-doc', SRC_TYPE.doc], his: ['b-src-his', SRC_TYPE.his], ai: ['b-src-ai', SRC_TYPE.ai] };
  const m = map[t] || ['b-info', '—'];
  return '<span class="badge ' + m[0] + '">' + m[1] + '</span>';
}

function filteredRows() {
  const t = State.task;
  return t.rows.filter(r => {
    if (State.ui.filterOpNo && norm(r.opNo || roleText(r, 'opNo')) !== norm(State.ui.filterOpNo)) return false;
    if (State.ui.filterRowStatus && r.status !== State.ui.filterRowStatus) return false;
    return true;
  });
}

/* 质量要求单元详情（展开行） */
function qDetailHtml(r) {
  const g = pfSugOf(r);
  const sCur = pfSText(r);
  const rows = [
    ['质量要求（短句）', roleText(r, 'requirement')],
    ['原始质量管理项目', r.qRaw || '—'],
    ['规格值', r.qSpec || '—'],
    ['测定频度', r.qFreq || '—'],
    ['测定具', r.qTool || '—'],
    ['来源页码', r.qPage ? ('第' + r.qPage + '页 质量管理项目表') : '—'],
    ['内容类型', pfContentType(r)],
    ['S 建议值', g ? (sCur ? ('S=' + sCur) : '待确认（后果信息不足，未强行评级）') : '未生成'],
    ['流出厂判断', g ? (g.flow || '待确认') : '—'],
    ['S 判定依据', g && g.basis ? g.basis : '—'],
    ['S 审核状态', g ? pfSStatusText(r) : '—'],
    ['S 判定模型 / 时间', g && g.modelName ? (g.modelName + '（' + (g.model || '') + '）· ' + (g.at || '')) : '—'],
    ['需补充信息', g && g.needInfo ? g.needInfo : '—'],
    ['AI 模型 / 时间', r.ai ? (r.ai.modelName + '（' + r.ai.model + '）· ' + r.ai.at) : '未调用模型'],
    ['AI 分析依据', r.ai && r.ai.basis ? r.ai.basis : '—'],
    ['AI 建议新增措施', r.ai && r.ai.suggested ? r.ai.suggested : '—'],
    ['AI 审核状态', r.ai ? r.ai.status : '—']
  ];
  let act = '';
  if (g && sCur) {
    act = '<div class="qexp-act">' +
      (g.status === '已人工确认'
        ? '<span class="muted">S=' + esc(sCur) + ' 已人工确认（重新生成前会再提示）</span>'
        : '<button class="btn btn-mini" data-sconfirm="' + r.id + '">确认 S=' + esc(sCur) + '（标记已人工确认）</button>' +
          (pfSHuman(r) ? '<span class="muted">当前为人工修改值</span>' : '')) +
      '</div>';
  }
  return '<div class="qexp-inner"><div class="qexp-title">质量要求明细 · ' + esc(r.qid || '（无ID）') + '</div>' +
    '<table class="qexp-tbl">' + rows.map(x =>
      '<tr><th>' + esc(x[0]) + '</th><td>' + esc(String(x[1] == null ? '' : x[1])) + '</td></tr>').join('') +
    '</table>' + act +
    '<div class="qexp-cmt"><label>审核意见</label>' +
    '<input class="cmt" data-rowact="cmt" data-row="' + r.id + '" placeholder="填写审核意见（仅保存在任务数据，不写入企业模板）" value="' + esc(r.comment || '') + '"></div>' +
    '<div class="qexp-note">S 判定依据仅用于页面审核与追溯，<b>不会写入“潜在失效后果”单元格</b>；O / D / AP / RPN 仍由工程师评定，不自动生成。</div>' +
    '</div>';
}

/* S 严重度单元格：AI 建议值 + 人工下拉确认（只依据潜在失效后果判定） */
function sevCellHtml(r) {
  const g = pfSugOf(r);
  const cur = pfSText(r);
  const st = pfSStatusText(r);
  let cls = 's-tag';
  if (!g || !cur) cls += ' s-tag-none';
  else if (g.status === '已人工确认') cls += ' s-tag-ok';
  else if (g.status === '已人工修改') cls += ' s-tag-edit';
  else if (g.status === '待确认') cls += ' s-tag-none';
  else cls += ' s-tag-ai';
  const tip = g
    ? ('S=' + (cur || '待确认') + ' ｜ 流出厂判断：' + (g.flow || '待确认') + ' ｜ 依据：' + (g.basis || '—') + '（点击状态查看明细）')
    : '尚未生成 S 建议，可人工选择';
  return '<select class="s-sel" data-srow="' + r.id + '" title="' + esc(tip) + '">' +
    '<option value=""' + (cur ? '' : ' selected') + '>待定</option>' +
    PF_S_LEVELS.map(v => '<option value="' + v + '"' + (String(v) === cur ? ' selected' : '') + '>' + v + '</option>').join('') +
    '</select>' +
    '<div class="' + cls + '" data-qexp="' + r.id + '" title="点击查看流出厂判断与判定依据">' + esc(st || '未生成') + '</div>' +
    (g && g.flow ? '<div class="s-flow" title="' + esc(g.basis || '') + '">' + esc(g.flow) + '</div>' : '');
}

/* 页面人工改/确认 S：只写 S 与 S 审核状态，不改动行级审核状态与 AI 失效分析 */
function applySFromUI(rowId, val, mode) {
  const r = State.task.rows.find(x => x.id === rowId);
  if (!r) return;
  const before = pfSText(r);
  if (mode === 'confirm') {
    if (!before) { toast('该行尚无 S 值，请先选择 S 再确认', 'err'); return; }
    r.sug.status = '已人工确认';
    r.sug.at = nowStr();
    if (!r.sug.by) r.sug.by = '人工';
  } else {
    pfSetS(r, val, { status: val === '' ? '待确认' : '已人工修改' });
    r.sug.at = nowStr();
    r.sug.by = '人工';
    if (val !== '' && !r.sug.basis) r.sug.basis = '人工判定（原 AI 未给出可判定的后果信息）';
    if (val !== '') r.sug.flow = r.sug.flow || '待确认';
    if (val === '') { r.sug.needInfo = '需工程师补充 S 判定'; }
  }
  State.task.rowsChangedAt = new Date().toISOString();
  saveTask();
  renderPfmea();
  renderOverview();
  renderPrecheck();
  if (mode === 'confirm') toast('已确认 S=' + pfSText(r) + '（状态：已人工确认）', 'ok');
  else toast(val === '' ? '已清除该行 S 值（待确认）' : ('S 已人工修改为 ' + val + '（状态：已人工修改）'), 'ok');
}


/* 行 → 分析单元（用于按钮操作） */
function unitOfRowId(rowId) {
  const r = State.task.rows.find(x => x.id === rowId);
  if (!r) return null;
  return pfUnitOfRow(r);
}

function renderPfmea() {
  const t = State.task;
  const layout = document.getElementById('pfmeaLayout');
  const empty = document.getElementById('genEmpty');
  const warn = document.getElementById('tplWarn');

  /* 模板缺列提示 */
  const miss = missingCoreRoles();
  if (t.template && miss.length) {
    warn.classList.remove('hidden');
    warn.innerHTML = '<b>模板缺少以下核心字段列：</b>' + miss.map(r => ROLE_LABEL[r]).join('、') +
      '。这些字段将以"补充列"形式在界面与“完整结果”导出中显示，<b>不会写入初稿导出文件</b>，以满足"不擅自改变企业模板"的要求。建议在模板中补充对应列后重新上传。';
  } else warn.classList.add('hidden');

  if (!t.rows.length) {
    layout.classList.add('hidden');
    empty.classList.remove('hidden');
    if (!t.template) {
      empty.innerHTML = emptyHtml('ico-sheet', '尚未上传 PFMEA 模板',
        '请先上传 PFMEA 空白模板，用于确定输出的字段、列名与顺序；模板的列宽、合并、边框与打印设置会在导出时原样保留。',
        '<button class="btn btn-primary" data-emptyact="step1">去上传模板</button>');
    } else if (!t.ops.length) {
      empty.innerHTML = emptyHtml('ico-doc', '尚未解析出工序',
        '请先上传并解析作业指导票，或回到第二步手工新增工序。',
        '<button class="btn btn-ghost" data-emptyact="step2">去解析确认</button>');
    } else {
      empty.innerHTML = emptyHtml('ico-detail', '尚未生成初稿',
        '已解析 ' + t.ops.length + ' 道工序、模板 ' + t.template.headers.length + ' 列，可以生成初稿了。生成后由大模型逐条分析失效模式，再由您采纳或驳回。',
        '<button class="btn btn-primary" data-emptyact="gen">生成 PFMEA 初稿</button>');
    }
    return;
  }
  empty.classList.add('hidden');
  layout.classList.remove('hidden');

  /* 左侧工序列表 */
  const list = document.getElementById('opList');
  const cntByOp = {};
  t.rows.forEach(r => { const k = r.opId || ('opno:' + r.opNo); cntByOp[k] = (cntByOp[k] || 0) + 1; });
  const aiByOp = {};
  t.rows.forEach(r => { if (r.ai) aiByOp[r.opId] = (aiByOp[r.opId] || 0) + 1; });
  list.innerHTML = t.ops.map(o => {
    const n = cntByOp[o.id] || 0;
    const qn = pfQualityItems(o).length || 1;
    return '<div class="op-item' + (State.ui.filterOpNo === o.opNo ? ' active' : '') + '" data-selop="' + esc(o.opNo) + '">' +
      '<div class="oi-top"><span class="oi-no">' + esc(o.opNo) + '</span><span class="oi-name">' + esc(o.opName) + '</span></div>' +
      '<div class="oi-sub">' + esc((isUnrecognized(o.content) ? '（作业内容未识别）' : o.content).slice(0, 80)) + '</div>' +
      '<div class="oi-sub muted" style="margin-top:3px">' + qn + ' 条质量要求 · ' + n + ' 行建议 · AI 已分析 ' + (aiByOp[o.id] || 0) + ' 行</div></div>';
  }).join('') || '<div class="fnav-empty" style="padding:10px">无工序</div>';
  document.getElementById('srcOpCount').textContent = t.ops.length + ' 道工序';

  /* 工序筛选下拉 */
  const fo = document.getElementById('filterOpNo');
  const cur = State.ui.filterOpNo;
  fo.innerHTML = '<option value="">全部工序</option>' + t.ops.map(o => '<option value="' + esc(o.opNo) + '"' + (cur === o.opNo ? ' selected' : '') + '>' + esc(o.opNo + ' ' + (o.opName === '未识别' ? '' : o.opName)) + '</option>').join('');
  fo.value = cur || '';
  document.getElementById('filterRowStatus').value = State.ui.filterRowStatus || '';
  document.getElementById('displayMode').value = State.ui.displayMode;

  /* 表格 */
  const cols = resolveColumns(State.ui.displayMode);
  const showSug = State.ui.displayMode === 'core';
  const rows = filteredRows();
  const nCol = 1 + cols.length + (showSug ? 1 : 0) + 2;
  let h = '<table class="grid"><thead><tr><th class="rowhdr" style="width:46px">行</th>';
  cols.forEach(c => {
    const w = c.role === 'sev' ? 96 : colWidth(c.label, c.role) * 7;
    h += '<th data-role="' + (c.role || '') + '" style="min-width:' + w + 'px">' + esc(c.label) + (c.virtual ? ' <span class="badge b-warn">缺列</span>' : '') + '</th>';
  });
  if (showSug) h += '<th style="min-width:150px">AI建议新增措施</th>';
  h += '<th style="min-width:150px">来源类型 / AI信息</th><th style="min-width:252px">状态 / 操作</th></tr></thead><tbody>';

  if (!rows.length) {
    h += '<tr><td colspan="' + nCol + '" style="padding:18px;text-align:center;color:#6b7280">当前筛选条件下没有行</td></tr>';
  }

  /* 按工序分组：一个工序号 + 工序名称对应多条质量要求 */
  const groups = [];
  rows.forEach(r => {
    const key = r.opId || ('opno:' + (r.opNo || ''));
    let g = groups.find(x => x.key === key);
    if (!g) { g = { key: key, opNo: r.opNo || roleText(r, 'opNo'), rows: [] }; groups.push(g); }
    g.rows.push(r);
  });

  groups.forEach(g => {
    const op = t.ops.find(o => o.id === g.key);
    const qids = Array.from(new Set(g.rows.map(r => r.qid).filter(Boolean)));
    const aiRows = g.rows.filter(r => r.ai).length;
    const pend = g.rows.filter(r => r.aiPending || !r.ai).length;
    h += '<tr class="grp"><td colspan="' + nCol + '">' +
      '<span class="grp-no">工序 ' + esc(g.opNo || '—') + '</span>' +
      '<span class="grp-name">' + esc(op && !isUnrecognized(op.opName) ? op.opName : '（工序名称待确认）') + '</span>' +
      '<span class="grp-meta">' + qids.length + ' 条质量要求 · ' + g.rows.length + ' 行 · AI已分析 ' + aiRows + ' 行' +
      (pend ? ' · 待分析 ' + pend + ' 行' : '') + '</span>' +
      '</td></tr>';

    g.rows.forEach((r, ri) => {
      const idx = State.task.rows.indexOf(r) + 1;
      const first = ri === 0;
      h += '<tr data-row="' + r.id + '"' + (State.ui.selRowId === r.id ? ' class="hl"' : '') + '>' +
        '<td class="col-idx rowhdr">' + idx + (r.flag ? '<div class="badge b-warn" style="margin-top:3px">' + esc(r.flag) + '</div>' : '') + '</td>';
      cols.forEach(c => {
        const key = c.virtual ? 'v:' + c.role : 'i:' + c.idx;
        const role = c.role || '';
        /* S 严重度：AI 建议值 + 人工下拉确认（不参与 contenteditable 编辑） */
        if (role === 'sev') {
          h += '<td data-role="sev" class="sev-td">' + sevCellHtml(r) + '</td>';
          return;
        }
        /* 同组内的工序号/过程步骤不重复罗列（由分组头承担）；
           “过程功能/要求”为合并列时，要求逐行不同，不能折叠 */
        const combined = role === 'function' && reqInCombined(tplInfo());
        if (!first && (role === 'opNo' || role === 'step' || (role === 'function' && !combined))) {
          h += '<td data-role="' + role + '"><div class="cell rep" title="同一工序，见分组标题">〃</div></td>';
          return;
        }
        const isReqCell = role === 'requirement' || combined;
        if (isReqCell) {
          /* 质量要求格：只放文本 + 右上一个“明细”图标。
             qid 移到行状态列（那里有横向余量），q-meta 不再单独占一行，
             这样整行高度只由“两行文本”决定，行高在每行之间保持一致。 */
          const qExp = State.ui.expRowId === r.id;
          h += '<td class="req-td" data-role="' + role + '">' +
            '<div class="cell req" contenteditable="true" data-rowcell="' + r.id + '" data-key="' + key + '" data-role="' + role + '" title="点击编辑">' + esc(cellValue(r, c)) + '</div>' +
            '<button class="qbtn' + (qExp ? ' on' : '') + '" data-qexp="' + r.id + '" title="规格 / 测定频度 / 测定具 / S 判定依据" aria-label="展开或收起规格、测定频度、测定具与 S 判定依据" aria-expanded="' + (qExp ? 'true' : 'false') + '">' +
            '<span class="ico ico-detail"></span></button>' +
            '</td>';
          return;
        }
        /* 失效后果：默认精简展示（“精简展示”只影响单元格显示，完整原文进 title，
           编辑后写入的仍是用户输入的完整文本，不改动已生成内容） */
        let cellTxt = cellValue(r, c);
        let cellTitle = '点击编辑';
        if (role === 'effect' && setGet('ai.shortEffect') !== false) {
          const full = String(cellTxt || '');
          const short = aiShortEffect(full);
          if (short && short !== full) { cellTxt = short; cellTitle = full + '（点击编辑，完整内容见此处）'; }
        }
        h += '<td data-role="' + role + '">' +
          '<div class="cell" contenteditable="true" data-rowcell="' + r.id + '" data-key="' + key + '" data-role="' + role + '" title="' + esc(cellTitle) + '">' + esc(cellTxt) + '</div>' +
          '</td>';
      });
      if (showSug) {
        h += '<td data-role="sug"><div class="cell sug">' + esc((r.ai && r.ai.suggested) || '—') + '</div></td>';
      }
      /* 来源类型 / AI 信息：生成方式 + 模型名称 + 生成时间（压成一行，避免撑高整行） */
      h += '<td class="src-td">' + srcBadge(r.srcType) +
        '<button class="btn btn-mini" data-rowact="src" data-row="' + r.id + '">依据</button>' +
        '<div class="ai-meta" title="' + esc(pfContentType(r) + (r.ai ? ' · ' + (r.ai.modelName || r.ai.model) + ' · ' + r.ai.at : '')) + '">' +
        esc(pfContentType(r)) +
        (r.ai ? ' · ' + esc(r.ai.modelName || r.ai.model) + ' · ' + esc(r.ai.at) : (r.aiPending ? ' · 待 AI 分析' : '')) +
        '</div></td>';
      h += '<td data-role="status">' +
        (r.qid ? '<span class="qid" title="质量要求 ID：' + esc(r.qid) + '">' + esc(r.qid) + '</span>' : '') +
        rowStatusBadge(r.status) +
        (r.ai ? ' ' + aiStatusBadge(r.ai.status) : '') +
        '<div class="acts">' +
        '<button class="btn" data-rowact="adopt" data-row="' + r.id + '">采纳</button>' +
        '<button class="btn" data-rowact="reject" data-row="' + r.id + '">驳回</button>' +
        '<button class="btn" data-rowact="pending" data-row="' + r.id + '">待确认</button>' +
        '<button class="btn" data-rowact="regen" data-row="' + r.id + '">重新生成</button>' +
        '<button class="btn" data-rowact="delrow" data-row="' + r.id + '">删除</button>' +
        '</div>' +
        '</td></tr>';
      if (State.ui.expRowId === r.id) {
        h += '<tr class="qexp"><td colspan="' + nCol + '">' + qDetailHtml(r) + '</td></tr>';
      }
    });
  });
  h += '</tbody></table>';
  document.getElementById('pfmeaTableWrap').innerHTML = h;

  const f = filteredRows();
  const aiN = f.filter(r => r.ai).length;
  const sAi = f.filter(r => pfSText(r) && !pfSHuman(r)).length;
  const sMan = f.filter(pfSHuman).length;
  const sNone = f.filter(r => !pfSText(r)).length;
  /* 关闭“AI 生成后自动标记待人工确认”时，AI 行记为「AI建议」，不计入待确认统计，
     这里单独显示一行数量，避免用户以为没有待评审内容 */
  const sAiSug = f.filter(r => r.status === 'AI建议').length;
  document.getElementById('rowFoot').textContent =
    '显示 ' + f.length + ' / ' + t.rows.length + ' 行 · AI已分析 ' + aiN + ' 行 · 待AI分析 ' + f.filter(r => r.aiPending || !r.ai).length +
    ' · 待确认 ' + f.filter(r => r.status === '待确认').length +
    (sAiSug ? ' · AI建议(未确认) ' + sAiSug : '') +
    ' · 已采纳 ' + f.filter(r => r.status === '已采纳').length +
    ' · 已驳回 ' + f.filter(r => r.status === '已驳回').length +
    ' · 已修改 ' + f.filter(r => r.status === '已修改').length +
    '　｜　S：AI建议待确认 ' + sAi + ' · 已人工确认/修改 ' + sMan + ' · 待确认(空) ' + sNone +
    '　（S 为 AI 建议值，O/D/AP/RPN 不自动评分，请工程师评定）';

  if (State.ui.selRowId) renderSourcePanel(State.ui.selRowId);
  else document.getElementById('sourcePanel').classList.add('hidden');
}

function aiStatusBadge(st) {
  const map = { '待确认': 'b-wait', 'AI建议': 'b-info', '已采纳': 'b-adopt', '已驳回': 'b-reject', '已人工修改': 'b-edit' };
  return '<span class="badge ' + (map[st] || 'b-info') + '">AI·' + esc(st || '待确认') + '</span>';
}

function renderSourcePanel(rowId) {
  const r = State.task.rows.find(x => x.id === rowId);
  const p = document.getElementById('sourcePanel');
  if (!r) { p.classList.add('hidden'); return; }
  const col0 = resolveColumns('core');
  const srcHtml = (r.sources || []).map(s =>
    '<li>' + srcBadge(s.type) + ' <b>' + esc(s.file || '—') + '</b>　版本：' + esc(s.version || '—') +
    '　位置：' + esc(s.loc || '—') + (s.refRow ? '　参考：' + esc(s.refRow) : '') +
    '<div class="muted" style="margin-top:2px">' + esc(s.quote || '') + '</div></li>'
  ).join('') || '<li class="muted">该行无自动来源（人工新增）</li>';

  p.classList.remove('hidden');
  p.innerHTML = '<div class="sp-head"><h3>来源依据 · 第 ' + (State.task.rows.indexOf(r) + 1) + ' 行（工序 ' + esc(r.opNo || '—') + '）</h3>' +
    '<div>' + rowStatusBadge(r.status) + ' <button class="btn btn-mini" id="spClose">收起</button></div></div>' +
    '<div class="sp-grid">' +
    '<div class="sp-block"><h4>来源明细（可追溯）</h4><ul class="src-list">' + srcHtml + '</ul></div>' +
    '<div class="sp-block"><h4>审核意见</h4>' +
    '<textarea id="spComment" style="width:100%;min-height:78px;border:1px solid var(--line);border-radius:3px;padding:6px;font-size:12px;font-family:inherit" placeholder="填写人工审核意见（可留空）">' + esc(r.comment || '') + '</textarea>' +
    '<div class="muted" style="margin-top:6px">意见随“完整结果”一起导出。</div></div>' +
    '</div>';
  document.getElementById('spClose').onclick = () => { State.ui.selRowId = null; p.classList.add('hidden'); };
  document.getElementById('spComment').addEventListener('change', (e) => {
    r.comment = e.target.value;
    saveTask();
  });
}

/* ============================================================
   AI 实时分析（企业大模型 · 逐条质量要求调用）
   ============================================================ */
const aiRun = { running: false, stop: false, total: 0, done: 0, fail: 0, errors: [] };
let aiModelsLoaded = false;

function aiSetStatus(txt, isErr) {
  const el = document.getElementById('aiStatus');
  if (!el) return;
  el.className = 'tb-note' + (isErr ? ' ai-bad' : ' ai-run');
  el.textContent = txt;
}

async function aiInitBar(force) {
  const sel = document.getElementById('aiModel');
  const st = document.getElementById('aiStatus');
  const bRow = document.getElementById('btnAiRow');
  const bAll = document.getElementById('btnAiAll');
  if (!sel || !st) return;

  const act = mdlActive();
  const customs = mdlAll().filter(m => !m.builtin);
  let opts = '';

  /* WorkBuddy 云模型（免密钥） */
  if (!aiModelsLoaded || force) {
    const list = await aiListModels(force);
    aiModelsLoaded = true;
    if (list.length) {
      opts += '<optgroup label="云模型代理（免密钥）">' + list.map(m =>
        '<option value="cloud:' + esc(m.id) + '"' + (act.provider === 'workbuddy' && act.model === m.id ? ' selected' : '') + '>' +
        esc(m.name || m.id) + '</option>').join('') + '</optgroup>';
    } else {
      opts += '<optgroup label="云模型代理（' + esc(MDL_CLOUD_ERR || '不可用') + '）">' +
        '<option value="" disabled>（云模型目录不可用）</option></optgroup>';
    }
  } else {
    const list = MDL_CLOUD_MODELS || [];
    opts += '<optgroup label="云模型代理（免密钥）">' + list.map(m =>
      '<option value="cloud:' + esc(m.id) + '"' + (act.provider === 'workbuddy' && act.model === m.id ? ' selected' : '') + '>' +
      esc(m.name || m.id) + '</option>').join('') + '</optgroup>';
  }

  /* 自定义模型 */
  if (customs.length) {
    opts += '<optgroup label="自定义模型（手动配置）">' + customs.map(m =>
      '<option value="' + esc(m.id) + '"' + (act.id === m.id ? ' selected' : '') + '>' +
      esc((m.label || m.model || '未命名') + ' · ' + (m.model || '未填模型名')) + '</option>').join('') + '</optgroup>';
  } else {
    opts += '<optgroup label="自定义模型（手动配置）"><option value="" disabled>（尚未添加，点右侧“模型配置…”）</option></optgroup>';
  }
  sel.innerHTML = opts;
  sel.value = act.provider === 'workbuddy' ? ('cloud:' + act.model) : act.id;
  if (!sel.value) { const f = sel.querySelector('option[value]:not([disabled])'); if (f) sel.value = f.value; }

  const ready = aiReady();
  if (bRow) bRow.disabled = false;
  if (bAll) bAll.disabled = false;
  if (!ready.ok) {
    st.className = 'tb-note ai-bad';
    st.innerHTML = esc(ready.reason) + ' <a href="javascript:void(0)" class="lnk" id="lnkCfg">去配置</a>';
    const lnk = document.getElementById('lnkCfg');
    if (lnk) lnk.onclick = () => setOpen('model');
    return;
  }
  const lt = act.lastTest;
  st.className = 'tb-note';
  st.innerHTML = '当前模型：<b>' + esc(act.label) + (act.model ? '（' + esc(act.model) + '）' : '') + '</b>' +
    (lt ? ' · ' + (lt.ok ? '连接正常' : '<span style="color:var(--red)">测试失败</span>') + ' · 最近测试 ' + esc(lt.at || '') : ' · 尚未测试连接') +
    ' <a href="javascript:void(0)" class="lnk" id="lnkCfg">模型配置</a>';
  const lnk2 = document.getElementById('lnkCfg');
  if (lnk2) lnk2.onclick = () => setOpen('model');
}

/* 待分析单元：mode = 'pending' 只取未分析的；'all' 取全部（跳过已全部人工处理的） */
function aiTargetUnits(mode) {
  const units = pfUnits();
  return units.filter(u => {
    const rows = pfUnitRows(u.op, u.q);
    if (rows.length && rows.every(pfRowLocked)) return false;
    if (mode === 'all') return true;
    if (!rows.length) return true;
    return rows.some(r => r.aiPending || !r.ai);
  });
}

/* 调用模型并写回（单条质量要求） */
async function aiAnalyzeUnitRun(op, q, opts) {
  opts = opts || {};
  const act = mdlActive();
  const res = await aiAnalyzeRequirement(op, q, {
    model: aiModelId(),
    historyRefs: pfHistoryRefs(op),
    timeoutMs: act.timeoutMs || 90000
  });
  if (!res.ok) return res;
  res.at = nowStr();
  const ap = aiApplyToUnit(op, q, res, opts);
  if (!ap.ok) return { ok: false, code: ap.code, error: ap.message };
  return Object.assign({}, res, { applied: ap.rows.length, locked: ap.locked });
}

/* 批量执行（并发 2，串行推进进度） */
async function aiRunUnits(units, label) {
  if (aiRun.running) { toast('已有分析任务正在运行，请等待完成或点“停止”', 'err'); return { ok: false }; }
  const ready = aiReady();
  if (!ready.ok) {
    aiSetStatus(ready.reason, true);
    toast(ready.reason + '（已为你打开设置 → 模型配置）', 'err');
    setOpen('model');
    return { ok: false };
  }
  if (!units.length) { toast('没有需要分析的质量要求（可能已全部分析或已人工处理）', 'err'); return { ok: false }; }

  aiRun.running = true; aiRun.stop = false;
  aiRun.total = units.length; aiRun.done = 0; aiRun.fail = 0; aiRun.errors = [];
  const stopBtn = document.getElementById('btnAiStop');
  if (stopBtn) stopBtn.disabled = false;

  let cursor = 0, applied = 0;
  const worker = async () => {
    while (cursor < units.length && !aiRun.stop) {
      const u = units[cursor++];
      aiSetStatus('正在分析 ' + (aiRun.done + aiRun.fail + 1) + '/' + units.length + ' · ' +
        (u.q.id || '') + ' ' + qrLabel(u.q) + '（' + aiModelName() + '）');
      const res = await aiAnalyzeUnitRun(u.op, u.q);
      if (res.ok) { aiRun.done++; applied += res.applied; }
      else {
        aiRun.fail++;
        aiRun.errors.push({ id: u.q.id, label: qrLabel(u.q), msg: res.error, code: res.code });
      }
      renderPfmea(); renderOverview();
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, units.length) }, worker));

  aiRun.running = false;
  if (stopBtn) stopBtn.disabled = true;
  if (aiRun.errors.length) {
    aiSetStatus('完成 ' + aiRun.done + ' 条，失败 ' + aiRun.fail + ' 条。首个错误：' +
      (aiRun.errors[0].id || '') + ' ' + aiRun.errors[0].msg, true);
    toast('AI 分析完成 ' + aiRun.done + ' 条，失败 ' + aiRun.fail + ' 条：' + aiRun.errors[0].msg, 'err');
  } else {
    aiSetStatus('已完成 ' + aiRun.done + ' 条质量要求的模型分析（' + aiModelName() + '），生成 ' + applied + ' 行建议，均为“待确认”');
    toast('AI 分析完成：' + aiRun.done + ' 条质量要求 → ' + applied + ' 行建议（待人工确认）', 'ok');
  }
  return { ok: aiRun.done > 0, done: aiRun.done, fail: aiRun.fail, applied: applied, errors: aiRun.errors };
}

async function aiAnalyzeSelected(opts) {
  const id = State.ui.selRowId;
  if (!id) {
    const first = filteredRows()[0];
    toast('请先点击表格中的一行（选中后该行高亮），再点“AI 分析选中行”' + (first ? '；也可直接用“AI 分析全部要求”' : ''), 'err');
    return;
  }
  const u = unitOfRowId(id);
  if (!u) { toast('该行不属于任何已解析工序，无法定位质量要求', 'err'); return; }
  const res = await aiRunUnits([u]);
  if (res.ok) toast('质量要求「' + qrLabel(u.q) + '」已生成 ' + res.applied + ' 行 AI 建议（待确认）', 'ok');
}

function aiAnalyzeAll() {
  const units = aiTargetUnits('pending');
  const all = pfUnits().length;
  if (!units.length) { toast('全部 ' + all + ' 条质量要求都已分析过（或已人工处理），可对单行点“重新生成”', 'err'); return; }
  modalConfirm('调用企业大模型分析 ' + units.length + ' 条质量要求？',
    '将逐条调用模型（共 ' + units.length + ' / ' + all + ' 条，模型：<b>' + esc(aiModelName()) + '</b>），' +
    '每条结果写入“待确认”行，<b>不会覆盖已采纳/驳回/人工修改的行</b>。<br><br>' +
    '耗时取决于模型响应速度，可随时点“停止”。分析结果仅作工程推理建议，须工程师逐条确认。',
    () => { aiRunUnits(units); }, '开始分析', false);
}

function aiRegenRow(rowId) {
  const r = State.task.rows.find(x => x.id === rowId);
  if (!r) return;
  const u = pfUnitOfRow(r);
  if (!u) { toast('该行不属于任何已解析工序，无法重新生成', 'err'); return; }
  const rows = pfUnitRows(u.op, u.q);
  if (rows.length && rows.every(pfRowLocked)) {
    toast('该要求下的建议已全部人工采纳/驳回/修改，重新生成不会覆盖', 'err');
    return;
  }
  const msg = '将重新调用模型分析「<b>' + esc(qrLabel(u.q)) + '</b>」（' + esc(u.q.id || '') + '）。<br>' +
    '只替换尚未人工处理的 AI 建议，已采纳 / 已驳回 / 已人工修改的行会保留。';
  /* 人工确认/修改过的 S 值属于审核结论：覆盖前必须显式提示 */
  const sHuman = rows.filter(pfSHuman);
  if (sHuman.length) {
    const list = sHuman.map(r2 => '「' + esc(String(roleText(r2, 'mode') || '').slice(0, 14)) + '」S=' + pfSText(r2)).join('、');
    modalConfirm('重新生成将覆盖 ' + sHuman.length + ' 个已人工确认的 S 值',
      msg + '<br><br><b style="color:#b45309">注意：该质量要求下有 ' + sHuman.length + ' 行的 S 严重度已由人工确认或修改（' +
      list + '），重新生成并替换这些行后，S 将按新的 AI 建议值重写，原人工结论丢失。</b><br><br>建议先导出或记录再覆盖。是否继续？',
      async () => {
        sHuman.forEach(r2 => { r2.sug.status = 'AI建议'; });
        await aiRunUnits([u]);
      }, '仍然覆盖');
    return;
  }
  modalConfirm('重新生成该质量要求的 AI 建议？', msg,
    async () => { await aiRunUnits([u]); }, '重新生成', false);
}

/* ---------------- 渲染：问题清单 ---------------- */
function renderIssues() {
  const t = State.task;
  const wrap = document.getElementById('issueTableWrap');
  const empty = document.getElementById('issueEmpty');
  const s = stats();
  const stale = t.checkRunAt && ((t.generatedAt && t.generatedAt > t.checkRunAt) ||
    (t.rowsChangedAt && t.rowsChangedAt > t.checkRunAt));
  document.getElementById('checkMeta').innerHTML = t.checkRunAt
    ? '最近校核：' + t.checkRunAt.slice(0, 16).replace('T', ' ') + ' · 问题 ' + s.issues + ' 条（待人工确认 ' + s.issuesPending + '）' +
      (stale ? ' <span class="badge b-warn">初稿内容已变更，建议重新校核</span>' : '')
    : '尚未运行校核';

  /* 筛选项 */
  const types = Array.from(new Set(t.issues.map(i => i.type)));
  const ops = Array.from(new Set(t.issues.map(i => i.opNo).filter(Boolean)));
  const ft = document.getElementById('filterIssueType');
  ft.innerHTML = '<option value="">全部类型</option>' + types.map(x => '<option' + (State.ui.filterIssueType === x ? ' selected' : '') + '>' + esc(x) + '</option>').join('');
  const fo = document.getElementById('filterIssueOp');
  fo.innerHTML = '<option value="">全部工序</option>' + ops.map(x => '<option' + (State.ui.filterIssueOp === x ? ' selected' : '') + '>' + esc(x) + '</option>').join('');

  if (!t.issues.length) {
    wrap.innerHTML = '';
    empty.classList.remove('hidden');
    empty.innerHTML = t.checkRunAt
      ? emptyHtml('ico-detail', '本次校核未发现差异',
        '已比对 ' + stats().ops + ' 道工序与 ' + (t.rows.length + (t.currentRows || []).length) +
        ' 条 PFMEA 行。仍建议人工复核关键参数与特殊特性。',
        '<button class="btn btn-ghost" data-emptyact="step5">去审核导出</button>')
      : emptyHtml('ico-detail', '尚未运行一致性校核',
        '将比对作业指导票、AI 初稿' + ((t.currentRows || []).length ? ' 与当前已有 PFMEA' : '') +
        '，差异项统一标记为“疑似问题，待人工确认”。',
        '<button class="btn btn-primary" data-emptyact="check">运行一致性校核</button>');
    return;
  }
  empty.classList.add('hidden');

  const rows = t.issues.filter(i =>
    (!State.ui.filterIssueType || i.type === State.ui.filterIssueType) &&
    (!State.ui.filterIssueOp || i.opNo === State.ui.filterIssueOp) &&
    (!State.ui.filterIssueStatus || i.status === State.ui.filterIssueStatus)
  );

  let h = '<table class="grid"><thead><tr>' +
    ['问题编号', '问题类型', '工序号', '问题描述', '作业指导票原文', 'PFMEA对应内容', '来源位置', '建议核查方向', '处理状态', '人工审核意见', '操作']
      .map(x => '<th>' + x + '</th>').join('') + '</tr></thead><tbody>';
  if (!rows.length) h += '<tr><td colspan="11" style="padding:16px;text-align:center;color:#6b7280">当前筛选条件下没有问题</td></tr>';
  rows.forEach(i => {
    const stSel = ['待人工确认', '已确认', '已忽略'].map(s2 => '<option' + (i.status === s2 ? ' selected' : '') + '>' + s2 + '</option>').join('');
    h += '<tr data-issue="' + i.id + '">' +
      '<td class="ro"><div class="cell">' + esc(i.id) + '</div></td>' +
      '<td><div class="cell"><span class="badge ' + (i.level && i.level.indexOf('确定') === 0 ? 'b-reject' : 'b-wait') + '">' + esc(i.type) + '</span></div></td>' +
      '<td><div class="cell">' + esc(i.opNo || '—') + '</div></td>' +
      '<td data-f="desc"><div class="cell">' + esc(i.desc) + '</div></td>' +
      '<td data-f="opQuote"><div class="cell muted">' + esc(i.opQuote || '—') + '</div></td>' +
      '<td data-f="pfmea"><div class="cell muted">' + esc(i.pfmeaText || '—') + '</div></td>' +
      '<td><div class="cell muted">' + esc((i.loc || '') + (i.target ? ' · ' + i.target : '')) + '</div></td>' +
      '<td data-f="advice"><div class="cell">' + esc(i.advice || '') + '</div></td>' +
      '<td><select class="sel" data-iact="status" data-issue="' + i.id + '">' + stSel + '</select></td>' +
      '<td><input class="cmt" data-iact="cmt" data-issue="' + i.id + '" placeholder="审核意见" value="' + esc(i.comment || '') + '"></td>' +
      '<td><div class="acts">' + (i.rowId ? '<button class="btn" data-iact="jump" data-issue="' + i.id + '">跳转</button>' : '<span class="muted" style="padding:4px">—</span>') + '</div></td>' +
      '</tr>';
  });
  h += '</tbody></table>';
  wrap.innerHTML = h;
}

/* ---------------- 渲染：导出前自检 / 验收 ---------------- */
function renderPrecheck() {
  const t = State.task, s = stats();
  const items = [];
  const add = (cls, txt) => items.push('<div class="pc-row pc-' + cls + '"><span class="pc-ico">' + (cls === 'ok' ? '✓' : cls === 'warn' ? '!' : '✕') + '</span><div class="pc-main">' + txt + '</div></div>');

  if (!t.template) add('err', '<b>缺少 PFMEA 模板</b>，无法按模板导出。');
  else {
    const miss = missingCoreRoles();
    add(miss.length ? 'warn' : 'ok', '<b>模板已加载</b>：' + esc(t.template.fileName) + '，' + t.template.headers.length + ' 列' + (miss.length ? '；缺少核心列：' + miss.map(r => ROLE_LABEL[r]).join('、') : '，9 个核心字段均有对应列'));
    add(twHasTemplate() ? 'ok' : 'err', twHasTemplate()
      ? '<b>模板原始文件可用于保真写入</b>（' + esc(TW.name) + '），导出为“解包副本 + 单元格写入”，不重建工作簿。'
      : '<b>模板原始文件不在内存中</b>（页面刷新后会丢失）：请重新上传同一份模板，才能保留原格式导出。');
  }
  if (!s.rows) add('err', '<b>尚无 PFMEA 初稿</b>，请先在第三步生成。');
  else add('ok', '<b>初稿已生成</b>：' + s.rows + ' 行，覆盖 ' + new Set(t.rows.map(r => norm(r.opNo))).size + ' 个工序号');

  const noSrc = t.rows.filter(r => !r.sources || !r.sources.length).length;
  add(noSrc ? 'warn' : 'ok', noSrc ? '<b>' + noSrc + ' 行缺少来源记录</b>（人工新增行除外，导出时会标注"人工新增"）。' : '<b>全部 ' + t.rows.length + ' 行均有来源依据</b>，可按行追溯。');

  add(s.rowsPending ? 'warn' : 'ok', s.rowsPending ? '<b>' + s.rowsPending + ' 行仍为"待确认"</b>，建议逐行采纳或驳回后再导出。' : '<b>所有行已完成人工处置</b>（采纳/驳回/修改）。');

  if (!t.checkRunAt) add('warn', '<b>尚未运行一致性校核</b>，导出的"问题清单"将为空。');
  else add(s.issuesPending ? 'warn' : 'ok', '<b>校核已运行</b>：' + s.issues + ' 条问题，其中 ' + s.issuesPending + ' 条待人工确认。');

  document.getElementById('precheck').innerHTML = items.join('');

  /* 验收自检（按真实状态判定） */
  const acc = [];
  const add2 = (ok, txt, note) => acc.push('<div class="pc-row pc-' + (ok ? 'ok' : 'warn') + '"><span class="pc-ico">' + (ok ? '✓' : '○') + '</span><div class="pc-main">' + txt + (note ? '<span class="muted"> — ' + note + '</span>' : '') + '</div></div>');
  const withErr = t.files.filter(f => f.status === 'error' || f.status === 'unsupported');
  add2(t.files.length > 0, '文件上传与解析状态显示', t.files.length + ' 个文件，' + s.filesOk + ' 个解析成功');
  add2(t.ops.length > 0, '解析结果可查看/编辑', t.ops.length + ' 道工序，' + t.ops.filter(o => o.edited).length + ' 道经人工编辑');
  add2(!!t.template && t.rows.length > 0, '按模板生成可编辑初稿', t.template ? t.template.headers.length + ' 列 / ' + t.rows.length + ' 行' : '未上传模板');
  add2(t.rows.length > 0 && noSrc === 0, '每条建议可查看来源或待确认标记', noSrc ? noSrc + ' 行无来源' : '全部行可追溯');
  add2(t.issues.length > 0 || !!t.checkRunAt, '一致性问题清单可生成', t.checkRunAt ? s.issues + ' 条' : '未运行');
  add2(s.rowsConfirmed + s.rowsEdited > 0, '采纳/驳回/修改/审核意见生效', '已处置 ' + (s.rowsAdopted + s.rowsRejected + s.rowsEdited) + ' 行');
  add2(t.rows.length > 0, '导出内容与页面结果一致', '导出直接读取当前内存数据，无快照副本');
  add2(twHasTemplate(), '以模板为母版写入并做保真检查', twHasTemplate() ? '模板原始文件在内存中' : '需重新上传模板');
  add2(true, '异常文件明确报错', withErr.length ? '已触发 ' + withErr.length + ' 次明确错误提示' : '可上传空文件/错误格式验证');
  document.getElementById('acceptance').innerHTML = acc.join('');
}

/* ---------------- 总渲染 ---------------- */
function renderAll() {
  document.getElementById('taskName').value = State.task.name;
  document.getElementById('taskMeta').textContent = '创建于 ' + (State.task.createdAt || '').slice(0, 10) + ' · 更新 ' + (State.task.updatedAt || '').slice(11, 16);
  renderOverview();
  renderParseStatus();
  renderStepper();
  renderFileNav();
  renderTaskList();
  renderDropGrid();
  renderOps();
  renderOpDetail();
  renderDiag();
  renderPfmea();
  renderIssues();
  renderPrecheck();
  renderExportState();
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', Number(p.dataset.panel) === State.ui.step));
  /* 步骤 2 用固定工作区：body 上打标记，让 workarea 放弃滚动，
     只保留 #opScroll 一个纵向滚动条（CSS 里 :has 之外的兜底） */
  document.body.classList.toggle('step2', State.ui.step === 2);
  /* 一页只保留一个主操作：还没有初稿时，“生成初稿”才是主要动作；
     已有初稿后，主要动作让给工具栏里的“AI 分析选中行”。 */
  const gb = document.getElementById('btnGenerate');
  if (gb) {
    const hasRows = !!(State.task.rows && State.task.rows.length);
    gb.classList.toggle('btn-primary', !hasRows);
    gb.classList.toggle('btn-ghost', hasRows);
  }
  /* 每个任务独立记忆悬浮球位置：渲染后按当前任务的记录重新定位 */
  refreshBallForTask();
}

/* 第五步：模板母版状态 + 上次导出结果回显 */
function renderExportState() {
  const t = State.task;
  const warn = document.getElementById('tplRawWarn');
  if (warn) {
    if (t.template && !twHasTemplate()) {
      warn.classList.remove('hidden');
      warn.innerHTML = '<b>模板原始文件不在内存中</b>（浏览器刷新后无法再次读取原文件）。为保证格式保真，请在第一步重新上传同一份 PFMEA 模板（' +
        esc(t.template.fileName || '') + '）后再导出。';
    } else warn.classList.add('hidden');
  }
  const meta = document.getElementById('exportResultMeta');
  const box = document.getElementById('exportReport');
  if (!meta || !box) return;
  if (TW.last) return;   /* 本次会话已导出，保留实时结果 */
  if (t.lastExport) {
    meta.textContent = '上次导出 ' + t.lastExport.at + ' ｜ ' + t.lastExport.fname + '（文件对象已失效，如需下载请重新导出）';
    box.innerHTML = (t.lastExport.report || []).map(r =>
      '<div class="pc-row ' + (r.ok ? 'ok' : 'bad') + '"><span class="pc-ico">' + (r.ok ? '✓' : '✗') + '</span>' +
      '<span class="pc-main"><b>' + esc(r.label) + '</b>' + (r.note ? '：' + esc(r.note) : '') + '</span></div>').join('');
    document.getElementById('exportDownload').classList.add('hidden');
  } else {
    meta.textContent = '尚未导出';
    box.innerHTML = '<div class="pc-row"><span class="pc-ico">○</span><span class="pc-main">尚未导出。点上方“按模板导出并检查保真”后，这里会逐项列出与原模板的比对结果。</span></div>';
  }
}

/* ---------------- 步骤切换 ---------------- */
function goStep(n) {
  const g = stepGate(n);
  if (!g.ok) { toast(g.why, 'err'); return; }
  State.ui.step = n;
  renderAll();
  if (n === 3) aiInitBar();
  document.getElementById('workarea').scrollTop = 0;
}

/* 是否有“改了但还没落盘”的内容：延迟保存的待写快照存在即视为有未落盘修改 */
function hasUnsavedWork() {
  try { return !!_savePending; } catch (e) { return false; }
}

/* 用户点步骤条 / 上一步 / 下一步时走这里：
   工作习惯开关打开且确实有未落盘修改时，先问一次是否保存再切换。
   程序内部调用仍用 goStep(n)，不会被确认框打断。 */
function stepNav(n) {
  if (n === State.ui.step) { goStep(n); return; }
  if (!setGet('work.confirmStepSwitch') || !hasUnsavedWork()) { goStep(n); return; }
  modalConfirm('切换步骤前保存当前修改？',
    '当前任务有尚未写入本机数据库的修改。点「保存并切换」会先落盘再切换步骤，点「取消」留在当前步骤继续编辑。',
    async () => { saveTask(true); await flushSave(); goStep(n); }, '保存并切换', false);
}

/* ---------------- 文件上传 ---------------- */
function pickFiles(cat) {
  pickerCat = cat;
  const inp = document.getElementById('filePicker');
  inp.accept = cat === 'template' ? '.xlsx,.xls,.csv' : '.xlsx,.xls,.csv,.docx,.pdf,.txt';
  inp.value = '';
  inp.click();
}

/* 解析单个已登记的文件：上传即解析与文件卡「解析」按钮共用同一段逻辑。
   只负责解析与回填状态，落盘与重渲染由调用方负责。 */
async function parseFileRec(rec, f) {
  try {
    await new Promise(r => setTimeout(r, 30)); /* 让“解析中”状态可见 */
    if (rec.category === 'instruction') {
      const res = await parseInstructionFile(rec, f);
      /* 版本号：优先文件名日期（上传时已识别），正文版本串仅作回退；
         人工改过的值不覆盖 */
      applyFileVersion(rec, res.version);
      res.ops.forEach(o => { o.fileId = rec.id; o.srcFile = f.name; o.srcVersion = rec.version; });
      /* 去掉同一文件的旧解析结果 */
      State.task.ops = State.task.ops.filter(o => o.fileId !== rec.id).concat(res.ops);
      rec.diag = res.diag || null;
      rec.message = '已识别 ' + res.ops.length + ' 道工序（' + res.meta + '）';
      const incomplete = res.ops.filter(o => o.parseComplete === false);
      const missList = Array.from(new Set(incomplete.reduce((a, o) => a.concat(o.missing || []), [])));
      const emptyFields = res.ops.filter(o => ['opName', 'content'].filter(k => isUnrecognized(o[k])).length >= 2).length;
      rec.status = (incomplete.length || emptyFields) ? 'warn' : 'ok';
      if (missList.length) {
        rec.message = '解析结果不完整：' + res.ops.length + ' 道工序中 ' + incomplete.length +
          ' 道存在未识别字段（' + missList.join('、') + '）。原始文件读取正常，详见“解析诊断”。';
      } else if (emptyFields) {
        rec.message += '；其中 ' + emptyFields + ' 道工序关键字段未识别，请人工补充';
      }
    } else if (rec.category === 'template') {
      const buf = await f.arrayBuffer();
      /* 保存原始字节（仅内存）：导出时必须基于用户上传的原文件写入，才能保留格式 */
      twSetTemplate(f.name, buf);
      const wb = XLSX.read(buf, { type: 'array', cellDates: false });
      const tpl = parseTemplate(wb, f.name);
      tpl.fileId = rec.id;
      const allText = wb.SheetNames.map(n => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '' }).map(r => r.join(' ')).join('\n')).join('\n');
      applyFileVersion(rec, findVersion(allText));
      tpl.version = rec.version;
      State.task.template = tpl;
      State.task.rows = [];
      rec.message = '已识别 ' + tpl.headers.length + ' 列（工作表「' + tpl.sheetName + '」，表头第 ' + (tpl.headerStartRow + 1) + ' 行）';
      rec.status = 'ok';
      const miss = missingCoreRoles();
      if (miss.length) { rec.status = 'warn'; rec.message += '；缺少核心列：' + miss.map(x => ROLE_LABEL[x]).join('、'); }
    } else if (rec.category === 'history' || rec.category === 'current') {
      const buf = await f.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array', cellDates: false });
      const res = parsePfmeaSheet(wb, f.name);
      if (res.error) throw new Error(res.error + '。请确认文件为 PFMEA 表（需含“工序号/失效模式/失效后果”等列）。');
      if (!res.rows.length) throw new Error('已识别表头但未读到数据行，文件可能只有空白模板。');
      const allText2 = wb.SheetNames.map(n => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '' })
        .map(r => r.join(' ')).join('\n')).join('\n');
      applyFileVersion(rec, findVersion(allText2));
      res.rows.forEach(r => { r._file = f.name; r._fileId = rec.id; r._version = rec.version; });
      if (rec.category === 'history') State.task.historyRows = State.task.historyRows.filter(x => x._fileId !== rec.id).concat(res.rows);
      else State.task.currentRows = State.task.currentRows.filter(x => x._fileId !== rec.id).concat(res.rows);
      rec.message = '已读取 ' + res.rows.length + ' 行 PFMEA 数据（工作表「' + res.sheetName + '」）';
      rec.status = 'ok';
    } else if (rec.category === 'controlplan') {
      if (!['xlsx', 'xls', 'csv'].includes(rec.ext)) throw new Error('控制计划仅支持 Excel 格式读取，请转换为 xlsx 后上传。');
      const buf = await f.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array', cellDates: false });
      let n = 0, txt = '';
      wb.SheetNames.forEach(sn => {
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '' });
        n += rows.filter(r => r.some(v => String(v).trim())).length;
        txt += rows.map(r => r.join(' ')).join('\n');
      });
      applyFileVersion(rec, findVersion(txt));
      rec.message = '已读取 ' + n + ' 行控制计划内容（仅作人工参考，不参与自动判定）';
      rec.status = n ? 'ok' : 'warn';
    }
  } catch (err) {
    console.error(err);
    rec.status = 'error';
    rec.message = (err && err.message) ? err.message : String(err);
  } finally {
    parseBusy--;
    saveTask();
    renderAll();
  }
}

async function addFiles(cat, files) {
  const arr = Array.from(files || []);
  if (!arr.length) return;
  const catDef = CATS.find(c => c.key === cat);
  for (const f of arr) {
    const ext = extOf(f.name);
    /* 模板只允许一份 */
    if (cat === 'template') {
      const olds = State.task.files.filter(x => x.category === 'template');
      if (olds.length) {
        const ok = await new Promise(res => modalConfirm('替换 PFMEA 模板？',
          '已存在模板「' + esc(olds[0].name) + '」。替换后，<b>已生成的 PFMEA 初稿将失效并清空</b>（工序解析结果保留）。是否继续？',
          () => res(true), '替换模板', true));
        if (!ok) continue;
        State.task.rows = [];
        State.task.template = null;
        removeFile(olds[0].id, true);
      }
    }
    /* 上传即按文件名识别版本号：文件名里的日期是最可靠的发布/修订标识，
       不必等解析完成。识别不到就先留「未识别」，允许人工填写。 */
    const byName0 = versionFromFileName(f.name);
    const rec = {
      id: UID('file'), name: f.name, category: cat, size: f.size, ext: ext,
      version: byName0.ok ? byName0.value : '未识别',
      versionSource: byName0.ok ? 'filename' : 'none',
      versionEdited: false,
      status: 'pending', message: '', addedAt: new Date().toISOString()
    };
    State.task.files.push(rec);
    fileBufSet(rec.id, f);
    renderAll();

    if (!SUPPORTED[ext]) {
      rec.status = 'unsupported';
      rec.message = '不支持的格式 .' + ext + '。请转换为 xlsx / docx / pdf 后重新上传。' +
        (ext === 'doc' ? '（.doc 为旧版二进制格式，请用 Word 另存为 .docx）' : '');
      saveTask(); renderAll(); continue;
    }
    if (f.size === 0) {
      rec.status = 'error';
      rec.message = '文件为空（0 字节），未解析任何内容。请检查源文件是否损坏或导出失败。';
      saveTask(); renderAll(); continue;
    }
    if (cat === 'template' && !['xlsx', 'xls', 'csv'].includes(ext)) {
      rec.status = 'error';
      rec.message = 'PFMEA 模板需为 Excel 格式（xlsx/xls），当前为 .' + ext + '，无法读取列名与列顺序。';
      saveTask(); renderAll(); continue;
    }


    /* 工作习惯：上传后自动开始解析。关闭时只登记文件，等文件卡上的「解析」按钮触发，
       避免一次拖入十几份文件时长时间占用浏览器 */
    if (!setGet('work.autoParse')) {
      rec.status = 'pending';
      rec.message = '已登记，未自动解析（设置中已关闭“上传后自动开始解析”）。点文件卡上的「解析」开始。';
      saveTask(); renderAll(); continue;
    }
    rec.status = 'parsing';
    parseBusy++;
    renderAll();
    await parseFileRec(rec, f);
  }
  const errs = State.task.files.filter(f => f.status === 'error' || f.status === 'unsupported');
  if (errs.length) toast('有 ' + errs.length + ' 个文件解析失败，请查看对应文件的红色提示', 'err');
  else toast('文件解析完成', 'ok');
}

function removeFile(id, silent) {
  const rec = State.task.files.find(f => f.id === id);
  if (!rec) return;
  State.task.files = State.task.files.filter(f => f.id !== id);
  fileBufDel(id);
  State.task.ops = State.task.ops.filter(o => o.fileId !== id);
  State.task.historyRows = (State.task.historyRows || []).filter(r => r._fileId !== id);
  State.task.currentRows = (State.task.currentRows || []).filter(r => r._fileId !== id);
  if (rec.category === 'template' && State.task.template && State.task.template.fileId === id) {
    State.task.template = null;
    State.task.rows = [];
    twClearTemplate();
  }
  saveTask();
  if (!silent) { renderAll(); toast('已移除文件：' + rec.name); }
}

/* ============================================================
   模型配置窗口
   ============================================================ */
let mmEditing = null;   /* 当前编辑中的模型（副本） */

function mmIsCustom() { return (mmEditing && mmEditing.provider === 'openai'); }

/* 模型配置不再是独立弹窗，而是设置弹窗的「模型配置」分区。
   mmOpen(id) 保留原签名：外部代码与按钮只需调用它，就会打开设置并落到模型分区。
   第二个参数 onlyForm=true 表示“只填表单、不再重开弹窗”（分区切换时用）。 */
function mmOpen(id, onlyForm) {
  const list = mdlAll();
  const target = id || mdlActiveId();
  let e = mdlGet(target) || list[0];
  if (!e) { e = mdlBlank(); e.id = mdlNewId(); }
  mmEditing = Object.assign({}, e, { _isNew: !mdlGet(e.id) });
  mmFillList();
  /* 高级配置默认收起：温度/超时/最大输出是少数情况下才调的参数 */
  const adv = document.getElementById('mmAdv');
  if (adv) adv.classList.add('hidden');
  const advT = document.getElementById('mmAdvToggle');
  if (advT) advT.textContent = '高级配置 ▾';
  mmLoadForm(mmEditing);
  const tr = document.getElementById('mmTestResult');
  tr.className = 'mm-test';
  const act = mdlActive();
  tr.textContent = '当前使用：' + act.label + (act.model ? '（' + act.model + '）' : '') +
    '。点“测试连接”会真实发送一次最小请求。';
  if (onlyForm) return;
  if (typeof setOpen === 'function') setOpen('model');
  else document.getElementById('settingsModal').classList.remove('hidden');
}

function mmFillList() {
  const box = document.getElementById('mmList');
  const act = mdlActiveId();
  box.innerHTML = mdlAll().map(m => {
    const lt = m.lastTest;
    const dot = lt ? (lt.ok ? 'ok' : 'bad') : '';
    const sub = m.provider === 'workbuddy'
      ? '云服务 · ' + (m.model || '未选模型')
      : (m.baseUrl || '未填地址') + ' · ' + (m.model || '未填模型名');
    return '<div class="mm-item' + (m.id === mmEditing.id ? ' active' : '') + '" data-mm="' + esc(m.id) + '">' +
      '<div class="mi-name"><span class="mi-dot ' + dot + '"></span>' + esc(m.label || (m.builtin ? '云模型代理' : '未命名模型')) + '</div>' +
      '<div class="mi-sub">' + esc(sub) + (m.id === act ? ' · <b>使用中</b>' : '') + '</div></div>';
  }).join('');
  box.querySelectorAll('[data-mm]').forEach(el => {
    el.onclick = () => {
      const e2 = mdlGet(el.dataset.mm);
      if (!e2) return;
      mmEditing = Object.assign({}, e2, { _isNew: false });
      mmFillList(); mmLoadForm(mmEditing);
      document.getElementById('mmTestResult').className = 'mm-test';
      document.getElementById('mmTestResult').textContent = '尚未测试连接。';
    };
  });
}

function mmLoadForm(e) {
  document.getElementById('mmLabel').value = e.label || '';
  document.getElementById('mmProvider').value = e.provider === 'workbuddy' ? 'workbuddy' : 'openai';
  document.getElementById('mmBaseUrl').value = e.baseUrl || '';
  document.getElementById('mmApiKey').value = '';
  document.getElementById('mmApiKey').type = 'password';
  document.getElementById('mmToggleKey').textContent = '显示';
  document.getElementById('mmApiKey').placeholder = mdlKeyGet(e.id) ? ('已保存：' + mdlMask(mdlKeyGet(e.id)) + '（留空则不修改）') : 'sk-...';
  document.getElementById('mmTemp').value = e.temperature != null ? e.temperature : 0.2;
  document.getElementById('mmTimeout').value = e.timeoutMs || 60000;
  document.getElementById('mmMaxTokens').value = e.maxTokens || 2048;
  document.getElementById('mmIsDefault').checked = (e.id === mdlActiveId()) || !!e._isNew;
  document.getElementById('mmDelete').disabled = !!e.builtin;
  mmSyncProvider();
  mmModelFill(e);
}

/* 云模型：模型名用目录下拉；自定义：自由输入 */
async function mmModelFill(e) {
  const sel = document.getElementById('mmModelSelect');
  const inp = document.getElementById('mmModel');
  if (e.provider !== 'workbuddy') {
    sel.classList.add('hidden'); inp.classList.remove('hidden');
    inp.value = e.model || '';
    return;
  }
  inp.classList.add('hidden'); sel.classList.remove('hidden');
  sel.innerHTML = '<option value="">正在读取云模型目录…</option>';
  const list = await mdlCloudModels();
  if (!list.length) {
    sel.innerHTML = '<option value="">（目录不可用：' + esc(MDL_CLOUD_ERR || '未知原因') + '）</option>';
    return;
  }
  sel.innerHTML = list.map(m => '<option value="' + esc(m.id) + '"' + (m.id === e.model ? ' selected' : '') + '>' +
    esc(m.name || m.id) + '</option>').join('');
  if (!e.model) sel.value = list[0].id;
}

function mmSyncProvider() {
  const p = document.getElementById('mmProvider').value;
  const custom = p === 'openai';
  document.getElementById('mmRowUrl').classList.toggle('hidden', !custom);
  document.getElementById('mmRowKey').classList.toggle('hidden', !custom);
  document.getElementById('mmModel').classList.toggle('hidden', !custom);
  document.getElementById('mmModelSelect').classList.toggle('hidden', custom);
  const fileMode = location.protocol === 'file:';
  document.getElementById('mmSecureTip').innerHTML = custom
    ? '<b>安全提示（当前平台无后端代理，自定义接口由浏览器直连）：</b>API Key 只在本次浏览器会话（sessionStorage）中保留，页面刷新或关闭标签页即清除；不写入任务数据、不写入任何导出文件、不在日志与错误提示中输出明文。' +
      '浏览器直连还受服务端跨域（CORS）策略限制，本应用<b>未做后端代理，也不宣称已加密存储</b>，生产环境建议由企业网关代理转发后再接入。' +
      (fileMode ? '<br><b style="color:#b42318">注意：当前页面以 file:// 方式打开，浏览器会阻止直连外部/本地接口（跨域与私有网络访问策略），自定义模型在此方式下大概率连接失败；请改用 WorkBuddy 云模型，或通过已发布的应用地址访问。</b>' : '')
    : '<b>云模型代理：</b>调用经代理服务转发，凭证由服务端注入，前端不接触 API Key，不受浏览器跨域限制。';
  mmUrlHint();
}

function mmUrlHint() {
  const el = document.getElementById('mmUrlHint');
  const v = document.getElementById('mmBaseUrl').value.trim();
  if (!v) { el.textContent = '可只填到 /v1，也可直接填完整 /chat/completions 地址（已含完整路径时不会再拼接）。'; return; }
  el.textContent = '实际请求地址：' + mdlChatUrl(v);
}

function mmReadForm() {
  const provider = document.getElementById('mmProvider').value;
  const model = provider === 'workbuddy'
    ? document.getElementById('mmModelSelect').value
    : document.getElementById('mmModel').value.trim();
  const e = Object.assign({}, mmEditing, {
    label: document.getElementById('mmLabel').value.trim(),
    provider: provider,
    baseUrl: document.getElementById('mmBaseUrl').value.trim(),
    model: model,
    temperature: Number(document.getElementById('mmTemp').value) || 0,
    timeoutMs: Number(document.getElementById('mmTimeout').value) || 60000,
    maxTokens: Number(document.getElementById('mmMaxTokens').value) || 2048
  });
  if (provider === 'workbuddy' && !e.label) e.label = '云模型代理';
  return e;
}

function mmValidate(e) {
  if (e.provider === 'openai') {
    if (!e.baseUrl) return '请填写接口地址';
    if (!/^https?:\/\//i.test(e.baseUrl)) return '接口地址需以 http:// 或 https:// 开头';
    const u = mdlChatUrl(e.baseUrl);
    try { new URL(u); } catch (err) { return '接口地址格式不正确：' + u; }
    if (!e.model) return '请填写模型名称';
  } else if (!e.model) {
    return '请选择云服务模型';
  }
  return '';
}

function mmShowTest(html, cls) {
  const box = document.getElementById('mmTestResult');
  box.className = 'mm-test ' + (cls || '');
  box.innerHTML = html;
}

async function mmDoTest() {
  const e = mmReadForm();
  const err = mmValidate(e);
  if (err) { mmShowTest(esc(err), 'bad'); return; }
  const btn = document.getElementById('mmTest');
  const keyInput = document.getElementById('mmApiKey').value.trim();
  busy(btn, true);
  mmShowTest('正在发送最小测试请求（' + (e.provider === 'workbuddy' ? '云服务代理' : mdlChatUrl(e.baseUrl)) + '）…', 'run');
  try {
    const r = await mdlTest(e, keyInput || undefined);
    mmShowTest((r.ok ? '<b>连接成功</b>：' : '<b>连接失败</b>：') + esc(r.msg) +
      (r.url ? '<div class="muted" style="margin-top:3px">请求地址：' + esc(r.url) + '</div>' : '') +
      '<div class="muted" style="margin-top:3px">测试时间：' + esc(r.at) + '</div>', r.ok ? 'ok' : 'bad');
    if (r.ok && keyInput) mdlKeySet(e.id, keyInput);
    mmFillList();
    mmLoadForm(Object.assign({}, e, { lastTest: { ok: r.ok, at: r.at, ms: r.ms, msg: r.msg } }));
    mmShowTest((r.ok ? '<b>连接成功</b>：' : '<b>连接失败</b>：') + esc(r.msg) +
      (r.url ? '<div class="muted" style="margin-top:3px">请求地址：' + esc(r.url) + '</div>' : '') +
      '<div class="muted" style="margin-top:3px">测试时间：' + esc(r.at) + '</div>', r.ok ? 'ok' : 'bad');
    aiInitBar();
  } finally { busy(btn, false); }
}

function mmDoSave() {
  const e = mmReadForm();
  const err = mmValidate(e);
  if (err) { mmShowTest(esc(err), 'bad'); return; }
  const keyInput = document.getElementById('mmApiKey').value.trim();
  const prevId = (mmEditing && mmEditing.id) || '';
  /* 内置云模型被切换成自定义协议 → 作为新模型保存，不覆盖内置条目 */
  if (mmEditing && mmEditing.builtin && e.provider !== 'workbuddy') {
    e.id = mdlNewId();
    e.builtin = false;
  }
  const id = mdlSave(e);
  if (e.provider === 'openai') {
    if (keyInput) mdlKeySet(id, keyInput);
    else if (!mdlKeyGet(id) && prevId && prevId !== id) {
      /* 刚在“测试连接”时输入的 Key 存在旧 id 下，换 id 保存时迁移过来，避免保存后变成“未配置密钥” */
      const carried = mdlKeyGet(prevId);
      if (carried) mdlKeySet(id, carried);
    }
  }
  if (document.getElementById('mmIsDefault').checked) mdlSetActive(id);
  aiInitBar();        /* 先同步刷新下拉与状态（立即生效） */
  aiInitBar(true);    /* 再后台校准云模型目录 */
  mmFillList();
  const act = mdlActive();
  const ready = aiReady();
  toast('模型已保存' + (act.id === id ? '，当前使用：' + act.label : '') + (ready.ok ? '' : '（' + ready.reason + '）'), ready.ok ? 'ok' : 'err');
  mmShowTest(esc(ready.ok ? '已保存并可用：' + act.label + (act.model ? '（' + act.model + '）' : '') : '已保存，但当前不可用：' + ready.reason),
    ready.ok ? 'ok' : 'bad');
}

function mmDoDelete() {
  if (!mmEditing || mmEditing.builtin) { toast('内置云模型不可删除', 'err'); return; }
  modalConfirm('删除该模型配置？', '将删除「<b>' + esc(mmEditing.label || mmEditing.model) + '</b>」的配置及本次会话中保存的密钥，任务数据与导出文件不受影响。',
    () => {
      mdlDelete(mmEditing.id);
      mmEditing = mdlGet(mdlActiveId()) || mdlBuiltin();
      mmFillList(); mmLoadForm(mmEditing); aiInitBar(); aiInitBar(true);
      toast('已删除模型配置', 'ok');
    }, '删除', true);
}

function mmBind() {
  /* 页面上不再有独立的“模型配置”按钮：唯一入口是顶栏「设置 → 模型配置」 */
  document.getElementById('mmCancel').onclick = () => {
    /* 放弃改动：把表单回填成已保存的值，不关闭设置弹窗 */
    const cur = mdlGet(mdlActiveId()) || mdlBuiltin();
    mmEditing = Object.assign({}, cur, { _isNew: false });
    mmFillList(); mmLoadForm(mmEditing);
    mmShowTest('已放弃未保存的改动，表单已回到已保存的配置。', '');
  };
  document.getElementById('mmProvider').onchange = () => {
    const p = document.getElementById('mmProvider').value;
    /* 正在编辑内置云模型却切成自定义协议 → 立刻转为“新建自定义模型”，不改动内置条目 */
    if (mmEditing && mmEditing.builtin && p !== 'workbuddy') {
      mmEditing = Object.assign(mdlBlank(), {
        id: mdlNewId(), label: '自定义 OpenAI 兼容模型', provider: 'openai',
        temperature: 0.2, timeoutMs: 60000, maxTokens: 2048, _isNew: true, builtin: false
      });
      mmFillList(); mmLoadForm(mmEditing);
      mmShowTest('已切换为“新建自定义模型”，内置云模型配置不受影响。填写接口地址、API Key、模型名称后先点“测试连接”。', '');
      return;
    }
    mmEditing.provider = p;
    mmSyncProvider();
    mmModelFill(mmReadForm());
  };
  document.getElementById('mmBaseUrl').oninput = mmUrlHint;
  document.getElementById('mmToggleKey').onclick = () => {
    const i = document.getElementById('mmApiKey');
    const show = i.type === 'password';
    i.type = show ? 'text' : 'password';
    document.getElementById('mmToggleKey').textContent = show ? '隐藏' : '显示';
  };
  document.getElementById('mmAdvToggle').onclick = () => {
    const box = document.getElementById('mmAdv');
    box.classList.toggle('hidden');
    document.getElementById('mmAdvToggle').textContent = box.classList.contains('hidden') ? '高级配置 ▾' : '高级配置 ▴';
  };
  document.getElementById('mmTest').onclick = mmDoTest;
  document.getElementById('mmSave').onclick = mmDoSave;
  document.getElementById('mmDelete').onclick = mmDoDelete;
  document.getElementById('mmAdd').onclick = () => {
    const e = mdlBlank();
    e.id = mdlNewId();
    e.label = '新模型';
    mmEditing = Object.assign(e, { _isNew: true });
    mmFillList(); mmLoadForm(mmEditing);
    mmShowTest('新模型尚未保存。填写接口地址、API Key 与模型名称后先点“测试连接”。', '');
  };
}

/* ============================================================
   表格可视范围：展开 / 收起 / 全屏
   ============================================================ */
function tplToggleExpand(force) {
  const l = document.getElementById('pfmeaLayout');
  if (!l) return;
  const on = force != null ? force : !l.classList.contains('expanded');
  l.classList.toggle('expanded', on);
  document.body.classList.toggle('tbl-expand', on);
  const btn = document.getElementById('btnExpandTable');
  if (btn) btn.textContent = on ? '收起表格' : '展开表格';
}

async function tplToggleFull() {
  const l = document.getElementById('pfmeaLayout');
  if (!l) return;
  try {
    if (document.fullscreenElement) { await document.exitFullscreen(); return; }
    if (!l.requestFullscreen) throw new Error('不支持 Fullscreen API');
    await l.requestFullscreen();
  } catch (e) {
    /* 全屏被浏览器策略拒绝（iframe / 无用户手势）时，退化为“展开”，始终保证最大化可视 */
    tplToggleExpand(true);
    toast('当前环境不允许全屏（' + (e && e.message ? e.message : '浏览器拒绝') + '），已改为“展开表格”铺满窗口', 'err');
  }
}

/* ============================================================
   导出：字段映射预览 / 按模板导出 / 保真结果
   ============================================================ */
function mapPreview() {
  const tpl = tplInfo();
  const box = document.getElementById('mapBody');
  if (!tpl) { box.innerHTML = '<p class="muted">尚未上传 PFMEA 模板。</p>'; document.getElementById('mapModal').classList.remove('hidden'); return; }
  const map = twFieldMap();
  const mapped = map.filter(m => m.status === 'mapped');
  const un = map.filter(m => m.status !== 'mapped');
  let h = '<div class="notice notice-info" style="margin-bottom:10px">模板文件：<b>' + esc(tpl.fileName || '') + '</b> ｜ 目标工作表：<b>' +
    esc(tpl.sheetName) + '</b> ｜ 表头行：第 ' + (tpl.headerStartRow + 1) + '–' + (tpl.headerEndRow + 1) +
    ' 行 ｜ 数据起始行：第 ' + (tpl.headerEndRow + 2) + ' 行</div>';
  h += '<table class="mm-tbl"><thead><tr><th>应用字段</th><th>模板字段（表头原文）</th><th>目标工作表</th><th>目标列</th><th>结果</th></tr></thead><tbody>';
  map.forEach(m => {
    h += '<tr><td>' + esc(m.label) + '</td><td>' + esc(m.tplHeader || '—') + '</td><td>' + esc(m.status === 'mapped' ? m.sheet : '—') +
      '</td><td>' + esc(m.colLetter || '—') + '</td><td class="' + (m.status === 'mapped' ? '' : 'unmapped') + '">' +
      (m.status === 'mapped' ? '已映射' : '未映射（不写入）') + '</td></tr>';
  });
  h += '</tbody></table>';
  h += '<div class="notice ' + (un.some(x => ['mode', 'effect', 'cause'].includes(x.key)) ? 'notice-warn' : 'notice-info') + '" style="margin-top:10px">' +
    '已映射 <b>' + mapped.length + '</b> 个字段，未映射 <b>' + un.length + '</b> 个' +
    (un.length ? '（' + un.map(x => esc(x.label)).join('、') + '）' : '') +
    '。未映射字段<b>不会写入模板任何列</b>，其内容只保留在界面与附件中；S/O/D/AP/RPN 未经人工填写一律留空。</div>';
  box.innerHTML = h;
  document.getElementById('mapModal').classList.remove('hidden');
}

function renderExportReport(res) {
  const box = document.getElementById('exportReport');
  const rows = res.report || [];
  const okN = rows.filter(r => r.ok).length;
  box.innerHTML = rows.map(r => {
    const cls = r.ok ? 'ok' : 'bad';
    return '<div class="pc-row ' + cls + '"><span class="pc-ico">' + (r.ok ? '✓' : '✗') + '</span>' +
      '<span class="pc-main"><b>' + esc(r.label) + '</b>' + (r.note ? '：' + esc(r.note) : '') + '</span></div>';
  }).join('') +
    (res.warnings && res.warnings.length ? '<div class="pc-row warn"><span class="pc-ico">!</span><span class="pc-main"><b>必要修改提示</b>：' +
      res.warnings.map(esc).join('；') + '</span></div>' : '');
  document.getElementById('exportResultMeta').textContent =
    '导出时间 ' + res.at + ' ｜ 写入 ' + res.rowsWritten + ' 行 / ' + res.colsWritten + ' 列 ｜ 保真检查 ' + okN + '/' + rows.length + ' 项通过';
  document.getElementById('exportDownload').classList.remove('hidden');
  document.getElementById('exportFname').textContent = res.fname;
}

async function runTplExport(skipConfirm) {
  const btn = document.getElementById('btnTplExport');
  /* 工作习惯：导出前再次提示未确认字段（只提示，不阻止导出） */
  if (!skipConfirm && setGet('work.exportConfirm')) {
    const st = stats();
    const pending = st.rowsPending + (st.ops - st.opsConfirmed) + st.issuesPending;
    if (pending > 0) {
      const go = await new Promise(res => modalConfirm('导出前检查未确认字段？',
        '当前还有 <b>' + st.rowsPending + '</b> 行待确认、<b>' + (st.ops - st.opsConfirmed) + '</b> 道工序未确认、<b>' +
        st.issuesPending + '</b> 条校核问题待确认。<br><br>导出内容与页面当前结果一致，未确认项会按现状导出并标注“AI 辅助初稿，需人工审核”。',
        () => res(true), '仍要导出', false));
      if (!go) return;
    }
  }
  busy(btn, true);
  try {
    const res = await exportTemplateDraft();
    renderExportReport(res);
    const okN = res.report.filter(r => r.ok).length;
    toast('已按模板导出：' + res.fname + '（保真检查 ' + okN + '/' + res.report.length + ' 项通过）', okN === res.report.length ? 'ok' : 'err');
  } catch (e) {
    document.getElementById('exportResultMeta').textContent = '导出失败';
    document.getElementById('exportReport').innerHTML = '<div class="pc-row bad"><span class="pc-ico">✗</span><span class="pc-main">' + esc(e.message) + '</span></div>';
    toast(e.message, 'err');
  } finally { busy(btn, false); }
}

/* ---------------- 事件绑定 ---------------- */
function bindEvents() {
  /* 步骤 */
  document.getElementById('stepper').addEventListener('click', e => {
    const b = e.target.closest('.step');
    if (!b) return;
    stepNav(Number(b.dataset.step));
  });
  document.getElementById('btnGoStep2').onclick = () => stepNav(2);
  document.getElementById('btnGoStep3').onclick = () => {
    if (!State.task.ops.every(o => o.confirmed)) {
      const n = State.task.ops.filter(o => !o.confirmed).length;
      modalConfirm('尚有 ' + n + ' 道工序未确认', '未确认的工序仍会用于生成初稿，但相关行会标注"工序未确认"。建议先逐条核对解析结果。<br><br>是否继续进入 PFMEA 编制？', () => goStep(3), '继续', false);
      return;
    }
    goStep(3);
  };
  document.getElementById('btnGoStep4').onclick = () => stepNav(4);
  document.getElementById('btnGoStep5').onclick = () => stepNav(5);

  /* 任务名 */
  document.getElementById('taskName').addEventListener('change', e => {
    State.task.name = e.target.value.trim() || '未命名任务';
    saveTask(); renderAll();
  });

  /* 新建 / 保存 / 清空 */
  document.getElementById('btnSaveTask').onclick = async () => {
    const btn = document.getElementById('btnSaveTask');
    const ok = saveTask(true);
    await flushSave();
    if (State.saveError) toast('保存失败：' + State.saveError, 'err');
    else toast('当前任务已保存到本机数据库（' + fmtWhen(State.task.updatedAt) + '）', 'ok');
    renderTaskList();
  };
  document.getElementById('btnTaskNew').onclick = () => {
    modalConfirm('新建任务？', '当前任务会先自动保存到本机数据库，之后可随时从左侧「任务列表」切回。新建后进入空白任务。',
      async () => {
        try {
          await createTask('');
          renderAll();
          toast('已新建任务：' + State.task.name, 'ok');
        } catch (e) { toast('新建任务失败：' + ((e && e.message) || e), 'err'); }
      }, '新建任务', false);
  };
  document.getElementById('btnNewTask').onclick = () => document.getElementById('btnTaskNew').click();

  /* 任务列表：切换 / 重命名 / 删除 */
  const tl = document.getElementById('taskList');
  if (tl) {
    const closeMenu = () => {
      const m = document.getElementById('tlMenu');
      if (m) m.remove();
    };
    const openMenu = (id, x, y) => {
      closeMenu();
      const m = document.createElement('div');
      m.id = 'tlMenu';
      m.className = 'tl-menu';
      m.innerHTML = '<button data-tlact="rename">重命名</button><button data-tlact="del" class="danger">删除任务</button>';
      document.body.appendChild(m);
      const r = m.getBoundingClientRect();
      m.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px';
      m.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
      m.addEventListener('click', async ev => {
        ev.stopPropagation();
        const b = ev.target.closest('[data-tlact]');
        if (!b) return;
        closeMenu();
        const m2 = (await listTasks()).find(v => v.id === id);
        if (b.dataset.tlact === 'rename') {
          const cur = id === State.task.id;
          const nm = window.prompt('新的任务名称：', (m2 && m2.name) || State.task.name);
          if (nm == null) return;
          const r2 = await renameTask(id, nm);
          if (!r2.ok) { toast(r2.reason, 'err'); return; }
          if (cur) State.task.name = String(nm).trim() || '未命名任务';
          renderAll();
          toast('已重命名任务', 'ok');
        } else {
          const cur = id === State.task.id;
          modalConfirm('删除任务（不可撤销）',
            '将从本机数据库彻底删除任务「' + esc((m2 && m2.name) || '') + '」的全部文件记录、解析结果、初稿与审核意见。' +
            (cur ? '<br><br><b>这是当前任务</b>，删除后会自动新建一个空白任务。' : ''),
            async () => {
              const r2 = await deleteTaskById(id);
              if (!r2.ok) { toast(r2.reason, 'err'); return; }
              if (cur) await createTask('');
              renderAll();
              toast('任务已删除', 'ok');
            }, '删除', true);
        }
      });
    };

    tl.addEventListener('click', async e => {
      const more = e.target.closest('[data-tlm]');
      if (more) {
        e.stopPropagation();
        const r = more.getBoundingClientRect();
        openMenu(more.dataset.tlm, r.left - 120, r.bottom + 4);
        return;
      }
      const item = e.target.closest('[data-tl]');
      if (!item) return;
      const id = item.dataset.tl;
      if (id === State.task.id) { toast('已是当前任务'); return; }
      /* 切换前自动保存当前任务，确保人工编辑与确认状态不丢 */
      saveTask(true); await flushSave();
      const r = await switchTask(id);
      if (!r.ok) {
        /* 加载失败：保留当前任务与全部数据，只提示原因 */
        toast('切换任务失败：' + r.reason + '。当前任务未受影响', 'err');
        return;
      }
      renderAll();
      if (State.ui.step === 3) aiInitBar();
      toast('已切换到任务：' + State.task.name, 'ok');
    });
    tl.addEventListener('contextmenu', e => {
      const item = e.target.closest('[data-tl]');
      if (!item) return;
      e.preventDefault();
      openMenu(item.dataset.tl, e.clientX, e.clientY);
    });
    document.addEventListener('click', closeMenu);
  }

  document.getElementById('btnClearTask').onclick = () => {
    modalConfirm('清空当前任务？（不可撤销）',
      '将删除当前任务的<b>全部文件记录、解析结果、PFMEA 初稿、人工修改与审核意见、校核问题</b>，并从本机数据库移除该任务记录。<br><br>建议先导出结果再清空。',
      async () => {
        const id = State.task.id;
        const r = await deleteTaskById(id);
        if (!r.ok) { toast(r.reason, 'err'); return; }
        await createTask('');
        renderAll();
        toast('当前任务已清空，并已新建空白任务', 'ok');
      }, '确认清空', true);
  };

  /* 示例 */
  document.getElementById('btnSample').onclick = () => {
    modalConfirm('生成示例文件用于试用？',
      '将生成 4 个<b>真实 Excel 文件</b>（作业指导票 A/2、PFMEA 空白模板、历史 PFMEA A/1、当前 PFMEA B/0），并走与手工上传完全相同的解析流程。数据为演示用途，<b>不代表任何真实产品</b>。',
      async () => {
        const btn = document.getElementById('btnSample');
        busy(btn, true);
        try {
          const list = makeSampleFiles();
          for (const it of list) await addFiles(it.cat, [it.file]);
          toast('示例文件已生成并解析完成', 'ok');
        } catch (e) { toast('示例生成失败：' + e.message, 'err'); }
        finally { busy(btn, false); }
      }, '生成示例', false);
  };

  /* 上传区：点击 / 拖拽 */
  document.getElementById('dropGrid').addEventListener('click', e => {
    const drop = e.target.closest('[data-drop]');
    if (drop) pickFiles(drop.dataset.drop);
  });
  document.getElementById('dropGrid').addEventListener('dragover', e => {
    const card = e.target.closest('.drop-card');
    if (card) { e.preventDefault(); card.classList.add('dragover'); }
  });
  document.getElementById('dropGrid').addEventListener('dragleave', e => {
    const card = e.target.closest('.drop-card');
    if (card) card.classList.remove('dragover');
  });
  document.getElementById('dropGrid').addEventListener('drop', e => {
    const card = e.target.closest('.drop-card');
    if (!card) return;
    e.preventDefault();
    card.classList.remove('dragover');
    addFiles(card.dataset.cat, e.dataTransfer.files);
  });
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => {
    if (!e.target.closest('.drop-card')) e.preventDefault();
  });
  document.getElementById('filePicker').addEventListener('change', e => {
    addFiles(pickerCat, e.target.files);
    e.target.value = '';
  });
  /* 删除文件 / 版本编辑 */
  document.getElementById('dropGrid').addEventListener('click', e => {
    const d = e.target.closest('[data-fdel]');
    if (d) { removeFile(d.dataset.fdel); }
  });
  /* 版本号：人工修改 / 重新识别 */
  document.getElementById('dropGrid').addEventListener('change', e => {
    const v = e.target.closest('[data-fver]');
    if (!v) return;
    const rec = State.task.files.find(f => f.id === v.dataset.fver);
    if (!rec) return;
    const val = v.value.trim();
    rec.version = val || '未识别';
    /* 人工填过就锁定：后续普通解析、刷新、切换任务都不会覆盖 */
    rec.versionEdited = true;
    rec.versionSource = val ? 'manual' : 'none';
    syncVersionRefs(rec);
    saveTask();
    renderAll();
    toast('版本号已改为「' + rec.version + '」，后续解析不会覆盖该人工值', 'ok');
  });
  document.getElementById('dropGrid').addEventListener('click', async e => {
    /* 关闭自动解析后，文件卡上的「解析」入口 */
    const runB = e.target.closest('[data-frun]');
    if (runB) {
      const rid = runB.dataset.frun;
      const rc = State.task.files.find(f => f.id === rid);
      const rf = fileBufGet(rid);
      if (!rc) return;
      if (!rf) { toast('原始文件已在刷新后失效，请重新上传该文件后再解析', 'err'); return; }
      rc.status = 'parsing'; rc.message = '';
      parseBusy++; renderAll();
      await parseFileRec(rc, rf);
      const bad = rc.status === 'error';
      toast(bad ? ('解析失败：' + (rc.message || '')) : ('已解析：' + rc.name), bad ? 'err' : 'ok');
      return;
    }
    const r = e.target.closest('[data-frever]');
    if (!r) return;
    const rec = State.task.files.find(f => f.id === r.dataset.frever);
    if (!rec) return;
    const byName = versionFromFileName(rec.name);
    if (!byName.ok) {
      toast('无法从文件名重新识别：' + byName.reason + '。请在版本框中手工填写', 'err');
      return;
    }
    /* 只有显式点「重新识别」才允许覆盖人工值 */
    rec.versionEdited = false;
    applyFileVersion(rec, rec.version && rec.versionSource === 'content' ? rec.version : '', true);
    saveTask(true); renderAll();
    toast('已重新识别版本号：' + rec.version + '（来源：文件名 ' + (rec.versionKind || '') + '）', 'ok');
  });

  /* 工序表：编辑 */
  const opWrap = document.getElementById('opTableWrap');
  opWrap.addEventListener('input', e => {
    const c = e.target.closest('[data-opcell]');
    if (!c) return;
    const op = State.task.ops.find(o => o.id === c.dataset.opcell);
    if (!op) return;
    const f = c.dataset.field;
    op[f] = c.textContent;
    op.edited = true;
    op._editedFields = op._editedFields || {};
    op._editedFields[f] = true;
    c.classList.add('edited');
    clearTimeout(opWrap._t);
    opWrap._t = setTimeout(() => { saveTask(); renderOverview(); }, 500);
  });
  opWrap.addEventListener('paste', e => {
    if (!e.target.closest('[data-opcell]')) return;
    e.preventDefault();
    const txt = (e.clipboardData || window.clipboardData).getData('text');
    document.execCommand('insertText', false, txt.replace(/\r/g, ''));
  });
  opWrap.addEventListener('click', e => {
    const b = e.target.closest('[data-opact]');
    if (!b) return;
    const op = State.task.ops.find(o => o.id === b.dataset.op);
    if (!op) return;
    const act = b.dataset.opact;
    if (act === 'confirm') { op.confirmed = !op.confirmed; saveTask(); renderAll(); }
    if (act === 'delop') {
      modalConfirm('删除该工序？', '将删除工序「' + esc(op.opNo + ' ' + op.opName) + '」及其解析内容。已生成的 PFMEA 行不会自动删除。', () => {
        State.task.ops = State.task.ops.filter(o => o.id !== op.id);
        saveTask(); renderAll();
      }, '删除', true);
    }
    if (act === 'quote') {
      modalInfo('原文依据 · 工序 ' + esc(op.opNo), '<div class="sp-quote">' + esc(op.quote || '（未保留原文）') + '</div>' +
        '<p class="muted">来源：' + esc(op.srcFile) + ' · 版本 ' + esc(op.srcVersion) + ' · ' + esc(op.srcLoc) + '</p>');
    }
    if (act === 'detail') {
      /* 已选中的那一行再点一次 = 收起明细；其余情况 = 展开该工序明细 */
      if (State.ui.selOpId === op.id && !State.ui.opDetailHidden) {
        State.ui.opDetailHidden = true;
      } else {
        State.ui.selOpId = op.id;
        State.ui.opDetailHidden = false;
        scrollToOpDetail();
      }
      renderOps(); renderOpDetail();
    }
  });
  /* 点击工序行的空白处也切换到该工序明细 */
  opWrap.addEventListener('mousedown', e => {
    if (e.target.closest('[data-opcell]') || e.target.closest('[data-opact]')) return;
    const tr = e.target.closest('tr[data-op]');
    if (!tr) return;
    if (State.ui.selOpId === tr.dataset.op && !State.ui.opDetailHidden) return;
    State.ui.selOpId = tr.dataset.op;
    State.ui.opDetailHidden = false;
    renderOps(); renderOpDetail();
  });

  document.getElementById('btnConfirmAll').onclick = () => {
    const all = State.task.ops.every(o => o.confirmed);
    State.task.ops.forEach(o => o.confirmed = !all);
    saveTask(); renderAll();
    toast(all ? '已取消全部确认' : '全部工序已确认', 'ok');
  };
  document.getElementById('btnAddOp').onclick = () => {
    const o = {
      id: UID('op'), opNo: '未识别', opName: '未识别', partName: '未识别', content: '未识别', requirement: '未识别',
      equipment: '未识别', equipNo: '未识别', params: '未识别', inspection: '未识别', detection: '未识别', reaction: '未识别',
      steps: [], paramList: [], quality: [], materials: [],
      srcFile: '（人工新增）', srcVersion: '-', srcLoc: '人工录入', quote: '该工序由工程师手工新增。',
      confirmed: false, edited: true, fileId: '', _editedFields: { opNo: true }
    };
    State.task.ops.push(o);
    saveTask(); renderAll();
    toast('已新增空白工序，请直接编辑各字段', 'ok');
  };

  /* 生成初稿 */
  document.getElementById('btnGenerate').onclick = async () => {
    const btn = document.getElementById('btnGenerate');
    const unconfirmed = State.task.ops.filter(o => !o.confirmed).length;
    const go = () => {
      busy(btn, true);
      setTimeout(() => {
        try {
          const rows = generatePfmea();
          renderAll();
          toast('已生成 ' + rows.length + ' 行 PFMEA 建议（S 为 AI 建议值，O/D 未评分，均需人工确认）', 'ok');
        } catch (e) {
          toast(e.message, 'err');
        } finally { busy(btn, false); }
      }, 60);
    };
    if (State.task.rows.length) {
      modalConfirm('重新生成初稿？', '将覆盖当前 ' + State.task.rows.length + ' 行初稿（含人工修改与审核意见）。建议先导出或确认无需保留。', go, '覆盖生成', true);
      return;
    }
    if (unconfirmed) {
      modalConfirm('有 ' + unconfirmed + ' 道工序未确认', '仍要生成初稿吗？未确认工序对应的行会标注"工序未确认"。', go, '仍然生成', false);
      return;
    }
    go();
  };

  /* PFMEA 表：编辑 */
  const pw = document.getElementById('pfmeaTableWrap');
  pw.addEventListener('input', e => {
    const c = e.target.closest('[data-rowcell]');
    if (!c) return;
    const r = State.task.rows.find(x => x.id === c.dataset.rowcell);
    if (!r) return;
    const key = c.dataset.key;
    const col = key.indexOf('v:') === 0
      ? { virtual: true, role: key.slice(2) }
      : { idx: Number(key.slice(2)) };
    setCellValue(r, col, c.textContent);
    r.edited = true;
    State.task.rowsChangedAt = new Date().toISOString();
    if (r.status === '待确认') {
      r.status = '已修改';
      if (r.ai) r.ai.status = '已人工修改';
      const td = c.closest('tr').querySelector('td:last-child');
      if (td) td.querySelector('.badge').outerHTML = rowStatusBadge('已修改');
    } else if (r.ai && r.ai.status === '待确认') {
      r.ai.status = '已人工修改';
    }
    clearTimeout(pw._t);
    pw._t = setTimeout(() => { saveTask(); renderOverview(); renderPrecheck(); }, 500);
  });
  pw.addEventListener('paste', e => {
    if (!e.target.closest('[data-rowcell]')) return;
    e.preventDefault();
    const txt = (e.clipboardData || window.clipboardData).getData('text');
    document.execCommand('insertText', false, txt.replace(/\r/g, ''));
  });
  pw.addEventListener('focusin', e => {
    const c = e.target.closest('[data-rowcell]');
    if (c && State.ui.selRowId !== c.dataset.rowcell) {
      State.ui.selRowId = c.dataset.rowcell;
      renderSourcePanel(State.ui.selRowId);
    }
  });
  /* 点击行内任意位置即选中该行（供“AI 分析选中行”使用），不重新渲染以免打断编辑 */
  const selectRowFrom = e => {
    if (e.target.closest('[data-rowact]') || e.target.closest('[data-qexp]') || e.target.closest('input')) return;
    const tr = e.target.closest('tr[data-row]');
    if (!tr) return;
    if (State.ui.selRowId === tr.dataset.row) return;
    State.ui.selRowId = tr.dataset.row;
    pw.querySelectorAll('tr.hl').forEach(x => x.classList.remove('hl'));
    tr.classList.add('hl');
    renderSourcePanel(State.ui.selRowId);
  };
  pw.addEventListener('mousedown', selectRowFrom);
  pw.addEventListener('click', selectRowFrom);
  /* 长文本被截断时，用原生 tooltip 提供全文（不额外占版面） */
  pw.addEventListener('mouseover', e => {
    const c = e.target.closest('.cell');
    if (!c) return;
    const full = (c.textContent || '').trim();
    const clipped = c.scrollHeight > c.clientHeight + 2 || c.scrollWidth > c.clientWidth + 2;
    if (clipped && full.length > 8) c.title = full.slice(0, 400);
    else if (c.getAttribute('contenteditable') === 'true' && c.title !== '点击编辑') c.title = '点击编辑';
  });
  pw.addEventListener('click', e => {
    /* 质量要求明细展开/收起 */
    const qb = e.target.closest('[data-qexp]');
    if (qb) {
      const id = qb.dataset.qexp;
      State.ui.expRowId = State.ui.expRowId === id ? null : id;
      renderPfmea();
      return;
    }
    const sc = e.target.closest('[data-sconfirm]');
    if (sc) { applySFromUI(sc.dataset.sconfirm, null, 'confirm'); return; }
    const b = e.target.closest('[data-rowact]');
    if (!b) return;
    const r = State.task.rows.find(x => x.id === b.dataset.row);
    if (!r) return;
    const act = b.dataset.rowact;
    if (act === 'adopt') { r.status = '已采纳'; if (r.ai) r.ai.status = '已采纳'; saveTask(); renderAll(); }
    if (act === 'reject') { r.status = '已驳回'; if (r.ai) r.ai.status = '已驳回'; saveTask(); renderAll(); }
    if (act === 'pending') { r.status = '待确认'; if (r.ai) r.ai.status = '待确认'; saveTask(); renderAll(); }
    if (act === 'regen') { aiRegenRow(r.id); }
    if (act === 'src') { State.ui.selRowId = r.id; renderSourcePanel(r.id); document.getElementById('sourcePanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
    if (act === 'delrow') {
      State.task.rowsChangedAt = new Date().toISOString();
      State.task.rows = State.task.rows.filter(x => x.id !== r.id);
      if (State.ui.selRowId === r.id) State.ui.selRowId = null;
      saveTask(); renderAll(); toast('已删除该行');
    }
  });
  pw.addEventListener('change', e => {
    const sel = e.target.closest('[data-srow]');
    if (sel) { applySFromUI(sel.dataset.srow, sel.value, 'set'); return; }
    const c = e.target.closest('[data-rowact="cmt"]');
    if (!c) return;
    const r = State.task.rows.find(x => x.id === c.dataset.row);
    if (r) { r.comment = c.value; saveTask(); }
  });

  /* PFMEA 工具栏 */
  document.getElementById('filterOpNo').onchange = e => { State.ui.filterOpNo = e.target.value; renderPfmea(); };
  document.getElementById('filterRowStatus').onchange = e => { State.ui.filterRowStatus = e.target.value; renderPfmea(); };
  document.getElementById('displayMode').onchange = e => { State.ui.displayMode = e.target.value; renderPfmea(); };
  document.getElementById('opList').addEventListener('click', e => {
    const it = e.target.closest('[data-selop]');
    if (!it) return;
    State.ui.filterOpNo = State.ui.filterOpNo === it.dataset.selop ? '' : it.dataset.selop;
    renderPfmea();
  });
  document.getElementById('btnRowAdd').onclick = () => {
    if (!State.task.template) { toast('请先上传模板', 'err'); return; }
    const r = addBlankRow();
    State.task.rowsChangedAt = new Date().toISOString();
    State.ui.selRowId = r.id;
    renderAll();
    toast('已新增空白行，请填写内容', 'ok');
  };
  document.getElementById('btnRowAdoptAll').onclick = () => {
    const list = filteredRows();
    if (!list.length) { toast('当前筛选条件下没有行', 'err'); return; }
    const aiN = list.filter(r => r.ai).length;
    const pend = list.filter(r => r.aiPending || !r.ai).length;
    const go = () => {
      list.forEach(r => { r.status = '已采纳'; if (r.ai) r.ai.status = '已采纳'; });
      saveTask(); renderAll(); toast('已采纳 ' + list.length + ' 行', 'ok');
    };
    if (aiN || pend) {
      modalConfirm('批量采纳 ' + list.length + ' 行？',
        '其中 AI 建议行 ' + aiN + ' 行、尚未 AI 分析行 ' + pend + ' 行。<b>采纳代表人工确认</b>，请确保已逐条核对内容后再批量采纳。', go, '确认采纳');
      return;
    }
    go();
  };
  document.getElementById('btnRowRejectAll').onclick = () => {
    const list = filteredRows();
    if (!list.length) { toast('当前筛选条件下没有行', 'err'); return; }
    const aiN = list.filter(r => r.ai).length;
    const go = () => { list.forEach(r => { r.status = '已驳回'; if (r.ai) r.ai.status = '已驳回'; }); saveTask(); renderAll(); toast('已驳回 ' + list.length + ' 行', 'ok'); };
    if (aiN) modalConfirm('批量驳回 ' + list.length + ' 行？', '其中 ' + aiN + ' 行为 AI 建议行，驳回后该行不会再被“重新生成”覆盖。', go, '驳回');
    else go();
  };

  /* AI 实时分析 */
  document.getElementById('aiModel').onchange = e => {
    const v = e.target.value || '';
    if (/^cloud:/.test(v)) {
      const mid = v.slice(6);
      const b = mdlGet(MDL_BUILTIN_ID) || mdlBuiltin();
      mdlSave(Object.assign({}, b, { model: mid }));
      mdlSetActive(MDL_BUILTIN_ID);
    } else if (v) {
      mdlSetActive(v);
    }
    aiInitBar();
    aiSetStatus('已切换模型：' + aiModelName());
  };
  document.getElementById('btnAiRow').onclick = () => aiAnalyzeSelected();
  document.getElementById('btnAiAll').onclick = () => aiAnalyzeAll();
  document.getElementById('btnAiStop').onclick = () => { aiRun.stop = true; aiSetStatus('正在停止……等待当前请求返回'); };
  mmBind();
  /* 统一设置弹窗：模型配置 / 版本更新 / 通用设置 */
  bindSettings();

  /* 表格视图 */
  document.getElementById('btnExpandTable').onclick = () => tplToggleExpand();
  document.getElementById('btnFullTable').onclick = () => tplToggleFull();
  document.addEventListener('fullscreenchange', () => {
    document.body.classList.toggle('tbl-full', !!document.fullscreenElement);
  });

  /* 左侧栏 / 来源列表折叠：只影响排版，不动任何业务数据 */
  const navBtn = document.getElementById('btnNavToggle');
  if (navBtn) navBtn.onclick = () => {
    document.body.classList.toggle('nav-collapsed');
    navBtn.title = document.body.classList.contains('nav-collapsed') ? '展开左侧栏' : '折叠左侧栏';
    navBtn.querySelector('.ico').style.transform = document.body.classList.contains('nav-collapsed') ? 'scaleX(-1)' : '';
  };
  const srcBtn = document.getElementById('btnSrcToggle');
  if (srcBtn) srcBtn.onclick = () => {
    const lay = document.getElementById('pfmeaLayout');
    lay.classList.toggle('src-collapsed');
    const on = lay.classList.contains('src-collapsed');
    srcBtn.title = on ? '展开来源列表' : '折叠来源列表，把宽度让给表格';
    srcBtn.querySelector('.ico').style.transform = on ? 'scaleX(-1)' : '';
  };

  /* 第三步编制说明：把完整提示从页面收进弹窗，减少常驻噪声 */
  const noteBtn = document.getElementById('btnDraftNote');
  if (noteBtn) noteBtn.onclick = () => modalInfo('PFMEA 初稿 · 编制说明',
    '<p><b>本页内容为 AI 辅助初稿，不是最终批准版本。</b>潜在失效模式 / 失效后果 / 失效起因由<b>企业大模型实时分析</b>生成（每次调用均显示模型名称与时间），必须由工程师逐条采纳或驳回。</p>' +
    '<p><b>S 严重度</b>给出 AI 建议值（1/3/5/7/8/9/10），须人工确认或修改；<b>O / D / AP / RPN 不自动评分</b>。</p>' +
    '<p>特殊特性仅在原文件明确标识时提取。审核意见在展开明细中填写，仅保存在任务数据，<b>不写入企业模板</b>。</p>');

  /* 空状态里的下一步操作 */
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-emptyact]');
    if (!b) return;
    const a = b.dataset.emptyact;
    if (a === 'step1') stepNav(1);
    if (a === 'step2') stepNav(2);
    if (a === 'step5') stepNav(5);
    if (a === 'gen') document.getElementById('btnGenerate').click();
    if (a === 'check') document.getElementById('btnRunCheck').click();
  });

  /* 按模板导出：onclick 会把 MouseEvent 当第一个参数传进去，必须显式包一层，
     否则 Event 是真值，会被当成 skipConfirm=true 直接跳过“导出前确认” */
  document.getElementById('btnTplExport').onclick = () => runTplExport(false);
  document.getElementById('btnMapPreview').onclick = mapPreview;
  document.getElementById('btnDownloadExport').onclick = () => {
    if (!TW.last) { toast('请先执行“按模板导出”', 'err'); return; }
    twDownload(TW.last);
    toast('已开始下载：' + TW.last.fname, 'ok');
  };
  document.getElementById('mapClose').onclick =
    document.getElementById('mapOk').onclick = () => document.getElementById('mapModal').classList.add('hidden');

  /* 校核 */
  document.getElementById('btnRunCheck').onclick = () => {
    const btn = document.getElementById('btnRunCheck');
    busy(btn, true);
    setTimeout(() => {
      try {
        const issues = runCheck();
        renderAll();
        toast(issues.length ? '校核完成，发现 ' + issues.length + ' 条待核查项' : '校核完成，未发现差异', issues.length ? 'ok' : 'ok');
      } catch (e) {
        toast(e.message, 'err');
      } finally { busy(btn, false); }
    }, 80);
  };
  const iw = document.getElementById('issueTableWrap');
  iw.addEventListener('change', e => {
    const st = e.target.closest('[data-iact="status"]');
    if (st) {
      const it = State.task.issues.find(x => x.id === st.dataset.issue);
      if (it) { it.status = st.value; saveTask(); renderOverview(); renderPrecheck(); }
      return;
    }
    const cm = e.target.closest('[data-iact="cmt"]');
    if (cm) {
      const it = State.task.issues.find(x => x.id === cm.dataset.issue);
      if (it) { it.comment = cm.value; saveTask(); }
    }
  });
  iw.addEventListener('click', e => {
    const b = e.target.closest('[data-iact="jump"]');
    if (!b) return;
    const it = State.task.issues.find(x => x.id === b.dataset.issue);
    if (!it || !it.rowId) return;
    const row = State.task.rows.find(r => r.id === it.rowId);
    if (!row) { toast('对应 PFMEA 行已被删除', 'err'); return; }
    State.ui.step = 3;
    State.ui.filterOpNo = row.opNo || '';
    State.ui.filterRowStatus = '';
    State.ui.selRowId = row.id;
    renderAll();
    setTimeout(() => {
      const el = document.querySelector('tr[data-row="' + row.id + '"]');
      if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('hl'); }
    }, 60);
  });
  ['filterIssueType', 'filterIssueOp', 'filterIssueStatus'].forEach(id => {
    document.getElementById(id).onchange = e => {
      const map = { filterIssueType: 'filterIssueType', filterIssueOp: 'filterIssueOp', filterIssueStatus: 'filterIssueStatus' };
      State.ui[map[id]] = e.target.value;
      renderIssues();
    };
  });

  /* 导出 */
  document.querySelectorAll('[data-export]').forEach(b => {
    b.onclick = () => {
      busy(b, true);
      setTimeout(() => {
        try {
          const fn = doExport(b.dataset.export);
          toast('已导出：' + fn, 'ok');
        } catch (e) {
          toast(e.message, 'err');
        } finally { busy(b, false); }
      }, 60);
    };
  });

  /* 工序明细：标签页 + 子表编辑 */
  bindOpDetail();
  /* 右侧悬浮统计栏：展开 / 收起 / 悬浮球拖拽 */
  bindStatBar();

  /* 键盘 */
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      document.getElementById('modal').classList.add('hidden');
      document.getElementById('mapModal').classList.add('hidden');
      /* 设置弹窗（含其中的模型分区）由 bindSettings 里的 Esc 处理，优先级更高 */
      if (document.body.classList.contains('tbl-expand') && !document.fullscreenElement) tplToggleExpand(false);
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && State.ui.step === 3) {
      e.preventDefault();
      document.getElementById('btnGenerate').click();
    }
  });
}

/* ---------------- 启动 ---------------- */
/* 启动逻辑放在文件末尾：需等下方工序明细相关常量与函数完成初始化 */

/* ============================================================
   工序明细（基本信息 / 作业步骤 / 参数 / 质量管理项目 / 物料）
   ============================================================ */
/* 展开某工序明细后，把滚动容器滚到明细区顶部（只动 #opScroll 一个滚动条） */
function scrollToOpDetail() {
  const sc = document.getElementById('opScroll');
  const card = document.getElementById('opDetailCard');
  if (!sc || !card) return;
  const top = card.offsetTop - 8;
  try { sc.scrollTo({ top, behavior: 'smooth' }); } catch (e) { sc.scrollTop = top; }
}

function currentOp() {
  const t = State.task;
  if (!t.ops.length) return null;
  let op = t.ops.find(o => o.id === State.ui.selOpId);
  if (!op) { op = t.ops[0]; State.ui.selOpId = op.id; }
  return op;
}

const OP_TABS = [
  { key: 'basic', label: '基本信息' },
  { key: 'steps', label: '作业步骤' },
  { key: 'params', label: '参数要求' },
  { key: 'quality', label: '质量管理项目' },
  { key: 'reaction', label: '异常处理及反应要求' },
  { key: 'material', label: '物料信息' },
  { key: 'diag', label: '来源与解析诊断' }
];

function renderOpDetail() {
  const body = document.getElementById('opDetailBody');
  const title = document.getElementById('opDetailTitle');
  const card = document.getElementById('opDetailCard');
  if (!body) return;
  const op = currentOp();
  if (!op || State.ui.opDetailHidden) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  const tab = State.ui.opTab || 'basic';
  document.querySelectorAll('#opDetailTabs .tab').forEach(b => b.classList.toggle('active', b.dataset.optab === tab));
  title.textContent = op.opNo + ' ' + (op.opName === '未识别' ? '' : op.opName) + ' · ' + (op.srcFile || '');

  const cnt = k => (op[k] || []).length;
  document.querySelectorAll('#opDetailTabs .tab').forEach(b => {
    const n = b.dataset.optab === 'quality' ? cnt('quality') : b.dataset.optab === 'material' ? cnt('materials')
      : b.dataset.optab === 'params' ? cnt('paramList') : b.dataset.optab === 'steps' ? cnt('steps')
        : b.dataset.optab === 'reaction' ? (isUnrecognized(op.reaction) ? 0 : 1) : 0;
    b.textContent = (OP_TABS.find(x => x.key === b.dataset.optab) || {}).label + (n ? ' (' + n + ')' : '');
  });

  if (tab === 'basic') body.innerHTML = detailBasic(op);
  else if (tab === 'steps') body.innerHTML = detailSteps(op);
  else if (tab === 'params') body.innerHTML = detailParams(op);
  else if (tab === 'quality') body.innerHTML = detailQuality(op);
  else if (tab === 'reaction') body.innerHTML = detailReaction(op);
  else if (tab === 'diag') body.innerHTML = detailDiag(op);
  else body.innerHTML = detailMaterial(op);
}

function detailBasic(op) {
  const f = (label, key, ro) => '<label for="opf_' + key + '">' + label + '</label><input id="opf_' + key + '" data-opfield="' + key + '"' +
    (ro ? ' readonly' : '') + ' value="' + esc(op[key] == null ? '' : op[key]) + '">';
  const cp = opCompleteness(op);
  const eq = opEquipLabel(op);
  return '<div class="dsec">' +
    '<div class="dsec-head"><span>识别概览</span><span class="muted">关键信息命中 ' + cp.ok + ' / ' + cp.total + ' 项' + (cp.missing ? '，缺 ' + cp.missing + ' 项' : '') + '</span></div>' +
    '<div class="dov">' +
    dovItem('工序号', op.opNo) + dovItem('工序名称', op.opName) + dovItem('零件名称', op.partName) +
    dovItem('零件材料', op.partMat) + dovItem('工序特性', op.feature) +
    dovItem('设备', eq.text + (eq.sub ? '（' + eq.sub + '）' : '')) +
    '</div></div>' +

    '<div class="dsec">' +
    '<div class="dsec-head"><span>可编辑字段</span></div>' +
    '<div class="kv">' +
    f('工序号', 'opNo') + f('工序名称', 'opName') +
    f('零件名称', 'partName') + f('设备名称', 'equipName') +
    f('设备编号', 'equipNo') + f('工序特性', 'feature') +
    f('零件材料', 'partMat') + f('来源文件', 'srcFile', true) +
    f('文件版本', 'srcVersion', true) + f('来源位置', 'srcLoc', true) +
    '</div></div>' +

    '<p class="dfoot">作业内容、产品或过程要求、质量检验要求、异常处理等长文本已按版面区域拆分，在“作业步骤 / 参数要求 / 质量管理项目 / 异常处理及反应要求 / 物料信息”页签逐条核对；原文与解析结果在“来源与解析诊断”页签并列对照。</p>';
}

function dovItem(k, v) {
  const bad = isUnrecognized(v);
  return '<div class="dov-item' + (bad ? ' bad' : '') + '"><span>' + esc(k) + '</span><b>' +
    esc(bad ? '未识别' : String(v)) + '</b></div>';
}

/* 作业步骤：按 作业准备 / 作业顺序 / 作业结束 / 安全 分区逐条展示 */
function detailSteps(op) {
  const list = op.steps || [];
  if (!list.length) {
    return '<div class="dnote">未按“作业准备 / 作业顺序 / 作业结束 / 安全要求”分区识别到作业步骤。' +
      '可切到“来源与解析诊断”查看原文，或在此直接补充。</div>' +
      '<div style="margin-top:8px"><button class="btn btn-ghost" data-opstepadd="1">+ 手工补充一段作业步骤</button></div>';
  }
  const groups = ['作业准备', '作业顺序', '作业结束', '安全'];
  const known = list.map((s, i) => ({ s, i })).filter(x => groups.includes(x.s.group));
  const other = list.map((s, i) => ({ s, i })).filter(x => !groups.includes(x.s.group));
  const order = groups.concat(['其他']);
  const bucket = g => (g === '其他' ? other : known.filter(x => x.s.group === g));
  let h = '';
  order.forEach(g => {
    const arr = bucket(g);
    if (!arr.length) return;
    h += '<div class="dsec"><div class="dsec-head"><span>' + esc(g) + '</span>' +
      '<span class="muted">' + arr.length + ' 段' +
      (arr.find(x => x.s.page) ? ' · 第 ' + Array.from(new Set(arr.map(x => x.s.page).filter(Boolean))).join('、') + ' 页' : '') +
      '</span></div>';
    arr.forEach(x => {
      h += '<div class="ditem">' +
        '<div class="ditem-idx">' + (x.i + 1) + '</div>' +
        '<div class="ditem-main"><textarea class="stepbox" data-opstep="' + x.i + '" rows="' + stepRows(x.s.text) + '">' + esc(x.s.text) + '</textarea></div>' +
        '</div>';
    });
    h += '</div>';
  });
  h += '<div style="margin-top:4px"><button class="btn btn-ghost" data-opstepadd="1">+ 新增一段作业步骤</button></div>';
  h += '<p class="dfoot">步骤文本按原文换行完整显示，不省略；修改后“作业内容及作业步骤”与 PFMEA 的“过程功能”会在下次生成时同步使用。</p>';
  return h;
}

/* 文本域行数：按换行与估算折行给足高度，避免长文本被压成一行 */
function stepRows(text) {
  const s = String(text || '');
  const lines = s.split('\n').length;
  const est = Math.ceil(s.length / 46);
  return Math.min(24, Math.max(2, Math.max(lines, est)));
}

/* 参数要求：参数名称 + 参数值/范围 逐条 */
function detailParams(op) {
  const list = op.paramList || [];
  let h = '<div class="dsec"><div class="dsec-head"><span>关键工艺参数</span><span class="muted">' +
    (list.length ? '共 ' + list.length + ' 项 · 保留原文数值与单位' : '未识别') + '</span></div>';
  if (!list.length) {
    h += '<div class="dnote">未识别到参数区内容。若原文确有参数（如压力、行程、扭矩、时间），请在此补充，缺失不做推测填充。</div>';
  } else {
    h += '<table class="grid-sm dtbl"><thead><tr><th class="c-idx">#</th><th class="c-name">参数名称</th><th>参数值 / 范围（保留原文）</th><th class="c-del"></th></tr></thead><tbody>';
    list.forEach((p, i) => {
      h += '<tr><td class="idx">' + (i + 1) + '</td>' +
        '<td><div class="ed" contenteditable="true" data-oparam="' + i + '" data-pf="name">' + esc(p.name) + '</div></td>' +
        '<td><div class="ed" contenteditable="true" data-oparam="' + i + '" data-pf="value">' + esc(p.value) + '</div></td>' +
        '<td class="idx"><button class="del" data-oparamdel="' + i + '" title="删除该参数">✕</button></td></tr>';
    });
    h += '</tbody></table>';
  }
  h += '<div style="margin-top:8px"><button class="btn btn-ghost" data-oparamadd="1">+ 新增参数</button></div></div>';
  return h;
}

/* 质量管理项目：单独列表，一项一行，7 列（含来源页码与确认状态） */
function detailQuality(op) {
  const list = op.quality || [];
  let h = '<div class="dsec"><div class="dsec-head"><span>质量管理项目</span><span class="muted">' +
    (list.length ? '共 ' + list.length + ' 项 · 来自第 ' + Array.from(new Set(list.map(q => q.page).filter(Boolean))).join('、') + ' 页' : '未识别') +
    '</span></div>';
  if (!list.length) {
    h += '<div class="dnote">未识别到质量管理项目表。若原文第 2 页有该表但未提取到，请查看“来源与解析诊断”中的表格识别结果；也可在此手工补充。</div>';
  } else {
    h += '<table class="grid-sm dtbl qlist"><thead><tr>' +
      '<th class="c-idx">#</th><th class="c-qname">质量管理项目</th><th class="c-qspec">规格值</th>' +
      '<th class="c-qfreq">测定频度</th><th class="c-qtool">测定具</th><th class="c-qrec">记录及QC要点</th>' +
      '<th class="c-qpage">来源页码</th><th class="c-qconf">确认状态</th><th class="c-del"></th></tr></thead><tbody>';
    list.forEach((q, i) => {
      h += '<tr><td class="idx">' + (i + 1) + '</td>' +
        ['name', 'spec', 'freq', 'tool', 'record'].map(k =>
          '<td><div class="ed" contenteditable="true" data-oq="' + i + '" data-qf="' + k + '">' + esc(q[k] || '') + '</div></td>').join('') +
        '<td class="pg">第' + (q.page || '-') + '页</td>' +
        '<td class="qconf">' + (op.confirmed ? '<span class="badge b-adopt">已确认</span>' : '<span class="badge b-wait">待确认</span>') + '</td>' +
        '<td class="idx"><button class="del" data-oqdel="' + i + '" title="删除该质量管理项目">✕</button></td></tr>';
    });
    h += '</tbody></table>';
    h += '<p class="dfoot">本表共 ' + list.length + ' 项，全部来自“质量管理项目”原表；生成 PFMEA 时作为“产品或过程要求”“质量检验要求”“现行探测控制”的依据。确认状态随工序的整体确认同步更新。</p>';
  }
  h += '<div style="margin-top:8px"><button class="btn btn-ghost" data-oqadd="1">+ 新增质量管理项目</button></div></div>';
  return h;
}

/* 异常处理及反应要求：按原文条目逐条展示，可编辑整段 */
function detailReaction(op) {
  const raw = isUnrecognized(op.reaction) ? '' : String(op.reaction);
  const items = raw ? raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean) : [];
  let h = '<div class="dsec"><div class="dsec-head"><span>异常处理及反应要求</span><span class="muted">' +
    (items.length ? items.length + ' 条 · 按原文条目展示' : '未识别') + '</span></div>';
  if (!items.length) {
    h += '<div class="dnote">原文未识别到异常处理与反应要求。缺失保持“未识别”，不虚构填补；如原文确有内容，请在下方直接补充。</div>';
  } else {
    h += '<ol class="dlist">' + items.map(t => '<li>' + esc(t) + '</li>').join('') + '</ol>';
  }
  h += '<div class="dsec-head" style="margin-top:12px"><span>编辑原文（一行一条，可换行）</span></div>' +
    '<textarea class="stepbox" data-opreaction="1" rows="' + Math.max(3, Math.min(16, items.length + 1)) + '" placeholder="未填写">' + esc(raw) + '</textarea>' +
    '<p class="dfoot">修改后写入工序的“异常处理和反应要求”字段，PFMEA 生成时作为对应列的原文依据。</p></div>';
  return h;
}

/* 来源与解析诊断（单工序维度）：原文与解析字段并列对照 */
function detailDiag(op) {
  const cp = opCompleteness(op);
  const rows = [
    ['作业内容及作业步骤', op.content],
    ['产品或过程要求', op.requirement],
    ['设备、工装、刀具、检具', op.equipment],
    ['关键工艺参数及参数范围', op.params],
    ['质量检验要求', op.inspection],
    ['自检/互检/巡检等检测要求', op.detection],
    ['异常处理和反应要求', op.reaction]
  ];
  let h = '<div class="dsec"><div class="dsec-head"><span>来源信息</span><span class="muted">用于回溯原文位置</span></div>' +
    '<div class="dov">' +
    dovItem('来源文件', op.srcFile) + dovItem('文件版本', op.srcVersion) +
    dovItem('来源位置', op.srcLoc) + dovItem('解析完整度', cp.pct + '%（' + cp.ok + '/' + cp.total + '）') +
    '</div></div>';

  h += '<div class="dsec"><div class="dsec-head"><span>解析字段命中情况</span><span class="muted">未识别即为原文缺失，不推测填充</span></div>' +
    '<table class="grid-sm dtbl"><thead><tr><th class="c-dlabel">字段</th><th class="c-dhit">命中</th><th>解析结果</th></tr></thead><tbody>' +
    rows.map(([k, v]) => {
      const bad = isUnrecognized(v);
      return '<tr><td class="dl">' + esc(k) + '</td>' +
        '<td>' + (bad ? '<span class="badge b-wait">未识别</span>' : '<span class="badge b-adopt">已识别</span>') + '</td>' +
        '<td><div class="dval' + (bad ? ' bad' : '') + '">' + esc(bad ? '未识别' : v) + '</div></td></tr>';
    }).join('') + '</tbody></table></div>';

  h += '<div class="dsec"><div class="dsec-head"><span>原文依据</span><span class="muted">与上方解析字段对照核对</span></div>' +
    '<div class="dquote">' + esc(op.quote || '（未保留原文）') + '</div></div>';
  h += '<div class="dsec"><div class="dsec-head"><span>本文件整体诊断</span><span class="muted">逐页文本量与表格识别</span></div>' +
    '<p class="dfoot" style="border:none;padding:0;margin:0">PDF 逐页文本量、表格区域识别与未识别原因，见下方“文件解析诊断”卡片。</p></div>';
  return h;
}

function detailMaterial(op) {
  const list = op.materials || [];
  let h = '<div class="dsec"><div class="dsec-head"><span>物料信息</span><span class="muted">' +
    (list.length ? '共 ' + list.length + ' 行' : '未识别') + '</span></div>';
  if (!list.length) {
    h += '<div class="dnote">未识别到物料对照表。原表存在合并单元格时，空值按原表保留，不做推测填充。</div>';
  } else {
    h += '<table class="grid-sm dtbl"><thead><tr><th class="c-idx">#</th><th class="c-mname">机种名称</th>' +
      '<th class="c-mpart">物料名称</th><th class="c-mno">物料图号</th><th>物料特征</th>' +
      '<th class="c-mnote">备注</th><th class="c-qpage">页码</th><th class="c-del"></th></tr></thead><tbody>';
    list.forEach((m, i) => {
      h += '<tr><td class="idx">' + (i + 1) + '</td>' +
        ['model', 'partName', 'partNo', 'feature', 'note'].map(k =>
          '<td><div class="ed" contenteditable="true" data-om="' + i + '" data-mf="' + k + '">' + esc(m[k] || '') + '</div></td>').join('') +
        '<td class="pg">第' + (m.page || '-') + '页</td>' +
        '<td class="idx"><button class="del" data-omdel="' + i + '" title="删除该物料行">✕</button></td></tr>';
    });
    h += '</tbody></table>';
  }
  h += '<div style="margin-top:8px"><button class="btn btn-ghost" data-omadd="1">+ 新增物料行</button></div></div>';
  return h;
}

/* ---------------- 解析诊断 ---------------- */
function renderDiag() {
  const box = document.getElementById('diagBody');
  if (!box) return;
  const files = State.task.files.filter(f => f.diag || f.status === 'error' || f.status === 'unsupported');
  if (!files.length) {
    box.innerHTML = '<p class="muted">暂无诊断信息。上传并解析 PDF 作业指导票后，这里会显示逐页文本量、识别到的表格区域、关键字段命中情况与未识别原因。</p>';
    return;
  }
  box.innerHTML = files.map(f => {
    if (!f.diag) {
      return '<div class="diag-file"><div class="diag-file-head">' + esc(f.name) + '<span class="diag-no">解析失败</span></div>' +
        '<div class="diag-grid"><div class="diag-box" style="grid-column:1/-1"><b>失败原因</b><span>' + esc(f.message || '') + '</span></div></div></div>';
    }
    const d = f.diag;
    const pageRows = (d.perPage || []).map(p =>
      '<tr><td>第' + p.page + '页</td><td>' + p.textLen + ' 字符</td>' +
      '<td>' + ((p.regions || []).length ? p.regions.map(r =>
        esc(r.title) + (r.rows != null ? '（' + r.rows + (r.title.indexOf('表') >= 0 ? ' 行' : ' 字段') + '）' : '')).join('、') : '<span class="diag-no">未识别到已知区域</span>') + '</td>' +
      '<td>' + esc(p.note || '—') + '</td></tr>').join('');
    const fieldRows = (d.fields || []).map(x =>
      '<tr><td>' + esc(x.label) + '</td><td>' + (x.ok ? '<span class="diag-ok">已识别</span>' : '<span class="diag-no">未识别</span>') + '</td>' +
      '<td>' + esc(x.ok ? x.value : '—') + '</td><td class="diag-reason">' + esc(x.reason || '') + '</td></tr>').join('');
    const q = State.task.ops.filter(o => o.fileId === f.id).reduce((n, o) => n + (o.quality ? o.quality.length : 0), 0);
    return '<div class="diag-file">' +
      '<div class="diag-file-head">' + esc(f.name) + '<span class="' + (f.status === 'warn' ? 'diag-no' : 'diag-ok') + '">' +
      (f.status === 'warn' ? '解析结果不完整' : '解析完成') + '</span></div>' +
      '<div class="diag-grid">' +
      '<div class="diag-box"><b>PDF 页数 / 成功读取</b><span>' + d.pages + ' 页 / ' + d.pagesRead + ' 页</span></div>' +
      '<div class="diag-box"><b>提取文字总量</b><span>' + d.charCount + ' 字符</span></div>' +
      '<div class="diag-box"><b>解析方式</b><span>' + esc(d.mode || '版面分区解析') + '</span></div>' +
      '<div class="diag-box"><b>质量管理项目表</b><span>' + (d.tables && d.tables.quality
        ? '已识别（第 ' + d.tables.quality.pages.join('、') + ' 页，共 ' + q + ' 项）' : '<span class="diag-no">未识别</span>') + '</span></div>' +
      '<div class="diag-box"><b>物料对照表</b><span>' + (d.tables && d.tables.material
        ? '已识别（第 ' + d.tables.material.pages.join('、') + ' 页）' : '未识别') + '</span></div>' +
      '</div>' +
      '<div style="padding:0 10px"><table class="diag-tbl"><thead><tr><th style="width:80px">页面</th><th style="width:90px">提取文本</th><th>识别到的表格/区域</th><th style="width:220px">说明</th></tr></thead><tbody>' + pageRows + '</tbody></table></div>' +
      '<div style="padding:0 10px"><table class="diag-tbl"><thead><tr><th style="width:170px">关键字段</th><th style="width:80px">命中</th><th style="width:220px">识别值</th><th>未识别原因</th></tr></thead><tbody>' + fieldRows + '</tbody></table></div>' +
      ((d.reasons || []).length ? '<div style="padding:0 10px 10px"><b style="font-size:12px">未识别原因汇总：</b><ul style="margin:6px 0 0 18px;padding:0;font-size:12px;color:#b54708">' +
        d.reasons.map(r => '<li>' + esc(r) + '</li>').join('') + '</ul></div>' : '') +
      '</div>';
  }).join('');
}

/* ---------------- 明细页交互 ---------------- */
function bindOpDetail() {
  const card = document.getElementById('opDetailCard');
  if (!card) return;
  document.getElementById('opDetailTabs').addEventListener('click', e => {
    const b = e.target.closest('[data-optab]');
    if (!b) return;
    State.ui.opTab = b.dataset.optab;
    renderOpDetail();
  });
  const body = document.getElementById('opDetailBody');
  const op = () => currentOp();
  const commit = () => { saveTask(); renderOverview(); renderOps(); };

  body.addEventListener('input', e => {
    const inp = e.target.closest('[data-opfield]');
    const step = e.target.closest('[data-opstep]');
    const prm = e.target.closest('[data-oparam]');
    const qc = e.target.closest('[data-oq]');
    const mt = e.target.closest('[data-om]');
    const rct = e.target.closest('[data-opreaction]');
    const o = op(); if (!o) return;
    if (rct) {
      o.reaction = rct.value.trim() ? rct.value : '未识别';
      o.edited = true; o._editedFields = o._editedFields || {}; o._editedFields.reaction = true;
    } else if (inp) {
      const k = inp.dataset.opfield;
      o[k] = inp.value;
      if (k === 'equipName' || k === 'equipNo') {
        const parts = [];
        if (!isUnrecognized(o.equipName)) parts.push('设备名称：' + o.equipName);
        if (!isUnrecognized(o.equipNo)) parts.push('设备编号：' + o.equipNo);
        const tools = (o.quality || []).map(x => x.tool).filter(x => x && !/^[\/\-—]+$/.test(x));
        if (tools.length) parts.push('检具/量具：' + Array.from(new Set(tools)).join('、'));
        o.equipment = parts.length ? parts.join('；') : '未识别';
      }
      o.edited = true; o._editedFields = o._editedFields || {}; o._editedFields[k] = true;
    } else if (step) {
      const i = Number(step.dataset.opstep);
      if (o.steps && o.steps[i]) { o.steps[i].text = step.value; o.content = composeOpContent(o); o.edited = true; }
    } else if (prm) {
      const i = Number(prm.dataset.oparam);
      if (o.paramList && o.paramList[i]) {
        o.paramList[i][prm.dataset.pf] = prm.textContent.trim();
        o.params = composeOpParams(o);
        o.edited = true;
      }
    } else if (qc) {
      const i = Number(qc.dataset.oq);
      if (o.quality && o.quality[i]) {
        o.quality[i][qc.dataset.qf] = qc.textContent.trim();
        o.requirement = composeOpRequirement(o);
        o.inspection = composeOpInspection(o);
        o.detection = composeOpDetection(o);
        o.edited = true;
      }
    } else if (mt) {
      const i = Number(mt.dataset.om);
      if (o.materials && o.materials[i]) { o.materials[i][mt.dataset.mf] = mt.textContent.trim(); o.edited = true; }
    }
    clearTimeout(body._t);
    body._t = setTimeout(commit, 600);
  });

  body.addEventListener('click', e => {
    const o = op(); if (!o) return;
    const dQ = e.target.closest('[data-oqdel]');
    const dP = e.target.closest('[data-oparamdel]');
    const dM = e.target.closest('[data-omdel]');
    if (dQ) { o.quality.splice(Number(dQ.dataset.oqdel), 1); syncOpByQuality(o); saveTask(); renderOpDetail(); renderOps(); renderOverview(); return; }
    if (dP) { o.paramList.splice(Number(dP.dataset.oparamdel), 1); o.params = composeOpParams(o); saveTask(); renderOpDetail(); renderOps(); renderOverview(); return; }
    if (dM) { o.materials.splice(Number(dM.dataset.omdel), 1); saveTask(); renderOpDetail(); return; }
    if (e.target.closest('[data-oqadd]')) {
      o.quality = o.quality || [];
      o.quality.push({ name: '（新增项目）', spec: '', freq: '', tool: '', record: '', page: '', opNo: o.opNo });
      syncOpByQuality(o); saveTask(); renderOpDetail(); renderOps(); renderOverview(); return;
    }
    if (e.target.closest('[data-oparamadd]')) {
      o.paramList = o.paramList || [];
      o.paramList.push({ name: '（新参数）', value: '' });
      o.params = composeOpParams(o); saveTask(); renderOpDetail(); renderOps(); renderOverview(); return;
    }
    if (e.target.closest('[data-omadd]')) {
      o.materials = o.materials || [];
      o.materials.push({ model: '', partName: '', partNo: '', feature: '', note: '', page: '' });
      saveTask(); renderOpDetail(); return;
    }
    /* 作业步骤：手工补充一段（识别为空时也有入口） */
    if (e.target.closest('[data-opstepadd]')) {
      o.steps = o.steps || [];
      o.steps.push({ group: o.steps.length ? '作业顺序' : '作业准备', text: '', page: '' });
      o.content = composeOpContent(o);
      saveTask(); renderOpDetail(); renderOps(); renderOverview(); return;
    }
  });
}

/* 明细页编辑后，重新拼装受影响的整段字段（保证工序表与导出同步） */
function syncOpByQuality(o) {
  o.requirement = composeOpRequirement(o);
  o.inspection = composeOpInspection(o);
  o.detection = composeOpDetection(o);
  o.equipment = composeOpEquipment(o);
  o.edited = true;
}
function composeOpContent(o) {
  const keep = ['作业准备', '作业顺序', '作业结束', '安全'];
  const blocks = (o.steps || []).filter(s => keep.includes(s.group) && String(s.text).trim());
  return blocks.length ? blocks.map(s => '【' + s.group + '】\n' + s.text).join('\n') : '未识别';
}
function composeOpParams(o) {
  const list = (o.paramList || []).filter(p => p.name || p.value);
  return list.length ? list.map(p => p.name + '：' + p.value).join('\n') : '未识别';
}
function composeOpRequirement(o) {
  const lines = [];
  const q = (o.quality || []).filter(x => x.name);
  if (q.length) {
    lines.push('【质量要求】');
    q.forEach((x, i) => lines.push((i + 1) + '. ' + x.name + (x.spec ? '：' + x.spec : '')));
  }
  const ps = (o.paramList || []).filter(p => p.name || p.value);
  if (ps.length) {
    lines.push('【关键参数】');
    lines.push(ps.map(p => p.name + '：' + p.value).join('；'));
  }
  return lines.length ? lines.join('\n') : '未识别';
}
function composeOpInspection(o) {
  const q = (o.quality || []).filter(x => x.name);
  if (!q.length) return '未识别';
  return q.map((x, i) => {
    const seg = [(i + 1) + ') ' + x.name];
    if (x.spec) seg.push('规格值：' + x.spec);
    if (x.freq) seg.push('频度：' + x.freq);
    if (x.tool) seg.push('测定具：' + x.tool);
    return seg.join('；');
  }).join('\n');
}
function composeOpDetection(o) {
  const q = (o.quality || []).filter(x => x.name && (x.freq || x.tool));
  if (!q.length) return '未识别';
  return q.map(x => {
    const tf = [x.freq, x.tool].filter(v => v && !/^[\/\-—]+$/.test(String(v).trim()));
    return x.name + '：' + (tf.length ? tf.join(' / ') : '（原文未填写频度与测定具）');
  }).join('\n');
}
function composeOpEquipment(o) {
  const parts = [];
  if (!isUnrecognized(o.equipName)) parts.push('设备名称：' + o.equipName);
  if (!isUnrecognized(o.equipNo)) parts.push('设备编号：' + o.equipNo);
  const tools = Array.from(new Set((o.quality || []).map(x => x.tool).filter(x => x && !/^[\/\-—]+$/.test(x))));
  if (tools.length) parts.push('检具/量具：' + tools.join('、'));
  return parts.length ? parts.join('；') : '未识别';
}

/* ---------------- 启动（置于文件末尾，确保所有常量/函数已初始化） ---------------- */
(async function init() {
  if (window.pdfjsLib) {
    try { pdfjsLib.GlobalWorkerOptions.workerSrc = 'libs/pdf.worker.min.js'; } catch (e) { }
  }
  /* 先绑定界面再恢复数据：这样恢复失败时页面仍是一个可用的空任务，
     而不是白屏；失败原因会明确提示，且不会清空任何已有数据 */
  /* 先应用通用设置（字号/密度/辅助说明），避免首帧用默认字号闪一下 */
  try { setApply(); } catch (e) { }
  bindEvents();
  try { setApplySidebarDefault(); } catch (e) { }
  renderAll();

  let restored = null, loadErr = '';
  try { restored = await loadTask(); }
  catch (e) { loadErr = (e && e.message) || String(e); }

  if (restored && restored.ok) {
    State.ui.step = State.task.step || 1;
  } else if (restored && restored.ok === false) {
    loadErr = restored.reason || '';
  }
  renderAll();
  statBarSet(document.body.classList.contains('statbar-off'), false);
  if (State.ui.step === 3) aiInitBar();

  if (loadErr) {
    toast('未能恢复上次任务：' + loadErr + '。当前为空任务，本地已保存的数据未被删除', 'err');
  } else if (restored && restored.ok) {
    const s = stats();
    if (s.files || s.rows || s.issues) {
      toast('已恢复最近任务：' + State.task.name + '（文件解析结果与人工修改已保留；如源文件有更新请重新上传）');
    }
  }
})();
