/* ============================================================
   models.js — 大模型配置（供应商/接口地址/密钥/参数）与调用适配
   ------------------------------------------------------------
   安全原则（本平台能力边界内的最高标准）：
   1) API Key 只在 sessionStorage（本标签页会话）中保存，不写 localStorage、
      不写任务数据 State.task、不写导出文件、不进 console/日志/错误提示；
   2) 页面刷新后自定义模型仍需重新输入密钥，关闭标签页即失效；
   3) 调用优先走 WorkBuddy 云服务（免密钥、由服务端注入凭证）；
      自定义 OpenAI 兼容接口只能由浏览器直连，界面明确提示跨域与网络风险，
      不宣称已做后端代理或安全加密存储；
   4) 任何错误信息在返回前都会把密钥字符串替换为 ***。
   ============================================================ */

const MDL_STORE = 'pfmea_models_v1';        /* 非敏感配置：localStorage */
const MDL_SECRET = 'pfmea_model_keys_v1';   /* 密钥：sessionStorage（仅本次会话） */
const MDL_ACTIVE = 'pfmea_active_model_v1'; /* 当前使用中的模型 */

const MDL_BUILTIN_ID = 'cloud:builtin';
const MDL_PROVIDERS = [
  { key: 'openai', label: 'OpenAI 兼容协议（/chat/completions）' }
];

