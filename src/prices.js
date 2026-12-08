'use strict';
/**
 * 费用估算（美元 / 百万 tokens）。
 * 只用于界面展示量级，厂商调价后改这张表即可；表里没有的型号返回 null，不瞎猜。
 * 数据参考各厂商 2025 年公开价目，按“输入/输出”顺序。
 */
const PRICES = {
  openai: {
    'gpt-4o': [2.5, 10],
    'gpt-4o-mini': [0.15, 0.6],
    'gpt-4.1': [2, 8],
    'gpt-4.1-mini': [0.4, 1.6],
    'gpt-4.1-nano': [0.1, 0.4],
    'o4-mini': [0.9, 3.6],
    'gpt-5': [4, 16],
    'gpt-5-mini': [0.5, 2],
  },
  anthropic: {
    'claude-sonnet-4-5': [3, 15],
    'claude-opus-4-1': [15, 30],
    'claude-haiku-4-5': [1, 5],
    'claude-sonnet-4': [3, 15],
  },
  gemini: {
    'gemini-2.5-pro': [1.25, 10],
    'gemini-2.5-flash': [0.3, 0.6],
    'gemini-2.5-flash-lite': [0.15, 0.3],
    'gemini-2.0-flash': [0.1, 0.1],
  },
  deepseek: {
    'deepseek-chat': [0.3, 0.6],
    'deepseek-reasoner': [0.5, 1],
    'deepseek-v3.2': [0.3, 0.6],
  },
  zhipu: {
    'glm-4.6': [0.6, 0.6],
    'glm-4.5': [0.6, 0.6],
    'glm-4.5-air': [0.2, 0.2],
    'glm-4-flash': [0, 0],
  },
  moonshot: {
    'kimi-k2-0905-preview': [0.6, 2.4],
    'moonshot-v1-32k': [0.3, 0.6],
  },
  dashscope: {
    'qwen3-max': [0.4, 1.2],
    'qwen-plus': [0.3, 0.6],
    'qwen-turbo': [0.05, 0.1],
    'qwen3-coder-plus': [0.4, 1.2],
  },
};

function estimateCost(provider, model, usage) {
  if (!usage || typeof usage.input !== 'number' || typeof usage.output !== 'number') return null;
  const table = PRICES[provider];
  if (!table) return null; // 聚合平台 / 自建服务价格差异太大，不估算
  const name = String(model || '');
  let hit = null;
  let matched = '';
  for (const key of Object.keys(table)) {
    if (name === key || name.startsWith(key)) { hit = table[key]; matched = key; break; }
  }
  if (!hit) return null;
  const usd = (usage.input / 1e6) * hit[0] + (usage.output / 1e6) * hit[1];
  return {
    usd: Number(usd.toFixed(6)),
    inputPer1M: hit[0],
    outputPer1M: hit[1],
    matchedModel: matched,
  };
}

module.exports = { PRICES, estimateCost };
