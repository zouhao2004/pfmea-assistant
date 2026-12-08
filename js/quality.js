/* ============================================================
   quality.js — 质量要求的规范化（简短、正向、可审核）
   说明：本模块只做“原文表述规范化”，不是 AI 推理：
   把负面命名（如“示例检测项不良”）与长规格值转换成“对象＋状态”的
   简短正向要求，规格值/频度/测定具/记录分别保留在独立字段中。
   ============================================================ */

const QR_MAX_LEN = 16;      /* 主字段目标长度：6~16 字，原则上不超过 20 字 */
const QR_HARD_LEN = 20;

/* 主字段超长时收敛：优先在“/、、，”处截断，保证“对象+状态”结构完整 */
/* 上限随“过程功能要求使用短句模式”设置变化：
   开启（默认）16 字，关闭放宽到 24 字，便于保留更完整的功能描述。 */
const QR_MAX_LEN_LONG = 24;
function qrMaxLen() {
  try { return (typeof setGet === 'function' && setGet('ai.shortRequirement') === false) ? QR_MAX_LEN_LONG : QR_MAX_LEN; }
  catch (e) { return QR_MAX_LEN; }
}

function qrTrimShort(text, max) {
  let t = String(text == null ? '' : text).replace(/\s+/g, '').replace(/[。．.；;]+$/, '');
  const lim = max || qrMaxLen();
  if (t.length <= lim) return t;
  const cut = t.slice(0, lim);
  let i = Math.max(cut.lastIndexOf('/'), cut.lastIndexOf('、'), cut.lastIndexOf('，'));
  if (i >= 4) return cut.slice(0, i).replace(/[/、，]+$/, '');
  return cut.replace(/[/、，]+$/, '');
}

/* 负面 → 正向的用词映射（只处理常见质量表述） */
const QR_WORD_FIX = [
  [/锈蚀|生锈|有锈/g, '锈蚀'],
  [/碰伤|磕碰/g, '碰伤'],
  [/划伤|划痕/g, '划伤'],
  [/毛刺/g, '毛刺'],
  [/变形/g, '变形'],
  [/裂纹|龟裂/g, '裂纹'],
  [/松动/g, '松动'],
  [/漏装|缺件/g, '漏装'],
  [/装反|反装/g, '装反']
];

function qrCleanName(name) {
  return String(name == null ? '' : name)
    .replace(/\s+/g, '')
    .replace(/[（(][^）)]*[)）]/g, '')
    .replace(/[：:]+$/, '');
}

function qrHasNumber(s) { return /[0-9０-９]/.test(String(s || '')); }

/* 名称本身就是负面表述时（如“装配后连接件不得松动”），转成正向短句 */
function qrFromNegativeName(name) {
  const n = qrCleanName(name);
  const m = n.match(/^(.+?)(?:不得|不能有|不能|不可有|不可|不允许有|不应有|不应|严禁)(?:有|出现|存在|发生)?(.+)$/);
  if (!m) return '';
  const obj = m[1].trim();
  let items = m[2]
    .replace(/等$/, '')
    .split(/[、,，/]/)
    .map(s => s.trim())
    .filter(Boolean)
    .map(t => {
      let x = t;
      QR_WORD_FIX.forEach(([re, to]) => { x = x.replace(re, to); });
      if (x === '锈') x = '锈蚀';
      return x;
    });
  items = items.filter((v, i) => items.indexOf(v) === i);
  if (!obj || !items.length) return '';
  return obj + '无' + items.slice(0, 4).join('、');
}

/* 规格值是“不能有/不得有/无…”的负面表述时，转成正向短句 */
function qrPositiveFromNegative(name, spec) {
  const m = String(spec || '').match(/(?:不能有|不得有|不允许有|不可有|不能出现|无)\s*([^。；;]*)/);
  if (!m) return '';
  let items = m[1]
    .replace(/等$/, '')
    .replace(/[。；;].*$/, '')
    .split(/[、,，/]/)
    .map(s => s.trim())
    .filter(Boolean)
    .map(s => {
      let t = s;
      QR_WORD_FIX.forEach(([re, to]) => { t = t.replace(re, to); });
      if (t === '锈') t = '锈蚀';
      return t;
    });
  if (!items.length) return '';
  /* 去重并保持顺序 */
  items = items.filter((v, i) => items.indexOf(v) === i);
  return name + '无' + items.slice(0, 4).join('、');
}

/**
 * 生成简短正向质量要求
 * @param {string} name 原始质量管理项目名称（保留用于追溯）
 * @param {string} spec 规格值（原文）
 * @returns {string} 不超过约 20 字的正向要求
 */
function qrShortRequirement(name, spec) {
  let t = qrTrimShort(qrShortRequirementRaw(name, spec));
  /* 一格内含两个紧密相关要求时，统一用“/”分隔（如“无锈蚀、碰伤”→“无锈蚀/碰伤”） */
  if (t.indexOf('/') < 0 && t.indexOf('、') >= 0 && t.length <= QR_HARD_LEN) {
    t = t.replace(/、/g, '/');
  }
  return t;
}