/* ---------- 存储 ---------- */
function mdlReadAll() {
  try {
    const raw = localStorage.getItem(MDL_STORE);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}

function mdlWriteAll(list) {
  try {
    /* 双保险：即使调用方传入带 apiKey 的对象，也不写盘 */
    const safe = (list || []).map(m => {
      const c = Object.assign({}, m);
      delete c.apiKey; delete c.key; delete c.secret;
      return c;
    });
    localStorage.setItem(MDL_STORE, JSON.stringify(safe));
    return true;
  } catch (e) {
    console.warn('模型配置保存失败（浏览器存储不可用或已满）');
    return false;
  }
}

function mdlSecretMap() {
  try {
    const raw = sessionStorage.getItem(MDL_SECRET);
    return raw ? JSON.parse(raw) : {};
  } catch (e) { return {}; }
}
function mdlKeyGet(id) {
  const m = mdlSecretMap();
  return m[id] || '';
}
function mdlKeySet(id, key) {
  try {
    const m = mdlSecretMap();
    if (key) m[id] = String(key); else delete m[id];
    sessionStorage.setItem(MDL_SECRET, JSON.stringify(m));
    return true;
  } catch (e) { return false; }
}
function mdlKeyClear() {
  try { sessionStorage.removeItem(MDL_SECRET); } catch (e) { }
}
/* 掩码显示：仅保留末 4 位，不暴露长度以外的任何可用信息 */
function mdlMask(key) {
  const s = String(key || '');
  if (!s) return '';
  if (s.length <= 8) return '••••••••';
  return '••••••••••••' + s.slice(-4);
}
/* 把密钥从任意字符串中擦除（错误信息、日志出口统一过一遍） */
function mdlScrub(text) {
  let s = String(text == null ? '' : text);
  const keys = mdlSecretMap();
  Object.keys(keys).forEach(id => {
    const k = keys[id];
    if (k && k.length >= 6 && s.indexOf(k) >= 0) s = s.split(k).join('***');
  });
  return s;
}

/* ---------- 模型条目 ---------- */
function mdlNewId() { return 'm_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

function mdlBlank() {
  return {
    id: '', label: '', provider: 'openai',
    baseUrl: '', model: '',
    temperature: 0.2, timeoutMs: 60000, maxTokens: 2048,
    streaming: false,
    lastTest: null      /* {ok, at, ms, msg} */
  };
}

/* 内置云服务模型（免密钥），始终存在且不可删除。
   公开版未填写 config.js 的 endpoint 时，这里如实标注为未配置，
   避免用户以为可以直接用。 */
function mdlBuiltin() {
  const cfg = window.PFMEA_CLOUD || {};
  const configured = !!(cfg.endpoint && cfg.publishableKey);
  return {
    id: MDL_BUILTIN_ID,
    label: configured ? '云模型代理（免密钥）' : '云模型代理（未配置）',
    provider: 'workbuddy',
    builtin: true,
    baseUrl: '', model: window.PFMEA_AI_DEFAULT_MODEL || '',
    temperature: 0.2, timeoutMs: 90000, maxTokens: 4096,
    lastTest: null
  };
}

/* 全部可选模型：内置 + 自定义 */
function mdlAll() {
  const customs = mdlReadAll().map(m => Object.assign(mdlBlank(), m, { provider: 'openai' }));
  return [mdlBuiltin()].concat(customs);
}
function mdlGet(id) {
  if (!id) return null;
  if (id === MDL_BUILTIN_ID) {
    const clouds = mdlReadAll().filter(m => m.id === MDL_BUILTIN_ID);
    const b = mdlBuiltin();
    if (clouds.length && clouds[0].model) b.model = clouds[0].model;
    return b;
  }
  return mdlAll().find(m => m.id === id) || null;
}
function mdlSave(entry) {
  const e = Object.assign(mdlBlank(), entry);
  if (!e.id) e.id = mdlNewId();
  if (e.id === MDL_BUILTIN_ID) {
    /* 内置模型只保存“选中的云模型”，不保存密钥 */
    const list = mdlReadAll().filter(m => m.id !== MDL_BUILTIN_ID);
    list.unshift({ id: MDL_BUILTIN_ID, label: (window.PFMEA_CLOUD && window.PFMEA_CLOUD.endpoint) ? '云模型代理（免密钥）' : '云模型代理（未配置）', provider: 'workbuddy', model: e.model, lastTest: e.lastTest || null });
    mdlWriteAll(list);
    return e.id;
  }
  const list = mdlReadAll().filter(m => m.id !== e.id);
  list.push(e);
  mdlWriteAll(list);
  return e.id;
}
function mdlDelete(id) {
  if (id === MDL_BUILTIN_ID) return false;
  mdlWriteAll(mdlReadAll().filter(m => m.id !== id));
  mdlKeySet(id, '');
  if (mdlActiveId() === id) mdlSetActive(MDL_BUILTIN_ID);
  return true;
}

/* ---------- 当前使用中的模型 ---------- */
function mdlActiveId() {
  try { return localStorage.getItem(MDL_ACTIVE) || MDL_BUILTIN_ID; } catch (e) { return MDL_BUILTIN_ID; }
}
function mdlSetActive(id) {
  try { localStorage.setItem(MDL_ACTIVE, id || MDL_BUILTIN_ID); } catch (e) { }
}
/* 当前模型（含真实 model 名、是否已配置密钥），供 UI 与调用层使用 */
function mdlActive() {
  const id = mdlActiveId();
  const e = mdlGet(id) || mdlBuiltin();
  const out = {
    id: e.id, provider: e.provider, label: e.label || e.model || '未命名模型',
    baseUrl: e.baseUrl || '', model: e.model || '',
    temperature: e.temperature, timeoutMs: e.timeoutMs, maxTokens: e.maxTokens,
    builtin: !!e.builtin, hasKey: false, lastTest: e.lastTest || null
  };
  if (e.provider === 'workbuddy') {
    out.hasKey = true;   /* 云服务端侧注入 */
    out.model = e.model || (window.PFMEA_AI_DEFAULT_MODEL || '');
    out.label = (window.PFMEA_CLOUD && window.PFMEA_CLOUD.endpoint) ? '云模型代理' : '云模型代理（未配置）';
  } else {
    out.hasKey = !!mdlKeyGet(e.id);
  }
  return out;
}

/* ---------- 接口地址兼容（已含完整路径时不重复拼接） ---------- */
function mdlChatUrl(baseUrl) {
  let u = String(baseUrl || '').trim();
  if (!u) return '';
  u = u.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(u)) return u;              /* 完整路径原样使用 */
  const m = u.match(/^(https?:\/\/[^\/]+)(\/.*)?$/i);
  if (!m) return u;
  const path = m[2] || '';
  if (!path || path === '/') return u + '/v1/chat/completions'; /* 只给了域名 */
  if (/\/(v\d+[a-z]*|openai|compatible-mode\/v\d+)$/i.test(path)) return u + '/chat/completions';
  return u + '/chat/completions';
}

/* ---------- 统一的错误文本（不含密钥） ---------- */
function mdlHttpError(status, bodyText, url) {
  const body = String(bodyText || '').replace(/\s+/g, ' ').slice(0, 300);
  const tail = body ? '；服务端返回：' + body : '';
  if (status === 401 || status === 403) return '鉴权失败（HTTP ' + status + '）：API Key 无效、已过期或无该模型权限' + tail;
  if (status === 404) return '接口地址或模型不存在（HTTP 404）：请检查接口地址是否完整（需包含 /chat/completions 或其上级路径）、模型名称是否正确' + tail;
  if (status === 400 || status === 422) return '请求参数被服务端拒绝（HTTP ' + status + '）：多数情况为模型名称不存在或参数不被支持' + tail;
  if (status === 429) return '触发限流或额度不足（HTTP 429）' + tail;
  if (status >= 500) return '模型服务端错误（HTTP ' + status + '）' + tail;
  return '请求失败（HTTP ' + status + '）' + tail;
}

/* ---------- 真实调用：OpenAI 兼容接口（浏览器直连） ---------- */
async function mdlOpenAICall(entry, opts) {
  const key = mdlKeyGet(entry.id);
  if (!key) return { ok: false, code: 'no_key', error: '未配置 API Key：请在“模型配置”中填写该模型的密钥' };
  const url = mdlChatUrl(entry.baseUrl);
  if (!url) return { ok: false, code: 'no_url', error: '未填写接口地址' };
  const model = entry.model;
  if (!model) return { ok: false, code: 'no_model_name', error: '未填写模型名称' };

  const body = {
    model: model,
    messages: opts.messages,
    temperature: opts.temperature != null ? opts.temperature : 0.2,
    max_tokens: opts.maxTokens || 2048,
    stream: false
  };
  const ctrl = new AbortController();
  const tms = Math.max(3000, opts.timeoutMs || entry.timeoutMs || 60000);
  const timer = setTimeout(() => ctrl.abort(), tms);
  const t0 = Date.now();
  let resp;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
  } catch (e) {
    clearTimeout(timer);
    const aborted = e && (e.name === 'AbortError' || /abort/i.test(String(e.message)));
    if (aborted) return { ok: false, code: 'timeout', error: '请求超时（超过 ' + Math.round(tms / 1000) + ' 秒未返回），已中止' };
    const fileMode = (typeof location !== 'undefined' && location.protocol === 'file:');
    return {
      ok: false, code: 'network',
      error: '无法连接到接口地址：' + mdlScrub(e && e.message) +
        '。常见原因：①浏览器跨域（CORS）被服务端拒绝——本应用无后端代理，属于前端直连的固有限制，需服务端允许该来源（或使用支持浏览器调用的网关）；②地址不可达/被网络策略拦截；③HTTPS 页面调用 HTTP 接口被浏览器阻止' +
        (fileMode ? '；④当前页面以 file:// 方式打开，浏览器会阻止其直连外部或本地接口（跨域 + 私有网络访问策略），自定义模型在本地文件方式下基本不可用，请改用 WorkBuddy 云模型或通过已发布的应用地址访问' : '')
    };
  }
  clearTimeout(timer);
  const ms = Date.now() - t0;
  const text = await resp.text();
  if (!resp.ok) {
    const msg = mdlScrub(mdlHttpError(resp.status, text, url));
    return { ok: false, code: 'http_' + resp.status, status: resp.status, ms: ms, error: msg, raw: mdlScrub(text.slice(0, 300)) };
  }
  let json;
  try { json = JSON.parse(text); }
  catch (e) {
    return { ok: false, code: 'bad_json', status: resp.status, ms: ms, error: '返回内容不是合法 JSON（可能命中了登录页/网关错误页）：' + mdlScrub(text.slice(0, 160)) };
  }
  const choice = json && json.choices && json.choices[0];
  let content = choice && ((choice.message && choice.message.content) || choice.text);
  if (Array.isArray(content)) content = content.map(p => (p && (p.text || p.content)) || '').join('');
  if (typeof content !== 'string') {
    return { ok: false, code: 'bad_shape', status: resp.status, ms: ms, error: '返回格式异常：缺少 choices[0].message.content（该接口可能不是 OpenAI 兼容协议）', raw: mdlScrub(text.slice(0, 200)) };
  }
  return { ok: true, text: content, usage: json.usage || null, ms: ms, httpStatus: resp.status, url: url };
}

