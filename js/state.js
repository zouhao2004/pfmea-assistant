/* ============================================================
   state.js — 任务数据模型、常量、持久化
   ============================================================ */
/* 版本号统一由 version.js 提供（APP_VERSION），此处不再重复声明 */
const MAX_PER_FILE = 25 * 1024 * 1024;

/* 文件类别定义 */
const CATS = [
  { key: 'instruction', name: '作业指导票 / 作业指导书', req: true, multi: true,
    desc: '必需，可多份。作为工序、作业内容、工艺参数与检验要求的唯一来源。' },
  { key: 'template', name: 'PFMEA 空白模板', req: true, multi: false,
    desc: '必需，仅 1 份。用于确定输出字段、列名与顺序，不会修改模板本身。' },
  { key: 'history', name: '历史 PFMEA', req: false, multi: true,
    desc: '可选，可多份。作为失效模式、后果、原因与控制措施的参考来源。' },
  { key: 'current', name: '当前已有 PFMEA', req: false, multi: true,
    desc: '可选。用于与作业指导票做一致性校核。' },
  { key: 'controlplan', name: '控制计划', req: false, multi: true,
    desc: '可选。仅用于辅助核对控制要求，不参与自动判定。' }
];

/* 作业指导票标准字段（顺序即展示顺序） */
const OP_FIELDS = [
  { key: 'opNo',        label: '工序号',                 w: 70 },
  { key: 'opName',      label: '工序名称',               w: 110 },
  { key: 'partName',    label: '零件名称',               w: 90 },
  { key: 'content',     label: '作业内容及作业步骤',     w: 240 },
  { key: 'requirement', label: '产品或过程要求',         w: 180 },
  { key: 'equipment',   label: '设备、工装、刀具、检具', w: 170 },
  { key: 'equipNo',     label: '设备编号',               w: 120 },
  { key: 'params',      label: '关键工艺参数及参数范围', w: 170 },
  { key: 'inspection',  label: '质量检验要求',           w: 160 },
  { key: 'detection',   label: '自检/互检/巡检等检测要求', w: 160 },
  { key: 'reaction',    label: '异常处理和反应要求',     w: 160 }
];

const OP_TEXT_FIELDS = OP_FIELDS.map(f => f.key);

/* PFMEA 模板列角色定义：role -> 关键词（命中即映射） */
const ROLE_RULES = [
  { role: 'seq',        kw: ['序号'] },
  { role: 'rpn',        kw: ['风险顺序数', 'rpn', 'r.p.n', '风险优先'] },
  { role: 'ap',         kw: ['行动优先级', 'ap'] },
  { role: 'sev',        kw: ['严重度', '严重性', 's值'] },
  { role: 'occ',        kw: ['频度', '发生率', 'o值'] },
  { role: 'det',        kw: ['探测度', 'd值'] },
  { role: 'cls',        kw: ['分类', '特殊特性', '关键特性', '特性等级'] },
  { role: 'prevention', kw: ['预防'] },
  { role: 'detection',  kw: ['探测', '检测控制', '检出'] },
  { role: 'cause',      kw: ['失效起因', '失效原因', '起因', '原因', '机理'] },
  { role: 'effect',     kw: ['失效后果', '失效影响', '后果', '影响'] },
  { role: 'mode',       kw: ['失效模式'] },
  { role: 'suggestion', kw: ['建议措施', '建议'] },
  { role: 'owner',      kw: ['责任', '目标完成', '负责人'] },
  { role: 'action',     kw: ['采取的措施', '措施结果'] },
  { role: 'function',   kw: ['过程功能', '功能'] },
  { role: 'requirement', kw: ['产品或过程要求', '产品要求', '过程要求', '规格要求'] },
  { role: 'opNo',       kw: ['工序号', '过程步骤编号', '工步号', '工序编号'] },
  { role: 'step',       kw: ['过程步骤', '工序名称', '过程名称', '工位', '工序'] },
  { role: 'remark',     kw: ['备注', '说明'] }
];

