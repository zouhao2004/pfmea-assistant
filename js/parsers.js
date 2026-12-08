/* ============================================================
   parsers.js — 文件解析（xlsx/xls/csv/docx/pdf → 结构化）
   原则：只做“文本 → 字段”的可追溯提取，不自造内容。
   ============================================================ */
const SUPPORTED = { xlsx: 1, xls: 1, csv: 1, docx: 1, pdf: 1, txt: 1 };

const LABELS = [
  { f: 'params', kw: ['关键工艺参数及参数范围', '关键工艺参数', '工艺参数范围', '工艺参数', '参数范围', '技术参数', '工艺条件', '参数'] },
  { f: 'detection', kw: ['自检互检巡检等检测要求', '自检、互检、巡检', '自检互检巡检', '检测要求', '检测频次', '检查频次', '检验频次', '自检', '互检', '巡检', '首检', '抽检'] },
  { f: 'inspection', kw: ['质量检验要求', '检验要求', '质量要求', '检验标准', '质量标准', '检查要求', '检验项目'] },
  { f: 'reaction', kw: ['异常处理和反应要求', '异常处理要求', '异常处理', '异常反应', '反应计划', '异常处置', '不合格品处理', '不合格处理', '异常情况处理'] },
  { f: 'equipment', kw: ['设备工装刀具检具', '设备及工装', '工装夹具', '设备', '工装', '夹具', '刀具', '检具', '量具', '治具', '工具'] },
  { f: 'requirement', kw: ['产品或过程要求', '产品要求', '过程要求', '技术要求', '规格要求', '质量特性'] },
  { f: 'content', kw: ['作业内容及作业步骤', '作业内容', '作业步骤', '操作步骤', '工作内容', '操作方法', '作业方法', '操作内容', '步骤', '流程'] },
  { f: 'opNo', kw: ['工序号', '工序编号', '工步号', '工序代码', '工位号', 'op'] },
  { f: 'opName', kw: ['工序名称', '工位名称', '过程名称', '站别', '工序'] }
];

