'use strict';

// 离线验证：页面内接口读取（继承用户已认证会话）、行字段映射、以及 API 优先的调度顺序。
const test = require('node:test');
const assert = require('node:assert/strict');
const { readGradeHistory, readGradesViaApi, extractGradeRows, mapApiRow, toTerm } = require('../src/grade-history');

const PAYLOAD = {
  code: '0',
  datas: {
    xscjcx: {
      rows: [
        { XNM: '2025', XQM: '1', KCMC: '数据科学导论', KCH: '11022170', XF: '2', CJ: '88', KCXZ: '基础必修课', SFJG: '1' },
        { XNM: '2024', XQM: '2', KCMC: '高等数学II', KCH: '07010009', XF: '3', CJ: '优秀', KCXZ: '基础必修课', SFJG: '1' },
      ],
    },
  },
};

test('从 EMAP 返回体里挑出成绩数组并映射成成绩行', () => {
  const rows = extractGradeRows(PAYLOAD);
  assert.equal(Array.isArray(rows), true);
  assert.equal(rows.length, 2);
  const mapped = rows.map(mapApiRow).filter(Boolean);
  assert.equal(mapped.length, 2);
  assert.equal(mapped[0].courseName, '数据科学导论');
  assert.equal(mapped[0].credits, 2);
  assert.equal(mapped[0].term, '2025-2026-1');
  assert.equal(mapped[1].term, '2024-2025-2');
  assert.equal(mapped[1].score, '优秀');
  assert.equal(toTerm('2024', '2'), '2024-2025-2');
  assert.equal(toTerm('', '1'), '');
});

test('页面内接口读取继承会话：成功时给出 source=api 与学期范围', async () => {
  const page = {
    url: () => 'https://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do',
    evaluate: async () => [{ url: '/api', status: 200, type: 'application/json', text: JSON.stringify(PAYLOAD) }],
  };
  const result = await readGradesViaApi(page);
  assert.equal(result.ok, true, JSON.stringify(result.error || ''));
  assert.equal(result.source, 'api');
  assert.equal(result.termScope, 'all');
  assert.equal(result.attempts.length, 2);
});

test('接口与导出都不可用时回落到页面表格，并带上失败原因', async () => {
  const page = {
    url: () => 'https://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do',
    evaluate: async () => [{ url: '/api', status: 302, type: 'text/html', text: '' }],
    waitForEvent: () => { throw new Error('不应走到下载'); },
  };
  const result = await readGradesViaApi(page);
  assert.equal(result.ok, false);
  assert.match(result.error, /未返回可识别的成绩表/);
  // 没有导出按钮、表格也读不出来时，最终结果应是失败且带 apiError，而不是误报成功。
  const final = await readGradeHistory({ url: () => 'http://example.com/', evaluate: async () => [] }, '2024000001');
  assert.equal(final.ok, false);
});
