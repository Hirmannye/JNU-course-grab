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

test('已选、队列处理中和已选人数分别分类，优先识别限流和资格限制', () => {
  for (const message of ['已选该门课程', '已选该课程', '已选过', '您已选修该课程', '已选中该教学班', '已选择此课程', '不可重复选择']) {
    assert.equal(R.classifyFailure('-1', message), 'already_selected', message);
  }
  assert.equal(R.classifyFailure('0', '正在处理请勿重复提交'), 'processing');
  assert.equal(R.classifyFailure('0', '正在处理，请稍后重试'), 'processing');
  assert.equal(R.classifyFailure('1', '已选该门课程，请勿重复提交'), 'already_selected');
  assert.equal(R.classifyFailure('0', '排队中'), 'processing');
  assert.equal(R.classifyFailure('429', '正在处理'), 'rate_limit');
  assert.equal(R.classifyFailure('0', '与已选课程冲突'), 'permanent');
  assert.equal(R.classifyFailure('0', '已选学分达到上限'), 'credit_limit');
  assert.equal(R.classifyFailure('0', '已选人数为10'), 'temporary');
  assert.equal(R.classifyFailure('0', '未选该门课程'), 'temporary');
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

test('课表解析：每个 meeting 带教室，保留星期/周次/节次，兼容单双周、多段、离散节次与缺教室', () => {
  const one = R.parseTeachingPlace('1-17周 星期一 第10节-第11节 虚设430');
  assert.equal(one.ok, true);
  assert.deepEqual(one.meetings, [{ day: 1, weeks: Array.from({ length: 17 }, (_, i) => i + 1), periods: [10, 11], room: '虚设430' }]);

  const odd = R.parseTeachingPlace('1-8周(单) 周一 第1-2节 虚设211, 9-16周(双) 周三 第3-4节 虚设305');
  assert.equal(odd.meetings.length, 2);
  assert.deepEqual(odd.meetings.map((m) => [m.day, m.room]), [[1, '虚设211'], [3, '虚设305']]);
  assert.deepEqual(odd.meetings[0].weeks, [1, 3, 5, 7]);
  assert.deepEqual(odd.meetings[1].weeks, [10, 12, 14, 16]);

  const discrete = R.parseTeachingPlace('1-16周 星期四 第1节,第3节 虚设101');
  assert.deepEqual(discrete.meetings[0].periods, [1, 3]);
  assert.equal(discrete.meetings[0].room, '虚设101');

  for (const text of ['第1、2节A101', '第 1 - 2 节 A101', '第1节-第2节（A101）']) {
    assert.deepEqual(R.parseTeachingPlace('1周 周一 ' + text).meetings, [
      { day: 1, weeks: [1], periods: [1, 2], room: 'A101' },
    ]);
  }

  const noRoom = R.parseTeachingPlace('2-16周 星期二 第5节');
  assert.deepEqual(noRoom.meetings, [{ day: 2, weeks: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], periods: [5], room: '' }]);

  assert.equal(R.parseTeachingPlace('').ok, false);
});

test('buildTimetableCourses：合并同班多来源、按目录精确补时间、歧义保留未知、实验班不串班', () => {
  const rows = [
    { source: '已选课程', courseNumber: 'CN01', teachingClassId: 'TC1', testTeachingClassId: '', term: '2026-2027学年 第1学期', batchCode: 'B1', courseName: '虚构课甲', teacher: '虚构教师', credits: '3', teachingPlace: '1-17周 星期一 第1节-第2节 虚设101' },
    { source: '选课任务', courseNumber: 'CN01', teachingClassId: 'TC1', courseName: '虚构课甲' },
    { source: '选班预设', courseNumber: 'CN02', teachingClassId: 'TC2', batchCode: 'B1', term: '2026-2027学年 第1学期', courseName: '虚构课乙' },
    { source: '选班预设', courseNumber: 'CN03', teachingClassId: 'TC3', batchCode: 'B1', term: '2026-2027学年 第1学期', courseName: '虚构课丙' },
    { source: '选班预设', courseNumber: 'CN04', teachingClassId: 'TC4', testTeachingClassId: 'EX1', batchCode: 'B1', term: '2026-2027学年 第1学期', courseName: '虚构课丁' },
    { source: '选班预设', courseNumber: 'CN05', teachingClassId: 'TC5', batchCode: 'B1', term: '2026-2027学年 第1学期', courseName: '虚构课戊', teachingPlace: '时间待定请联系教务' },
    { courseNumber: 'CN06', courseName: '缺班号的行' },
  ];
  const catalogs = [{
    complete: true, term: '2026-2027学年 第1学期', batchCode: 'B1',
    rows: [
      { teachingClassId: 'TC2', testTeachingClassId: '', teachingPlace: '2-16周 星期二 第5节 虚设205' },
      { teachingClassId: 'TC3', testTeachingClassId: '', teachingPlace: '1-8周 周三 第1-2节 虚设301' },
      { teachingClassId: 'TC3', testTeachingClassId: '', teachingPlace: '9-16周 周三 第1-2节 虚设302' },
      { teachingClassId: 'TC4', testTeachingClassId: 'EX1', teachingPlace: '1-16周 周四 第3-4节 虚设EX' },
      { teachingClassId: 'TC4', testTeachingClassId: '', teachingPlace: '1-16周 周五 第3-4节 虚设NOEX' },
    ],
  }];
  const out = R.buildTimetableCourses(rows, catalogs);
  const byId = Object.fromEntries(out.map((item) => [item.teachingClassId, item]));
  assert.deepEqual(Object.keys(byId).sort(), ['TC1', 'TC2', 'TC3', 'TC4', 'TC5'], '缺班号的行被丢弃');

  assert.deepEqual(byId.TC1.sources, ['已选课程', '选课任务']);
  assert.equal(byId.TC1.courseName, '虚构课甲');
  assert.equal(byId.TC1.teacherName, '虚构教师');
  assert.equal(byId.TC1.credits, 3);
  assert.deepEqual(byId.TC1.meetings.map((m) => m.room), ['虚设101']);

  assert.equal(byId.TC2.credits, null, '未知学分保持 null');
  assert.equal(byId.TC2.teachingPlace, '2-16周 星期二 第5节 虚设205');
  assert.deepEqual(byId.TC2.meetings, [{ day: 2, weeks: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], periods: [5], room: '虚设205' }]);

  assert.equal(byId.TC3.teachingPlace, '', '同一班号两个不同地点属于歧义，保留未知');
  assert.deepEqual(byId.TC3.meetings, []);

  assert.equal(byId.TC4.teachingPlace, '1-16周 周四 第3-4节 虚设EX', '实验班只用精确实验班号那一行');
  assert.deepEqual(byId.TC4.meetings[0].room, '虚设EX');

  assert.equal(byId.TC5.teachingPlace, '时间待定请联系教务');
  assert.deepEqual(byId.TC5.meetings, [], '无法解析的上课时间保留原文且 meetings 为空');

  for (const item of out) {
    assert.deepEqual(Object.keys(item).sort(), ['batchCode', 'courseName', 'courseNumber', 'credits', 'meetings', 'sources', 'teacherName', 'teachingClassId', 'teachingPlace', 'term', 'testTeachingClassId']);
    assert.ok(Array.isArray(item.sources));
    assert.ok(Array.isArray(item.meetings));
  }
});

