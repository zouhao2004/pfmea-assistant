/* ============================================================
   export.js — 导出
   主文件：以用户上传模板为母版写入（tplwrite.js，保留全部格式）
   附件：来源依据与审核 / 校核问题清单（独立工作簿，不并入模板）
   ============================================================ */
const NOTE_ROW = '【AI辅助初稿 · 需人工审核】本文件由 PFMEA智能分析助手 生成，非最终批准版本；S 严重度为 AI 建议值（须工程师确认或修改），O / D / AP / RPN 未自动评分，须由工程师评定。';

function exportColumns() {
  const tpl = tplInfo();
  const cols = [];
  tpl.headers.forEach((h, i) => cols.push({ idx: i, label: h || ('列' + (i + 1)), role: tpl.colRoles[i] || '' }));
  missingCoreRoles().forEach(role => {
    if (role === 'requirement' && reqInCombined(tpl)) return;
    cols.push({ virtual: true, role: role, label: ROLE_LABEL[role] + '（模板缺列·补充）' });
  });
  return cols;
}

function buildSourceSheet(wb) {
  const t = State.task;
  const head = ['序号', '工序号', '过程步骤', '质量要求ID', '潜在失效模式', '潜在失效后果',
    'S建议值', '流出厂判断', 'S判定依据', 'S审核状态',
    '内容类型', '来源类型', '来源文件 / 依据', '版本', '位置 / 条款',
    '原文摘要', '参考历史PFMEA行', 'AI模型 / 生成时间', '审核状态', '人工审核意见'];
  const aoa = [[NOTE_ROW], head];
  t.rows.forEach((r, i) => {
    const srcs = (r.sources && r.sources.length) ? r.sources : [{ type: 'doc', file: '', version: '', loc: '', quote: '' }];
    const g = pfSugOf(r);
    const sVal = pfSText(r);
    srcs.forEach((s, k) => {
      aoa.push([
        i + 1, roleText(r, 'opNo') || r.opNo, roleText(r, 'step'), r.qid || '', roleText(r, 'mode'), roleText(r, 'effect'),
        k === 0 ? (sVal || '') : '', k === 0 ? (g ? (g.flow || '待确认') : '') : '',
        k === 0 ? (g && g.basis ? g.basis : '') : '', k === 0 ? (g ? pfSStatusText(r) : '') : '',
        pfContentType(r), SRC_TYPE[s.type] || s.type || '', s.file || '', s.version || '', s.loc || '',
        s.quote || '', s.refRow || '',
        r.ai ? ((r.ai.modelName || r.ai.model) + ' / ' + r.ai.at) : '',
        k === 0 ? r.status : '', k === 0 ? (r.comment || '') : ''
      ]);
    });
  });
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 6 }, { wch: 9 }, { wch: 16 }, { wch: 14 }, { wch: 22 }, { wch: 22 },
    { wch: 9 }, { wch: 11 }, { wch: 34 }, { wch: 14 },
    { wch: 12 }, { wch: 16 }, { wch: 24 }, { wch: 12 }, { wch: 22 }, { wch: 50 }, { wch: 12 }, { wch: 26 }, { wch: 10 }, { wch: 24 }];
  XLSX.utils.book_append_sheet(wb, ws, '来源依据与审核');
}

function buildIssueSheet(wb) {
  const t = State.task;
  const head = ['问题编号', '问题类型', '工序号', '问题描述', '作业指导票原文', 'PFMEA对应内容',
    '来源位置', '建议核查方向', '处理状态', '人工审核意见', '校核对象', '判定倾向'];
  const aoa = [[NOTE_ROW], head];
  t.issues.forEach(is => {
    aoa.push([is.id, is.type, is.opNo, is.desc, is.opQuote, is.pfmeaText, is.loc, is.advice, is.status, is.comment || '', is.target || '', is.level || '']);
  });
  if (!t.issues.length) aoa.push(['—', '（本次校核未发现问题）', '', '', '', '', '', '', '', '', '', '']);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 10 }, { wch: 20 }, { wch: 9 }, { wch: 44 }, { wch: 40 }, { wch: 40 }, { wch: 24 }, { wch: 34 }, { wch: 14 }, { wch: 24 }, { wch: 10 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(wb, ws, '校核问题清单');
}

