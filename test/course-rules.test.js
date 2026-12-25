const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/lib/course-rules');

test('五字段 course-list 与 credit-plan 校验规则一致', () => {
  assert.equal(R.validateCourseList({ schemaVersion: 1, kind: 'course-list', courses: [
    { name: '示例课程', credits: 2, category: 'A', group: '', status: '待修' },
  ] }).ok, true);
  assert.equal(R.validateCourseList({ schemaVersion: 1, kind: 'course-list', courses: [
    { name: 'A', credits: '2', category: '', group: '', status: '待修' },
  ] }).ok, false);
  assert.equal(R.validateCourseList({ schemaVersion: 1, kind: 'course-list', courses: [
    { name: 'A', credits: 2, category: '', group: '', status: '待修', term: 'x' },
  ] }).ok, false);
  assert.equal(R.validateCourseList({ schemaVersion: 1, kind: 'course-list', courses: [
    { name: 'A', credits: 2, category: '', group: '', status: '已通过' },
  ] }).ok, false);

  const cp = R.validateCourseList({ schemaVersion: 1, kind: 'credit-plan', courses: [
    { name: 'A', credits: 2, term: '', category: '', group: '', status: '已通过' },
    { name: 'B', credits: 1.5, term: '2026', category: 'B', group: '', status: '待重修' },
  ] });
  assert.equal(cp.ok, true);
  assert.deepEqual(cp.courses.map(c => c.name), ['B']);
  assert.deepEqual(Object.keys(cp.courses[0]), ['name', 'credits', 'category', 'group', 'status']);
});

test('清单差异预览区分新增/移除/更新/不变，保留同名异学分', () => {
  const current = [
    { name: '旧课', credits: 2, category: 'A', group: '', status: '待修' },
    { name: '不变课', credits: 2, category: 'A', group: '', status: '待修' },
  ];
  const prev = R.previewCourseList(current, {
    schemaVersion: 1, kind: 'course-list',
    courses: [
      { name: '不变课', credits: 2, category: 'A', group: '', status: '待修' },
      { name: '新课', credits: 2, category: 'B', group: '', status: '待修' },
      { name: '新课', credits: 3, category: 'B', group: '', status: '待修' },
    ],
  });
  assert.equal(prev.ok, true);
  assert.equal(prev.summary.added, 2);
  assert.equal(prev.summary.removed, 1);
  assert.equal(prev.summary.unchanged, 1);
  assert.equal(prev.summary.changed, 0);
});

test('排课解析支持周次范围、单双周、多段分隔与空格，非法时间返回不可解析', () => {
  const a = R.parseTeachingPlace('1-8周,10-16周 星期二 第2节 - 第4节 教学楼A101');
  assert.equal(a.ok, true);
  assert.deepEqual(a.meetings[0].periods, [2, 3, 4]);
  assert.ok(a.meetings[0].weeks.includes(1) && !a.meetings[0].weeks.includes(9) && a.meetings[0].weeks.includes(16));

  const odd = R.parseTeachingPlace('1-8周(单) 周一 第1-2节').meetings;
  const even = R.parseTeachingPlace('1-8周(双) 星期一 第1节-第2节').meetings;
  assert.equal(R.findTimeConflict(odd, even), null);
  const b = R.parseTeachingPlace('1-8周***2-6周 周三 第3节,第5节');
  assert.equal(b.ok, true);
  assert.equal(R.parseTeachingPlace('时间待定请联系教务').ok, false);
});