test('buildTimetableCourses：批次或学期冲突时不合并，避免跨学期串课', () => {
  const rows = [
    { source: '已选课程', courseNumber: 'CN09', teachingClassId: 'TC9', term: '2025-2026学年 第2学期', batchCode: 'B1', courseName: '虚构课' },
    { source: '选课任务', courseNumber: 'CN09', teachingClassId: 'TC9', term: '2026-2027学年 第1学期', batchCode: 'B1', courseName: '虚构课' },
  ];
  const out = R.buildTimetableCourses(rows, []);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((item) => item.term).sort(), ['2025-2026学年 第2学期', '2026-2027学年 第1学期']);
});

test('buildTimetableCourses：空输入与非法数据返回空数组，不抛错', () => {
  assert.deepEqual(R.buildTimetableCourses([], []), []);
  assert.deepEqual(R.buildTimetableCourses(null, null), []);
  assert.deepEqual(R.buildTimetableCourses([null, 'x', 1], [null, {}]), []);
});

test('buildGapBoard：还差=要求−已修−本学期已选−已预选，同课号只计一次，附候选课数', () => {
  const board = R.buildGapBoard({
    requirements: [
      { id: 'gen', name: '通识教育必修课', dimension: 'category', match: { category: ['通识教育必修课'] }, minCredits: 40 },
      { id: 'kj', name: '财会管理知识群', dimension: 'group', match: { group: ['财会管理知识群'] }, minCredits: 12 },
      { id: 'free', name: '自由选修', dimension: 'free', match: {}, minCredits: 10 },
    ],
    attempts: [
      { courseNumber: 'C1', courseName: '甲', category: '通识教育必修课', credit: 3, passed: true },
      { courseNumber: 'C1', courseName: '甲', category: '通识教育必修课', credit: 3, passed: true },
      { courseNumber: 'C2', courseName: '乙', category: '通识教育必修课', credit: 4, passed: false },
    ],
    currentTermSelected: [{ courseNumber: 'C3', courseName: '丙', category: '通识教育必修课', credit: 2 }],
    picked: [{ courseNumber: 'C4', courseName: '丁', category: '通识教育必修课', credit: 2 }],
    candidates: [
      { courseNumber: 'C5', courseName: '戊', category: '通识教育必修课', teachingClassId: 'T5' },
      { courseNumber: 'C5', courseName: '戊', category: '通识教育必修课', teachingClassId: 'T6' },
      { courseNumber: 'C6', courseName: '己', group: '财会管理知识群', category: '专业选修课', teachingClassId: 'T7' },
    ],
    maxCredits: 22,
  });
  assert.equal(board.categories.length, 2, 'free 维度不入板');
  const gen = board.categories[0];
  assert.deepEqual([gen.required, gen.earned, gen.currentTermSelected, gen.picked, gen.remaining], [40, 3, 2, 2, 33]);
  assert.equal(gen.courseCount, 1, '候选按课号去重计门数');
  assert.equal(gen.classCount, 2);
  assert.deepEqual(gen.candidateCourseNumbers, ['C5']);
  const kj = board.categories[1];
  assert.deepEqual([kj.required, kj.earned, kj.remaining], [12, 0, 12]);
  assert.equal(board.creditCap.max, 22);
  assert.equal(board.creditCap.picked, 2);
  assert.equal(board.creditCap.left, 20);

  const enough = R.buildGapBoard({
    requirements: [{ id: 'x', name: 'X', dimension: 'category', match: { category: ['A'] }, minCredits: 3 }],
    attempts: [{ courseNumber: 'K1', courseName: '课', category: 'A', credit: 3, passed: true }, { courseNumber: 'K2', courseName: '课2', category: 'A', credit: 3, passed: true }],
  });
  assert.equal(enough.categories[0].remaining, 0, '超出要求不倒扣');
  assert.equal(enough.categories[0].sufficient, true);
});

