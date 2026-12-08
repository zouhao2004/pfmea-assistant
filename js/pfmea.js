/* ============================================================
   pfmea.js — PFMEA 初稿生成（模板字段对齐 + 来源标注）
   原则：
   1) 只做“原文提取”的骨架行：一个工序 × 一条质量要求 = 一个分析单元；
   2) 潜在失效模式 / 失效后果 / 失效起因一律不在此生成——
      必须由 llm.js 调用企业大模型实时分析后写回（aiApplyToUnit）；
   3) 任何无依据内容一律写“待工程师确认”，不编造参数与标准。
   ============================================================ */

/* ---- 模板列解析 ---- */
function tplInfo() { return State.task.template; }

/* 模板只有“过程功能/要求”合并列、没有独立要求列时，要求内容并入该列 */
function reqInCombined(tpl) {
  return !!tpl && tpl.roleCol.requirement === undefined && !!tpl.combined && tpl.combined.function !== undefined;
}

function resolveColumns(mode) {
  const tpl = tplInfo();
  if (!tpl) return [];
  const cols = [];
  if (mode === 'all') {
    tpl.headers.forEach((h, i) => {
      cols.push({ idx: i, label: h || ('列' + (i + 1)), role: tpl.colRoles[i] || '' });
    });
    return cols;
  }
  /* 仅核心字段：按核心顺序取模板中对应列；S 严重度为“AI建议+人工确认”必备列，一并显示 */
  const seen = new Set();
  CORE_ROLES.concat(['sev']).forEach(role => {
    let idx = tpl.roleCol[role];
    if (role === 'requirement' && idx === undefined && reqInCombined(tpl)) idx = tpl.combined.function;
    if (idx !== undefined && tpl.headers[idx]) {
      if (seen.has(idx)) return;
      seen.add(idx);
      cols.push({ idx: idx, label: tpl.headers[idx], role: role, combinedReq: role === 'function' && tpl.combined && tpl.combined.function === idx });
    } else {
      cols.push({ idx: -1, role: role, virtual: true, label: ROLE_LABEL[role] + '（模板缺列）' });
    }
  });
  return cols;
}

function missingCoreRoles() {
  const tpl = tplInfo();
  if (!tpl) return CORE_ROLES.slice();
  return CORE_ROLES.filter(r => {
    if (r === 'requirement' && reqInCombined(tpl)) return false;
    return tpl.roleCol[r] === undefined;
  });
}

/* ---- 单元格读写（含合并“功能/要求”列） ---- */
function cellValue(row, col) {
  if (!col) return '';
  if (col.virtual) return (row.virtual && row.virtual[col.role]) || '';
  const v = row.values[col.idx];
  const tpl = tplInfo();
  if (tpl && tpl.combined && tpl.combined.function === col.idx && col.role === 'function' && reqInCombined(tpl)) {
    /* “过程功能要求/质量管理项目”合并列：只放简短质量要求，
       参数、频度、测定具与原文依据在行展开详情与附件中，避免主字段过长 */
    const req = (row.virtual && row.virtual.requirement) || '';
    return req || (v == null ? '' : v);
  }
  return v == null ? '' : v;
}

function setCellValue(row, col, val) {
  if (!col) return;
  if (col.virtual) {
    row.virtual = row.virtual || {};
    row.virtual[col.role] = val;
    if (col.role === 'opNo') row.opNo = val;
    return;
  }
  row.values[col.idx] = val;
  const tpl = tplInfo();
  if (tpl && tpl.colRoles[col.idx] === 'opNo') row.opNo = val;
  if (tpl && tpl.combined && tpl.combined.function === col.idx && reqInCombined(tpl)) {
    if (row.virtual) delete row.virtual.requirement;
  }
}