test('课程匹配：课程号优先、名称+学分兜底、多班列出、目录不完整区分未命中', () => {
  const rows = [
    { teachingClassId: 'TC-A', courseNumber: '01009', courseName: '示例课', credit: 2, teachingPlace: '1-8周 周一 第1节' },
    { teachingClassId: 'TC-B', courseNumber: '02009', courseName: '示例课', credit: 2, teachingPlace: '1-8周 周二 第1节' },
  ];
  const byNum = R.matchCourseToCandidates({ name: '别的名称', credits: 2, courseNumber: '01009' }, rows, {});
  assert.equal(byNum.matchBy, 'courseNumber');
  assert.deepEqual(byNum.candidates.map(c => c.id), ['TC-A']);

  const byName = R.matchCourseToCandidates({ name: ' 示 例 课 ', credits: 2 }, rows, {});
  assert.equal(byName.status, 'multiple');
  assert.equal(byName.candidates.length, 2);

  const miss = R.matchCourseToCandidates({ name: '不存在的课', credits: 2 }, rows, { catalogComplete: true });
  assert.equal(miss.status, 'missing');
  const incomplete = R.matchCourseToCandidates({ name: '不存在的课', credits: 2 }, rows, { catalogComplete: false });
  assert.equal(incomplete.status, 'incomplete');
});

test('v8 目录继承批次与类别，保留实验班、前导零和零人数', () => {
  const catalog = { type: 'TJKC', batchCode: '001', rows: [
    { id: '003', courseNumber: '002', courseName: '示例课', credit: '2', hasTest: '1', testId: '004', firstVolunteer: '0', people: '', classCapacity: 0 },
  ] };
  const [row] = R.parseCatalog(catalog);
  assert.equal(row.batchCode, '001');
  assert.equal(row.teachingClassType, 'TJKC');
  assert.equal(row.testTeachingClassId, '004');
  assert.deepEqual(row.testClasses.map(c => c.testTeachingClassId), ['004']);
  assert.equal(row.peopleKnown, true);
  assert.equal(row.people, '0');
  assert.equal(row.capacityKnown, true);
  assert.equal(row.capacity, '0');
  assert.equal(R.matchCourseToCandidates({ name: '示例课', credits: 2 }, [row], { batchCode: '002' }).count, 0);
});

test('tcList 只继承课程信息，保留班级差异，拒绝缺失班号或不完整目录', () => {
  const parent = { id: 'parent', courseName: '合成课', courseNumber: '001', credit: '2.5', teacherName: '甲' };
  const data = { batchCode: 'B', type: 'XGXK', dataList: [{ ...parent, tcList: [
    { teachingClassID: '010', teacherName: '', isChoose: '1' },
    { teachingClassId: '011', teacherName: '乙', firstVolunteer: 0, people: 3 },
  ] }] };
  const rows = R.parseCatalog(data);
  assert.deepEqual(rows.map(c => c.id), ['010', '011']);
  assert.deepEqual(rows.map(c => c.teacherName), ['甲', '乙']);
  assert.equal(rows[0].alreadySelected, true);
  assert.equal(rows[0].peopleKnown, false);
  assert.equal(rows[1].people, '0');
  assert.equal(rows[1].creditNum, 2.5);
  assert.equal(data.dataList[0].tcList[0].teacherName, '');
  assert.throws(() => R.parseCatalog([{ ...parent, tcList: [{}] }]), /班号/);
  assert.throws(() => R.parseCatalog({ ...data, truncated: true }), /不完整/);
  assert.throws(() => R.parseCatalog({ ...data, incompleteReasons: ['缺页'] }), /不完整/);
});

test('course-catalog 快照保留查询上下文、未知人数和容量，拒绝混批及数字实验班号', () => {
  const item = { courseName: '合成课', courseNumber: '001', credit: 2, teachingClassId: '011', peopleKnown: false, people: 0, capacityKnown: false, capacity: 0 };
  const data = { kind: 'course-catalog', schemaVersion: 1, rows: [item], batchCode: 'B1', campus: '2', term: 'T1', teachingClassType: 'FLQXKC' };
  const [row] = R.parseCatalog(data);
  assert.equal(row.queryType, 'FLQXKC');
  assert.equal(row.submitType, 'QXKC');
  assert.equal(row.campus, '2');
  assert.equal(row.term, 'T1');
  assert.equal(row.peopleKnown, false);
  assert.equal(row.capacityKnown, false);
  assert.throws(() => R.parseCatalog({ ...data, rows: [{ ...item, batchCode: 'B2' }] }), /批次/);
  assert.throws(() => R.parseCatalog({ ...data, rows: [{ ...item, term: 'T2' }] }), /学期/);
  assert.throws(() => R.parseCatalog([{ ...item, testId: 2 }]), /实验班/);
  assert.throws(() => R.parseCatalog({ ...data, kind: 'selection-preset' }), /目录/);
});