/* ---------- 真实调用：WorkBuddy 云服务（免密钥，服务端注入凭证） ---------- */
function mdlCloudReady() {
  const cfg = window.PFMEA_CLOUD || null;
  if (!window.WorkBuddyCloud || !window.WorkBuddyCloud.createWorkBuddyCloud) {
    return { ok: false, code: 'sdk_missing', error: '模型 SDK 未加载（需要联网加载 WorkBuddy 云服务 SDK）' };
  }
  if (!cfg || !cfg.endpoint || !cfg.publishableKey) {
    return { ok: false, code: 'not_configured', error: '云模型服务未配置：缺少 endpoint / publishableKey' };
  }
  return { ok: true };
}
let MDL_CLOUD_CLIENT = null;
function mdlCloudClient() {
  if (MDL_CLOUD_CLIENT) return MDL_CLOUD_CLIENT;
  const cfg = window.PFMEA_CLOUD;
  MDL_CLOUD_CLIENT = window.WorkBuddyCloud.createWorkBuddyCloud({
    endpoint: cfg.endpoint,
    oauthRelayBaseUrl: cfg.oauthRelayBaseUrl,
    publishableKey: cfg.publishableKey
  });
  return MDL_CLOUD_CLIENT;
}
async function mdlCloudModels(force) {
  if (MDL_CLOUD_MODELS && !force) return MDL_CLOUD_MODELS;
  const r = mdlCloudReady();
  if (!r.ok) { MDL_CLOUD_ERR = r.error; return []; }
  try {
    const list = await mdlCloudClient().llm.models.list();
    MDL_CLOUD_MODELS = (list || []).filter(m => m && m.disabled !== true && m.enabled !== false);
    MDL_CLOUD_ERR = MDL_CLOUD_MODELS.length ? '' : '云模型目录为空：当前应用未开通可用模型';
    return MDL_CLOUD_MODELS;
  } catch (e) {
    MDL_CLOUD_ERR = mdlCloudError(e);
    return [];
  }
}
let MDL_CLOUD_MODELS = null, MDL_CLOUD_ERR = '';

