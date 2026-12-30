'use strict';

// 跨模块集成：114 预览解析（planner-preview）→ 三方核算；成绩接口行映射（grade-history）→ 明细。
const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePreview } = require('../public/lib/planner-preview');
const { reconcileWithAudit, reconcileFromSources } = require('../public/lib/three-way-reconcile');
const { mapApiRow } = require('../src/grade-history');

const auditJson = {
  schemaVersion: 1,
  kind: 'credit-audit',
  programId: 'FAKE-AUDIT-2026',
  generatedAt: '2026-12-30T10:00:00+08:00',
  totals: { planCredits: 12, selectedCredits: 10, earnedCredits: 8, remainingCredits: 4, sufficient: false },
  requirements: [
    { requirementId: 'r1', name: '基础必修课', dimension: 'category', required: 8, selected: 8, earned: 5, remaining: 3, sufficient: false },
    { requirementId: 'r2', name: '通识教育必修课', dimension: 'category', required: 4, selected: 2, earned: 3, remaining: 1, sufficient: false },
  ],
  termTotals: [{ term: '2024-2025-2', selectedCredits: 3, earnedCredits: 3, selectedCourses: 1, earnedCourses: 1 }],
  unclassified: ['创新创业实践'],
  warnings: ['按名称归并了 1 门课程'],
};

const apiRows = [
  { XNM: '2024', XQM: '2', KCMC: '高等数学II', KCH: 'M1', XF: '3', CJ: '88', KCXZ: '基础必修课', SFJG: '1' },
  { XNM: '2025', XQM: '1', KCMC: '大学英语（高级）', KCH: 'E1', XF: '3', CJ: '90', KCXZ: '通识教育必修课', SFJG: '1' },
  { XNM: '2024', XQM: '1', KCMC: '大学英语（中级）', KCH: 'E2', XF: '3', CJ: '85', KCXZ: '通识教育必修课', SFJG: '1' },
];

const progress = {
  requiredCredits: 12, earnedCredits: 8, currentCredits: 4,
  categories: [
    { name: '基础必修课', requiredCredits: 8, earnedCredits: 5, currentCredits: 3 },
    { name: '通识教育必修课', requiredCredits: 4, earnedCredits: 3, currentCredits: 1 },
  ],
};

function auditOf(json) {
  const parsed = parsePreview(json);
  if (parsed && parsed.ok === false) throw new Error(parsed.error || '预览解析失败');
  return parsed && parsed.ok === undefined ? parsed : parsed.data;
}

test('114 预览 → 三方核算：模块口径与学校一致时不报差额', () => {
  const audit = auditOf(auditJson);
  const attempts = apiRows.map(mapApiRow).filter(Boolean);
  const result = reconcileWithAudit({ audit, record: { attempts }, progress, gradeYear: 2026 });
  assert.equal(result.programId, 'FAKE-AUDIT-2026');
  assert.equal(result.totals.planCredits, 12);
  assert.equal(result.totals.plannerEarned, 8);
  assert.equal(result.totals.recordEarned, 6, '英语二选一只计一门');
  assert.equal(result.totals.schoolEarned, 8);
  assert.equal(result.items.some(item => item.code === 'school_vs_planner_diff'), false);
  assert.ok(result.items.some(item => item.code === 'english_exclusive_pair'));
  assert.ok(result.items.some(item => item.code === 'unclassified_course'));
  assert.ok(result.items.some(item => item.code === 'planner_warning'));
});

test('一站式入口接受 114 审计与成绩行，返回 source=credit-audit', () => {
  const audit = auditOf(auditJson);
  const attempts = apiRows.map(mapApiRow).filter(Boolean);
  const result = reconcileFromSources({ attempts, progress, audit, gradeYear: 2026 });
  assert.equal(result.source, 'credit-audit');
  assert.equal(result.modules.length, 2);
  assert.equal(result.modules[0].currentCredits, 3);
  assert.equal(result.totals.schoolCurrent, 4);
});
