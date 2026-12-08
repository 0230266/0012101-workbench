'use strict';
/**
 * 安全相关的小工具：Base URL 校验、私网拦截、来源校验、token 比较。
 * 单独成文件，方便单元测试，也避免 server.js 继续膨胀。
 */
const crypto = require('crypto');

// 本机回环地址：Ollama / 自定义网关常用
const LOOPBACK_RE = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|localhost|\[::1\]|::1)$/i;
// 内网 / 保留网段：默认不允许，避免把本地服务当成 SSRF 跳板
const PRIVATE_RE = /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|0\.0\.0\.0|\[?fc[0-9a-f]{2}:|\[?fe[89ab][0-9a-f]:)/i;

function isLoopbackHost(host) {
  return LOOPBACK_RE.test(String(host || '').trim());
}

function isPrivateHost(host) {
  const h = String(host || '').trim();
  return isLoopbackHost(h) || PRIVATE_RE.test(h);
}

/**
 * 校验 Base URL。
 * @param {string} base
 * @param {{allowLocal?: boolean}} [opts] allowLocal=true 时放行本机/内网（Ollama、自定义网关）
 * @returns {string} 空字符串表示通过，否则是给用户看的错误信息
 */
function checkBaseUrl(base, opts = {}) {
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
  if (!opts.allowLocal && isPrivateHost(parsed.hostname)) {
    return 'Base URL 不能指向本机或内网地址；如确需连接本地 Ollama / 自建网关，请选择对应服务商';
  }
  return '';
}

function originAllowed(req, allowedOrigins) {
  const origin = req.headers.origin;
  if (!origin) return true; // 命令行 / 本机脚本没有 Origin，放行（另有 token 校验）
  if (allowedOrigins && allowedOrigins.has(origin)) return true;
  try {
    const o = new URL(origin);
    return (o.hostname === '127.0.0.1' || o.hostname === 'localhost') && o.protocol === 'http:';
  } catch {
    return false;
  }
}

// 定长比较，避免通过响应时间猜测 token
function tokenEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  if (!x.length || x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

module.exports = { isLoopbackHost, isPrivateHost, checkBaseUrl, originAllowed, tokenEqual };
