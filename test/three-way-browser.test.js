'use strict';

// 浏览器加载形态回归：CSP 严格模式下不能有内联脚本/模块语法，UMD 必须挂到 window 且可调用。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('three-way-reconcile 在浏览器环境下挂到 window 并可调用', () => {
  const file = path.join(__dirname, '..', 'public', 'lib', 'three-way-reconcile.js');
  const code = fs.readFileSync(file, 'utf8');
  assert.equal(/\bimport\b|\bexport\b/.test(code), false, '不得使用 ES module 语法');
  const sandbox = { window: {}, module: undefined, exports: undefined, require: undefined };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'three-way-reconcile.js' });
  const api = sandbox.window.ThreeWayReconcile;
  assert.ok(api, 'window.ThreeWayReconcile 必须存在');
  const result = api.reconcileFromSources({ attempts: [
    { courseName: '高等数学II', courseCode: 'M1', credits: 3, category: '基础必修课', passed: true, term: '2024-2025-2' },
  ] });
  assert.equal(result.source, 'record-only');
  assert.equal(result.termTotals.length, 1);
});

test('模块不引用任何第三方依赖', () => {
  const file = path.join(__dirname, '..', 'public', 'lib', 'three-way-reconcile.js');
  const code = fs.readFileSync(file, 'utf8');
  assert.equal(/require\(['"](?!node:)/.test(code), false, '只允许内置 node: 模块');
  assert.equal(/https?:\/\//.test(code), false, '不得内置外链');
});