/* 核心 9 字段（用于“仅核心字段”视图与生成校验） */
const CORE_ROLES = ['opNo', 'step', 'function', 'requirement', 'mode', 'effect', 'cause', 'prevention', 'detection'];
const ROLE_LABEL = {
  opNo: '工序号', step: '过程步骤', function: '过程功能', requirement: '产品或过程要求',
  mode: '潜在失效模式', effect: '潜在失效后果', cause: '潜在失效原因',
  prevention: '现行预防控制', detection: '现行探测控制', cls: '分类/特殊特性',
  sev: '严重度S', occ: '频度O', det: '探测度D', ap: 'AP', rpn: 'RPN',
  suggestion: '建议措施', owner: '责任人/完成日期', action: '采取的措施', remark: '备注'
};

/* 三种来源类型 */
const SRC_TYPE = {
  doc: '作业指导票直接提取',
  his: '历史PFMEA参考',
  ai: 'AI推理建议'
};

const UID = (p) => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function newTask(name) {
  return {
    id: UID('task'),
    name: name || 'PFMEA任务_' + new Date().toLocaleDateString('zh-CN').replace(/\//g, '-'),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    step: 1,           /* 当前所处步骤：用于任务列表显示 */
    files: [],
    ops: [],
    template: null,
    rows: [],
    issues: [],
    generatedAt: null,
    checkRunAt: null,
    historyRows: [],   /* 从历史PFMEA提取的行，用于参考 */
    currentRows: []    /* 当前已有PFMEA的行，用于校核 */
  };
}

const State = {
  task: newTask(),
  saveError: '',   /* 最近一次落盘失败的原因（空 = 正常） */
  ui: {
    step: 1,
    selOpId: null,
    selRowId: null,
    filterOpNo: '',
    filterRowStatus: '',
    displayMode: 'core',
    filterIssueType: '',
    filterIssueOp: '',
    filterIssueStatus: '',
    activeOpForList: '',
    opTab: 'basic',
    expRowId: null,
    /* 工序明细是否被手工收起（默认展开当前选中工序） */
    opDetailHidden: false
  }
};

/* ============================================================
   持久化：IndexedDB 多任务存储
   ------------------------------------------------------------
   为什么不再只用一个 localStorage 键：
   1) localStorage 上限约 5MB，一个含十几个工序 + 上百行的任务很容易写满，
      写满后旧逻辑直接抛异常，用户的解析结果与人工修改就丢了；
   2) 单键只能存「一个任务」，无法保存/切换历史任务。
   现在的做法：
   - 真身放 IndexedDB：db=pfmea_assistant_db，store=tasks(完整任务) / index(轻量元信息)
   - localStorage 只放三样小数据：任务 id 索引、最近打开的任务 id、旧版单任务键（仅用于首次迁移）
   - 写入策略：改动后延迟 260ms 合并写入（避免逐字输入时狂写盘），
     同时保留 flushSave() 供「保存」按钮与「切换任务前」立即落盘。
   ============================================================ */
const DB_NAME = 'pfmea_assistant_db';
const DB_VER = 1;
const IDX_KEY = 'pfmea_task_index_v1';        /* 轻量任务索引（刷新即可读出列表） */
const LAST_KEY = 'pfmea_last_task_v1';        /* 最近打开的任务 id */
const STORE_KEY = 'pfmea_assistant_task_v1';  /* 旧版单任务键：仅用于一次性迁移 */
const SAVE_DELAY = 260;

let _db = null;
function idbOpen() {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VER); }
    catch (e) { reject(new Error('浏览器不允许使用 IndexedDB（' + (e && e.message || '未知原因') + '）')); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('tasks')) db.createObjectStore('tasks', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('index')) db.createObjectStore('index', { keyPath: 'id' });
    };
    req.onsuccess = () => { _db = req.result; resolve(_db); };
    req.onerror = () => reject(new Error('IndexedDB 打开失败：' + ((req.error && req.error.message) || '未知原因')));
    req.onblocked = () => reject(new Error('IndexedDB 被其他标签页占用，请关闭同一应用的其它标签页后重试'));
  });
}

function idbDo(store, mode, fn) {
  return idbOpen().then(db => new Promise((resolve, reject) => {
    let tx;
    try { tx = db.transaction(store, mode); }
    catch (e) { reject(e); return; }
    tx.onerror = () => reject(new Error(tx.error && tx.error.message || 'IndexedDB 事务失败'));
    tx.onabort = () => reject(new Error(tx.error && tx.error.message || 'IndexedDB 事务被中止（可能存储已满）'));
    let req;
    try { req = fn(tx.objectStore(store)); } catch (e) { reject(e); return; }
    /* 必须从 request 上取 result：delete 的 result 是 undefined，get 未命中也是 undefined，
       若在 oncomplete 里读 tx.request 会拿到「请求对象」而不是值，导致「删了但查得到」这类假象 */
    let value;
    tx.oncomplete = () => resolve(value);
    if (req && 'result' in req) {
      req.onsuccess = () => { value = req.result; };
      req.onerror = () => reject(new Error(req.error && req.error.message || 'IndexedDB 请求失败'));
    }
  }));
}

