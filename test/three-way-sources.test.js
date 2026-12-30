'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reconcileFromSources } = require('../public/lib/three-way-reconcile');

const attempts = [
  { courseName: '高等数学II', courseCode: 'M1', credits: 3, term: '2024-2025-2', category: '基础必修课', passed: true },
  { courseName: '大学英语（高级）', courseCode: 'E1', credits: 3, term: '2025-2026-1', category: '通识教育必修课', passed: true },
  { courseName: '大学英语（中级）', courseCode: 'E2', credits: 3, term: '2024-2025-1', category: '通识教育必修课', passed: true },
];

test('有审计数据时走 credit-audit 口径', () => {
  const result = reconcileFromSources({
    attempts,
    gradeYear: 2026,
    audit: { programId: 'A', totals: { planCredits: 10, earnedCredits: 6 }, requirements: [{ requirementId: 'r1', name: '基础必修课', required: 3, earned: 3, remaining: 0 }] },
    progress: { requiredCredits: 10, earnedCredits: 6, categories: [{ name: '基础必修课', requiredCredits: 3, earnedCredits: 3 }] },
  });
  assert.equal(result.source, 'credit-audit');
  assert.equal(result.totals.planCredits, 10);
  assert.equal(result.items.some(item => item.code === 'english_exclusive_pair'), true);
});

test('只有培养方案时按模块重算', () => {
  const result = reconcileFromSources({
    attempts, gradeYear: 2026,
    program: { totalCredits: 6, requirements: [{ id: 'r1', name: '基础必修课', minCredits: 6, match: { category: ['基础必修课'] } }] },
  });
  assert.equal(result.source, 'program');
  assert.equal(result.modules[0].earned, 3);
  assert.equal(result.totals.recordEarned, 6);
});

test('只有成绩时也给学期汇总，不臆造方案差额', () => {
  const result = reconcileFromSources({ attempts });
  assert.equal(result.source, 'record-only');
  assert.equal(result.modules.length, 0);
  assert.equal(result.totals.difference, null);
  assert.equal(result.termTotals.length, 3);
});
