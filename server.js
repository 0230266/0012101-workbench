'use strict';
/**
 * 多模型 AI 工作台 · 本地服务
 * 纯 Node.js 实现，无第三方依赖（需 Node 20+）
 * 支持 OpenAI 兼容 / Anthropic / Google Gemini 三类接口，流式输出
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const CONFIG_PATH = path.join(__dirname, 'config.json');
// 单次上游请求的最长等待时间；超时后中断并提示，避免连接一直挂着
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 180000);
// 上下文预算（字符）：对话很长时只发送最近的部分，避免越聊越贵、甚至超出模型上限
const CONTEXT_CHARS = Number(process.env.CONTEXT_CHARS || 60000);
// 只接受本机页面发起的跨域请求，挡住其它网页借用本地服务
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/* ------------------------------------------------------------------ */
/* 服务商目录                                                           */
/* ------------------------------------------------------------------ */
const PROVIDERS = [
  {
    id: 'openai', name: 'OpenAI', kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano', 'o4-mini'],
  },
  {
    id: 'anthropic', name: 'Anthropic Claude', kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    models: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5'],
  },
  {
    id: 'gemini', name: 'Google Gemini', kind: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    keyUrl: 'https://aistudio.google.com/apikey',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'],
  },
  {
    id: 'deepseek', name: 'DeepSeek', kind: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'zhipu', name: '智谱 GLM', kind: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    keyUrl: 'https://bigmodel.cn/usercenter/apikeys',
    models: ['glm-4.6', 'glm-4.5', 'glm-4.5-air', 'glm-4-flash'],
  },
  {
    id: 'moonshot', name: '月之暗面 Kimi', kind: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    models: ['kimi-k2-0905-preview', 'kimi-k2-turbo-preview', 'moonshot-v1-32k'],
  },
  {
    id: 'dashscope', name: '阿里通义千问', kind: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    keyUrl: 'https://bailian.console.aliyun.com/',
    models: ['qwen3-max', 'qwen-plus', 'qwen-turbo', 'qwen3-coder-plus'],
  },
  {
    id: 'siliconflow', name: '硅基流动', kind: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    models: ['deepseek-v3.2', 'Qwen/Qwen3-235B-A22B-Instruct-2507', 'moonshotai/Kimi-K2-Instruct'],
  },
  {
    id: 'openrouter', name: 'OpenRouter', kind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/settings/keys',
    models: ['openai/gpt-4o', 'anthropic/claude-sonnet-4.5', 'google/gemini-2.5-pro', 'deepseek/deepseek-chat'],
  },
  {
    id: 'ollama', name: 'Ollama 本地', kind: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    allowEmptyKey: true,
    keyUrl: 'https://ollama.com/',
    models: ['qwen3:8b', 'llama3.2', 'deepseek-r1:7b'],
  },
  {
    id: 'custom', name: '自定义（OpenAI 兼容）', kind: 'openai',
    baseUrl: '',
    allowEmptyKey: true,
    models: [],
  },
];

const CONFIG_CACHE = { mtime: 0, data: {} };

function loadConfig() {
  try {
    const st = fs.statSync(CONFIG_PATH);
    // 文件没变就直接用缓存：原来每个请求都要读盘，/api/providers 一次读 11 遍
    if (st.mtimeMs === CONFIG_CACHE.mtime) return CONFIG_CACHE.data;
    const data = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    CONFIG_CACHE.data = data && typeof data === 'object' ? data : {};
    CONFIG_CACHE.mtime = st.mtimeMs;
    return CONFIG_CACHE.data;
  } catch {
    CONFIG_CACHE.data = {};
    CONFIG_CACHE.mtime = 0;
    return {};
  }
}

function providerConfigKey(pid) {
  const cfg = loadConfig();
  const k = cfg && cfg.providers && cfg.providers[pid] && cfg.providers[pid].apiKey;
  return typeof k === 'string' && k.trim() ? k.trim() : '';
}

