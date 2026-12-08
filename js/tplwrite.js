/* ============================================================
   tplwrite.js — 以用户上传的 PFMEA 模板为母版导出（OOXML 单元格级写入）
   ------------------------------------------------------------
   原则：
   1) 打开模板 xlsx 的 zip 副本，只改工作表 sheetData / dimension /
      必要的合并区与打印区域；其余部件（样式、主题、图片、页眉页脚、
      其他工作表、共享字符串 …）按原字节保留；
   2) 不重建工作簿、不重设列宽行高、不改字体底色边框；
   3) 写入前给出字段映射，写入后做“模板保真检查”（逐部件比对）。
   ============================================================ */

const TW = { name: '', buf: null, last: null };

function twHasTemplate() { return !!(TW.buf && twIsXlsx()); }
function twIsXlsx() { return /\.xlsx$/i.test(TW.name || ''); }
function twSetTemplate(name, buf) { TW.name = name || ''; TW.buf = buf || null; }
function twClearTemplate() { TW.name = ''; TW.buf = null; }

/* ---------- 基础工具 ---------- */
function twEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function twUnesc(s) {
  return String(s == null ? '' : s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}
function twColToIdx(letters) {
  let n = 0;
  const s = String(letters || '').toUpperCase();
  for (let i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
  return n - 1;
}
function twIdxToCol(idx) {
  let n = idx + 1, s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
function twRef(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(String(ref || '').toUpperCase());
  return m ? { col: m[1], row: Number(m[2]) } : null;
}

/* ---------- zip 内部结构 ---------- */
async function twSheetPath(zip, sheetName) {
  const wbFile = zip.file('xl/workbook.xml');
  const relFile = zip.file('xl/_rels/workbook.xml.rels');
  if (!wbFile || !relFile) throw new Error('模板不是有效的 xlsx（缺少 workbook.xml）');
  const wbXml = await wbFile.async('string');
  const relXml = await relFile.async('string');
  const sheets = [];
  const reSheet = /<sheet\b[^>]*\/>/g;
  let m;
  while ((m = reSheet.exec(wbXml)) !== null) {
    const tag = m[0];
    const name = twUnesc((/name="([^"]*)"/.exec(tag) || [])[1] || '');
    const rid = (/r:id="([^"]*)"/.exec(tag) || [])[1] || '';
    const sheetId = (/sheetId="([^"]*)"/.exec(tag) || [])[1] || '';
    sheets.push({ name: name, rid: rid, sheetId: sheetId });
  }
  const rels = {};
  const reRel = /<Relationship\b[^>]*\/>/g;
  while ((m = reRel.exec(relXml)) !== null) {
    const tag = m[0];
    const id = (/Id="([^"]*)"/.exec(tag) || [])[1];
    const target = (/Target="([^"]*)"/.exec(tag) || [])[1] || '';
    rels[id] = target;
  }
  const hit = sheets.find(s => s.name === sheetName) || sheets[0];
  if (!hit) throw new Error('模板中没有工作表');
  let target = rels[hit.rid] || ('worksheets/sheet1.xml');
  target = target.replace(/^\/?xl\//, '').replace(/^\//, '');
  return { path: 'xl/' + target, sheetName: hit.name, sheets: sheets, shared: zip.file('xl/sharedStrings.xml') ? true : false };
}