function mdlCloudError(e) {
  const code = (e && e.error && e.error.code) || (e && e.code) || '';
  const msg = (e && e.error && e.error.message) || (e && e.message) || String(e);
  const rid = (e && e.requestId) ? '（请求 ID：' + e.requestId + '）' : '';
  if (/^auth_/.test(code)) return '模型鉴权失败：调用来源未被允许（请通过已发布的应用地址访问，或检查云服务配置）' + rid;
  if (/^quota_/.test(code)) return '模型额度不足或触发限流：' + msg + rid;
  if (/^request_/.test(code)) return '模型请求参数不合法：' + msg + rid;
  if (/^gateway_|^model_/.test(code)) return '模型服务暂时不可用：' + msg + rid;
  if (/^internal_/.test(code)) return '模型服务内部错误：' + msg + rid;
  if (/AbortError|aborted|timeout/i.test(msg)) return '模型调用超时或已取消';
  return '模型调用失败：' + msg + rid;
}

async function mdlCloudCall(entry, opts) {
  const r = mdlCloudReady();
  if (!r.ok) return { ok: false, code: r.code, error: r.error };
  const model = entry.model || (window.PFMEA_AI_DEFAULT_MODEL || '');
  if (!model) return { ok: false, code: 'no_model', error: '未选择云服务模型' };
  const ctrl = new AbortController();
  const tms = Math.max(5000, opts.timeoutMs || entry.timeoutMs || 90000);
  const timer = setTimeout(() => ctrl.abort(), tms);
  const t0 = Date.now();
  let text = '', usage = null;
  try {
    for await (const chunk of mdlCloudClient().llm.chat.completions.create({
      model: model,
      messages: opts.messages,
      stream: true,
      stream_options: { include_usage: true },
      temperature: opts.temperature != null ? opts.temperature : 0.2,
      max_tokens: opts.maxTokens || undefined,
      signal: ctrl.signal
    })) {
      const d = chunk.choices && chunk.choices[0] && chunk.choices[0].delta;
      if (d && d.content) { text += d.content; if (opts.onDelta) { try { opts.onDelta(d.content); } catch (e) { } } }
      if (chunk.usage) usage = chunk.usage;
    }
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, code: (e && e.error && e.error.code) || 'call_failed', error: mdlCloudError(e) };
  }
  clearTimeout(timer);
  if (!text.trim()) return { ok: false, code: 'empty', error: '模型返回为空（未写入任何内容）' };
  return { ok: true, text: text, usage: usage, ms: Date.now() - t0 };
}