function buildInfoSheet(wb, kind) {
  const t = State.task, s = stats();
  const tpl = t.template;
  const aoa = [
    ['PFMEA智能分析助手 — 导出说明'],
    [''],
    ['任务名称', t.name],
    ['导出时间', nowStr()],
    ['导出类型', kind === 'issues' ? '一致性校核问题清单' : kind === 'appendix' ? '附件：来源依据与审核（独立工作簿，不并入企业模板）' : '完整结果（初稿+来源依据+问题清单）'],
    ['工具版本', 'v' + APP_VERSION],
    [''],
    ['【重要声明】'],
    [NOTE_ROW],
    ['AI 输出仅为辅助初稿，所有失效模式、原因、控制措施的最终确认与风险评级由工程师负责。'],
    [''],
    ['【本次数据统计】'],
    ['已上传文件数', s.files],
    ['已识别工序数', s.ops],
    ['PFMEA建议行数', s.rows],
    ['待确认行数', s.rowsPending],
    ['已采纳行数', s.rowsAdopted],
    ['已驳回行数', s.rowsRejected],
    ['S 建议值已给出', (t.rows || []).filter(r => !!pfSText(r)).length + ' 行（其中已人工确认/修改 ' + (t.rows || []).filter(pfSHuman).length + ' 行）'],
    ['疑似问题数', s.issues],
    [''],
    ['【模板信息】'],
    ['模板文件', tpl ? (tpl.fileName || '') : '（未使用模板）'],
    ['模板工作表', tpl ? tpl.sheetName : ''],
    ['模板列数', tpl ? tpl.headers.length : 0],
    ['模板列名（按顺序）', tpl ? tpl.headers.join(' | ') : ''],
    ['补充列（模板缺失的核心字段，仅本文件末尾追加）', (function () {
      if (!tpl) return '';
      const extra = exportColumns().filter(c => c.virtual).map(c => c.label);
      return extra.length ? extra.join(' | ') : '无（模板已含全部核心字段）';
    })()],
    ['审核列', kind === 'appendix'
      ? '审核状态与人工审核意见见本文件“来源依据与审核”表。PFMEA 初稿本体的审核状态不建议写入企业模板（保持模板列不变）。'
      : '审核状态与人工审核意见见“来源依据与审核”表。'],
    [''],
    ['【格式保真说明】'],
    ['本附件为辅助追溯材料，按数据表形式生成，不含企业模板格式。'],
    ['PFMEA 初稿主文件不在此工作簿中生成，而是“以用户上传模板为母版、只在数据单元格写入”，完整保留模板的列宽行高、合并单元格、字体边框底色、打印设置、页眉页脚与其他工作表。'],
    [''],
    ['【S 严重度说明】'],
    ['取值来源', 'S 由大模型依据“潜在失效后果”给出建议值（1/3/5/7/8/9/10），只作为初评参考；判定时只看后果，不因现场有全检、防错或报警功能而降级。'],
    ['判定顺序', '安全/重大财产→10；流出厂且整机主要功能完全丧失→9；流出厂且主要性能下降→8；仅厂内装配受阻/返工→7；仅本工序可返修不流出→5；仅轻微操作或外观→3；无影响→1。'],
    ['写入位置', 'PFMEA 主文件只把页面最终 S 数值写入模板原有的 S 列（不新增列、不改格式）；“流出厂判断 / S判定依据 / S审核状态”只出现在本附件与页面审核明细中，不写入企业模板。'],
    ['人工确认', '页面可下拉修改 S 并标记“已人工修改”，或点“确认”标记“已人工确认”；重新生成若会覆盖人工结论，系统会先二次确认。'],
    [''],
    ['【来源类型说明】'],
    ['作业指导票直接提取', '内容直接来自作业指导票原文，可追溯到文件/版本/页码。'],
    ['AI工程推理', '潜在失效模式/后果/起因由企业大模型实时分析生成，界面与“来源依据”表均记录模型名称与生成时间；未经工程师确认前一律为“待确认”。'],
    ['历史案例参考', '历史 PFMEA 仅作为模型参考输入，不直接产出 PFMEA 行；是否适用由工程师判断。'],
    [''],
    ['【数据流向说明】'],
    ['文件解析', '全部在本机浏览器内完成，文件本身不上传。'],
    ['AI 分析', '点击“AI 分析”时，仅将当前工序的作业步骤摘要、质量要求、规格值、测定频度、测定具等结构化文本发送至所选模型服务，用于生成失效分析建议；不发送原始文件。'],
    ['密钥管理', '选择 WorkBuddy 云模型时凭证由云服务端注入，前端不保存任何 Key；自定义 OpenAI 兼容接口的 API Key 仅保存在本次浏览器会话（sessionStorage）中，不写入任务数据、不写入任何导出文件、不在日志或错误提示中输出明文。']
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 26 }, { wch: 90 }];
  XLSX.utils.book_append_sheet(wb, ws, '导出说明');
}