/* 只序列化纯数据，既避免把 DOM/函数带进库，也保证结构化克隆一定成功 */
function taskSnapshot(task) { return JSON.parse(JSON.stringify(task)); }

/* 任务列表用的轻量元信息：不读整份任务，列表就不会因为任务大而卡 */
/* 任务是否已经有实际内容：空任务不进历史列表，避免列表被一串空白任务占满 */
function taskHasData(t) {
  return !!((t.files || []).length || (t.ops || []).length || (t.rows || []).length ||
    (t.issues || []).length || (t.historyRows || []).length || (t.currentRows || []).length || t.template);
}

function taskMeta(t) {
  const rows = t.rows || [], ops = t.ops || [], issues = t.issues || [], files = t.files || [];
  const rowsPending = rows.filter(r => r.status === '待确认').length;
  const issuesPending = issues.filter(i => i.status === '待人工确认').length;
  const opsUnconfirmed = ops.filter(o => !o.confirmed).length;
  return {
    id: t.id,
    name: t.name,
    step: t.step || 1,
    createdAt: t.createdAt || '',
    updatedAt: t.updatedAt || '',
    hasData: taskHasData(t),
    fileCount: files.length,
    opsCount: ops.length,
    rowsCount: rows.length,
    pkg: rowsPending + issuesPending + opsUnconfirmed,   /* 待确认 / 待处理合计 */
    pkgDetail: { rowsPending, issuesPending, opsUnconfirmed }
  };
}

function idbPutTask(snap) {
  const meta = taskMeta(snap);
  return idbDo('tasks', 'readwrite', st => st.put(snap))
    .then(() => idbDo('index', 'readwrite', st => st.put(meta)))
    .catch(e => {
      /* tasks 写成功、index 写失败时也要能定位任务：索引可回填 */
      throw e;
    });
}

function idbGetTask(id) { return idbDo('tasks', 'readonly', st => st.get(id)); }
function idbListMeta() { return idbDo('index', 'readonly', st => st.getAll()); }
function idbDelTask(id) {
  return idbDo('tasks', 'readwrite', st => st.delete(id))
    .then(() => idbDo('index', 'readwrite', st => st.delete(id)));
}

/* ---------- localStorage 兜底小数据 ---------- */
function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
function lsDel(k) { try { localStorage.removeItem(k); } catch (e) { } }

function readLocalIndex() {
  try { const a = JSON.parse(lsGet(IDX_KEY) || '[]'); return Array.isArray(a) ? a : []; }
  catch (e) { return []; }
}
function writeLocalIndex(list) {
  /* 只留必要字段，几百个任务也不会超出 localStorage 上限 */
  const slim = list.map(m => ({
    id: m.id, name: m.name, step: m.step, createdAt: m.createdAt, updatedAt: m.updatedAt,
    hasData: !!m.hasData, fileCount: m.fileCount, opsCount: m.opsCount, rowsCount: m.rowsCount, pkg: m.pkg
  }));
  lsSet(IDX_KEY, JSON.stringify(slim.slice(0, 200)));
}

/* ---------- 写入调度（延迟合并 + 立即落盘） ---------- */
let _savePending = null, _saveTimer = null, _saveChain = Promise.resolve();

function flushSave() {
  clearTimeout(_saveTimer); _saveTimer = null;
  const snap = _savePending;
  if (!snap) return _saveChain;
  _savePending = null;
  _saveChain = _saveChain
    .then(() => idbPutTask(snap))
    .then(() => { State.saveError = ''; return true; })
    .catch(e => {
      State.saveError = (e && e.message) || String(e);
      console.warn('IndexedDB 保存失败', e);
      /* 退一步：至少把这份任务塞进 localStorage，避免整份数据凭空消失 */
      const okLs = lsSet(STORE_KEY + '_fallback', JSON.stringify(snap));
      toast('任务保存到本地数据库失败：' + State.saveError +
        (okLs ? '（已临时写入浏览器兜底缓存，建议立即导出结果）' : '（兜底缓存也写入失败，请立即导出！）'), 'err');
      return false;
    });
  return _saveChain;
}

