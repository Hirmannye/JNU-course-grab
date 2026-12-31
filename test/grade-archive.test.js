'use strict';
// 成绩存档合并：只有「全部学期」能整份覆盖；部分或未知范围不得覆盖已有完整存档。
const test = require('node:test');
const assert = require('node:assert/strict');
const { planGradesArchive } = require('../src/grade-history');

const savedAll = { attempts: [{ courseName: 'A' }], savedAt: '2026-12-01T00:00:00.000Z', termScope: 'all' };
const savedNone = null;

test('全部学期：允许整份覆盖', () => {
  const plan = planGradesArchive({ saved: savedAll, incoming: { termScope: 'all', attempts: [{ courseName: 'B' }] } });
  assert.equal(plan.write, true);
  assert.equal(plan.termScope, 'all');
});

test('部分学期：不得覆盖已有完整存档，并给出未覆盖原因', () => {
  for (const scope of ['current', 'recent']) {
    const plan = planGradesArchive({ saved: savedAll, incoming: { termScope: scope, attempts: [{ courseName: 'B' }] } });
    assert.equal(plan.write, false, scope);
    assert.equal(plan.reason, 'partial', scope);
    assert.match(plan.note, /已保留上一次完整存档/, scope);
    assert.equal(plan.keepSavedAt, savedAll.savedAt, scope);
  }
});

test('范围缺失或未知：不得当成全部，也不覆盖完整存档', () => {
  for (const scope of [undefined, '', 'unknown']) {
    const plan = planGradesArchive({ saved: savedAll, incoming: { termScope: scope, attempts: [{ courseName: 'B' }] } });
    assert.equal(plan.write, false, String(scope));
    assert.equal(plan.termScope, 'unknown', String(scope));
  }
});

test('空结果：不覆盖任何存档', () => {
  const plan = planGradesArchive({ saved: savedAll, incoming: { termScope: 'all', attempts: [] } });
  assert.equal(plan.write, false);
  assert.equal(plan.reason, 'empty');
});

test('旧存档没有 termScope：视为非完整，允许部分结果写入', () => {
  const legacy = { attempts: [{ courseName: 'A' }], savedAt: '2026-12-01T00:00:00.000Z', termScope: '' };
  const plan = planGradesArchive({ saved: legacy, incoming: { termScope: 'current', attempts: [{ courseName: 'B' }] } });
  assert.equal(plan.write, true);
  assert.equal(plan.termScope, 'current');
  const fresh = planGradesArchive({ saved: savedNone, incoming: { termScope: 'current', attempts: [{ courseName: 'B' }] } });
  assert.equal(fresh.write, true);
});

test('接口回退含两个学期的未确认结果标 unknown，planGradesArchive 不覆盖完整存档并说明范围未确认', async () => {
  const { readGradesViaApi } = require('../src/grade-history');
  const page = {
    url: () => 'https://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do',
    evaluate: async () => ({
      status: 200,
      text: JSON.stringify({ code: '0', datas: { xscjcx: { extParams: { totalSize: 2 }, rows: [
        { XNM: '2025', XQM: '1', KCMC: '近期课甲', KCH: 'A01', XF: '2', CJ: '88', SFJG: '1' },
        { XNM: '2024', XQM: '2', KCMC: '近期课乙', KCH: 'A02', XF: '3', CJ: '90', SFJG: '1' },
      ] } } }),
    }),
  };
  const incoming = await readGradesViaApi(page);
  assert.equal(incoming.ok, true);
  assert.equal(incoming.termScope, 'unknown');
  const plan = planGradesArchive({ saved: savedAll, incoming });
  assert.equal(plan.write, false);
  assert.equal(plan.reason, 'partial');
  assert.match(plan.note, /范围未确认的成绩.*已保留上一次完整存档/);
});
