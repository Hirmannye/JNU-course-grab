'use strict';

// 学业核算边角（DS · t2drd5）：成绩缺失、选修达标、同号异名、仅推荐班信息。
const test = require('node:test');
const assert = require('node:assert/strict');
const three = require('../public/lib/three-way-reconcile');
const R = require('../public/lib/course-rules');

const PROGRAM = {
  gradeYear: 2026,
  requirements: [
    { id: 'r1', name: '专业必修课', minCredits: 10, dimension: 'category', match: { category: ['专业必修课'] } },
    { id: 'r2', name: '专业选修课', minCredits: 4, dimension: 'category', match: { category: ['专业选修课'] } },
  ],
};

test('成绩读取失败（无 attempts）时不得判成整片缺学分', () => {
  const result = three.reconcileFromSources({
    program: PROGRAM,
    record: { ok: false, error: '模拟成绩读取失败', attempts: [] },
    gradeYear: 2026,
  });
  const codes = result.items.map(item => item.code);
  assert.equal(result.recordKnown, false, '结果需标记成绩不可用');
  assert.ok(codes.includes('grade_record_missing'), '应给出成绩缺失告警：' + codes.join(','));
  assert.equal(codes.includes('missing_required'), false, '成绩缺失时不得输出缺学分结论');
  assert.ok(result.modules.every(m => m.earnedKnown === false), '模块应标记为未知而非 0 学分欠修');
});

test('选修已达要求时不报缺，必修不足才报', () => {
  const record = { attempts: [
    { courseName: '专业选修甲', courseCode: 'E1', credits: 4, term: '2025-2026-1', category: '专业选修课', passed: true },
    { courseName: '专业必修甲', courseCode: 'M1', credits: 6, term: '2025-2026-1', category: '专业必修课', passed: true },
  ] };
  const result = three.reconcileFromSources({ program: PROGRAM, record, gradeYear: 2026 });
  const elective = result.modules.find(m => m.requirementId === 'r2');
  const required = result.modules.find(m => m.requirementId === 'r1');
  assert.equal(elective.sufficient, true);
  assert.equal(elective.remaining, 0);
  assert.equal(required.sufficient, false);
  const names = result.items.filter(i => i.code === 'missing_required').map(i => i.name);
  assert.ok(names.every(n => !n.includes('专业选修课')), '选修已达标不得进缺学分清单：' + names.join(','));
  assert.ok(names.some(n => n.includes('专业必修课')), '必修不足应报缺');
});

test('同一课程号不同课名：不合并、不互相抵扣、也不误报重复修读', () => {
  const record = { attempts: [
    { courseName: '数据结构', courseCode: 'CS101', credits: 3, term: '2025-2026-1', category: '专业必修课', passed: true },
    { courseName: '算法设计', courseCode: 'CS101', credits: 2, term: '2025-2026-2', category: '专业必修课', passed: true },
  ] };
  const result = three.reconcileFromSources({ program: PROGRAM, record, gradeYear: 2026 });
  assert.equal(result.totals.recordEarned, 5, '同号异名是两门课，学分应相加');
  const dup = result.items.filter(i => i.code === 'duplicate_attempt');
  assert.equal(dup.length, 0, '同号异名不得当成重复修读：' + JSON.stringify(dup));
});

test('仅推荐班信息（无方案节点、非必修标签）不判待修必修', () => {
  const data = { program: { courses: [
    { courseKey: 'k1', courseName: '推荐班课程', category: '通识教育选修课', offered: true, nodeIds: [], inProgram: false },
    { courseKey: 'k2', courseName: '仅信息课程', kind: '专业选修课', offered: true, nodeIds: [] },
    { courseKey: 'k3', courseName: '无标签开课课程', offered: true, nodeIds: [] },
  ] } };
  const plan = { picked: [], selected: [], rows: [{ id: 'r2', parentId: null, requiredCredits: 4, remaining: 2 }] };
  const list = R.futureCourses(data, plan, []);
  assert.deepEqual(list.map(course => course.courseKey), ['k3'], '两门无节点选修课被过滤，无标签开课课程进入列表');
  assert.equal(list[0].status, '待核对', '无方案节点且无课程性质标签的开课课程状态为待核对');
  for (const course of list) {
    assert.notEqual(course.status, '待修必修', course.courseName + ' 仅推荐班信息不得判待修必修');
  }
});

