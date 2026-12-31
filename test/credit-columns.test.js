// #2140/#2148 数据层用例：二维表课程群三列、分学期已选学分（不跨期套值）、右栏已修明细。
const assert = require('node:assert');
const { test } = require('node:test');
const R = require('../public/lib/course-rules.js');

function progressFixture() {
  return {
    requiredCredits: 40,
    nodes: [
      { id: 'c1', parentId: '-1', name: '基础必修课', requiredCredits: 12 },
      { id: 'c2', parentId: '-1', name: '专业选修课', requiredCredits: 8 },
      { id: 'k1', parentId: '-1', name: '财会管理知识群', requiredCredits: 5, kind: 'knowledge-group' },
    ],
  };
}

function attemptsFixture() {
  return [
    { courseCode: 'A1', courseName: '基础甲', credits: 3, term: '2024-2025-1', score: '88', passed: true, group: '基础必修课' },
    { courseCode: 'B1', courseName: '选修乙', credits: 2.5, term: '2024-2025-1', passed: true, group: '专业选修课' },
    { courseCode: 'K1', courseName: '知识群丙', credits: 2, term: '2024-2025-2', passed: true, group: '财会管理知识群' },
    { courseCode: 'D1', courseName: '未过丁', credits: 4, term: '2024-2025-2', passed: false, group: '专业选修课' },
  ];
}

test('二维表三列：要求/已选/已修，知识群不计入总要求', () => {
  const res = R.summarizeMatrixGroupCredits({
    progress: progressFixture(),
    attempts: attemptsFixture(),
    columns: ['基础必修课', '专业选修课', '财会管理知识群'],
  });
  const byName = Object.fromEntries(res.rows.map(row => [row.group, row]));
  assert.deepEqual(
    [byName['基础必修课'].requiredCredits, byName['基础必修课'].selectedCredits, byName['基础必修课'].passedCredits],
    [12, 3, 3],
    '基础必修课：要求 12、已选 3、已修 3',
  );
  assert.deepEqual(
    [byName['专业选修课'].requiredCredits, byName['专业选修课'].selectedCredits, byName['专业选修课'].passedCredits],
    [8, 6.5, 2.5],
    '专业选修课：已选含未过的 4 分，已修只算通过；小数保留',
  );
  assert.deepEqual(
    [byName['财会管理知识群'].requiredCredits, byName['财会管理知识群'].isKnowledge, byName['财会管理知识群'].countsInTotal],
    [5, true, false],
    '知识群给要求但不计入总要求，避免与课程群重复相加',
  );
  assert.deepEqual([res.totalRequired, res.totalSelected, res.totalPassed], [20, 9.5, 5.5], '合计只含计项课程群');
});

test('只有历次成绩、没有课程池：仍按成绩里的课程群算三列', () => {
  const res = R.summarizeMatrixGroupCredits({
    progress: progressFixture(),
    program: null,
    attempts: attemptsFixture(),
    columns: ['基础必修课', '专业选修课'],
  });
  const byName = Object.fromEntries(res.rows.map(row => [row.group, row]));
  assert.deepEqual([byName['基础必修课'].passedCredits, byName['基础必修课'].selectedCredits], [3, 3]);
  assert.deepEqual([byName['专业选修课'].passedCredits, byName['专业选修课'].selectedCredits], [2.5, 6.5]);
});

test('课程群只有汇总无明细：要求照给，已选/已修给 0 或 null 不猜数', () => {
  const res = R.summarizeMatrixGroupCredits({
    progress: progressFixture(),
    attempts: [],
    selectedCourses: [],
    columns: ['基础必修课'],
  });
  const row = res.rows[0];
  assert.equal(row.requiredCredits, 12, '要求来自学业完成节点');
  assert.equal(row.passedCredits, 0);
  assert.equal(row.selectedCredits, null, '没有明细时不给 0 冒充');
});