function setRole(row, role, val) {
  const tpl = tplInfo();
  if (!val) return;
  if (role === 'requirement' && reqInCombined(tpl)) {
    row.virtual = row.virtual || {};
    row.virtual.requirement = val;
    return;
  }
  const idx = tpl ? tpl.roleCol[role] : undefined;
  if (idx === undefined) {
    row.virtual = row.virtual || {};
    row.virtual[role] = val;
    return;
  }
  row.values[idx] = val;
  if (role === 'opNo') row.opNo = val;
}

function roleText(row, role) {
  const tpl = tplInfo();
  if (role === 'requirement' && reqInCombined(tpl)) {
    return (row.virtual && row.virtual.requirement) || '';
  }
  const idx = tpl ? tpl.roleCol[role] : undefined;
  if (idx !== undefined) return row.values[idx] || '';
  return (row.virtual && row.virtual[role]) || '';
}

/* ============================================================
   质量要求单元（工序 + 单条质量要求）
   ============================================================ */

/* 有效的质量管理项目（过滤空占位行） */
function pfQualityItems(op) {
  return (op.quality || []).filter(q =>
    q && q.name && !(/^（新增项目）$/.test(q.name) && !String(q.spec || '').trim()));
}

/* 从原文中提取一个可独立保存的参数（仅取原文已有的数值串，不做推断） */
function pfParamFromText(text) {
  const t = String(text == null ? '' : text);
  const m1 = t.match(/[-+]?\d+(?:\.\d+)?\s*(?:±|\+|-)\s*\d+(?:\.\d+)?\s*(?:mm|MPa|N·m|N|°|℃|ml|mL|L|g|kg|s|min|V|A|%)?/);
  if (m1) return m1[0].replace(/\s+/g, '');
  const m2 = t.match(/[-+]?\d+(?:\.\d+)?\s*(?:mm|MPa|N·m|°|℃|ml|mL|L|g|kg|s|min|V|A|%)/);
  return m2 ? m2[0].replace(/\s+/g, '') : '';
}

/* 工序没有质量管理项目表时，用工序本身生成一个合成单元（保证工序不丢）。
   主字段只保留短句；原始产品要求全文与其中的参数分别单独保存，供展开详情追溯。 */
function pfSyntheticQuality(op) {
  const rawReq = isUnrecognized(op.requirement) ? '' : String(op.requirement || '');
  return {
    id: 'QR-' + String(op.opNo || 'NA') + '-00',
    name: isUnrecognized(op.opName) ? '工序要求' : op.opName,
    rawName: rawReq || (isUnrecognized(op.opName) ? '工序要求' : op.opName),
    short: '',
    spec: pfParamFromText(rawReq),
    freq: '', tool: '', record: '',
    page: '',
    opNo: op.opNo,
    synthetic: true
  };
}

/* 全部分析单元（按工序顺序、质量项目顺序） */
function pfUnits() {
  const out = [];
  (State.task.ops || []).forEach(op => {
    const qs = pfQualityItems(op);
    if (qs.length) qs.forEach(q => out.push({ op: op, q: q }));
    else out.push({ op: op, q: pfSyntheticQuality(op) });
  });
  return out;
}

/* 某行所属的分析单元 */
function pfUnitOfRow(row) {
  if (!row) return null;
  const op = (State.task.ops || []).find(o => o.id === row.opId);
  if (!op) return null;
  if (row.qid && row.synthetic) return { op: op, q: pfSyntheticQuality(op) };
  const q = pfQualityItems(op).find(x => x.id === row.qid);
  if (q) return { op: op, q: q };
  if (!row.qid) return { op: op, q: pfSyntheticQuality(op) };
  return null;
}

/* 该单元当前的行 */
function pfUnitRows(op, q) {
  return (State.task.rows || []).filter(r => r.opId === op.id && r.qid === q.id);
}

/* 人工已处理的行不允许被 AI 覆盖。
   注意：S 严重度的人工确认属“独立审核维度”，不参与这里的行级锁定——
   否则确认过 S 的行将无法再“重新生成”；改由 aiRegenRow 在覆盖前显式提示。 */
