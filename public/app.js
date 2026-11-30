'use strict';
/* 多模型 AI 工作台 · 前端逻辑 */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const LS = {
  settings: 'aw.settings.v1',
  ui: 'aw.ui.v1',
  convs: 'aw.convs.v1',
};

const DEFAULT_UI = {
  provider: 'deepseek',
  model: 'deepseek-chat',
  temperature: 0.7,
  maxTokens: 4096,
  system: '',
  compare: false,
  compareSlots: [],
  collab: { enabled: false, mode: 'moa', slots: [], agg: { provider: '', model: '' } },
};

let providers = [];
let state = {
  settings: loadLS(LS.settings, { keys: {}, baseUrls: {}, extraModels: {} }),
  ui: Object.assign({}, DEFAULT_UI, loadLS(LS.ui, {})),
  convs: loadLS(LS.convs, []),
  currentId: null,
  streaming: false,
  aborts: [],
  search: '',
};

state.ui.collab = Object.assign(
  { enabled: false, mode: 'moa', slots: [], agg: { provider: '', model: '' } },
  state.ui.collab || {}
);
state.ui.collab.agg = Object.assign({ provider: '', model: '' }, state.ui.collab.agg || {});

const els = {};

/* ---------------- 存储 ---------------- */
function loadLS(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return structuredClone(fallback);
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : structuredClone(fallback);
  } catch {
    return structuredClone(fallback);
  }
}
function saveLS(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* 空间不足 */ }
}
function saveSettings() { saveLS(LS.settings, state.settings); }
function saveUI() { saveLS(LS.ui, state.ui); }
function saveConvs() {
  state.convs.sort((a, b) => b.updatedAt - a.updatedAt);
  saveLS(LS.convs, state.convs);
}

/* ---------------- Markdown ---------------- */
function renderMarkdown(src) {
  if (!src) return '';
  const blocks = [];
  let text = String(src).replace(/\r\n/g, '\n');

  // 1. 代码块抽离
  text = text.replace(/```([^\n`]*)\n([\s\S]*?)```/g, (m, lang, code) => {
    const i = blocks.length;
    blocks.push(
      `<pre><div class="code-head"><span>${esc((lang || 'text').trim() || 'text')}</span>` +
      `<button class="copy-btn" type="button">复制</button></div>` +
      `<code>${esc(code.replace(/\n$/, ''))}</code></pre>`
    );
    return `\u0000B${i}\u0000`;
  });

  text = esc(text);

  const lines = text.split('\n');
  const out = [];
  let i = 0;

  const isBlockStart = (l) =>
    /^(#{1,6})\s+/.test(l) ||
    /^\s*&gt;/.test(l) ||
    /^\s*(?:[-*+]|\d+\.)\s+/.test(l) ||
    /^\s*\|.*\|\s*$/.test(l) ||
    /^\u0000B\d+\u0000$/.test(l.trim()) ||
    /^(?:---|\*\*\*|___)\s*$/.test(l.trim());

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) { i++; continue; }

    // 代码块占位
    if (/^\u0000B\d+\u0000$/.test(line.trim())) { out.push(line.trim()); i++; continue; }

    // 标题
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const lv = h[1].length;
      out.push(`<h${lv}>${inlineMd(h[2])}</h${lv}>`);
      i++; continue;
    }

    // 分隔线
    if (/^(?:---|\*\*\*|___)\s*$/.test(line.trim())) { out.push('<hr>'); i++; continue; }

    // 引用（原始 > 已被转义为 &gt;）
    if (/^\s*&gt;/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*&gt;/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*&gt;\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${buf.map((x) => inlineMd(x)).join('<br>')}</blockquote>`);
      continue;
    }

    // 表格
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const header = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(splitRow(lines[i])); i++; }
      out.push(
        `<div class="table-wrap"><table><thead><tr>${header.map((x) => `<th>${inlineMd(x)}</th>`).join('')}</tr></thead>` +
        `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inlineMd(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
      );
      continue;
    }

    // 列表
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
      const items = [];
      while (i < lines.length) {
        const l = lines[i];
        const m = l.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
        if (m) {
          items.push({
            level: Math.min(3, Math.floor(m[1].replace(/\t/g, '  ').length / 2)),
            ordered: /\d+\./.test(m[2]),
            text: m[3],
          });
          i++;
        } else if (/^\s{2,}\S/.test(l) && items.length && !isBlockStart(lines[i])) {
          items[items.length - 1].text += ' ' + l.trim();
          i++;
        } else break;
      }
      out.push(listHtml(items));
      continue;
    }

    // 段落
    const buf = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) { buf.push(lines[i]); i++; }
    out.push(`<p>${buf.map((x) => inlineMd(x)).join('<br>')}</p>`);
  }

  return out.join('\n').replace(/\u0000B(\d+)\u0000/g, (m, n) => blocks[Number(n)] || '');
}

function splitRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((s) => s.trim());
}

function inlineMd(s) {
  return s
    .replace(/`([^`\n]+)`/g, (m, c) => `<code>${c}</code>`)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
}

function listHtml(items) {
  let html = '';
  const stack = [];
  for (const it of items) {
    const tag = it.ordered ? 'ol' : 'ul';
    if (!stack.length) {
      html += `<${tag}>`;
      stack.push({ level: it.level, tag });
    } else {
      const top = stack[stack.length - 1];
      if (it.level > top.level) {
        html += `<${tag}>`;
        stack.push({ level: it.level, tag });
      } else {
        while (stack.length > 1 && it.level < stack[stack.length - 1].level) {
          html += `</li></${stack.pop().tag}>`;
        }
        html += '</li>';
        const cur = stack[stack.length - 1];
        if (cur.tag !== tag) {
          html += `</${cur.tag}><${tag}>`;
          cur.tag = tag;
        }
      }
    }
    html += `<li>${inlineMd(it.text)}`;
  }
  while (stack.length) html += `</li></${stack.pop().tag}>`;
  return html;
}

/* ---------------- 初始化 ---------------- */
async function init() {
  Object.assign(els, {
    sidebar: $('#sidebar'),
    convList: $('#conv-list'),
    providerSel: $('#provider-select'),
    modelSel: $('#model-select'),
    modelInput: $('#model-input'),
    chat: $('#chat'),
    input: $('#input'),
    btnSend: $('#btn-send'),
    hint: $('#hint'),
    toast: $('#toast'),
  });

  bindEvents();

  try {
    const r = await fetch('/api/providers');
    const data = await r.json();
    providers = data.providers || [];
  } catch (e) {
    toast('无法连接本地服务，请确认 server.js 正在运行');
    providers = [];
  }

  renderProviderSelect();
  syncPicker();

  if (!state.convs.length) newConversation(true);
  else {
    state.currentId = state.convs[0].id;
    renderSidebar();
    renderMessages();
  }

  els.input.focus();
}

function bindEvents() {
  $('#btn-new').addEventListener('click', () => newConversation());
  $('#btn-settings').addEventListener('click', openSettings);
  $('#btn-params').addEventListener('click', toggleParams);
  $('#btn-export').addEventListener('click', exportConv);
  $('#btn-compare').addEventListener('click', openCompare);
  $('#btn-collab').addEventListener('click', openCollab);
  $('#btn-menu').addEventListener('click', () => els.sidebar.classList.toggle('open'));
  $('#btn-compare-off').addEventListener('click', () => {
    state.ui.compare = false; saveUI(); updateCompareUI(); closeModal('compare-modal'); toast('已关闭对比模式');
  });
  $('#btn-compare-save').addEventListener('click', saveCompare);

  $('#btn-collab-off').addEventListener('click', () => {
    state.ui.collab.enabled = false; saveUI(); updateCompareUI(); closeModal('collab-modal'); toast('已关闭协作模式');
  });
  $('#btn-collab-save').addEventListener('click', saveCollab);
  $$('#collab-mode .seg-btn').forEach((b) => {
    b.addEventListener('click', () => refreshCollabModal(b.dataset.mode));
  });
  $('#agg-provider').addEventListener('change', () => fillAggModels($('#agg-provider').value, ''));

  els.providerSel.addEventListener('change', () => {
    state.ui.provider = els.providerSel.value;
    const list = getModels(state.ui.provider);
    state.ui.model = list[0] || '';
    saveUI();
    syncPicker();
  });

  els.modelSel.addEventListener('change', () => {
    const v = els.modelSel.value;
    if (v === '__custom__') {
      hideCustomInput(false);
      els.modelInput.focus();
      return;
    }
    state.ui.model = v;
    saveUI();
    updateHint();
  });

  els.modelInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    commitCustomModel();
  });
  els.modelInput.addEventListener('blur', () => {
    if (els.modelInput.value.trim()) commitCustomModel();
  });

  els.input.addEventListener('input', autoGrow);
  els.input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
  els.btnSend.addEventListener('click', () => sendMessage());

  $('#conv-search').addEventListener('input', (e) => {
    state.search = e.target.value.trim();
    renderSidebar();
  });

  els.convList.addEventListener('click', (e) => {
    const del = e.target.closest('.conv-del');
    const item = e.target.closest('.conv-item');
    if (!item) return;
    if (del) {
      e.stopPropagation();
      deleteConversation(item.dataset.cid);
      return;
    }
    openConversation(item.dataset.cid);
    els.sidebar.classList.remove('open');
  });

  els.chat.addEventListener('click', onChatClick);

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#params-panel') && !e.target.closest('#btn-params')) {
      $('#params-panel').classList.add('hidden');
    }
  });

  $$('.modal').forEach((m) => {
    m.addEventListener('click', (e) => {
      if (e.target === m) closeModal(m.id);
    });
  });
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal(b.dataset.close)));

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $$('.modal').forEach((m) => m.classList.add('hidden'));
      $('#params-panel').classList.add('hidden');
    }
  });

  // 参数面板
  $('#temp-range').addEventListener('input', (e) => {
    $('#temp-val').textContent = Number(e.target.value).toFixed(1);
  });
  $('#btn-save-params').addEventListener('click', () => {
    state.ui.temperature = Number($('#temp-range').value);
    state.ui.maxTokens = Math.max(1, Number($('#max-tokens').value) || 4096);
    state.ui.system = $('#system-prompt').value;
    saveUI();
    $('#params-panel').classList.add('hidden');
    toast('参数已保存');
  });
  $('#btn-reset-params').addEventListener('click', () => {
    $('#temp-range').value = 0.7;
    $('#temp-val').textContent = '0.7';
    $('#max-tokens').value = 4096;
    $('#system-prompt').value = '';
  });

  $('#btn-save-settings').addEventListener('click', saveSettingsFromModal);
  window.addEventListener('resize', () => {
    if (window.innerWidth > 900) els.sidebar.classList.remove('open');
  });
}

