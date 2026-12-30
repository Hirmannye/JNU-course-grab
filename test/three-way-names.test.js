'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reconcileThreeWay, normalizeCategoryName, findCategory, isEnglishPairName } = require('../public/lib/three-way-reconcile');

test('模块名宽松匹配：课程/课 后缀与括号差异都能对上', () => {
  const map = new Map([['通识教育必修', { name: '通识教育必修', earnedCredits: 7 }]]);
  assert.equal(findCategory(map, '通识教育必修课').earnedCredits, 7);
  assert.equal(findCategory(map, '通识教育必修课程').earnedCredits, 7);
  assert.equal(findCategory(map, '专业选修课'), null);
  assert.equal(normalizeCategoryName('通识教育必修课程'), '通识教育必修');
});

test('大学英语各种写法都识别为二选一关系', () => {
  const aliases = ['大学英语（高级）', '大学英语（中级）'];
  assert.equal(isEnglishPairName('大学英语【高级】', aliases), true);
  assert.equal(isEnglishPairName('大学英语高级Ⅰ', aliases), true);
  assert.equal(isEnglishPairName('大学英语(中级)', aliases), true);
  assert.equal(isEnglishPairName('大学日语（高级）', aliases), false);
});

test('真站点名不一致时仍能对账，并把英语只计一门', () => {
  const program = { totalCredits: 10, requirements: [{ id: 'r1', name: '通识教育必修课', minCredits: 6, match: { category: ['通识教育必修课'] } }] };
  const record = { attempts: [
    { courseName: '大学英语高级Ⅰ', courseCode: 'E1', credits: 3, category: '通识教育必修课', passed: true },
    { courseName: '大学英语(中级)', courseCode: 'E2', credits: 3, category: '通识教育必修课', passed: true },
    { courseName: '军事理论', courseCode: 'T1', credits: 2, category: '通识教育必修课', passed: true },
  ] };
  const progress = { requiredCredits: 10, earnedCredits: 8, categories: [{ name: '通识教育必修', requiredCredits: 6, earnedCredits: 8 }] };
  const result = reconcileThreeWay({ program, record, progress, gradeYear: 2026 });
  assert.equal(result.modules[0].earned, 5, '英语只计 3 + 军事 2');
  assert.equal(result.modules[0].schoolEarned, 8, '学校口径按宽松匹配取到');
  assert.equal(result.modules[0].difference, 3);
  assert.equal(result.items.filter(item => item.code === 'english_exclusive_pair').length, 1);
});
