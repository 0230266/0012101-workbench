'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { checkBaseUrl, isPrivateHost, isLoopbackHost, tokenEqual } = require('../src/security');

test('Base URL 只允许 http/https', () => {
  assert.match(checkBaseUrl('file:///etc/passwd'), /http/);
  assert.match(checkBaseUrl('ftp://example.com'), /http/);
});

test('Base URL 不接受账号密码', () => {
  assert.match(checkBaseUrl('https://user:pass@api.openai.com/v1'), /账号密码/);
});

test('默认拦截内网地址，本机回环放行（本地中转 / Ollama 常用）', () => {
  assert.strictEqual(checkBaseUrl('http://localhost:11434/v1'), '');
  assert.strictEqual(checkBaseUrl('http://127.0.0.1:3000/v1'), '');
  assert.match(checkBaseUrl('http://192.168.1.10:8080/v1'), /内网/);
  assert.match(checkBaseUrl('http://10.0.0.5/v1'), /内网/);
  assert.match(checkBaseUrl('http://172.20.0.3/v1'), /内网/);
});

test('Ollama / 自定义场景可放行本机', () => {
  assert.strictEqual(checkBaseUrl('http://localhost:11434/v1', { allowLocal: true }), '');
  assert.strictEqual(checkBaseUrl('http://127.0.0.1:8080/v1', { allowLocal: true }), '');
});

test('公网 HTTPS 地址通过', () => {
  assert.strictEqual(checkBaseUrl('https://api.openai.com/v1'), '');
  assert.strictEqual(checkBaseUrl('https://api.deepseek.com/v1'), '');
});

test('私网判定', () => {
  assert.strictEqual(isPrivateHost('10.1.2.3'), true);
  assert.strictEqual(isPrivateHost('192.168.0.1'), true);
  assert.strictEqual(isPrivateHost('127.0.0.1'), true);
  assert.strictEqual(isPrivateHost('8.8.8.8'), false);
  assert.strictEqual(isLoopbackHost('localhost'), true);
  assert.strictEqual(isLoopbackHost('example.com'), false);
});

test('token 定长比较', () => {
  assert.strictEqual(tokenEqual('abc', 'abc'), true);
  assert.strictEqual(tokenEqual('abc', 'abd'), false);
  assert.strictEqual(tokenEqual('abc', 'abcd'), false);
  assert.strictEqual(tokenEqual('', ''), false);
});