function pfRowLocked(r) {
  if (r.status === '已采纳' || r.status === '已驳回' || r.status === '已修改' || !!r.edited) return true;
  return false;
}

/* 该行 S 是否已被人工确认/修改（用于重新生成前的覆盖提示） */
function pfSHuman(r) {
  return !!(r && r.sug && r.sug.status && r.sug.status !== 'AI建议' && r.sug.status !== '待确认' && r.sug.s != null);
}

/* ---------- S 严重度建议（AI 建议 + 人工确认） ---------- */
const PF_S_LEVELS = [10, 9, 8, 7, 5, 3, 1];
const PF_FLOWS = ['流出', '厂内', '不流出', '不可控', '待确认'];

function pfSugOf(r) { return (r && r.sug) || null; }
function pfSText(r) {
  const g = pfSugOf(r);
  if (!g || g.s == null || g.s === '') return '';
  return String(g.s);
}
function pfSStatusText(r) {
  const g = pfSugOf(r);
  if (!g) return '';
  if (g.status === '已人工修改') return '已人工修改';
  if (g.status === '已人工确认') return '已人工确认';
  if (g.status === '待确认' || g.s == null) return '待确认';
  return 'AI建议，待确认';
}
function pfSetS(r, val, opts) {
  opts = opts || {};
  const tpl = tplInfo();
  const n = (val === '' || val == null) ? null : Number(val);
  r.sug = r.sug || { s: null, flow: '待确认', basis: '', status: '待确认' };
  r.sug.s = (n && PF_S_LEVELS.indexOf(n) >= 0) ? n : null;
  if (opts.status) r.sug.status = opts.status;
  if (n && PF_S_LEVELS.indexOf(n) >= 0) {
    const idx = tpl ? tpl.roleCol['sev'] : undefined;
    if (idx !== undefined) r.values[idx] = String(n);
    else { r.virtual = r.virtual || {}; r.virtual.sev = String(n); }
  } else {
    const idx = tpl ? tpl.roleCol['sev'] : undefined;
    if (idx !== undefined) r.values[idx] = '';
    else if (r.virtual) delete r.virtual.sev;
  }
  return r.sug;
}

/* ---- 历史PFMEA匹配（仅作为模型参考输入，不产出任何内容） ---- */
function matchHistory(op) {
  const hist = State.task.historyRows || [];
  const scored = [];
  hist.forEach(h => {
    let s = 0;
    if (norm(h.opNo) && norm(h.opNo) === norm(op.opNo)) s += 1.0;
    if (!isUnrecognized(op.opName) && h.step) s += sim(op.opName, h.step) * 0.9;
    if (!isUnrecognized(op.opName) && h.step && sim(op.opName, h.step) > 0.85) s += 0.2;
    if (!isUnrecognized(op.opName) && h.fn && norm(h.fn).includes(norm(op.opName))) s += 0.8;
    const blobH = [h.mode, h.cause, h.prevention].join(' ');
    if (!isUnrecognized(op.content) && blobH) {
      const kw = extractKeywords(op.content, 4);
      const hit = kw.filter(k => blobH.includes(k)).length;
      s += hit * 0.12;
    }
    if (s >= 0.6) scored.push({ h: h, s: s });
  });
  scored.sort((a, b) => b.s - a.s);
  const seen = new Set();
  const out = [];
  for (const it of scored) {
    const key = norm(it.h.mode) || norm(it.h.cause) || it.h.exportRow;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(it.h);
    if (out.length >= 2) break;
  }
  return out;
}

function extractKeywords(text, n) {
  const s = String(text || '');
  const cands = s.split(/[\s,，。;；、:：/（）()【】\[\]\n]+/).filter(x => x.length >= 2 && x.length <= 8);
  const stop = ['作业', '进行', '要求', '确认', '按规', '规定', '操作', '工序', '产品', '过程'];
  const uniq = [];
  cands.forEach(c => { if (!stop.includes(c) && !uniq.includes(c)) uniq.push(c); });
  return uniq.slice(0, n);
}