/* ---------------- 服务商 / 模型选择 ---------------- */
function providerOf(id) { return providers.find((p) => p.id === id) || null; }

function getModels(pid) {
  const p = providerOf(pid);
  const base = (p && p.models) || [];
  const extra = (state.settings.extraModels && state.settings.extraModels[pid]) || [];
  return [...new Set([...base, ...extra])];
}

function renderProviderSelect() {
  els.providerSel.innerHTML = providers
    .filter((p) => p.id !== 'custom' || true)
    .map((p) => `<option value="${p.id}">${esc(p.name)}</option>`)
    .join('');
}

function syncPicker() {
  if (!providerOf(state.ui.provider)) state.ui.provider = (providers[0] && providers[0].id) || '';
  els.providerSel.value = state.ui.provider;

  const list = getModels(state.ui.provider);
  if (!list.includes(state.ui.model)) state.ui.model = list[0] || '';
  if (!list.length) {
    // 该服务商还没有已知模型：直接让用户输入模型 ID
    els.modelSel.innerHTML = '';
    hideCustomInput(false);
    els.modelInput.placeholder = '输入模型 ID，如 gpt-4o，回车确认';
    updateHint();
    updateCompareUI();
    return;
  }
  els.modelSel.innerHTML = list.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('') +
    `<option value="__custom__">✎ 自定义模型…</option>`;
  els.modelSel.value = state.ui.model;
  hideCustomInput(true);
  updateHint();
  updateCompareUI();
}

function hideCustomInput(hide) {
  els.modelInput.classList.toggle('hidden', hide);
  els.modelSel.classList.toggle('hidden', !hide);
  if (hide) els.modelInput.value = '';
}

function commitCustomModel() {
  const v = els.modelInput.value.trim();
  if (!v) { hideCustomInput(true); return; }
  const pid = state.ui.provider;
  state.settings.extraModels = state.settings.extraModels || {};
  const arr = new Set(state.settings.extraModels[pid] || []);
  arr.add(v);
  state.settings.extraModels[pid] = [...arr];
  saveSettings();
  state.ui.model = v;
  saveUI();
  syncPicker();
  toast('已使用自定义模型：' + v);
}

function updateHint() {
  if (state.ui.collab && state.ui.collab.enabled) {
    const modeName = { moa: '汇总', relay: '接力', review: '评审' }[state.ui.collab.mode] || '协作';
    const n = collabDefs(state.ui.collab).length;
    els.hint.textContent = n ? `协作模式 · ${modeName} · ${n} 步` : `协作模式 · ${modeName} · 未配置模型`;
    return;
  }
  if (state.ui.compare && state.ui.compareSlots.length >= 2) {
    const names = state.ui.compareSlots.map((s) => shortModel(s.model)).join('  vs  ');
    els.hint.textContent = '对比模式 · ' + names;
    return;
  }
  const p = providerOf(state.ui.provider);
  els.hint.textContent = '当前模型 · ' + ((p && p.name) || '—') + ' / ' + (state.ui.model || '—');
}

function shortModel(m) {
  return String(m || '').split('/').pop();
}

