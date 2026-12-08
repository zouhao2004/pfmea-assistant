/* ============================================================
   llm.js — PFMEA 分析提示词与结果校验（模型通道见 models.js）
   - 调用当前“模型配置”里选中的模型（云服务免密钥 或 自定义 OpenAI 兼容接口）
   - 仅采集返回文本，再在本地做 JSON 解析与字段校验
   - 任何失败都返回明确错误码与中文提示，绝不返回预置内容冒充模型结果
   ============================================================ */

const AI_STATE = { lastError: '' };

/* 兼容旧接口：当前模型 id / 名称 / 设置 */
function aiModelId() { return mdlActiveId(); }
function aiSetModel(id) { mdlSetActive(id); }
function aiModelName(id) {
  const a = mdlActive();
  if (!id || id === a.id) return a.label + (a.model ? '（' + a.model + '）' : '');
  const e = mdlGet(id);
  return e ? (e.label || e.model) : id;
}
function aiErrorText(e) {
  if (!e) return '模型调用失败';
  const msg = (e.error && e.error.message) || e.message || String(e);
  if (/AbortError|aborted|timeout/i.test(msg)) return '模型调用超时或已取消';
  return mdlScrub(msg);
}
function aiListModels(force) { return mdlCloudModels(force); }

/* 当前模型是否可用（能否真正发起调用） */
function aiReady() {
  const a = mdlActive();
  if (!a) return { ok: false, code: 'no_model', reason: '模型服务未配置：请点“模型配置”添加并选择一个模型' };
  if (a.provider === 'workbuddy') {
    const r = mdlCloudReady();
    if (!r.ok) return { ok: false, code: r.code, reason: r.error };
    return { ok: true, model: a };
  }
  if (!a.baseUrl) return { ok: false, code: 'no_url', reason: '当前模型未填写接口地址：请打开“模型配置”补全' };
  if (!a.model) return { ok: false, code: 'no_model_name', reason: '当前模型未填写模型名称：请打开“模型配置”补全' };
  if (!a.hasKey) return { ok: false, code: 'no_key', reason: '当前模型的 API Key 未配置（仅保留在本次浏览器会话）：请打开“模型配置”填写后测试连接' };
  return { ok: true, model: a };
}

const AI_S_LEVELS = [10, 9, 8, 7, 5, 3, 1];
const AI_FLOWS = ['流出', '厂内', '不流出', '不可控', '待确认'];
const AI_EFFECT_MAX = 16;

