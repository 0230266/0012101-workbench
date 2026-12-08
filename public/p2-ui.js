/* P2 增强模块：不改动 app.js，只利用它已经写进 localStorage 的数据和公开的 DOM 结构
 * 1) 全量导出 / 导入对话（JSON，按 id 去重，保留较新的版本）
 * 2) 双击侧栏对话改名（写回 localStorage 后刷新页面生效）
 * 3) 请求统计条：耗时、首字延迟、tokens、估算费用、缓存命中、工具调用
 * 4) 图片附件：选择、压缩、预览、随最后一条用户消息发送
 * 5) 资料库检索（RAG）：把本机文件管理系统的命中片段追加进提问
 * 6) 编辑后重发：改某条用户提问，丢弃其后的回答，刷新并自动重发
 * 与 app.js 共享同一份数据，app.js 升级或回滚都不影响这里的逻辑。
 */
(function () {
  'use strict';

  var LS_CONVS = 'aw.convs.v1';
  var RAG_LS = 'aw.rag.v1';
  var EDIT_LS = 'aw.editresend.v1';
  var MAX_CONVS = 200;
  var MAX_IMAGES = 4;
  var totalCost = 0;
  var totalCalls = 0;
  var pendingImages = [];
  var ragOn = false;
  var lastRag = 0;

  /* ---------------- 纯函数（可被测试调用） ---------------- */

  // 合并两份对话列表：同 id 取 updatedAt 较新的那份
  function mergeConvs(current, incoming) {
    var byId = Object.create(null);
    var order = [];
    function put(c) {
      if (!c || typeof c !== 'object' || !c.id) return;
      var old = byId[c.id];
      if (!old) { byId[c.id] = c; order.push(c.id); return; }
      if ((c.updatedAt || 0) > (old.updatedAt || 0)) byId[c.id] = c;
    }
    (Array.isArray(current) ? current : []).forEach(put);
    (Array.isArray(incoming) ? incoming : []).forEach(put);
    var list = order.map(function (id) { return byId[id]; });
    list.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    return list.slice(0, MAX_CONVS);
  }

  // 解析 SSE 片段，返回本次新出现的事件数组（保留未完成的尾巴）
  function parseSSE(buf, chunk) {
    var text = buf + chunk;
    var events = [];
    while (true) {
      var idx = text.indexOf('\n\n');
      if (idx < 0) break;
      var block = text.slice(0, idx);
      text = text.slice(idx + 2);
      var lines = block.split('\n');
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (line.indexOf('data:') !== 0) continue;
        var payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try { events.push(JSON.parse(payload)); } catch (e) { /* 忽略坏行 */ }
      }
    }
    return { rest: text, events: events };
  }

  function fmtNum(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—';
    return n.toLocaleString('zh-CN');
  }

  function fmtCost(usd) {
    if (typeof usd !== 'number' || !isFinite(usd)) return '';
    if (usd === 0) return '$0';
    if (usd < 0.0001) return '$' + usd.toFixed(6);
    return '$' + usd.toFixed(4);
  }

  function fmtMs(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return '—';
    return ms < 1000 ? Math.round(ms) + 'ms' : (ms / 1000).toFixed(1) + 's';
  }

  // 消息内容既可能是字符串，也可能是片段数组
  function textOf(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.map(function (p) {
      return (p && typeof p.text === 'string') ? p.text : '';
    }).join(' ').trim();
  }

  // 在对话列表里按消息 mid 找到所属对话与下标
  function findMessage(list, mid) {
    for (var i = 0; i < list.length; i++) {
      var conv = list[i];
      if (!conv || !Array.isArray(conv.messages)) continue;
      for (var k = 0; k < conv.messages.length; k++) {
        if (conv.messages[k] && conv.messages[k].mid === mid) {
          return { conv: conv, index: k };
        }
      }
    }
    return null;
  }

  // 改一条用户提问并丢掉它之后的回答：返回新文本，失败时说明原因
  function truncateForEdit(list, mid, text) {
    var found = findMessage(list, mid);
    if (!found) return { ok: false, reason: '没找到这条消息（可能已被删除）' };
    var conv = found.conv;
    var msg = conv.messages[found.index];
    if (msg.role !== 'user') return { ok: false, reason: '只有你的提问能编辑' };
    var next = String(text == null ? '' : text).trim();
    if (!next) return { ok: false, reason: '内容不能为空' };
    if (Array.isArray(msg.content)) {
      var parts = msg.content.slice();
      var placed = false;
      for (var p = 0; p < parts.length; p++) {
        if (!placed && parts[p] && typeof parts[p].text === 'string') {
          parts[p] = { type: 'text', text: next };
          placed = true;
        }
      }
      if (!placed) parts.unshift({ type: 'text', text: next });
      msg.content = parts;
    } else {
      msg.content = next;
    }
    // 该问题之后的回答全部作废，避免模型参考到旧的结论
    conv.messages = conv.messages.slice(0, found.index + 1);
    conv.updatedAt = Date.now();
    return { ok: true, text: next, dropped: conv.messages.length, conv: conv.id };
  }

  /* ---------------- 存储读写 ---------------- */

  function readConvs() {
    try {
      var raw = localStorage.getItem(LS_CONVS);
      var list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) { return []; }
  }

  function writeConvs(list) {
    localStorage.setItem(LS_CONVS, JSON.stringify(list));
  }

  /* ---------------- 界面元素 ---------------- */

  function ensureStyle() {
    if (document.getElementById('p2-style')) return;
    var s = document.createElement('style');
    s.id = 'p2-style';
    s.textContent = [
      '.p2-io{display:flex;gap:6px;margin:0 0 8px}',
      '.p2-io button{flex:1;background:transparent;border:1px solid #2a3147;color:#aab3c9;',
      'border-radius:8px;padding:6px 8px;font-size:12px;cursor:pointer;font-family:inherit}',
      '.p2-io button:hover{border-color:#5b6cff;color:#fff}',
      '.p2-stats{margin-top:6px;font-size:11.5px;line-height:1.6;color:#7b849c;display:none}',
      '.p2-stats b{color:#aab3c9;font-weight:600}',
      '.p2-stats .p2-acc{color:#6d78a0}',
      '.p2-img-btn{width:34px;height:34px;border-radius:9px;border:1px solid #2a3147;background:transparent;',
      'color:#aab3c9;cursor:pointer;font-size:15px;line-height:1;flex:0 0 auto;margin-right:6px;font-family:inherit}',
      '.p2-img-btn:hover{border-color:#5b6cff;color:#fff}',
      '.p2-img-btn.on{border-color:#5b6cff;color:#fff;background:rgba(91,108,255,.14)}',
      '.p2-img-strip{display:none;gap:8px;flex-wrap:wrap;margin-bottom:8px}',
      '.p2-img-strip.on{display:flex}',
      '.p2-thumb{position:relative;width:56px;height:56px;border-radius:8px;overflow:hidden;border:1px solid #2a3147}',
      '.p2-thumb img{width:100%;height:100%;object-fit:cover;display:block}',
      '.p2-thumb button{position:absolute;right:0;top:0;width:18px;height:18px;border:0;padding:0;',
      'background:rgba(0,0,0,.65);color:#fff;font-size:12px;line-height:18px;cursor:pointer;border-radius:0 0 0 8px}',
      '.p2-hint{font-size:11px;color:#6d78a0;margin:4px 0 0}',
      '.p2-edit{float:right;margin:-3px 0 0 10px;padding:0 4px;background:transparent;border:0;',
      'color:#8a93ad;font-size:12px;line-height:1.4;cursor:pointer;opacity:.55;font-family:inherit}',
      '.p2-edit:hover{color:#fff;opacity:1}'
    ].join('');
    document.head.appendChild(s);
  }

  function buildIO() {
    var foot = document.querySelector('.side-foot');
    if (!foot || document.getElementById('p2-io')) return;
    var box = document.createElement('div');
    box.id = 'p2-io';
    box.className = 'p2-io';
    box.innerHTML = '<button type="button" id="p2-export">导出全部</button>' +
      '<button type="button" id="p2-import">导入备份</button>';
    foot.insertBefore(box, foot.firstChild);

    var file = document.createElement('input');
    file.type = 'file';
    file.accept = 'application/json,.json';
    file.style.display = 'none';
    box.appendChild(file);

    document.getElementById('p2-export').addEventListener('click', function () {
      var list = readConvs();
      if (!list.length) { notice('还没有对话可以导出'); return; }
      var pack = { app: 'ai-multi-model-workbench', exportedAt: new Date().toISOString(), conversations: list };
      var blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      var d = new Date();
      a.href = URL.createObjectURL(blob);
      a.download = '工作台对话备份-' + d.getFullYear() + ('0' + (d.getMonth() + 1)).slice(-2) +
        ('0' + d.getDate()).slice(-2) + '-' + ('0' + d.getHours()).slice(-2) + ('0' + d.getMinutes()).slice(-2) + '.json';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      notice('已导出 ' + list.length + ' 条对话');
    });

    document.getElementById('p2-import').addEventListener('click', function () { file.click(); });
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      if (!f) return;
      var fr = new FileReader();
      fr.onload = function () {
        var data;
        try { data = JSON.parse(String(fr.result)); } catch (e) { notice('文件不是合法 JSON，导入取消'); return; }
        var incoming = Array.isArray(data) ? data : (data && data.conversations);
        if (!Array.isArray(incoming)) { notice('没找到 conversations 字段，导入取消'); return; }
        var clean = incoming.filter(function (c) { return c && c.id && Array.isArray(c.messages); });
        if (!clean.length) { notice('文件里没有可用的对话'); return; }
        var merged = mergeConvs(readConvs(), clean);
        try {
          writeConvs(merged);
        } catch (e) {
          notice('本地空间不足，导入失败；请先导出并删除部分对话');
          return;
        }
        notice('已导入 ' + clean.length + ' 条，合并后共 ' + merged.length + ' 条，页面即将刷新');
        setTimeout(function () { location.reload(); }, 800);
      };
      fr.readAsText(f);
      file.value = '';
    });
  }

  function notice(text) {
    var t = document.getElementById('toast');
    if (t) {
      t.textContent = text;
      t.classList.add('show');
      clearTimeout(notice._t);
      notice._t = setTimeout(function () { t.classList.remove('show'); }, 2600);
      return;
    }
    console.log('[p2]', text);
  }

  function buildStats() {
    var composer = document.getElementById('composer');
    if (!composer || document.getElementById('p2-stats')) return;
    var box = document.createElement('div');
    box.id = 'p2-stats';
    box.className = 'p2-stats';
    composer.appendChild(box);
  }

  function renderStats(s) {
    var box = document.getElementById('p2-stats');
    if (!box) return;
    var model = (document.getElementById('model-select') || {}).value || '';
    var parts = [];
    if (model) parts.push('<b>' + model + '</b>');
    parts.push('耗时 ' + fmtMs(s.latencyMs) + '（首字 ' + fmtMs(s.ttftMs) + '）');
    if (s.usage) parts.push(fmtNum(s.usage.input) + ' → ' + fmtNum(s.usage.output) + ' tok');
    if (s.cost) parts.push('约 ' + fmtCost(s.cost.usd));
    if (s.cache && (s.cache.read || s.cache.write)) {
      parts.push('缓存命中 ' + fmtNum(s.cache.read) + ' tok');
    }
    if (s.tools && s.tools.length) parts.push('工具 ' + s.tools.join('、'));
    if (lastRag) parts.push('资料 ' + lastRag + ' 段');
    var line = '上次请求：' + parts.join(' · ');
    var acc = totalCalls ? ' <span class="p2-acc">｜ 本页累计 ' + totalCalls + ' 次 ≈ ' + fmtCost(totalCost) + '</span>' : '';
    box.innerHTML = line + acc;
    box.style.display = 'block';
  }

  /* ---------------- 请求统计：旁路监听 SSE ---------------- */

  function track(resp) {
    if (!resp || !resp.body || typeof resp.clone !== 'function') return;
    var clone;
    try { clone = resp.clone(); } catch (e) { return; }
    var reader = clone.body.getReader();
    var dec = new TextDecoder();
    var buf = '';
    var stats = { usage: null, cost: null, cache: null, latencyMs: 0, ttftMs: 0, tools: [] };

    function pump() {
      return reader.read().then(function (r) {
        if (r.done) { flush(); return; }
        buf += dec.decode(r.value, { stream: true });
        var out = parseSSE(buf, '');
        buf = out.rest;
        out.events.forEach(handle);
        return pump();
      }).catch(function () { /* 上游或用户中断，忽略 */ });
    }

    function flush() {
      var out = parseSSE(buf, '\n\n');
      out.events.forEach(handle);
    }

    function handle(ev) {
      if (!ev) return;
      if (ev.type === 'done') {
        stats.usage = ev.usage || null;
        stats.cost = ev.cost || null;
        stats.cache = ev.cache || null;
        stats.latencyMs = ev.latencyMs || 0;
        stats.ttftMs = ev.ttftMs || 0;
      } else if (ev.type === 'tool_calls' && Array.isArray(ev.calls)) {
        ev.calls.forEach(function (c) { if (c && c.name) stats.tools.push(c.name); });
      }
      // 生成结束才更新，避免中途刷新统计条
      if (ev.type === 'done') {
        totalCalls += 1;
        if (stats.cost && typeof stats.cost.usd === 'number') totalCost += stats.cost.usd;
        renderStats(stats);
      }
    }

    pump();
  }

  function wrapFetch() {
    if (!window.fetch || window.fetch.__p2wrapped) return;
    var orig = window.fetch;
    var wrapped = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      if (url.indexOf('/api/chat') < 0) return orig.apply(this, arguments);
      var self = this;
      return prepareBody(init).then(function (finalInit) {
        var p = orig.call(self, input, finalInit);
        return p.then(function (resp) { track(resp); return resp; });
      });
    };
    wrapped.__p2wrapped = true;
    window.fetch = wrapped;
  }

  // 先按需检索资料库（RAG），再拼图片：RAG 是往文本里加料，图片是追加片段
  function prepareBody(init) {
    if (!init || typeof init.body !== 'string') return Promise.resolve(init);
    var raw = init.body;
    var chain = Promise.resolve(raw);
    if (ragOn) {
      var q = lastUserText(raw);
      if (q) {
        chain = fetchRag(q).then(function (resp) {
          if (resp && resp.ok && resp.text) {
            lastRag = resp.hits ? resp.hits.length : 0;
            return injectRag(raw, resp.text);
          }
          if (resp && resp.error) notice('资料库检索没成功：' + resp.error);
          return raw;
        });
      }
    }
    return chain.then(function (body) {
      var finalInit = Object.assign({}, init, { body: body });
      if (!pendingImages.length) return finalInit;
      var injected = injectImages(body, pendingImages);
      if (injected !== body) {
        finalInit.body = injected;
        clearPending();
      }
      return finalInit;
    });
  }

  function lastUserText(rawBody) {
    var data;
    try { data = JSON.parse(rawBody); } catch (e) { return ''; }
    var msgs = data && data.messages;
    if (!Array.isArray(msgs)) return '';
    for (var i = msgs.length - 1; i >= 0; i--) {
      var m = msgs[i];
      if (!m || m.role !== 'user') continue;
      if (typeof m.content === 'string') return m.content.trim();
      if (Array.isArray(m.content)) {
        return m.content.map(function (p) {
          return (p && typeof p.text === 'string') ? p.text : '';
        }).join(' ').trim();
      }
      return '';
    }
    return '';
  }

  // 把检索片段追加到最后一条用户消息，让模型结合本机资料回答
  function injectRag(rawBody, contextText) {
    var data;
    try { data = JSON.parse(rawBody); } catch (e) { return rawBody; }
    var msgs = data && data.messages;
    if (!Array.isArray(msgs) || !contextText) return rawBody;
    var last = -1;
    for (var i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i] && msgs[i].role === 'user') { last = i; break; }
    }
    if (last < 0) return rawBody;
    var m = msgs[last];
    var suffix = '\n\n【本机资料库检索结果】请优先参考以下片段；与问题无关可忽略，引用时注明文件名。\n' + contextText;
    if (Array.isArray(m.content)) {
      var parts = [];
      var placed = false;
      m.content.forEach(function (p) {
        if (!placed && p && typeof p.text === 'string') {
          parts.push({ type: 'text', text: p.text + suffix });
          placed = true;
        } else {
          parts.push(p);
        }
      });
      if (!placed) parts.unshift({ type: 'text', text: suffix.trim() });
      msgs[last] = { role: 'user', content: parts };
    } else {
      var baseText = typeof m.content === 'string' ? m.content : '';
      msgs[last] = { role: 'user', content: baseText + suffix };
    }
    data.messages = msgs;
    return JSON.stringify(data);
  }

  function fetchRag(query) {
    return fetch('/api/rag', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: query }),
    }).then(function (r) { return r.json(); }).catch(function () {
      return { ok: false, error: '本机服务没响应' };
    });
  }

  // 把图片拼进最后一条用户消息：文本保留，追加 image_url 片段（OpenAI 通用格式）
  function injectImages(rawBody, images) {
    var data;
    try { data = JSON.parse(rawBody); } catch (e) { return rawBody; }
    var msgs = data && data.messages;
    if (!Array.isArray(msgs) || !images || !images.length) return rawBody;
    var last = -1;
    for (var i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i] && msgs[i].role === 'user') { last = i; break; }
    }
    if (last < 0) return rawBody;
    var m = msgs[last];
    var parts = Array.isArray(m.content)
      ? m.content.slice()
      : [{ type: 'text', text: typeof m.content === 'string' ? m.content : '' }];
    for (var k = 0; k < images.length; k++) {
      parts.push({ type: 'image_url', image_url: { url: images[k].dataUrl } });
    }
    msgs[last] = { role: 'user', content: parts };
    data.messages = msgs;
    return JSON.stringify(data);
  }

  /* ---------------- 对话改名 ---------------- */

  function bindRename() {
    var list = document.getElementById('conv-list');
    if (!list) return;
    list.addEventListener('dblclick', function (e) {
      var item = e.target && e.target.closest ? e.target.closest('.conv-item') : null;
      if (!item || !item.dataset.cid) return;
      e.preventDefault();
      var titleEl = item.querySelector('.conv-title');
      var list2 = readConvs();
      var conv = list2.filter(function (c) { return c.id === item.dataset.cid; })[0];
      if (!conv) return;
      var next = window.prompt('新的对话名称：', conv.title || '未命名对话');
      if (next === null) return;
      next = String(next).trim();
      if (!next || next === conv.title) return;
      conv.title = next.slice(0, 60);
      conv.updatedAt = Date.now();
      try {
        writeConvs(list2);
      } catch (err) {
        notice('本地空间不足，改名没保存成功');
        return;
      }
      if (titleEl) titleEl.textContent = conv.title;
      notice('已改名，正在刷新以同步侧栏…');
      setTimeout(function () { location.reload(); }, 600);
    });
  }

  /* ---------------- 编辑后重发 ---------------- */

  function attachEditButton() {
    var chat = document.getElementById('chat');
    if (!chat) return;
    var nodes = chat.querySelectorAll('.msg-user');
    if (!nodes.length) return;
    var list = readConvs();
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (!node.dataset.mid) continue;
      var bubble = node.querySelector('.bubble');
      if (!bubble) continue;
      var found = findMessage(list, node.dataset.mid);
      // app.js 只认字符串内容，带图提问回放时会变成 [object Object]，这里补回正常文案
      if (found && Array.isArray(found.conv.messages[found.index].content)) {
        var parts = found.conv.messages[found.index].content;
        var text = textOf(parts);
        var pics = 0;
        for (var k = 0; k < parts.length; k++) {
          if (parts[k] && parts[k].type === 'image_url') pics++;
        }
        var label = text + (pics ? (text ? '\n' : '') + '（附图 ' + pics + ' 张）' : '');
        if (label && bubble.textContent.indexOf('object Object') >= 0) bubble.textContent = label;
      }
      if (bubble.querySelector('.p2-edit')) continue;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'p2-edit';
      btn.title = '编辑这条提问并重新发送';
      btn.textContent = '✎';
      bubble.appendChild(btn);
    }
  }

  function bindEdit() {
    var chat = document.getElementById('chat');
    if (!chat) return;
    // 消息是每次渲染重建的，用观察器补按钮，避免轮询
    try {
      var mo = new MutationObserver(function () { attachEditButton(); });
      mo.observe(chat, { childList: true, subtree: true });
    } catch (e) { /* 老浏览器忽略 */ }
    attachEditButton();

    chat.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.p2-edit') : null;
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      var node = btn.closest('.msg');
      if (!node || !node.dataset.mid) return;
      var list = readConvs();
      var found = findMessage(list, node.dataset.mid);
      if (!found) { notice('没找到这条消息'); return; }
      var old = textOf(found.conv.messages[found.index].content);
      var next = window.prompt('修改后发送（这条之后的内容会被清掉）：', old);
      if (next === null) return;
      var res = truncateForEdit(list, node.dataset.mid, next);
      if (!res.ok) { notice(res.reason); return; }
      try {
        writeConvs(list);
      } catch (err) {
        notice('本地空间不足，修改没保存成功');
        return;
      }
      try { sessionStorage.setItem(EDIT_LS, JSON.stringify({ text: res.text, at: Date.now() })); } catch (err) { /* ignore */ }
      notice('已修改，正在重新发送…');
      setTimeout(function () { location.reload(); }, 400);
    });
  }

  // 刷新后接着把改好的内容自动发出去
  function resumeEditResend() {
    var raw = null;
    try { raw = sessionStorage.getItem(EDIT_LS); } catch (e) { return; }
    if (!raw) return;
    var job;
    try { job = JSON.parse(raw); } catch (e) { job = null; }
    var text = job && typeof job.text === 'string' ? job.text : '';
    var tries = 0;
    function fire() {
      var input = document.getElementById('input');
      var btn = document.getElementById('btn-send');
      var ready = document.querySelector('.conv-item');
      if (!input || !btn || !ready) {
        if (++tries < 20) { setTimeout(fire, 200); return; }
        return;
      }
      try { sessionStorage.removeItem(EDIT_LS); } catch (e) { /* ignore */ }
      if (!text) return;
      input.value = text;
      try { input.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) { /* ignore */ }
      setTimeout(function () { btn.click(); }, 150);
    }
    setTimeout(fire, 300);
  }

  /* ---------------- 图片附件 ---------------- */

  function renderStrip() {
    var strip = document.getElementById('p2-img-strip');
    if (!strip) return;
    strip.innerHTML = '';
    pendingImages.forEach(function (img, i) {
      var box = document.createElement('div');
      box.className = 'p2-thumb';
      var im = document.createElement('img');
      im.src = img.dataUrl;
      im.alt = '待发送图片';
      var del = document.createElement('button');
      del.type = 'button';
      del.textContent = '✕';
      del.title = '移除这张图片';
      del.addEventListener('click', function () {
        pendingImages.splice(i, 1);
        renderStrip();
      });
      box.appendChild(im);
      box.appendChild(del);
      strip.appendChild(box);
    });
    strip.className = 'p2-img-strip' + (pendingImages.length ? ' on' : '');
  }

  function clearPending() {
    pendingImages = [];
    renderStrip();
  }

  // 压到最长边 1280、JPEG 0.82：几 M 的原图通常落到几十到几百 KB，避免撑爆本地存储和请求体
  function shrink(file, cb) {
    var fr = new FileReader();
    fr.onload = function () {
      var img = new Image();
      img.onload = function () {
        var max = 1280;
        var w = img.width || max;
        var h = img.height || max;
        if (w > max || h > max) {
          var r = Math.min(max / w, max / h);
          w = Math.round(w * r);
          h = Math.round(h * r);
        }
        var cv = document.createElement('canvas');
        cv.width = w;
        cv.height = h;
        var g = cv.getContext('2d');
        if (!g) { cb(null); return; }
        // PNG 保留透明背景，其余统一压成 JPEG
        var outType = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        g.drawImage(img, 0, 0, w, h);
        try { cb(cv.toDataURL(outType, 0.82)); } catch (e) { cb(null); }
      };
      img.onerror = function () { cb(null); };
      img.src = String(fr.result);
    };
    fr.onerror = function () { cb(null); };
    fr.readAsDataURL(file);
  }

  function buildImagePicker() {
    var inner = document.querySelector('.composer-inner');
    if (!inner || document.getElementById('p2-img-btn')) return;

    var strip = document.createElement('div');
    strip.id = 'p2-img-strip';
    strip.className = 'p2-img-strip';
    var composer = document.getElementById('composer');
    if (composer) composer.insertBefore(strip, inner);

    var btn = document.createElement('button');
    btn.id = 'p2-img-btn';
    btn.type = 'button';
    btn.className = 'p2-img-btn';
    btn.title = '添加图片（最多 4 张，会自动压缩）';
    btn.textContent = '🖼';
    inner.insertBefore(btn, inner.firstChild);

    var file = document.createElement('input');
    file.type = 'file';
    file.accept = 'image/*';
    file.multiple = true;
    file.style.display = 'none';
    inner.appendChild(file);

    btn.addEventListener('click', function () { file.click(); });
    file.addEventListener('change', function () {
      var files = Array.prototype.slice.call(file.files || []);
      file.value = '';
      if (!files.length) return;
      var room = MAX_IMAGES - pendingImages.length;
      if (room <= 0) { notice('最多同时带 ' + MAX_IMAGES + ' 张图片'); return; }
      var queue = files.slice(0, room);
      if (files.length > room) notice('只取了前 ' + room + ' 张，最多 ' + MAX_IMAGES + ' 张');
      queue.forEach(function (f) {
        if (!/^image\//.test(f.type || '')) return;
        shrink(f, function (dataUrl) {
          if (!dataUrl) { notice('有一张图片读取失败，已跳过'); return; }
          if (pendingImages.length >= MAX_IMAGES) return;
          pendingImages.push({ dataUrl: dataUrl });
          renderStrip();
        });
      });
    });
  }

  function buildRagToggle() {
    var inner = document.querySelector('.composer-inner');
    if (!inner || document.getElementById('p2-rag-btn')) return;
    try { ragOn = localStorage.getItem(RAG_LS) === '1'; } catch (e) { ragOn = false; }
    var btn = document.createElement('button');
    btn.id = 'p2-rag-btn';
    btn.type = 'button';
    btn.className = 'p2-img-btn' + (ragOn ? ' on' : '');
    btn.title = '检索本机资料库（文件管理系统），把相关片段引用到回答里';
    btn.textContent = '📚';
    var imgBtn = document.getElementById('p2-img-btn');
    if (imgBtn && imgBtn.parentNode === inner) inner.insertBefore(btn, imgBtn);
    else inner.insertBefore(btn, inner.firstChild);
    btn.addEventListener('click', function () {
      ragOn = !ragOn;
      try { localStorage.setItem(RAG_LS, ragOn ? '1' : '0'); } catch (e) { /* ignore */ }
      btn.className = 'p2-img-btn' + (ragOn ? ' on' : '');
      if (!ragOn) { notice('已关闭资料库检索'); return; }
      fetch('/api/rag/status').then(function (r) { return r.json(); }).then(function (st) {
        if (!st || !st.ok) notice('资料库还没配置：在 config.json 里填 rag 的 baseUrl 与 token');
        else notice('已开启资料库检索（' + st.baseUrl + '）');
      }).catch(function () { notice('已开启，但状态没查成'); });
    });
  }

  /* ---------------- 启动 ---------------- */

  function boot() {
    ensureStyle();
    buildIO();
    buildStats();
    wrapFetch();
    bindRename();
    bindEdit();
    buildImagePicker();
    buildRagToggle();
    resumeEditResend();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  // 供测试使用（正常使用不会碰到）
  window.__p2 = {
    mergeConvs: mergeConvs, parseSSE: parseSSE, fmtCost: fmtCost, fmtMs: fmtMs,
    injectImages: injectImages, injectRag: injectRag, lastUserText: lastUserText,
    truncateForEdit: truncateForEdit, textOf: textOf, findMessage: findMessage,
  };
})();