/**
 * 保存当前任务。
 * 同步返回 true/false（表示是否已进入保存队列），真正的落盘在 IndexedDB 里异步完成。
 * immediate=true 时立即落盘（保存按钮 / 切换任务 / 新建任务 / 导出前后使用）。
 */
function saveTask(immediate) {
  try {
    State.task.updatedAt = new Date().toISOString();
    State.task.step = State.ui ? (State.ui.step || 1) : (State.task.step || 1);
    const snap = taskSnapshot(State.task);
    /* 索引与最近任务 id 同步写：即使随后 IndexedDB 写失败、或用户立刻刷新，
       列表与「最近任务」指向也不会错乱 */
    const idx = readLocalIndex().filter(m => m.id !== snap.id);
    idx.unshift(taskMeta(snap));
    idx.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    writeLocalIndex(idx);
    lsSet(LAST_KEY, snap.id);
    _savePending = snap;
    if (immediate) { flushSave(); return true; }   /* 立即落盘，但仍同步返回 true，调用方可选择 await flushSave() 等落盘结果 */
    clearTimeout(_saveTimer);
    _saveTimer = setTimeout(flushSave, SAVE_DELAY);
    return true;
  } catch (e) {
    State.saveError = (e && e.message) || String(e);
    console.warn('保存失败', e);
    toast('本地保存失败：' + State.saveError + '。数据仍在当前页面，请及时导出结果', 'err');
    return false;
  }
}

/* ---------- 读取 ---------- */
/* 把旧版单任务缓存迁移成 IndexedDB 里的第一条任务（只做一次） */
async function migrateLegacy() {
  const raw = lsGet(STORE_KEY);
  if (!raw) return null;
  let t;
  try { t = JSON.parse(raw); } catch (e) { lsDel(STORE_KEY); return null; }
  if (!t || !t.id) { lsDel(STORE_KEY); return null; }
  const fixed = Object.assign(newTask(), t);
  if (!fixed.step) fixed.step = 1;
  try {
    await idbPutTask(taskSnapshot(fixed));
    lsDel(STORE_KEY);
    const idx = readLocalIndex().filter(m => m.id !== fixed.id);
    idx.unshift(taskMeta(fixed));
    writeLocalIndex(idx);
    return fixed;
  } catch (e) {
    /* 迁移失败就保留旧键，下次再试；本次仍然可以直接用这份数据 */
    console.warn('旧任务迁移失败，继续使用 localStorage 中的数据', e);
    return fixed;
  }
}

/**
 * 恢复最近打开的任务。
 * 返回 { ok:true, task } 或 { ok:false, reason }（失败时调用方必须保留当前任务并提示原因）
 */
async function loadTask() {
  /* 0) 兜底缓存优先检查：说明上次写库失败，这份是最新的 */
  const fb = lsGet(STORE_KEY + '_fallback');
  if (fb) {
    try {
      const t = JSON.parse(fb);
      if (t && t.id) {
        lsDel(STORE_KEY + '_fallback');
        State.task = Object.assign(newTask(), t);
        return { ok: true, task: State.task, from: 'fallback' };
      }
    } catch (e) { lsDel(STORE_KEY + '_fallback'); }
  }

  /* 1) 旧版单任务迁移 */
  const legacy = await migrateLegacy();
  const lastId = lsGet(LAST_KEY);
  if (legacy && (!lastId || legacy.id === lastId)) {
    State.task = Object.assign(newTask(), legacy);
    return { ok: true, task: State.task, from: 'legacy' };
  }

  /* 2) 按「最近任务 id」取回 */
  if (lastId) {
    try {
      const t = await idbGetTask(lastId);
      if (t && t.id) {
        State.task = Object.assign(newTask(), t);
        return { ok: true, task: State.task, from: 'idb' };
      }
      /* id 存在但记录没了（例如被其它标签页删掉）→ 回落到索引里的最新一条 */
    } catch (e) {
      return { ok: false, reason: '读取本地数据库失败：' + ((e && e.message) || e) };
    }
  }

  /* 3) 没有最近任务记录时，取索引中最新的一个 */
  try {
    const idx = readLocalIndex();
    const sorted = idx.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    for (const m of sorted) {
      const t = await idbGetTask(m.id);
      if (t && t.id) {
        State.task = Object.assign(newTask(), t);
        lsSet(LAST_KEY, t.id);
        return { ok: true, task: State.task, from: 'index' };
      }
    }
  } catch (e) {
    return { ok: false, reason: '读取任务索引失败：' + ((e && e.message) || e) };
  }

  return { ok: false, reason: '尚无已保存的任务' };
}