const AI_SYSTEM_PROMPT = [
  '你是制造业的资深工艺质量工程师，负责编制 PFMEA（过程 FMEA）。',
  '必须严格依据用户提供的“当前作业指导票”数据进行分析，历史 PFMEA 只能作为同类工序的经验参考，不得照抄不适用内容。',
  '',
  '【输出长度硬约束】',
  '1. 失效模式必须与给定质量要求直接对应，写成具体、可观察的偏离状态（形如“<对象><偏离动作>”或“<对象><特性>超差”，例如“零件装反”“装配尺寸超差”），4~14 字；禁止“质量异常”“产品不良”“可能不满足要求”等空泛表述。',
  '2. 潜在失效后果只写一个最主要、最直接、工程上合理的后果，4~12 字，最多不超过 16 字（形如“整机性能下降”“整机功能失效”“下道工序装配受阻”“本工序返修，无功能影响”“外观轻微不良”“产品泄漏”）。',
  '   禁止“可能导致……进而造成……最终引起……”的长链条；不写原因、预防措施、检测方法、责任部门；不写“影响质量”“造成不良影响”等空泛内容。',
  '   后果只写“对整机 / 下道工序 / 客户的影响”，不要夹带失效部位或原因：“密封面损伤导致泄漏超标”应写成“泄漏超标”，“装配尺寸超差致性能下降”应写成“整机性能下降”。',
  '   不同失效模式必须给出各自对应的后果，不得所有行统一写成“影响产品质量”或“整机性能下降”。',
  '3. 失效起因优先从人、机、料、法、环、测角度给出具体机理（形如“人员未按图示方向放置零件”“工装定位面磨损导致偏移”），禁止“操作不当”“设备异常”这类无法指导改善的笼统原因。',
  '4. 现行预防控制只能引用原文中确实存在的防错、点检、参数控制内容，并在 preventionBasis 中给出原文片段；原文没有依据时 preventionCurrent 留空，把建议写入 preventionSuggested。',
  '5. 不得编造现场不存在的设备、防错装置、检测手段和标准。',
  '',
  '【S 严重度判定规则】S 只看潜在失效后果，不看失效原因、发生概率和现有检测手段；不得因为现场有全检、防错或报警功能就降低 S。',
  '按以下顺序判断（先看是否流出厂）：',
  '① S=10 危害/安全：存在明确、合理的人身伤害或重大财产损失风险（漏电、爆裂、有毒介质泄漏、火灾等），流出厂属性“不可控”。不得仅凭“泄漏”“设备异常”等词语直接评 10。',
  '② S=9 整机失效：整机主要功能完全丧失，可能流出厂并导致客户停线、退货或召回（如关键件漏装、紧固件松脱、运动部件卡死、介质泄漏），流出厂属性“流出”。',
  '③ S=8 主要功能下降：输出能力、噪音、能耗、寿命等性能超差，可能流出厂或由客户检出（如装配变形、配合间隙超差、参数超差、物料混用），流出厂属性“流出”。',
  '④ S=7 次要功能下降或装配受阻：下道工序无法装配或需返工、影响线体节拍，但问题挡在厂内（如零件歪斜、紧固件漏装、孔位错位），流出厂属性“厂内”。',
  '⑤ S=5 可在线返修：本工序可返修、不流出、无进一步功能影响，只造成工时与物料浪费（如轻微毛刺、可修复碰伤、可擦除油污），流出厂属性“不流出”。',
  '⑥ S=3 轻微：操作者不便或需微调，或外观轻微不良，无功能影响（如标识不清、包装轻微破损），流出厂属性“不流出”。',
  '⑦ S=1 无影响：没有任何可辨别的影响。',
  '禁止把所有“流出厂”统一评 8：流出厂且主要功能下降=8；流出厂且整机主要功能完全丧失=9；只有明确安全或重大财产风险才评 10。',
  '同一批结果中 S 值必须有区分度，不得全部相同。',
  'sBasis 只写“后果严重程度 + 是否流出厂”这两个判据；不得以“有全检 / 防错 / 报警 / 可拦截”作为降低 S 的理由（检测手段最多只能用于判断是否流出，不能用于降档）。',
  '信息不足（无法判断是否流出厂、无法区分 8/9/10）时：s 输出 null，flow 输出"待确认"，并在 needInfo 中用一句中文说明需要补充什么后果信息；不得盲目给高值。',
  '',
  '【输出格式】只输出一个 JSON 对象，不要输出 Markdown 代码块、注释或额外文字：',
  '{"requirementId":"输入的要求ID","failureModes":[{"mode":"失效模式","effect":"潜在失效后果","s":8,"flow":"流出","sBasis":"一句中文判定依据，20字内","needInfo":"","causes":[{"cause":"起因/机理","preventionCurrent":"现行预防控制（可空）","preventionBasis":"原文依据片段（可空）","preventionSuggested":"建议新增控制（可空）"}]}]}',
  's 只能是 10、9、8、7、5、3、1 之一或 null；flow 只能是 流出、厂内、不流出、不可控、待确认 之一。',
  'failureModes 1~3 个；每个 mode 的 causes 1~3 个；确实无充分依据时宁可少给，不要凑数量。'
].join('\n');

/* ---------- 结果规范化 ---------- */
function aiShortEffect(text) {
  let t = String(text == null ? '' : text).replace(/\s+/g, '').replace(/[。．.；;]+$/, '');
  t = t.replace(/^(可能|将会|会造成|造成|导致|从而)/, '');
  if (t.length <= AI_EFFECT_MAX) return t;
  const cut = t.slice(0, AI_EFFECT_MAX);
  const i = Math.max(cut.lastIndexOf('，'), cut.lastIndexOf(','));
  return (i >= 5 ? cut.slice(0, i) : cut).replace(/[，,、；;]+$/, '');
}

function aiNormS(v) {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  if (!t || /待确认|未知|无法判断|^null$|^-$/.test(t)) return null;
  const m = t.match(/\d{1,2}/);
  if (!m) return null;
  const n = Number(m[0]);
  return AI_S_LEVELS.indexOf(n) >= 0 ? n : null;
}

