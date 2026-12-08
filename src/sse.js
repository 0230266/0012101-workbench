'use strict';
/**
 * 上游 SSE 解析 + 下行心跳。
 * 心跳用注释行 `: ping`，浏览器 EventSource 会忽略，自己写的解析器也只需跳过非 data 行。
 */
const HEARTBEAT_MS = Number(process.env.SSE_HEARTBEAT_MS || 15000);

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

/**
 * 启动心跳，返回停止函数。
 * 长时间生成时，中间层（代理、防火墙）常因“无数据”掐断连接，心跳可避免半路断开。
 */
function startHeartbeat(res, ms = HEARTBEAT_MS) {
  if (!Number.isFinite(ms) || ms <= 0) return () => {};
  let timer = null;
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    try {
      if (!res.writableEnded) res.write(': ping\n\n');
    } catch {
      stop();
    }
  };
  function stop() {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
  }
  timer = setInterval(tick, ms);
  if (timer.unref) timer.unref();
  return stop;
}

module.exports = { consumeSSE, startHeartbeat, HEARTBEAT_MS };
