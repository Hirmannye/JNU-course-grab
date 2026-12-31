'use strict';
// 代码兔 09:17 轮次的 src 小项：存档时间替换口径。
const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldReplaceSavedProgress } = require('../src/academic-progress');

const base = accountId => ({ profileId: 'p1', accountId, progress: { studentCode: accountId, calculatedAt: '' } });

test('学业存档时间：新时间有效可替换无法解析的旧时间', () => {
  const saved = { profileId: 'p1', accountId: 'A1', progress: { studentCode: 'A1', calculatedAt: '无法解析' } };
  const incoming = { profileId: 'p1', progress: { studentCode: 'A1', calculatedAt: '2026-12-31 10:00:00' } };
  assert.equal(shouldReplaceSavedProgress({ saved, incoming, profileId: 'p1', accountId: 'A1' }), true);
});

test('学业存档时间：新时间不可解析时保留旧存档，更新的有效时间仍可覆盖', () => {
  const saved = { profileId: 'p1', accountId: 'A1', progress: { studentCode: 'A1', calculatedAt: '2026-12-30 10:00:00' } };
  const broken = { profileId: 'p1', progress: { studentCode: 'A1', calculatedAt: '坏时间' } };
  assert.equal(shouldReplaceSavedProgress({ saved, incoming: broken, profileId: 'p1', accountId: 'A1' }), false);
  const newer = { profileId: 'p1', progress: { studentCode: 'A1', calculatedAt: '2026-12-31 10:00:00' } };
  assert.equal(shouldReplaceSavedProgress({ saved, incoming: newer, profileId: 'p1', accountId: 'A1' }), true);
  const older = { profileId: 'p1', progress: { studentCode: 'A1', calculatedAt: '2026-12-29 10:00:00' } };
  assert.equal(shouldReplaceSavedProgress({ saved, incoming: older, profileId: 'p1', accountId: 'A1' }), false);
});
