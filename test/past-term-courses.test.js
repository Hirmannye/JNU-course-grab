'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { build, listTerms, shouldReplaceSavedProgress } = require('../public/lib/past-term-courses.js');

function row(overrides = {}) {
  return {
    courseNumber: 'SIM001', courseName: '虚构课程', teachingClassId: '010', testTeachingClassId: '',
    credits: 2, teacherName: '模拟教师', teachingPlace: '1-16周 星期一 第1节-第2节 模拟楼101',
    batchCode: 'B-PAST', ...overrides,
  };
}

test('过往学期筛选：严格早于 currentTerm、排除项生效、缺学期不猜、学期代码与中文归一', () => {
  const grades = [
    { term: '2026-2027-1', courseCode: 'CUR1', courseName: '本学期课', credits: 2 },
    { term: '2026-2027-2', courseCode: 'FUT1', courseName: '未来学期课', credits: 2 },
    { term: '2025-2026学年 第2学期', courseCode: 'PAST2', courseName: '上学年二学期', credits: 3 },
    { term: '2025-2026-1', courseCode: 'PAST1', courseName: '上学年一学期', credits: 2 },
    { term: '', courseCode: 'NO_TERM', courseName: '缺学期课', credits: 2 },
  ];
  const out = build({ grades, currentTerm: '2026-2027-1' });
  assert.deepEqual(out.map(r => [r.term, r.courseNumber]), [
    ['2025-2026-1', 'PAST1'], ['2025-2026-2', 'PAST2'],
  ]);
  const ex = build({ grades, currentTerm: '2026-2027-1', excludeTerms: ['2025-2026-2'] });
  assert.deepEqual(ex.map(r => r.courseNumber), ['PAST1']);
});

test('唯一目录匹配补足班号/课时/教师/批次并保留前导零；重复相同快照不误判多候选', () => {
  const catA = { term: '2025-2026-1', batchCode: 'B-PAST', catalogId: 'c1', rows: [row({ courseName: '成绩课名' })] };
  const catDup = { term: '2025-2026-1', batchCode: 'B-PAST', catalogId: 'c2', rows: [row({ courseName: '成绩课名' })] };
  const out = build({ grades: [{ term: '2025-2026-1', courseCode: 'SIM001', courseName: '成绩课名', credits: 3 }], currentTerm: '2026-2027-1', catalogs: [catA, catDup] });
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], {
    term: '2025-2026-1', courseNumber: 'SIM001', teachingClassId: '010', testTeachingClassId: '',
    courseName: '成绩课名', teacherName: '模拟教师', credits: 3,
    teachingPlace: '1-16周 星期一 第1节-第2节 模拟楼101', batchCode: 'B-PAST',
    scheduleMissing: false, matchStatus: 'unique',
  });
});

test('缺信息不猜：多教学班歧义不取首个；班唯一但课时冲突不猜课时；无匹配仍保留课程供未排课展示', () => {
  const catalogs = [{ term: '2025-2026-1', rows: [row({ courseName: '歧义课', teachingClassId: 'A01' }), row({ courseName: '歧义课', teachingClassId: 'B02', teachingPlace: '1-16周 星期二 第3节-第4节 模拟楼202' })] }];
  const amb = build({ grades: [{ term: '2025-2026-1', courseCode: 'SIM001', courseName: '歧义课', credits: 2 }], currentTerm: '2026-2027-1', catalogs })[0];
  assert.equal(amb.teachingClassId, '');
  assert.equal(amb.teachingPlace, '');
  assert.equal(amb.matchStatus, 'ambiguous');
  assert.equal(amb.scheduleMissing, true);

  const conflictPlace = build({ grades: [{ term: '2025-2026-1', courseCode: 'SIM001' }], currentTerm: '2026-2027-1', catalogs: [
    { term: '2025-2026-1', rows: [row({ teachingPlace: '1-8周 星期一 第1节-第2节 旧楼101' })] },
    { term: '2025-2026-1', rows: [row({ teachingPlace: '1-16周 星期一 第3节-第4节 新楼201' })] },
  ] })[0];
  assert.equal(conflictPlace.teachingClassId, '010');
  assert.equal(conflictPlace.teachingPlace, '');
  assert.equal(conflictPlace.scheduleMissing, true);

  const none = build({ grades: [{ term: '2025-2026-1', courseCode: 'ZZZ9', courseName: '无目录课', credits: 1.5 }], currentTerm: '2026-2027-1', catalogs })[0];
  assert.equal(none.matchStatus, 'not-found');
  assert.equal(none.teachingClassId, '');
  assert.equal(none.courseName, '无目录课');
  assert.equal(none.credits, 1.5);
  assert.equal(none.scheduleMissing, true);
});