// config.json 里的 baseUrl 也认：原来只认 apiKey，写了 baseUrl 等于白写
function providerConfigBase(pid) {
  const cfg = loadConfig();
  const b = cfg && cfg.providers && cfg.providers[pid] && cfg.providers[pid].baseUrl;
  return typeof b === 'string' && b.trim() ? b.trim() : '';
}

/* ------------------------------------------------------------------ */
/* 通用工具                                                             */
/* ------------------------------------------------------------------ */
function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end(body);
}

function normBase(u) {
  let s = String(u || '').trim();
  while (s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

// Base URL 只放行 http/https、不带账号密码，避免被塞进 file:// 之类的地址
function checkBaseUrl(base) {
  if (!base) return '请先填写 Base URL';
  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    return 'Base URL 不是合法地址';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'Base URL 只支持 http / https';
  }
  if (parsed.username || parsed.password) {
    return 'Base URL 不要带账号密码，密钥请填在 API Key 里';
  }
  return '';
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // 命令行 / 本机脚本没有 Origin，放行
  if (ALLOWED_ORIGINS.has(origin)) return true;
  // 端口换了（PORT=8788）时仍认本机地址
  try {
    const o = new URL(origin);
    return (o.hostname === '127.0.0.1' || o.hostname === 'localhost') && o.protocol === 'http:';
  } catch {
    return false;
  }
}

// 带超时的 fetch：同时保留调用方传入的中断信号
async function fetchWithTimeout(url, opts) {
  const ac = new AbortController();
  const timer = setTimeout(() => {
    try { ac.abort(new Error('上游超时，超过 ' + Math.round(UPSTREAM_TIMEOUT_MS / 1000) + ' 秒没有响应')); } catch { /* noop */ }
  }, UPSTREAM_TIMEOUT_MS);
  const outer = opts && opts.signal;
  const onOuterAbort = () => { try { ac.abort(new Error('已停止生成')); } catch { /* noop */ } };
  if (outer) {
    if (outer.aborted) onOuterAbort();
    else outer.addEventListener('abort', onOuterAbort, { once: true });
  }
  try {
    return await fetch(url, { ...opts, signal: ac.signal });
  } finally {
    clearTimeout(timer);
    if (outer) outer.removeEventListener('abort', onOuterAbort);
  }
}

// 429 / 5xx 退避重试一次；此时还没开始读流，重试不会产生重复输出
async function fetchUpstream(url, opts) {
  let resp = await fetchWithTimeout(url, opts);
  if (resp.status === 429 || resp.status >= 500) {
    const retryAfter = Number(resp.headers.get('retry-after'));
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 5000) : 800;
    await resp.text().catch(() => '');
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    resp = await fetchWithTimeout(url, opts);
  }
  return resp;
}

function readJson(req, limitBytes = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function extractError(text) {
  if (!text) return '';
  try {
    const j = JSON.parse(text);
    const e = j.error || j;
    if (typeof e === 'string') return e;
    return e.message || e.msg || e.detail || JSON.stringify(j).slice(0, 500);
  } catch {
    return String(text).slice(0, 500);
  }
}

function sseInit(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
}

function sseSend(res, obj) {
  try {
    res.write('data: ' + JSON.stringify(obj) + '\n\n');
  } catch {
    /* client gone */
  }
}

function sendDelta(res, text, stats) {
  if (!text) return;
  if (!stats.ttft) stats.ttft = Date.now() - stats.t0;
  sseSend(res, { type: 'delta', text });
}

function sendReasoning(res, text, stats) {
  if (!text) return;
  if (!stats.ttft) stats.ttft = Date.now() - stats.t0;
  sseSend(res, { type: 'reasoning', text });
}

/* ------------------------------------------------------------------ */
/* 上游流式解析                                                         */
/* ------------------------------------------------------------------ */
async function consumeSSE(resp, onObj, signal) {
  if (!resp.body) throw new Error('上游返回为空');
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for await (const chunk of resp.body) {
      buf += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (!line || line.startsWith(':') || !line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === '[DONE]') return;
        let obj;
        try { obj = JSON.parse(data); } catch { continue; }
        onObj(obj);
      }
    }
    const tail = buf.trim();
    if (tail.startsWith('data:')) {
      const data = tail.slice(5).trim();
      if (data && data !== '[DONE]') {
        try { onObj(JSON.parse(data)); } catch { /* ignore */ }
      }
    }
  } catch (e) {
    if (signal && signal.aborted) return;
    throw e;
  }
}

