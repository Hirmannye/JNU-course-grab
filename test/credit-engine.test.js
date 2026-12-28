/* 114 学分核算移植的定向测试：全部虚构数据，不读本地档案、不联网。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const CreditEngine = require('../public/lib/credit-engine');
const PlannerPreview = require('../public/lib/planner-preview');

function programFixture(overrides) {
  return Object.assign({
    schemaVersion: 1,
    kind: 'curriculum-plan',
    programId: 'demo-major-2024',
    totalCredits: 20,
    requirements: [
      { id: 'general', name: '通识必修', dimension: 'category', match: { category: ['通识必修课'] }, minCredits: 8 },
      {
        id: 'major', name: '专业选修', dimension: 'category', match: { category: ['专业选修课'] }, minCredits: 6,
        subRequirements: [
          { id: 'kg-a', name: '知识群甲', dimension: 'group', match: { group: ['群甲'] }, minCredits: 3 },
          { id: 'kg-b', name: '知识群乙', dimension: 'group', match: { group: ['群乙'] }, minCredits: 3, mandatory: false },
        ],
      },
      { id: 'free', name: '自由选修', dimension: 'free', match: { category: ['自由课'] }, minCredits: 100 },
    ],
  }, overrides || {});
}

function recordFixture(overrides) {
  return Object.assign({
    schemaVersion: 1,
    kind: 'student-academic-record',
    programId: 'demo-major-2024',
    attempts: [
      { attemptId: 'a-1', courseCode: '0001', courseName: '通识课一', credits: 4, term: '2024-2025学年 第1学期', category: '通识必修课', group: '通识必修课', passed: true, score: 88 },
      // 同号补考：先不及格，后通过，只算一次学分
      { attemptId: 'a-2', courseCode: '0002', courseName: '专业群甲课', credits: 3, term: '2024-2025学年 第1学期', category: '专业选修课', group: '群甲', passed: false, score: 51 },
      { attemptId: 'a-3', courseCode: '0002', courseName: '专业群甲课', credits: 3, term: '2024-2025学年 第2学期', category: '专业选修课', group: '群甲', passed: true, score: 76 },
      // 缺课程号：按课程名归并并给出提示
      { attemptId: 'a-4', courseName: '无课号通识课', credits: 2, term: '2024-2025学年 第1学期', category: '通识必修课', group: '通识必修课', passed: true, score: 90 },
      // 已通过但不属于任何要求：进未归类
      { attemptId: 'a-5', courseCode: '0003', courseName: '无人认领课', credits: 1, term: '2024-2025学年 第2学期', category: '其它类别', group: '其它', passed: true, score: 70 },
      // 缺学期且未通过：只进已选，不进已通过
      { attemptId: 'a-6', courseCode: '0004', courseName: '无学期课', credits: 2, category: '通识必修课', group: '通识必修课', passed: false },
    ],
  }, overrides || {});
}

test('核算口径：同号补考只算一次、已选含未通过、知识群单列、分学期按学期排序', () => {
  const audit = CreditEngine.evaluateCreditAudit(programFixture(), recordFixture());
  assert.equal(audit.schemaVersion, 1);
  assert.equal(audit.kind, 'credit-audit');
  assert.equal(audit.programId, 'demo-major-2024');
  assert.deepEqual(audit.totals, {
    planCredits: 20, selectedCredits: 12, earnedCredits: 10, remainingCredits: 10, sufficient: false,
  });

  // free 维度不参与要求列表，也不参与未归类匹配
  assert.deepEqual(audit.requirements.map(item => item.requirementId), ['general', 'major']);
  const general = audit.requirements[0];
  assert.deepEqual(general, {
    requirementId: 'general', name: '通识必修', dimension: 'category',
    required: 8, selected: 8, earned: 6, remaining: 2, sufficient: false,
  });
  const major = audit.requirements[1];
  assert.equal(major.selected, 3, '同号两次修读只算一次');
  assert.equal(major.earned, 3);
  assert.equal(major.remaining, 3);
  assert.deepEqual(major.subRequirements.map(sub => [sub.requirementId, sub.kind, sub.mandatory, sub.required, sub.earned]), [
    ['kg-a', 'knowledge-group', true, 3, 3],
    ['kg-b', 'knowledge-group', false, 3, 0],
  ]);

  assert.deepEqual(audit.termTotals.map(row => [row.term, row.selectedCredits, row.earnedCredits]), [
    ['2024-2025学年 第1学期', 9, 6],
    ['2024-2025学年 第2学期', 4, 4],
    ['未识别学期', 2, 0],
  ], '分学期按学年学期排序，未识别学期排最后');
  assert.deepEqual(audit.unclassified, ['无人认领课']);
  assert.equal(audit.warnings.some(text => /缺少课程号/.test(text)), true, '缺课号必须提示');
  assert.equal(audit.warnings.some(text => /未识别学期/.test(text)), true);
  assert.equal(audit.warnings.some(text => /知识群/.test(text)), false, '有知识群时不应出现无知识群警告');
});

test('知识群缺失时给出 114 同款警告，未归类按课程号去重', () => {
  const program = programFixture({ requirements: [
    { id: 'general', name: '通识必修', dimension: 'category', match: { category: ['通识必修课'] }, minCredits: 8 },
    { id: 'free', name: '自由选修', dimension: 'free', minCredits: 0 },
  ] });
  const record = recordFixture({ attempts: [
    { courseCode: '0003', courseName: '无人认领课', credits: 1, term: '2024-2025学年 第2学期', category: '其它', group: '其它', passed: true },
    { courseCode: '0003', courseName: '无人认领课', credits: 1, term: '2024-2025学年 第2学期', category: '其它', group: '其它', passed: true },
  ] });
  const audit = CreditEngine.evaluateCreditAudit(program, record);
  assert.deepEqual(audit.unclassified, ['无人认领课'], '同号重复的已通过课程只列一次');
  assert.deepEqual(audit.warnings, ['本专业没有知识群 subRequirements']);
});

test('严格校验：类型、同专业、学分与上限都抛中文错误，不猜身份', () => {
  const cases = [
    [[], recordFixture(), /培养方案必须是对象/],
    [programFixture({ schemaVersion: 2 }), recordFixture(), /schemaVersion/],
    [programFixture({ kind: 'selection-preset' }), recordFixture(), /curriculum-plan/],
    [programFixture({ programId: '  ' }), recordFixture(), /programId 不能为空/],
    [programFixture({ totalCredits: '160' }), recordFixture(), /totalCredits 必须是有限数字/],
    [programFixture({ requirements: [] }), recordFixture(), /requirements 不能为空/],
    [programFixture({ requirements: [
      { id: 'dup', name: '甲', minCredits: 1, match: { category: ['通识必修课'] } },
      { id: 'dup', name: '乙', minCredits: 1, match: { category: ['通识必修课'] } },
    ] }), recordFixture(), /id 重复/],
    [programFixture({ requirements: [{ id: 'x', name: '甲', minCredits: -1, match: { category: ['通识必修课'] } }] }), recordFixture(), /minCredits 不能小于 0/],
    [programFixture({ requirements: [{ id: 'x', name: '甲', minCredits: 1, match: { category: '通识必修课' } }] }), recordFixture(), /category 必须是数组/],
    [programFixture(), recordFixture({ kind: 'course-list' }), /student-academic-record/],
    [programFixture(), recordFixture({ programId: 'other-major' }), /不是同一个专业/],
    [programFixture(), recordFixture({ attempts: [{ courseName: '', credits: 2 }] }), /courseName 不能为空/],
    [programFixture(), recordFixture({ attempts: [{ courseName: '课', credits: 0 }] }), /credits 必须大于 0/],
    [programFixture(), recordFixture({ attempts: [{ courseName: '课', credits: 2, passed: 'yes' }] }), /passed 必须是布尔值/],
    [programFixture(), recordFixture({ attempts: [{ courseName: '课', credits: 2, passed: true, courseCode: 'X'.repeat(80) }] }), /courseCode 超过/],
  ];
  for (const [program, record, pattern] of cases) {
    assert.throws(() => CreditEngine.evaluateCreditAudit(program, record), pattern);
  }

  const program = programFixture();
  const record = recordFixture();
  program.studentName = '虚构姓名';
  record.studentLabel = '20******62';
  const audit = CreditEngine.evaluateCreditAudit(program, record);
  const serialized = JSON.stringify(audit);
  assert.equal(serialized.includes('虚构姓名'), false, '不输出姓名');
  assert.equal(serialized.includes('20******62'), false, '不输出学号');
  assert.equal(Object.hasOwn(audit, 'recordId'), false);
  assert.equal(serialized.includes('score'), false, '不输出成绩原文');
});

test('防无界输入与无副作用：超量成绩被拒，输入对象不被修改', () => {
  const attempts = Array.from({ length: CreditEngine.LIMITS.maxAttempts + 1 }, (_, index) => ({
    courseName: '批量课' + index, credits: 1, passed: false,
  }));
  assert.throws(() => CreditEngine.evaluateCreditAudit(programFixture(), recordFixture({ attempts })), /条目过多/);

  const program = programFixture();
  const record = recordFixture();
  const beforeProgram = JSON.stringify(program);
  const beforeRecord = JSON.stringify(record);
  const first = CreditEngine.evaluateCreditAudit(program, record);
  const second = CreditEngine.evaluateCreditAudit(program, record);
  assert.deepEqual(first, second, '同输入重复结果稳定');
  assert.equal(JSON.stringify(program), beforeProgram, '不修改培养方案');
  assert.equal(JSON.stringify(record), beforeRecord, '不修改成绩记录');
  assert.notEqual(first, second, '每次返回新对象');
});

test('培养方案只接受父子两级，深层子项在第三层即被拒绝', () => {
  const program = programFixture();
  const child = program.requirements[1].subRequirements[0];
  child.subRequirements = [];
  const audit = CreditEngine.evaluateCreditAudit(program, recordFixture());
  assert.deepEqual(PlannerPreview.parsePreview(audit), audit);
  let node = child;
  for (let i = 0; i < 10000; i++) {
    node.subRequirements = [{ id: 'sub-' + i, name: '子项', minCredits: 1 }];
    node = node.subRequirements[0];
  }
  assert.throws(() => CreditEngine.evaluateCreditAudit(program, recordFixture()), /subRequirements.*两级/);
});

test('成绩必须明确给出 passed，缺失或 null 不能视作不及格', () => {
  for (const extra of [{}, { passed: null }]) {
    const attempts = [{ courseName: '未确认课', credits: 1, ...extra }];
    assert.throws(() => CreditEngine.evaluateCreditAudit(programFixture(), recordFixture({ attempts })), /passed 必须是布尔值/);
  }
});

test('按不同学期计数，60 个学期可原样预览，更多时拒绝', () => {
  const attempts = Array.from({ length: PlannerPreview.LIMITS.maxTermTotals }, (_, index) => ({
    courseName: '虚构课', credits: 1, term: '学期' + index, passed: false,
  }));
  attempts.push(attempts[0]);
  const audit = CreditEngine.evaluateCreditAudit(programFixture(), recordFixture({ attempts }));
  assert.equal(audit.termTotals.length, 60);
  assert.deepEqual(PlannerPreview.parsePreview(audit), audit);
  attempts.push({ courseName: '无学期课', credits: 1, passed: false });
  assert.throws(() => CreditEngine.evaluateCreditAudit(programFixture(), recordFixture({ attempts })), /学期.*60/);
});

test('未归类按去重后条目数限量，超过预览上限时明确报错', () => {
  const attempts = Array.from({ length: PlannerPreview.LIMITS.maxUnclassified }, (_, index) => ({
    courseName: '未归类课' + index, credits: 1, passed: true,
  }));
  attempts.push(attempts[0]);
  const audit = CreditEngine.evaluateCreditAudit(programFixture(), recordFixture({ attempts }));
  assert.equal(audit.unclassified.length, attempts.length - 1);
  assert.deepEqual(PlannerPreview.parsePreview(audit), audit);
  attempts.push({ courseName: '新增课', credits: 1, passed: true });
  assert.throws(() => CreditEngine.evaluateCreditAudit(programFixture(), recordFixture({ attempts })), /未归类.*1000/);
});

test('学分合计也须满足预览数值上限', () => {
  const attempts = [{ courseName: '甲', credits: PlannerPreview.LIMITS.maxNumber, passed: true }];
  const audit = CreditEngine.evaluateCreditAudit(programFixture(), recordFixture({ attempts }));
  assert.deepEqual(PlannerPreview.parsePreview(audit), audit);
  attempts.push({ courseName: '乙', credits: 1, passed: false });
  assert.throws(() => CreditEngine.evaluateCreditAudit(programFixture(), recordFixture({ attempts })), /学分.*上限/);
});

test('输出可直接交给 PlannerPreview.parsePreview，且浏览器与 CommonJS 同一实现', () => {
  const audit = CreditEngine.evaluateCreditAudit(programFixture(), recordFixture());
  assert.deepEqual(PlannerPreview.parsePreview(audit), audit, '输出只在白名单内，parsePreview 原样通过');

  const source = fs.readFileSync(path.join(__dirname, '../public/lib/credit-engine.js'), 'utf8');
  assert.match(source, /root\.CreditEngine = factory\(\)/);
  assert.match(source, /module\.exports = factory\(\)/);
  assert.doesNotMatch(source, /window\.CreditEngine =/, '浏览器只通过 root 挂载，不直接写 window');
});