test('缺口跨来源按已修、已选、预选去重，缺失要求不能判作修满', () => {
  const same = { courseNumber: '001', category: 'A', credit: 3, passed: true };
  const req = { match: { category: ['A'] }, minCredits: 9 };
  const board = R.buildGapBoard({
    requirements: [req, { match: req.match }, { ...req, match: { category: [] } }],
    attempts: [same], currentTermSelected: [same], picked: [same], maxCredits: 5,
  });
  const [valid, unknown, empty] = board.categories;
  assert.deepEqual([valid.earned, valid.currentTermSelected, valid.picked, valid.remaining], [3, 0, 0, 6]);
  assert.equal(board.creditCap.left, 2);
  assert.deepEqual([unknown.required, unknown.remaining, unknown.sufficient, board.totalRemaining], [null, null, false, null]);
  assert.equal(empty.earned, 0);
  const course = { name: '甲', credits: 2, category: 'A' };
  const byName = R.buildGapBoard({ requirements: [req], currentTermSelected: [course],
    picked: [{ ...course, name: ' 甲 ' }, { ...course, name: '乙' }, { ...course, name: '丙' }] });
  assert.equal(byName.categories[0].remaining, 3);
});

test('候选统计和快速选课共同排除已满、不可选、冲突、已选、缺实验班的班级', () => {
  const row = { courseNumber: '001', teachingClassId: 'T1', category: 'A', credit: 2, teachingPlace: '1-16周 周一 第1-2节' };
  const match = { category: ['A'] };
  const invalid = [{ isFull: true }, { canSelect: '0' }, { disabled: true }, { isConflict: '1' },
    { selected: true }, { alreadySelected: true }, { hasTest: true }, { testClasses: [{ id: 'L' }] },
    { category: 'B' }, { teachingClassId: '' }];
  for (const flags of invalid) {
    const candidates = [{ ...row, ...flags }];
    const board = R.buildGapBoard({ candidates, requirements: [{ match, minCredits: 3 }] });
    assert.equal(board.categories[0].classCount, 0, JSON.stringify(flags));
    assert.deepEqual(R.quickPickCategory({ remaining: 3, match, candidates }).added, [], JSON.stringify(flags));
  }
  const selected = { ...row, courseNumber: '002', teachingClassId: 'T2', place: row.teachingPlace, teachingPlace: '' };
  const valid = { ...row, teachingClassId: 'T3', teachingPlace: '1-16周 周二 第1-2节', hasTest: true, testTeachingClassId: 'L' };
  const options = { currentTermSelected: [selected], candidates: [row, valid, valid, { ...valid, courseNumber: '002', teachingClassId: 'T4' }] };
  const gap = R.buildGapBoard({ ...options, requirements: [{ match, minCredits: 5 }] }).categories[0];
  assert.deepEqual([gap.courseCount, gap.classCount, gap.candidateCourseNumbers], [1, 1, ['001']]);
  assert.deepEqual(R.quickPickCategory({ ...options, remaining: 3 }).added, [valid]);
});