/* ------------------------------------------------------------------ */
/* 消息格式转换                                                         */
/* ------------------------------------------------------------------ */
function cleanMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content }));
}

// 上下文预算：按字符从最旧的消息往前丢，system 单独传不占预算；最后一条始终保留
function trimForContext(messages, budget = CONTEXT_CHARS) {
  const list = cleanMessages(messages);
  if (!list.length) return list;
  let total = 0;
  let cut = list.length;
  for (let i = list.length - 1; i >= 0; i--) {
    if (total + list[i].content.length > budget && cut < list.length) break;
    total += list[i].content.length;
    cut = i;
  }
  const kept = list.slice(cut);
  // 截断后开头若是 assistant，丢掉，免得有的上游对首条角色挑剔
  while (kept.length > 1 && kept[0].role !== 'user') kept.shift();
  return kept;
}

function toAnthropicMessages(messages) {
  const out = [];
  for (const m of cleanMessages(messages)) {
    if (out.length && out[out.length - 1].role === m.role) {
      out[out.length - 1].content += '\n\n' + m.content;
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  if (!out.length) out.push({ role: 'user', content: '你好' });
  if (out[0].role === 'assistant') out.unshift({ role: 'user', content: '继续' });
  return out;
}

function toGeminiContents(messages) {
  const out = [];
  for (const m of cleanMessages(messages)) {
    const role = m.role === 'assistant' ? 'model' : 'user';
    if (out.length && out[out.length - 1].role === role) {
      out[out.length - 1].parts.push({ text: m.content });
    } else {
      out.push({ role, parts: [{ text: m.content }] });
    }
  }
  if (!out.length || out[0].role !== 'user') out.unshift({ role: 'user', parts: [{ text: '你好' }] });
  return out;
}

/* ------------------------------------------------------------------ */
/* 三个上游适配器                                                       */
/* ------------------------------------------------------------------ */
async function streamOpenAI(opts, res, stats, signal) {
  const { baseUrl, apiKey, model, messages, temperature, maxTokens, system } = opts;
  const url = normBase(baseUrl) + '/chat/completions';
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = 'Bearer ' + apiKey;

  const msgs = cleanMessages(messages);
  // 系统提示词对 OpenAI 兼容通道同样生效（原来只传给了 Claude / Gemini）
  if (system && String(system).trim()) msgs.unshift({ role: 'system', content: String(system).trim() });
  // o1/o3/o4 等推理模型只认 max_completion_tokens，且不接受 temperature
  const isReasoning = /^(o1|o3|o4|gpt-5)/i.test(String(model || ''));

  const base = { model, messages: msgs };
  if (typeof temperature === 'number' && Number.isFinite(temperature) && !isReasoning) base.temperature = temperature;
  if (maxTokens) {
    if (isReasoning) base.max_completion_tokens = maxTokens;
    else base.max_tokens = maxTokens;
  }

  let resp = await fetchUpstream(url, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({ ...base, stream: true, stream_options: { include_usage: true } }),
  });

  // 部分兼容网关不认识 stream_options，去掉后重试一次
  if (resp.status === 400 || resp.status === 422) {
    await resp.text().catch(() => '');
    resp = await fetchWithTimeout(url, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({ ...base, stream: true }),
    });
  }

  if (!resp.ok) {
    throw new Error(extractError(await resp.text().catch(() => '')) || `HTTP ${resp.status}`);
  }

  await consumeSSE(resp, (obj) => {
    if (obj.error) throw new Error(extractError(JSON.stringify(obj)));
    const ch = obj.choices && obj.choices[0];
    if (ch) {
      const d = ch.delta || {};
      let text = '';
      if (typeof d.content === 'string') text = d.content;
      else if (Array.isArray(d.content)) text = d.content.map((x) => (x && x.text) || '').join('');
      if (text) sendDelta(res, text, stats);
      const r = d.reasoning_content || d.reasoning;
      if (typeof r === 'string' && r) sendReasoning(res, r, stats);
    }
    if (obj.usage) {
      stats.usage = {
        input: obj.usage.prompt_tokens,
        output: obj.usage.completion_tokens,
        total: obj.usage.total_tokens,
      };
    }
  }, signal);
}

