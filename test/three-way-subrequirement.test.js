'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reconcileThreeWay } = require('../public/lib/three-way-reconcile');

const program = {
  totalCredits: 16,
  requirements: [{
    id: 'p1', name: '通识与专业', minCredits: 12, match: { category: ['通识教育必修课'] },
    subRequirements: [
      { id: 's1', name: '思想政治类', kind: 'knowledge-group', mandatory: true, minCredits: 4, match: { group: ['思政'] } },
      { id: 's2', name: '英语类', kind: 'knowledge-group', mandatory: true, minCredits: 3, match: { group: ['英语'] } },
    ],
  }],
};

const record = { attempts: [
  { courseName: '思想道德与法治', courseCode: 'T1', credits: 2, category: '通识教育必修课', group: '思政', passed: true },
  { courseName: '中国近现代史纲要', courseCode: 'T2', credits: 2, category: '通识教育必修课', group: '思政', passed: true },
  { courseName: '大学英语（高级）', courseCode: 'E1', credits: 3, category: '通识教育必修课', group: '英语', passed: true },
  { courseName: '军事理论', courseCode: 'M1', credits: 2, category: '通识教育必修课', group: '国防', passed: true },
] };

test('子要求各自统计，父级按课程并集不重复计分', () => {
  const result = reconcileThreeWay({ program, record, gradeYear: 2026 });
  const parent = result.modules[0];
  assert.equal(parent.required, 12);
  assert.equal(parent.earned, 9, '2+2+3+2 四门并集');
  assert.equal(parent.remaining, 3);
  assert.equal(parent.subRequirements.length, 2);
  const politics = parent.subRequirements.find(node => node.name === '思想政治类');
  assert.equal(politics.earned, 4);
  assert.equal(politics.sufficient, true);
  const english = parent.subRequirements.find(node => node.name === '英语类');
  assert.equal(english.earned, 3);
  assert.equal(english.sufficient, true);
  assert.equal(result.totals.remainingToGraduate, 7);
});

test('子要求不满足时给出带子要求名的缺分提示', () => {
  const partial = { attempts: record.attempts.filter(item => item.group !== '英语') };
  const result = reconcileThreeWay({ program, record: partial, gradeYear: 2026 });
  const englishMissing = result.items.find(item => item.code === 'missing_required' && /英语类/.test(item.name));
  assert.ok(englishMissing);
  assert.equal(englishMissing.credits, 3);
});
