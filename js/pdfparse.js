/* ============================================================
   pdfparse.js — PDF 版面分区解析（页首字段区 / 作业区 / 质量管理项目表 / 物料对照表）
   设计要点：
   1) 只用 pdf.js 的文本 items（含 x/y 坐标）重建“行 → 列片段”，不把整页压成一段文本；
   2) 页首按“字段名 + 字段值”取键值对，不从文件名/文档标题猜；
   3) 质量管理项目表、物料对照表按表头列位置定位列，再按行带归属还原多行单元格；
   4) 每个字段记录命中情况与未识别原因，供“解析诊断”展示；
   5) 完全由版面驱动，不含任何具体文件的内容常量（关键词仅用于识别表头/分区标题）。
   ============================================================ */

/* ---------- 文本与坐标基础 ---------- */
const PDF_GAP = 5.5;      /* 同一行内“列片段”的 x 间距阈值 */
const PDF_LINE_TOL = 4;   /* 判定同一文本行的 y 容差 */
const PDF_CELL_TOL = 8;   /* 单元格内“同一视觉行”的 y 容差（吸收上下标） */

/* 去掉 pdf.js 因字形间距插入的空格：汉字之间、字母数字之间 */
function pdfSqueeze(s) {
  let t = String(s == null ? '' : s).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 4; i++) {
    t = t.replace(/([\u3000-\u303f\u3400-\u9fff\uff00-\uffef])\s+(?=[\u3000-\u303f\u3400-\u9fff\uff00-\uffef])/g, '$1');
    t = t.replace(/([A-Za-z0-9.~±+\-/%()（）])\s+(?=[A-Za-z0-9.~±+\-/%()（）])/g, '$1');
  }
  return t;
}

/* 把一页的 items 还原成行：每行内再按 x 间距切成列片段 */
function pdfBuildLines(page) {
  const items = (page.items || []).filter(it => it && it.s != null && String(it.s).trim() !== '');
  const sorted = items.slice().sort((a, b) => (b.y - a.y) || (a.x - b.x));
  const lines = [];
  sorted.forEach(it => {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - it.y) <= PDF_LINE_TOL) last.items.push(it);
    else lines.push({ y: it.y, items: [it] });
  });
  lines.forEach(l => {
    l.items.sort((a, b) => a.x - b.x);
    const segs = [];
    l.items.forEach(it => {
      if (!String(it.s).trim()) return; /* 空白 item 宽度不可靠，靠坐标判断间距 */
      const prev = segs[segs.length - 1];
      const end = it.x + (it.w || 0);
      if (prev && it.x - prev.x1 <= PDF_GAP) {
        prev.text += String(it.s);
        prev.x1 = Math.max(prev.x1, end);
      } else {
        segs.push({ text: String(it.s), x0: it.x, x1: end });
      }
    });
    l.segs = segs.map(s => ({ x0: s.x0, x1: s.x1, text: pdfSqueeze(s.text) }))
      .filter(s => s.text && s.text !== '—' && s.text !== '-');
    l.text = l.segs.map(s => s.text).join(' ');
  });
  return lines.filter(l => l.segs.length);
}

/* ---------- 页首字段识别 ---------- */
const PDF_FIELDS = [
  { key: 'opNo', label: '工序号', alias: ['工序编号', '工序号', '工序代号', '工步编号'] },
  { key: 'opName', label: '工序名称', alias: ['工序名称', '工序名', '工步名称', '作业名称'] },
  { key: 'partName', label: '零件名称', alias: ['零件名称', '部品名称', '产品名称', '工件名称'] },
  { key: 'partMat', label: '零件材料', alias: ['零件材料', '部品材料', '材质'] },
  { key: 'equipNo', label: '设备编号', alias: ['设备编号', '设备号', '机台编号'] },
  { key: 'equipName', label: '设备名称', alias: ['设备名称', '设备名', '机台名称'] },
  { key: 'feature', label: '工序特性', alias: ['工序特性', '工序性质', '工序类别'] }
];
const PDF_STOP_RES = [/^第\s*\d+\s*页/, /^共\s*\d+\s*页/, /^文件编号/, /^版\s*本/, /^页\s*码/];