function aiNormFlow(v) {
  const t = String(v == null ? '' : v).trim();
  if (AI_FLOWS.indexOf(t) >= 0) return t;
  if (/不可控/.test(t)) return '不可控';
  if (/不流出/.test(t)) return '不流出';
  if (/厂内|内部|线内/.test(t)) return '厂内';
  if (/流出|客户|市场/.test(t)) return '流出';
  return '待确认';
}

/* 组装给模型的输入（结构化） */
function aiBuildPayload(op, q, historyRefs) {
  let summary = true;
  try { summary = (typeof setGet === 'function') ? setGet('ai.summarySources') !== false : true; } catch (e) { }
  const steps = (op.steps || []).filter(s => ['作业准备', '作业顺序', '作业结束', '安全'].indexOf(s.group) >= 0)
    .map(s => '【' + s.group + '】' + String(s.text || '').replace(/\n/g, ' ')).join(' ').slice(0, 900);
  const params = (op.paramList || []).map(p => p.name + '：' + p.value).join('；').slice(0, 400);
  return {
    工序号: op.opNo,
    工序名称: op.opName,
    零件名称: op.partName,
    设备: [op.equipName, op.equipNo].filter(v => v && v !== '未识别').join(' '),
    质量要求ID: q.id,
    质量要求: q.short || q.rawName,
    原始质量管理项目: q.rawName || q.name,
    规格值: q.spec || '',
    测定频度: q.freq || '',
    测定具: q.tool || '',
    记录及QC要点: q.record && q.record !== '-------' ? q.record : '',
    作业步骤摘要: steps,
    关键工艺参数: params,
    质量检验要求: (op.inspection && op.inspection !== '未识别') ? String(op.inspection).slice(0, 700) : '',
    历史PFMEA参考: (historyRefs && historyRefs.length) ? historyRefs.slice(0, 3) : '未参考历史PFMEA',
    /* AI 辅助行为设置：是否在分析前自动汇总来源依据。
       关闭时把来源片段与历史参考都置空，只发送工序与质量要求本身。 */
    来源依据: summary ? {
      作业指导票原文片段: (op.quote && op.quote !== '未识别') ? String(op.quote).slice(0, 600) : '',
      原文位置: op.srcLoc || '',
      来源版本: op.srcVersion || '',
      历史PFMEA参考: (historyRefs && historyRefs.length) ? historyRefs.slice(0, 3) : '未参考历史PFMEA'
    } : '未汇总（设置中已关闭“自动汇总来源依据”）'
  };
}