/* ---------------- 对话管理 ---------------- */
function currentConv() { return state.convs.find((c) => c.id === state.currentId) || null; }

function newConversation(silent) {
  const conv = { id: uid(), title: '新对话', messages: [], createdAt: Date.now(), updatedAt: Date.now() };
  state.convs.unshift(conv);
  state.currentId = conv.id;
  saveConvs();
  renderSidebar();
  renderMessages();
  if (!silent) els.input.focus();
}

function openConversation(id) {
  if (state.streaming) stopStreaming();
  state.currentId = id;
  renderSidebar();
  renderMessages();
}

function deleteConversation(id) {
  if (state.streaming) stopStreaming();
  state.convs = state.convs.filter((c) => c.id !== id);
  if (state.currentId === id) {
    state.currentId = state.convs[0] ? state.convs[0].id : null;
    if (!state.currentId) newConversation(true);
  }
  saveConvs();
  renderSidebar();
  renderMessages();
}

function renderSidebar() {
  const kw = state.search.toLowerCase();
  const list = state.convs
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((c) => !kw || c.title.toLowerCase().includes(kw) || c.messages.some((m) => (m.content || '').toLowerCase().includes(kw)));

  els.convList.innerHTML = list.length
    ? list.map((c) => `
      <button class="conv-item ${c.id === state.currentId ? 'active' : ''}" data-cid="${c.id}">
        <span class="conv-title">${esc(c.title)}</span>
        <span class="conv-time">${fmtDate(c.updatedAt)} · ${countUser(c)} 轮</span>
        <span class="conv-del" title="删除对话">✕</span>
      </button>`).join('')
    : `<div style="padding:14px 8px;color:#5d657c;font-size:12px;line-height:1.7">还没有对话，点击上方「新建对话」开始。</div>`;
}

function countUser(c) { return c.messages.filter((m) => m.role === 'user').length; }