/* ---------- 任务列表 / 切换 / 删除 ---------- */
const MAX_EMPTY_TASKS = 3;   /* 空白任务（没上传过任何文件）最多保留这么多个，防止侧栏被刷屏 */

async function listTasks() {
  /* 以 localStorage 索引为准（写入时同步更新，最快），再与 IndexedDB 合并修正 */
  const map = new Map();
  readLocalIndex().forEach(m => map.set(m.id, m));
  try {
    const all = await idbListMeta();
    all.forEach(m => {
      const old = map.get(m.id);
      if (!old || String(m.updatedAt) > String(old.updatedAt)) map.set(m.id, m);
    });
  } catch (e) { /* IndexedDB 不可用时仍能用 localStorage 索引列出任务名，只是可能缺少最新一次改动 */ }

  /* 当前任务以内存中的实时状态为准；但它如果从未落过盘且完全空白，
     就不塞进列表 —— 否则全新环境一打开就有一条「未命名任务 / 文件 0」，
     看起来像是硬编码的假任务。 */
  const saved = map.has(State.task.id);
  if (saved || taskHasData(State.task)) map.set(State.task.id, taskMeta(State.task));

  const all2 = Array.from(map.values()).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

  /* 空白任务限流：保留最近 MAX_EMPTY_TASKS 个（当前任务无论多旧都保留）。
     有数据的任务一律保留 —— 那是用户真实上传处理过的数据，不能悄悄丢。 */
  let emptyKept = 0;
  return all2.filter(m => {
    if (m.hasData) return true;
    if (m.id === State.task.id) return true;
    emptyKept++;
    return emptyKept <= MAX_EMPTY_TASKS;
  });
}

/** 切换到指定任务：先保存当前任务，再加载目标；失败时保留当前任务并返回原因 */
async function switchTask(id) {
  if (!id || id === State.task.id) return { ok: true, same: true };
  State.task.step = State.ui.step || State.task.step || 1;
  await flushSave();
  let t = null;
  try { t = await idbGetTask(id); }
  catch (e) { return { ok: false, reason: '读取目标任务失败：' + ((e && e.message) || e) }; }
  if (!t || !t.id) return { ok: false, reason: '目标任务在本地数据库中不存在（可能已被其它标签页删除）' };
  State.task = Object.assign(newTask(), t);
  State.ui = Object.assign(defaultUi(), { step: State.task.step || 1 });
  lsSet(LAST_KEY, State.task.id);
  return { ok: true, task: State.task };
}

function defaultUi() {
  return {
    step: 1, selOpId: null, selRowId: null,
    filterOpNo: '', filterRowStatus: '', displayMode: 'core',
    filterIssueType: '', filterIssueOp: '', filterIssueStatus: '',
    activeOpForList: '', opTab: 'basic', expRowId: null, opDetailHidden: false
  };
}

/** 新建任务并立即入库，返回新任务 */
async function createTask(name) {
  State.task.step = State.ui.step || State.task.step || 1;
  await flushSave();
  State.task = newTask(name || '');
  State.ui = defaultUi();
  saveTask(true);
  await flushSave();
  return State.task;
}

async function deleteTaskById(id) {
  try { await idbDelTask(id); }
  catch (e) { return { ok: false, reason: '删除失败：' + ((e && e.message) || e) }; }
  writeLocalIndex(readLocalIndex().filter(m => m.id !== id));
  if (lsGet(LAST_KEY) === id) lsDel(LAST_KEY);
  _savePending = null;
  return { ok: true };
}

