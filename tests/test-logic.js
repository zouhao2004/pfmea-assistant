/* Node 端逻辑自测：在无 DOM 环境下加载解析/生成/校核/导出模块，跑真实数据 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dir = path.resolve(__dirname, '..');
const XLSX = require(path.join(dir, 'libs/xlsx.full.min.js'));
/* 导出用例会把工作簿落到磁盘。统一放系统临时目录，
   避免跑测试时在工程根目录留下示例 xlsx。 */
const TMP = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pfmea-logic-'));
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { } });

const store = {};
const stubEl = () => ({
  textContent: '', innerHTML: '', value: '', className: '', title: '', disabled: false,
  classList: { add() { }, remove() { }, toggle() { } },
  addEventListener() { }, querySelector: () => null, querySelectorAll: () => []
});
const sandbox = {
  console,
  XLSX,
  window: {},
  document: { getElementById: stubEl, querySelectorAll: () => [], addEventListener() { }, createElement: stubEl },
  localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; }, removeItem: k => { delete store[k]; } },
  toast: () => { },
  setTimeout, clearTimeout, File, Blob, Date, Math, JSON, Number, String, Array, Object, RegExp, Set, Map, isNaN, parseFloat, parseInt
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

/* version.js 提供 APP_VERSION / APP_VERSIONS（导出与设置页都要用），需先于 state.js 加载 */
const files = ['version.js', 'settings.js', 'state.js', 'quality.js', 'parsers.js', 'pfmea.js', 'check.js', 'export.js', 'samples.js'];
const src = files.map(f => fs.readFileSync(path.join(dir, 'js', f), 'utf8')).join('\n');
vm.runInContext(src + '\n;this.__api={State,newTask,saveTask,stats,parseTemplate,parsePfmeaSheet,generatePfmea,runCheck,missingCoreRoles,resolveColumns,roleText,cellValue,setCellValue,exportColumns,doExport,detectSpecial,numTokens,sim,makeSampleFiles,isUnrecognized,ROLE_LABEL,SRC_TYPE,' +
  'qrShortRequirement,qrApplyToOps,pfQualityItems,pfUnits,aiApplyToUnit,pfContentType,pfRowLocked,pfHistoryRefs,' +
  'versionFromFileName,resolveFileVersion,findVersion,taskMeta,SAMPLE_WI};', sandbox);
const api = sandbox.__api;
const SAMPLE_WI = api.SAMPLE_WI;

let pass = 0, fail = 0;
function ok(cond, msg, extra) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg + (extra ? '  → ' + extra : '')); }
}