async function streamAnthropic(opts, res, stats, signal) {
  const { baseUrl, apiKey, model, messages, temperature, maxTokens, system } = opts;
  const url = normBase(baseUrl) + '/messages';
  const payload = {
    model,
    max_tokens: maxTokens || 4096,
    stream: true,
    messages: toAnthropicMessages(messages),
  };
  if (system && String(system).trim()) payload.system = String(system);
  if (typeof temperature === 'number' && Number.isFinite(temperature)) {
    payload.temperature = Math.max(0, Math.min(1, temperature));
  }

  const resp = await fetchUpstream(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    signal,
    body: JSON.stringify(payload),
  });
  if (!resp.ok) throw new Error(extractError(await resp.text().catch(() => '')) || `HTTP ${resp.status}`);

  await consumeSSE(resp, (ev) => {
    if (ev.type === 'content_block_delta') {
      const d = ev.delta || {};
      if (d.type === 'text_delta' && d.text) sendDelta(res, d.text, stats);
      else if (d.type === 'thinking_delta' && d.thinking) sendReasoning(res, d.thinking, stats);
    } else if (ev.type === 'message_start') {
      const u = ev.message && ev.message.usage;
      if (u) {
        stats.usage = { input: u.input_tokens, output: u.output_tokens || 0, total: (u.input_tokens || 0) + (u.output_tokens || 0) };
      }
    } else if (ev.type === 'message_delta') {
      const u = ev.usage;
      if (u && typeof u.output_tokens === 'number') {
        stats.usage = {
          input: (stats.usage && stats.usage.input) || 0,
          output: u.output_tokens,
          total: ((stats.usage && stats.usage.input) || 0) + u.output_tokens,
        };
      }
    } else if (ev.type === 'error') {
      throw new Error((ev.error && ev.error.message) || '上游返回错误');
    }
  }, signal);
}

async function streamGemini(opts, res, stats, signal) {
  const { baseUrl, apiKey, model, messages, temperature, maxTokens, system } = opts;
  // key 放请求头，别塞进 URL：查询串会进代理日志、Referer 和浏览器历史
  const url =
    normBase(baseUrl) +
    '/models/' + encodeURIComponent(model) +
    ':streamGenerateContent?alt=sse';

  const payload = { contents: toGeminiContents(messages) };
  if (system && String(system).trim()) payload.systemInstruction = { parts: [{ text: String(system) }] };
  const gc = {};
  if (typeof temperature === 'number' && Number.isFinite(temperature)) gc.temperature = temperature;
  if (maxTokens) gc.maxOutputTokens = maxTokens;
  if (Object.keys(gc).length) payload.generationConfig = gc;

  const resp = await fetchUpstream(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    signal,
    body: JSON.stringify(payload),
  });
  if (!resp.ok) throw new Error(extractError(await resp.text().catch(() => '')) || `HTTP ${resp.status}`);

  await consumeSSE(resp, (obj) => {
    if (obj.error) throw new Error(extractError(JSON.stringify(obj)));
    const cand = obj.candidates && obj.candidates[0];
    if (cand && cand.content && Array.isArray(cand.content.parts)) {
      for (const part of cand.content.parts) {
        if (!part || typeof part.text !== 'string') continue;
        if (part.thought) sendReasoning(res, part.text, stats);
        else sendDelta(res, part.text, stats);
      }
    }
    if (obj.usageMetadata) {
      stats.usage = {
        input: obj.usageMetadata.promptTokenCount,
        output: obj.usageMetadata.candidatesTokenCount,
        total: obj.usageMetadata.totalTokenCount,
      };
    }
  }, signal);
}

