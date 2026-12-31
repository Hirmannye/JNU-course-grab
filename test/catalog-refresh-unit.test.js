'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { latestCourseFieldsByBatch, refreshTasksFromCatalog } = require('../src/catalog-refresh');

const BATCH = 'batch-1';
const OTHER = 'batch-2';
function snapshot(fetchedAt, batchCode, rows) {
  return { schemaVersion: 1, kind: 'course-catalog', fetchedAt, batchCode, rows };
}
function row(tc, courseNumber, courseName, extra = {}) {
  return { teachingClassId: tc, testTeachingClassId: '', courseNumber, courseName, teacherName: '某老师', credit: 2, teachingPlace: '1-12周 星期一 第1-2节', ...extra };
}
function tempCatalogDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-refresh-'));
  // 旧快照：学校改号/改名前的值（实测 02015 / 审计实务）
  fs.writeFileSync(path.join(dir, 'catalog-old.json'), JSON.stringify(snapshot('2026-12-26T13:38:52.000Z', BATCH, [
    row('2627206775', '02015', '国际商务'),
    row('2627206871', '11022148', '审计实务'),
  ])));
  // 新快照：学校改号/改名后的值（实测 02010015 / 审计实务与案例）
  fs.writeFileSync(path.join(dir, 'catalog-new.json'), JSON.stringify(snapshot('2026-12-29T00:14:35.046Z', BATCH, [
    row('2627206775', '02010015', '国际商务'),
    row('2627206871', '11022148', '审计实务与案例'),
    row('2627299999', '11029999', '别的课'),
  ])));
  // 其它批次：同班号也不该串用
  fs.writeFileSync(path.join(dir, 'catalog-other.json'), JSON.stringify(snapshot('2026-12-29T01:00:00.000Z', OTHER, [
    row('2627206775', '99999999', '错误批次课'),
  ])));
  // 损坏文件：应被跳过
  fs.writeFileSync(path.join(dir, 'catalog-broken.json'), '{not json');
  return dir;
}

test('最新目录快照按教学班号覆盖旧课程号与课程名', () => {
  const dir = tempCatalogDir();
  const tasks = [
    { id: 'a', batchCode: BATCH, teachingClassId: '2627206775', testTeachingClassId: '', courseNumber: '02015', courseName: '国际商务', teacher: '骆紫薇', teachingPlace: '1-12周 星期四', credit: 2 },
    { id: 'b', batchCode: BATCH, teachingClassId: '2627206871', testTeachingClassId: '', courseNumber: '11022148', courseName: '审计实务', teacher: '郭葆春', credit: 2 },
  ];
  const changes = refreshTasksFromCatalog(tasks, dir);
  assert.deepEqual(tasks.map(t => [t.courseNumber, t.courseName]), [[ '02010015', '国际商务' ], [ '11022148', '审计实务与案例' ]]);
  assert.equal(changes.length, 2);
  assert.deepEqual(changes.map(c => [c.field, c.from, c.to]), [['courseNumber', '02015', '02010015'], ['courseName', '审计实务', '审计实务与案例']]);
  // 教师/时间/学分不动
  assert.equal(tasks[0].teacher, '骆紫薇');
  assert.equal(tasks[1].teachingPlace, undefined);
  assert.equal(tasks[0].credit, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('批次隔离、缺失班号与损坏文件都不误改', () => {
  const dir = tempCatalogDir();
  const tasks = [
    { id: 'x', batchCode: OTHER, teachingClassId: '2627206775', testTeachingClassId: '', courseNumber: '02015', courseName: '国际商务' },
    { id: 'y', batchCode: BATCH, teachingClassId: 'nocatalog', testTeachingClassId: '', courseNumber: 'KEEP', courseName: '保持原样' },
    { id: 'z', batchCode: '', teachingClassId: '2627206775', testTeachingClassId: '', courseNumber: 'NO_BATCH', courseName: '无批次不动' },
  ];
  const changes = refreshTasksFromCatalog(tasks, dir);
  assert.equal(tasks[0].courseNumber, '99999999', '同班号但同批次时以该批次快照为准');
  assert.equal(tasks[1].courseNumber, 'KEEP');
  assert.equal(tasks[1].courseName, '保持原样');
  assert.equal(tasks[2].courseNumber, 'NO_BATCH');
  // 任务 x 的课程号与课程名都换成 OTHER 批次快照的值，共 2 条改动
  assert.equal(changes.length, 2);
  assert.deepEqual(changes.map(c => c.field), ['courseNumber', 'courseName']);
  // 目录不存在时不抛错
  const empty = refreshTasksFromCatalog([{ batchCode: BATCH, teachingClassId: '1', courseNumber: 'A', courseName: 'B' }], path.join(dir, 'no-such-dir'));
  assert.deepEqual(empty, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('同批内新快照优先；旧快照只补缺', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-refresh2-'));
  fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify(snapshot('2026-12-29T00:00:00.000Z', BATCH, [row('T1', 'NEW', '新名')])));
  fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify(snapshot('2026-12-26T00:00:00.000Z', BATCH, [row('T1', 'OLD', '旧名'), row('T2', 'ONLY_OLD', '只在旧快照')])));
  const map = latestCourseFieldsByBatch(dir);
  const batch = map.get(BATCH);
  assert.equal(batch.get('T1\u0001').courseNumber, 'NEW');
  assert.equal(batch.get('T2\u0001').courseNumber, 'ONLY_OLD');
  fs.rmSync(dir, { recursive: true, force: true });
});
