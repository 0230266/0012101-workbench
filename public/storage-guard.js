/* 本地存储守卫：localStorage 写满时不再静默失败
 * 背景：app.js 的 saveConvs 用 try/catch 吞掉了 QuotaExceededError，
 * 配额满了以后对话照常显示、刷新就全丢，且没有任何提示。
 * 做法：包一层 setItem。写 aw.convs.v1 失败时，按 updatedAt 从最旧的对话开始丢，
 * 直到写进去为止，然后弹一条明确提示（只影响落盘，当前会话仍留在内存里）。
 */
(function () {
  'use strict';

  var KEY = 'aw.convs.v1';
  var noticeShown = false;

  function showNotice(text) {
    if (typeof document === 'undefined' || !document.body) return;
    var el = document.getElementById('aw-storage-notice');
    if (!el) {
      el = document.createElement('div');
      el.id = 'aw-storage-notice';
      el.style.cssText = [
        'position:fixed', 'left:50%', 'bottom:22px', 'transform:translateX(-50%)',
        'max-width:min(560px,92vw)', 'padding:10px 16px', 'border-radius:10px',
        'background:#7f1d1d', 'color:#fff', 'font-size:13px', 'line-height:1.6',
        'box-shadow:0 8px 24px rgba(0,0,0,.28)', 'z-index:9999',
        'font-family:inherit', 'text-align:center'
      ].join(';');
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.style.display = 'block';
    clearTimeout(showNotice._t);
    showNotice._t = setTimeout(function () {
      el.style.display = 'none';
    }, 8000);
  }

  // 配额上限浏览器不告诉我们，所以一条一条地丢最旧的、每丢一次就重试，
  // 丢到写进去为止（最新的一条永不丢）
  function trimAndStore(rawSet, key, raw) {
    var list;
    try {
      list = JSON.parse(raw);
    } catch (e) {
      return null;
    }
    if (!Array.isArray(list) || list.length <= 1) return null;
    var out = list.slice();
    var dropped = 0;
    while (out.length > 1) {
      var oldest = 0;
      for (var i = 1; i < out.length; i++) {
        if ((out[i].updatedAt || 0) < (out[oldest].updatedAt || 0)) oldest = i;
      }
      out.splice(oldest, 1);
      dropped++;
      try {
        rawSet(key, JSON.stringify(out));
        return { dropped: dropped, remain: out.length };
      } catch (e2) { /* 还是满，继续丢下一条 */ }
    }
    return null;
  }

  function patch(storage) {
    if (!storage || storage.__awGuard) return storage;
    var rawSet = storage.setItem.bind(storage);

    storage.setItem = function (key, value) {
      try {
        rawSet(key, value);
        return;
      } catch (err) {
        var isQuota = err && (err.name === 'QuotaExceededError' ||
          err.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err.code === 22 || err.code === 1014);
        if (!isQuota || key !== KEY || typeof value !== 'string') {
          showNotice('本地存储写入失败：' + ((err && err.message) || '未知错误'));
          throw err;
        }
        var trimmed = trimAndStore(rawSet, key, value);
        if (trimmed) {
          showNotice('本地存储空间不足，已自动清理最早的 ' + trimmed.dropped +
            ' 条对话（当前会话仍在，重要内容请先导出）');
          try {
            window.dispatchEvent(new CustomEvent('aw-storage-pruned', { detail: { dropped: trimmed.dropped } }));
          } catch (e2) { /* 老浏览器忽略 */ }
          return;
        }
        if (!noticeShown) {
          noticeShown = true;
          showNotice('本地存储已满，这条对话没能保存；请先导出再删除旧对话');
        }
        throw err;
      }
    };
    try {
      Object.defineProperty(storage, '__awGuard', { value: true });
    } catch (e) { /* 忽略 */ }
    return storage;
  }

  try {
    if (typeof window !== 'undefined' && window.localStorage) patch(window.localStorage);
  } catch (e) { /* 隐私模式下访问 localStorage 可能直接抛错 */ }
})();
