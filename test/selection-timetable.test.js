'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { findTimetableRows, buildSelectionTimetableRows, readSelectionTimetableInPage } = require('../src/catalog-reader');

test('当前课表：从返回 JSON 里认出课程数组，空/无关结构返回 null', () => {
  const payload = { datas: { xskb: { rows: [
    { KCH: '11020147', JXBID: '01', KCM: '会计学', XF: '3', SKJS: '虚构教师', SKDD: '1-12周 星期一 第1-2节 番禺A101' },
    { courseCode: '11020148', teachingClassId: '02', courseName: '统计学', credits: '2' },
  ] } } };
  const rows = findTimetableRows(payload);
  assert.equal(rows.length, 2);
  assert.equal(findTimetableRows({ datas: [] }), null, '没有课程数组就是未适配');
  assert.equal(findTimetableRows({ a: [{ foo: 1 }] }), null);
});

test('当前课表：字段按候补名解析，缺时间地点留空不造假，term 可回落', () => {
  const rows = buildSelectionTimetableRows([
    { KCH: '11020147', JXBID: '01', KCM: '会计学', XF: '3', SKJS: '虚构教师', SKDD: '1-12周 星期一 第1-2节 番禺A101' },
    { courseCode: '11020148', teachingClassId: '02', courseName: '统计学', credits: '2' },
    { 无关字段: 'x' },
  ], '2026-2027-2');
  assert.equal(rows.length, 2, '无关行丢弃');
  assert.deepEqual(rows[0], {
    courseNumber: '11020147', teachingClassId: '01', testTeachingClassId: '', courseName: '会计学',
    teacherName: '虚构教师', credits: '3', teachingPlace: '1-12周 星期一 第1-2节 番禺A101', term: '2026-2027-2',
  });
  assert.equal(rows[1].teachingPlace, '', '缺时间地点就空着');
  assert.equal(rows[1].term, '2026-2027-2', '行里没有学期时用调用方给的当期学期');
});

test('页内函数自包含：可直接交给 page.evaluate 序列化', () => {
  assert.equal(typeof readSelectionTimetableInPage, 'function');
  assert.equal(readSelectionTimetableInPage.toString().includes('require('), false, '页内函数不得引用模块作用域');
});

test('当前课表拒绝截断、缺页和不一致的总数', () => {
  const rows = [{ courseNumber: 'C1' }];
  for (const metadata of [
    { totalCount: 2 }, { totalCount: 'oops' }, { totalCount: [1] }, { total: 1, totalCount: 2 },
    { truncated: true }, { truncated: 'true' }, { extParams: { totalSize: 2 } },
    { total: 1, totalPages: 2 }, { pageNumber: 1 },
  ]) {
    assert.equal(findTimetableRows({ ...metadata, data: { rows } }), null);
  }
  assert.equal(findTimetableRows({ data: { rows, totalCount: '1', truncated: false } }), rows);
});
