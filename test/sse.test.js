'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { consumeSSE, startHeartbeat } = require('../src/sse');

function fakeResp(chunks) {
  return {
    body: (async function* () {
      for (const c of chunks) yield Buffer.from(c, 'utf8');
    })(),
  };
}

test('解析普通 data 行与 [DONE]', async () => {
  const got = [];
  await consumeSSE(fakeResp(['data: {"a":1}\n\n', 'data: [DONE]\n\n', 'data: {"a":2}\n\n']), (o) => got.push(o));
  assert.deepStrictEqual(got, [{ a: 1 }]);
});

test('兼容 CRLF 与注释心跳', async () => {
  const got = [];
  await consumeSSE(fakeResp([': ping\r\n\r\n', 'data: {"x":"y"}\r\n\r\n']), (o) => got.push(o));
  assert.deepStrictEqual(got, [{ x: 'y' }]);
});

test('非法 JSON 不抛错', async () => {
  const got = [];
  await consumeSSE(fakeResp(['data: {bad}\n\n', 'data: {"ok":true}\n\n']), (o) => got.push(o));
  assert.deepStrictEqual(got, [{ ok: true }]);
});

test('心跳按间隔写出并可以停止', async () => {
  const writes = [];
  const res = { writableEnded: false, write: (s) => writes.push(s) };
  const stop = startHeartbeat(res, 20);
  await new Promise((r) => setTimeout(r, 70));
  stop();
  const n = writes.length;
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(n >= 1, '至少写一次心跳');
  assert.strictEqual(writes.length, n, '停止后不再写');
});