/* ------------------------------------------------------------------ */
/* 模型列表 / 连通性测试                                                */
/* ------------------------------------------------------------------ */
async function listModelsFor({ provider, apiKey, baseUrl }) {
  const p = PROVIDERS.find((x) => x.id === provider);
  if (!p) throw new Error('未知的服务商');
  const key = String(apiKey || '').trim() || providerConfigKey(provider);
  const base = normBase(baseUrl || providerConfigBase(provider) || p.baseUrl);
  if (!base) throw new Error('请填写 Base URL');
  const badBase = checkBaseUrl(base);
  if (badBase) throw new Error(badBase);
  if (!key && !p.allowEmptyKey) throw new Error('缺少 API Key');

  let url;
  const headers = {};
  if (p.kind === 'anthropic') {
    url = base + '/models?limit=100';
    headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
  } else if (p.kind === 'gemini') {
    url = base + '/models';
    headers['x-goog-api-key'] = key;
  } else {
    url = base + '/models';
    if (key) headers.authorization = 'Bearer ' + key;
  }

  const resp = await fetchUpstream(url, { headers });
  const text = await resp.text().catch(() => '');
  if (!resp.ok) throw new Error(extractError(text) || `HTTP ${resp.status}`);

  let data;
  try { data = JSON.parse(text); } catch { throw new Error('返回内容不是合法 JSON'); }

  let ids = [];
  if (Array.isArray(data.data)) {
    ids = data.data.map((x) => x && x.id).filter(Boolean);
  } else if (Array.isArray(data.models)) {
    ids = data.models
      .filter((x) => !x.supportedGenerationMethods || x.supportedGenerationMethods.includes('generateContent'))
      .map((x) => {
        const nm = String(x.name || '');
        return nm.startsWith('models/') ? nm.slice('models/'.length) : nm;
      })
      .filter(Boolean);
  }
  return [...new Set(ids.map(String))];
}

/* ------------------------------------------------------------------ */
/* 业务路由                                                             */
/* ------------------------------------------------------------------ */
async function handleChat(req, res) {
  const body = await readJson(req);
  const p = PROVIDERS.find((x) => x.id === body.provider);
  if (!p) return json(res, 400, { error: '未知的服务商' });

  const apiKey = String(body.apiKey || '').trim() || providerConfigKey(p.id);
  const baseUrl = normBase(body.baseUrl || providerConfigBase(p.id) || p.baseUrl);
  const model = String(body.model || '').trim();

  if (!model) return json(res, 400, { error: '请选择或填写模型 ID' });
  if (!baseUrl) return json(res, 400, { error: '请先填写 Base URL' });
  const badBase = checkBaseUrl(baseUrl);
  if (badBase) return json(res, 400, { error: badBase });
  if (!apiKey && !p.allowEmptyKey) {
    return json(res, 400, { error: `请先在「服务商与密钥」里填写 ${p.name} 的 API Key` });
  }

  const controller = new AbortController();
  let finished = false;
  // 用 res 的 close 判断客户端是否真的断开：req 的 close 在请求体读完时也会触发，容易误杀上游流
  res.on('close', () => {
    if (!finished && !res.writableEnded) {
      try { controller.abort(); } catch { /* noop */ }
    }
  });

  sseInit(res);
  const stats = { t0: Date.now(), ttft: 0, usage: null };

  const opts = {
    baseUrl, apiKey, model,
    messages: trimForContext(body.messages),
    temperature: body.temperature,
    maxTokens: body.maxTokens,
    system: body.system,
  };

  try {
    if (p.kind === 'anthropic') await streamAnthropic(opts, res, stats, controller.signal);
    else if (p.kind === 'gemini') await streamGemini(opts, res, stats, controller.signal);
    else await streamOpenAI(opts, res, stats, controller.signal);

    sseSend(res, {
      type: 'done',
      latencyMs: Date.now() - stats.t0,
      ttftMs: stats.ttft || null,
      usage: stats.usage,
    });
  } catch (err) {
    const message = controller.signal.aborted
      ? '已停止生成'
      : friendlyError(err);
    sseSend(res, { type: 'error', message });
  } finally {
    finished = true;
    try { res.end(); } catch { /* noop */ }
  }
}