test('同课不同班按实际选中学分检查上限并扣减缺口', () => {
  const small = { courseNumber: 'C', teachingClassId: 'A', credit: 1, teachingPlace: '1-16周 周一 第1节' };
  const large = { ...small, teachingClassId: 'B', credit: 3 };
  for (const maxCredits of [1, 4]) {
    const result = R.quickPickCategory({ remaining: 3, candidates: [small, { ...large, isFull: maxCredits === 4 }], maxCredits });
    assert.deepEqual([result.added, result.addedCredits, result.remaining, result.capReached], [[small], 1, 2, maxCredits === 1]);
  }
  for (const picked of [[{ courseNumber: 'X' }], [{ credit: 2 }]]) {
    const options = { remaining: 3, maxCredits: 2, picked, candidates: [small] };
    assert.equal(R.buildGapBoard(options).creditCap.left, null);
    assert.equal(R.quickPickCategory(options).added.length, 0);
  }
});

test('quickPickCategory：同课号只选一个班、跳过冲突/已满/不可选，受缺口与学分上限约束', () => {
  const picked = [{ courseNumber: 'P1', courseName: '已选课', credit: 2, teachingClassId: 'TP1', teachingPlace: '1-16周 星期一 第1-2节 虚设A' }];
  const candidates = [
    { courseNumber: 'N1', courseName: '大三学分课', credit: 3, teachingClassId: 'TA', canSelect: '1', teachingPlace: '1-16周 星期一 第1-2节 虚设B' },
    { courseNumber: 'N1', courseName: '大三学分课', credit: 3, teachingClassId: 'TB', canSelect: '1', teachingPlace: '1-16周 星期二 第3-4节 虚设B' },
    { courseNumber: 'N2', courseName: '满班课', credit: 3, teachingClassId: 'TC', canSelect: '1', isFull: true, teachingPlace: '1-16周 星期三 第1-2节 虚设C' },
    { courseNumber: 'N3', courseName: '不可选课', credit: 2, teachingClassId: 'TD', canSelect: '0', teachingPlace: '1-16周 星期四 第1-2节 虚设D' },
    { courseNumber: 'N4', courseName: '两学分课', credit: 2, teachingClassId: 'TE', canSelect: '1', teachingPlace: '1-16周 星期五 第1-2节 虚设E' },
  ];
  const result = R.quickPickCategory({ remaining: 4, candidates, picked, maxCredits: 22 });
  assert.deepEqual(result.added.map((row) => [row.courseNumber, row.teachingClassId]), [['N1', 'TB'], ['N4', 'TE']], '同课号只一个班：TA 与已选冲突，改用 TB；先选学分高的');
  assert.equal(result.addedCredits, 5);
  assert.equal(result.remaining, 0);
  assert.ok(result.skipped.some((text) => text.includes('满班课') && text.includes('无可选教学班')), '满班/不可选的课要在跳过清单里说明原因');
  assert.equal(result.capSkipped.length, 0);

  const capped = R.quickPickCategory({ remaining: 40, candidates, picked: [{ courseNumber: 'Z', courseName: '占位', credit: 20, teachingClassId: 'TZ', teachingPlace: '1-16周 星期六 第1-2节 虚设Z' }], maxCredits: 22 });
  assert.equal(capped.added.length, 1, '上限内还能加 2 学分的一门');
  assert.equal(capped.added[0].courseNumber, 'N4');
  assert.equal(capped.capReached, true);
});

test('备选只延后与抢课目标的互斥判断，合并同一首选保留顺位和跨组边界', () => {
  const a = { courseNumber: 'A', teachingClassId: 'A', mode: 'rush', teachingPlace: '1-8周 周一 第1-2节' };
  const b = { courseNumber: 'B', teachingClassId: 'B', mode: 'garb', teachingPlace: '1-8周 周三 第1-2节' };
  const a1 = { ...a, teachingClassId: 'A1', fallbackForOrder: 1, teachingPlace: b.teachingPlace };
  const a2 = { ...a, teachingClassId: 'A2', fallbackForOrder: 1 };
  const preflight = (child, other = b, selectedCourses = []) => R.preflightPlanTargets([a, child, other], { selectedCourses });
  assert.equal(preflight(a1).ok, true);
  assert.equal(preflight(a1, { ...b, mode: 'snip' }).ok, false);
  assert.equal(preflight(a1, b, [a1]).ok, false);
  assert.equal(preflight({ ...a1, hasTest: true }).ok, false);
  assert.equal(preflight({ ...a1, canSelect: false }).ok, false);
  assert.equal(preflight(a1, { ...b, teachingPlace: a.teachingPlace }).ok, false);
  const base = [b, a, { ...a1, fallbackForOrder: 2 }];
  const merged = R.mergePresetTargets(base, [a, a1, a2]);
  assert.deepEqual(merged.targets.map(t => t.teachingClassId), ['B', 'A', 'A1', 'A2']);
  assert.equal(merged.targets[3].fallbackForOrder, 2);
  assert.equal(merged.added.length, 1);
  assert.ok(R.mergePresetTargets(base, [b, a1]).error);
  assert.equal(base.length, 3);
});