test('人数缺失与明确 0 人区分；同课互斥与时间冲突在计划预检中拦截', () => {
  const unknown = R.normalizeCandidateRow({ teachingClassId: 'T1', teachingPlace: '1-8周 周一 第1节', hasTest: false });
  assert.equal(unknown.submitType, '');
  assert.equal(unknown.peopleKnown, false);
  const zero = R.normalizeCandidateRow({ teachingClassId: 'T2', numberOfFirstVolunteer: 0, teachingPlace: '1-8周 周一 第1节' });
  assert.equal(zero.peopleKnown, true);
  assert.equal(zero.people, '0');

  const pf = R.preflightPlanTargets([
    { courseNumber: 'C1', teachingClassId: 'TC-1', teachingPlace: '1-8周 周一 第1-2节' },
    { courseNumber: 'C1', teachingClassId: 'TC-2', teachingPlace: '1-8周 周三 第1-2节' },
    { courseNumber: 'C3', teachingClassId: 'TC-3', hasTest: true, testTeachingClassId: '', teachingPlace: '1-8周 周一 第2-3节' },
  ]);
  assert.equal(pf.ok, false);
  assert.ok(pf.blockers.some(b => b.code === 'same_course_mutex'));
  assert.ok(pf.blockers.some(b => b.code === 'missing_test_class'));
  assert.ok(pf.blockers.some(b => b.code === 'time_conflict'));
});

test('失败分类、退避计算（尊重服务端等待）与精确结果匹配（班号+实验班+批次）', () => {
  assert.equal(R.classifyFailure('429', '请求过于频繁'), 'rate_limit');
  assert.equal(R.classifyFailure('302', '登录失效'), 'auth');
  assert.equal(R.classifyFailure('0', '教学班人数已满'), 'full');
  assert.equal(R.classifyFailure('0', '不符合条件，专业受限'), 'permanent');
  assert.equal(R.classifyFailure('TIMEOUT', '请求超时'), 'ambiguous');

  assert.equal(R.computeBackoffMs(2, { baseBackoffMs: 1000, maxBackoffMs: 8000, retryAfterMs: 6000 }), 6000);
  assert.equal(R.computeBackoffMs(5, { baseBackoffMs: 1000, maxBackoffMs: 8000 }), 8000);

  const target = { teachingClassId: 'TC-1', testTeachingClassId: 'EX-1', batchCode: 'B1' };
  assert.equal(R.isExactResultMatch({ teachingClassId: 'TC-1', testTeachingClassId: 'EX-1', batchCode: 'B1' }, target), true);
  assert.equal(R.isExactResultMatch({ teachingClassId: 'TC-1', testTeachingClassId: 'EX-2', batchCode: 'B1' }, target), false);
  assert.equal(R.isExactResultMatch({ teachingClassId: 'TC-1', testTeachingClassId: 'EX-1', batchCode: 'B2' }, target), false);
});

test('时间字段兼容带时区 ISO 与北京时间字符串，并处理缺失/非法值和 isMajor 字符串归一', () => {
  const expected = Date.parse('2026-12-29T02:00:00.000Z');
  assert.equal(R.parseBeijingTime('2026-12-29 10:00:00'), expected);
  assert.equal(R.parseBeijingTime('2026-12-29T10:00:00+08:00'), expected);
  assert.equal(R.parseBeijingTime('2026-12-29T02:00:00Z'), expected);
  assert.equal(R.parseBeijingTime('2026-12-29T10:00:00.000+0800'), expected);
  assert.equal(R.normalizeTimeString('2026-12-29T10:00:00+08:00'), '2026-12-29T02:00:00.000Z');
  assert.equal(R.normalizeTimeString('2026-12-29 10:00'), '2026-12-29T02:00:00.000Z');
  assert.ok(Number.isNaN(R.parseBeijingTime('')));
  assert.ok(Number.isNaN(R.parseBeijingTime('2026-02-31 10:00:00')));
  assert.ok(Number.isNaN(R.parseBeijingTime('2026-12-29T10:00:00+25:00')));
  assert.equal(R.normalizeTimeString('not-a-time'), '');
  assert.equal(R.normalizeIsMajor('', 'FXKC'), '0');
  assert.equal(R.normalizeIsMajor('', 'TJKC'), '1');
  assert.equal(R.normalizeIsMajor('0', 'TJKC'), '0');
  assert.equal(R.normalizeIsMajor('', ''), '');
  const missing = R.normalizeCandidateRow({ teachingClassId: 'T1', teachingClassType: 'TJKC' });
  assert.equal(missing.campus, '');
  assert.equal(missing.isMajor, '1');
  assert.equal(missing.beginTime, '');
  assert.equal(missing.endTime, '');
  assert.equal(missing.serverTime, '');
  const fx = R.normalizeCandidateRow({ teachingClassId: 'T2', teachingClassType: 'FXKC' });
  assert.equal(fx.isMajor, '0');
});