async function renameTask(id, name) {
  const nm = String(name || '').trim() || '未命名任务';
  if (id === State.task.id) {
    State.task.name = nm;
    State.task.updatedAt = new Date().toISOString();
    saveTask(true);
    await flushSave();
    return { ok: true };
  }
  try {
    const t = await idbGetTask(id);
    if (!t) return { ok: false, reason: '任务不存在' };
    t.name = nm;
    t.updatedAt = new Date().toISOString();
    await idbPutTask(taskSnapshot(t));
    const idx = readLocalIndex().map(m => m.id === id ? Object.assign({}, m, { name: nm, updatedAt: t.updatedAt }) : m);
    writeLocalIndex(idx);
    return { ok: true };
  } catch (e) { return { ok: false, reason: '重命名失败：' + ((e && e.message) || e) }; }
}

/* ---------- 统计（全部来自实际数据） ---------- */
function stats() {
  const t = State.task;
  const filesOk = t.files.filter(f => f.status === 'ok' || f.status === 'warn').length;
  const rows = t.rows || [];
  return {
    files: t.files.length,
    filesOk,
    filesErr: t.files.filter(f => f.status === 'error' || f.status === 'unsupported').length,
    ops: (t.ops || []).length,
    opsConfirmed: (t.ops || []).filter(o => o.confirmed).length,
    rows: rows.length,
    rowsPending: rows.filter(r => r.status === '待确认').length,
    rowsAdopted: rows.filter(r => r.status === '已采纳').length,
    rowsRejected: rows.filter(r => r.status === '已驳回').length,
    rowsEdited: rows.filter(r => r.status === '已修改').length,
    rowsConfirmed: rows.filter(r => r.status === '已采纳' || r.status === '已驳回').length,
    issues: (t.issues || []).length,
    issuesPending: (t.issues || []).filter(i => i.status === '待人工确认').length,
    issuesConfirmed: (t.issues || []).filter(i => i.status === '已确认').length
  };
}

/* ---------- 通用工具 ---------- */
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function fmtSize(b) {
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1024 / 1024).toFixed(1) + ' MB';
}
function nowStr() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function fileStamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes());
}
function norm(s) {
  return String(s == null ? '' : s).replace(/[\s\u3000:：;；,，.。、\-—_/\\()（）【】\[\]"'“”·*]/g, '').toLowerCase();
}
/* 字符二元组相似度 */
function sim(a, b) {
  const A = norm(a), B = norm(b);
  if (!A || !B) return 0;
  if (A === B) return 1;
  if (A.length < 2 || B.length < 2) return A.includes(B) || B.includes(A) ? 0.6 : 0;
  const grams = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  const ga = grams(A), gb = grams(B);
  let inter = 0;
  ga.forEach((v, k) => { if (gb.has(k)) inter += Math.min(v, gb.get(k)); });
  const total = Math.max(A.length - 1, 1) + Math.max(B.length - 1, 1);
  return (2 * inter) / total;
}
/* 数字 token 提取（用于参数一致性比对；只取数值，避免单位写法差异造成误报） */
function numTokens(text) {
  const out = [];
  const re = /-?\d+(?:\.\d+)?/g;
  let m;
  const s = String(text || '');
  while ((m = re.exec(s)) !== null) out.push(m[0]);
  return Array.from(new Set(out));
}
/* 文本中是否存在该数值（按数字边界匹配，避免 10 命中 100） */
function hasNumber(text, num) {
  const s = String(text || '').replace(/,/g, '');
  const n = String(num).replace(/\./g, '\\.').replace(/-/g, '\\-');
  try { return new RegExp('(^|[^0-9.])' + n + '(?![0-9])').test(s); } catch (e) { return s.includes(num); }
}
/* 两段文本是否存在共同的三字（及以上）片段：比整句相似度更适合“要求 vs 控制”这种长短差异比对 */
const COMMON_GRAMS = ['要求', '进行', '作业', '确认', '规定', '按照', '符合', '工序', '过程', '产品', '质量',
  '控制', '检验', '检测', '标准', '方法', '记录', '内容', '执行', '操作', '是否', '以及', '相关'];
function hasCommonPhrase(a, b, n) {
  const A = norm(a), B = norm(b);
  if (!A || !B) return false;
  n = n || 2;
  if (B.includes(A) || A.includes(B)) return true;
  if (A.length < n) return false;
  for (let i = 0; i + n <= A.length; i++) {
    const g = A.slice(i, i + n);
    if (/^[0-9.]+$/.test(g)) continue;
    if (COMMON_GRAMS.includes(g)) continue;
    if (B.includes(g)) return true;
  }
  return false;
}