function friendlyError(err) {
  const raw = String((err && err.message) || err || '未知错误');
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|network/i.test(raw)) {
    return '网络连接失败：请检查 Base URL 是否正确、能否访问该服务，或是否需要配置代理。';
  }
  return raw;
}

async function handleListModels(req, res) {
  try {
    const body = await readJson(req, 256 * 1024);
    const models = await listModelsFor(body);
    json(res, 200, { ok: true, models });
  } catch (e) {
    json(res, 200, { ok: false, error: friendlyError(e) });
  }
}

async function handleTest(req, res) {
  const t0 = Date.now();
  try {
    const body = await readJson(req, 256 * 1024);
    const models = await listModelsFor(body);
    json(res, 200, {
      ok: true,
      latencyMs: Date.now() - t0,
      count: models.length,
      models: models.slice(0, 60),
    });
  } catch (e) {
    json(res, 200, { ok: false, error: friendlyError(e), latencyMs: Date.now() - t0 });
  }
}

function sendProviders(res) {
  const cfg = loadConfig();
  json(res, 200, {
    providers: PROVIDERS.map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      baseUrl: p.baseUrl,
      keyUrl: p.keyUrl || '',
      models: p.models,
      allowEmptyKey: !!p.allowEmptyKey,
      serverKey: !!providerConfigKey(p.id),
      serverBaseUrl: providerConfigBase(p.id),
      hasServerConfig: !!(cfg.providers && cfg.providers[p.id]),
    })),
  });
}

/* ------------------------------------------------------------------ */
/* 静态资源                                                             */
/* ------------------------------------------------------------------ */
function serveStatic(res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  let file;
  try {
    file = path.join(PUBLIC_DIR, decodeURIComponent(rel));
  } catch {
    return notFound(res);
  }
  const relInside = path.relative(PUBLIC_DIR, file);
  if (relInside.startsWith('..') || path.isAbsolute(relInside)) return notFound(res);
  fs.readFile(file, (err, data) => {
    if (err) return notFound(res);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

function notFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404 Not Found');
}

/* ------------------------------------------------------------------ */
const server = http.createServer(async (req, res) => {
  let pathname = '/';
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch { /* noop */ }

  try {
    // 挡住其它网页（含被诱导打开的第三方页面）借用本地服务转发请求
    if (pathname.startsWith('/api/') && !originAllowed(req)) {
      return json(res, 403, { error: '来源不被允许：只接受本机工作台页面调用' });
    }
    if (pathname === '/api/providers' && req.method === 'GET') return sendProviders(res);
    if (pathname === '/api/chat' && req.method === 'POST') return await handleChat(req, res);
    if (pathname === '/api/list-models' && req.method === 'POST') return await handleListModels(req, res);
    if (pathname === '/api/test' && req.method === 'POST') return await handleTest(req, res);
    if (pathname.startsWith('/api/')) return json(res, 404, { error: '接口不存在' });
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      return res.end();
    }
    return serveStatic(res, pathname);
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: friendlyError(e) });
    else { try { res.end(); } catch { /* noop */ } }
  }
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  ╭──────────────────────────────────────────╮');
  console.log('  │   多模型 AI 工作台已启动                 │');
  console.log('  ╰──────────────────────────────────────────╯');
  console.log(`  地址:  http://localhost:${PORT}`);
  console.log(`  配置:  ${fs.existsSync(CONFIG_PATH) ? CONFIG_PATH : '（未使用 config.json，密钥保存在浏览器）'}`);
  console.log('');
});