(async () => {
  console.log('\n=== 1. 示例文件生成 ===');
  const samples = api.makeSampleFiles();
  ok(samples.length === 4, '生成 4 个示例文件');
  samples.forEach(s => console.log('    -', s.cat, s.file.name, s.file.size, 'B'));

  api.State.task = api.newTask('自测任务');
  const t = api.State.task;

  // 模拟 addFiles 的解析流程
  const rd = async (file) => Buffer.from(await file.arrayBuffer());

  console.log('\n=== 2. 解析作业指导票 ===');
  const wiFile = samples[0].file;
  const wiBuf = await rd(wiFile);
  let wb = XLSX.read(wiBuf, { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', blankrows: true, raw: false });
  const ops = sandbox.tableToOps(rows, '工作表「Sheet1」', wiFile.name, 'A/2');
  ok(ops.length === 4, '识别 4 道工序，实际 ' + ops.length);
  ok(ops[0].opNo === '010', '首工序号 = 010', ops[0] && ops[0].opNo);
  /* 期望值从 samples.js 的原始数据推导，避免示例数据脱敏后测试跟着失效 */
  const wiHeader = SAMPLE_WI[3];
  const wiFirst = SAMPLE_WI[4];
  const colIdx = name => wiHeader.indexOf(name);
  const wantName = String(wiFirst[colIdx('工序名称')]);
  const wantParam = String(wiFirst[colIdx('关键工艺参数及参数范围')]);
  const paramKey = wantParam.split(/[\s；;，,]/)[0];
  ok(ops[0].opName === wantName, '首工序名与示例数据一致', ops[0] && ops[0].opName);
  ok(paramKey && ops[0].params.indexOf(paramKey) >= 0, '参数按示例数据识别', ops[0] && ops[0].params);
  ok(/巡检/.test(ops[0].detection), '检测要求识别正确', ops[0] && ops[0].detection);
  ok(/停机/.test(ops[0].reaction), '异常处理识别正确', ops[0] && ops[0].reaction);
  ok(/1\.2±0\.1mm/.test(ops[0].requirement), '产品要求识别正确', ops[0] && ops[0].requirement);
  ok(ops[0].content.split('\n').length >= 4, '作业步骤多行保留', ops[0] && ops[0].content.replace(/\n/g, ' / '));
  ok(ops[0].srcLoc.includes('第5行'), '来源行号可追溯', ops[0] && ops[0].srcLoc);
  ok(ops[0].quote.length > 20, '原文依据保留');

  ops.forEach(o => { o.fileId = 'file1'; t.ops.push(o); });

  console.log('\n=== 3. 解析 PFMEA 模板 ===');
  const tplBuf = await rd(samples[1].file);
  wb = XLSX.read(tplBuf, { type: 'buffer' });
  let tpl;
  try { tpl = sandbox.parseTemplate(wb, samples[1].file.name); } catch (e) { ok(false, '模板解析', e.message); }
  if (tpl) {
    ok(tpl.headers.length >= 15, '模板列数 ' + tpl.headers.length);
    ok(tpl.headers[0] === '工序号', '第1列= 工序号', tpl.headers[0]);
    ok(tpl.headers[1] === '过程功能/要求', '第2列= 过程功能/要求', tpl.headers[1]);
    ok(tpl.roleCol.mode !== undefined, '失效模式列已映射');
    ok(tpl.roleCol.prevention !== undefined, '预防控制列已映射');
    ok(tpl.roleCol.detection !== undefined, '探测控制列已映射');
    ok(tpl.combined && tpl.combined.function !== undefined, '识别“功能/要求”合并列');
    ok(tpl.metaRows.length === 3, '上方说明区 3 行保留', String(tpl.metaRows.length));
    tpl.fileId = 'file2';
    t.fileId = 'file2';
    t.template = tpl;
  }

  console.log('\n=== 4. 解析历史 / 当前 PFMEA ===');
  const hisBuf = await rd(samples[2].file);
  const his = sandbox.parsePfmeaSheet(XLSX.read(hisBuf, { type: 'buffer' }), samples[2].file.name);
  ok(his.rows.length === 4, '历史PFMEA 4 行', String(his.rows.length));
  his.rows.forEach(r => { r._file = samples[2].file.name; r._fileId = 'f3'; r._version = 'A/1'; });
  t.historyRows = his.rows;
  const curBuf = await rd(samples[3].file);
  const cur = sandbox.parsePfmeaSheet(XLSX.read(curBuf, { type: 'buffer' }), samples[3].file.name);
  ok(cur.rows.length === 3, '当前PFMEA 3 行', String(cur.rows.length));
  cur.rows.forEach(r => { r._file = samples[3].file.name; r._fileId = 'f4'; r._version = 'B/0'; });
  t.currentRows = cur.rows;
  t.files = [
    { id: 'file1', name: samples[0].file.name, category: 'instruction', size: 100, version: 'A/2', status: 'ok', message: '' },
    { id: 'file2', name: samples[1].file.name, category: 'template', size: 100, version: '未标注', status: 'ok', message: '' },
    { id: 'f3', name: samples[2].file.name, category: 'history', size: 100, version: 'A/1', status: 'ok', message: '' },
    { id: 'f4', name: samples[3].file.name, category: 'current', size: 100, version: 'B/0', status: 'ok', message: '' }
  ];

  console.log('\n=== 5. 生成 PFMEA 骨架行（本地不产出失效模式） ===');
  const gen = sandbox.generatePfmea();
  ok(gen.length === 4, '每个工序单元一行，共 ' + gen.length + ' 行（示例指导票无质量管理项目表）');
  ok(gen.every(r => /待AI分析/.test(sandbox.roleText(r, 'mode'))), '失效模式一律为“（待AI分析）”，本地不生成结论');
  ok(gen.every(r => /待AI分析/.test(sandbox.roleText(r, 'cause'))), '起因/机理同样留待模型分析');
  ok(gen.every(r => r.srcType === 'doc' && !r.ai), '骨架行内容类型为“原文提取”，未伪装成 AI 结果');
  ok(!gen.some(r => r.srcType === 'his'), '历史 PFMEA 不再直接产出 PFMEA 行（仅作模型参考）');
  const op010 = gen.filter(r => sandbox.roleText(r, 'opNo') === '010');
  ok(op010[0].sources[0].loc.includes('第5行'), '来源位置记录包含原文行号');
  /* 本轮规则：主字段为短句（≤20 字），规格值/参数单独存放，不再塞进主字段 */
  const reqTxt = sandbox.roleText(op010[0], 'requirement');
  ok(reqTxt && reqTxt.length <= 20 && !/1\.2±0\.1mm/.test(reqTxt), '质量要求主字段为短句且不含参数（' + reqTxt.length + ' 字：' + reqTxt + '）');
  ok(/1\.2±0\.1mm/.test(String(op010[0].qSpec || '')), '原规格值未丢失，单独保存在规格值字段：' + String(op010[0].qSpec || '').slice(0, 30));
  /* 关键：S/O/D 必须留空 */
  const sevIdx = tpl.roleCol.sev, rpnIdx = tpl.roleCol.rpn;
  ok(gen.every(r => !r.values[sevIdx] && !r.values[rpnIdx]), 'S/O/D/RPN 全部留空');
  ok(gen.every(r => r.status === '待确认'), '全部行为待确认状态');
  /* 合并列输出 */
  const fnCell = sandbox.cellValue(op010[0], { idx: tpl.combined.function, role: 'function' });
  ok(fnCell && fnCell.length <= 20 && !/要求：/.test(fnCell), '合并列只输出简短质量要求（不再拼接功能+长描述）', fnCell.slice(0, 60));

  console.log('\n=== 5b. 模型结果写回（用模拟返回验证字段映射与保护） ===');
  const opA = t.ops[0];
  const qA = sandbox.pfUnits().find(u => u.op.id === opA.id).q;
  const fake = {
    ok: true,
    model: 'mock-model', modelName: 'Mock 模型', at: '2026-12-07 12:00',
    warnings: [],
    rows: [
      { mode: '示例尺寸超差', effect: '示例零件B松动导致密封不良', cause: '示例压力参数设定偏离 0.4~0.6 单位', preventionCurrent: '', preventionSuggested: '每班点检示例压力并记录', basis: '' },
      { mode: '示例尺寸超差', effect: '示例零件B松动导致密封不良', cause: '示例工具磨损未按周期更换', preventionCurrent: '', preventionSuggested: '', basis: '' },
      { mode: '示例零件C漏装', effect: '示例功能不良', cause: '物料混放导致漏装', preventionCurrent: '', preventionSuggested: '', basis: '' }
    ]
  };
  const ap = sandbox.aiApplyToUnit(opA, qA, fake);
  const aiRows = api.State.task.rows.filter(r => r.qid === qA.id);
  ok(ap.ok && aiRows.length === 3, '一个失效模式配一个主因 → 3 行（实际 ' + aiRows.length + '）');
  ok(aiRows.every(r => r.srcType === 'ai' && r.ai && r.ai.model === 'mock-model'), '写回行标注 AI 来源与模型');
  ok(aiRows.every(r => sandbox.pfContentType(r) === 'AI工程推理'), '内容类型 = AI工程推理');
  ok(aiRows.every(r => r.status === '待确认'), 'AI 结果不会自动变成“已人工确认”');
  ok(aiRows[0].ai.suggested.length > 0 && /原文未规定/.test(sandbox.roleText(aiRows[0], 'prevention')), '无原文依据的预防控制降级为“建议新增措施”');
  ok(aiRows.every(r => !r.values[sevIdx]), '模型未填 S/O/D');
  /* 已采纳行不被覆盖 */
  aiRows.forEach(r => { r.status = '已采纳'; r.ai.status = '已采纳'; });
  const ap2 = sandbox.aiApplyToUnit(opA, qA, fake);
  ok(ap2.ok === false && ap2.code === 'locked', '已人工处理的建议不会被重新生成覆盖');
  ok(api.State.task.rows.filter(r => r.qid === qA.id).length === 3, '锁定后行数不变');
  /* 恢复为骨架，供后续校核/导出使用 */
  api.State.task.rows = api.State.task.rows.filter(r => r.qid !== qA.id);
  const skel = sandbox.pfSkeletonRow ? null : null;
  const regenerated = sandbox.generatePfmea();
  ok(regenerated.length === 4, '重新生成回到 4 行骨架');

  console.log('\n=== 6. 一致性校核 ===');
  const issues = sandbox.runCheck();
  ok(issues.length > 0, '产生问题 ' + issues.length + ' 条');
  const types = [...new Set(issues.map(i => i.type))];
  issues.forEach(i => console.log('    [' + i.id + '] ' + i.target + ' | ' + i.type + ' | ' + i.opNo + ' | ' + i.desc.slice(0, 80)));
  console.log('    类型：', types.join(' / '));
  ok(types.includes('工序缺失'), '识别工序缺失');
  ok(types.includes('版本未同步风险'), '识别版本未同步风险');
  ok(issues.every(i => i.id && i.advice && i.status === '待人工确认'), '问题字段完整、状态默认待人工确认');
  ok(issues.every(i => i.loc), '每条问题有来源位置');
  /* 检索具体：040 打标在 PFMEA 中应存在，无依据工序应有 050（当前PFMEA） */
  const curIssues = issues.filter(i => i.target === '当前PFMEA');
  ok(curIssues.some(i => i.type === 'PFMEA无依据内容'), '当前PFMEA 的无依据工序被识别');
  ok(curIssues.some(i => i.type === '工序缺失'), '当前PFMEA 缺失工序被识别');

  console.log('\n=== 7. 导出 ===');
  const cols = sandbox.exportColumns();
  ok(cols.length >= tpl.headers.length, '导出列数 ' + cols.length);
  process.chdir(TMP);
  /* 浏览器版 SheetJS 无 fs，测试中用 writeFile 的等价实现落地文件 */
  XLSX.writeFile = (wb, fn) => fs.writeFileSync(path.join(TMP, fn), XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' }));
  /* 初稿导出已改为“以用户模板为母版、只写数据单元格”（twExportDraft，需真实 xlsx 字节，
     在浏览器端由 _flow.js 覆盖验证）；此处校验附件导出，确认不再重建工作簿 */
  const f1 = sandbox.doExport('appendix');
  ok(fs.existsSync(f1), '生成附件文件 ' + f1);
  const outWb = XLSX.read(fs.readFileSync(path.join(TMP, f1)), { type: 'buffer' });
  ok(outWb.SheetNames.join(',') === '来源依据与审核,校核问题清单,导出说明', '附件工作表：' + outWb.SheetNames.join(','));
  ok(outWb.SheetNames.indexOf('PFMEA初稿') < 0, '附件不再混入重建的“PFMEA初稿”工作表');
  const issueSheet = XLSX.utils.sheet_to_json(outWb.Sheets['校核问题清单'], { header: 1, defval: '' });
  ok(issueSheet.length - 2 === issues.length, '问题清单行数一致', issueSheet.length - 2 + ' vs ' + issues.length);
  const srcSheet = XLSX.utils.sheet_to_json(outWb.Sheets['来源依据与审核'], { header: 1, defval: '' });
  ok(srcSheet[1][11] === '来源类型', '来源表表头正确', String(srcSheet[1][11]));
  ok(srcSheet[1][6] === 'S建议值' && srcSheet[1][7] === '流出厂判断' && srcSheet[1][8] === 'S判定依据' && srcSheet[1][9] === 'S审核状态',
    '来源表含 S 建议值/流出厂判断/判定依据/审核状态四列（仅附件，不并入模板）');
  ok(srcSheet[1][3] === '质量要求ID', '来源表含质量要求ID列');
  const infoSheet = XLSX.utils.sheet_to_json(outWb.Sheets['导出说明'], { header: 1, defval: '' });
  const infoTxt = infoSheet.map(r => r.join(' ')).join('\n');
  ok(/模板|母版|数据单元格/.test(infoTxt) && /sessionStorage/.test(infoTxt), '导出说明写明“以模板为母版写入”与密钥处理方式');
  let draftErr = '';
  try { sandbox.doExport('draft'); } catch (e) { draftErr = e.message; }
  ok(/按模板导出/.test(draftErr), '旧“重建工作簿”入口已关闭并给出正确指引：' + draftErr);

  console.log('\n=== 8. 空文件 / 错误格式 / 未识别 ===');
  const fakeEmpty = { name: 'a.xlsx', size: 0, arrayBuffer: async () => Buffer.alloc(0) };
  try { await sandbox.parseInstructionFile({ id: 'x' }, fakeEmpty); ok(false, '空文件应报错'); }
  catch (e) { ok(/空|0 字节/.test(e.message), '空文件明确报错：' + e.message); }
  try { await sandbox.parseInstructionFile({ id: 'x' }, { name: 'a.doc', size: 10 }); ok(false, 'doc 应报错'); }
  catch (e) { ok(/不支持/.test(e.message), '.doc 明确报错：' + e.message); }
  try {
    const wb2 = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb2, XLSX.utils.aoa_to_sheet([['随便', '写的'], ['内容', '而已']]), 'S');
    const buf = XLSX.write(wb2, { bookType: 'xlsx', type: 'buffer' });
    await sandbox.parseInstructionFile({ id: 'x' }, { name: 'b.xlsx', size: buf.length, arrayBuffer: async () => buf });
    ok(false, '无关内容应报错');
  } catch (e) { ok(/未能识别|未识别到/.test(e.message), '无关内容明确报错：' + e.message.slice(0, 60)); }

  console.log('\n=== 9. 工具函数 ===');
  ok(/关键特性/.test(sandbox.detectSpecial('★关键特性 扭矩')), '特殊特性仅在标识时提取', sandbox.detectSpecial('★关键特性 扭矩'));
  ok(sandbox.detectSpecial('一般作业内容') === '', '无标识不臆造特殊特性');
  ok(sandbox.numTokens('扭矩 3.5±0.2N·m，保压10s').includes('3.5'), '参数 token 提取', sandbox.numTokens('扭矩 3.5±0.2N·m，保压10s').join(','));
  ok(sandbox.sim('示例工序一', '示例工序一') === 1, '相似度：完全相同=1');
  ok(sandbox.sim('气密检测', '气密测试工序') < 0.6, '相似度：不同名称 <0.6', sandbox.sim('气密检测', '气密测试工序').toFixed(2));
  ok(sandbox.missingCoreRoles().join(',') === 'step', '模板缺“过程步骤”列时被正确识别（示例模板无此列）', sandbox.missingCoreRoles().join(','));
  ok(cols.some(c => c.virtual && /过程步骤/.test(c.label)), '缺列字段以补充列形式导出');

  console.log('\n=== 10. 持久化（IndexedDB 多任务 + localStorage 索引） ===');
  /* 本沙箱没有 indexedDB，正好覆盖「IndexedDB 不可用」这一降级路径：
     任务清单与最近任务 id 必须同步落到 localStorage，绝不依赖页面内存。 */
  const ret = sandbox.saveTask(true);
  ok(ret === true, 'saveTask 同步入队成功（返回 true）');
  const idx = JSON.parse(store['pfmea_task_index_v1'] || '[]');
  ok(idx.length === 1, 'localStorage 写入任务索引：' + idx.length + ' 条');
  ok(idx[0] && idx[0].id === api.State.task.id, '索引里的任务 id 与当前任务一致');
  ok(idx[0].rowsCount === gen.length && idx[0].opsCount === api.State.task.ops.length,
    '索引含文件/工序/行数与待处理数（rows=' + idx[0].rowsCount + ', ops=' + idx[0].opsCount + ', pkg=' + idx[0].pkg + '）');
  ok(/^\d{4}-\d{2}-\d{2}T/.test(idx[0].updatedAt || ''), '索引含最近更新时间 ' + idx[0].updatedAt);
  ok(store['pfmea_last_task_v1'] === api.State.task.id, '记录「最近打开任务」id');
  ok(api.State.task.step >= 1, '任务带当前步骤字段 step=' + api.State.task.step);
  /* 再次保存应更新同一条而不是新增一条 */
  sandbox.saveTask(true);
  const idx2 = JSON.parse(store['pfmea_task_index_v1']);
  ok(idx2.length === 1, '重复保存不会产生重复任务条目（仍 ' + idx2.length + ' 条）');

  console.log('\n=== 11. 文件名日期版本号 ===');
  const vf = sandbox.versionFromFileName;
  ok((vf('示例工序票-010装配-26.10.20.pdf') || {}).value === '26.10.20', 'YY.MM.DD → 26.10.20');
  ok((vf('指导票2026.10.20.pdf') || {}).value === '2026.10.20', 'YYYY.MM.DD → 2026.10.20');
  ok((vf('指导票2026-10-20.xlsx') || {}).value === '2026-10-20', 'YYYY-MM-DD 原样保留分隔符');
  ok((vf('指导票20261020.docx') || {}).value === '20261020', 'YYYYMMDD 紧凑格式');
  ok(vf('示例工序票-010装配.pdf').ok === false, '零件/工序编号不被误判为日期');
  ok(vf('机种A12345678.pdf').ok === false, '机种流水号不被误判为日期');
  ok(vf('2026.13.45指导票.pdf').ok === false, '月份越界（13 月）判为不合法');
  ok(vf('2025.02.30指导票.pdf').ok === false, '不存在的日期（2 月 30 日）判为不合法');
  ok(sandbox.resolveFileVersion({ name: '无日期.pdf', version: 'A/2', versionEdited: true }, '26.10.20').value === 'A/2',
    '人工改过的版本号不被解析覆盖');
  ok(sandbox.resolveFileVersion({ name: '无日期.pdf', version: 'A/2', versionEdited: true }, '26.10.20', true).value === '26.10.20',
    '显式「重新识别」时才允许重新提取');
  ok(sandbox.resolveFileVersion({ name: '指导票26.10.20.pdf', version: '未识别' }, '').value === '26.10.20',
    '无人工值时用文件名日期');
  ok(sandbox.resolveFileVersion({ name: '无日期.pdf', version: '未识别' }, 'B/1').value === 'B/1',
    '文件名无日期时回退到正文版本串');
  ok(sandbox.resolveFileVersion({ name: '无日期.pdf', version: '未识别' }, '').value === '未识别',
    '都识别不到时给「未识别」而不是臆造');

  console.log('\n---------------------------------------');
  console.log('通过 ' + pass + ' / ' + (pass + fail) + (fail ? '，失败 ' + fail : '，全部通过'));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常', e); process.exit(2); });