/* 从模型文本中提取 JSON（容忍 ```json 包裹与前后多余文字） */
function aiExtractJson(text) {
  const s = String(text || '').replace(/^\uFEFF/, '').trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : s;
  const start = body.indexOf('{');
  if (start < 0) throw new Error('返回内容不含 JSON');
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = start; i < body.length; i++) {
    const c = body[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  if (end < 0) throw new Error('返回内容 JSON 不完整');
  return JSON.parse(body.slice(start, end + 1));
}

const AI_BAD_PHRASES = /^(质量异常|产品不良|产品质量问题|不满足要求|可能不满足要求|不合格|异常|其他)$/;

/* 校验并拍平为“一行一个失效模式 + 一个主要原因” */
function aiFlatten(res, op, q) {
  const out = { rows: [], warnings: [], modes: 0 };
  const modes = (res && res.failureModes) || [];
  const docCorpus = [
    op.content, op.requirement, op.params, op.inspection, op.detection,
    (op.steps || []).map(s => s.text).join(' '), (op.paramList || []).map(p => p.name + p.value).join(' ')
  ].join(' ').replace(/\s+/g, '');

  modes.slice(0, 3).forEach(m => {
    const mode = String((m && m.mode) || '').trim();
    if (!mode || mode.length < 2 || AI_BAD_PHRASES.test(mode)) {
      if (mode) out.warnings.push('已丢弃空泛失效模式「' + mode + '」');
      return;
    }
    const effectRaw = String((m.effect) || '').trim();
    const effect = aiShortEffect(effectRaw);
    if (effectRaw && effect !== effectRaw) out.warnings.push('失效后果「' + effectRaw.slice(0, 24) + '」超出 16 字，已收敛为「' + effect + '」');
    const sVal = aiNormS(m && m.s);
    const flow = aiNormFlow(m && m.flow);
    const sBasis = String((m && m.sBasis) || '').trim().slice(0, 40);
    const needInfo = String((m && m.needInfo) || '').trim().slice(0, 60);
    if (sVal == null) out.warnings.push('失效模式「' + mode.slice(0, 12) + '」的 S 未能判定，已标记为待确认');
    const base = { mode, effect, s: sVal, flow, sBasis, needInfo };
    const causes = (m.causes || []).slice(0, 3);
    if (!causes.length) {
      out.rows.push(Object.assign({ cause: '待工程师确认', preventionCurrent: '', preventionSuggested: '', basis: '' }, base));
      out.modes++;
      return;
    }
    causes.forEach(c => {
      const cause = String((c && c.cause) || '').trim();
      if (!cause || cause.length < 3) return;
      let cur = String(c.preventionCurrent || '').trim();
      const basis = String(c.preventionBasis || '').trim();
      /* 现行控制必须有原文依据，否则降级为“建议新增” */
      let suggested = String(c.preventionSuggested || '').trim();
      if (cur) {
        const b = basis.replace(/\s+/g, '');
        if (!b || docCorpus.indexOf(b.slice(0, Math.min(12, b.length))) < 0) {
          suggested = (suggested ? suggested + '；' : '') + cur;
          cur = '';
          out.warnings.push('「' + cause.slice(0, 12) + '…」的现行控制缺少原文依据，已改列为建议新增措施');
        }
      }
      out.rows.push(Object.assign({ cause, preventionCurrent: cur, preventionSuggested: suggested, basis }, base));
    });
    out.modes++;
  });

  /* 区分度自检：整批 S 完全相同 → 提醒复核（不自动改值） */
  const svals = out.rows.map(r => r.s).filter(v => v != null);
  if (svals.length >= 3 && svals.every(v => v === svals[0])) {
    out.warnings.push('本次 ' + svals.length + ' 行的 S 建议值全部为 ' + svals[0] + '，请复核是否与各自失效后果相匹配');
  }
  if (out.rows.some(r => r.s === 10)) {
    out.warnings.push('存在 S=10 的建议值，请人工确认是否确有明确的人身安全或重大财产风险');
  }
  return out;
}

/* 单条质量要求的实时分析
   @returns {Promise<{ok, rows, model, modelName, usage, warnings, raw, error}>} */
async function aiAnalyzeRequirement(op, q, opts) {
  opts = opts || {};
  const ready = aiReady();
  if (!ready.ok) return { ok: false, code: ready.code, error: ready.reason };
  const act = ready.model;

  const messages = [
    { role: 'system', content: AI_SYSTEM_PROMPT },
    { role: 'user', content: '请分析以下工序与质量要求，输出指定 JSON：\n' + JSON.stringify(aiBuildPayload(op, q, opts.historyRefs), null, 1) }
  ];

  const t0 = Date.now();
  const r = await mdlChat(act, {
    messages: messages,
    temperature: act.temperature != null ? act.temperature : 0.2,
    maxTokens: act.maxTokens || 4096,
    timeoutMs: opts.timeoutMs || act.timeoutMs || 90000,
    onDelta: opts.onDelta
  });
  if (!r.ok) return { ok: false, code: r.code || 'call_failed', error: mdlScrub(r.error || '模型调用失败') };

  const text = r.text;
  let res;
  try {
    res = aiExtractJson(text);
  } catch (e) {
    return { ok: false, code: 'bad_format', error: '模型返回不是合法 JSON（' + e.message + '），未写入任何内容', raw: text.slice(0, 400) };
  }
  const flat = aiFlatten(res, op, q);
  if (!flat.rows.length) {
    return { ok: false, code: 'no_rows', error: '模型未给出可用的失效模式（可能依据不足），未写入任何内容', raw: text.slice(0, 400) };
  }
  return {
    ok: true,
    rows: flat.rows,
    warnings: flat.warnings,
    modes: flat.modes,
    model: act.model || act.id,
    modelName: act.label + (act.model ? '（' + act.model + '）' : ''),
    modelCfgId: act.id,
    usage: r.usage || null,
    tookMs: Date.now() - t0,
    raw: text.slice(0, 1200)
  };
}