/* 历史 PFMEA 参考摘要（传给模型，标明仅为经验参考） */
function pfHistoryRefs(op) {
  return matchHistory(op).map(h => ({
    工序: [h.opNo, h.step].filter(Boolean).join(' ') || '—',
    失效模式: h.mode || '—',
    失效后果: h.effect || '—',
    起因机理: h.cause || '—',
    现行预防控制: h.prevention || '—',
    现行探测控制: h.detection || '—',
    来源: (h._file || '历史PFMEA') + (h.exportRow ? ' 第' + h.exportRow + '行' : '')
  }));
}

/* 特殊特性：仅在原文明确标识时提取 */
function detectSpecial(text) {
  const s = String(text || '');
  const m = s.match(/(特殊特性|关键特性|重要特性|安全特性|法规特性|CC[0-9]?|SC[0-9]?|★[^\s，。；]{0,8}|◆[^\s，。；]{0,8})/);
  return m ? m[0] : '';
}

/* ============================================================
   骨架行生成（只填原文可提取的内容）
   ============================================================ */
function pfRequirementText(op, q) {
  if (q.synthetic) {
    const raw = isUnrecognized(op.requirement) ? '' : String(op.requirement).split(/[。；;\n]/)[0];
    const short = raw ? qrShortRequirement(raw, '') : '';
    return short || (isUnrecognized(op.opName) ? '待工程师确认' : qrTrimShort(qrCleanName(op.opName) + '符合要求'));
  }
  return qrLabel(q);
}

function pfStepText(op, tpl) {
  const hasOpNoCol = !!tpl && tpl.roleCol.opNo !== undefined;
  return !isUnrecognized(op.opName)
    ? ((!hasOpNoCol && !isUnrecognized(op.opNo)) ? op.opNo + ' ' + op.opName : op.opName)
    : '待工程师确认';
}

function pfSkeletonRow(op, q, ctx) {
  const r = newRow(op);
  setRole(r, 'opNo', op.opNo);
  setRole(r, 'step', ctx.stepText);
  setRole(r, 'function', ctx.fnText);
  setRole(r, 'requirement', pfRequirementText(op, q));
  setRole(r, 'detection', q.synthetic ? '待工程师确认' : detectionOfQuality(q));
  if (ctx.cls) setRole(r, 'cls', ctx.cls);
  /* 失效分析字段一律留待 AI 实时分析（不留任何本地生成的占位结论） */
  setRole(r, 'mode', '（待AI分析）');
  setRole(r, 'effect', '（待AI分析）');
  setRole(r, 'cause', '（待AI分析）');
  setRole(r, 'prevention', '（待AI分析）');

  r.qid = q.id;
  r.qShort = q.short || '';
  r.qRaw = q.rawName || q.name || '';
  r.qSpec = q.spec || '';
  r.qFreq = q.freq || '';
  r.qTool = q.tool || '';
  r.qPage = q.page || '';
  r.synthetic = !!q.synthetic;
  r.srcType = 'doc';
  r.status = '待确认';
  r.ai = null;
  r.sug = null;
  r.aiPending = true;
  r.sources.push({
    type: 'doc', file: op.srcFile, version: op.srcVersion,
    loc: q.synthetic
      ? (op.srcLoc || '作业指导票')
      : ('第' + (q.page || '?') + '页 质量管理项目表' + (q.opNo ? '（对应工序号 ' + q.opNo + '）' : '')),
    quote: q.synthetic ? (op.quote || '') : qualityQuote(q),
    field: '质量要求 / 规格值 / 测定频度 / 测定具'
  });
  return r;
}

