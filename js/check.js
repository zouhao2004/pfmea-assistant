/* ============================================================
   check.js — 一致性校核
   差异 ≠ 错误：无法确定的统一标记“疑似问题，待人工确认”
   ============================================================ */

const ISSUE_TYPES = [
  '工序缺失', '工序名称/作业内容不一致', '参数或质量要求不一致',
  '探测控制缺失', '异常反应未体现', 'PFMEA无依据内容',
  '文件结构异常', '版本未同步风险'
];

const ADVICE = {
  '工序缺失': '确认该工序是否需要纳入 PFMEA；若需要，请补充过程步骤、功能与失效分析。',
  '工序名称/作业内容不一致': '核对两处工序名称/作业范围是否为同一工序，统一命名并同步内容。',
  '参数或质量要求不一致': '逐项核对参数名称、数值与公差范围，确认以哪份文件为准并同步修订。',
  '探测控制缺失': '在 PFMEA 现行探测控制列补充对应的检测方法、频次或检具要求。',
  '异常反应未体现': '在 PFMEA 控制措施或反应计划中补充异常时的停线、隔离、上报要求。',
  'PFMEA无依据内容': '确认该工序/参数是否来自其他文件或旧版本；无依据内容建议删除或补充来源。',
  '文件结构异常': '检查文件本身的工序编号规则与必填字段，修正后再重新校核。',
  '版本未同步风险': '确认作业指导票与 PFMEA 的版本对应关系，按最新版本同步修订后方可发布。'
};

function issueNo(i) { return 'ISS-' + String(i + 1).padStart(3, '0'); }

/* 兼容两类行数据：AI初稿行（values/virtual）与 已解析PFMEA行（扁平字段） */
const FLAT_ROLE = { opNo: 'opNo', step: 'step', function: 'fn', requirement: 'requirement', mode: 'mode',
  effect: 'effect', cause: 'cause', prevention: 'prevention', detection: 'detection', cls: 'cls',
  suggestion: 'suggestion', action: 'action' };
function pfRole(r, role) {
  if (!r) return '';
  if (r.values) return roleText(r, role);
  return r[FLAT_ROLE[role] || role] || '';
}
function pfRowText(r) {
  if (r && r.values) return rowText(r);
  if (!r) return '';
  return [r.opNo, r.step, r.fn, r.requirement, r.mode, r.effect, r.cause, r.prevention, r.detection, r.cls]
    .filter(Boolean).join(' ');
}

