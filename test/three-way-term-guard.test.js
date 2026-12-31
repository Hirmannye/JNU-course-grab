'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reconcileThreeWay, termKey } = require('../public/lib/three-way-reconcile');

const program = { totalCredits: 6, requirements: [{ id: 'r1', name: '基础必修课', minCredits: 6, match: { category: ['基础必修课'] } }] };
const record = { attempts: [{ courseName: '高等数学II', courseCode: 'M1', credits: 3, category: '基础必修课', passed: true, term: '2024-2025-2' }] };

test('学期写法兼容：代码式与中文式等价', () => {
  assert.equal(termKey('2024-2025-1'), '2024-2025-1');
  assert.equal(termKey('2024-2025学年第一学期'), '2024-2025-1');
  assert.equal(termKey('2024-2025学年 第2学期'), '2024-2025-2');
  assert.equal(termKey('未识别学期'), '');
});

test('培养方案学期与本档案学期不一致时给出提示', () => {
  const mismatch = reconcileThreeWay({
    program: { ...program, term: '2025-2026-1' }, record,
    progress: { currentTerm: '2025-2026学年第二学期', categories: [] },
    gradeYear: 2026,
  });
  const item = mismatch.items.find(entry => entry.code === 'plan_term_mismatch');
  assert.ok(item);
  assert.match(item.message, /不一致/);

  const same = reconcileThreeWay({
    program: { ...program, term: '2025-2026-2' }, record,
    progress: { currentTerm: '2025-2026学年第二学期', categories: [] },
    gradeYear: 2026,
  });
  assert.equal(same.items.some(entry => entry.code === 'plan_term_mismatch'), false);
});