test('mergePresetTargets：目标篮并入已有预设时按班号去重、保留原顺序、新增追加在后', () => {
  const existing = [
    { courseNumber: 'C1', teachingClassId: 'T1', testTeachingClassId: '', courseName: '甲' },
    { courseNumber: 'C2', teachingClassId: 'T2', testTeachingClassId: 'EX2', courseName: '乙' },
  ];
  const incoming = [
    { courseNumber: 'C1', teachingClassId: 'T1', testTeachingClassId: '', courseName: '甲' },
    { courseNumber: 'C3', teachingClassId: 'T3', testTeachingClassId: '', courseName: '丙' },
    { courseNumber: 'C2', teachingClassId: 'T2', testTeachingClassId: '', courseName: '乙（普通班）' },
  ];
  const merged = R.mergePresetTargets(existing, incoming, {});
  assert.deepEqual(merged.targets.map((t) => t.teachingClassId), ['T1', 'T2', 'T3', 'T2'], '原顺序保留，新目标追加在后');
  assert.deepEqual(merged.targets.map((t) => t.testTeachingClassId), ['', 'EX2', '', ''], '同班不同实验班是不同目标');
  assert.equal(merged.added.length, 2);
  assert.equal(merged.duplicates.length, 1, '同班号+同实验班号判重');
  assert.equal(merged.unchanged, false);

  const noChange = R.mergePresetTargets(existing, [{ courseNumber: 'C1', teachingClassId: 'T1', testTeachingClassId: '' }], {});
  assert.equal(noChange.unchanged, true);
  assert.equal(noChange.targets.length, 2);
  assert.deepEqual(R.mergePresetTargets([], [], {}).targets, []);
});

// ---------- 0.1.3 抢课补位/蹲课替换/排课关系 ----------

test('isCapacityRejection 只认课程或教学班人数容量满员，其余一律不算', () => {
  const full = [
    '课程人数已满',
    '教学班人数已满',
    '所选课程容量已满',
    '该教学班名额已满',
    '人数已满，请选择其他课程',
    '课程余量不足',
    '已满员',
    '教学班已满额',
    '课程人数已达到上限',
    '该班没有余量',
    '人数已满，无法继续选课',
    // 与 test/enroll-api.test.js 的模拟回执一致。
    '处理失败：课程已满',
    '课程已满',
    '教学班已满',
    '人数已满',
    '人数已达到上限',
  ];
  for (const message of full) assert.equal(R.isCapacityRejection(message), true, message);

  const notFull = [
    '人数未满',
    '课程人数没满',
    '人数不满，仍有余量',
    '尚未满员',
    '已选该门课程',
    '你已选过该课程',
    '已选中，无需重复提交',
    '学分上限已满',
    '超过学分上限',
    '系统繁忙，请稍后重试',
    '请求过于频繁',
    '服务器人数已满',
    '参数错误',
    '登录状态失效',
    '该课程还有余量',
    '选课成功',
    // 近似但明确不算满员的：满足要求、未满、以及与其它失败混在一起的情况。
    '人数满足要求',
    '课程未满',
    '人数已满或网络异常',
    '人数已满或参数错误',
    '并不是课程人数已满',
    '时间冲突或人数已满',
    '课程人数已满，登录失败',
    '不符合条件，课程已满',
    '人数已满，系统异常',
    '课程已满，提交失败',
    '人数已满或请求过于频繁',
    '课程人数已满，已被撤销',
    '如果课程人数已满，请换班',
    '无法判断是否课程已满',
    '课程人数已满，等待处理',
    '课程已满，请稍后重试',
    '课程人数已满，选课成功',
    '在线人数已满',
    '该课程人数已满足要求',
    '',
  ];
  for (const message of notFull) assert.equal(R.isCapacityRejection(message), false, message);
  for (const bad of [null, undefined, 0, {}, []]) assert.equal(R.isCapacityRejection(bad), false, String(bad));
  // 同一正则重复调用不能因为 lastIndex 残留而翻转结果。
  for (let i = 0; i < 3; i += 1) assert.equal(R.isCapacityRejection('课程人数已满'), true);
  for (let i = 0; i < 3; i += 1) assert.equal(R.isCapacityRejection('人数未满'), false);
});

test('parseTeachingPlace 支持一条周次后跟多个星期，各自都进冲突判断', () => {
  const parsed = R.parseTeachingPlace('1-16周 星期一第1-2节、星期三第3-4节 A101');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.partial, false);
  assert.equal(parsed.meetings.length, 2);
  assert.deepEqual(parsed.meetings.map((m) => m.day).sort((x, y) => x - y), [1, 3]);
  assert.deepEqual(parsed.meetings.map((m) => m.periods), [[1, 2], [3, 4]]);
  assert.equal(parsed.meetings[1].room, 'A101');

  // 第二段自己带周次时仍然独立成段。
  const split = R.parseTeachingPlace('1-8周 星期一 第1-2节, 9-16周 星期一 第3-4节');
  assert.equal(split.meetings.length, 2);
  assert.deepEqual(split.meetings[0].weeks, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(split.meetings[1].weeks, [9, 10, 11, 12, 13, 14, 15, 16]);
  assert.equal(split.partial, false);
});