function runCheck() {
  const t = State.task;
  if (!t.ops.length) throw new Error('没有可校核的工序：请先解析作业指导票。');
  const targets = [];
  if (t.rows.length) targets.push({ name: 'AI初稿', rows: t.rows });
  if (t.currentRows && t.currentRows.length) targets.push({ name: '当前PFMEA', rows: t.currentRows });
  if (!targets.length) throw new Error('没有可校核的 PFMEA 内容：请先生成初稿，或上传“当前已有PFMEA”。');

  const issues = [];
  const push = (o) => {
    const key = o.type + '|' + norm(o.opNo) + '|' + norm(o.desc).slice(0, 36);
    if (issues.some(x => x._key === key)) return;
    o._key = key;
    issues.push(o);
  };

  /* ---------- 版本信息 ---------- */
  const insFiles = t.files.filter(f => f.category === 'instruction' && (f.status === 'ok' || f.status === 'warn'));
  const pfFiles = t.files.filter(f => (f.category === 'current' || f.category === 'history') && (f.status === 'ok' || f.status === 'warn'));
  const insVers = Array.from(new Set(insFiles.map(f => f.version || '未标注').filter(v => v && v !== '未标注')));
  const pfVers = Array.from(new Set(pfFiles.map(f => f.version || '未标注').filter(v => v && v !== '未标注')));

  targets.forEach(target => {
    const tRows = target.rows;
    const byOp = new Map();
    tRows.forEach(r => {
      const k = norm(r.opNo || pfRole(r, 'opNo'));
      if (!byOp.has(k)) byOp.set(k, []);
      byOp.get(k).push(r);
    });

    /* ---------- 正向：指导票 → PFMEA ---------- */
    t.ops.forEach(op => {
      const k = norm(op.opNo);
      const matched = byOp.get(k) || [];
      const opQ = (op.quote || '').slice(0, 600);
      const base = {
        target: target.name, opId: op.id, opNo: op.opNo, status: '待人工确认', comment: ''
      };

      if (!matched.length) {
        push({
          type: '工序缺失', opNo: op.opNo,
          desc: '作业指导票中存在工序「' + op.opNo + ' ' + (isUnrecognized(op.opName) ? '' : op.opName) + '」，但' + target.name + '中没有对应工序行。',
          opQuote: opQ, pfmeaText: '（无对应工序）',
          loc: op.srcLoc + ' / ' + target.name + '：未找到工序号 ' + op.opNo,
          advice: ADVICE['工序缺失'], level: '确定差异',
          rowId: '', ...base
        });
        return;
      }

      const row0 = matched[0];
      const pText = matched.map(r => pfRowText(r)).join(' \n ');
      const pLoc = matched.map(r => r.loc || (target.name + '行')).filter(Boolean).join('；') || target.name;

      /* T2 工序名称 / 作业内容 */
      const pStepRaw = pfRole(row0, 'step') || pfRole(row0, 'function');
      const pStep = String(pStepRaw || '').slice(0, 60);
      const badName = !isUnrecognized(op.opName) && pStep && !/待工程师确认|待确认/.test(pStep);
      if (badName) {
        const s = sim(op.opName, pStep);
        const contained = norm(pStepRaw).includes(norm(op.opName)) || norm(op.opName).includes(norm(pStepRaw));
        if (s < 0.5 && !contained) {
          push({
            type: '工序名称/作业内容不一致', opNo: op.opNo,
            desc: '工序号相同，但工序名称不一致：作业指导票为「' + op.opName + '」，' + target.name + '为「' + pStep + '」。',
            opQuote: opNameQuote(op), pfmeaText: '过程步骤：' + pStep,
            loc: op.srcLoc + ' / ' + pLoc, advice: ADVICE['工序名称/作业内容不一致'],
            level: '疑似问题，待人工确认', rowId: row0.id, ...base
          });
        }
      }
      /* 作业内容关键词是否体现 */
      if (!isUnrecognized(op.content)) {
        const kws = extractKeywords(op.content, 6).filter(k => k.length >= 2);
        if (kws.length >= 2) {
          const hit = kws.filter(k => pText.includes(k)).length;
          if (hit === 0) {
            push({
              type: '工序名称/作业内容不一致', opNo: op.opNo,
              desc: '作业指导票的作业内容关键词（' + kws.slice(0, 3).join('、') + '）在' + target.name + '的过程功能/控制措施中均未体现。',
              opQuote: (op.content || '').slice(0, 300), pfmeaText: pText.slice(0, 300),
              loc: op.srcLoc + ' / ' + pLoc, advice: ADVICE['工序名称/作业内容不一致'],
              level: '疑似问题，待人工确认', rowId: row0.id, ...base
            });
          }
        }
      }

      /* T3 参数 / 质量要求 */
      const opParams = [op.params, op.requirement].filter(v => !isUnrecognized(v)).join('；');
      const opTokens = numTokens(opParams);
      if (opTokens.length && !/待工程师确认/.test(pText)) {
        const missing = opTokens.filter(tk => !hasNumber(pText, tk));
        if (missing.length) {
          push({
            type: '参数或质量要求不一致', opNo: op.opNo,
            desc: '作业指导票中的参数值「' + missing.slice(0, 4).join('、') + '」未在' + target.name + '的要求/控制措施中出现。',
            opQuote: opParams.slice(0, 300), pfmeaText: pText.slice(0, 300),
            loc: op.srcLoc + ' / ' + pLoc, advice: ADVICE['参数或质量要求不一致'],
            level: '疑似问题，待人工确认', rowId: row0.id, ...base
          });
        }
      }
      if (!isUnrecognized(op.inspection)) {
        const dt = matched.map(r => pfRole(r, 'detection') + pfRole(r, 'prevention')).join(' ');
        if (dt.trim() && !/待工程师确认/.test(dt) && !hasCommonPhrase(op.inspection, dt, 2)) {
          push({
            type: '参数或质量要求不一致', opNo: op.opNo,
            desc: '作业指导票的质量检验要求（' + op.inspection.slice(0, 30) + '…）在' + target.name + '的预防/探测控制中找不到对应的检测对象或方法描述。',
            opQuote: op.inspection.slice(0, 300), pfmeaText: dt.slice(0, 300),
            loc: op.srcLoc + ' / ' + pLoc, advice: ADVICE['参数或质量要求不一致'],
            level: '疑似问题，待人工确认', rowId: row0.id, ...base
          });
        }
      }

      /* T4 探测控制缺失 */
      const needDetect = !isUnrecognized(op.detection) || !isUnrecognized(op.inspection);
      if (needDetect) {
        const hasDetect = matched.some(r => {
          const v = pfRole(r, 'detection');
          return v && !/待工程师确认|待确认/.test(v);
        });
        if (!hasDetect) {
          push({
            type: '探测控制缺失', opNo: op.opNo,
            desc: '作业指导票有检测要求（' + ((op.detection !== '未识别' ? op.detection : op.inspection) || '').slice(0, 40) + '…），但' + target.name + '未体现对应的现行探测控制。',
            opQuote: [op.detection, op.inspection].filter(v => !isUnrecognized(v)).join('\n').slice(0, 300),
            pfmeaText: '现行探测过程控制：' + (pfRole(row0, 'detection') || '（空）'),
            loc: op.srcLoc + ' / ' + pLoc, advice: ADVICE['探测控制缺失'],
            level: '确定差异', rowId: row0.id, ...base
          });
        }
      }

      /* T5 异常反应未体现 */
      if (!isUnrecognized(op.reaction)) {
        const blob = matched.map(r => [pfRole(r, 'prevention'), pfRole(r, 'detection'), pfRole(r, 'suggestion'), pfRole(r, 'action')].join(' ')).join(' ');
        const hasReaction = /异常|反应|停线|停机|隔离|上报|不合格|报警|追溯/.test(blob);
        if (!hasReaction) {
          push({
            type: '异常反应未体现', opNo: op.opNo,
            desc: '作业指导票有异常处理/反应要求，但' + target.name + '的预防/探测控制及建议措施中未体现异常处置内容。',
            opQuote: op.reaction.slice(0, 300), pfmeaText: blob.trim().slice(0, 300) || '（空）',
            loc: op.srcLoc + ' / ' + pLoc, advice: ADVICE['异常反应未体现'],
            level: '疑似问题，待人工确认', rowId: row0.id, ...base
          });
        }
      }

    });

    /* ---------- 反向：PFMEA → 指导票 ---------- */
    const opNos = new Set(t.ops.map(o => norm(o.opNo)));
    const seenOp = new Set();
    tRows.forEach(r => {
      const k = norm(r.opNo || pfRole(r, 'opNo'));
      if (!k || k === '未识别') return;
      if (seenOp.has(k)) return;
      seenOp.add(k);
      if (!opNos.has(k)) {
        push({
          type: 'PFMEA无依据内容', opNo: r.opNo,
          desc: '工序号「' + r.opNo + '」在作业指导票中找不到对应工序（' + target.name + '存在该行）。',
          opQuote: '（作业指导票中无此工序号）', pfmeaText: pfRowText(r).slice(0, 300),
          loc: r.loc || (target.name + ' 第 ' + (tRows.indexOf(r) + 1) + ' 行'),
          advice: ADVICE['PFMEA无依据内容'], level: '疑似问题，待人工确认',
          rowId: r.id, opId: '', target: target.name, status: '待人工确认', comment: ''
        });
      }
    });

    /* ---------- 反向：PFMEA 中的参数在指导票中无依据 ---------- */
    const opBlob = t.ops.map(o => [o.params, o.requirement, o.content, o.inspection, o.detection, o.quote].join(' ')).join(' ');
    const seenParam = new Set();
    tRows.forEach(r => {
      const txt = [pfRole(r, 'requirement'), pfRole(r, 'cause'), pfRole(r, 'prevention'), pfRole(r, 'detection'), pfRole(r, 'function')].join(' ');
      const re = /(-?\d+(?:\.\d+)?)\s*(mpa|n·m|nm|mm|cm|kg|ml|min|rpm|℃|%|s)\b/gi;
      let m;
      while ((m = re.exec(txt)) !== null) {
        const token = m[1] + m[2].toLowerCase();
        if (seenParam.has(token)) continue;
        if (hasNumber(opBlob, m[1])) continue;
        seenParam.add(token);
        push({
          type: 'PFMEA无依据内容', opNo: r.opNo, target: target.name,
          desc: '「' + token + '」出现在' + target.name + '中，但作业指导票中未记载该参数值，可能来自旧版本或其他产品。',
          opQuote: '（作业指导票未记载 ' + m[1] + ' 相关参数）', pfmeaText: txt.slice(0, 300),
          loc: (r.loc || target.name) , advice: ADVICE['PFMEA无依据内容'],
          level: '疑似问题，待人工确认', rowId: r.id || '', opId: '', status: '待人工确认', comment: ''
        });
      }
    });

    /* ---------- T7 文件结构 ---------- */
    const noCount = new Map();
    t.ops.forEach(o => {
      const k = norm(o.opNo);
      if (!k || k === '未识别') return;
      noCount.set(k, (noCount.get(k) || 0) + 1);
    });
    noCount.forEach((cnt, k) => {
      if (cnt > 1) {
        const op = t.ops.find(o => norm(o.opNo) === k);
        push({
          type: '文件结构异常', opNo: op.opNo,
          desc: '作业指导票中工序号「' + op.opNo + '」重复出现 ' + cnt + ' 次，可能导致 PFMEA 行对应关系混乱。',
          opQuote: (op.quote || '').slice(0, 300), pfmeaText: '—',
          loc: op.srcLoc, advice: ADVICE['文件结构异常'], level: '确定差异',
          rowId: '', opId: op.id, target: target.name, status: '待人工确认', comment: ''
        });
      }
    });
    /* 工序顺序 */
    let prev = null, prevNo = null;
    t.ops.forEach(o => {
      const n = parseFloat(String(o.opNo).replace(/[^0-9.]/g, ''));
      if (!isNaN(n)) {
        if (prev !== null && n < prev) {
          push({
            type: '文件结构异常', opNo: o.opNo,
            desc: '工序顺序异常：工序号 ' + o.opNo + ' 出现在 ' + prevNo + ' 之后，编号未按升序排列。',
            opQuote: (o.quote || '').slice(0, 300), pfmeaText: '—',
            loc: o.srcLoc, advice: ADVICE['文件结构异常'], level: '疑似问题，待人工确认',
            rowId: '', opId: o.id, target: target.name, status: '待人工确认', comment: ''
          });
        }
        prev = n; prevNo = o.opNo;
      }
    });
    /* 关键字段缺失 */
    t.ops.forEach(o => {
      const miss = [];
      if (isUnrecognized(o.content)) miss.push('作业内容');
      if (isUnrecognized(o.opName)) miss.push('工序名称');
      if (isUnrecognized(o.params) && isUnrecognized(o.inspection)) miss.push('参数/检验要求');
      if (miss.length >= 2) {
        push({
          type: '文件结构异常', opNo: o.opNo,
          desc: '工序「' + o.opNo + '」关键字段缺失：' + miss.join('、') + '（解析为“未识别”），将影响 PFMEA 编制的完整性。',
          opQuote: (o.quote || '').slice(0, 300), pfmeaText: '—',
          loc: o.srcLoc, advice: ADVICE['文件结构异常'], level: '确定差异',
          rowId: '', opId: o.id, target: target.name, status: '待人工确认', comment: ''
        });
      }
    });
  });

  /* ---------- 文件级：版本未同步 ---------- */
  if (insVers.length && pfVers.length) {
    const diff = insVers.filter(v => !pfVers.includes(v));
    if (diff.length) {
      t.ops.forEach(op => {
        push({
          type: '版本未同步风险', opNo: op.opNo, target: '文件级（版本）',
          desc: '作业指导票版本（' + insVers.join('/') + '）与 PFMEA 版本（' + pfVers.join('/') + '）不一致，该工序可能存在未同步修订。',
          opQuote: '版本：' + insVers.join('/'), pfmeaText: '版本：' + pfVers.join('/'),
          loc: '文件版本字段 / ' + op.srcLoc, advice: ADVICE['版本未同步风险'],
          level: '疑似问题，待人工确认', rowId: '', opId: op.id, status: '待人工确认', comment: ''
        });
      });
    }
  }

  issues.forEach((o, i) => { delete o._key; o.id = issueNo(i); });
  t.issues = issues;
  t.checkRunAt = new Date().toISOString();
  saveTask();
  return issues;
}

function opNameQuote(op) {
  return '工序号：' + op.opNo + '\n工序名称：' + op.opName;
}
