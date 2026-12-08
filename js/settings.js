/* ============================================================
   settings.js — 通用设置（界面 / 工作习惯 / AI 辅助行为）
   ------------------------------------------------------------
   保存位置统一说明：
   - 所有通用设置项 → localStorage['pfmea_settings_v1']（本机浏览器、跨刷新保留）
   - 不属于任务数据，不进 IndexedDB、不写入导出文件
   - 「清除本机任务缓存」只删任务，不动设置；「清除模型配置」只删模型，不动任务
   ============================================================ */

const SET_KEY = 'pfmea_settings_v1';

/* 每项都带 label / 说明 / 保存位置，界面上逐条标注，避免用户不知道改完存哪 */
const SET_DEFS = [
  /* ---- 界面显示 ---- */
  {
    k: 'ui.fontSize', sec: 'interface', type: 'seg', def: 'normal',
    label: '字体大小', opts: [['compact', '紧凑'], ['normal', '标准'], ['large', '较大']],
    hint: '仅影响字号，不改表格行列宽与导出格式。', store: 'localStorage'
  },
  {
    k: 'ui.density', sec: 'interface', type: 'seg', def: 'normal',
    label: '表格密度', opts: [['compact', '紧凑'], ['normal', '标准']],
    hint: '紧凑模式减小行高，一屏可多看 3~4 行。', store: 'localStorage'
  },
  {
    k: 'ui.showHints', sec: 'interface', type: 'switch', def: true,
    label: '显示辅助说明文字',
    hint: '关闭后隐藏页面标题下的提示句与解析能力说明，字段标签与错误提示保留。', store: 'localStorage'
  },
  {
    k: 'ui.sidebarCollapsed', sec: 'interface', type: 'switch', def: false,
    label: '侧边栏默认收起',
    hint: '作为打开应用时的初始状态；顶栏折叠按钮仍可随时切换。', store: 'localStorage'
  },

  /* ---- 工作习惯 ---- */
  {
    k: 'work.confirmStepSwitch', sec: 'work', type: 'switch', def: false,
    label: '切换步骤前提示保存',
    hint: '默认关闭，保持直接切换；开启后，有未落盘修改时会先询问一次是否保存再切换。', store: 'localStorage'
  },
  {
    k: 'work.autoParse', sec: 'work', type: 'switch', def: true,
    label: '上传后自动开始解析',
    hint: '关闭后文件只登记不解析，需在文件卡上点「解析」；刷新页面后需重新上传。', store: 'localStorage'
  },
  {
    k: 'work.exportConfirm', sec: 'work', type: 'switch', def: false,
    label: '导出前提示检查未确认字段',
    hint: '默认关闭，直接按页面结果导出；开启后，存在待确认行/工序/校核问题时先弹出一次确认。', store: 'localStorage'
  },
  {
    k: 'work.autoPending', sec: 'work', type: 'switch', def: true,
    label: 'AI 生成后自动标记待人工确认',
    hint: '开启时 AI 生成的行状态为「待确认」并计入待确认统计；关闭时状态记为「AI建议」，不等同人工确认，需自行评审。', store: 'localStorage'
  },

  /* ---- AI 辅助行为 ---- */
  {
    k: 'ai.summarySources', sec: 'ai', type: 'switch', def: true,
    label: 'AI 分析前自动汇总当前工序的来源依据',
    hint: '把作业指导票原文片段与历史 PFMEA 参考一并作为模型输入。', store: 'localStorage'
  },
  {
    k: 'ai.shortRequirement', sec: 'ai', type: 'switch', def: true,
    label: '过程功能要求使用短句模式',
    hint: '关闭后功能要求可保留更完整的描述（上限由 16 字放宽到 24 字）。', store: 'localStorage'
  },
  {
    k: 'ai.shortEffect', sec: 'ai', type: 'switch', def: true,
    label: '失效后果默认精简展示',
    hint: '明细区默认显示精简后果，完整原文放在悬浮提示里，不改变已生成内容。', store: 'localStorage'
  },
  {
    k: 'ai.autoFillS', sec: 'ai', type: 'switch', def: true,
    label: 'S 建议值自动填入建议列',
    hint: '关闭后只在 S 判定依据里给出建议值，需人工确认后才写入严重度列。', store: 'localStorage'
  }
];

const SET_INDEX = {};
SET_DEFS.forEach(d => { SET_INDEX[d.k] = d; });

let SET_CACHE = null;

