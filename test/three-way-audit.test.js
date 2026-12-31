'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reconcileWithAudit, reconcilePrograms, reconcileFromSources, fromCreditAudit } = require('../public/lib/three-way-reconcile');

const audit = {
  programId: 'AUDIT-1',
  totals: { planCredits: 20, earnedCredits: 12, remainingCredits: 8 },
  requirements: [
    { requirementId: 'r1', name: '基础必修课', required: 8, earned: 5, remaining: 3 },
    { requirementId: 'r2', name: '通识教育必修课', required: 6, earned: 7, remaining: 0 },
  ],
  unclassified: ['创新创业实践'],
  warnings: ['有 1 门课程按课程名归并'],
};

const record = {
  attempts: [
    { courseName: '高等数学II', courseCode: 'M1', credits: 3, category: '基础必修课', passed: true },
    { courseName: '数据科学导论', courseCode: 'M2', credits: 2, category: '基础必修课', passed: true },
    { courseName: '大学英语（高级）', courseCode: 'E1', credits: 3, category: '通识教育必修课', passed: true },
    { courseName: '大学英语（中级）', courseCode: 'E2', credits: 3, category: '通识教育必修课', passed: true },
    { courseName: '思想道德与法治', courseCode: 'T1', credits: 2, category: '通识教育必修课', passed: false },
    { courseName: '思想道德与法治', courseCode: 'T1', credits: 2, category: '通识教育必修课', passed: true },
  ],
};

const progress = {
  requiredCredits: 20, earnedCredits: 12, currentCredits: 6,
  categories: [
    { name: '基础必修课', requiredCredits: 8, earnedCredits: 5, currentCredits: 3 },
    { name: '通识教育必修课', requiredCredits: 6, earnedCredits: 7, currentCredits: 2 },
  ],
};

test('接入 114 credit-audit：模块按审计值对比学校口径，明细重算总量', () => {
  const result = reconcileWithAudit({ audit, record, progress, gradeYear: 2026 });
  assert.equal(result.programId, 'AUDIT-1');
  assert.equal(result.totals.planCredits, 20);
  assert.equal(result.totals.plannerEarned, 12);
  assert.equal(result.totals.recordEarned, 10);
  assert.equal(result.totals.schoolCurrent, 6);
  const basic = result.modules.find(node => node.name === '基础必修课');
  assert.equal(basic.plannerEarned, 5);
  assert.equal(basic.schoolEarned, 5);
  assert.equal(basic.currentCredits, 3);
  assert.equal(result.totals.plannerVsRecord, 2);
  assert.equal(result.totals.schoolVsRecord, 2);
});

test('审计与学校口径不一致、缺学分、未分类与方案告警都会列出', () => {
  const result = reconcileWithAudit({ audit, record, progress, gradeYear: 2026 });
  const codes = result.items.map(item => item.code);
  assert.ok(codes.includes('missing_required'));
  assert.ok(codes.includes('unclassified_course'));
  assert.ok(codes.includes('planner_warning'));
  assert.ok(codes.includes('needs_recognition'));
  assert.equal(result.level, 'warn');

  const shifted = reconcileWithAudit({
    audit, record,
    progress: { ...progress, categories: [{ name: '基础必修课', requiredCredits: 8, earnedCredits: 6 }] },
    gradeYear: 2026,
  });
  const diff = shifted.items.find(item => item.code === 'school_vs_planner_diff');
  assert.ok(diff);
  assert.equal(diff.credits, 1);
});

test('多方案时按缺学分与差额排出最匹配方案', () => {
  const second = {
    programId: 'AUDIT-2',
    totals: { planCredits: 20, earnedCredits: 5, remainingCredits: 15 },
    requirements: [{ requirementId: 'x1', name: '基础必修课', required: 8, earned: 3, remaining: 5 }],
    unclassified: [],
    warnings: [],
  };
  const { results, best, ranked } = reconcilePrograms([
    { audit: second, record, progress, gradeYear: 2026 },
    { audit, record, progress, gradeYear: 2026 },
  ]);
  assert.equal(results.length, 2);
  assert.equal(best.programId, 'AUDIT-1', '缺学分更少的方案应排第一');
  assert.equal(ranked[0].programId, 'AUDIT-1');
  assert.equal(fromCreditAudit(audit).planCredits, 20);
});

test('审计与仅成绩分支成绩读取失败时保留 recordKnown=false 与缺失告警，不按 0 学分比较', () => {
  const failedRecord = { ok: false, attempts: [], error: '离线' };
  const result = reconcileWithAudit({ audit, record: failedRecord, progress, gradeYear: 2026 });
  assert.equal(result.recordKnown, false);
  assert.equal(result.totals.recordEarned, null, '成绩不可用不得核算为 0');
  assert.equal(result.totals.plannerVsRecord, null);
  assert.equal(result.totals.schoolVsRecord, null);
  assert.ok(result.items.some(item => item.code === 'grade_record_missing'));
  assert.equal(result.modules[0].schoolEarned, 5, '仍可比较审计与学校汇总');

  const viaSources = reconcileFromSources({ audit, record: failedRecord, progress, gradeYear: 2026 });
  assert.equal(viaSources.recordKnown, false);
  assert.equal(viaSources.totals.recordEarned, null);
  assert.equal(viaSources.totals.plannerVsRecord, null);
  assert.equal(viaSources.totals.schoolVsRecord, null);
  assert.ok(viaSources.items.some(item => item.code === 'grade_record_missing'));
});

test('审计子要求保留并报告必需子项缺口，即使父项总学分已满足', () => {
  const auditWithSub = {
    programId: 'AUDIT-SUB',
    totals: { planCredits: 10, earnedCredits: 10, remainingCredits: 0 },
    requirements: [{
      requirementId: 'p1', name: '通识必修', required: 10, earned: 10, remaining: 0,
      subRequirements: [
        { requirementId: 's1', name: '思政知识群', kind: 'knowledge-group', mandatory: true, required: 4, earned: 2, remaining: 2 },
        { requirementId: 's2', name: '拓展选修群', kind: 'knowledge-group', mandatory: false, required: 4, earned: 1, remaining: 3 },
      ],
    }],
  };
  const result = reconcileWithAudit({ audit: auditWithSub, record: { attempts: [] }, progress: {}, gradeYear: 2026 });
  const parent = result.modules[0];
  assert.equal(parent.plannerRemaining, 0, '父项总学分已满足');
  assert.equal(parent.subRequirements.length, 2, '子要求保留在模块输出');
  assert.equal(parent.subRequirements[0].mandatory, true);
  assert.equal(parent.subRequirements[0].remaining, 2);
  assert.equal(parent.subRequirements[0].plannerRemaining, 2);
  const subGap = result.items.filter(item => item.code === 'missing_required' && item.name.includes('思政知识群'));
  assert.equal(subGap.length, 1, '必需子要求缺口必须告警');
  assert.equal(subGap[0].credits, 2);
  assert.equal(result.items.some(item => item.code === 'missing_required' && item.name.includes('拓展选修群')), false, '非必需子项不按必修缺口告警');
});
