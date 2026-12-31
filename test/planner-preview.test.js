/* 114 规划数据本地预览解析测试：全部虚构 fixture，不读外部仓库、不碰个人档案。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../public/lib/planner-preview');

// 与 credit-engine.js 同构：unclassified 是「未匹配上的已通过课程名」字符串数组。
// recordId / profileId / studentCode 是故意塞进去的个人标识，必须被丢弃。
function auditFixture(overrides) {
  return Object.assign({
    schemaVersion: 1,
    kind: 'credit-audit',
    programId: 'glxy-kjx-2024',
    recordId: '20231234567',
    profileId: 'profile-real-person',
    generatedAt: '2026-12-25T21:55:00+08:00',
    totals: { planCredits: 160, selectedCredits: 93, earnedCredits: 83, remainingCredits: 77, sufficient: false },
    requirements: [
      { requirementId: 'general-required', name: '通识教育必修课', dimension: 'category', required: 40, selected: 33, earned: 29, remaining: 11, sufficient: false },
      {
        requirementId: 'major-elective', name: '专业选修课', dimension: 'category',
        required: 18, selected: 6, earned: 6, remaining: 12, sufficient: false,
        subRequirements: [
          { requirementId: 'accounting-knowledge-group', name: '财会管理知识群', dimension: 'group', required: 12, selected: 4, earned: 4, remaining: 8, sufficient: false, kind: 'knowledge-group', mandatory: true },
        ],
      },
    ],
    termTotals: [
      { term: '2024-2025学年 第1学期', selectedCredits: 25, earnedCredits: 22, selectedCourses: 9, earnedCourses: 8 },
    ],
    unclassified: ['未归类选修甲', '未归类选修乙'],
    warnings: ['accounting-knowledge-group 是 subRequirements，不能与六类 remaining 相加。'],
  }, overrides || {});
}

function planFixture(overrides) {
  return Object.assign({
    schemaVersion: 1,
    kind: 'ideal-study-plan',
    planId: 'sample-ideal-plan-1',
    profileId: 'profile-real-person',
    programId: 'glxy-kjx-2024',
    inputRecordId: '20231234567',
    generatedAt: '2026-12-25T21:55:00+08:00',
    algorithmVersion: 'sample-manual-v0',
    status: 'example',
    note: '样例仅展示数据结构。',
    assumptions: { termCredits: [22, 22, 19, 14], source: '114 学分计划表的学期计划列' },
    summary: { planCredits: 160, earnedCredits: 83, remainingCredits: 77, plannedCredits: 77 },
    terms: [
      {
        term: '2026-2027学年 第1学期', targetCredits: 22,
        notes: '按培养方案顺序建议',
        courses: [
          { courseName: '基础会计学', credits: 3, category: '基础必修课', group: '基础必修课', fulfills: ['foundation-required'] },
          { courseName: '待定选修', credits: 2, group: '专业选修课', fulfills: ['major-elective'], placeholder: true },
        ],
      },
    ],
    unmetRequirements: [{ requirementId: 'general-required', remainingCredits: 11 }],
    warnings: ['该样例不是最终算法。'],
  }, overrides || {});
}

test('credit-audit：字段名与引擎一致，unclassified 是课程名字符串数组', () => {
  const out = P.parsePreview(auditFixture());
  assert.equal(out.kind, 'credit-audit');
  assert.equal(out.programId, 'glxy-kjx-2024');
  assert.deepEqual(out.totals, { planCredits: 160, selectedCredits: 93, earnedCredits: 83, remainingCredits: 77, sufficient: false });
  assert.deepEqual(out.unclassified, ['未归类选修甲', '未归类选修乙']);
  assert.equal(out.requirements.length, 2);
  const group = out.requirements[1].subRequirements[0];
  assert.equal(group.requirementId, 'accounting-knowledge-group');
  assert.equal(group.kind, 'knowledge-group');
  assert.equal(group.mandatory, true);
  assert.deepEqual(out.termTotals[0], { term: '2024-2025学年 第1学期', selectedCredits: 25, earnedCredits: 22, selectedCourses: 9, earnedCourses: 8 });
  assert.equal(out.warnings.length, 1);
});

test('ideal-study-plan：term.notes 与 course.placeholder 都保留', () => {
  const out = P.parsePreview(planFixture());
  assert.equal(out.terms[0].term, '2026-2027学年 第1学期');
  assert.equal(out.terms[0].targetCredits, 22);
  assert.equal(out.terms[0].notes, '按培养方案顺序建议');
  assert.equal(out.terms[0].courses[1].placeholder, true);
  assert.equal('placeholder' in out.terms[0].courses[0], false, '未标记占位的课程不补 false');
  assert.deepEqual(out.terms[0].courses[0].fulfills, ['foundation-required']);
  assert.equal(out.terms[0].courses[1].group, '专业选修课');
  assert.deepEqual(out.unmetRequirements, [{ requirementId: 'general-required', remainingCredits: 11 }]);
});

test('缺失值不猜 0 或空串：可选字段缺失时干脆不出现该键', () => {
  const audit = P.parsePreview(auditFixture({
    generatedAt: undefined,
    requirements: [{ requirementId: 'r1', name: '某类', required: 10, earned: 2, remaining: 8 }],
    termTotals: [{ term: 'T1' }],
  }));
  assert.equal('generatedAt' in audit, false);
  const req = audit.requirements[0];
  assert.equal('selected' in req, false, 'selected 缺失不能补 0');
  assert.equal('sufficient' in req, false, 'sufficient 缺失不能补 false');
  assert.equal('dimension' in req, false);
  const term = audit.termTotals[0];
  assert.deepEqual(Object.keys(term), ['term'], '缺的学分字段一个都不能补 0');

  const plan = P.parsePreview(planFixture({
    summary: { earnedCredits: 83, remainingCredits: 77, plannedCredits: 77 },
    terms: [{ term: 'T1', targetCredits: 10, courses: [{ courseName: '课', credits: 2 }] }],
    assumptions: {},
  }));
  assert.equal('planCredits' in plan.summary, false, 'architecture 的文件4 样例里 planCredits 可缺');
  assert.equal('notes' in plan.terms[0], false);
  assert.deepEqual(Object.keys(plan.terms[0].courses[0]), ['courseName', 'credits']);
  assert.deepEqual(plan.assumptions, {});
});

test('个人信息不外泄：标识字段与原始 state 都不进结果', () => {
  const dirty = auditFixture({
    studentCode: '20231234567',
    studentName: '张三',
    token: '{{SECRET_ygqn3jsl}}-value',
    cookie: 'JSESSIONID=abc',
    state: { courses: [{ teachingClassId: 'X1' }] },
  });
  const out = P.parsePreview(dirty);
  const flat = JSON.stringify(out);
  for (const leaked of ['20231234567', 'profile-real-person', '张三', 'secret-token-value', 'JSESSIONID', 'teachingClassId']) {
    assert.equal(flat.includes(leaked), false, '不该出现: ' + leaked);
  }
  assert.equal('recordId' in out, false);
  assert.equal('profileId' in out, false);
});

test('错误信息只描述结构，不回显输入值', () => {
  const err1 = (() => { try { P.parsePreview({ schemaVersion: 1, kind: '20231234567' }); } catch (e) { return e.message; } return ''; })();
  assert.match(err1, /不支持的数据类型/);
  assert.equal(err1.includes('20231234567'), false, '错误里不能回显原始 kind');
  const err2 = (() => { try { P.parsePreview({ schemaVersion: 20231234567, kind: 'credit-audit' }); } catch (e) { return e.message; } return ''; })();
  assert.match(err2, /仅支持 schemaVersion: 1/);
  assert.equal(err2.includes('20231234567'), false, '错误里不能回显原始版本值');
});

test('不修改输入对象，也不返回同一个引用', () => {
  const input = planFixture();
  const snapshot = JSON.stringify(input);
  const out = P.parsePreview(input);
  assert.equal(JSON.stringify(input), snapshot);
  assert.notEqual(out, input);
  assert.notEqual(out.terms[0], input.terms[0]);
});

test('入口校验：非对象、版本号、kind', () => {
  assert.throws(() => P.parsePreview(null), /预览数据必须是一个 JSON 对象/);
  assert.throws(() => P.parsePreview([]), /预览数据必须是一个 JSON 对象/);
  assert.throws(() => P.parsePreview('{}'), /预览数据必须是一个 JSON 对象/);
  assert.throws(() => P.parsePreview({ schemaVersion: 2, kind: 'credit-audit' }), /仅支持 schemaVersion: 1/);
  assert.throws(() => P.parsePreview({ schemaVersion: 1, kind: 'course-list' }), /只接受 credit-audit 或 ideal-study-plan/);
});

test('数值与类型校验：缺必填、负数、非有限、超上限、非整数都拒绝', () => {
  assert.throws(() => P.parsePreview(auditFixture({ totals: { planCredits: 1 } })), /selectedCredits 不能为空/);
  assert.throws(() => P.parsePreview(auditFixture({ totals: { planCredits: -1, selectedCredits: 1, earnedCredits: 1, remainingCredits: 1 } })), /不能是负数/);
  assert.throws(() => P.parsePreview(auditFixture({ totals: { planCredits: NaN, selectedCredits: 1, earnedCredits: 1, remainingCredits: 1 } })), /必须是有限数字/);
  assert.throws(() => P.parsePreview(auditFixture({ totals: { planCredits: 1e9, selectedCredits: 1, earnedCredits: 1, remainingCredits: 1 } })), /超过允许上限/);
  assert.throws(() => P.parsePreview(auditFixture({ termTotals: [{ term: 'T', selectedCourses: 1.5 }] })), /selectedCourses 必须是整数/);
  assert.throws(() => P.parsePreview(auditFixture({ programId: 123 })), /programId 必须是字符串/);
  assert.throws(() => P.parsePreview(auditFixture({ programId: '  ' })), /programId 不能为空/);
  assert.throws(() => P.parsePreview(auditFixture({ unclassified: [{}] })), /必须是字符串/);
  assert.throws(() => P.parsePreview(planFixture({ summary: { earnedCredits: 1 } })), /remainingCredits 不能为空/);
});

test('数量与长度上限', () => {
  const many = Array.from({ length: P.LIMITS.maxTermTotals + 1 }, (_, i) => ({ term: 'T' + i }));
  assert.throws(() => P.parsePreview(auditFixture({ termTotals: many })), /termTotals 条目过多/);
  const longName = '课'.repeat(P.LIMITS.maxNameLength + 1);
  assert.throws(() => P.parsePreview(auditFixture({ requirements: [{ requirementId: 'x', name: longName, required: 1, earned: 0, remaining: 1 }] })), /超过 120 个字符/);
});

test('warnings 接受字符串与带 message 的对象，并清洗控制字符', () => {
  const out = P.parsePreview(auditFixture({ warnings: ['  第一条\u0007  ', { message: '第二条' }] }));
  assert.deepEqual(out.warnings, ['第一条', '第二条']);
});

test('模块无副作用，CommonJS 与浏览器共用同一份 API', () => {
  assert.equal(typeof P.parsePreview, 'function');
  assert.deepEqual(P.SUPPORTED_KINDS, ['credit-audit', 'ideal-study-plan']);
  assert.equal(typeof P.LIMITS, 'object');
});