function generatePfmea() {
  const t = State.task;
  const tpl = t.template;
  if (!tpl) throw new Error('缺少 PFMEA 模板：请先上传 PFMEA 空白模板，用于确定输出字段与列顺序。');
  if (!t.ops.length) throw new Error('没有可用的工序：请先在上一步解析并确认作业指导票。');

  const rows = [];
  t.ops.forEach(op => {
    qrApplyToOps([op]);
    const ctx = {
      stepText: pfStepText(op, tpl),
      fnText: composeFunction(op),
      cls: detectSpecial([op.content, op.requirement, op.params, op.inspection, op.quote].join(' '))
    };
    const qs = pfQualityItems(op);
    const units = qs.length ? qs : [pfSyntheticQuality(op)];
    units.forEach(q => {
      const r = pfSkeletonRow(op, q, ctx);
      if (!op.confirmed) r.flag = '工序未确认';
      rows.push(r);
    });
  });

  t.rows = rows;
  t.generatedAt = new Date().toISOString();
  saveTask();
  return rows;
}

/* ============================================================
   模型结果写回
   ============================================================ */

/* res: aiAnalyzeRequirement 的返回值（rows/model/modelName/at/warnings） */
function aiApplyToUnit(op, q, res, opts) {
  opts = opts || {};
  const t = State.task;
  const existing = pfUnitRows(op, q);
  const locked = existing.filter(pfRowLocked);
  if (existing.length && locked.length === existing.length && !opts.force) {
    return { ok: false, code: 'locked', message: '该要求下的建议已全部人工采纳/驳回/修改，未覆盖' };
  }

  /* 计算插入位置：有保留行则插在其前；否则按“工序顺序 + 质量要求顺序”定位 */
  const keep = existing.filter(pfRowLocked);
  t.rows = t.rows.filter(r => !(existing.indexOf(r) >= 0 && keep.indexOf(r) < 0));
  let insertAt;
  if (keep.length) {
    insertAt = t.rows.indexOf(keep[0]);
  } else {
    const order = new Map((State.task.ops || []).map((o, i) => [o.id, i]));
    const cur = order.has(op.id) ? order.get(op.id) : 1e9;
    const qOrder = pfQualityItems(op).map(x => x.id);
    const qIdx = Math.max(0, qOrder.indexOf(q.id));
    insertAt = t.rows.length;
    for (let i = 0; i < t.rows.length; i++) {
      const r = t.rows[i];
      const oi = order.has(r.opId) ? order.get(r.opId) : 1e9;
      if (oi > cur) { insertAt = i; break; }
      if (oi === cur && qIdx >= 0 && r.qid) {
        const ri = qOrder.indexOf(r.qid);
        if (ri > qIdx) { insertAt = i; break; }
      }
    }
  }

  const ctx = {
    stepText: opts.stepText || pfStepText(op, tplInfo()),
    fnText: composeFunction(op),
    cls: detectSpecial([op.content, op.requirement, op.params, op.inspection, op.quote].join(' '))
  };
  const det = q.synthetic ? '待工程师确认' : detectionOfQuality(q);

  const made = res.rows.map(rr => {
    const r = newRow(op);
    setRole(r, 'opNo', op.opNo);
    setRole(r, 'step', ctx.stepText);
    setRole(r, 'function', ctx.fnText);
    setRole(r, 'requirement', pfRequirementText(op, q));
    setRole(r, 'mode', rr.mode);
    setRole(r, 'effect', rr.effect || '待工程师确认');
    setRole(r, 'cause', rr.cause);
    setRole(r, 'prevention', rr.preventionCurrent ? rr.preventionCurrent : '原文未规定（见"AI建议新增措施"）');
    setRole(r, 'detection', det);
    if (ctx.cls) setRole(r, 'cls', ctx.cls);

    /* S 严重度建议：只依据潜在失效后果，不因全检/防错/报警而降级。
       AI 辅助行为设置可关闭“自动填入建议列”：关闭时 S 值留空，
       判定依据与建议值仍写进 sug，等人工确认后再落列。 */
    let autoFillS = true;
    try { autoFillS = (typeof setGet === 'function') ? setGet('ai.autoFillS') !== false : true; } catch (e) { }
    pfSetS(r, (autoFillS || rr.s == null) ? (rr.s == null ? '' : rr.s) : '',
      { status: rr.s == null ? '待确认' : 'AI建议' });
    if (!autoFillS && rr.s != null) {
      r.sug.suggestedOnly = rr.s;   /* 仅建议，不进 S 列 */
    }
    r.sug.flow = rr.flow && PF_FLOWS.indexOf(rr.flow) >= 0 ? rr.flow : '待确认';
    r.sug.basis = rr.sBasis || '';
    r.sug.at = res.at || nowStr();
    r.sug.model = res.model || '';
    r.sug.modelName = res.modelName || res.model || '';
    if (rr.s == null) r.sug.needInfo = rr.needInfo || '需要补充失效后果信息（是否流出厂、影响整机功能还是仅本工序返修）后才能判定 S';

    r.qid = q.id;
    r.qShort = q.short || '';
    r.qRaw = q.rawName || q.name || '';
    r.qSpec = q.spec || '';
    r.qFreq = q.freq || '';
    r.qTool = q.tool || '';
    r.qPage = q.page || '';
    r.synthetic = !!q.synthetic;
    r.srcType = 'ai';
    /* 工作习惯设置：AI 生成后是否自动标记待人工确认。
       关闭时状态记为「AI建议」——仍不是人工确认，只是不计入待确认统计，
       也不会被当成已确认行导出。 */
    let autoPending = true;
    try { autoPending = (typeof setGet === 'function') ? setGet('work.autoPending') !== false : true; } catch (e) { }
    r.status = autoPending ? '待确认' : 'AI建议';
    r.aiPending = false;
    r.ai = {
      reqId: q.id,
      model: res.model,
      modelName: res.modelName || res.model,
      at: res.at || nowStr(),
      suggested: rr.preventionSuggested || '',
      basis: rr.basis || '',
      warnings: res.warnings || [],
      status: autoPending ? '待确认' : 'AI建议',
      usage: res.usage || null
    };
    r.sources = [
      {
        type: 'ai', file: '企业大模型实时分析', version: (res.modelName || res.model) + '（' + res.model + '）',
        loc: '模型实时推理 · ' + (res.at || nowStr()),
        quote: '内容类型：AI工程推理（非原文提取，须工程师确认）。分析依据：' + (rr.basis || '—') +
          (rr.preventionSuggested ? '；AI建议新增措施：' + rr.preventionSuggested : '')
      },
      {
        type: 'doc', file: op.srcFile, version: op.srcVersion,
        loc: q.synthetic ? (op.srcLoc || '作业指导票') : ('第' + (q.page || '?') + '页 质量管理项目表'),
        quote: q.synthetic ? (op.quote || '') : qualityQuote(q),
        field: '质量要求 / 规格值 / 测定频度 / 测定具'
      }
    ];
    return r;
  });

  t.rows.splice.apply(t.rows, [Math.max(0, insertAt), 0].concat(made));
  t.rowsChangedAt = new Date().toISOString();
  saveTask();
  return { ok: true, rows: made, locked: locked.length };
}