test('方案里状态未知的课程不算已选', () => {
  const res = R.summarizeMatrixGroupCredits({
    progress: progressFixture(),
    attempts: [],
    program: { courses: [{ courseCode: 'Z1', courseName: '未知状态课', credits: 3, status: '', nodeIds: ['c1'], group: '基础必修课' }] },
    columns: ['基础必修课'],
  });
  const row = res.rows[0];
  assert.equal(row.selectedCredits, null, '没有成绩也没有汇总 → 未知，不给 0 也不给 3');
  assert.equal(row.passedCredits, 0);
});

test('本期在读计入已选；同号异名分开、同门重修合并', () => {
  const res = R.summarizeMatrixGroupCredits({
    progress: progressFixture(),
    attempts: [
      { courseCode: 'A1', courseName: '基础甲', credits: 3, term: '2024-2025-1', passed: true, group: '基础必修课' },
      { courseCode: 'A1', courseName: '基础甲', credits: 3, term: '2024-2025-2', passed: true, group: '基础必修课' },
      { courseCode: 'A1', courseName: '基础甲改', credits: 2, term: '2024-2025-2', passed: true, group: '基础必修课' },
    ],
    selectedCourses: [{ courseCode: 'C1', courseName: '本期在读', credits: 4, group: '基础必修课' }],
    columns: ['基础必修课'],
  });
  const row = res.rows[0];
  assert.equal(row.passedCredits, 5, 'A1 重修合并 3，同号异名的 2 另算');
  assert.equal(row.selectedCredits, 9, '已选含本期在读 4 与两门通过课 5');
});

test('分学期上限：每期各自求和后向上取整，不跨期套值', () => {
  const res = R.inferTermCreditLimit({
    attempts: [
      { courseCode: 'T1', courseName: '甲', credits: 2.5, term: '2024-2025-1' },
      { courseCode: 'T2', courseName: '乙', credits: 3.5, term: '2024-2025-1' },
      { courseCode: 'T3', courseName: '丙', credits: 1.5, term: '2024-2025-2' },
      { courseCode: 'T3', courseName: '丙', credits: 1.5, term: '2024-2025-2' },
    ],
    currentTerm: '2024-2025-2',
  });
  assert.deepEqual(res.byTermCredits, { '2024-2025-1': 6, '2024-2025-2': 1.5 }, '各期单算、明细小数保留、同门去重');
  assert.deepEqual(res.byTerm, { '2024-2025-1': 6, '2024-2025-2': 2 }, 'byTerm 给上限（整数）');
  assert.deepEqual(res.terms.map(term => term.limit), [6, 2], '每期先求和再向上取整（1.5 → 2），不跨期套值');
  assert.deepEqual(res.terms.map(term => term.limitSource), ['term-total', 'term-total']);
  assert.equal(res.currentLimit, 2, '本期上限取本期总和向上取整');
  assert.equal(res.terms[1].credits, 1.5, '明细学分仍保留小数，只有上限是整数');
  assert.equal(res.currentLimitSource, 'term-total');
  assert.equal(res.suggestedLimit, undefined, '不再输出全局估算字段');
});

test('分学期上限：手填优先、本期在读计入、暑期单列、无数据给 null', () => {
  const res = R.inferTermCreditLimit({
    attempts: [{ courseCode: 'S1', courseName: '暑期课', credits: 4, term: '2026 暑期' }],
    selectedCourses: [{ courseCode: 'N1', courseName: '本期', credits: 3.5 }],
    currentTerm: '2025-2026-1',
    termCreditLimits: [{ term: '2025-2026-1', termCreditLimit: 28 }],
  });
  assert.equal(res.currentLimit, 28, '手填限额优先于该期总和');
  assert.equal(res.currentLimitSource, 'explicit');
  assert.deepEqual(res.summerTerms.map(term => [term.term, term.credits]), [['2026-2027-3', 4]], '暑期归第 3 学期并单列');
  assert.equal(res.terms.find(term => term.term === '2025-2026-1').credits, 3.5, '本期在读计入本期总和');
  const empty = R.inferTermCreditLimit({ attempts: [], currentTerm: '2025-2026-1' });
  assert.equal(empty.currentLimit, null, '没有数据不猜 0');
  assert.equal(empty.source, 'none');
});

