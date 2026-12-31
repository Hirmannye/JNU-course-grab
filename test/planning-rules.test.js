'use strict';

// 第六表与未通过识别（DS · t2drd5）：picked 保留、纯选修不强重修、目录已选 vs 学校在读、未通过各种形态。
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/lib/course-rules');

function course(over = {}) {
  return {
    courseKey: over.courseKey || ('k:' + (over.courseName || 'c')),
    courseName: over.courseName || '虚构课程',
    credits: over.credits === undefined ? 2 : over.credits,
    kind: '', group: '', category: '', status: '', nodeIds: [], planTerm: '', offered: false,
    ...over,
  };
}

function planOf(rows, picked = [], selected = []) {
  return { picked, selected, rows };
}

test('必修缺口已列首选：保留行并标 picked', () => {
  const c = course({ courseName: '必修甲', kind: '专业必修课', nodeIds: ['n1'], planTerm: '2025-2026-1' });
  const list = R.futureCourses({ program: { courses: [c] } }, planOf([{ id: 'n1', parentId: null, requiredCredits: 6, remaining: 2 }], [c]), []);
  assert.equal(list.length, 1);
  assert.equal(list[0].picked, true);
  assert.equal(list[0].status, '待修必修');
});

test('必修仅缺 2、首选恰好 2：remaining=0 也保留「待修必修 · 已列首选」', () => {
  const c = course({ courseName: '首选已补齐的必修', kind: '专业必修课', nodeIds: ['n1'], planTerm: '2025-2026-1', credits: 2 });
  const list = R.futureCourses({ program: { courses: [c] } }, planOf([{ id: 'n1', parentId: null, requiredCredits: 2, remaining: 0 }], [c]), []);
  assert.equal(list.length, 1, '首选补齐缺口不得让该行消失');
  assert.equal(list[0].status, '待修必修');
  assert.equal(list[0].picked, true);
});

test('纯选修失败不列强制重修；选修已达标不额外推荐', () => {
  const failedElective = course({ courseName: '选修失败课', kind: '专业选修课', nodeIds: ['n2'], status: '需重修' });
  const reached = course({ courseName: '选修已达标课', kind: '专业选修课', nodeIds: ['n3'] });
  const list = R.futureCourses({ program: { courses: [failedElective, reached] } }, planOf([
    { id: 'n2', parentId: null, requiredCredits: 4, remaining: 0 },
    { id: 'n3', parentId: null, requiredCredits: 4, remaining: 0 },
  ]), []);
  assert.equal(list.length, 0, JSON.stringify(list.map(i => i.courseName)));
});

test('必修仍需重修保留；目录已选保留行，学校在读由在读明细承接', () => {
  const retake = course({ courseName: '必修重修课', kind: '专业必修课', nodeIds: ['n1'], status: '需重修' });
  const pickedCatalog = course({ courseName: '本期目录已选', kind: '专业必修课', nodeIds: ['n1'], alreadySelected: true });
  const enrolled = course({ courseName: '学校已在读', kind: '专业必修课', nodeIds: ['n1'], status: '已选' });
  const list = R.futureCourses({ program: { courses: [retake, pickedCatalog, enrolled] } },
    planOf([{ id: 'n1', parentId: null, requiredCredits: 8, remaining: 6 }]), []);
  const names = list.map(i => i.courseName);
  assert.ok(names.includes('必修重修课'));
  assert.ok(names.includes('本期目录已选'));
  assert.equal(names.includes('学校已在读'), false);
  assert.equal(list.find(i => i.courseName === '本期目录已选').alreadySelected, true);
});

test('池内 passed:false 无数字成绩也判需重修；缓考留待核对', () => {
  const progress = { nodes: [], requiredCredits: 10 };
  const linked = R.linkAcademicCourses({ progress, attempts: [
    { courseName: '池内无分未过', courseCode: 'P1', passed: false, score: '', credits: 2, category: '专业必修课' },
    { courseName: '池内缓考', courseCode: 'P2', passed: false, score: '缓考', credits: 2, category: '专业必修课' },
  ], program: { courses: [] } });
  const rows = linked.program.courses;
  assert.equal(rows.find(c => c.courseName === '池内无分未过').status, '需重修');
  assert.notEqual(rows.find(c => c.courseName === '池内缓考')?.status, '需重修', '缓考不推断挂科');
});