function qrShortRequirementRaw(name, spec) {
  const n0 = qrCleanName(name);
  const sp = String(spec == null ? '' : spec).trim();
  if (!n0) return '（待补充质量要求）';

  /* 1) “xxx不良” → 正向表述 */
  if (/不良$/.test(n0)) {
    let base = n0.replace(/不良$/, '');
    if (/报警功能有效|报警有效|报警正常/.test(sp)) {
      /* “高度不良”多为尺寸/存在性检测：反装、漏装、缺失这类存在性项去掉“高度”，
         单纯的尺寸项（如“xx高度”）保留“高度”，与现场叫法一致 */
      if (/高度$/.test(base)) {
        if (/反装|漏装|装反|无[^\s]|双[^\s]|多装|缺/.test(base)) base = base.replace(/高度$/, '');
        return base + '检测报警功能有效';
      }
      return base + '报警功能有效';
    }
    if (/漏装|装反|方向/.test(base)) return base + '正确';
    if (/尺寸|高度|厚度/.test(base)) return base + '符合要求';
    return base + '符合要求';
  }

  /* 2) 寿命/周期管理 → 受控 */
  if (/寿命周期管理|寿命管理|周期管理/.test(n0)) {
    return n0.replace(/^[A-Za-z]+\s*\/\s*\d+/, '').replace(/寿命周期管理|寿命管理|周期管理/, '寿命受控');
  }

  /* 3) 状态/外观类：规格值是“不能有…/无…”时，直接用“良好”概括 */
  if (/(状态|外观|表面)$/.test(n0) && /(不能有|不得有|不允许有|不可有|无)/.test(sp)) {
    return n0 + '良好';
  }

  /* 3.5) 名称本身是负面表述（不得/不能有/严禁…） */
  const neg = qrFromNegativeName(n0);
  if (neg) return neg;

  /* 4) 规格值本身是负面表述（如“不能有锈、碰伤等”） */
  const pos = qrPositiveFromNegative(n0, sp);
  if (pos) return pos;

  /* 5) 规格值是数值/公差 → 参数类要求 */
  if (qrHasNumber(sp)) {
    if (/尺寸|高度|厚度|间隙|位置|距离|角度|公差|深度|直径|长度/.test(n0)) return n0 + '正确';
    return n0 + '符合要求';
  }

  /* 6) 方向 / 安装 / 外观 / 状态 */
  if (/方向|朝向|正反|位置|安装/.test(n0)) return n0 + '正确';
  if (/状态|外观|表面|清洁度/.test(n0)) return n0 + '良好';

  /* 7) 兜底 */
  return n0 + '符合要求';
}

/* 把一段“质量要求/检验要求”原文拆成 {name, spec} 子句（用于没有质量管理项目表的票） */
function qrSplitRequirement(text) {
  return String(text == null ? '' : text)
    .split(/[；;\n]+/)
    .map(s => s.replace(/^[\s·•\-–]+/, '').replace(/[\s。]+$/, '').trim())
    .filter(Boolean)
    .map(cl => {
      /* “示例尺寸 1.2±0.1mm” → name=示例尺寸，spec=1.2±0.1mm
         比较符（≤ ≥ < > ＜ ＞ ≦ ≧ =）属于规格值，必须跟着数字走：
         否则“泄漏量 ≤5 单位”会拆成 name="泄漏量≤"、spec="5 单位"，
         界面上就会出现“泄漏量≤符合要求”这种断句。 */
      const m = cl.match(/^(.*?)[\s：:]*([≤≥<>＜＞≦≧=＝]?\s*[0-9０-９].*)$/);
      if (m && m[1].trim()) return { name: m[1].replace(/[：:，,、]$/, '').trim(), spec: m[2].trim() };
      return { name: cl, spec: '' };
    })
    .filter(x => x.name && x.name.length <= 40);
}

/**
 * 工序没有“质量管理项目表”时，从原文质量/检验要求拆出质量要求条目。
 * 只在没有任何有效项目时执行，幂等；有表格的票完全不受影响。
 */
function qrEnsureQualityItems(op) {
  if (!op) return op;
  op.quality = op.quality || [];
  const valid = op.quality.filter(q =>
    q && q.name && !(/^（新增项目）$/.test(q.name) && !String(q.spec || '').trim()));
  if (valid.length) return op;
  const src = String(op.requirement || op.requirements || '').trim();
  if (!src) return op;
  const clauses = qrSplitRequirement(src).slice(0, 8);
  clauses.forEach(cl => {
    op.quality.push({
      name: cl.name, rawName: cl.name, spec: cl.spec,
      freq: '', tool: '', record: '', page: op.srcPage || '',
      opNo: op.opNo, derived: true   /* 由原文“质量要求/检验要求”拆分而来 */
    });
  });
  return op;
}

/* 给工序的质量管理项目补齐 id / short / 原始名，幂等 */
function qrApplyToOps(ops) {
  (ops || []).forEach(op => {
    const list = op.quality || [];
    list.forEach((q, i) => {
      if (!q.rawName) q.rawName = q.name || '';
      if (!q.id) q.id = 'QR-' + String(op.opNo || 'NA') + '-' + String(i + 1).padStart(2, '0');
      if (!q.short) {
        q.short = qrShortRequirement(q.rawName, q.spec);
        q.shortSource = q.shortSource || 'rule';
      }
      if (q.opNo == null) q.opNo = op.opNo;
    });
  });
  return ops;
}

/* 单条摘要，用于左侧列表与分组标题 */
function qrLabel(q) {
  return String((q && (q.short || q.rawName || q.name)) || '（未命名要求）');
}