test('linkAcademicCourses 直接带出 creditSummary 与 creditLimits', () => {
  const data = R.linkAcademicCourses({
    progress: { nodes: [{ id: 'n1', parentId: '-1', name: '必修', requiredCredits: 10 }], requiredCredits: 10 },
    attempts: [{ courseCode: 'A1', courseName: '课A', credits: 3, term: '2025-2026-1', passed: true }],
    program: { requirements: [], courses: [] },
    explicitLimits: [{ term: '2025-2026-1', termCreditLimit: 26 }],
    currentTerm: '2025-2026-1',
  });
  assert.equal(data.creditSummary.totals.passedCredits, 3);
  assert.equal(data.creditLimits.currentLimit, 26, '手填上限透传');
});

test('右栏已修明细：只给选中群、零已修群留空、取最早通过并给重修次数', () => {
  const input = {
    progress: progressFixture(),
    attempts: [
      { courseCode: 'A1', courseName: '基础甲', credits: 3, term: '2024-2025-1', score: '88', passed: true, group: '基础必修课' },
      { courseCode: 'A1', courseName: '基础甲', credits: 3, term: '2024-2025-2', score: '91', passed: true, group: '基础必修课' },
      { courseCode: 'A1', courseName: '基础甲', credits: 3, term: '2025-2026-1', score: '55', passed: false, group: '基础必修课' },
    ],
  };
  const res = R.groupPassedCourses(input, ['基础必修课', '专业选修课', '不存在群']);
  const [first, second, third] = res.groups;
  assert.equal(first.rows.length, 1, '只列已通过的课');
  assert.deepEqual([first.rows[0].term, first.rows[0].score, first.rows[0].attempts], ['2024-2025-1', '88', 3], '最早通过那次 + 修读次数');
  assert.deepEqual([second.credits, second.rows.length], [0, 0], '零已修群给空明细');
  assert.equal(third.missing, true, '匹配不到标 missing');
});

test('completedCourses 汇总全部已修课程并去重', () => {
  const res = R.completedCourses({ progress: progressFixture(), attempts: attemptsFixture() });
  assert.deepEqual(res.rows.map(row => row.courseCode).sort(), ['A1', 'B1', 'K1'], '三门通过课各一行');
  assert.equal(res.totalCredits, 7.5);
});

test('学校已给群汇总、没有明细：直接采用汇总学分', () => {
  const data = R.linkAcademicCourses({
    progress: { nodes: [{ id: 'e', parentId: '-1', name: '基础选修课', requiredCredits: 8, earnedCredits: 4, currentCredits: 2, courses: null }] },
  });
  const row = data.creditSummary.groups[0];
  assert.deepEqual([row.requiredCredits, row.passedCredits, row.selectedCredits, row.remainingCredits], [8, 4, 6, 4], '无明细时累计已选 = 已修 4 + 本期在读 2 = 6');
  assert.ok(row.selectedCredits >= row.passedCredits, '已选不得小于已修');
  assert.equal(row.fromSummary, true, '标明来自学校汇总');
  assert.deepEqual([data.creditSummary.totals.passedCredits, data.creditSummary.totals.selectedCredits], [4, 6]);
});

test('汇总与明细同时存在：以明细为准，不重复累加', () => {
  const data = R.linkAcademicCourses({
    progress: { nodes: [{ id: 'e', parentId: '-1', name: '基础选修课', requiredCredits: 8, earnedCredits: 4, currentCredits: 2, courses: null }] },
    attempts: [{ courseCode: 'A1', courseName: '选修甲', credits: 3, term: '2024-2025-1', passed: true, group: '基础选修课' }],
  });
  const row = data.creditSummary.groups[0];
  assert.equal(row.passedCredits, 3, '明细 3 分，不再叠加汇总的 4 分');
  assert.equal(row.hasDetail, true);
});

test('只有成绩没有方案：分类群照样出现，要求未知给 null 而不是 0', () => {
  const cols = R.programCreditColumns({
    attempts: [
      { courseCode: 'X1', courseName: '选修甲', credits: 3, term: '2024-2025-1', passed: true, category: '基础选修课' },
      { courseCode: 'X2', courseName: '选修乙', credits: 2, term: '2024-2025-2', passed: false, category: '基础选修课' },
    ],
  });
  const row = cols.groups.find(group => group.name === '基础选修课');
  assert.ok(row, '按成绩里的 category 建出课程群，不进未标注桶');
  assert.deepEqual([row.requiredCredits, row.passedCredits, row.selectedCredits], [null, 3, 5]);
  assert.equal(cols.totals.requiredCredits, null, '没有方案总额时是未知，不是 0');
  assert.equal(cols.unknown.courses, 0, '这些课已归属课程群');
});