test('parseTeachingPlace 单双周与残段标记：单双周只占一半，缺节次的段标 partial', () => {
  const odd = R.parseTeachingPlace('1-16周(单) 星期一 第1-2节');
  assert.equal(odd.ok, true);
  assert.equal(odd.partial, false);
  assert.equal(odd.meetings[0].weeks.every((w) => w % 2 === 1), true, JSON.stringify(odd.meetings[0].weeks));

  const even = R.parseTeachingPlace('2-16双周 星期三 第3-4节');
  assert.equal(even.meetings[0].weeks.every((w) => w % 2 === 0), true, JSON.stringify(even.meetings[0].weeks));

  const partial = R.parseTeachingPlace('1-16周 星期一第1-2节、星期三');
  assert.equal(partial.ok, true);
  assert.equal(partial.meetings.length, 1);
  assert.equal(partial.partial, true, '有段没法解析节次时必须标 partial');
});

test('scheduleRelation 区分 conflict/clear/unknown，兼容 teachingPlace 与 place', () => {
  assert.equal(R.scheduleRelation({ teachingPlace: '1-16周 星期一 第1-2节' }, { teachingPlace: '1-16周 星期一 第2-3节' }), 'conflict');
  assert.equal(R.scheduleRelation({ teachingPlace: '1-16周 星期一 第1-2节' }, { place: '1-16周 星期一 第1-2节' }), 'conflict');
  assert.equal(R.scheduleRelation({ teachingPlace: '1-8周 星期一 第1-2节' }, { teachingPlace: '9-16周 星期一 第1-2节' }), 'clear');
  assert.equal(R.scheduleRelation({ teachingPlace: '1-16周(单) 星期一 第1-2节' }, { teachingPlace: '1-16周(双) 星期一 第1-2节' }), 'clear');
  assert.equal(R.scheduleRelation({ teachingPlace: '1-16周 星期一 第1-2节' }, { teachingPlace: '1-16周 星期二 第1-2节' }), 'clear');
  // 一侧缺失、为空或解析不出来时绝不判 clear。
  assert.equal(R.scheduleRelation({ teachingPlace: '1-16周 星期一 第1-2节' }, {}), 'unknown');
  assert.equal(R.scheduleRelation({}, { teachingPlace: '1-16周 星期一 第1-2节' }), 'unknown');
  assert.equal(R.scheduleRelation({ teachingPlace: '' }, { teachingPlace: '' }), 'unknown');
  assert.equal(R.scheduleRelation({ teachingPlace: '待定' }, { teachingPlace: '1-16周 星期一 第1-2节' }), 'unknown');
  assert.equal(R.scheduleRelation(null, undefined), 'unknown');
  // 只解析出一部分时同样 unknown。
  assert.equal(R.scheduleRelation({ teachingPlace: '1-16周 星期一第1-2节、星期三' }, { teachingPlace: '1-16周 星期三 第3-4节' }), 'unknown');
  assert.equal(R.scheduleRelation({ teachingPlace: '1-16周 星期一第1-2节、星期三' }, { teachingPlace: '1-16周 星期一 第2节' }), 'conflict');
  // 直接给 meetings 时按结构判定。
  const m1 = { day: 1, weeks: [1, 2, 3], periods: [1, 2] };
  assert.equal(R.scheduleRelation({ meetings: [m1] }, { meetings: [{ day: 1, weeks: [3], periods: [2] }] }), 'conflict');
  assert.equal(R.scheduleRelation({ meetings: [m1] }, { meetings: [{ day: 2, weeks: [1], periods: [1] }] }), 'clear');
  assert.equal(R.scheduleRelation({ meetings: [m1] }, { meetings: [{ day: 0, weeks: [], periods: [] }] }), 'unknown');
});