async function twShared(zip) {
  const f = zip.file('xl/sharedStrings.xml');
  if (!f) return [];
  const xml = await f.async('string');
  return (xml.match(/<si>[\s\S]*?<\/si>/g) || []).map(si =>
    (si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map(t => twUnesc(t.replace(/<[^>]+>/g, ''))).join(''));
}

function twCellText(cellXml, shared) {
  if (!cellXml) return '';
  const t = (/<c\b[^>]*\bt="([^"]*)"/.exec(cellXml) || [])[1] || '';
  if (t === 's') {
    const v = (/<v>(\d+)<\/v>/.exec(cellXml) || [])[1];
    return shared[Number(v)] || '';
  }
  if (t === 'inlineStr') {
    return (cellXml.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map(x => twUnesc(x.replace(/<[^>]+>/g, ''))).join('');
  }
  const v = (/<v>([\s\S]*?)<\/v>/.exec(cellXml) || [])[1];
  return v == null ? '' : twUnesc(v);
}

/* 拆出 sheetData 前后部分与行列表 */
function twSplit(xml) {
  const open = xml.match(/<sheetData\s*\/>|<sheetData(\s[^>]*)?>/);
  if (!open) throw new Error('工作表缺少 sheetData');
  const start = open.index + open[0].length;
  const end = xml.indexOf('</sheetData>');
  if (end < 0) throw new Error('工作表 sheetData 结构异常');
  return { before: xml.slice(0, start), inner: xml.slice(start, end), after: xml.slice(end) };
}

function twRows(inner) {
  const out = [];
  const re = /<row\b([^>]*?)(\/>|>([\s\S]*?)<\/row>)/g;
  let m;
  while ((m = re.exec(inner)) !== null) {
    const attrs = m[1];
    const r = Number((/r="(\d+)"/.exec(attrs) || [])[1] || 0);
    out.push({ r: r, attrs: attrs, xml: m[0], selfClose: m[2] === '/>' });
  }
  return out;
}

function twCells(rowXml) {
  const out = [];
  const re = /<c\b([^>]*?)(\/>|>([\s\S]*?)<\/c>)/g;
  let m;
  while ((m = re.exec(rowXml)) !== null) {
    const attrs = m[1];
    const ref = (/r="([A-Z]+\d+)"/.exec(attrs) || [])[1];
    out.push({ ref: ref, col: (twRef(ref) || {}).col || '', s: (/ s="(\d+)"/.exec(attrs) || [])[1], xml: m[0], attrs: attrs });
  }
  return out;
}

/* ---------- 样式：追加 2 个数据行样式（不改变原有索引） ---------- */
async function twEnsureDataStyles(zip) {
  const f = zip.file('xl/styles.xml');
  if (!f) return { left: '', center: '', added: 0 };
  let xml = await f.async('string');
  const m = /<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/.exec(xml);
  if (!m) return { left: '', center: '', added: 0 };
  const count = Number(m[1]);
  const xfList = m[2].match(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g) || [];
  /* 找一个带边框的样式作为基础（borderId != 0） */
  let borderId = '0';
  for (const xf of xfList) {
    const b = (/borderId="(\d+)"/.exec(xf) || [])[1];
    if (b && b !== '0') { borderId = b; break; }
  }
  const mk = (align) => '<xf numFmtId="0" fontId="0" fillId="0" borderId="' + borderId +
    '" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="' + align +
    '" vertical="center" wrapText="1"/></xf>';
  const left = String(count), center = String(count + 1);
  const add = mk('left') + mk('center');
  xml = xml.replace(m[0], '<cellXfs count="' + (count + 2) + '">' + m[2] + add + '</cellXfs>');
  zip.file('xl/styles.xml', xml);
  return { left: left, center: center, added: 2, borderId: borderId };
}

/* ---------- 单元格 XML ---------- */
function twCellXml(col, row, style, value, numeric) {
  const ref = col + row;
  const sAttr = style !== '' && style != null ? ' s="' + style + '"' : '';
  if (value == null || value === '') return '<c r="' + ref + '"' + sAttr + '/>';
  if (numeric && /^-?\d+(\.\d+)?$/.test(String(value))) {
    return '<c r="' + ref + '"' + sAttr + '><v>' + String(value) + '</v></c>';
  }
  return '<c r="' + ref + '"' + sAttr + ' t="inlineStr"><is><t xml:space="preserve">' + twEsc(value) + '</t></is></c>';
}

/* ---------- 字段映射 ---------- */
const TW_FIELDS = [
  { key: 'seq', label: '序号' },
  { key: 'opNo', label: '工序编号' },
  { key: 'step', label: '工序名称' },
  { key: 'function', label: '过程功能要求/质量管理项目' },
  { key: 'mode', label: '潜在失效模式' },
  { key: 'effect', label: '潜在失效后果' },
  { key: 'sev', label: '严重度 S' },
  { key: 'cls', label: '失效分类' },
  { key: 'cause', label: '潜在失效起因/机理' },
  { key: 'occ', label: '频度 O' },
  { key: 'prevention', label: '现行预防过程控制' },
  { key: 'detection', label: '现行探测过程控制' },
  { key: 'det', label: '探测度 D' },
  { key: 'rpn', label: '风险顺序数 RPN' },
  { key: 'suggestion', label: '建议措施' },
  { key: 'owner', label: '责任和目标完成日期' },
  { key: 'action', label: '措施结果' }
];

/* 返回 [{key,label,role,tplHeader,sheet,colLetter,colIdx,status}] */
function twFieldMap() {
  const tpl = tplInfo();
  if (!tpl) return [];
  const rows = [{
    key: 'seq', label: '序号', role: 'seq', idx: tpl.roleCol.seq
  }];
  TW_FIELDS.filter(f => f.key !== 'seq').forEach(f => {
    let idx = tpl.roleCol[f.key];
    if (f.key === 'function' && idx === undefined && reqInCombined(tpl)) idx = tpl.combined.function;
    rows.push({ key: f.key, label: f.label, role: f.key, idx: idx });
  });
  return rows.map(r => {
    const mapped = r.idx !== undefined && r.idx !== null && r.idx >= 0;
    return {
      key: r.key, label: r.label,
      tplHeader: mapped ? (tpl.headers[r.idx] || '') : '',
      sheet: tpl.sheetName,
      colIdx: mapped ? r.idx : -1,
      colLetter: mapped ? twIdxToCol(r.idx) : '',
      status: mapped ? 'mapped' : 'unmapped'
    };
  });
}

/* ---------- 导出主流程 ---------- */
async function twExportDraft(opts) {
  opts = opts || {};
  const tpl = tplInfo();
  if (!tpl) throw new Error('未上传 PFMEA 模板');
  if (!TW.buf) throw new Error('模板原始文件不在内存中（页面刷新后需重新上传模板）。为保证格式保真，本功能必须基于您上传的原始模板文件写入。');
  if (!twIsXlsx()) throw new Error('模板为 .' + (TW.name.split('.').pop() || '') + ' 旧格式，无法在保留格式的前提下写入。请在 Excel/WPS 中“另存为 .xlsx”后重新上传模板。');
  const rows = State.task.rows || [];
  if (!rows.length) throw new Error('尚未生成 PFMEA 初稿，无可写入内容');
  if (typeof JSZip === 'undefined') throw new Error('缺少 zip 组件（libs/jszip.min.js 未加载），无法按模板写入');

  const warnings = [];
  const zip = await JSZip.loadAsync(TW.buf);
  const orig = await JSZip.loadAsync(TW.buf);   /* 用于保真比对 */
  const sp = await twSheetPath(zip, tpl.sheetName);
  const shared = await twShared(zip);
  const sheetXml = await zip.file(sp.path).async('string');
  const parts = twSplit(sheetXml);
  const rowList = twRows(parts.inner);

  const startRow = Number(tpl.headerEndRow) + 2;   /* 1-based 数据首行 */
  const maxColIdx = Math.max(tpl.width || 0, tpl.headers.length) - 1;

  /* 尾部区域（审批/说明栏）识别：数据区之后，含签字类关键词的首行 */
  let tailStart = Infinity;
  const sigRe = /(编制|审核|批准|会签|审定|标准化|日期[:：]|说明[:：]|注[:：])/;
  rowList.filter(r => r.r > startRow).sort((a, b) => a.r - b.r).forEach(r => {
    if (tailStart !== Infinity) return;
    if (r.r >= startRow + rows.length && sigRe.test(twRowText(r.xml, shared))) tailStart = r.r;
  });
  /* 已有空白数据行（数据区内已存在但无文本的行） */
  const blankData = rowList.filter(r => r.r >= startRow && r.r < tailStart && !twRowText(r.xml, shared).trim())
    .sort((a, b) => a.r - b.r);

  const lastNeed = startRow + rows.length - 1;
  const shift = lastNeed >= tailStart ? (lastNeed - tailStart + 1) : 0;

  /* 样式：追加数据行样式 */
  const st = await twEnsureDataStyles(zip);
  const styleOf = role => (['seq', 'opNo', 'sev', 'occ', 'det', 'rpn', 'cls'].includes(role) ? st.center : st.left);

  /* 目标行 → 单元格 */
  const map = twFieldMap();
  const targets = rows.map((row, i) => {
    const rowIdx = startRow + i;
    const existing = blankData[i] || null;
    const existCells = existing ? twCells(existing.xml) : [];
    const cells = [];
    map.forEach(f => {
      if (f.status !== 'mapped') return;
      let val = '';
      if (f.key === 'seq') val = String(i + 1);
      else {
        const col = { idx: f.colIdx, role: f.key, label: f.tplHeader };
        try { val = cellValue(row, col) || ''; } catch (e) { val = ''; }
      }
      /* S/O/D/AP/RPN 未经人工填写一律留空 */
      if (['sev', 'occ', 'det', 'rpn'].includes(f.key)) {
        const manual = (row.values && row.values[f.colIdx]) || '';
        val = manual;   /* 模板里已人工填过则保留，否则为空 */
      }
      const ec = existCells.find(c => c.col === f.colLetter);
      const style = (ec && ec.s) ? ec.s : styleOf(f.key);
      cells.push({ col: f.colLetter, role: f.key, value: val, style: style, numeric: f.key === 'seq' });
    });
    return { rowIdx: rowIdx, cells: cells, existing: existing };
  });

  /* 重建 sheetData */
  let inner = '';
  const byRow = new Map();
  rowList.forEach(r => byRow.set(r.r, r));
  /* 先做尾部下移 */
  if (shift > 0) {
    rowList.forEach(r => {
      if (r.r >= tailStart) {
        const nr = r.r + shift;
        byRow.delete(r.r);
        byRow.set(nr, { r: nr, attrs: r.attrs, xml: twShiftRow(r.xml, nr, shift), selfClose: r.selfClose });
        rowList[rowList.indexOf(r)] = byRow.get(nr);
      }
    });
  }
  /* 写入目标行 */
  targets.forEach(t => {
    const old = byRow.get(t.rowIdx);
    const xml = twBuildRow(t.rowIdx, t.cells, old ? old.attrs : '', maxColIdx);
    byRow.set(t.rowIdx, { r: t.rowIdx, xml: xml, attrs: '' });
  });
  const sorted = Array.from(byRow.values()).sort((a, b) => a.r - b.r);
  inner = sorted.map(r => r.xml).join('');

  /* dimension */
  const lastRow = Math.max(lastNeed, ...rowList.map(r => r.r).filter(n => isFinite(n)), 1);
  let outXml = parts.before + inner + parts.after;
  outXml = outXml.replace(/<dimension ref="[^"]*"\/>/, '<dimension ref="A1:' + twIdxToCol(maxColIdx) + lastRow + '"/>');

  /* 合并单元格：把跨尾部区域的合并区下移/延伸 */
  if (shift > 0) {
    outXml = outXml.replace(/<mergeCells count="(\d+)">([\s\S]*?)<\/mergeCells>/, (all, cnt, body) => {
      const list = body.match(/<mergeCell ref="[^"]*"\/>/g) || [];
      const out = list.map(mc => {
        const ref = (/ref="([^"]*)"/.exec(mc) || [])[1] || '';
        const [a, b] = ref.split(':');
        const pa = twRef(a), pb = twRef(b || a);
        if (!pa || !pb) return mc;
        const shiftIt = (p) => {
          if (p.row >= tailStart) return { col: p.col, row: p.row + shift };
          if (p.row < tailStart && pb.row >= tailStart) return { col: p.col, row: p.row }; /* 起点在上方，保持不变 */
          return p;
        };
        const na = shiftIt(pa), nb = shiftIt(pb);
        if (na.row === pa.row && nb.row === pb.row) return mc;
        return '<mergeCell ref="' + na.col + na.row + ':' + nb.col + nb.row + '"/>';
      });
      return '<mergeCells count="' + out.length + '">' + out.join('') + '</mergeCells>';
    });
    if (/<mergeCell ref="[^"]*"/.test(outXml)) {
      const cross = (outXml.match(/<mergeCell ref="([^"]*)"/g) || []).some(x => {
        const ref = (/ref="([^"]*)"/.exec(x) || [])[1] || '';
        const [a, b] = ref.split(':');
        const pa = twRef(a), pb = twRef(b || a);
        return pa && pb && pa.row < tailStart && pb.row >= tailStart + shift;
      });
      if (cross) warnings.push('模板中存在跨数据区与底部区域的合并单元格，已按行移动同步，但建议打开文件核对一次');
    }
    warnings.push('模板底部区域（审批/说明栏）整体下移 ' + shift + ' 行，以容纳 ' + rows.length + ' 行数据');
  }
  zip.file(sp.path, outXml);

  /* 打印区域扩展（否则打印时新数据不会被包含） */
  let printAreaChanged = false;
  const wbFile = zip.file('xl/workbook.xml');
  if (wbFile) {
    let wbXml = await wbFile.async('string');
    const rePA = /(<definedName name="_xlnm\.Print_Area"[^>]*>)([\s\S]*?)(<\/definedName>)/;
    const mm = rePA.exec(wbXml);
    if (mm) {
      const inner0 = mm[2];
      const mmRef = /(.*!)(\$?[A-Z]+\$?)(\d+):(\$?[A-Z]+\$?)(\d+)$/.exec(inner0.trim());
      if (mmRef) {
        const newEnd = Math.max(Number(mmRef[5]), lastRow);
        const replaced = mmRef[1] + mmRef[2] + mmRef[3] + ':' + mmRef[4] + newEnd;
        if (replaced !== inner0.trim()) {
          /* 必须用函数式替换：范围串里含 $ 符号，字符串替换会被当成占位符 */
          wbXml = wbXml.replace(rePA, function () { return mm[1] + replaced + mm[3]; });
          zip.file('xl/workbook.xml', wbXml);
          printAreaChanged = true;
          warnings.push('打印区域由 ' + inner0.trim() + ' 扩展为 ' + replaced + '（否则新增数据行不会被打印）');
        }
      }
    }
  }

  /* 出包前做合法性校验：避免产出损坏文件 */
  twAssertXml(outXml, '工作表 XML');
  if (zip.file('xl/workbook.xml')) twAssertXml(await zip.file('xl/workbook.xml').async('string'), '工作簿 XML');
  if (zip.file('xl/styles.xml')) twAssertXml(await zip.file('xl/styles.xml').async('string'), '样式 XML');

  /* 生成文件 */
  const buf = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
  const baseName = (TW.name || tpl.fileName || 'PFMEA模板').replace(/\.xlsx$/i, '');
  const fname = baseName + '_AI辅助初稿_' + fileStamp().slice(0, 8) + '.xlsx';
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });

  /* 保真检查 */
  const report = await twVerify(orig, zip, {
    sheetPath: sp.path, sheetName: sp.sheetName, startRow: startRow, lastRow: lastRow,
    rowCount: rows.length, shift: shift, tailStart: tailStart, printAreaChanged: printAreaChanged,
    maxColIdx: maxColIdx, targets: targets, map: map, styleAdded: st.added
  });

  const res = {
    ok: true, fname: fname, blob: blob, buf: buf,
    report: report, warnings: warnings,
    rowsWritten: rows.length, colsWritten: map.filter(m => m.status === 'mapped').length,
    sheetName: sp.sheetName, startRow: startRow, lastRow: lastRow, at: nowStr()
  };
  TW.last = res;
  return res;
}