test('方案外跨专业与通识教育课按学校课程群计入已选已修，不要求入方案池', () => {
  const progress = { requiredCredits: 20, nodes: [{ id: 'b1', parentId: '-1', name: '基础必修课', requiredCredits: 10 }] };
  const attempts = [
    { courseCode: 'B1', courseName: '基础课', credits: 3, term: '2024-2025-1', passed: true, group: '基础必修课' },
    { courseCode: 'P1', courseName: '跨专业甲', credits: 3, term: '2024-2025-1', passed: true, group: '专业必修课' },
    { courseCode: 'G1', courseName: '通识乙', credits: 2, term: '2024-2025-2', passed: false, group: '通识教育' },
  ];
  const cols = R.programCreditColumns({ progress, attempts });
  const byName = Object.fromEntries(cols.groups.map(group => [group.name, group]));
  assert.deepEqual([byName['专业必修课'].requiredCredits, byName['专业必修课'].passedCredits, byName['专业必修课'].selectedCredits, byName['专业必修课'].observed], [null, 3, 3, true], '方案外但有群归属 → 归群，要求未知，已选已修照算');
  assert.deepEqual([byName['通识教育'].passedCredits, byName['通识教育'].selectedCredits], [0, 2], '未通过的课也计入已选');
  assert.equal(cols.unknown.courses, 0, '有归属就不进未标注桶');
  assert.deepEqual([cols.totals.requiredCredits, cols.totals.passedCredits, cols.totals.selectedCredits], [20, 6, 8], '合计含方案外课程，要求仍取学业完成');
});

test('学期上限手填 22 / 25 只作用于各自学期，不互相套用', () => {
  const attempts = [
    { courseCode: 'A1', courseName: '甲', credits: 1.5, term: '2024-2025-1' },
    { courseCode: 'A2', courseName: '乙', credits: 2.5, term: '2025-2026-1' },
  ];
  const res = R.inferTermCreditLimit({
    attempts,
    currentTerm: '2025-2026-1',
    termCreditLimits: [{ term: '2024-2025-1', termCreditLimit: 22 }, { term: '2025-2026-1', termCreditLimit: 25 }],
  });
  assert.deepEqual(res.byTerm, { '2024-2025-1': 22, '2025-2026-1': 25 }, '正常学期 22、额外学期 25 各归各期');
  assert.deepEqual(res.byTermCredits, { '2024-2025-1': 1.5, '2025-2026-1': 2.5 }, '明细学分仍是实际求和');
  assert.equal(res.currentLimit, 25, '本期取本期的手填值');
  const noExplicit = R.inferTermCreditLimit({ attempts, currentTerm: '2025-2026-1' });
  assert.equal(noExplicit.byTerm['2024-2025-1'], 2, '没手填时按该期总和向上取整，不套 22/25');
});

test('已通过的课必计入累计已选：汇总 2.5 + 池内已通过 2.5', () => {
  const data = R.linkAcademicCourses({
    progress: { nodes: [{
      id: 'e', parentId: '-1', name: '基础选修课', requiredCredits: 8,
      earnedCredits: 2.5, currentCredits: 0,
      courses: [{ courseNumber: 'K1', courseName: '电学', credits: 2.5, status: '已通过' }],
    }] },
  });
  const row = data.creditSummary.groups[0];
  assert.deepEqual([row.passedCredits, row.selectedCredits], [2.5, 2.5], '已通过同时算已修与累计已选');
  assert.equal(row.remainingCredits, 5.5);
  assert.ok(row.selectedCredits >= row.passedCredits, '已选不小于已修');
  const matrix = R.summarizeMatrixGroupCredits({ progress: { nodes: [{ id: 'e', parentId: '-1', name: '基础选修课', requiredCredits: 8, earnedCredits: 2.5, currentCredits: 0 }] }, attempts: [{ courseCode: 'K1', courseName: '电学', credits: 2.5, term: '2025-2026-1', passed: true, group: '基础选修课' }], columns: ['基础选修课'] });
  assert.deepEqual([matrix.rows[0].passedCredits, matrix.rows[0].selectedCredits], [2.5, 2.5], '二维表口径一致');
});

