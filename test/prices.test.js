'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { estimateCost, PRICES } = require('../src/prices');

test('已知型号按输入/输出单价计算', () => {
  const c = estimateCost('openai', 'gpt-4o', { input: 1000, output: 1000 });
  assert.ok(c);
  assert.strictEqual(c.usd, 0.0125);
  assert.strictEqual(c.inputPer1M, 2.5);
  assert.strictEqual(c.outputPer1M, 10);
});

test('带日期后缀的型号也能匹配', () => {
  const c = estimateCost('anthropic', 'claude-sonnet-4-5-20250929', { input: 1e6, output: 0 });
  assert.ok(c);
  assert.strictEqual(c.usd, 3);
});

test('未收录型号返回 null，不瞎估', () => {
  assert.strictEqual(estimateCost('openai', 'unknown-model-xyz', { input: 100, output: 100 }), null);
  assert.strictEqual(estimateCost('ollama', 'qwen3:8b', { input: 100, output: 100 }), null);
});

test('usage 不完整返回 null', () => {
  assert.strictEqual(estimateCost('openai', 'gpt-4o', null), null);
  assert.strictEqual(estimateCost('openai', 'gpt-4o', { input: 1 }), null);
});

test('价目表结构合法', () => {
  for (const [provider, table] of Object.entries(PRICES)) {
    for (const [model, price] of Object.entries(table)) {
      assert.ok(Array.isArray(price) && price.length === 2, `${provider}/${model} 价格格式错误`);
      assert.ok(price.every((n) => Number.isFinite(n) && n >= 0), `${provider}/${model} 价格非法`);
    }
  }
});
