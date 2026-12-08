'use strict';
/**
 * 极简结构化日志：每次调用追加一行 JSON，方便事后统计用量 / 排查失败。
 * 不记录密钥、不记录完整对话正文，只记元信息。
 */
const fs = require('fs');
const path = require('path');

const LOG_DIR = process.env.WORKBENCH_LOG_DIR || path.join(__dirname, '..', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'workbench.log');

let ready = false;
function ensureDir() {
  if (ready) return true;
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    ready = true;
    return true;
  } catch {
    return false;
  }
}

function logChat(entry) {
  if (!ensureDir()) return;
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n';
  fs.appendFile(LOG_FILE, line, (err) => { if (err) { /* 日志失败不影响主流程 */ } });
}

module.exports = { logChat, LOG_FILE };