/* 统一入口：按当前模型 provider 选择通道 */
async function mdlChat(entry, opts) {
  if (!entry) return { ok: false, code: 'no_model', error: '未选择模型' };
  if (entry.provider === 'workbuddy') return mdlCloudCall(entry, opts);
  return mdlOpenAICall(entry, opts);
}

/* ---------- 测试连接（真实最小请求，不允许“看起来通过”） ---------- */
async function mdlTest(entry, keyOverride) {
  const e = Object.assign({}, entry);
  if (e.provider !== 'workbuddy' && keyOverride != null && keyOverride !== '') mdlKeySet(e.id, keyOverride);
  const t0 = Date.now();
  let res;
  if (e.provider === 'workbuddy') {
    const ok = await mdlCloudModels(true);
    if (!ok.length) {
      res = { ok: false, code: 'cloud_unavailable', error: MDL_CLOUD_ERR || '云模型目录不可用' };
    } else {
      const target = e.model || (ok[0] && ok[0].id);
      const exists = ok.some(m => m.id === target);
      if (!exists) {
        res = { ok: false, code: 'model_not_found', error: '该模型不在当前应用的可用目录中：' + target };
      } else {
        res = await mdlCloudCall(Object.assign({}, e, { model: target }), {
          messages: [{ role: 'system', content: 'ping' }, { role: 'user', content: 'ping' }],
          temperature: 0, maxTokens: 8, timeoutMs: Math.min(20000, e.timeoutMs || 20000)
        });
      }
    }
  } else {
    if (!String(e.baseUrl || '').trim()) {
      res = { ok: false, code: 'no_url', error: '未填写接口地址' };
    } else if (!String(e.model || '').trim()) {
      res = { ok: false, code: 'no_model_name', error: '未填写模型名称' };
    } else if (!mdlKeyGet(e.id) && !keyOverride) {
      res = { ok: false, code: 'no_key', error: '未填写 API Key' };
    } else {
      res = await mdlOpenAICall(e, {
        messages: [{ role: 'user', content: 'ping' }],
        temperature: 0, maxTokens: 8, timeoutMs: Math.min(20000, e.timeoutMs || 20000)
      });
    }
  }
  const ms = res.ms != null ? res.ms : (Date.now() - t0);
  const out = {
    ok: !!res.ok, ms: ms, at: nowStr(),
    msg: res.ok ? ('连接成功（HTTP ' + (res.httpStatus || 200) + '，' + ms + ' ms）' + (res.text ? '；模型返回：' + String(res.text).replace(/\s+/g, ' ').slice(0, 40) : ''))
      : mdlScrub(res.error || '连接失败'),
    url: res.url || (e.provider === 'workbuddy' ? '' : mdlChatUrl(e.baseUrl))
  };
  /* 只把结果元数据写盘（不含密钥） */
  const saved = mdlGet(e.id);
  if (saved) mdlSave(Object.assign({}, saved, { lastTest: { ok: out.ok, at: out.at, ms: ms, msg: out.msg } }));
  return out;
}