test('池内只有待修/未知候选时，学校群汇总不被覆盖成 0', () => {
  const progress = { nodes: [{ id: 'p', parentId: '-1', name: '专业选修课', requiredCredits: 10, earnedCredits: 6, currentCredits: 3, courses: null }] };
  const program = { courses: [{ courseCode: 'W1', courseName: '待修候选', credits: 3, status: '待修', nodeIds: ['p'], group: '专业选修课' }] };
  const sums = R.programCreditColumns({ progress, program, attempts: [] });
  const hit = sums.groups.find(group => group.name === '专业选修课');
  assert.ok(hit, '专业选修课要有行');
  assert.equal(hit.passedCredits, 6, '汇总已修不被候选覆盖');
  assert.equal(hit.selectedCredits, 9, '汇总累计已选 = 6 + 3');
});

test('混合群：汇总群与成绩群各留贡献，合计按课程去重', () => {
  const data = R.linkAcademicCourses({
    progress: { nodes: [
      { id: 'a', parentId: '-1', name: '基础必修课', requiredCredits: 6, earnedCredits: 4, currentCredits: 2, courses: null },
      { id: 'b', parentId: '-1', name: '专业选修课', requiredCredits: 6, courses: [{ courseNumber: 'S1', courseName: '选修一', credits: 3, status: '已通过' }] },
    ] },
  });
  const byName = Object.fromEntries(data.creditSummary.groups.map(group => [group.name, group]));
  assert.deepEqual([byName['基础必修课'].passedCredits, byName['基础必修课'].selectedCredits, byName['基础必修课'].fromSummary], [4, 6, true]);
  assert.deepEqual([byName['专业选修课'].passedCredits, byName['专业选修课'].selectedCredits, byName['专业选修课'].fromSummary], [3, 3, false]);
  assert.deepEqual([data.creditSummary.totals.passedCredits, data.creditSummary.totals.selectedCredits], [7, 9], '各群贡献相加、同一门不重复计');
});

test('课程群重名折叠：方案的「X教育必修/选修课」并到成绩的「X必修/选修课」，通识教育保持原名', () => {
  assert.equal(R.canonicalGroupName('基础教育必修课'), '基础必修课');
  assert.equal(R.canonicalGroupName('基础教育选修课'), '基础选修课');
  assert.equal(R.canonicalGroupName('专业教育必修课'), '专业必修课');
  assert.equal(R.canonicalGroupName('专业教育选修课'), '专业选修课');
  assert.equal(R.canonicalGroupName('通识教育必修课'), '通识教育必修课', '通识教育没有短名，不能折叠');
  const progress = {
    requiredCredits: 100,
    nodes: [
      { id: 'a', parentId: '-1', name: '基础教育必修课', requiredCredits: 40 },
      { id: 'b', parentId: '-1', name: '专业教育选修课', requiredCredits: 18 },
      { id: 'c', parentId: '-1', name: '通识教育必修课', requiredCredits: 42 },
    ],
  };
  const attempts = [
    { courseCode: 'X1', courseName: '课一', credits: 3, term: '2024-2025-1', passed: true, group: '基础必修课' },
    { courseCode: 'X2', courseName: '课二', credits: 2, term: '2024-2025-2', passed: true, group: '专业选修课' },
  ];
  const cols = R.programCreditColumns({ progress, attempts });
  const names = cols.groups.map(group => group.name);
  assert.deepEqual(names.slice().sort(), ['专业选修课', '基础必修课', '通识教育必修课'], '一套名字一列，不再出现「基础教育必修课」重复列');
  const basic = cols.groups.find(group => group.name === '基础必修课');
  assert.equal(basic.requiredCredits, 40, '要求学分跟着折叠后的列走');
  assert.equal(basic.passedCredits, 3);
  assert.equal(cols.totals.requiredCredits, 100, '合计不因折叠重复计');
});