test('planWatchRotation 锚点只认明确 anchor 或候选中已选的最优项', () => {
  const candidates = [
    { teachingClassId: 'B', courseNumber: 'B1', testTeachingClassId: 'L1', batchCode: 'BATCH-1' },
    { teachingClassId: 'C', courseNumber: 'C1', testTeachingClassId: '', batchCode: 'BATCH-1' },
    { teachingClassId: 'D', courseNumber: 'D1', testTeachingClassId: '', batchCode: 'BATCH-1' },
  ];
  const ids = (result) => result.queue.map((item) => item.id);

  // 没有已选、没有 anchor：按候选原顺序全量轮换。
  const none = R.planWatchRotation({ candidates });
  assert.equal(none.ok, true);
  assert.equal(none.anchor, null);
  assert.equal(none.stop, false);
  assert.deepEqual(ids(none), ['B', 'C', 'D']);

  // 已选 D（在候选里）：只剩 B、C。
  const atD = R.planWatchRotation({ candidates, selected: [{ teachingClassId: 'D' }] });
  assert.deepEqual(ids(atD), ['B', 'C']);
  assert.equal(atD.anchor.id, 'D');
  assert.equal(atD.anchor.rank, 2);
  assert.equal(atD.stop, false);

  // 同时已选 C、D：锚点取更优的 C，只剩 B。
  const atCD = R.planWatchRotation({ candidates, selected: [{ teachingClassId: 'C' }, { teachingClassId: 'D' }] });
  assert.deepEqual(ids(atCD), ['B']);
  assert.equal(atCD.anchor.id, 'C');

  // 已选 [A, D]：A 不在候选表，不能拿 selected[0] 当锚点，否则 D 会被重复蹲。
  const atAD = R.planWatchRotation({ candidates, selected: [{ teachingClassId: 'A' }, { teachingClassId: 'D' }] });
  assert.deepEqual(ids(atAD), ['B', 'C']);
  assert.equal(atAD.anchor.id, 'D');

  // 已选只有不参与的 A：不产生锚点，按候选顺序全量轮换。
  const onlyA = R.planWatchRotation({ candidates, selected: [{ teachingClassId: 'A' }] });
  assert.equal(onlyA.anchor, null);
  assert.deepEqual(ids(onlyA), ['B', 'C', 'D']);

  // 明确 anchor 优先于已选。
  const explicitB = R.planWatchRotation({ candidates, selected: [{ teachingClassId: 'D' }], anchor: { teachingClassId: 'B' } });
  assert.deepEqual(ids(explicitB), []);
  assert.equal(explicitB.stop, true);
  assert.match(explicitB.reason, /无需再替换/);

  // 明确 anchor 不在候选表且没有任何已选可定位：视为外部当前目标，全部候选可尝试。
  const explicitA = R.planWatchRotation({ candidates, anchor: { teachingClassId: 'A' } });
  assert.deepEqual(ids(explicitA), ['B', 'C', 'D']);
  assert.equal(explicitA.anchor.rank, -1);

  // 明确 anchor=A 与已选 D 同时存在：A 定位不到，应让位给已选更优项 D，只看 B、C。
  const aWithD = R.planWatchRotation({ candidates, anchor: { teachingClassId: 'A' }, selected: [{ teachingClassId: 'D' }] });
  assert.deepEqual(ids(aWithD), ['B', 'C']);
  assert.equal(aWithD.anchor.id, 'D');

  // 学期不同是不同目标，不能因为班号相同就当成同一门。
  const terms = R.planWatchRotation({
    candidates: [{ teachingClassId: 'B', term: '2026-2027-1' }, { teachingClassId: 'B', term: '2026-2027-2' }],
    selected: [{ teachingClassId: 'B', term: '2026-2027-2' }],
  });
  assert.deepEqual(terms.queue.map((c) => c.term), ['2026-2027-1']);
  assert.equal(terms.anchor.term, '2026-2027-2');

  const ambiguous = R.planWatchRotation({
    candidates: [{ teachingClassId: 'B', testTeachingClassId: 'L1' }, { teachingClassId: 'B', testTeachingClassId: 'L2' }],
    selected: [{ teachingClassId: 'B' }],
  });
  assert.equal(ambiguous.anchor, null);
  assert.equal(ambiguous.queue.length, 2);
  // 指定实验班后才能定位到同班号的候选。
  const idOnly = R.planWatchRotation({
    candidates: [{ teachingClassId: 'B', testTeachingClassId: 'L1' }, { teachingClassId: 'B', testTeachingClassId: 'L2' }],
    selected: [{ teachingClassId: 'B', testTeachingClassId: 'L2' }],
  });
  assert.deepEqual(idOnly.queue.map((c) => c.testTeachingClassId), ['L1']);

  // 实验班与批次身份随队列保留。
  assert.equal(none.queue[0].testTeachingClassId, 'L1');
  assert.equal(none.queue[0].batchCode, 'BATCH-1');
  assert.equal(none.queue[1].testTeachingClassId, '');

  // 同班号但实验班/批次不同算不同目标，完全相同的才去重。
  const withTest = R.planWatchRotation({ candidates: [
    { teachingClassId: 'B', testTeachingClassId: 'L1', batchCode: 'X' },
    { teachingClassId: 'B', testTeachingClassId: 'L2', batchCode: 'X' },
    { teachingClassId: 'B', testTeachingClassId: 'L1', batchCode: 'X' },
    { teachingClassId: 'B', testTeachingClassId: 'L1', batchCode: 'Y' },
  ] });
  assert.equal(withTest.queue.length, 3);
  assert.deepEqual(withTest.queue.map((c) => c.testTeachingClassId + '@' + c.batchCode), ['L1@X', 'L2@X', 'L1@Y']);

  // 已选带实验班时按三元组匹配锚点。
  const testAnchor = R.planWatchRotation({
    candidates: [
      { teachingClassId: 'B', testTeachingClassId: 'L1' },
      { teachingClassId: 'B', testTeachingClassId: 'L2' },
      { teachingClassId: 'C' },
    ],
    selected: [{ teachingClassId: 'B', testTeachingClassId: 'L2' }],
  });
  assert.deepEqual(testAnchor.queue.map((c) => c.id + '/' + c.testTeachingClassId), ['B/L1']);

  // 空候选、非法项都不抛错。
  assert.deepEqual(ids(R.planWatchRotation({ candidates: [] })), []);
  assert.equal(R.planWatchRotation({ candidates: [] }).stop, true);
  assert.equal(R.planWatchRotation({}).ok, true);
});

