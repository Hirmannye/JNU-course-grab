'use strict';

// 真站点（jqgrid 风格）成绩表：表头没有「成绩/总成绩」，只有「绩点」+「重修重考」+「显示等级成绩」。
const test = require('node:test');
const assert = require('node:assert/strict');
const { mapHeaders, parseTableRows } = require('../src/grade-history');

const HEADERS = ['操作','学年学期','课程名','课程号','课序号','课程类别','课程性质','学分','学时','修读方式','是否主修','考试日期','绩点','重修重考','显示等级成绩'];

test('真站点表头：把「绩点」当成绩列，不把「显示等级成绩」误认成成绩', () => {
  const { map } = mapHeaders(HEADERS);
  assert.equal(map.term, 1);
  assert.equal(map.courseName, 2);
  assert.equal(map.courseCode, 3);
  assert.equal(map.credits, 7);
  assert.equal(map.gpa, 12);
  assert.equal(map.retake, 13);
  assert.equal(map.score, -1, '显示等级成绩不是分数列');
  assert.equal(map.passedFlag, -1);
});

test('真站点行：绩点大于 0 记为通过，绩点 0 记为未通过', () => {
  const { map } = mapHeaders(HEADERS);
  const rows = [
    ['详情','2025-2026-1','财务机器人应用','11022184','02','专业选修课','选修','2','36','正常','是','2026-07-08','3.7','正常','百分制'],
    ['详情','2025-2026-1','统计学','07160666','06','基础必修课','必修','3','54','正常','是','2026-07-13','0','正常','百分制'],
    ['详情','2024-2025-2','高等数学II','07010009','20','基础必修课','必修','3','54','正常','是','2025-07-10','1','正常','百分制'],
  ];
  const { attempts } = parseTableRows({ rows }, map);
  assert.equal(attempts.length, 3);
  assert.equal(attempts[0].courseName, '财务机器人应用');
  assert.equal(attempts[0].credits, 2);
  assert.equal(attempts[0].passed, true);
  assert.equal(attempts[0].gpa, '3.7');
  assert.equal(attempts[0].score, '');
  assert.equal(attempts[0].retake, '正常');
  assert.equal(attempts[1].passed, false);
  assert.equal(attempts[2].passed, true);
  assert.match(attempts[2].term, /2024-2025-2/);
});

test('有成绩列时仍以成绩列判定通过', () => {
  const headers = ['学年学期','课程名','课程号','学分','总成绩','绩点','是否及格'];
  const { map } = mapHeaders(headers);
  assert.equal(map.score, 4);
  const { attempts } = parseTableRows({ rows: [['2025-2026-1','经济学','03010030','3','88','3.3','是']] }, map);
  assert.equal(attempts[0].passed, true);
  assert.equal(attempts[0].score, '88');
});
test('有学期/课程名/学分但没有任何成绩列时，错误说明缺哪一列', () => {
  const { error } = mapHeaders(['操作', '学年学期', '课程名', '课程号', '学分', '学时']);
  assert.match(error, /成绩、绩点或是否及格/);
});

test('连课程名/学分都缺时，错误指向必要列而不是泛泛的「未识别表头」', () => {
  const { error } = mapHeaders(['操作', '学年学期', '课程号', '绩点']);
  assert.match(error, /缺少学期、课程名或学分/);
  assert.equal(mapHeaders(['a', 'b']).error, '未识别到成绩表表头');
});