test('不输出成绩分数/学号、不改入参、按档案学号与 profileId 隔离他人记录', () => {
  const grade = Object.freeze({ term: '2025-2026-1', courseCode: 'SIM100', courseName: '本人课', credits: 2, score: '91', passed: true, studentCode: '990001', profileId: 'prof-A' });
  const foreign = { term: '2025-2026-1', courseCode: 'OTHER', courseName: '他人课', credits: 2, score: '99', studentCode: '990002', profileId: 'prof-A' };
  const wrongProf = { term: '2025-2026-1', courseCode: 'PROFB', courseName: '别档案课', credits: 2, studentCode: '990001', profileId: 'prof-B' };
  const out = build({ grades: [grade, foreign, wrongProf], profileId: 'prof-A', accountId: '990001', currentTerm: '2026-2027-1', catalogs: [
    { term: '2025-2026-1', profileId: 'prof-B', rows: [row({ courseNumber: 'SIM100' })] },
  ] });
  assert.equal(out.length, 1);
  assert.equal(out[0].matchStatus, 'not-found', '其他 profileId 目录不参与本档案匹配');
  for (const bad of ['score', 'passed', 'studentCode', 'accountId', 'profileId', 'XH']) assert.equal(bad in out[0], false, bad + ' 不得出现在输出');
  assert.equal(grade.score, '91', '输入未改动');
});

test('progressCourses 仅在有明确 term 时合并去重，无 term 学业课程池不猜学期；缺名/学分唯一目录可补', () => {
  const grades = [{ term: '2025-2026-1', courseCode: 'SIM001', courseName: '', credits: null }];
  const progressCourses = [
    { courseNumber: 'SIM001', courseName: '无学期池课' },
    { term: '2025-2026-1', courseNumber: 'SIM001', courseName: '学业课名' },
  ];
  const out = build({ grades, progressCourses, currentTerm: '2026-2027-1', catalogs: [{ term: '2025-2026-1', rows: [row({ courseName: '学业课名' })] }] });
  assert.equal(out.length, 1);
  assert.equal(out[0].courseName, '学业课名');
  assert.equal(out[0].credits, 2, '成绩学分缺失时采用唯一目录学分');
});

test('listTerms 去重并按学期倒序；shouldReplaceSavedProgress 按 calculatedAt 更新时间且严格匹配学号', () => {
  const rows = [{ term: '2025-2026-1' }, { term: '2025-2026-2' }, { term: '2025-2026-1' }];
  assert.deepEqual(listTerms(rows), ['2025-2026-2', '2025-2026-1']);

  const base = { profileId: 'p1', accountId: '990001', progress: { calculatedAt: '2026-09-16 14:31:43', requiredCredits: 160 } };
  assert.equal(shouldReplaceSavedProgress({ saved: null, incoming: { progress: { calculatedAt: '2026-09-16 14:31:43' } }, profileId: 'p1', accountId: '990001' }), true);
  assert.equal(shouldReplaceSavedProgress({ saved: base, incoming: { progress: { calculatedAt: '2026-09-16 14:31:43' } }, profileId: 'p1', accountId: '990001' }), false, '时间未更新不重复写盘');
  assert.equal(shouldReplaceSavedProgress({ saved: base, incoming: { progress: { calculatedAt: '2026-09-17 08:00:00' } }, profileId: 'p1', accountId: '990001' }), true, '时间更新替换本档案存档');
  assert.equal(shouldReplaceSavedProgress({ saved: base, incoming: { progress: { requiredCredits: 160 } }, profileId: 'p1', accountId: '990001' }), false, '缺时间的响应不覆盖带时间存档');
  assert.equal(shouldReplaceSavedProgress({ saved: base, incoming: { progress: { calculatedAt: '2026/9/12 09:00:00' } }, profileId: 'p1', accountId: '990001' }), false, '迟到的旧数据不覆盖较新存档');
  assert.equal(shouldReplaceSavedProgress({ saved: base, incoming: { progress: { calculatedAt: '2026-09-17 08:00:00' } }, profileId: 'p1', accountId: '990099' }), false, '查询学号与档案学号不符拒绝替换');
  assert.equal(shouldReplaceSavedProgress({ saved: base, incoming: { progress: { calculatedAt: '2026-09-17 08:00:00', studentCode: '990099' } }, profileId: 'p1', accountId: '990001' }), false, '响应内学生标识与档案学号不符拒绝替换');
});