/* XML 合法性校验（DOMParser），失败即中止，绝不产出损坏文件 */
function twAssertXml(xml, label) {
  if (typeof DOMParser === 'undefined') return;
  let doc;
  try { doc = new DOMParser().parseFromString(xml, 'application/xml'); }
  catch (e) { throw new Error('内部错误：' + label + ' 解析失败，已中止导出'); }
  if (doc.getElementsByTagName('parsererror').length) {
    throw new Error('内部错误：' + label + ' 结构不合法（写入过程出错），已中止导出，未生成文件');
  }
}

function twRowText(rowXml, shared) {
  const cells = twCells(rowXml);
  return cells.map(c => twCellText(c.xml, shared)).join(' ').trim();
}

/* 行整体下移：row r 与所有单元格引用 */
function twShiftRow(rowXml, newR, shift) {
  return rowXml
    .replace(/<row\b([^>]*?)\br="\d+"/, (m, a) => '<row' + a + 'r="' + newR + '"')
    .replace(/<c\b([^>]*?)\br="([A-Z]+)(\d+)"/g, (m, a, col, r) => '<c' + a + 'r="' + col + (Number(r) + shift) + '"');
}

/* 用给定单元格重建一行；保留原行高/样式属性（若有） */
function twBuildRow(r, cells, oldAttrs, maxColIdx) {
  const keepHt = oldAttrs && / ht="[^"]*"/.test(oldAttrs) ? (oldAttrs.match(/ ht="[^"]*"/)[0]) : '';
  const keepCH = keepHt && /customHeight="1"/.test(oldAttrs) ? ' customHeight="1"' : '';
  const cellsXml = cells
    .filter(c => c.col)
    .sort((a, b) => twColToIdx(a.col) - twColToIdx(b.col))
    .map(c => twCellXml(c.col, r, c.style, c.value, c.numeric))
    .join('');
  return '<row r="' + r + '"' + keepHt + keepCH + ' spans="1:' + (maxColIdx + 1) + '">' + cellsXml + '</row>';
}