/* 把一个工序下所有单元标记为“待人工确认”的行清空（重新生成时使用） */
function aiClearUnit(op, q) {
  State.task.rows = State.task.rows.filter(r => !(r.opId === op.id && r.qid === q.id && !pfRowLocked(r)));
}

/* 行 → 内容类型（界面与导出共用） */
function pfContentType(r) {
  if (!r) return '';
  if (r.srcType === 'ai' || (r.ai && r.ai.model)) return 'AI工程推理';
  if (r.srcType === 'his') return '历史案例参考';
  return '原文提取';
}

/* ============================================================
   原文组合函数
   ============================================================ */

/* 过程功能 = 工序名称 + 作业内容要点（去掉【作业准备】等分区标记） */
function composeFunction(op) {
  /* 过程功能只写“对象+作业”，例如“示例零件装配”，不再拼接作业步骤与背景说明 */
  const name = isUnrecognized(op.opName) ? '' : qrTrimShort(qrCleanName(op.opName).replace(/^[A-Za-z0-9\-]+\s*/, ''), 12);
  if (name) return name;
  const part = isUnrecognized(op.partName) ? '' : qrTrimShort(qrCleanName(op.partName), 10);
  if (part) return part + '作业';
  return '待工程师确认';
}

/* 过程要求 = 指导票“产品/过程要求” + 关键工艺参数（两者都不存在时才留待确认） */
function composeRequirement(op) {
  const req = isUnrecognized(op.requirement) ? '' : op.requirement;
  const par = isUnrecognized(op.params) ? '' : op.params;
  if (req && par && !norm(req).includes(norm(par))) return req + '\n关键参数：' + par;
  if (req) return req;
  if (par) return '关键参数：' + par;
  return '';
}