function fmtDate(ts) {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  return `${d.getMonth() + 1}/${d.getDate()} ${d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
}
function fmtTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

/* ---------------- 渲染消息 ---------------- */
function renderMessages() {
  const conv = currentConv();
  els.chat.innerHTML = '';
  const inner = document.createElement('div');
  inner.className = 'chat-inner' + (conv && conv.messages.some((m) => m.compare) ? ' compare' : '');
  els.chat.appendChild(inner);

  if (!conv || !conv.messages.length) {
    inner.innerHTML = welcomeHTML();
    return;
  }

  for (const msg of conv.messages) inner.appendChild(nodeForMessage(msg));
  scrollToBottom(true);
}

function welcomeHTML() {
  const p = providerOf(state.ui.provider);
  return `
  <div class="welcome">
    <div class="big">今天想让哪个模型来干活？</div>
    <p>已接入 ${providers.length} 家服务商 · 当前：${esc((p && p.name) || '—')} / ${esc(state.ui.model || '未选择')}<br>在右上角切换模型，或开启「对比」让多个模型同题作答。</p>
    <div class="chips">
      ${[
        '用三步解释什么是向量数据库',
        '帮我把这段需求写成技术方案',
        '写一份本周工作总结',
        '把下面内容翻译成地道英文',
      ].map((t) => `<button class="chip" data-prompt="${esc(t)}">${esc(t)}</button>`).join('')}
    </div>
  </div>`;
}

function nodeForMessage(msg) {
  const el = document.createElement('div');
  el.className = 'msg ' + (msg.role === 'user' ? 'msg-user' : 'msg-assistant');
  el.dataset.mid = msg.mid;

  if (msg.role === 'user') {
    el.innerHTML = `<div class="bubble">${esc(msg.content)}</div>`;
    return el;
  }

  if (msg.compare) {
    el.innerHTML = `
      <div class="avatar">AI</div>
      <div class="msg-body">
        <div class="msg-top"><span class="model-tag">多模型对比 · ${msg.compare.length}</span><span class="msg-time">${fmtTime(msg.at)}</span></div>
        <div class="compare-grid" data-cols="${msg.compare.length}">
          ${msg.compare.map((c) => `
            <div class="col" data-col="${c.id}">
              <div class="col-head">${esc(shortProvider(c.provider))} · ${esc(shortModel(c.model))}</div>
              <div class="col-body markdown"></div>
              <div class="col-error hidden"></div>
              <div class="col-meta"></div>
            </div>`).join('')}
        </div>
        <div class="msg-actions"><button class="act" data-act="copy">复制</button><button class="act" data-act="regen">重新生成</button></div>
      </div>`;
    updateCompareNode(msg, el);
    return el;
  }

  if (msg.collab) {
    const modeName = { moa: '汇总', relay: '接力', review: '评审' }[msg.collab.mode] || '协作';
    el.innerHTML = `
      <div class="avatar">AI</div>
      <div class="msg-body">
        <div class="msg-top"><span class="model-tag">协同 · ${modeName}</span><span class="msg-time">${fmtTime(msg.at)}</span></div>
        <div class="collab">
          ${msg.collab.steps.map(collabStepHTML).join('')}
        </div>
        <div class="msg-actions"><button class="act" data-act="copy">复制</button><button class="act" data-act="regen">重新生成</button></div>
      </div>`;
    updateCollabNode(msg, el);
    return el;
  }

  el.innerHTML = `
    <div class="avatar">AI</div>
    <div class="msg-body">
      <div class="msg-top">
        <span class="model-tag">${esc(shortProvider(msg.provider))} · ${esc(msg.model || '')}</span>
        <span class="msg-time">${fmtTime(msg.at)}</span>
      </div>
      <div class="reasoning hidden">
        <div class="r-head">▸ 思考过程</div>
        <div class="r-body"></div>
      </div>
      <div class="markdown"></div>
      <div class="msg-error hidden"></div>
      <div class="msg-meta"></div>
      <div class="msg-actions">
        <button class="act" data-act="copy">复制</button>
        <button class="act" data-act="regen">重新生成</button>
      </div>
    </div>`;
  updateAssistantNode(msg, el);
  return el;
}

function shortProvider(id) {
  const p = providerOf(id);
  return p ? p.name : id;
}

function updateAssistantNode(msg, root) {
  const el = root || els.chat.querySelector(`.msg[data-mid="${msg.mid}"]`);
  if (!el) return;

  const md = el.querySelector('.markdown');
  if (md) {
    if (msg.content) md.innerHTML = renderMarkdown(msg.content);
    else if (msg.status === 'streaming') md.innerHTML = '<div class="typing"><span></span><span></span><span></span></div>';
    else md.innerHTML = '';
  }

  const risk = el.querySelector('.reasoning');
  if (risk) {
    if (msg.reasoning) {
      risk.classList.remove('hidden');
      risk.querySelector('.r-body').textContent = msg.reasoning;
    } else {
      risk.classList.add('hidden');
    }
  }

  const err = el.querySelector('.msg-error');
  if (err) {
    if (msg.error) {
      err.classList.remove('hidden');
      err.textContent = '⚠ ' + msg.error;
    } else err.classList.add('hidden');
  }

  const meta = el.querySelector('.msg-meta');
  if (meta) meta.innerHTML = metaHTML(msg);
}

function metaHTML(msg) {
  const bits = [];
  if (msg.status === 'streaming') bits.push('生成中…');
  if (msg.latency) bits.push((msg.latency / 1000).toFixed(1) + 's');
  if (msg.ttft) bits.push('首字 ' + msg.ttft + 'ms');
  if (msg.usage && (msg.usage.input || msg.usage.output)) {
    bits.push('↑' + (msg.usage.input || 0) + ' ↓' + (msg.usage.output || 0));
  }
  if (msg.status === 'stopped') bits.push('已停止');
  return bits.map((b) => `<span>${esc(b)}</span>`).join('');
}

function updateCompareNode(msg, root) {
  const el = root || els.chat.querySelector(`.msg[data-mid="${msg.mid}"]`);
  if (!el) return;
  for (const c of msg.compare) {
    const colEl = el.querySelector(`[data-col="${c.id}"]`);
    if (!colEl) continue;
    const body = colEl.querySelector('.col-body');
    if (c.content) body.innerHTML = renderMarkdown(c.content);
    else if (c.status === 'streaming') body.innerHTML = '<div class="typing"><span></span><span></span><span></span></div>';
    else body.innerHTML = '';
    const errEl = colEl.querySelector('.col-error');
    if (c.error) { errEl.classList.remove('hidden'); errEl.textContent = '⚠ ' + c.error; }
    else errEl.classList.add('hidden');
    colEl.querySelector('.col-meta').innerHTML = metaHTML(c);
  }
}

function collabStepHTML(s) {
  return `
    <div class="cstep ${s.final ? 'final' : ''}" data-step="${s.id}">
      <div class="cstep-head">
        <span class="cstep-role">${esc(s.role)}</span>
        <span class="cstep-model">${esc(shortProvider(s.provider))} · ${esc(shortModel(s.model))}</span>
        <span class="cstep-meta"></span>
      </div>
      <div class="markdown"></div>
      <div class="col-error hidden"></div>
    </div>`;
}

function updateCollabNode(msg, root) {
  const el = root || els.chat.querySelector(`.msg[data-mid="${msg.mid}"]`);
  if (!el) return;
  for (const s of msg.collab.steps) {
    const box = el.querySelector(`[data-step="${s.id}"]`);
    if (!box) continue;
    const body = box.querySelector('.markdown');
    if (s.content) body.innerHTML = renderMarkdown(s.content);
    else if (s.status === 'streaming') body.innerHTML = '<div class="typing"><span></span><span></span><span></span></div>';
    else body.innerHTML = '';
    const errEl = box.querySelector('.col-error');
    if (s.error) { errEl.classList.remove('hidden'); errEl.textContent = '⚠ ' + s.error; }
    else errEl.classList.add('hidden');
    if (s.status === 'skipped') {
      errEl.classList.remove('hidden');
      errEl.textContent = '（前序步骤失败，已跳过）';
    }
    const meta = box.querySelector('.cstep-meta');
    if (meta) meta.innerHTML = metaHTML(s);
  }
}

/* ---------------- 滚动 ---------------- */
function scrollToBottom(force) {
  const c = els.chat;
  if (!c) return;
  const near = c.scrollHeight - c.scrollTop - c.clientHeight < 160;
  if (force || near) c.scrollTop = c.scrollHeight;
}

/* ---------------- 发送 ---------------- */
function autoGrow() {
  els.input.style.height = 'auto';
  els.input.style.height = Math.min(210, els.input.scrollHeight) + 'px';
}

function setStreaming(on) {
  state.streaming = on;
  els.btnSend.classList.toggle('stopping', on);
  els.btnSend.title = on ? '停止生成' : '发送';
  els.btnSend.innerHTML = on
    ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="3"/></svg>'
    : '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
  updateHint();
}

function stopStreaming() {
  state.aborts.forEach((a) => { try { a.abort(); } catch { /* noop */ } });
}

async function sendMessage() {
  if (state.streaming) { stopStreaming(); return; }

  const text = els.input.value.trim();
  if (!text) return;

  const conv = currentConv() || (newConversation(true), currentConv());
  conv.messages.push({ mid: uid(), role: 'user', content: text, at: Date.now() });
  if (!conv.messages.some((m) => m.role === 'assistant')) {
    conv.title = text.replace(/\s+/g, ' ').slice(0, 30);
  }
  conv.updatedAt = Date.now();
  els.input.value = '';
  autoGrow();
  saveConvs();
  renderSidebar();
  renderMessages();
  scrollToBottom(true);

  await runAssistant(conv);
}

async function runAssistant(conv) {
  if (state.ui.collab && state.ui.collab.enabled) return runCollab(conv);
  if (state.ui.compare && state.ui.compareSlots.length >= 2) return runCompare(conv);

  const pid = state.ui.provider;
  const p = providerOf(pid);
  const model = state.ui.model;
  if (!p || !model) { toast('请先选择模型'); return; }
  if (!hasKey(p)) { toast(pid === 'custom' || p.kind !== 'custom' ? `请先填写 ${p.name} 的 API Key` : '请先填写 API Key'); openSettings(); return; }

  const msg = {
    mid: uid(), role: 'assistant', provider: pid, model,
    content: '', reasoning: '', status: 'streaming', at: Date.now(),
  };
  conv.messages.push(msg);
  renderMessages();
  scrollToBottom(true);
  setStreaming(true);

  const controller = new AbortController();
  state.aborts = [controller];
  const apiMessages = buildApiMessages(conv, msg.mid);

  try {
    await streamChat({
      provider: pid,
      model,
      messages: apiMessages,
      apiKey: keyFor(pid),
      baseUrl: baseFor(pid, p),
      temperature: state.ui.temperature,
      maxTokens: state.ui.maxTokens,
      system: state.ui.system,
    }, (ev) => {
      if (ev.type === 'delta') { msg.content += ev.text; scheduleUpdate(msg); }
      else if (ev.type === 'reasoning') { msg.reasoning += ev.text; scheduleUpdate(msg); }
      else if (ev.type === 'usage') { msg.usage = ev.usage; }
      else if (ev.type === 'done') {
        msg.usage = ev.usage || msg.usage;
        msg.latency = ev.latencyMs;
        msg.ttft = ev.ttftMs;
        scheduleUpdate(msg);
      } else if (ev.type === 'error') {
        throw new Error(ev.message || '生成失败');
      }
    }, controller.signal);
    msg.status = 'done';
  } catch (e) {
    if (e.name === 'AbortError') msg.status = 'stopped';
    else { msg.status = 'error'; msg.error = e.message; }
  } finally {
    setStreaming(false);
    conv.updatedAt = Date.now();
    saveConvs();
    renderMessages();
    scrollToBottom();
  }
}

async function runCompare(conv) {
  const slots = state.ui.compareSlots.slice(0, 3);
  for (const s of slots) {
    const p = providerOf(s.provider);
    if (!hasKey(p)) {
      toast(`请先填写 ${(p && p.name) || s.provider} 的 API Key`);
      openSettings();
      return;
    }
  }

  const msg = {
    mid: uid(), role: 'assistant', at: Date.now(),
    compare: slots.map((s) => ({
      id: uid(), provider: s.provider, model: s.model,
      content: '', reasoning: '', status: 'streaming',
    })),
  };
  conv.messages.push(msg);
  renderMessages();
  scrollToBottom(true);
  setStreaming(true);

  const apiMessages = buildApiMessages(conv, msg.mid);
  state.aborts = [];

  await Promise.all(msg.compare.map(async (col) => {
    const p = providerOf(col.provider);
    const controller = new AbortController();
    state.aborts.push(controller);
    try {
      await streamChat({
        provider: col.provider,
        model: col.model,
        messages: apiMessages,
        apiKey: keyFor(col.provider),
        baseUrl: baseFor(col.provider, p),
        temperature: state.ui.temperature,
        maxTokens: state.ui.maxTokens,
        system: state.ui.system,
      }, (ev) => {
        if (ev.type === 'delta') { col.content += ev.text; scheduleUpdate(msg); }
        else if (ev.type === 'reasoning') { col.reasoning += ev.text; }
        else if (ev.type === 'done') {
          col.usage = ev.usage; col.latency = ev.latencyMs; col.ttft = ev.ttftMs;
          scheduleUpdate(msg);
        } else if (ev.type === 'error') throw new Error(ev.message || '生成失败');
      }, controller.signal);
      col.status = 'done';
    } catch (e) {
      if (e.name === 'AbortError') col.status = 'stopped';
      else { col.status = 'error'; col.error = e.message; }
    }
  }));

  setStreaming(false);
  conv.updatedAt = Date.now();
  saveConvs();
  renderMessages();
  scrollToBottom();
}

const COLLAB_DESC = {
  moa: '所有模型并行回答同一问题，再由汇总模型把各方答案整合成一份最终结论。',
  relay: '模型按顺序接力：后一棒在前一棒输出基础上继续加工，最后一棒即为最终结果。',
  review: '模型 A 先起草，模型 B 严格评审，模型 A 再按评审意见修订定稿。',
};

function sysWith(extra) {
  const base = (state.ui.system || '').trim();
  return base ? base + '\n\n' + extra : extra;
}

function lastUserContent(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return messages[i].content;
  }
  return '';
}

function moaPrompt(question, ok) {
  return `【原始问题】\n${question}\n\n以下是多个模型对同一问题的回答：\n\n` +
    ok.map((s, i) => `【回答 ${i + 1} · ${s.model}】\n${s.content}`).join('\n\n') +
    `\n\n请综合以上回答的优点，输出一份更准确、更完整的最终答案。要求：直接给结论与可执行内容；去重、纠错、补齐遗漏；不要逐条复述各模型的原话。`;
}

function relayPrompt(prev) {
  return `上一棒（${prev.model}）的输出如下：\n\n${prev.content}\n\n请在这一版的基础上继续完善：补全遗漏、修正错误、提升可执行性，输出比上一版更好的完整版本。不要重复原文，直接给改进后的结果。`;
}

function reviewPrompt(draft) {
  return `请审阅下面这份草稿，指出事实性错误、逻辑漏洞、结构问题与遗漏点，并给出具体可执行的修改建议（不要重写全文）：\n\n【草稿】\n${draft}`;
}

function revisePrompt(draft, review) {
  return `下面是你写的草稿和评审意见。请严格按评审意见修订，输出最终完整版本（只输出正文，不要复述评审意见）：\n\n【草稿】\n${draft}\n\n【评审意见】\n${review}`;
}

function collabDefs(cfg) {
  const slots = (cfg.slots || []).filter((s) => s && s.provider && s.model);
  if (cfg.mode === 'relay') {
    return slots.map((s, i) => ({
      provider: s.provider, model: s.model,
      role: i === slots.length - 1 ? `第 ${i + 1} 棒 · 最终` : `第 ${i + 1} 棒`,
      final: i === slots.length - 1,
    }));
  }
  if (cfg.mode === 'review') {
    if (slots.length < 2) return [];
    return [
      { provider: slots[0].provider, model: slots[0].model, role: '起草' },
      { provider: slots[1].provider, model: slots[1].model, role: '评审' },
      { provider: slots[0].provider, model: slots[0].model, role: '修订定稿', final: true },
    ];
  }
  return slots.map((s, i) => ({ provider: s.provider, model: s.model, role: `专家 ${i + 1}` }));
}

async function runCollab(conv) {
  const cfg = state.ui.collab;
  const defs = collabDefs(cfg);
  if (!defs.length) { toast('请先配置协作模型'); openCollab(); return; }

  const involved = defs.slice();
  if (cfg.mode === 'moa') involved.push({ provider: cfg.agg.provider, model: cfg.agg.model });
  if (cfg.mode === 'moa' && (!cfg.agg.provider || !cfg.agg.model)) {
    toast('请先选择汇总模型'); openCollab(); return;
  }
  for (const s of involved) {
    const p = providerOf(s.provider);
    if (!hasKey(p)) {
      toast(`请先填写 ${(p && p.name) || s.provider} 的 API Key`);
      openSettings();
      return;
    }
  }

  const steps = defs.map((d) => Object.assign({}, d, {
    id: uid(), content: '', reasoning: '', status: 'streaming',
    usage: null, latency: 0, ttft: 0, error: '',
  }));

  if (cfg.mode === 'moa') {
    steps.push({
      id: uid(), provider: cfg.agg.provider, model: cfg.agg.model,
      role: '综合结论', final: true, content: '', reasoning: '', status: 'streaming',
      usage: null, latency: 0, ttft: 0, error: '',
    });
  }

  const msg = { mid: uid(), role: 'assistant', at: Date.now(), collab: { mode: cfg.mode, steps } };
  conv.messages.push(msg);
  renderMessages();
  scrollToBottom(true);
  setStreaming(true);
  state.aborts = [];

  const base = buildApiMessages(conv, msg.mid);
  const question = lastUserContent(base);

  const runStep = async (step, messages, system) => {
    const p = providerOf(step.provider);
    const controller = new AbortController();
    state.aborts.push(controller);
    try {
      await streamChat({
        provider: step.provider,
        model: step.model,
        messages,
        apiKey: keyFor(step.provider),
        baseUrl: baseFor(step.provider, p),
        temperature: state.ui.temperature,
        maxTokens: state.ui.maxTokens,
        system,
      }, (ev) => {
        if (ev.type === 'delta') { step.content += ev.text; scheduleUpdate(msg); }
        else if (ev.type === 'reasoning') { step.reasoning += ev.text; }
        else if (ev.type === 'done') {
          step.usage = ev.usage; step.latency = ev.latencyMs; step.ttft = ev.ttftMs;
          scheduleUpdate(msg);
        } else if (ev.type === 'error') throw new Error(ev.message || '生成失败');
      }, controller.signal);
      step.status = 'done';
    } catch (e) {
      if (e.name === 'AbortError') step.status = 'stopped';
      else { step.status = 'error'; step.error = e.message || '生成失败'; }
      throw e;
    } finally {
      scheduleUpdate(msg);
    }
  };

  try {
    if (cfg.mode === 'moa') {
      const panel = steps.filter((s) => !s.final);
      await Promise.allSettled(panel.map((s) =>
        runStep(s, base, sysWith('你是参与会诊的专家，请直接、完整、具体地回答用户问题。'))));

      const okParts = panel.filter((s) => s.content && s.status === 'done');
      const finalStep = steps.find((s) => s.final);
      if (!okParts.length) {
        finalStep.status = 'error';
        finalStep.error = '所有专家都没有产出有效内容，无法汇总';
      } else if (question) {
        try {
          await runStep(
            finalStep,
            [...base, { role: 'user', content: moaPrompt(question, okParts) }],
            sysWith('你是首席整合官。请综合多个模型的回答，去除重复与错误，融合成一份更准确、更完整的最终答案；直接给结论，不要复述各方原话。')
          );
        } catch (e) { /* 已在步骤上记录 */ }
      } else {
        finalStep.status = 'error'; finalStep.error = '没有找到可汇总的问题';
      }
    } else if (cfg.mode === 'relay') {
      let prev = null;
      for (const s of steps) {
        const messages = prev ? [...base, { role: 'user', content: relayPrompt(prev) }] : base;
        try {
          await runStep(s, messages, sysWith(`你是接力协作中的一棒（${s.role}）。请在前一棒成果的基础上继续加工，只输出改进后的完整内容。`));
        } catch (e) {
          const idx = steps.indexOf(s);
          steps.slice(idx + 1).forEach((x) => { x.status = 'skipped'; });
          break;
        }
        prev = s;
      }
    } else {
      const draft = steps[0];
      const review = steps[1];
      const final = steps[2];
      let stage = 0;
      try {
        await runStep(draft, base, sysWith('你是起草人，请给出结构清晰、信息完整的初稿。'));
        stage = 1;
        await runStep(review, [...base, { role: 'user', content: reviewPrompt(draft.content) }],
          sysWith('你是严格的评审专家。只挑问题：事实错误、逻辑漏洞、结构问题、遗漏点，并给出可执行的修改建议。不要重写全文。'));
        stage = 2;
        await runStep(final, [...base, { role: 'user', content: revisePrompt(draft.content, review.content) }],
          sysWith('你是原作者。请严格按评审意见修订，输出最终完整版本；只输出修订后的正文，不要复述评审意见。'));
      } catch (e) {
        const rest = stage === 0 ? [review, final] : stage === 1 ? [final] : [];
        rest.forEach((x) => { if (x.status === 'streaming') x.status = 'skipped'; });
      }
    }
  } finally {
    setStreaming(false);
    conv.updatedAt = Date.now();
    saveConvs();
    renderMessages();
    scrollToBottom();
  }
}

/* 合并渲染，避免每个 token 都重排 */
const pending = new Set();
let pendingTimer = null;
function scheduleUpdate(msg) {
  pending.add(msg);
  if (pendingTimer) return;
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    for (const m of pending) {
      if (m.compare) updateCompareNode(m);
      else if (m.collab) updateCollabNode(m);
      else updateAssistantNode(m);
    }
    pending.clear();
    scrollToBottom();
  }, 90);
}

function buildApiMessages(conv, untilMid) {
  const out = [];
  for (const m of conv.messages) {
    if (m.mid === untilMid) break;
    if (m.role === 'user') {
      if (m.content && m.content.trim()) out.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      if (m.compare) {
        const first = m.compare.find((c) => c.content && c.status === 'done');
        if (first) out.push({ role: 'assistant', content: first.content });
      } else if (m.collab) {
        const fin = m.collab.steps.find((s) => s.final && s.status === 'done' && s.content);
        if (fin) out.push({ role: 'assistant', content: fin.content });
      } else if (!m.error && m.content && m.content.trim()) {
        out.push({ role: 'assistant', content: m.content });
      }
    }
  }
  return out;
}

/* ---------------- 流式请求 ---------------- */
async function streamChat(body, onEvent, signal) {
  const resp = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!resp.ok) {
    let msg = 'HTTP ' + resp.status;
    try { const j = await resp.json(); msg = j.error || msg; } catch { /* noop */ }
    throw new Error(msg);
  }

  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const line = raw.split('\n').find((l) => l.startsWith('data:'));
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line.slice(5).trim()); } catch { continue; }
      onEvent(ev);
    }
  }
}

/* ---------------- 交互 ---------------- */
function hasKey(p) {
  if (!p) return false;
  if (p.allowEmptyKey) return true;
  if (p.serverKey) return true;
  return !!keyFor(p.id);
}
function keyFor(pid) { return ((state.settings.keys || {})[pid] || '').trim(); }
function baseFor(pid, p) { return ((state.settings.baseUrls || {})[pid] || '').trim() || (p && p.baseUrl) || ''; }

function onChatClick(e) {
  const copyBtn = e.target.closest('.copy-btn');
  if (copyBtn) {
    const pre = copyBtn.closest('pre');
    const code = pre && pre.querySelector('code');
    copyText(code ? code.textContent : '');
    copyBtn.textContent = '已复制';
    setTimeout(() => { copyBtn.textContent = '复制'; }, 1200);
    return;
  }

  const chip = e.target.closest('.chip');
  if (chip) {
    els.input.value = chip.dataset.prompt || '';
    autoGrow();
    els.input.focus();
    return;
  }

  const head = e.target.closest('.r-head');
  if (head) {
    head.closest('.reasoning').classList.toggle('collapsed');
    return;
  }

  const act = e.target.closest('[data-act]');
  if (!act) return;
  const msgEl = act.closest('.msg');
  const conv = currentConv();
  if (!conv) return;
  const msg = conv.messages.find((m) => m.mid === msgEl.dataset.mid);
  if (!msg) return;

  if (act.dataset.act === 'copy') {
    const text = msg.compare
      ? msg.compare.map((c) => `【${shortProvider(c.provider)} · ${c.model}】\n${c.content || ''}`).join('\n\n')
      : msg.collab
        ? msg.collab.steps.map((s) => `【${s.role} · ${shortProvider(s.provider)} · ${s.model}】\n${s.content || ''}`).join('\n\n')
        : (msg.content || '');
    copyText(text);
    toast('已复制回答');
  } else if (act.dataset.act === 'regen') {
    if (state.streaming) return;
    let idx = -1;
    for (let i = conv.messages.length - 1; i >= 0; i--) {
      if (conv.messages[i].role === 'user') { idx = i; break; }
    }
    if (idx < 0) return;
    conv.messages = conv.messages.slice(0, idx + 1);
    renderMessages();
    saveConvs();
    runAssistant(conv);
  }
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  } else fallbackCopy(text);
}
function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch { /* noop */ }
  ta.remove();
}

function toast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => els.toast.classList.remove('show'), 2600);
}

function closeModal(id) { $('#' + id).classList.add('hidden'); }

/* ---------------- 参数面板 ---------------- */
function toggleParams() {
  const panel = $('#params-panel');
  if (!panel.classList.contains('hidden')) { panel.classList.add('hidden'); return; }
  $('#temp-range').value = state.ui.temperature;
  $('#temp-val').textContent = Number(state.ui.temperature).toFixed(1);
  $('#max-tokens').value = state.ui.maxTokens;
  $('#system-prompt').value = state.ui.system || '';
  panel.classList.remove('hidden');
}

/* ---------------- 服务商设置 ---------------- */
function openSettings() {
  els.sidebar.classList.remove('open');
  const body = $('#settings-body');
  body.innerHTML = providers.map((p) => `
    <div class="provider-row" data-pid="${p.id}">
      <div class="pr-head">
        <b>${esc(p.name)}</b>
        ${p.kind === 'anthropic' ? '<span class="badge gray">Anthropic 原生</span>' : p.kind === 'gemini' ? '<span class="badge gray">Gemini 原生</span>' : '<span class="badge gray">OpenAI 兼容</span>'}
        ${p.serverKey ? '<span class="badge">服务端已配置</span>' : ''}
        ${p.keyUrl ? `<a href="${esc(p.keyUrl)}" target="_blank" rel="noreferrer">获取 Key ↗</a>` : ''}
      </div>
      <div class="pr-inputs">
        <input data-key="${p.id}" type="password" autocomplete="off"
          placeholder="${p.allowEmptyKey ? 'API Key（本地服务可留空）' : 'API Key'}">
        <input data-base="${p.id}" type="text" autocomplete="off"
          placeholder="Base URL${p.id === 'custom' ? '（必填，如 https://example.com/v1）' : ''}">
      </div>
      <div class="pr-actions">
        <button class="act" data-test="${p.id}">测试连接</button>
        <button class="act" data-pull="${p.id}">拉取模型列表</button>
        <span class="pr-result"></span>
      </div>
    </div>`).join('');

  providers.forEach((p) => {
    const row = body.querySelector(`.provider-row[data-pid="${p.id}"]`);
    row.querySelector('[data-key]').value = keyFor(p.id);
    row.querySelector('[data-base]').value = ((state.settings.baseUrls || {})[p.id] || '');
  });

  body.querySelectorAll('[data-test]').forEach((btn) => {
    btn.addEventListener('click', () => testProvider(btn.dataset.test));
  });
  body.querySelectorAll('[data-pull]').forEach((btn) => {
    btn.addEventListener('click', () => pullModels(btn.dataset.pull));
  });

  $('#settings-modal').classList.remove('hidden');
}

function rowOf(pid) { return $('#settings-body .provider-row[data-pid="' + pid + '"]'); }

async function postJSON(url, data) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  });
  return r.json();
}

async function testProvider(pid) {
  const row = rowOf(pid);
  const result = row.querySelector('.pr-result');
  const apiKey = row.querySelector('[data-key]').value.trim();
  const baseUrl = row.querySelector('[data-base]').value.trim();
  result.className = 'pr-result';
  result.textContent = '测试中…';
  try {
    const r = await postJSON('/api/test', { provider: pid, apiKey, baseUrl });
    if (r.ok) {
      result.className = 'pr-result ok';
      result.textContent = `连接成功 · ${r.latencyMs}ms · 可用模型 ${r.count} 个`;
    } else {
      result.className = 'pr-result err';
      result.textContent = r.error || '连接失败';
    }
  } catch (e) {
    result.className = 'pr-result err';
    result.textContent = '本地服务无响应';
  }
}

async function pullModels(pid) {
  const row = rowOf(pid);
  const result = row.querySelector('.pr-result');
  const apiKey = row.querySelector('[data-key]').value.trim();
  const baseUrl = row.querySelector('[data-base]').value.trim();
  result.className = 'pr-result';
  result.textContent = '拉取中…';
  try {
    const r = await postJSON('/api/list-models', { provider: pid, apiKey, baseUrl });
    if (!r.ok) {
      result.className = 'pr-result err';
      result.textContent = r.error || '拉取失败';
      return;
    }
    const models = r.models || [];
    if (!models.length) { result.className = 'pr-result err'; result.textContent = '没有拿到模型列表'; return; }
    state.settings.extraModels = state.settings.extraModels || {};
    state.settings.extraModels[pid] = models;
    state.settings.keys[pid] = apiKey;
    state.settings.baseUrls[pid] = baseUrl;
    saveSettings();
    result.className = 'pr-result ok';
    result.textContent = `已拉取 ${models.length} 个模型，已加入模型下拉框`;
    if (state.ui.provider === pid) syncPicker();
  } catch (e) {
    result.className = 'pr-result err';
    result.textContent = '本地服务无响应';
  }
}

function saveSettingsFromModal() {
  const keys = {};
  const baseUrls = {};
  providers.forEach((p) => {
    const row = rowOf(p.id);
    if (!row) return;
    const k = row.querySelector('[data-key]').value.trim();
    const b = row.querySelector('[data-base]').value.trim();
    if (k) keys[p.id] = k;
    if (b) baseUrls[p.id] = b;
  });
  state.settings.keys = keys;
  state.settings.baseUrls = baseUrls;
  saveSettings();
  closeModal('settings-modal');
  toast('已保存到本机');
  syncPicker();
}

/* ---------------- 对比模式 ---------------- */
function openCompare() {
  els.sidebar.classList.remove('open');
  const slotsEl = $('#slots');
  const current = state.ui.compareSlots.length ? state.ui.compareSlots : [];
  slotsEl.innerHTML = [0, 1, 2].map((i) => `
    <div class="slot" data-i="${i}">
      <select class="slot-provider" data-i="${i}">
        <option value="">（不使用）</option>
        ${providers.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}
      </select>
      <select class="slot-model" data-i="${i}"></select>
    </div>`).join('');

  [0, 1, 2].forEach((i) => {
    const slot = slotsEl.querySelector(`.slot[data-i="${i}"]`);
    const pSel = slot.querySelector('.slot-provider');
    const mSel = slot.querySelector('.slot-model');
    const cfg = current[i] || (i === 0 ? { provider: state.ui.provider, model: state.ui.model } : { provider: '', model: '' });
    pSel.value = cfg.provider || '';
    fillSlotModels(mSel, pSel.value, cfg.model);
    pSel.addEventListener('change', () => fillSlotModels(mSel, pSel.value, ''));
  });

  $('#compare-modal').classList.remove('hidden');
}

function fillSlotModels(mSel, pid, keep) {
  if (!pid) {
    mSel.innerHTML = '<option value="">（先选服务商）</option>';
    mSel.disabled = true;
    return;
  }
  const list = getModels(pid);
  mSel.disabled = false;
  mSel.innerHTML = list.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
  if (keep && list.includes(keep)) mSel.value = keep;
  else mSel.value = list[0] || '';
}

function saveCompare() {
  const slots = [];
  $$('#slots .slot').forEach((slot) => {
    const provider = slot.querySelector('.slot-provider').value;
    const model = slot.querySelector('.slot-model').value;
    if (provider && model) slots.push({ provider, model });
  });
  if (slots.length < 2) { toast('至少选择两个模型才能对比'); return; }
  state.ui.compareSlots = slots;
  state.ui.compare = true;
  state.ui.collab.enabled = false;
  saveUI();
  updateCompareUI();
  closeModal('compare-modal');
  toast(`已开启对比：${slots.map((s) => shortModel(s.model)).join(' / ')}`);
}

/* ---------------- 协作模式 ---------------- */
function openCollab() {
  els.sidebar.classList.remove('open');
  refreshCollabModal(state.ui.collab.mode || 'moa');
  $('#collab-modal').classList.remove('hidden');
}

function refreshCollabModal(mode) {
  const cfg = state.ui.collab;
  cfg.mode = mode;
  $$('#collab-mode .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $('#collab-desc').textContent = COLLAB_DESC[mode] || '';
  $('#agg-row').classList.toggle('hidden', mode !== 'moa');
  buildCollabSlots(mode);
  buildAggPicker();
}

function buildCollabSlots(mode) {
  const wrap = $('#collab-slots');
  const cfg = state.ui.collab;
  const count = mode === 'review' ? 2 : 3;
  const labels = mode === 'review'
    ? ['起草模型（负责起草与修订）', '评审模型']
    : mode === 'relay'
      ? ['第 1 棒', '第 2 棒', '第 3 棒（可选）']
      : ['专家 1', '专家 2', '专家 3（可选）'];

  wrap.innerHTML = Array.from({ length: count }).map((_, i) => `
    <div class="slot vertical" data-i="${i}">
      <div class="slot-label">${labels[i]}</div>
      <div class="slot-picker">
        <select class="slot-provider" data-i="${i}">
          <option value="">（不使用）</option>
          ${providers.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}
        </select>
        <select class="slot-model" data-i="${i}"></select>
      </div>
    </div>`).join('');

  Array.from({ length: count }).forEach((_, i) => {
    const slot = wrap.querySelector(`.slot[data-i="${i}"]`);
    const pSel = slot.querySelector('.slot-provider');
    const mSel = slot.querySelector('.slot-model');
    const saved = (cfg.slots || [])[i] || (i === 0 ? { provider: state.ui.provider, model: state.ui.model } : { provider: '', model: '' });
    pSel.value = saved.provider || '';
    fillSlotModels(mSel, pSel.value, saved.model);
    pSel.addEventListener('change', () => fillSlotModels(mSel, pSel.value, ''));
  });
}

function buildAggPicker() {
  const cfg = state.ui.collab;
  const pSel = $('#agg-provider');
  pSel.innerHTML = '<option value="">（选择服务商）</option>' +
    providers.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  pSel.value = (cfg.agg && cfg.agg.provider) || '';
  fillAggModels(pSel.value, (cfg.agg && cfg.agg.model) || '');
}

function fillAggModels(pid, keep) {
  const mSel = $('#agg-model');
  if (!pid) {
    mSel.innerHTML = '<option value="">（先选服务商）</option>';
    mSel.disabled = true;
    return;
  }
  const list = getModels(pid);
  mSel.disabled = false;
  mSel.innerHTML = list.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
  mSel.value = (keep && list.includes(keep)) ? keep : (list[0] || '');
}

function saveCollab() {
  const cfg = state.ui.collab;
  const slots = [];
  $$('#collab-slots .slot').forEach((slot) => {
    const provider = slot.querySelector('.slot-provider').value;
    const model = slot.querySelector('.slot-model').value;
    if (provider && model) slots.push({ provider, model });
  });

  if (cfg.mode === 'review') {
    if (slots.length < 2) { toast('评审模式需要两个模型：起草 + 评审'); return; }
  } else if (slots.length < 2) {
    toast('至少选择两个模型参与协作');
    return;
  }

  cfg.slots = slots;
  if (cfg.mode === 'moa') {
    const ap = $('#agg-provider').value;
    const am = $('#agg-model').value;
    if (!ap || !am) { toast('请选择汇总模型'); return; }
    cfg.agg = { provider: ap, model: am };
  }
  cfg.enabled = true;
  state.ui.compare = false;
  saveUI();
  updateCompareUI();
  closeModal('collab-modal');
  toast('已开启协作模式');
}

function updateCompareUI() {
  const cmp = state.ui.compare && state.ui.compareSlots.length >= 2;
  const col = !!(state.ui.collab && state.ui.collab.enabled);

  const cmpBtn = $('#btn-compare');
  cmpBtn.classList.toggle('active', cmp);
  cmpBtn.innerHTML = cmp
    ? `<span class="ico">⇄</span><span class="lbl">对比 ${state.ui.compareSlots.length}</span>`
    : '<span class="ico">⇄</span><span class="lbl">对比</span>';

  const colBtn = $('#btn-collab');
  colBtn.classList.toggle('active', col);
  colBtn.innerHTML = col
    ? '<span class="ico">⇆</span><span class="lbl">协作中</span>'
    : '<span class="ico">⇆</span><span class="lbl">协作</span>';

  if (els.providerSel) {
    els.providerSel.disabled = cmp || col;
    els.modelSel.disabled = cmp || col;
  }
  updateHint();
}

/* ---------------- 导出 ---------------- */
function exportConv() {
  const conv = currentConv();
  if (!conv || !conv.messages.length) { toast('当前对话为空，没有可导出的内容'); return; }
  const lines = [`# ${conv.title}`, '', `> 导出于 ${new Date().toLocaleString('zh-CN')} · 多模型 AI 工作台`, ''];
  for (const m of conv.messages) {
    if (m.role === 'user') {
      lines.push('## 我', '', m.content, '');
    } else if (m.compare) {
      for (const c of m.compare) {
        lines.push(`## ${shortProvider(c.provider)} · ${c.model}`, '', c.content || '（无输出）', '');
      }
    } else if (m.collab) {
      const modeName = { moa: '汇总', relay: '接力', review: '评审' }[m.collab.mode] || '协作';
      lines.push(`## 协同 · ${modeName}`, '');
      for (const s of m.collab.steps) {
        lines.push(`### ${s.role} · ${shortProvider(s.provider)} · ${s.model}`, '', s.content || '（无输出）', '');
      }
    } else {
      lines.push(`## ${shortProvider(m.provider)} · ${m.model}`, '', m.content || '（无输出）', '');
    }
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (conv.title.slice(0, 40) || 'conversation') + '.md';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  toast('已导出 Markdown');
}

/* ---------------- 启动 ---------------- */
init();