function isFieldLabel(text) {
  const t = String(text || '');
  return PDF_FIELDS.some(f => f.alias.some(a => t === a || (t.startsWith(a) && t.length > a.length && t.length <= a.length + 2)));
}
function matchFieldLabel(text) {
  const t = String(text || '');
  for (const f of PDF_FIELDS) {
    for (const a of f.alias) {
      if (t === a) return { field: f, rest: '' };
      if (t.startsWith(a) && t.length > a.length) return { field: f, rest: t.slice(a.length).replace(/^[：:]\s*/, '') };
    }
  }
  return null;
}

function parseHeaderFields(lines) {
  const out = {};
  const hitByPage = {};
  lines.forEach((l, li) => {
    l.segs.forEach((s, si) => {
      const m = matchFieldLabel(s.text);
      if (!m || out[m.field.key]) return;
      let val = m.rest;
      if (!val) {
        for (let k = si + 1; k < l.segs.length; k++) {
          const nx = l.segs[k];
          if (isFieldLabel(nx.text) || PDF_STOP_RES.some(re => re.test(nx.text))) break;
          val += nx.text;
        }
      }
      /* 值被换行挤到下一行（如“设备编号”与“Y170-…”不在同一行） */
      if (!val) {
        for (let lj = li + 1; lj < Math.min(li + 3, lines.length); lj++) {
          if (Math.abs(lines[lj].y - l.y) > 40) break;
          const cand = lines[lj].segs.find(x =>
            x.x0 >= s.x0 - 12 && x.x0 <= s.x1 + 140 &&
            !isFieldLabel(x.text) && !PDF_STOP_RES.some(re => re.test(x.text)));
          if (cand) { val = cand.text; break; }
        }
      }
      val = pdfSqueeze(val).replace(/^[：:]\s*/, '')
        .replace(/第\s*\d+\s*页.*$/, '').replace(/共\s*\d+\s*页.*$/, '').trim();
      if (!val) return;
      out[m.field.key] = val;
      hitByPage[m.field.key] = { page: null, y: l.y };
    });
  });
  return { values: out, hitByPage };
}

/* ---------- 作业区（作业准备 / 作业顺序 / 作业结束 / 安全 / 参数 + 作业要点） ---------- */
const PDF_SECTIONS = ['作业准备', '作业顺序', '作业结束', '安全', '参数'];

function parseWorkArea(lines) {
  const hIdx = lines.findIndex(l =>
    l.segs.some(s => /^作业步骤|^作业顺序$|^作业内容/.test(s.text)) &&
    l.segs.some(s => /作业要点|作业要点及注意事项/.test(s.text)));
  const startIdx = hIdx >= 0 ? hIdx + 1 : lines.findIndex(l => l.segs.some(s => /^作业准备$/.test(s.text)));
  if (startIdx <= 0) return null;
  const hLine = lines[hIdx >= 0 ? hIdx : startIdx - 1];
  const stepsSeg = hLine.segs.find(s => /^作业步骤|^作业内容/.test(s.text));
  const pointsSeg = hLine.segs.find(s => /作业要点/.test(s.text));

  /* 两列分界 = 两个表头文字中心的中点。
     作业要点列的文字常常紧贴作业步骤列（甚至视觉相接），
     因此不用“最大空隙”推断，而用表头位置确定边界，并逐 item 归属。 */
  let boundary = 1e9;
  if (stepsSeg && pointsSeg) {
    boundary = ((stepsSeg.x0 + stepsSeg.x1) / 2 + (pointsSeg.x0 + pointsSeg.x1) / 2) / 2;
  } else if (pointsSeg) {
    boundary = pointsSeg.x0 - 14;
  }

  const joinItems = its => {
    let s = '';
    its.forEach((it, i) => {
      const txt = pdfSqueeze(it.text);
      if (!txt) return;
      if (i === 0) { s = txt; return; }
      const prev = its[i - 1];
      s += (it.x0 - prev.x1 > 2.5 ? ' ' : '') + txt;
    });
    return s;
  };

  const steps = {}, points = {};
  let cur = null;
  for (let i = startIdx; i < lines.length; i++) {
    const l = lines[i];
    if (l.segs.some(s => /更改标记/.test(s.text)) || (l.segs.some(s => /编\s*制/.test(s.text)) && l.segs.every(s => s.x0 < 520))) break;
    /* 逐 item 归属，避免同行相邻两列被合并成一个片段 */
    const items = l.items
      .filter(it => it && String(it.s).trim())
      .map(it => ({ text: String(it.s), x0: it.x, x1: it.x + (it.w || 0) }))
      .sort((a, b) => a.x0 - b.x0);
    const leftTxt = pdfSqueeze(items.filter(it => it.x0 < 100).map(it => it.text).join(''));
    if (/^(编制|确认|审核|批准|更改标记|版本|文件编号)/.test(leftTxt)) break;
    let sec = null, rest = '';
    for (const name of PDF_SECTIONS) {
      if (leftTxt.startsWith(name)) { sec = name; rest = leftTxt.slice(name.length).trim(); break; }
    }
    if (sec) {
      cur = sec;
      if (!steps[cur]) steps[cur] = [];
      if (!points[cur]) points[cur] = [];
    }
    if (!cur) continue;
    if (rest) steps[cur].push(rest);
    /* 行末标点常常跨过分界线（如“…缓存线）。”的句号），仍归左列 */
    const isPunct = txt => /^[。，、；：！？）】」』%]+$/.test(txt);
    const mid = [], right = [];
    items.forEach(it => {
      if (it.x0 < 100) return;
      if (it.x0 >= boundary) {
        const lastMid = mid[mid.length - 1];
        const glued = lastMid && (it.x0 - lastMid.x1) <= 6;
        if (isPunct(it.text) && glued) mid.push(it);
        else right.push(it);
      } else mid.push(it);
    });
    const midTxt = joinItems(mid);
    if (midTxt) steps[cur].push(midTxt);
    const rightTxt = joinItems(right);
    if (rightTxt) points[cur].push(rightTxt);
  }
  const stepsArr = PDF_SECTIONS.filter(n => steps[n] && steps[n].length)
    .map(n => ({ group: n, text: steps[n].join('\n') }));
  const pointsArr = PDF_SECTIONS.filter(n => points[n] && points[n].length)
    .map(n => ({ group: n, text: points[n].join('\n') }));
  return { steps: stepsArr, points: pointsArr, boundary, headerIdx: hIdx };
}

