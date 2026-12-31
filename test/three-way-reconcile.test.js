'use strict';

// 三方核算离线回归：培养方案 × 学业完成 × 历次成绩，只用虚构数据。
const test = require('node:test');
const assert = require('node:assert/strict');
const { reconcileThreeWay } = require('../public/lib/three-way-reconcile');

const program = {
  programId: 'FAKE-PLAN-2026',
  totalCredits: 20,
  requirements: [
    { id: 'r1', name: '基础必修课', dimension: 'category', minCredits: 8, match: { category: ['基础必修课'] } },
    { id: 'r2', name: '通识教育必修课', dimension: 'category', minCredits: 6, match: { category: ['通识教育必修课'] } },
    { id: 'r3', name: '专业选修课', dimension: 'category', minCredits: 6, match: { category: ['专业选修课'] } },
  ],
};

const record = {
  attempts: [
    { courseName: '高等数学II', courseCode: '07010009', credits: 3, term: '2024-2025-2', category: '基础必修课', passed: true },
    { courseName: '数据科学导论', courseCode: '11022170', credits: 2, term: '2025-2026-1', category: '基础必修课', passed: true },
    { courseName: '大学英语（高级）', courseCode: 'ENG-A', credits: 3, term: '2025-2026-1', category: '通识教育必修课', passed: true },
    { courseName: '大学英语（中级）', courseCode: 'ENG-B', credits: 3, term: '2024-2025-2', category: '通识教育必修课', passed: true },
    { courseName: '军事理论', courseCode: 'TONG-1', credits: 2, term: '2024-2025-1', category: '通识教育必修课', passed: true },
    { courseName: '思想道德与法治', courseCode: 'TONG-2', credits: 2, term: '2024-2025-1', category: '通识教育必修课', passed: false },
    { courseName: '思想道德与法治', courseCode: 'TONG-2', credits: 2, term: '2025-2026-1', category: '通识教育必修课', passed: true },
    { courseName: '创新创业实践', courseCode: 'X-9', credits: 1, term: '2025-2026-1', category: '课外实践', passed: true },
  ],
};

const progress = {
  requiredCredits: 20,
  earnedCredits: 15,
  categories: [
    { name: '基础必修课', requiredCredits: 8, earnedCredits: 5 },
    { name: '通识教育必修课', requiredCredits: 6, earnedCredits: 7 },
    { name: '专业选修课', requiredCredits: 6, earnedCredits: 0 },
  ],
};

test('三方对账：模块差额按成绩明细核算，并与学校学业完成逐项比对', () => {
  const result = reconcileThreeWay({ program, record, progress, gradeYear: 2026 });
  const basic = result.modules.find(node => node.name === '基础必修课');
  assert.equal(basic.required, 8);
  assert.equal(basic.earned, 5);
  assert.equal(basic.remaining, 3);
  assert.equal(basic.schoolEarned, 5);
  assert.equal(basic.difference, 0);
  assert.equal(basic.sufficient, false);
  const tongshi = result.modules.find(node => node.name === '通识教育必修课');
  assert.equal(tongshi.earned, 7);
  assert.equal(tongshi.difference, 0);
  const elective = result.modules.find(node => node.name === '专业选修课');
  assert.equal(elective.earned, 0);
  assert.equal(elective.remaining, 6);
});

test('大学英语高级与中级二选一：同时通过只计一次并给出提示', () => {
  const result = reconcileThreeWay({ program, record, progress, gradeYear: 2026 });
  const pair = result.items.find(item => item.code === 'english_exclusive_pair');
  assert.ok(pair, '必须提示二选一');
  assert.equal(pair.credits, 3);
  assert.match(pair.message, /二选一/);
  assert.equal(result.totals.recordEarned, 13);
});

test('未分类课程、缺学分、重修通识需课程认定都会列出', () => {
  const result = reconcileThreeWay({ program, record, progress, gradeYear: 2026 });
  const codes = result.items.map(item => item.code);
  assert.ok(codes.includes('unclassified_course'));
  assert.ok(codes.includes('missing_required'));
  assert.ok(codes.includes('needs_recognition'));
  assert.equal(result.level, 'warn');
});

test('26 级之前不要求课程认定；学校口径与明细不一致时给出差额', () => {
  const old = reconcileThreeWay({ program, record, progress, gradeYear: 2025 });
  assert.equal(old.items.some(item => item.code === 'needs_recognition'), false);
  assert.ok(old.items.some(item => item.code === 'duplicate_attempt'));
  const shifted = reconcileThreeWay({
    program, record,
    progress: { ...progress, earnedCredits: 99, categories: [{ name: '基础必修课', requiredCredits: 8, earnedCredits: 6 }] },
    gradeYear: 2026,
  });
  assert.ok(shifted.items.some(item => item.code === 'school_vs_record_diff'));
  assert.equal(shifted.totals.difference, 86);
});

test('缺少学业完成数据时不臆造差额，只按成绩明细给结论', () => {
  const result = reconcileThreeWay({ program, record, gradeYear: 2026 });
  assert.equal(result.totals.schoolEarned, null);
  assert.equal(result.totals.difference, null);
  assert.equal(result.modules.every(node => node.schoolEarned === null), true);
});