/* ---------- 质量管理项目 ↔ 参数 关联（仅做文本关联，不推断数值关系） ---------- */
function relatedParams(op, item) {
  const list = op.paramList || [];
  if (!list.length || !item || !item.name) return [];
  const qn = String(item.name);
  const grams = [];
  for (let i = 0; i + 1 < qn.length; i++) grams.push(qn.slice(i, i + 2));
  const spec = String(item.spec || '');
  return list.filter(p => {
    const pn = String(p.name || '');
    if (pn && qn && (pn.includes(qn) || qn.includes(pn))) return true;
    if (grams.some(g => pn.includes(g))) return true;
    if (spec && p.value && spec.includes(String(p.value).slice(0, 6))) return true;
    return false;
  });
}

/* 单条质量管理项目 → 现行探测控制（频度 + 测定具，保留原文，不推断自检/互检/巡检） */
function detectionOfQuality(q) {
  const tf = [q.freq, q.tool].map(v => String(v == null ? '' : v).trim()).filter(v => v && !/^[\/\-—]+$/.test(v));
  if (!tf.length) return '待工程师确认';
  return tf.join(' / ');
}

/* 质量项目原文（用于来源引用展示） */
function qualityQuote(q) {
  const parts = ['项目：' + (q.name || ''), '规格值：' + (q.spec || '—')];
  if (q.freq) parts.push('测定频度：' + q.freq);
  if (q.tool) parts.push('测定具：' + q.tool);
  if (q.record && q.record !== '-------') parts.push('记录及QC要点：' + q.record);
  return parts.join('；');
}

function newRow(op) {
  return {
    id: UID('row'),
    opId: op ? op.id : '',
    opNo: op ? op.opNo : "未识别",
    values: {},
    virtual: {},
    srcType: 'doc',
    sources: [],
    status: '待确认',
    comment: '',
    edited: false,
    flag: '',
    qid: '',
    ai: null,
    aiPending: false
  };
}

function addBlankRow() {
  const r = newRow(null);
  r.opNo = '';
  r.srcType = 'doc';
  r.sources = [{ type: 'doc', file: '（人工新增）', version: '-', loc: '人工录入', quote: '该行由工程师手工新增，无自动来源。' }];
  r.status = '已修改';
  State.task.rows.push(r);
  saveTask();
  return r;
}

/* 行全文（校核、相似度比对用；包含质量要求原文与规格值，避免短要求丢失数值信息） */
function rowText(row) {
  return [roleText(row, 'opNo'), roleText(row, 'step'), roleText(row, 'function'), roleText(row, 'requirement'),
    roleText(row, 'mode'), roleText(row, 'effect'), roleText(row, 'cause'),
    roleText(row, 'prevention'), roleText(row, 'detection'), roleText(row, 'cls'),
    row.qRaw || '', row.qSpec || '', row.qFreq || '', row.qTool || '', (row.ai && row.ai.suggested) || ''].join(' ');
}