/* 列宽（仅用于界面表格列的最小宽度估算，不影响导出模板列宽） */
function colWidth(label, role) {
  const l = (label || '') + '';
  let w = Math.max(9, Math.min(38, l.length * 2 + 3));
  if (['mode', 'effect', 'cause', 'prevention', 'detection', 'function', 'requirement'].includes(role)) w = Math.max(w, 22);
  if (['opNo', 'sev', 'occ', 'det', 'rpn', 'ap', 'cls'].includes(role)) w = Math.max(7, Math.min(w, 9));
  return w;
}

/* ============================================================
   主导出：基于用户模板写入（保真）
   ============================================================ */
async function exportTemplateDraft() {
  const res = await twExportDraft();
  State.task.lastExport = {
    fname: res.fname, at: res.at, rows: res.rowsWritten,
    report: res.report.map(r => ({ label: r.label, ok: r.ok, note: r.note })),
    warnings: res.warnings
  };
  saveTask();
  return res;
}

/* ============================================================
   附件：来源依据与审核 / 问题清单 / 说明（独立工作簿）
   ============================================================ */
function buildAppendixWorkbook() {
  const wb = XLSX.utils.book_new();
  buildSourceSheet(wb);
  buildIssueSheet(wb);
  buildInfoSheet(wb, 'appendix');
  wb.Props = { Title: 'PFMEA智能分析助手附件（来源依据与审核）', Subject: State.task.name, Author: 'PFMEA智能分析助手', CreatedDate: new Date() };
  const base = (State.task.template && State.task.template.fileName ? State.task.template.fileName.replace(/\.[^.]+$/, '') : State.task.name || 'PFMEA任务').replace(/[\\\/:*?"<>|]/g, '_').slice(0, 40);
  const fname = base + '_附件_来源依据与审核_' + fileStamp() + '.xlsx';
  XLSX.writeFile(wb, fname, { compression: true });
  return fname;
}

function exportIssuesOnly() {
  const t = State.task;
  if (!t.issues.length && !t.checkRunAt) throw new Error('尚未运行一致性校核，请先在“一致性校核”步骤运行校核。');
  const wb = XLSX.utils.book_new();
  buildIssueSheet(wb);
  buildInfoSheet(wb, 'issues');
  const base = (t.template && t.template.fileName ? t.template.fileName.replace(/\.[^.]+$/, '') : t.name || 'PFMEA任务').replace(/[\\\/:*?"<>|]/g, '_').slice(0, 40);
  const fname = base + '_校核问题清单_' + fileStamp() + '.xlsx';
  XLSX.writeFile(wb, fname, { compression: true });
  return fname;
}

/* 兼容旧入口 */
function doExport(kind) {
  if (kind === 'issues') return exportIssuesOnly();
  if (kind === 'appendix' || kind === 'full') return buildAppendixWorkbook();
  throw new Error('请使用“按模板导出”生成 PFMEA 初稿');
}