test('classifyFailure 在 ambiguous/auth/credit_limit/rate_limit 之后把满员一律归 full', () => {
  // 明确满员：四种文案都要进 full。
  for (const message of ['处理失败：课程已满', '教学班已满', '人数已满', '人数已达到上限']) {
    assert.equal(R.classifyFailure('', message), 'full', message);
  }
  // 不该被当成满员的文案不能走 full。
  for (const message of ['人数满足要求', '课程未满', '人数已满或网络异常']) {
    assert.notEqual(R.classifyFailure('', message), 'full', message);
  }
  // 前置分类优先：即使同时含满员字样，也按更具体的分支返回。
  assert.equal(R.classifyFailure('', '登录状态失效，人数已满'), 'auth');
  assert.equal(R.classifyFailure('', '超过学分上限，人数已满'), 'credit_limit');
  assert.equal(R.classifyFailure('429', '人数已满'), 'rate_limit');
  assert.equal(R.classifyFailure('', '请求超时，人数已满'), 'ambiguous');
  assert.equal(R.classifyFailure('', '连接中断，人数已满'), 'ambiguous');
  // 满员与已选同时出现时，按现有顺序先命中已选的表述不算满员。
  assert.equal(R.classifyFailure('', '已选该课程，人数已满'), 'already_selected');
});

test('preflightPlanTargets 把只解析出一部分的排课时间当成时间未知', () => {
  const full = { teachingClassId: 'T1', courseNumber: '001', teachingPlace: '1-16周 星期一 第1-2节' };
  assert.deepEqual(R.preflightPlanTargets([full], {}).blockers, []);

  // 目标本身有段没解析出节次：等同时间未知，转人工，不能当成可排课放行。
  const partial = { ...full, teachingClassId: 'T2', teachingPlace: '1-16周 星期一第1-2节、星期三' };
  const result = R.preflightPlanTargets([partial], {});
  assert.equal(result.ok, false);
  assert.deepEqual(result.blockers.map((b) => b.code), ['time_unparseable']);
  assert.equal(result.blockers[0].teachingClassId, 'T2');

  // 目标残缺但已知时段与已选相交：必须同时给出「已知冲突」和「未知部分需复核」，不能只提示不判冲突。
  const knownConflictSelected = [{ teachingClassId: 'S1', courseNumber: '900', teachingPlace: '1-16周 星期一 第1-2节' }];
  const partialVsKnown = R.preflightPlanTargets([partial], { selectedCourses: knownConflictSelected });
  assert.deepEqual(partialVsKnown.blockers.map((b) => b.code).sort(), ['time_conflict', 'time_unparseable']);

  // 已选侧残缺：已知时段照样判冲突，同时提示未覆盖时段，不再静默跳过。
  const inconsistentSelected = [{ teachingClassId: 'S2', courseNumber: '901', teachingPlace: '1-16周 星期一第1-2节、星期三' }];
  const withPartialSelected = R.preflightPlanTargets([full], { selectedCourses: inconsistentSelected });
  assert.equal(withPartialSelected.blockers.some((b) => b.code === 'time_conflict'), true);
  assert.equal(withPartialSelected.blockers.some((b) => b.code === 'time_unparseable'), true);
  assert.equal(withPartialSelected.ok, false);

  // 已选侧残缺但已知时段不重叠：只提示未知部分，不误报冲突。
  const partialNotOverlap = [{ teachingClassId: 'S3', courseNumber: '902', teachingPlace: '1-16周 星期二第3-4节、星期三' }];
  const noConflict = R.preflightPlanTargets([full], { selectedCourses: partialNotOverlap });
  assert.equal(noConflict.blockers.some((b) => b.code === 'time_conflict'), false);
  assert.equal(noConflict.blockers.some((b) => b.code === 'time_unparseable'), true);

  // 反过来：已选信息完整时该报的冲突照报。
  const completeSelected = [{ teachingClassId: 'S2', courseNumber: '901', teachingPlace: '1-16周 星期一 第1-2节' }];
  const conflicted = R.preflightPlanTargets([full], { selectedCourses: completeSelected });
  assert.equal(conflicted.blockers.some((b) => b.code === 'time_conflict'), true);
});