/* 参数区逐项拆分：名称 + 值（保留原文数值/单位） */
function parseParamLines(lines) {
  const items = [];
  let pending = '';
  (lines || []).forEach(raw => {
    const line = String(raw).trim();
    if (!line) return;
    const m = line.match(/^(.{1,20}?)[：:]\s*(.*)$/);
    if (m) {
      const name = m[1].trim(), value = m[2].trim();
      if (value) { items.push({ name, value }); pending = name; }
      else pending = name;
      return;
    }
    const m2 = line.match(/^([^\s（(]{1,8})\s*([（(].*)$/);
    if (m2 && pending) { items.push({ name: pending + '·' + m2[1], value: m2[2].trim() }); return; }
    if (pending) { items.push({ name: pending + '·' + line.slice(0, 8), value: line }); pending = ''; return; }
    items.push({ name: '参数' + (items.length + 1), value: line });
  });
  return items;
}

/* ---------- 表格解析（通用：按表头列定位 + 按行带归属） ---------- */
function mergeSegsInLine(segs) {
  const out = [];
  segs.slice().sort((a, b) => a.x0 - b.x0).forEach(s => {
    const prev = out[out.length - 1];
    if (prev && s.x0 - prev.x1 <= 14) { prev.text += s.text; prev.x1 = Math.max(prev.x1, s.x1); }
    else out.push({ x0: s.x0, x1: s.x1, text: s.text });
  });
  return out;
}

/* 表头行（可能跨多行、且汉字间带字形间距）→ 列定义 */
function buildHeaderColumns(headerLines) {
  const groups = [];
  headerLines.forEach((l, li) => {
    mergeSegsInLine(l.segs).forEach(s => {
      const same = groups.find(g => Math.abs(g.x0 - s.x0) <= 4 && Math.abs((g.y || 0) - l.y) <= 40);
      if (same) same.text += s.text;
      else groups.push({ x0: s.x0, x1: s.x1, y: l.y, text: s.text });
    });
  });
  return groups.sort((a, b) => a.x0 - b.x0);
}

function nearestCol(cols, seg) {
  const c = (seg.x0 + seg.x1) / 2;
  let best = 0, bd = 1e9;
  cols.forEach((col, i) => {
    const d = Math.abs(c - (col.x0 + col.x1) / 2);
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

/* 一行的片段按列归位，并按 y 分视觉行、行内按 x 排序，避免上下标错位 */
function assembleCell(frags) {
  if (!frags.length) return '';
  const rows = [];
  frags.slice().sort((a, b) => b.y - a.y).forEach(f => {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last.y - f.y) <= PDF_CELL_TOL) last.items.push(f);
    else rows.push({ y: f.y, items: [f] });
  });
  return rows.map(r => {
    r.items.sort((a, b) => a.x0 - b.x0);
    let s = '';
    r.items.forEach((it, i) => {
      if (i === 0) { s = it.text; return; }
      const prev = r.items[i - 1];
      s += (it.x0 - prev.x1 > 3 ? ' ' : '') + it.text;
    });
    return s.trim();
  }).filter(Boolean).join('\n');
}

/**
 * 解析一张由“表头行 + 数据行”构成的表
 * @param lines 页面行
 * @param headerFrom 表头起始行号（含）
 * @param headerTo 表头结束行号（含）
 * @param endY 数据下边界（此 y 以下不再取数）
 * @param firstColTest 首列内容判定（用于识别新行）
 */
function parseTable(lines, headerFrom, headerTo, endY, firstColTest) {
  const cols = buildHeaderColumns(lines.slice(headerFrom, headerTo + 1));
  if (cols.length < 3) return { columns: cols, rows: [] };
  const dataLines = lines.filter(l => l.y < lines[headerTo].y - 2 && l.y > endY);
  const isRowStart = l => l.segs.some(s =>
    nearestCol(cols, { x0: s.x0, x1: s.x1 }) === 0 && (!firstColTest || firstColTest(s.text)));
  /* 先收集全部行首位置，再按“最近行带”归属单元格：
     表格单元格常垂直居中，续行可能出现在行首文字之上，必须两遍处理 */
  const labelYs = dataLines.filter(isRowStart).map(l => l.y);
  if (!labelYs.length) return { columns: cols, rows: [] };
  const rows = labelYs.map(y => ({ y, cells: cols.map(() => []) }));
  dataLines.forEach(l => {
    const dest = rows[pickBand(labelYs, l.y)];
    l.segs.forEach(s => {
      dest.cells[nearestCol(cols, { x0: s.x0, x1: s.x1 })].push(Object.assign({ y: l.y }, s));
    });
  });
  /* 上标（如 cm³ 的“3”）常被排版到上一行高度，按行带会落到相邻行：
     若某单字符片段紧贴另一行同列片段的右端（x 相接、y 相近），把它归到那一行 */
  const all = [];
  rows.forEach((r, ri) => r.cells.forEach((cell, ci) => cell.forEach(f => all.push({ f, ri, ci }))));
  all.forEach(a => {
    if (!/^\d$/.test(a.f.text)) return;
    /* 1) 上标落在某个片段的 x 区间内（如 cm³ 的 3 夹在 “<13.7cm/s” 中） */
    const host = all.find(b => b !== a && b.ci === a.ci && Math.abs(b.f.y - a.f.y) <= 8 &&
      a.f.x0 >= b.f.x0 - 1 && a.f.x0 <= b.f.x1 + 1 && String(b.f.text).length > 1);
    if (host) {
      const ratio = (a.f.x0 - host.f.x0) / Math.max(1, host.f.x1 - host.f.x0);
      const at = Math.max(1, Math.min(host.f.text.length, Math.round(ratio * host.f.text.length)));
      host.f.text = host.f.text.slice(0, at) + a.f.text + host.f.text.slice(at);
      const s0 = rows[a.ri].cells[a.ci];
      const i0 = s0.indexOf(a.f);
      if (i0 >= 0) s0.splice(i0, 1);
      return;
    }
    /* 2) 上标紧跟另一个片段的右端（如 “cm” + “3” 分开排版） */
    const adj = all.find(b => b !== a && b.ci === a.ci &&
      Math.abs(b.f.x0 - a.f.x1) <= 2 && Math.abs(b.f.y - a.f.y) <= 8);
    if (!adj) return;
    const src = rows[a.ri].cells[a.ci];
    const i = src.indexOf(a.f);
    if (i >= 0) src.splice(i, 1);
    rows[adj.ri].cells[a.ci].push(a.f);
  });
  return {
    columns: cols,
    rows: rows.map(r => ({ y: r.y, cells: r.cells.map(assembleCell) }))
  };
}

function pickBand(labelYs, y) {
  /* labelYs 已按文档顺序（自上而下） */
  if (!labelYs.length) return 0;
  let best = 0, bd = 1e9;
  labelYs.forEach((ly, i) => { const d = Math.abs(y - ly); if (d < bd) { bd = d; best = i; } });
  return best;
}

const QUALITY_ROLE = [
  { role: 'name', re: /质量管理项目|质量项目|管理项目|项目|检查项目|检验项目/ },
  { role: 'spec', re: /规格|标准值|基准值|尺寸|要求值/ },
  { role: 'freq', re: /频度|频率|频次/ },
  { role: 'tool', re: /测定具|检具|量具|工具/ },
  { role: 'record', re: /记录|QC|要点/ }
];
const MATERIAL_ROLE = [
  { role: 'model', re: /机种|型号|机型/ },
  { role: 'note', re: /备注|说明/ },
  { role: 'partName', re: /物料名称|名称/ },
  { role: 'partNo', re: /图号|料号|编号/ },
  { role: 'feature', re: /特征|规格|材质|尺寸/ }
];

function mapRoles(columns, rules) {
  const map = {};
  columns.forEach((c, i) => {
    for (const r of rules) {
      if (r.re.test(c.text)) {
        if (!(r.role in map)) map[r.role] = i;
        break;
      }
    }
  });
  return map;
}

/* 找含指定表头的行区间：返回 {from, to}（from..to 为表头所占的若干行） */
function findHeaderBlock(lines, test, maxSpan) {
  const isVert = l => l && l.segs.length <= 2 && l.segs.every(s => s.text.length <= 4) && !looksLikeData(l);
  for (let i = 0; i < lines.length; i++) {
    if (!test(lines[i])) continue;
    let hi = i;
    /* 命中行若是“物料对照表”这类单标题行，向后找真正含多个列名的表头行 */
    if (lines[i].segs.length <= 2) {
      for (let k = i + 1; k < Math.min(i + 4, lines.length); k++) {
        if (lines[k].segs.length >= 3) { hi = k; break; }
      }
    }
    if (lines[hi].segs.length < 3) continue;
    let from = hi, to = hi;
    /* 竖排表头可能在表头行的上方（“物料”在“名称”上方）或下方 */
    for (let k = hi - 1; k >= Math.max(0, hi - 2); k--) {
      if (isVert(lines[k]) && Math.abs(lines[k].y - lines[hi].y) <= 30) from = k;
      else break;
    }
    const span = maxSpan || 2;
    for (let k = hi + 1; k < Math.min(hi + 1 + span, lines.length); k++) {
      if (isVert(lines[k]) && Math.abs(lines[k].y - lines[to].y) <= 30) to = k;
      else break;
    }
    return { from, to };
  }
  return null;
}
function lineFlat(l) {
  return pdfSqueeze((l.segs || []).map(s => s.text).join(''));
}
function looksLikeData(line) {
  return line.segs.some(s => /\d{2,}/.test(s.text) || s.text.length > 12);
}

/* ---------- 主解析：把 4 类区域组装为结构化结果 ---------- */
function parsePdfLayout(pages) {
  const diag = {
    pages: pages.length, pagesRead: 0, charCount: 0,
    perPage: [], fields: [], tables: { quality: null, material: null },
    reasons: []
  };
  const allLines = [];
  pages.forEach(p => {
    const lines = pdfBuildLines(p);
    const textLen = lines.reduce((n, l) => n + l.text.length, 0);
    diag.charCount += textLen;
    if (textLen > 0) diag.pagesRead++;
    diag.perPage.push({ page: p.page, textLen, regions: [], note: '' });
    allLines.push({ page: p.page, lines });
  });

  const op = {
    opNo: '未识别', opName: '未识别', partName: '未识别', partMat: '未识别',
    equipNo: '未识别', equipName: '未识别', feature: '未识别',
    content: '未识别', requirement: '未识别', equipment: '未识别', params: '未识别',
    inspection: '未识别', detection: '未识别', reaction: '未识别',
    steps: [], paramList: [], quality: [], materials: [],
    quote: '', srcLoc: '', parseComplete: false, missing: []
  };

  /* 1) 页首字段：逐页扫描，先到先得 */
  const hdr = { values: {}, hitByPage: {} };
  allLines.forEach(pl => {
    const h = parseHeaderFields(pl.lines);
    Object.keys(h.values).forEach(k => {
      if (!hdr.values[k]) { hdr.values[k] = h.values[k]; hdr.hitByPage[k] = pl.page; }
    });
    if (Object.keys(h.values).length) {
      diag.perPage.find(x => x.page === pl.page).regions.push({ title: '页首基本信息', rows: Object.keys(h.values).length });
    }
  });
  Object.assign(op, {
    opNo: hdr.values.opNo || '未识别',
    opName: hdr.values.opName || '未识别',
    partName: hdr.values.partName || '未识别',
    partMat: hdr.values.partMat || '未识别',
    equipNo: hdr.values.equipNo || '未识别',
    equipName: hdr.values.equipName || '未识别',
    feature: hdr.values.feature || '未识别'
  });

  /* 2) 作业区：取第一个能识别到作业步骤表头的页 */
  let work = null, workPage = 0;
  for (const pl of allLines) {
    const w = parseWorkArea(pl.lines);
    if (w && w.steps.length) { work = w; workPage = pl.page; break; }
  }
  if (work) {
    op.steps = work.steps.map(s => ({ group: s.group, text: s.text, page: workPage }));
    const paramSec = work.steps.find(s => s.group === '参数');
    op.paramList = paramSec ? parseParamLines(paramSec.text.split('\n')) : [];
    op.paramList.forEach(p => { p.page = workPage; });
    diag.perPage.find(x => x.page === workPage).regions.push({ title: '作业步骤 / 作业要点区', rows: work.steps.length });
  }

  /* 3) 质量管理项目表：逐页查找表头 */
  const quality = [];
  allLines.forEach(pl => {
    const blk = findHeaderBlock(pl.lines, l => {
      const t = lineFlat(l);
      return /质量管理项目|质量项目|检查项目|检验项目/.test(t) && /测定|规格|频度/.test(t);
    });
    if (!blk) return;
    const endY = findFooterY(pl.lines);
    const tb = parseTable(pl.lines, blk.from, blk.to, endY, t => !/质量管理项目|规格值|测定/.test(t));
    const roles = mapRoles(tb.columns, QUALITY_ROLE);
    tb.rows.forEach(r => {
      const get = role => (roles[role] != null ? (r.cells[roles[role]] || '') : '');
      const name = get('name').replace(/\n/g, ' ').trim();
      if (!name || /^质量管理项目$/.test(name)) return;
      quality.push({
        name,
        spec: get('spec').replace(/\n/g, ' ').trim(),
        freq: get('freq').replace(/\n/g, ' ').trim(),
        tool: get('tool').replace(/\n/g, ' ').trim(),
        record: get('record').replace(/\n/g, ' ').trim(),
        page: pl.page, opNo: ''
      });
    });
    diag.perPage.find(x => x.page === pl.page).regions.push({ title: '质量管理项目表', rows: tb.rows.length, cols: tb.columns.map(c => c.text) });
    if (!diag.tables.quality) diag.tables.quality = { pages: [], columns: tb.columns.map(c => c.text) };
    diag.tables.quality.pages.push(pl.page);
  });
  op.quality = quality;

  /* 4) 物料对照表：逐页查找表头 */
  const materials = [];
  allLines.forEach(pl => {
    const blk = findHeaderBlock(pl.lines, l => {
      const t = lineFlat(l);
      return /物料对照表|物料清单|物料表/.test(t)
        || (/机种名称|机种/.test(t) && /物料图号|图号/.test(t));
    }, 3);
    if (!blk) return;
    const endY = findFooterY(pl.lines);
    const tb = parseTable(pl.lines, blk.from, blk.to, endY, t => /^\d{1,3}$/.test(t));
    const roles = mapRoles(tb.columns, MATERIAL_ROLE);
    const pageRows = [];
    const headerTxt = new Set(tb.columns.map(c => String(c.text || '').replace(/\s+/g, ''))
      .concat(['序号', '机种名称', '备注', '物料名称', '物料图号', '物料特征', '物料照片图示', '物料', '名称']));
    tb.rows.forEach(r => {
      const get = role => (roles[role] != null ? (r.cells[roles[role]] || '') : '');
      const model = get('model').replace(/\n/g, ' ').trim();
      const partName = get('partName').replace(/\n/g, ' ').trim();
      const partNo = get('partNo').replace(/\n/g, ' ').trim();
      const feature = get('feature').replace(/\n/g, ' ').trim();
      if (!model && !partName && !partNo) return;
      const row = { model, note: get('note').replace(/\n/g, ' ').trim(), partName, partNo, feature, page: pl.page };
      /* 表头文字（竖排“物料/名称”等）常被行带吸收进数据格，清掉以免污染物料信息 */
      ['model', 'note', 'partName', 'partNo', 'feature'].forEach(k => {
        if (row[k] && headerTxt.has(row[k].replace(/\s+/g, ''))) row[k] = '';
      });
      pageRows.push(row);
    });
    /* 原表“物料名称”多为纵向合并单元格：同一页内只有一个取值时视为合并，补到本页各行 */
    const nameSet = Array.from(new Set(pageRows.map(r => r.partName).filter(Boolean)));
    if (nameSet.length === 1) pageRows.forEach(r => { if (!r.partName) r.partName = nameSet[0]; });
    pageRows.forEach(r => materials.push(r));
    diag.perPage.find(x => x.page === pl.page).regions.push({ title: '物料对照表', rows: tb.rows.length, cols: tb.columns.map(c => c.text) });
    if (!diag.tables.material) diag.tables.material = { pages: [], columns: tb.columns.map(c => c.text) };
    diag.tables.material.pages.push(pl.page);
  });
  op.materials = materials;

  /* 5) 字段组装 */
  quality.forEach(q => { q.opNo = op.opNo; });
  op.equipment = pdfComposeEquipment(op);
  op.params = op.paramList.length ? op.paramList.map(p => p.name + '：' + p.value).join('\n') : '未识别';
  op.content = pdfComposeContent(op);
  op.requirement = pdfComposeRequirement(op);
  op.inspection = pdfComposeInspection(op);
  op.detection = pdfComposeDetection(op);
  op.reaction = pdfComposeReaction(work);
  op.srcLoc = pdfComposeLoc(op, workPage);

  /* 6) 完整性判定 + 未识别原因 */
  const checks = [
    { key: 'opNo', label: '工序号', val: op.opNo },
    { key: 'opName', label: '工序名称', val: op.opName },
    { key: 'partName', label: '零件名称', val: op.partName },
    { key: 'equipName', label: '设备名称', val: op.equipName },
    { key: 'content', label: '作业内容及作业步骤', val: op.content },
    { key: 'params', label: '关键工艺参数及参数范围', val: op.params },
    { key: 'inspection', label: '质量检验要求', val: op.inspection },
    { key: 'detection', label: '自检/互检/巡检等检测要求', val: op.detection },
    { key: 'reaction', label: '异常处理和反应要求', val: op.reaction }
  ];
  checks.forEach(c => {
    const ok = c.val && c.val !== '未识别' && String(c.val).trim() !== '';
    let reason = '';
    if (!ok) {
      if (!diag.charCount) reason = '该 PDF 未提取到文字层（扫描件/图片型）';
      else if (c.key === 'inspection' || c.key === 'detection') {
        reason = diag.tables.quality
          ? '已识别质量管理项目表头，但行内容解析失败（表格行解析问题）'
          : '未识别到“质量管理项目”表头（表格未识别）';
      } else if (c.key === 'reaction') reason = '作业要点区未找到“不良品处理方法/检漏注意点”等段落（版面未识别或文件确无此内容）';
      else reason = '该页已提取到文字，但未匹配到对应字段名（字段映射失败）';
      op.missing.push(c.label);
      diag.reasons.push(c.label + '：' + reason);
    }
    diag.fields.push({ key: c.key, label: c.label, value: ok ? String(c.val).slice(0, 40) : '未识别', ok, reason });
  });
  op.parseComplete = op.missing.length === 0;

  /* 逐页诊断补充 */
  diag.perPage.forEach(pp => {
    if (!pp.textLen) pp.note = '未提取到文字（可能为图片型页面）';
    else if (!pp.regions.length) pp.note = '有文字，但未匹配到已知版面区域';
  });

  op.quote = allLines.map(pl => pl.lines.map(l => l.text).join('\n')).join('\n\n').slice(0, 8000);
  return { op, diag };
}

function findFooterY(lines) {
  const f = lines.find(l => /更改标记|编\s*制|批\s*准/.test(l.text));
  return f ? f.y + 1 : -1;
}

function pdfComposeEquipment(op) {
  const parts = [];
  if (op.equipName !== '未识别') parts.push('设备名称：' + op.equipName);
  if (op.equipNo !== '未识别') parts.push('设备编号：' + op.equipNo);
  const tools = [];
  op.quality.forEach(q => { if (q.tool && q.tool !== '/' && q.tool !== '-' && !tools.includes(q.tool)) tools.push(q.tool); });
  if (tools.length) parts.push('检具/量具：' + tools.join('、'));
  return parts.length ? parts.join('；') : '未识别';
}

/* 把 PDF 的视觉换行合并回句子：不以序号/字母项开头的行视为上一行的续行 */
function joinWrapped(text) {
  const out = [];
  String(text || '').split('\n').forEach(line => {
    const t = line.trim();
    if (!t) return;
    const isNewItem = /^(\d+[.．、)）]|[a-zA-Z][.．、)）]|[①-⑩]|【)/.test(t);
    if (!isNewItem && out.length) out[out.length - 1] += t;
    else out.push(t);
  });
  return out.join('\n');
}

function pdfComposeContent(op) {
  const keep = ['作业准备', '作业顺序', '作业结束', '安全'];
  const blocks = op.steps.filter(s => keep.includes(s.group) && String(s.text).trim());
  if (!blocks.length) return '未识别';
  return blocks.map(s => '【' + s.group + '】\n' + joinWrapped(s.text)).join('\n');
}

function pdfComposeRequirement(op) {
  const lines = [];
  if (op.quality.length) {
    lines.push('【质量要求】');
    op.quality.forEach((q, i) => {
      lines.push((i + 1) + '. ' + q.name + (q.spec ? '：' + q.spec : ''));
    });
  }
  if (op.paramList.length) {
    lines.push('【关键参数】');
    lines.push(op.paramList.map(p => p.name + '：' + p.value).join('；'));
  }
  return lines.length ? lines.join('\n') : '未识别';
}

function pdfComposeInspection(op) {
  if (!op.quality.length) return '未识别';
  return op.quality.map((q, i) => {
    const seg = [(i + 1) + ') ' + q.name];
    if (q.spec) seg.push('规格值：' + q.spec);
    if (q.freq) seg.push('频度：' + q.freq);
    if (q.tool) seg.push('测定具：' + q.tool);
    return seg.join('；');
  }).join('\n');
}

function pdfComposeDetection(op) {
  if (!op.quality.length) return '未识别';
  const list = op.quality.filter(q => q.freq || q.tool);
  if (!list.length) return '未识别';
  /* 只填原文的频度与测定具，不推断“自检/互检/巡检”类型 */
  return list.map(q => {
    const tf = [q.freq, q.tool].filter(x => x && !/^[\/\-—]+$/.test(x.trim()));
    return q.name + '：' + (tf.length ? tf.join(' / ') : '（原文未填写频度与测定具）');
  }).join('\n');
}

function pdfComposeReaction(work) {
  if (!work || !work.points.length) return '未识别';
  const all = [];
  work.points.forEach(p => p.text.split('\n').forEach(t => t.trim() && all.push(t.trim())));
  const pick = (startRe, stopRe) => {
    const i = all.findIndex(t => startRe.test(t));
    if (i < 0) return '';
    const buf = [all[i]];
    for (let j = i + 1; j < all.length && buf.length < 14; j++) {
      if (/^\d+[.．、]/.test(all[j]) && !stopRe.test(all[j])) break;
      buf.push(all[j]);
    }
    return buf.join('\n');
  };
  const bad = pick(/不良品处理|不良处理|不合格品处理/, /$^/);
  const leak = pick(/检漏.{0,4}(点检)?注意|点检注意点/, /$^/);
  const blocks = [];
  if (bad) blocks.push('【不良品处理方法】\n' + bad);
  if (leak) blocks.push('【检漏部点检注意点】\n' + leak);
  return blocks.length ? blocks.join('\n') : '未识别';
}

function pdfComposeLoc(op, workPage) {
  const seg = [];
  if (workPage) seg.push('第' + workPage + '页 作业准备/顺序/结束/安全/参数');
  if (op.quality.length) seg.push('第' + op.quality[0].page + '页 质量管理项目表 ' + op.quality.length + ' 行');
  if (op.materials.length) {
    const ps = Array.from(new Set(op.materials.map(m => m.page)));
    seg.push('第' + ps.join('、') + '页 物料对照表 ' + op.materials.length + ' 行');
  }
  seg.push('页首基本信息');
  return seg.join(' · ');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { pdfSqueeze, pdfBuildLines, parseHeaderFields, parseWorkArea, parsePdfLayout, parseParamLines };
}