function normLabel(s) {
  return String(s == null ? '' : s).replace(/[\s\u3000:：;；,，.。、\-—_/\\()（）【】\[\]"'“”·*]/g, '').toLowerCase();
}

/* 判断一段文本是否是某字段的标签；返回 {f, rest} 或 null */
function matchLabel(raw) {
  let t = String(raw == null ? '' : raw).trim();
  if (!t) return null;
  /* 去掉前导编号 1. / 1、 / (1) */
  t = t.replace(/^[\s(（]*\d{1,2}[)）.．、]\s*/, '');
  /* 【标签】前缀 */
  t = t.replace(/^[【\[]([^】\]]{1,16})[】\]]\s*/, '$1：');
  let head, rest;
  const ci = t.search(/[：:]/);
  if (ci >= 0 && ci <= 20) { head = t.slice(0, ci); rest = t.slice(ci + 1).trim(); }
  else { if (t.length > 28) return null; head = t; rest = ''; }
  const nh = normLabel(head);
  if (!nh) return null;
  for (const g of LABELS) {
    for (const kw of g.kw) {
      const nk = normLabel(kw);
      if (nh === nk) return { f: g.f, rest: rest, label: head };
      /* 允许“关键工艺参数及参数范围（必填）”这类后缀 */
      if (nh.startsWith(nk) && nh.length - nk.length <= 5) return { f: g.f, rest: rest, label: head };
      /* 允许“一、作业内容”这类前缀标记 */
      if (nh.endsWith(nk) && nh.length - nk.length <= 4 && nh.length >= nk.length) return { f: g.f, rest: rest, label: head };
    }
  }
  return null;
}

/* docx 单元格：把 <br> 与段落边界还原成换行，避免步骤被拼成一串 */
function docxCellText(td) {
  const d = td.ownerDocument;
  Array.from(td.querySelectorAll('br')).forEach(br => br.replaceWith(d.createTextNode('\n')));
  Array.from(td.querySelectorAll('p')).forEach(p => p.appendChild(d.createTextNode('\n')));
  return td.textContent.replace(/[ \t\u00a0]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
}

function emptyOp(fileName) {
  const o = {
    id: UID('op'), opNo: '未识别', opName: '未识别', partName: '未识别', content: '未识别', requirement: '未识别',
    equipment: '未识别', equipNo: '未识别', params: '未识别', inspection: '未识别', detection: '未识别', reaction: '未识别',
    srcFile: fileName || '', srcVersion: '未标注', srcLoc: '来源位置待确认', quote: '',
    confirmed: false, edited: false, fileId: ''
  };
  return o;
}
function isUnrecognized(v) {
  return !v || v === '未识别' || String(v).trim() === '';
}
function setIfEmpty(op, f, val) {
  const v = String(val == null ? '' : val).trim();
  if (!v) return false;
  if (isUnrecognized(op[f])) { op[f] = v; return true; }
  if (op[f] === v) return false;
  if (!op[f].includes(v)) op[f] = op[f] + '；' + v;
  return true;
}
function appendLine(op, f, val) {
  const v = String(val == null ? '' : val).trim();
  if (!v) return;
  if (isUnrecognized(op[f])) op[f] = v;
  else if (!op[f].includes(v)) op[f] = op[f] + '\n' + v;
}
function cleanText(s) {
  return String(s == null ? '' : s).replace(/\r/g, '').replace(/[ \t\u00a0]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}
function findVersion(text) {
  const re = /(?:版\s*本(?:\s*号)?|版\s*次|修\s*订\s*状\s*态|修订|rev(?:ision)?)\s*[:：#]?\s*([A-Za-z0-9][A-Za-z0-9\.\/\-_]{0,11})/i;
  const m = String(text || '').match(re);
  return m ? m[1] : '未标注';
}

/* ============================================================
   版本号识别：优先从「文件名」里的日期取
   ------------------------------------------------------------
   现场文件普遍把发布/修订日期写在文件名里（例：
   示例工序票-010装配-2026.10.20.pdf → 版本号 2026.10.20）。
   只认「明确的年月日」，且必须通过合法性校验；宁可判为未识别，
   也不要把零件号、工序号、机种代号、流水号误当成日期。
   ============================================================ */
const FILE_VER_MAX = 14;   /* 日期串最长 10 位（YYYY-MM-DD），留余量 */

/* 单段合法范围：用于排除 99.99.99 / 26.13.45 这类数字串 */
function _mdOK(mo, d) { return mo >= 1 && mo <= 12 && d >= 1 && d <= 31; }
/* 真正校验日期是否存在（2 月 30 日这类不存在的日期不认） */
function _dateExists(y, mo, d) {
  if (!_mdOK(mo, d)) return false;
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

/**
 * 从文件名识别日期型版本号。
 * 支持：YY.MM.DD / YYYY.MM.DD / YYYY-MM-DD / YY-MM-DD / YYYY_MM_DD /
 *       YYYY/MM/DD / YY/MM/DD / YYYYMMDD / YYYY年MM月DD日
 * 返回 { ok:true, value:'26.10.20', raw:'26.10.20', kind:'YY.MM.DD' }
 * 或 { ok:false, reason:'…' }
 * 关键：返回值 raw 原样保留，不做格式改写。
 */
function versionFromFileName(name) {
  const base = String(name || '').replace(/\.[A-Za-z0-9]{1,6}$/, '');   /* 去掉扩展名 */
  if (!base) return { ok: false, reason: '文件名为空' };

  /* 候选模板：按「越明确越优先」排序，命中即返回第一个合法项。
     每一组都必须自带分隔符或固定长度，避免把任意 8 位数字当日期。 */
  const patterns = [
    /* 2026年10月20日 */
    { kind: 'YYYY年MM月DD日', re: /(?:^|[^0-9])(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?(?![0-9])/ },
    /* 2026.10.20 / 2026-10-20 / 2026_10_20 / 2026/10/20 */
    { kind: 'YYYY.MM.DD', re: /(?:^|[^0-9])(\d{4})([.\-_/])(\d{1,2})\2(\d{1,2})(?![0-9])/ },
    /* 26.10.20 / 26-10-20 / 26_10_20 / 26/10/20 */
    { kind: 'YY.MM.DD', re: /(?:^|[^0-9])(\d{2})([.\-_/])(\d{1,2})\2(\d{1,2})(?![0-9])/ },
    /* 20261020（8 位紧凑） */
    { kind: 'YYYYMMDD', re: /(?:^|[^0-9])(20\d{2})(\d{2})(\d{2})(?![0-9])/ }
  ];

  const bad = [];
  for (const p of patterns) {
    const m = base.match(p.re);
    if (!m) continue;
    let y, mo, d, raw;
    if (p.kind === 'YYYY年MM月DD日') { y = +m[1]; mo = +m[2]; d = +m[3]; raw = m[1] + '年' + m[2] + '月' + m[3] + '日'; }
    else if (p.kind === 'YYYY.MM.DD') { y = +m[1]; mo = +m[3]; d = +m[4]; raw = m[1] + m[2] + m[3] + m[2] + m[4]; }
    else if (p.kind === 'YY.MM.DD') { y = 2000 + (+m[1]); mo = +m[3]; d = +m[4]; raw = m[1] + m[2] + m[3] + m[2] + m[4]; }
    else { y = +m[1]; mo = +m[2]; d = +m[3]; raw = m[0].replace(/^[^0-9]/, ''); }
    if (!_mdOK(mo, d)) { bad.push(raw + '（月份或日期越界）'); continue; }
    if (!_dateExists(y, mo, d)) { bad.push(raw + '（该日期不存在）'); continue; }
    /* 年份合理性：只接受 1990 ~ 本年度+2，避免 0000/9999 之类的数字串 */
    const yr = y;
    if (yr < 1990 || yr > new Date().getFullYear() + 2) { bad.push(raw + '（年份不在有效范围）'); continue; }
    return { ok: true, value: raw, raw: raw, kind: p.kind };
  }
  return {
    ok: false,
    reason: bad.length ? ('文件名中的日期不合法：' + bad.join('、')) : '文件名中没有可确定的年月日'
  };
}

/**
 * 计算某个文件记录应使用的版本号。
 * - 已人工改过（versionEdited=true）：保持人工值，绝不被解析覆盖
 * - 文件名能识别出日期：用文件名日期（原样）
 * - 否则回退到文档正文里找到的版本串；再没有就是「未识别」
 * force=true 用于「重新识别版本号」按钮：此时忽略人工标记，重新提取。
 */
function resolveFileVersion(rec, textVersion, force) {
  const prev = rec && rec.version;
  if (!force && rec && rec.versionEdited && prev && prev !== '未识别' && prev !== '未标注') {
    return { value: prev, source: 'manual' };
  }
  const byName = versionFromFileName(rec && rec.name);
  if (byName.ok) return { value: byName.value, source: 'filename', kind: byName.kind };
  if (textVersion && textVersion !== '未标注' && textVersion !== '未识别') {
    return { value: textVersion, source: 'content' };
  }
  return { value: '未识别', source: 'none' };
}
function colLetter(i) { return XLSX.utils.encode_col(i); }
/* 保留单元格内换行，压缩多余空白 */
function cellText(v) {
  return String(v == null ? '' : v).replace(/\r/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/* ============================================================
   1) 表格 → 工序（表头映射法）
   ============================================================ */
function findOpHeaderRow(rows) {
  let best = { r: -1, uniq: 0, count: 0 };
  for (let r = 0; r < Math.min(rows.length, 30); r++) {
    const line = rows[r] || [];
    const fs = new Set();
    let cnt = 0;
    for (const c of line) {
      const m = matchLabel(c);
      if (m) { fs.add(m.f); cnt++; }
    }
    if (fs.size >= 3 && (fs.size > best.uniq || (fs.size === best.uniq && r < best.r))) {
      best = { r: r, uniq: fs.size, count: cnt };
    }
  }
  return best.uniq >= 3 ? best.r : -1;
}

function buildOpColMap(headerRow) {
  const map = {};
  (headerRow || []).forEach((c, i) => {
    const m = matchLabel(c);
    if (!m || m.rest) return;
    if (!map[m.f]) map[m.f] = [];
    map[m.f].push(i);
  });
  return map;
}

function tableToOps(rows, loc, fileName, version) {
  const h = findOpHeaderRow(rows);
  if (h < 0) return [];
  const map = buildOpColMap(rows[h]);
  if (!map.content && !map.opName) return [];
  const ops = [];
  let cur = null;
  let locStart = h + 2;
  const pushCur = () => { if (cur) { finalizeOp(cur); ops.push(cur); } };

  for (let r = h + 1; r < rows.length; r++) {
    const line = rows[r] || [];
    const vals = line.map(v => cellText(v));
    if (!vals.some(v => v)) continue;
    /* 跳过重复表头 */
    if (findOpHeaderRow([line]) === 0) continue;

    const get = (f) => (map[f] || []).map(i => vals[i]).filter(v => v).join('；');
    const opNo = get('opNo');
    const opName = get('opName');
    const content = get('content');

    if (opNo && (!cur || norm(cur.opNo) !== norm(opNo))) {
      pushCur();
      cur = emptyOp(fileName);
      cur.opNo = opNo;
      cur.srcLoc = loc + '第' + (r + 1) + '行';
      cur._rowStart = r;
      locStart = r + 1;
    }
    if (!cur) {
      cur = emptyOp(fileName);
      cur.srcLoc = loc + '第' + (r + 1) + '行';
      cur._rowStart = r;
    }
    if (opName) setIfEmpty(cur, 'opName', opName);
    if (content) appendLine(cur, 'content', content);
    ['requirement', 'equipment', 'params', 'inspection', 'detection', 'reaction'].forEach(f => {
      const v = get(f);
      if (v) setIfEmpty(cur, f, v);
    });
    cur._rows = (cur._rows || []);
    cur._rows.push(vals.filter(v => v).join(' | '));
  }
  pushCur();
  ops.forEach(o => {
    o._locFrom = o.opNo;
    delete o._locFrom;
    o.quote = cleanText((o._rows || []).join('\n')).slice(0, 1500);
    delete o._rows;
    if (version && version !== '未标注') o.srcVersion = version;
    finalizeOp(o);
  });
  return ops;
}

/* 是否解析出“有意义的工序”：仅有原文、所有标准字段都未识别时视为失败，避免虚假成功 */
function hasMeaningfulOp(ops) {
  return (ops || []).some(o =>
    !isUnrecognized(o.opName) || !isUnrecognized(o.params) || !isUnrecognized(o.requirement) ||
    !isUnrecognized(o.inspection) || !isUnrecognized(o.detection) || !isUnrecognized(o.equipment) ||
    (o.opNo && o.opNo !== '未识别' && String(o.opNo).length <= 8)
  );
}
function noFieldError(extra) {
  return new Error('文件可读取，但未识别到任何工序字段（工序号 / 工序名称 / 作业内容以外的标准字段）。' +
    (extra || '') + '请确认上传的是作业指导票/作业指导书，或点击“手工新增工序”直接录入。');
}

/* 按最终字段值重新判定“解析是否完整”（补齐字段后不应再标为不完整） */
const PDF_KEY_FIELDS = [
  ['opNo', '工序号'], ['opName', '工序名称'], ['partName', '零件名称'],
  ['content', '作业内容及作业步骤'], ['requirement', '产品或过程要求'],
  ['params', '关键工艺参数及参数范围'], ['inspection', '质量检验要求'],
  ['detection', '自检/互检/巡检等检测要求'], ['reaction', '异常处理和反应要求'],
  ['equipment', '设备、工装、刀具、检具']
];
function markPdfCompleteness(op) {
  if (!op) return op;
  op.missing = PDF_KEY_FIELDS.filter(([k]) => isUnrecognized(op[k])).map(([, label]) => label);
  op.parseComplete = op.missing.length === 0;
  return op;
}

function finalizeOp(o) {
  OP_TEXT_FIELDS.forEach(f => {
    if (typeof o[f] === 'string') o[f] = cleanText(o[f]);
    if (!o[f]) o[f] = '未识别';
  });
  if (!o.quote) o.quote = '（未保留原文，来源：' + o.srcLoc + '）';
  if (!o.srcLoc) o.srcLoc = '来源位置待确认';
}

/* ============================================================
   2) 表格 → 工序（“字段名—值”表单法，支持一份文件多张表单）
   ============================================================ */
function kvToOps(rows, loc, fileName, version) {
  const ops = [];
  let cur = null;
  const start = () => { cur = emptyOp(fileName); cur.srcLoc = loc; cur._rows = []; };

  for (let r = 0; r < rows.length; r++) {
    const line = (rows[r] || []).map(v => cellText(v));
    const nonEmpty = line.map((v, i) => ({ v, i })).filter(x => x.v);
    if (!nonEmpty.length) continue;

    /* 整行是纯文本（合并单元格表单常见） */
    if (nonEmpty.length === 1) {
      const only = nonEmpty[0].v;
      const m = matchLabel(only);
      if (m) {
        if (m.f === 'opNo' && m.rest) {
          if (cur && hasAnyValue(cur)) ops.push(cur);
          start(); cur.opNo = m.rest; cur.srcLoc = loc + '第' + (r + 1) + '行'; cur._rows.push(only);
          continue;
        }
        if (m.f === 'opNo' && !m.rest) {
          const nxt = (rows[r + 1] || []).map(v => cellText(v)).filter(v => v);
          if (nxt.length === 1 && nxt[0].length <= 12) {
            if (cur && hasAnyValue(cur)) ops.push(cur);
            start(); cur.opNo = nxt[0]; cur.srcLoc = loc + '第' + (r + 2) + '行';
            cur._rows.push(only + ' ' + nxt[0]);
            r++;
            continue;
          }
        }
        if (!cur) start();
        const f = m.f;
        if (m.rest) { assignField(cur, f, m.rest); cur._rows.push(only); }
        else {
          /* 值在后续行 */
          const buf = [];
          let k = r + 1;
          for (; k < rows.length && buf.length < 8; k++) {
            const nl = (rows[k] || []).map(v => cellText(v)).filter(v => v);
            if (!nl.length) break;
            if (nl.length === 1 && matchLabel(nl[0])) break;
            if (nl.length > 1) break;
            buf.push(nl[0]);
            if (buf.join('').length > 400) break;
          }
          if (buf.length) { assignField(cur, f, buf.join('\n')); cur._rows.push(only + '：' + buf.join(' ')); r = k - 1; }
        }
        continue;
      }
      /* 无标签纯文本：若已有工序且作业内容为空，作为作业内容 */
      if (cur && only.length >= 4 && isUnrecognized(cur.content) && only.length < 300) {
        appendLine(cur, 'content', only);
        cur._rows.push(only);
        continue;
      }
      if (!cur && only.length >= 4) { start(); appendLine(cur, 'opName', only.split(/[：:]/).pop().slice(0, 30)); cur.quote = only; }
      continue;
    }

    /* 一行多单元格：A列标签 + B..N 值 */
    let matchedAny = false;
    for (let c = 0; c < line.length; c++) {
      const cellv = line[c];
      if (!cellv) continue;
      const m = matchLabel(cellv);
      if (!m) continue;
      const restCells = line.slice(c + 1).filter(v => v).join('；');
      const val = (m.rest || restCells || '').trim();
      if (m.f === 'opNo') {
        if (val) {
          if (cur && hasAnyValue(cur) && norm(cur.opNo) !== norm(val)) { ops.push(cur); start(); }
          if (!cur) start();
          if (isUnrecognized(cur.opNo)) cur.opNo = val;
          if (cur.srcLoc === loc) cur.srcLoc = loc + '第' + (r + 1) + '行';
          cur._rows.push(cellv + (val ? ' ' + val : ''));
          matchedAny = true;
          break;
        }
      } else {
        if (!cur) start();
        if (val) { assignField(cur, m.f, val); cur._rows.push(cellv + '：' + val); matchedAny = true; }
      }
    }
    if (!matchedAny && cur && line.filter(v => v).length >= 1) {
      /* 表格式表单：首列为空时视为续行内容 */
      const joined = line.filter(v => v).join('；');
      if (!cur._rows.some(x => x === joined)) {
        if (isUnrecognized(cur.content) || line.length <= 2) appendLine(cur, 'content', joined);
        cur._rows.push(joined);
      }
    }
  }
  if (cur && hasAnyValue(cur)) ops.push(cur);
  ops.forEach(o => {
    o.quote = cleanText((o._rows || []).join('\n')).slice(0, 1500);
    delete o._rows;
    if (version && version !== '未标注') o.srcVersion = version;
    finalizeOp(o);
  });
  return ops;
}
function hasAnyValue(o) {
  return OP_TEXT_FIELDS.some(f => !isUnrecognized(o[f])) || !isUnrecognized(o.opNo);
}
function assignField(op, f, val) {
  if (f === 'content') appendLine(op, 'content', val);
  else setIfEmpty(op, f, val);
}

/* ============================================================
   3) 文本行 → 工序（docx 段落 / pdf 文本层）
   ============================================================ */
const OP_START_RES = [
  /^(?:工序号|工序编号|工步号|工位号|工序|工步|op)\s*[:：#]?\s*([0-9]{1,4}[A-Za-z]?|[A-Z]{1,2}\d{1,3})(?![0-9A-Za-z])\s*(.*)$/i,
  /^第\s*([0-9]{1,3})\s*道\s*工序\s*[:：]?\s*(.*)$/
];

function mergeLabelLines(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i];
    const t = cur.text.trim();
    if (t.length <= 14) {
      const m = matchLabel(t);
      if (m && !m.rest) {
        /* 标签单独成行，值与下一行合并 */
        let j = i + 1, buf = [];
        while (j < lines.length && buf.length < 6) {
          const nt = lines[j].text.trim();
          if (!nt) { j++; continue; }
          if (matchLabel(nt)) break;
          if (OP_START_RES.some(re => re.test(nt))) break;
          buf.push(nt);
          if (buf.join('').length > 200) break;
          break;
        }
        if (buf.length) {
          const sep = /[：:]$/.test(t) ? ' ' : '：';
          out.push({ text: t + sep + buf.join(' '), loc: cur.loc });
          continue;
        }
      }
    }
    out.push(cur);
  }
  return out;
}

function textToOps(lines0, fileName, version) {
  let lines = lines0.filter(l => l && String(l.text).trim());
  /* 丢弃纯页码行 */
  lines = lines.filter(l => !/^[-—\s]*\d{1,3}[-—\s]*$/.test(l.text.trim()));
  lines = mergeLabelLines(lines);

  const blocks = [];
  let cur = null;
  for (const l of lines) {
    const t = l.text.trim();
    let started = false;
    for (const re of OP_START_RES) {
      const m = t.match(re);
      if (m) {
        if (cur) blocks.push(cur);
        cur = { no: m[1], name: (m[2] || '').trim(), loc: l.loc, lines: [t] };
        started = true;
        break;
      }
    }
    if (started) continue;
    if (!cur) { cur = { no: '未识别', name: '', loc: l.loc, lines: [t] }; continue; }
    cur.lines.push(t);
  }
  if (cur) blocks.push(cur);
  if (!blocks.length) return [];

  const ops = [];
  for (const b of blocks) {
    const op = emptyOp(fileName);
    op.opNo = b.no || '未识别';
    op.srcLoc = b.loc || '来源位置待确认';
    if (b.name) op.opName = b.name.replace(/^[：:、\s]+/, '').slice(0, 60);
    /* 单块文档且无工序号时，用首行做工序名；多块文档的首块通常是表头信息，稍后丢弃 */
    if (blocks.length === 1 && op.opNo === '未识别' && !op.opName && b.lines[0]) {
      op.opName = b.lines[0].split(/[：:]/).pop().slice(0, 40);
    }
    let lastField = null;
    for (const ln of b.lines) {
      const segs = splitSegments(ln);
      let matched = false;
      for (const sgm of segs) {
        const m = matchLabel(sgm);
        if (m) {
          matched = true;
          if (m.rest) {
            assignField(op, m.f, m.rest);
            lastField = m.f;
          } else {
            lastField = m.f;
          }
          continue;
        }
        if (lastField && sgm.length > 1) appendLine(op, lastField, sgm);
      }
      if (!matched) {
        if (lastField) appendLine(op, lastField, ln);
        else if (isUnrecognized(op.content) || !op.content) appendLine(op, 'content', ln);
      }
    }
    /* 去掉与工序号重复的内容行 */
    if (!isUnrecognized(op.content)) {
      op.content = op.content.split('\n').filter(x => norm(x) !== norm(op.opNo) && norm(x) !== norm(op.opName)).join('\n');
    }
    op.quote = cleanText(b.lines.join('\n')).slice(0, 1600);
    if (version && version !== '未标注') op.srcVersion = version;
    finalizeOp(op);
    /* 丢弃“文件头/说明”型前导块：多块文档中既无工序号、也无任何结构化字段 */
    if (blocks.length > 1 && op.opNo === '未识别' &&
      ['opName', 'params', 'requirement', 'equipment', 'inspection', 'detection', 'reaction'].every(k => isUnrecognized(op[k]))) continue;
    if (op.opNo === '未识别' && isUnrecognized(op.opName) && isUnrecognized(op.content)) continue;
    ops.push(op);
  }
  return ops;
}

/* 把一行拆成可能含多个字段的片段：'作业内容：A；参数：B' */
function splitSegments(line) {
  const t = String(line).trim();
  if (!t.includes('；') && !t.includes(';')) return [t];
  const parts = t.split(/[；;]/).map(s => s.trim()).filter(Boolean);
  const hits = parts.filter(p => matchLabel(p)).length;
  if (hits >= 2) return parts;
  return [t];
}

/* ============================================================
   4) PFMEA 模板解析
   ============================================================ */
function matchRole(cell) {
  const n = normLabel(cell);
  if (!n) return null;
  /* 第一遍：完全一致（避免“探测度”被“探测控制”抢走） */
  for (const r of ROLE_RULES) {
    for (const kw of r.kw) {
      if (n === normLabel(kw)) return r.role;
    }
  }
  /* 第二遍：包含匹配（处理“潜在失效模式”“现行预防过程控制”等表头） */
  for (const r of ROLE_RULES) {
    for (const kw of r.kw) {
      const nk = normLabel(kw);
      if (nk.length >= 2 && n.includes(nk)) return r.role;
    }
  }
  return null;
}

function findHeaderBand(rows) {
  let best = null;
  for (let r = 0; r < Math.min(rows.length, 25); r++) {
    const line = rows[r] || [];
    const roles = new Set();
    line.forEach(c => { const x = matchRole(c); if (x) roles.add(x); });
    const need = ['mode', 'effect', 'cause'].filter(x => roles.has(x)).length;
    if (roles.size >= 4 && need >= 1) {
      const score = roles.size + need;
      if (!best || score > best.score) best = { r, score };
    }
  }
  return best ? best.r : -1;
}

function parseTemplate(wb, fileName) {
  let bestSheet = null, bestData = null;
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: true, raw: false });
    if (!rows.length) continue;
    const h = findHeaderBand(rows);
    if (h < 0) continue;
    let score = 0;
    (rows[h] || []).forEach(c => { if (matchRole(c)) score++; });
    /* 数据行越多越像模板 */
    const dataCount = rows.slice(h + 1).filter(r => (r || []).some(v => String(v).trim())).length;
    const total = score * 10 + Math.min(dataCount, 50);
    if (!bestSheet || total > bestSheet.total) {
      bestSheet = { name, total, headerRow: h };
      bestData = rows;
    }
  }
  if (!bestSheet) {
    throw new Error('未在模板中识别到 PFMEA 表头（需包含“工序号/失效模式/失效后果”等列）。请确认上传的是 PFMEA 模板，或表头行位于前 25 行内。');
  }
  const rows = bestData;
  let hStart = bestSheet.headerRow;
  let hEnd = hStart;
  /* 多行表头检测 */
  for (let k = 1; k <= 2; k++) {
    const nr = rows[hEnd + 1] || [];
    const hits = nr.filter(c => matchRole(c)).length;
    const nonEmpty = nr.filter(c => String(c).trim()).length;
    if (hits >= 3 && hits >= nonEmpty - 1) hEnd++; else break;
  }
  const rawHeaderRows = rows.slice(hStart, hEnd + 1).map(r => (r || []).map(v => String(v == null ? '' : v).replace(/\s*\n\s*/g, '').trim()));
  /* 合并多行表头为单一列名 */
  const width = Math.max(...rawHeaderRows.map(r => r.length), 0);
  const headers = [];
  let carry = '';
  for (let c = 0; c < width; c++) {
    let name = '';
    for (let k = 0; k < rawHeaderRows.length; k++) {
      const v = rawHeaderRows[k][c] || '';
      if (v) { name = k === 0 ? v : (name && !name.includes(v) ? name + '/' + v : (name || v)); carry = v; }
      else if (k === 0) { name = ''; }
      else if (!name && carry) { /* 上一级合并单元格延续 */ }
    }
    headers.push(name.replace(/\s+/g, '') || '');
  }
  /* 列角色映射（同角色只取第一次出现） */
  const colRoles = headers.map(h => matchRole(h) || '');
  const roleCol = {};
  colRoles.forEach((r, i) => { if (r && roleCol[r] === undefined) roleCol[r] = i; });
  /* 合并型列（过程功能/要求） */
  const combined = {};
  headers.forEach((h, i) => {
    if (/功能/.test(h) && /要求/.test(h)) combined.function = i;
  });

  const metaRows = rows.slice(0, hStart).map(r => (r || []).map(v => String(v == null ? '' : v).trim()));
  while (metaRows.length && !metaRows[metaRows.length - 1].some(v => v)) metaRows.pop();

  return {
    fileId: '', fileName: fileName, sheetName: bestSheet.name,
    headers, colRoles, roleCol, combined,
    headerStartRow: hStart, headerEndRow: hEnd,
    rawHeaderRows, metaRows,
    dataStartRow: hEnd + 1,
    width
  };
}

/* ============================================================
   5) PFMEA 数据表解析（历史 / 当前已有）
   ============================================================ */
function parsePfmeaSheet(wb, fileName) {
  let best = null;
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: true, raw: false });
    const h = findHeaderBand(rows);
    if (h < 0) continue;
    const dataCount = rows.slice(h + 1).filter(r => (r || []).filter(v => String(v).trim()).length >= 3).length;
    if (!best || dataCount > best.dataCount) best = { name, h, rows, dataCount };
  }
  if (!best) return { rows: [], headers: [], roleCol: {}, sheetName: '', error: '未识别到 PFMEA 表头' };
  const headers = (best.rows[best.h] || []).map(v => String(v == null ? '' : v).replace(/\s*\n\s*/g, '').trim());
  const roleCol = {};
  headers.forEach((h, i) => { const r = matchRole(h); if (r && roleCol[r] === undefined) roleCol[r] = i; });
  if (roleCol.mode === undefined && roleCol.effect === undefined) {
    return { rows: [], headers, roleCol, sheetName: best.name, error: '表头中未找到“失效模式/失效后果”列' };
  }
  const out = [];
  for (let r = best.h + 1; r < best.rows.length; r++) {
    const line = best.rows[r] || [];
    const g = (role) => (roleCol[role] === undefined ? '' : String(line[roleCol[role]] == null ? '' : line[roleCol[role]]).replace(/\s+/g, ' ').trim());
    if (!line.some(v => String(v).trim())) continue;
    const opNo = g('opNo');
    const mode = g('mode');
    if (!opNo && !mode) continue;
    out.push({
      exportRow: r + 1, opNo: opNo, step: g('step'), fn: g('function'), requirement: g('requirement') || g('function'),
      mode: mode, effect: g('effect'), cause: g('cause'), prevention: g('prevention'), detection: g('detection'),
      cls: g('cls'), sev: g('sev'), occ: g('occ'), det: g('det'), ap: g('ap'), rpn: g('rpn'),
      raw: line.map(v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim()),
      loc: '工作表「' + best.name + '」第' + (r + 1) + '行'
    });
  }
  return { rows: out, headers, roleCol, sheetName: best.name };
}

/* ============================================================
   6) 统一入口
   ============================================================ */
function extOf(name) {
  const m = String(name).toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

async function parseInstructionFile(fileRec, file) {
  const res = await parseInstructionFileRaw(fileRec, file);
  /* 质量要求规范化：补齐 ID / 简短正向表述（原始名称保留在 rawName 中用于溯源） */
  if (typeof qrApplyToOps === 'function') {
    (res.ops || []).forEach(o => {
      o.quality = o.quality || [];
      try {
        /* 段落式指导票没有质量管理项目表时，先按原文要求拆条 */
        if (typeof qrEnsureQualityItems === 'function') qrEnsureQualityItems(o);
        qrApplyToOps([o]);
      } catch (e) { console.warn('质量要求规范化失败', e); }
    });
  }
  return res;
}

async function parseInstructionFileRaw(fileRec, file) {
  const ext = extOf(file.name);
  if (!SUPPORTED[ext]) {
    throw new Error('不支持的文件格式 .' + ext + '，请转换为 xlsx / docx / pdf 后重试。');
  }
  if (file.size === 0) throw new Error('文件为空（0 字节），请检查源文件。');
  if (file.size > MAX_PER_FILE) throw new Error('文件超过 25MB，请拆分后上传。');

  if (ext === 'xlsx' || ext === 'xls' || ext === 'csv') {
    const buf = await file.arrayBuffer();
    let wb;
    try { wb = XLSX.read(buf, { type: 'array', cellDates: false }); }
    catch (e) { throw new Error('Excel 文件读取失败：' + e.message + '（文件可能已损坏或加密）'); }
    let allText = '';
    let ops = [];
    /* 优先整表头模式（跨工作表） */
    for (const name of wb.SheetNames) {
      const ws = wb.Sheets[name];
      const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: true, raw: false });
      if (!rows.length) continue;
      allText += rows.map(r => (r || []).join(' ')).join('\n') + '\n';
      const got = tableToOps(rows, '工作表「' + name + '」', file.name, '');
      if (got.length) ops = ops.concat(got);
    }
    if (!ops.length) {
      for (const name of wb.SheetNames) {
        const ws = wb.Sheets[name];
        const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: true, raw: false });
        const got = kvToOps(rows, '工作表「' + name + '」', file.name, '');
        if (got.length > ops.length) ops = got;
      }
    }
    if (!ops.length) {
      const txt = allText.split('\n').filter(t => t.trim()).map((t, i) => ({ text: t, loc: '工作表全文第' + (i + 1) + '行' }));
      ops = textToOps(txt, file.name, '');
    }
    if (!hasMeaningfulOp(ops)) throw noFieldError('该 Excel 中未能匹配到“工序号/工序名称/作业内容/参数/检验要求”等表头或字段名。');
    const version = findVersion(allText);
    ops.forEach(o => { if (o.srcVersion === '未标注') o.srcVersion = version; });
    if (!ops.length) throw new Error('未能识别到工序信息：表中既没有“工序号/作业内容”表头，也没有“字段名—值”结构。请检查文件内容，或人工新增工序。');
    return { ops, version, meta: '工作表：' + wb.SheetNames.join('、') };
  }

  if (ext === 'docx') {
    if (!window.mammoth) throw new Error('docx 解析组件未加载，请刷新页面重试。');
    const buf = await file.arrayBuffer();
    let res;
    try { res = await mammoth.convertToHtml({ arrayBuffer: buf }); }
    catch (e) { throw new Error('Word 文件解析失败：' + (e.message || e) + '（若为 .doc 旧格式，请另存为 .docx）'); }
    const html = res.value || '';
    if (!html.trim()) throw new Error('Word 文件内容为空，未提取到任何文本。');
    const doc = new DOMParser().parseFromString('<div id="__root">' + html + '</div>', 'text/html');
    const root = doc.getElementById('__root');

    /* 表格 → 工序 */
    let tableOps = [];
    const tables = Array.from(root.querySelectorAll('table'));
    tables.forEach((tb, ti) => {
      const rows = Array.from(tb.querySelectorAll('tr')).map(tr =>
        Array.from(tr.querySelectorAll('th,td')).map(td => docxCellText(td)));
      const got = tableToOps(rows, '表格' + (ti + 1) + ' ', file.name, '');
      if (got.length) tableOps = tableOps.concat(got);
    });
    /* 全文 → 工序 */
    const lines = [];
    let pi = 0;
    root.querySelectorAll('p,li,h1,h2,h3,h4,td').forEach(el => {
      const t = el.textContent.replace(/\s+/g, ' ').trim();
      if (!t) return;
      pi++;
      lines.push({ text: t, loc: '第' + pi + '段' });
    });
    const textOps = textToOps(lines, file.name, '');
    let ops = tableOps.length ? tableOps : textOps;
    if (tableOps.length && textOps.length && textOps.some(o => !isUnrecognized(o.content)) && !tableOps.some(o => !isUnrecognized(o.content))) {
      ops = textOps;
    }
    const version = findVersion(root.textContent);
    ops.forEach(o => { if (o.srcVersion === '未标注') o.srcVersion = version; });
    if (!ops.length) throw new Error('未能从 Word 文件中识别到工序：未找到“工序号”标记，也未找到含工序字段的表格。');
    if (!hasMeaningfulOp(ops)) throw noFieldError('Word 中提取到文本，但未匹配到作业指导票的字段名。');
    return { ops, version, meta: '段落 ' + pi + ' 段 / 表格 ' + tables.length + ' 个' };
  }

  if (ext === 'pdf') {
    if (!window.pdfjsLib) throw new Error('PDF 解析组件未加载，请刷新页面重试。');
    const buf = await file.arrayBuffer();
    let pdf;
    try {
      pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, useSystemFonts: true }).promise;
    } catch (e) {
      throw new Error('PDF 打开失败：' + (e && e.message ? e.message : e) + '（文件可能已加密或损坏）');
    }
    /* 逐页取文本 items（含坐标），供版面分区解析使用；同时保留纯文本行作为回退方案 */
    const pages = [];
    const allLines = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const items = tc.items
        .filter(it => it && it.str != null)
        .map(it => ({ s: it.str, x: it.transform[4], y: it.transform[5], w: it.width || 0, h: it.height || 0 }));
      pages.push({ page: p, width: vp.width, height: vp.height, items });
      /* 纯文本行（回退用） */
      const rowsMap = new Map();
      items.forEach(it => {
        if (!String(it.s).trim()) return;
        const y = Math.round(it.y / 3) * 3;
        if (!rowsMap.has(y)) rowsMap.set(y, []);
        rowsMap.get(y).push({ x: it.x, s: it.s });
      });
      Array.from(rowsMap.keys()).sort((a, b) => b - a).forEach(y => {
        const text = rowsMap.get(y).sort((a, b) => a.x - b.x).map(o => o.s).join(' ').replace(/\s+/g, ' ').trim();
        if (text) allLines.push({ text, loc: '第' + p + '页' });
      });
    }

    /* 版面分区解析：页首字段 / 作业区 / 质量管理项目表 / 物料对照表 */
    const layout = (typeof parsePdfLayout === 'function') ? parsePdfLayout(pages) : null;
    const diag = layout ? layout.diag : null;
    if (diag) diag.mode = '版面分区解析';
    if (diag && diag.charCount < 20) {
      throw new Error('该 PDF 未提取到文字层（可能是扫描件/图片型 PDF，共 ' + pdf.numPages + ' 页）。请提供可复制文字的 PDF，或转存为 xlsx/docx 后上传。');
    }

    const structured = layout ? layout.op : null;
    const structuredOk = structured && (
      structured.opNo !== '未识别' || structured.steps.length || structured.quality.length || structured.paramList.length
    );

    let ops, version, meta;
    if (structuredOk) {      const op = structured;
      op.srcFile = file.name;
      op.srcVersion = findVersion(allLines.map(l => l.text).join('\n'));
      version = op.srcVersion;
      /* 版式区域未全部识别时，用通用文本切分结果补齐缺失字段（不覆盖已结构化的内容）；
         若文本中存在多道工序，则以文本切分为主、把版面结果并入对应工序，避免只保留第 1 道工序 */
      let genOps = [];
      if (!op.parseComplete) {
        try { genOps = textToOps(allLines, file.name, version); } catch (e) { genOps = []; }
      }
      if (!op.parseComplete && genOps.length > 1) {
        ops = genOps;
        const hit = ops.find(o => norm(o.opNo) === norm(op.opNo));
        if (hit) {
          OP_TEXT_FIELDS.forEach(k => {
            if (!isUnrecognized(op[k]) && isUnrecognized(hit[k])) hit[k] = op[k];
          });
          ['steps', 'paramList', 'quality', 'materials'].forEach(k => {
            if ((op[k] || []).length) hit[k] = op[k];
          });
          if (op.parseComplete) hit.parseComplete = true;
        }
        if (diag) {
          diag.mode = '版面分区解析 + 通用文本切分（本文件含多道工序的文本版式）';
          diag.reasons.push('版式：页首基本信息已按版面提取；作业内容/参数等区域未识别，已用通用文本切分补齐，共 ' + ops.length + ' 道工序');
        }
      } else {
        const donor = genOps.find(g => norm(g.opNo) === norm(op.opNo)) || (genOps.length === 1 ? genOps[0] : null);
        if (donor) {
          const filled = [];
          OP_TEXT_FIELDS.forEach(k => {
            if (isUnrecognized(op[k]) && !isUnrecognized(donor[k])) { op[k] = donor[k]; filled.push(k); }
          });
          if (op.equipment === '未识别' && !isUnrecognized(donor.equipment)) op.equipment = donor.equipment;
          if (filled.length && diag) {
            diag.mode = '版面分区解析 + 通用文本切分补齐';
            diag.reasons.push('版式：以下字段未在版式区域命中，已用通用文本切分补齐——' + filled.join('、'));
          }
        }
        ops = [op];
      }
      ops.forEach(markPdfCompleteness);
      /* 版面分区解析产出的工序对象没有 id（它不是 emptyOp 构造的），
         补上唯一 id，否则表格里 data-op 全是 undefined，
         导致「展开明细 / 确认 / 原文 / 删除」按 id 找不到工序、点击无反应。 */
      ops.forEach(o => { if (!o.id) o.id = UID('op'); });
      meta = pdf.numPages + ' 页 / ' + diag.charCount + ' 字符 / 质量管理项目 ' + op.quality.length +
        ' 项 / 物料 ' + op.materials.length + ' 行' + (ops.length > 1 ? ' / ' + ops.length + ' 道工序' : '');
      if (ops.some(o => o.parseComplete === false)) meta += '（解析结果不完整）';
    } else {
      /* 其他版式：回退到通用文本切分 */
      const txt = allLines;
      const v = findVersion(txt.map(l => l.text).join('\n'));
      const fallback = textToOps(txt, file.name, v);
      if (!fallback.length) {
        throw new Error('PDF 中提取到文字（' + (diag ? diag.charCount : 0) + ' 字符），但未识别到“工序编号/工序名称/作业步骤”等字段，也未识别到工序标记。请确认文件为作业指导票，或人工新增工序。');
      }
      if (!hasMeaningfulOp(fallback)) throw noFieldError('PDF 共 ' + (diag ? diag.charCount : 0) + ' 字符，但未匹配到字段名。');
      fallback.forEach(o => {
        o.steps = []; o.quality = []; o.materials = []; o.paramList = [];
        markPdfCompleteness(o);
      });
      if (diag) { diag.mode = '通用文本切分（未识别到本工具的版式区域）'; diag.reasons.push('版式：未识别到页首字段区/作业区/质量管理项目表，已退化为通用文本切分'); }
      ops = fallback;
      version = v;
      meta = pdf.numPages + ' 页 / ' + (diag ? diag.charCount : 0) + ' 字符';
    }
    /* 兜底：任何解析路径产出的工序都必须带唯一 id（表格按钮依赖它定位工序） */
    ops.forEach(o => {
      if (!o.id) o.id = UID('op');
      o.fileId = o.fileId || file.id || '';
    });
    return { ops, version, meta, diag };
  }

  if (ext === 'txt') {
    const text = await file.text();
    if (!text.trim()) throw new Error('文本文件为空。');
    const lines = text.split(/\r?\n/).map((t, i) => ({ text: t.trim(), loc: '第' + (i + 1) + '行' })).filter(l => l.text);
    const version = findVersion(text);
    const ops = textToOps(lines, file.name, version);
    if (!ops.length) throw new Error('未在文本中识别到工序标记。');
    if (!hasMeaningfulOp(ops)) throw noFieldError();
    return { ops, version, meta: lines.length + ' 行' };
  }

  throw new Error('不支持的文件格式：.' + ext);
}