test('仅成绩分支在 record.ok=false 时保留成绩不可用状态而非 0 学分', () => {
  const only = three.reconcileFromSources({
    record: { ok: false, attempts: [], error: '断网' },
    progress: { earnedCredits: 12 },
  });
  assert.equal(only.recordKnown, false);
  assert.equal(only.totals.recordEarned, null);
  assert.ok(only.items.some(item => item.code === 'grade_record_missing'));
  const notFailed = three.reconcileFromSources({ attempts: [] });
  assert.equal(notFailed.recordKnown, true, '未传 ok=false 时不误判为成绩读取失败');
});

test('英语互斥先按 courseKey 去重：同课括号差异不误删，异课仍二选一', () => {
  const sameCourseAttempts = [
    { courseName: '大学英语（高级）', courseCode: 'E1', credits: 3, term: '2025-2026-1', category: '通识教育必修课', passed: true },
    { courseName: '大学英语(高级)', courseCode: 'E1', credits: 3, term: '2025-2026-2', category: '通识教育必修课', passed: true },
  ];
  const program = { totalCredits: 20, requirements: [{ id: 'r1', name: '通识教育必修课', minCredits: 6, match: { category: ['通识教育必修课'] } }] };
  const audit = { programId: 'A', totals: { planCredits: 20, earnedCredits: 3 }, requirements: [] };

  const byProgram = three.reconcileThreeWay({ program, record: { attempts: sameCourseAttempts }, gradeYear: 2026 });
  assert.equal(byProgram.totals.recordEarned, 3, '培养方案分支同一 courseKey 只计一次');
  assert.equal(byProgram.items.some(i => i.code === 'english_exclusive_pair'), false, '同一课程身份不得触发互斥删除');

  const byAudit = three.reconcileWithAudit({ audit, record: { attempts: sameCourseAttempts }, gradeYear: 2026 });
  assert.equal(byAudit.totals.recordEarned, 3, '审计分支同一 courseKey 不误删为 0');
  assert.equal(byAudit.items.some(i => i.code === 'english_exclusive_pair'), false);

  const byRecordOnly = three.reconcileFromSources({ record: { ok: true, attempts: sameCourseAttempts }, gradeYear: 2026 });
  assert.equal(byRecordOnly.totals.recordEarned, 3, '仅成绩分支同一 courseKey 不误删为 0');
  assert.equal(byRecordOnly.items.some(i => i.code === 'english_exclusive_pair'), false);

  const diffCourses = [
    { courseName: '大学英语（高级）', courseCode: 'E1', credits: 3, category: '通识教育必修课', passed: true },
    { courseName: '大学英语（中级）', courseCode: 'E2', credits: 3, category: '通识教育必修课', passed: true },
  ];
  for (const r of [
    three.reconcileThreeWay({ program, record: { attempts: diffCourses }, gradeYear: 2026 }),
    three.reconcileWithAudit({ audit, record: { attempts: diffCourses }, gradeYear: 2026 }),
    three.reconcileFromSources({ attempts: diffCourses, gradeYear: 2026 }),
  ]) {
    assert.equal(r.totals.recordEarned, 3, '不同课程身份仍二选一计一次');
    const pair = r.items.find(i => i.code === 'english_exclusive_pair');
    assert.ok(pair, '不同课程身份触发互斥提示');
    assert.doesNotMatch(pair.name, /code:/, '提示名称使用课程名而非内部键');
  }
});
