'use strict';
/* 截断提示：服务端在 done 事件里带 truncated=true 时，给用户一个明确提醒。
 * 旁路读取 response 的副本，不影响正常渲染；不修改 app.js。
 */
(function () {
  if (!window.fetch || window.fetch.__truncWrapped) return;
  var orig = window.fetch;
  var lastAt = 0;

  function notify() {
    var now = Date.now();
    if (now - lastAt < 3000) return; // 多路对比时只提示一次
    lastAt = now;
    var msg = '回答达到 max_tokens 上限被截断：可以调高上限，或直接说“继续”接着写';
    if (typeof window.toast === 'function') window.toast(msg);
    else console.info(msg);
  }

  var wrapped = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var isChat = url.indexOf('/api/chat') >= 0;
    var p = orig.call(this, input, init);
    if (!isChat) return p;

    return p.then(function (resp) {
      if (!resp || !resp.body || typeof resp.clone !== 'function') return resp;
      var clone;
      try { clone = resp.clone(); } catch (e) { return resp; }
      var reader = clone.body.getReader();
      var dec = new TextDecoder();
      var buf = '';
      var stopped = false;

      function pump() {
        reader.read().then(function (r) {
          if (r.done || stopped) return;
          buf += dec.decode(r.value, { stream: true });
          if (buf.indexOf('"truncated":true') >= 0) {
            stopped = true;
            notify();
            try { reader.cancel(); } catch (e) { /* noop */ }
            return;
          }
          if (buf.length > 4096) buf = buf.slice(-4096);
          pump();
        }).catch(function () { /* 中断忽略 */ });
      }
      pump();
      return resp;
    });
  };
  wrapped.__truncWrapped = true;
  window.fetch = wrapped;
})();