/* ---------- 模板保真检查（原模板 vs 导出文件） ---------- */
async function twVerify(origZip, outZip, ctx) {
  const rep = [];
  const add = (label, ok, note) => rep.push({ label: label, ok: !!ok, note: note || '' });

  const MODIFIED = [ctx.sheetPath, 'xl/workbook.xml', 'xl/styles.xml'];
  const origNames = Object.keys(origZip.files).filter(n => !origZip.files[n].dir);
  const outNames = Object.keys(outZip.files).filter(n => !outZip.files[n].dir);

  /* 1. 工作表名称与数量：读 workbook.xml 比对 */
  const readSheets = async (z) => {
    const f = z.file('xl/workbook.xml');
    if (!f) return [];
    const x = await f.async('string');
    return (x.match(/<sheet\b[^>]*\/>/g) || []).map(t => ({
      name: twUnesc((/name="([^"]*)"/.exec(t) || [])[1] || ''),
      state: (/state="([^"]*)"/.exec(t) || [])[1] || 'visible',
      id: (/sheetId="([^"]*)"/.exec(t) || [])[1] || ''
    }));
  };
  const so = await readSheets(origZip), sn = await readSheets(outZip);
  const sameSheets = so.length === sn.length && so.every((s, i) => s.name === sn[i].name && s.state === sn[i].state && s.id === sn[i].id);
  add('工作表名称 / 数量 / 顺序 / 可见状态', sameSheets, sameSheets ? so.map(s => s.name).join('、') : '不一致：' + so.map(s => s.name) + ' → ' + sn.map(s => s.name));

  /* 2. 除被修改部件外，其余部件逐字节一致 */
  const sameNames = origNames.length === outNames.length && origNames.every(n => outNames.indexOf(n) >= 0);
  add('包内部件清单（图片/主题/共享字符串/其他工作表等）', sameNames,
    sameNames ? '共 ' + origNames.length + ' 个部件，全部保留' : '部件清单发生差异');

  const diffs = [];
  for (const n of origNames) {
    if (MODIFIED.includes(n)) continue;
    const a = await origZip.file(n).async('uint8array');
    const b = outZip.file(n) ? await outZip.file(n).async('uint8array') : null;
    if (!b || a.length !== b.length) { diffs.push(n); continue; }
    let same = true;
    for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) { same = false; break; } }
    if (!same) diffs.push(n);
  }
  add('非目标部件字节级一致', diffs.length === 0, diffs.length ? '有 ' + diffs.length + ' 个部件被改动：' + diffs.slice(0, 4).join('、') : '未改动任何样式/主题/图片/其他工作表部件');

  /* 3. 工作表内与写入无关的结构分区逐个比较 */
  const ox = await origZip.file(ctx.sheetPath).async('string');
  const nx = await outZip.file(ctx.sheetPath).async('string');
  const sectionOf = (xml, tag) => {
    const m = new RegExp('<' + tag + '\\b[^>]*?(?:/>|>[\\s\\S]*?</' + tag + '>)').exec(xml);
    return m ? m[0] : '';
  };
  const sections = [
    ['cols', '列宽（cols）'],
    ['sheetFormatPr', '默认行高/列宽（sheetFormatPr）'],
    ['pageMargins', '页边距（pageMargins）'],
    ['pageSetup', '纸张方向/缩放（pageSetup）'],
    ['printOptions', '打印选项（printOptions）'],
    ['headerFooter', '页眉页脚（headerFooter）'],
    ['sheetViews', '视图/冻结窗格（sheetViews）'],
    ['dataValidations', '数据有效性（dataValidations）'],
    ['conditionalFormatting', '条件格式（conditionalFormatting）'],
    ['drawing', '图片/图形锚点（drawing）'],
    ['sheetPr', '页面设置属性（sheetPr）']
  ];
  sections.forEach(([tag, label]) => {
    const a = sectionOf(ox, tag), b = sectionOf(nx, tag);
    if (!a && !b) { add(label, true, '模板未使用该设置'); return; }
    add(label, a === b, a === b ? '与模板完全一致' : '存在差异');
  });

  /* 4. 合并单元格 */
  const mergesOf = (xml) => (xml.match(/<mergeCell ref="[^"]*"\/>/g) || []).map(x => (/ref="([^"]*)"/.exec(x) || [])[1]);
  const mo = mergesOf(ox), mn = mergesOf(nx);
  if (ctx.shift > 0) {
    const expect = mo.map(ref => {
      const [a, b] = ref.split(':');
      const pa = twRef(a), pb = twRef(b || a);
      const sh = p => (p.row >= ctx.tailStart ? p.row + ctx.shift : p.row);
      return pa.col + sh(pa) + ':' + pb.col + sh(pb);
    });
    const same = expect.length === mn.length && expect.every(r => r && mn.indexOf(r) >= 0);
    add('合并单元格', same, same ? '模板 ' + mo.length + ' 处全部保留（随尾部区域同步下移 ' + ctx.shift + ' 行）' : '合并区域与预期不一致');
  } else {
    const same = mo.length === mn.length && mo.every(r => r && mn.indexOf(r) >= 0);
    add('合并单元格', same, same ? '模板 ' + mo.length + ' 处合并区域全部保留，未被改动' : '合并区域被改动：' + mo.length + ' → ' + mn.length);
  }

  /* 5. 非数据区行高 */
  const heights = (xml) => {
    const map = {};
    twRows(twSplit(xml).inner).forEach(r => {
      const h = (/ ht="([^"]*)"/.exec(r.attrs) || [])[1];
      if (h) map[r.r] = h;
    });
    return map;
  };
  const ho = heights(ox), hn = heights(nx);
  let hDiff = 0, hChecked = 0;
  Object.keys(ho).forEach(r => {
    const n = Number(r);
    if (n >= ctx.startRow && n <= ctx.lastRow) return;      /* 数据区由 Excel 自适应 */
    const target = n >= ctx.tailStart && ctx.shift > 0 ? n + ctx.shift : n;
    hChecked++;
    if (ho[r] !== hn[target]) hDiff++;
  });
  add('非数据区行高', hDiff === 0, hDiff === 0 ? '检查 ' + hChecked + ' 行，全部与模板一致（数据行不设固定行高，由 Excel 自动换行）' : hDiff + ' 行行高与模板不一致');

  /* 6. 数据写入正确性（防错列） */
  const written = twRows(twSplit(nx).inner);
  const rowAt = r => written.find(x => x.r === r);
  let wrong = [], empty = 0;
  const sharedN = await twShared(outZip);
  (ctx.targets || []).forEach(t => {
    const rw = rowAt(t.rowIdx);
    if (!rw) { wrong.push('第 ' + t.rowIdx + ' 行缺失'); return; }
    const cells = twCells(rw.xml);
    t.cells.forEach(c => {
      const cell = cells.find(x => x.col === c.col);
      const got = cell ? twCellText(cell.xml, sharedN) : '';
      const want = c.value == null ? '' : String(c.value);
      if (want === '') { if (got !== '') wrong.push(c.col + t.rowIdx + ' 应为空'); return; }
      if (got !== want) { empty++; wrong.push(c.col + t.rowIdx + ' 写入不符'); }
    });
  });
  add('数据写入字段位置（按列字母逐格回读）', wrong.length === 0,
    wrong.length === 0 ? ctx.rowCount + ' 行 × ' + ctx.map.filter(m => m.status === 'mapped').length + ' 个映射列逐格回读一致' : wrong.slice(0, 5).join('；'));

  /* 7. 样式索引未被重排 */
  const ox2 = await origZip.file('xl/styles.xml').async('string');
  const nx2 = await outZip.file('xl/styles.xml').async('string');
  const xfBody = x => { const m = /<cellXfs count="\d+">([\s\S]*?)<\/cellXfs>/.exec(x); return m ? m[1] : ''; };
  const bodyO = xfBody(ox2), bodyN = xfBody(nx2);
  add('单元格样式索引（字体/边框/填充/对齐引用）', bodyN.indexOf(bodyO) === 0,
    bodyN.indexOf(bodyO) === 0 ? '原有样式表原样保留，仅在末尾追加 ' + ctx.styleAdded + ' 个数据行样式' : '样式表结构被改动');

  /* 8. 冻结窗格 */
  const paneOf = x => { const m = /<pane\b[^>]*\/>/.exec(x); return m ? m[0] : ''; };
  const po = paneOf(ox), pn = paneOf(nx);
  add('冻结窗格', po === pn, po === pn ? (po ? '保持：' + po.replace(/[<>/]/g, '').slice(0, 60) : '模板未设置冻结') : '冻结窗格被改动');

  /* 9. 打印区域 */
  const pa = (x) => { const m = /<definedName name="_xlnm\.Print_Area"[^>]*>([\s\S]*?)<\/definedName>/.exec(x); return m ? m[1] : ''; };
  const wbo = await origZip.file('xl/workbook.xml').async('string');
  const wbn = await outZip.file('xl/workbook.xml').async('string');
  const pao = pa(wbo), pan = pa(wbn);
  add('打印区域', !ctx.printAreaChanged ? pao === pan : true,
    !ctx.printAreaChanged ? (pao ? '保持：' + pao : '模板未设置打印区域')
      : '由 ' + pao + ' 扩展至包含 ' + ctx.lastRow + ' 行（为保证新增数据可打印，属必要修改）');

  /* 10. 页面人工修改一致性（抽查行文字） */
  const pageRows = (State.task.rows || []);
  let textDiff = 0;
  pageRows.forEach((row, i) => {
    const t = ctx.targets[i];
    if (!t) return;
    const rw = rowAt(t.rowIdx);
    if (!rw) return;
    const cells = twCells(rw.xml);
    /* 失效模式列必须与页面一致 */
    const modeF = ctx.map.find(m => m.key === 'mode');
    if (modeF && modeF.status === 'mapped') {
      const c = cells.find(x => x.col === modeF.colLetter);
      const got = c ? twCellText(c.xml, sharedN) : '';
      if (got !== (row.values[modeF.colIdx] || '')) textDiff++;
    }
  });
  add('页面人工编辑内容与导出结果一致', textDiff === 0,
    textDiff === 0 ? '抽查' + pageRows.length + ' 行的“潜在失效模式”列，与页面当前值完全一致' : textDiff + ' 行与页面不一致');

  return rep;
}

/* 下载 */
function twDownload(res) {
  if (!res || !res.blob) return false;
  const url = URL.createObjectURL(res.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = res.fname;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return true;
}
