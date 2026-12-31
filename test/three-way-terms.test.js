'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reconcileThreeWay, termTotalsOf, attemptAnomalies } = require('../public/lib/three-way-reconcile');

const program = { totalCredits: 12, requirements: [{ id: 'r1', name: '基础必修课', minCredits: 12, match: { category: ['基础必修课'] } }] };

test('学期覆盖：整学期全未通过单独提示，并按学期汇总学分', () => {
  const record = { attempts: [
    { courseName: '课程A', courseCode: 'A', credits: 3, term: '2024-2025-1', category: '基础必修课', passed: false },
    { courseName: '课程B', courseCode: 'B', credits: 2, term: '2024-2025-1', category: '基础必修课', passed: false },
    { courseName: '课程C', courseCode: 'C', credits: 3, term: '2024-2025-2', category: '基础必修课', passed: true },
  ] };
  const result = reconcileThreeWay({ program, record, gradeYear: 2026 });
  assert.equal(result.termTotals.length, 2);
  assert.deepEqual(result.termTotals[0], { term: '2024-2025-1', selected: 5, earned: 0, courses: 2, failed: 2 });
  assert.equal(result.termTotals[1].earned, 3);
  const failedTerm = result.items.find(item => item.code === 'term_all_failed');
  assert.ok(failedTerm);
  assert.equal(failedTerm.name, '2024-2025-1');
});

test('同一门课课程性质变化时给出属性不符提示', () => {
  const record = { attempts: [
    { courseName: '课程D', courseCode: 'D', credits: 2, term: '2024-2025-1', category: '专业选修课', passed: false },
    { courseName: '课程D', courseCode: 'D', credits: 2, term: '2025-2026-1', category: '基础必修课', passed: true },
  ] };
  const result = reconcileThreeWay({ program, record, gradeYear: 2026 });
  const mismatch = result.items.find(item => item.code === 'attribute_mismatch');
  assert.ok(mismatch);
  assert.match(mismatch.message, /专业选修课/);
  assert.match(mismatch.message, /基础必修课/);
});

test('学期汇总与异常列表可单独调用（供前端复用）', () => {
  const attempts = [
    { courseName: '课程E', courseCode: 'E', credits: 4, term: '2025-2026-1', category: '通识教育必修课', passed: false },
    { courseName: '课程E', courseCode: 'E', credits: 4, term: '2025-2026-2', category: '通识教育必修课', passed: true },
  ];
  const { termTotals, items } = termTotalsOf(attempts);
  assert.equal(termTotals.length, 2);
  assert.equal(items.length, 1);
  const all = new Map([['code:E', attempts]]);
  const anomalies = attemptAnomalies(all, 2026, { recognition: { minGradeYear: 2026, categories: ['通识教育'] } });
  assert.equal(anomalies.some(item => item.code === 'needs_recognition'), true);
});