function setDefaults() {
  const o = {};
  SET_DEFS.forEach(d => { o[d.k] = d.def; });
  return o;
}

function setAll() {
  if (SET_CACHE) return SET_CACHE;
  let raw = null;
  try { raw = localStorage.getItem(SET_KEY); } catch (e) { }
  let saved = {};
  if (raw) { try { saved = JSON.parse(raw) || {}; } catch (e) { saved = {}; } }
  const o = setDefaults();
  SET_DEFS.forEach(d => {
    const v = saved[d.k];
    if (d.type === 'switch') { if (typeof v === 'boolean') o[d.k] = v; }
    else if (d.type === 'seg') {
      if (d.opts.some(x => x[0] === v)) o[d.k] = v;
    }
  });
  SET_CACHE = o;
  return o;
}

function setGet(k) {
  const all = setAll();
  if (k in all) return all[k];
  const d = SET_INDEX[k];
  return d ? d.def : undefined;
}

/** 改一项：立即写盘 + 立即生效，不需要点“完成” */
function setSet(k, v) {
  const d = SET_INDEX[k];
  if (!d) return false;
  const all = setAll();
  const val = d.type === 'switch' ? !!v : String(v);
  if (d.type === 'seg' && !d.opts.some(x => x[0] === val)) return false;
  all[k] = val;
  try { localStorage.setItem(SET_KEY, JSON.stringify(all)); }
  catch (e) { toast('设置保存失败：浏览器本地存储不可用或已满', 'err'); return false; }
  setApply();
  return true;
}

function setResetUi() {
  const all = setAll();
  SET_DEFS.filter(d => d.sec === 'interface').forEach(d => { all[d.k] = d.def; });
  try { localStorage.setItem(SET_KEY, JSON.stringify(all)); } catch (e) { return false; }
  setApply();
  return true;
}

/* ---------- 生效：字号 / 密度 / 辅助说明 / 侧栏 ---------- */
const SET_FONTS = {
  compact: { xs: 11, sm: 12, md: 13, lg: 15, xl: 18 },
  normal: { xs: 12, sm: 13, md: 14, lg: 16, xl: 20 },
  large: { xs: 13, sm: 14, md: 15, lg: 18, xl: 22 }
};

function setApply() {
  const all = setAll();
  const root = document.documentElement;
  const f = SET_FONTS[all['ui.fontSize']] || SET_FONTS.normal;
  root.style.setProperty('--fs-xs', f.xs + 'px');
  root.style.setProperty('--fs-sm', f.sm + 'px');
  root.style.setProperty('--fs-md', f.md + 'px');
  root.style.setProperty('--fs-lg', f.lg + 'px');
  root.style.setProperty('--fs-xl', f.xl + 'px');
  const b = document.body;
  if (b) {
    b.classList.toggle('density-compact', all['ui.density'] === 'compact');
    b.classList.toggle('hide-hints', !all['ui.showHints']);
  }
}

/* 侧栏“默认收起”只在启动时应用一次，之后由顶栏按钮自由切换 */
function setApplySidebarDefault() {
  if (!setGet('ui.sidebarCollapsed')) return;
  document.body.classList.add('nav-collapsed');
  const btn = document.getElementById('btnNavToggle');
  if (btn) {
    btn.title = '展开左侧栏';
    const ic = btn.querySelector('.ico');
    if (ic) ic.style.transform = 'scaleX(-1)';
  }
}

/* ---------- 本机存储概况（只读统计，不展示任何文件正文） ---------- */
async function setStorageInfo() {
  const out = { tasks: 0, rows: 0, files: 0, quota: '', usage: '', keys: 0, modelCount: 0, keyCount: 0 };
  try {
    const metas = await listTasks();
    out.tasks = metas.length;
  } catch (e) { }
  try {
    const s = stats();
    out.files = s.files;
    out.rows = s.rows;
  } catch (e) { }
  try {
    out.keys = localStorage.length;
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      if (est && est.usage != null) {
        out.usage = fmtBytes(est.usage);
        out.quota = est.quota ? fmtBytes(est.quota) : '';
      }
    }
  } catch (e) { }
  try { out.modelCount = mdlAll().length; } catch (e) { }
  try { out.keyCount = Object.keys(JSON.parse(sessionStorage.getItem('pfmea_model_keys_v1') || '{}')).length; }
  catch (e) { out.keyCount = 0; }
  return out;
}

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  if (v < 1024 * 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
  return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}