test('同学期同号异名不串课：两侧都有课名且不同则分行；只有一侧有名仍合并', () => {
  const grades = [
    { term: '2025-2026-1', courseCode: 'DUP1', courseName: '甲课', credits: 2 },
    { term: '2025-2026-1', courseCode: 'DUP1', courseName: '乙课', credits: 3 },
    { term: '2025-2026-1', courseCode: 'DUP2', courseName: '丙课', credits: 2 },
  ];
  const progressCourses = [{ term: '2025-2026-1', courseNumber: 'DUP2', credits: 2 }];
  const out = build({ grades, progressCourses, currentTerm: '2026-2027-1' });
  const dup1 = out.filter(row => row.courseNumber === 'DUP1');
  assert.equal(dup1.length, 2, '同号异名各自成行，不合并成一门');
  assert.deepEqual(dup1.map(row => row.courseName).sort(), ['乙课', '甲课']);
  assert.equal(out.filter(row => row.courseNumber === 'DUP2').length, 1, '只有一侧有名时仍视为同一门');
});

test('同号异名：目录只有同名班才补，异名不串课（K1 电学/光学）', () => {
  const catalogs = [{ term: '2025-2026-1', rows: [row({ courseNumber: 'K1', courseName: '电学', teachingClassId: '01', testTeachingClassId: 'T101' })] }];
  const out = build({
    grades: [
      { term: '2025-2026-1', courseCode: 'K1', courseName: '电学', credits: 3 },
      { term: '2025-2026-1', courseCode: 'K1', courseName: '光学', credits: 3 },
    ],
    currentTerm: '2026-2027-1',
    catalogs,
  });
  const dian = out.find(item => item.courseName === '电学');
  const guang = out.find(item => item.courseName === '光学');
  assert.equal(dian.matchStatus, 'unique');
  assert.equal(dian.teachingClassId, '01');
  assert.equal(guang.matchStatus, 'not-found', '异名不借用同学号班号');
  assert.equal(guang.teachingClassId, '');
  assert.equal(guang.scheduleMissing, true, '不能唯一匹配就保留未排课');
});

test('同号异名严格匹配：目录课名存成 name 也按名区分；目录缺课名时宁可未匹配也不借班号', () => {
  const grades = [
    { term: '2025-2026-1', courseCode: 'K1', courseName: '电学', credits: 3 },
    { term: '2025-2026-1', courseCode: 'K1', courseName: '光学', credits: 3 },
  ];
  const named = build({
    grades, currentTerm: '2026-2027-1',
    catalogs: [{ term: '2025-2026-1', rows: [row({ courseNumber: 'K1', courseName: '', name: '电学', teachingClassId: '01', testTeachingClassId: 'T101' })] }],
  });
  assert.equal(named.find(item => item.courseName === '电学').matchStatus, 'unique', '课名在 name 字段也能认出来');
  assert.equal(named.find(item => item.courseName === '光学').teachingClassId, '', '光学不串电学的班号');
  const nameless = build({
    grades, currentTerm: '2026-2027-1',
    catalogs: [{ term: '2025-2026-1', rows: [row({ courseNumber: 'K1', courseName: '', name: '', teachingClassId: '01', testTeachingClassId: 'T101' })] }],
  });
  assert.ok(nameless.every(item => item.teachingClassId === ''), '同号异名且目录无课名时，两门都不补班号');
  assert.ok(nameless.every(item => item.scheduleMissing === true));
});