test('学校 status=未通过 也算需重修', () => {
  const progress = { nodes: [{ id: 'n1', name: '专业必修课', requiredCredits: 6, courses: [
    { courseNumber: 'S1', courseName: '学校标未通过', status: '未通过', credits: 2 },
  ] }], requiredCredits: 6 };
  const linked = R.linkAcademicCourses({ progress, attempts: [], program: { courses: [] } });
  assert.equal(linked.program.courses.find(item => item.courseName === '学校标未通过').status, '需重修');
});

test('池外明确未过：仍列需重修并标 unlinked；后来通过则不再列', () => {
  const progress = { nodes: [], requiredCredits: 10 };
  const failed = { courseName: '池外未过课', courseCode: 'O1', passed: false, score: '未通过', credits: 3, category: '专业必修课' };
  const linked = R.linkAcademicCourses({ progress, attempts: [failed], program: { courses: [] } });
  const row = linked.program.courses.find(c => c.courseName === '池外未过课');
  assert.ok(row, '池外未过仍要建行');
  assert.equal(row.status, '需重修');
  assert.equal(row.unlinked, true);
  assert.deepEqual(row.nodeIds, []);
  assert.ok(R.futureCourses({ program: linked.program }, planOf([]), []).some(i => i.courseName === '池外未过课' && i.status === '需重修'));
  const passedLater = R.linkAcademicCourses({ progress, attempts: [failed, { ...failed, passed: true, score: '75' }], program: { courses: [] } });
  assert.equal(R.futureCourses({ program: passedLater.program }, planOf([]), []).length, 0, '后来通过优先');
});

test('同一门先失败后通过：以已通过为准，不进第六表', () => {
  const data = { program: { courses: [course({ courseName: '同一门', kind: '专业必修课', nodeIds: ['n1'], status: '已通过' })] } };
  const plan = planOf([{ id: 'n1', parentId: null, requiredCredits: 6, remaining: 0 }]);
  assert.equal(R.futureCourses(data, plan, []).length, 0);
});

test('池外成绩新到旧：先见 passed:true 再见到更早的 passed:false，仍按已通过', () => {
  const progress = { nodes: [], requiredCredits: 10 };
  const newer = { courseName: '池外重修课', courseCode: 'N1', passed: true, score: '78', credits: 2, category: '专业必修课', term: '2025-2026-2' };
  const older = { courseName: '池外重修课', courseCode: 'N1', passed: false, score: '41', credits: 2, category: '专业必修课', term: '2024-2025-1' };
  const linked = R.linkAcademicCourses({ progress, attempts: [newer, older], program: { courses: [] } });
  const row = linked.program.courses.find(c => c.courseName === '池外重修课');
  assert.equal(row.status, '已通过', '任意一次通过即以通过为准，不被更早的失败覆盖');
  assert.equal(R.futureCourses({ program: linked.program }, { picked: [], selected: [], rows: [] }, []).length, 0);
});

test('池内缓考：列待核对，不当欠修', () => {
  const progress = { nodes: [], requiredCredits: 10 };
  const linked = R.linkAcademicCourses({ progress, attempts: [
    { courseName: '缓考必修', courseCode: 'D1', passed: false, score: '缓考', credits: 2, category: '专业必修课' },
  ], program: { courses: [] } });
  const row = linked.program.courses.find(c => c.courseName === '缓考必修');
  assert.notEqual(row.status, '需重修');
  const list = R.futureCourses({ program: linked.program }, { picked: [], selected: [], rows: [] }, []);
  const listed = list.find(i => i.courseName === '缓考必修');
  assert.ok(listed, '缓考要出现在待核对里');
  assert.equal(listed.status, '待核对');
});

test('池外缺类别证据的未过标待核对，有必修类别标需重修；行上带 remaining', () => {
  const progress = { nodes: [], requiredCredits: 10 };
  const noCategory = { courseName: '缺类别未过', courseCode: 'E1', passed: false, score: '38', credits: 2 };
  const withCategory = { courseName: '必修类别未过', courseCode: 'E2', passed: false, score: '39', credits: 3, category: '专业必修课' };
  const linked = R.linkAcademicCourses({ progress, attempts: [noCategory, withCategory], program: { courses: [] } });
  const list = R.futureCourses({ program: linked.program }, { picked: [], selected: [], rows: [] }, []);
  assert.equal(list.find(i => i.courseName === '缺类别未过').status, '待核对');
  assert.equal(list.find(i => i.courseName === '必修类别未过').status, '需重修');
  assert.equal(typeof list.find(i => i.courseName === '必修类别未过').remaining, 'number');
});