test('目录候选中转 campus/isMajor/时间字段；已选、不可选和已选课程冲突预检均拦截', () => {
  const catalog = {
    schemaVersion: 1, kind: 'course-catalog', complete: true, term: 'T1', batchCode: 'B1',
    teachingClassType: 'TJKC', campus: '2', campusName: '虚构校区', isMajor: '1',
    beginTime: '2026-12-29 10:00:00', endTime: '2026-12-29T12:00:00+08:00', serverTime: '2026-12-24T19:00:00Z',
    rows: [{
      courseNumber: 'CN01', courseName: '虚构课', teachingClassId: 'TC01', testTeachingClassId: '',
      batchCode: 'B1', teachingClassType: 'TJKC', teacherName: '虚构教师', credit: 2,
      teachingPlace: '1-16周 星期一 第2节-第3节', testClasses: [], capacity: 40, capacityKnown: true,
      people: 0, peopleKnown: true, selected: false, hasTest: false, isConflict: false, canSelect: true, isFull: false,
    }],
  };
  const [cand] = R.parseCatalog(catalog);
  assert.equal(cand.campus, '2');
  assert.equal(cand.isMajor, '1');
  assert.equal(cand.beginTime, '2026-12-29 10:00:00');
  assert.equal(cand.endTime, '2026-12-29T12:00:00+08:00');
  assert.equal(cand.serverTime, '2026-12-24T19:00:00Z');

  const legacy = R.parseCatalog({ ...catalog, campus: '', isMajor: '', teachingClassType: 'FXKC', rows: [{ ...catalog.rows[0], teachingClassType: 'FXKC' }] });
  assert.equal(legacy[0].campus, '');
  assert.equal(legacy[0].isMajor, '0');

  const target = { courseNumber: 'CN01', teachingClassId: 'TC01', courseName: '虚构课', teachingPlace: '1-16周 星期一 第2节-第3节', batchCode: 'B1' };
  const conflict = R.preflightPlanTargets([target], { selectedCourses: [
    { courseNumber: 'CN99', teachingClassId: 'TC99', teachingPlace: '1-16周 星期一 第2节-第3节' },
  ] });
  assert.equal(conflict.ok, false);
  assert.ok(conflict.blockers.some(b => b.code === 'time_conflict'));
  const selectedSame = R.preflightPlanTargets([target], { selectedCourses: [{ courseNumber: 'CN01', teachingClassId: 'TC99' }] });
  assert.equal(selectedSame.ok, false);
  assert.ok(selectedSame.blockers.some(b => b.code === 'course_already_selected'));
  const flagged = R.preflightPlanTargets([{ ...target, alreadySelected: true, isConflict: true, canSelect: false }], {});
  assert.equal(flagged.ok, false);
  assert.ok(flagged.blockers.some(b => b.code === 'already_selected'));
  assert.ok(flagged.blockers.filter(b => b.code === 'not_selectable').length >= 1);
  const incomplete = R.preflightPlanTargets([target], { catalogComplete: false });
  assert.equal(incomplete.ok, false);
  assert.ok(incomplete.blockers.some(b => b.code === 'catalog_incomplete'));
});