test('二维群名端到端合并（后端同源规则）：长短名与空群名回填合并成一列，通识保持成绩原名', () => {
  const progress = {
    requiredCredits: 150,
    nodes: [
      { id: 'n1', parentId: '-1', name: '基础教育必修课', requiredCredits: 45, earnedCredits: 5, currentCredits: 2, courses: [
        { courseNumber: 'B1', courseName: '基础甲', credits: 3, status: '已通过' },
        { courseNumber: 'B2', courseName: '基础乙', credits: 2, status: '已通过' },
        { courseNumber: 'B3', courseName: '基础丙', credits: 2, status: '未通过' },
      ] },
      { id: 'n4', parentId: '-1', name: '专业教育选修课', requiredCredits: 18 },
      { id: 'n5', parentId: '-1', name: '通识教育必修课', requiredCredits: 40 },
    ],
  };
  const attempts = [
    { courseCode: 'B1', courseName: '基础甲', credits: 3, term: '2024-2025-1', passed: true, group: '基础必修课' },
    { courseCode: 'B2', courseName: '基础乙', credits: 2, term: '2024-2025-1', passed: true, group: '' },
    { courseCode: 'B3', courseName: '基础丙', credits: 2, term: '2024-2025-1', passed: false, group: '基础教育必修课' },
    { courseCode: 'Z1', courseName: '专选甲', credits: 2.5, term: '2025-2026-1', passed: true, group: '专业选修课' },
    { courseCode: 'G1', courseName: '通识甲', credits: 2, term: '2024-2025-1', passed: true, group: '通识教育必修课' },
  ];
  const linked = R.linkAcademicCourses({ progress, attempts });
  const linkedB2 = linked.attempts.find(a => a.courseCode === 'B2');
  const linkedB3 = linked.attempts.find(a => a.courseCode === 'B3');
  assert.equal(linkedB2.group, '基础必修课', '成绩空群名回填学业节点长名后统一为成绩短名');
  assert.equal(linkedB3.group, '基础必修课', '成绩行自带长名也规范为成绩短名');
  assert.ok(linked.attempts.every(a => !/^(基础|专业)教育(必修|选修)课$/.test(a.group)), 'linked 成绩群无残留长名');
  assert.ok(linked.attempts.every(a => a.knowledgeGroup !== '基础教育必修课'), '课程群不被误写成知识群');
  assert.ok(linked.program.requirements.every(r => r.match.group.every(g => !/^(基础|专业)教育(必修|选修)课$/.test(g))), 'match.group 同步规范名');

  const mixedColumns = ['基础必修课', '基础教育必修课', '专业选修课', '专业教育选修课', '通识教育必修课'];
  const matrix = R.summarizeMatrixGroupCredits({ progress, program: linked.program, attempts: linked.attempts, columns: mixedColumns });
  assert.deepEqual(matrix.rows.map(r => r.group), ['基础必修课', '专业选修课', '通识教育必修课'], '传入长短重复 columns 也折叠去重');
  const basic = matrix.rows.find(r => r.group === '基础必修课');
  assert.equal(basic.requiredCredits, 45, '要求取学业节点 45 并落在短名列');
  assert.equal(basic.passedCredits, 5, '已修合并 B1+B2=5，不拆列');
  assert.equal(basic.selectedCredits, 7, '已选含未过 B3=2 合计 7，不拆列');
  const zSel = matrix.rows.find(r => r.group === '专业选修课');
  assert.equal(zSel.requiredCredits, 18);
  assert.equal(zSel.passedCredits, 2.5);

  const passedDetail = R.groupPassedCourses({ progress, program: linked.program, attempts: linked.attempts }, ['基础教育必修课', '基础必修课']);
  assert.equal(passedDetail.groups.length, 1, '长短名查询去重只返回一个群');
  assert.equal(passedDetail.groups[0].name, '基础必修课');
  assert.equal(passedDetail.groups[0].missing, undefined);
  assert.equal(passedDetail.groups[0].credits, 5);
});
