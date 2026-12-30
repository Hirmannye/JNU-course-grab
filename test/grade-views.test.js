'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');
const GradeViews = require('../public/lib/grade-views.js');

const publicDir = path.resolve(__dirname, '../public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

const BROWSER_BLOCKED_PORTS = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

async function listenBrowserSafe(server) {
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise((resolve, reject) => {
      const onError = err => { server.off('listening', onListening); reject(err); };
      const onListening = () => { server.off('error', onError); resolve(); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(0, '127.0.0.1');
    });
    if (!BROWSER_BLOCKED_PORTS.has(server.address().port)) return;
    await new Promise(resolve => server.close(resolve));
  }
  throw new Error('测试本地服务未分配到浏览器可用端口');
}

function findEdge() {
  return [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean).find(p => fs.existsSync(p)) || null;
}

function sampleAttempts() {
  return [
    { term: '2024-2025学年 第1学期', courseCode: 'ECO1', courseName: '宏观经济学', category: '专业必修课', group: '财会管理知识群', credits: 3, score: '40', passed: false, retake: '正常' },
    { term: '2024-2025-2', courseCode: 'ECO1', courseName: '宏观经济学', category: '专业必修课', group: '财会管理知识群', credits: 3, score: '81', gpa: 1.8, passed: true, retake: '补考' },
    { term: '2024-2025-1', courseCode: 'STA1', courseName: '统计学', category: '专业必修课', group: '财会管理知识群', credits: 3, score: '47', passed: false, retake: '正常' },
    { term: '2024-2025-2', courseCode: 'STA1', courseName: '统计学', category: '专业必修课', group: '财会管理知识群', credits: 3, score: '46', passed: false, retake: '补考' },
    { term: '2024-2025-1', courseCode: 'MAT1', courseName: '高等数学', category: '基础必修课', group: '', credits: 4, score: '85', passed: true, retake: '正常' },
    { term: '2024-2025-1', courseCode: 'ENG1', courseName: '大学英语（中级）', category: '通识教育必修课', group: '外语能力群', credits: 3, score: '60', passed: true, retake: '正常' },
    { term: '2024-2025学年 第2学期', courseCode: 'MIL1', courseName: '军事理论', category: '通识教育必修课', group: '国防军事群', credits: 2, score: '90', passed: true, retake: '正常' },
    { term: '2025-2026-1', courseCode: 'MIL1', courseName: '军事理论', category: '通识教育必修课', group: '国防军事群', credits: 2, score: '95', passed: true, retake: '重修' },
  ];
}

function sampleProgram() {
  return {
    schemaVersion: 1, kind: 'curriculum-plan', programId: 'MOCK-PLAN-26', totalCredits: 30,
    requirements: [
      { id: 'r-major', name: '专业必修课', dimension: 'category', minCredits: 8, match: { category: ['专业必修课'] } },
      { id: 'r-grp', name: '财会管理知识群', dimension: 'group', minCredits: 12, match: { group: ['财会管理知识群'] } },
      {
        id: 'r-gen', name: '通识必修', dimension: 'category', minCredits: 4, match: {},
        subRequirements: [
          { id: 'r-gen-cat', name: '通识必修课程类别', dimension: 'category', minCredits: 4, match: { category: ['通识教育必修课'] } },
          { id: 'r-gen-grp', name: '外语能力群子项', dimension: 'group', minCredits: 2, match: { group: ['外语能力群'] } },
        ],
      },
    ],
  };
}

test('五视图定义与纯模型：顺序、已通过去重、首次通过学期、规则绩点修正与四格标红判据', () => {
  assert.deepEqual(GradeViews.VIEW_DEFS.map(v => v.label), [
    '已通过学分表', '历次成绩', '学生最好成绩表', '学期 × 课程群已修学分', '培养方案',
  ], '严格按 #1905 五个视图顺序命名，不含总览与学分计划');
  assert.ok(!GradeViews.VIEW_DEFS.some(v => /总览|计划表/.test(v.label)));
  assert.equal(GradeViews.normalizeTerm('2025-2026学年 第1学期'), '2025-2026-1');

  const legacy = GradeViews.buildViewModel({ attempts: [
    { courseName: '仅绩点', credits: 2, score: '3.7', gpa: '3.7', passed: true },
    { courseName: '缓考', credits: 3, score: '缓考', gpa: '2', passed: null },
  ] });
  assert.equal(legacy.passedCredits, 2);
  assert.equal(legacy.passedRows[0].gpaInfo.value, 3.7);
  assert.equal(legacy.passedRows[0].attempt.score, '');

  const model = GradeViews.buildViewModel({ attempts: sampleAttempts(), program: null });
  assert.equal(model.attempts.length, 8);
  assert.equal(model.passedRows.length, 4, '宏观（补考通过）、高数、英语、军事理论共 4 门去重通过');
  assert.equal(model.passedCredits, 12, '3 + 4 + 3 + 2 = 12，军事理论两次通过只计一次');

  const mil = model.passedRows.find(r => r.courseCode === 'MIL1');
  assert.equal(mil.term, '2024-2025-2', '军事理论取首次通过学期 2024-2025-2，而非后来的重修学期 2025-2026-1');
  const eco = model.passedRows.find(r => r.courseCode === 'ECO1');
  assert.equal(eco.term, '2024-2025-2', '宏观经济学首次通过学期为补考通过所在学期');

  const ecoBest = model.bestRows.find(r => r.courseCode === 'ECO1');
  assert.equal(ecoBest.gpaInfo.value, 3.1);
  assert.equal(ecoBest.gpaInfo.corrected, true, '81 分按规则 3.1，修正导出件错误 1.8');
  assert.equal(model.bestRows.find(r => r.courseCode === 'ENG1').gpaInfo.value, 1, '60 分绩点为 1');
  assert.equal(model.retakeList.length, 1);
  assert.equal(model.retakeList[0].name, '统计学');

  assert.equal(model.byTermPassed.reduce((s, r) => s + r.credits, 0), model.passedCredits, '分学期已通过汇总与去重已通过学分闭合');
  assert.equal(model.byCategoryPassed.reduce((s, r) => s + r.credits, 0), model.passedCredits, '课程类别已通过汇总与去重已通过学分闭合');

  assert.equal(model.hasProgram, false);
  assert.equal(model.programInfo.totalRequired, null);
  assert.equal(model.programInfo.graduationGap, null, '无方案时毕业差额为 null（缺项），不硬猜 0');
  assert.equal(model.programInfo.planCourses, null);
});

test('二维已修学分矩阵：首次通过学期计一次、补考重修去重、群缺失单列、行列合计与已通过一致', () => {
  const model = GradeViews.buildViewModel({ attempts: sampleAttempts(), program: sampleProgram() });
  assert.equal(GradeViews.buildMatrix.length, 1, '二维表构建只接收已通过去重行，不再有计划/已选口径参数');

  const mat = model.matrix;
  assert.deepEqual(mat.rows.map(r => r.term), ['2024-2025-1', '2024-2025-2'], '只有首次通过的学期成行；2025-2026-1 仅为重修通过，不新增学期行');
  assert.equal(mat.columns[mat.columns.length - 1], '未标注课程群', '群缺失单列未标注课程群并排最后');

  const cell = (term, col) => mat.rows.find(r => r.term === term).cells[mat.columns.indexOf(col)];
  assert.equal(cell('2024-2025-1', '外语能力群'), 3);
  assert.equal(cell('2024-2025-1', '未标注课程群'), 4);
  assert.equal(cell('2024-2025-2', '财会管理知识群'), 3);
  assert.equal(cell('2024-2025-2', '国防军事群'), 2);
  assert.equal(mat.rows.find(r => r.term === '2024-2025-1').total, 7);
  assert.equal(mat.rows.find(r => r.term === '2024-2025-2').total, 5);
  assert.equal(mat.grandTotal, 12);
  assert.equal(mat.grandTotal, model.passedCredits, '矩阵总计与去重已通过完全一致');
  assert.equal(mat.columnTotals.reduce((s, v) => s + v, 0), model.passedCredits);
  assert.equal(mat.rows.reduce((s, r) => s + r.total, 0), model.passedCredits);
});

test('培养方案关联：类别/知识群要求各归其位、父子并集不重复计、方案课程三态派生与缺项', () => {
  const program = {
    ...sampleProgram(),
    courses: [
      { name: '宏观经济学', credits: 3, term: '2024-2025-1' },
      { name: '统计学', credits: 3, term: '2024-2025-1' },
      { name: '线性代数', credits: 3, term: '2025-2026-1' },
      { name: '自由选修（补足）', credits: 15, note: '补足' },
    ],
  };
  const model = GradeViews.buildViewModel({ attempts: sampleAttempts(), program });
  assert.equal(model.hasProgram, true);
  assert.equal(model.programInfo.totalRequired, 30);
  assert.equal(model.programInfo.graduationGap, 18);

  assert.deepEqual(model.programInfo.categoryModules.map(n => n.id), ['r-major', 'r-gen', 'r-gen-cat']);
  assert.deepEqual(model.programInfo.groupModules.map(n => n.id), ['r-grp', 'r-gen-grp']);

  const major = model.programInfo.categoryModules.find(n => n.id === 'r-major');
  assert.equal(major.earned, 3);
  assert.equal(major.remaining, 5);
  const gen = model.programInfo.categoryModules.find(n => n.id === 'r-gen');
  assert.equal(gen.courses, 2);
  assert.equal(gen.earned, 5, '两个子要求都命中的 ENG1 只计一次（ENG1 3 + MIL1 2 = 5，而非 8）');

  assert.equal(model.programInfo.planCourses.length, 3, '跳过 footer「补足」行');
  assert.deepEqual(model.programInfo.planCourses.map(c => [c.name, c.status]), [
    ['宏观经济学', '已通过'], ['统计学', '待重修'], ['线性代数', '待修'],
  ], '方案课程按 114 规则派生三态：已通过/待重修/待修');
});

async function startStaticServer() {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'");
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/grade-views.css"><script src="/lib/grade-views.js"></script></head><body><main id="stage"><div id="host"></div></main></body></html>');
      return;
    }
    const rel = pathname.replace(/^\/+/, '');
    const file = path.resolve(publicDir, rel);
    if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await listenBrowserSafe(server);
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('GradeViews 五视图浏览器实测：默认历次成绩、推算标注、二维已修学分无切换、培养方案与无方案缺项、严格 CSP', { timeout: 90_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，跳过浏览器用例'); return; }
  const { server, base } = await startStaticServer();
  const browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
  t.after(async () => {
    await browser.close().catch(() => {});
    await new Promise(resolve => server.close(resolve));
  });

  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await context.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(base + '/')) return route.continue();
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.setDefaultNavigationTimeout(30000);
  const errors = [];
  page.on('pageerror', err => errors.push('pageerror: ' + err.message));
  page.on('console', msg => {
    const text = msg.text();
    if (msg.type() === 'error' || /Content Security Policy|Refused to apply inline|Refused to execute/i.test(text)) errors.push('console: ' + text);
  });

  await page.goto(base, { waitUntil: 'domcontentloaded' });

  // 1. 默认打开第 2 个「历次成绩」：原 7 列 gradeHistoryTable 契约
  const init = await page.evaluate(({ attempts, program }) => {
    window.__gv = window.GradeViews.render(document.getElementById('host'), { attempts, program });
    const table = document.getElementById('gradeHistoryTable');
    return {
      view: window.__gv.getView(),
      tabs: [...document.querySelectorAll('[data-grade-view-tab]')].map(b => b.textContent),
      activeText: document.querySelector('[data-grade-view-tab][aria-selected="true"]').textContent,
      headers: [...table.querySelectorAll('thead th')].map(th => th.textContent),
      rowCount: table.querySelectorAll('tbody tr').length,
      text: table.innerText,
      thBg: getComputedStyle(table.querySelector('th')).backgroundColor,
    };
  }, { attempts: sampleAttempts(), program: sampleProgram() });
  assert.equal(init.view, 'detail');
  assert.equal(init.activeText, '历次成绩');
  assert.deepEqual(init.tabs, ['已通过学分表', '历次成绩', '学生最好成绩表', '学期 × 课程群已修学分', '培养方案']);
  assert.deepEqual(init.headers, ['学期', '课程号', '课程', '类别', '学分', '成绩', '通过情况']);
  assert.equal(init.rowCount, 8);
  assert.match(init.text, /2024-2025-1.*宏观经济学.*40.*未通过/);
  assert.match(init.text, /2024-2025-2.*宏观经济学.*81.*通过/);
  assert.equal(init.thBg, 'rgb(255, 255, 255)');

  // 2. 已通过学分表：4 行去重、分学期与类别汇总表
  await page.click('[data-grade-view-tab="passed"]');
  assert.equal(await page.locator('#gradePassedTable tbody tr').count(), 4);
  assert.equal(await page.locator('#gradeTermSummaryTable tfoot td').nth(1).textContent(), '12');
  assert.equal(await page.locator('#gradeCategorySummaryTable tfoot td').nth(1).textContent(), '12');

  // 3. 学生最好成绩表：明确标注「按历次成绩推算」，四格标红
  await page.click('[data-grade-view-tab="best"]');
  assert.match(await page.locator('.gv-source-banner').innerText(), /按历次成绩推算/);
  assert.match(await page.locator('.gv-source-banner').getAttribute('data-source'), /inferred-from-attempts/);
  const redInfo = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('#gradeBestTable .gv-fail-cell')];
    return { count: cells.length, bg: getComputedStyle(cells[0]).backgroundColor, color: getComputedStyle(cells[0]).color };
  });
  assert.deepEqual(redInfo, { count: 4, bg: 'rgb(255, 199, 206)', color: 'rgb(156, 0, 6)' });
  assert.equal(await page.locator('#gradeBestTable tr[data-course-status="已通过"] .gv-fail-cell').count(), 0);

  // 4. 二维已修学分：纯展示、无计划/已选或维度下拉切换、行列合计与已通过一致
  await page.click('[data-grade-view-tab="matrix"]');
  assert.equal(await page.locator('#gradeMatrixDimSelect, #gradeMatrixBasisSelect, select').count(), 0, '二维已修学分视图无任何切换下拉');
  assert.equal(await page.locator('#gradeMatrixTable').getAttribute('data-dim'), 'group');
  assert.equal(await page.locator('#gradeMatrixTable').getAttribute('data-basis'), 'earned');
  assert.equal(await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent(), '12');
  assert.match(await page.locator('#gradeMatrixTable thead').innerText(), /学期 ＼ 课程群/);
  assert.match(await page.locator('#gradeMatrixTable thead').innerText(), /未标注课程群/);
  assert.equal(await page.locator('#gradeMatrixTable tbody tr[data-matrix-term="2025-2026-1"]').count(), 0, '重修重复通过学期不单独成行');
  assert.equal(await page.locator('#gradeViewPanel table').count(), 1);

  // 5. 培养方案（含方案课程派生）与键盘切换
  await page.evaluate(program => {
    program.courses = [
      { name: '宏观经济学', credits: 3, term: '2024-2025-1' },
      { name: '线性代数', credits: 3, term: '2025-2026-1' },
    ];
    window.__gv.setData({ program });
  }, sampleProgram());
  await page.click('[data-grade-view-tab="program"]');
  assert.equal(await page.locator('#gradeProgramCategoryTable').count(), 1);
  assert.equal(await page.locator('#gradeProgramGroupTable').count(), 1);
  assert.equal(await page.locator('#gradeProgramCourseTable tbody tr[data-plan-status]').count(), 2, '方案课程表列出来源清单里的每门课');
  assert.match(await page.locator('#gradeProgramCourseTable').innerText(), /线性代数[\s\S]*待修/);

  // 6. 无方案明确缺项
  await page.evaluate(() => window.__gv.setData({ program: null }));
  assert.equal(await page.locator('.gv-missing[data-missing-program="true"]').count(), 1);
  assert.match(await page.locator('#gradeProgramSummaryTable').innerText(), /缺项（未关联培养方案）/);
  assert.doesNotMatch(await page.locator('.gv-panel').innerText(), /未关联培养方案[\s\S]*毕业计划总学分[\s\S]*0 学分/);
  await page.click('[data-grade-view-tab="matrix"]');
  assert.equal(await page.locator('#gradeViewPanel table').count(), 1);
  assert.equal(await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent(), '12');

  // 7. 键盘切换、重复 render 清理、多视口无页面横向溢出
  await page.locator('[data-grade-view-tab="matrix"]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => window.__gv.getView()), 'program', 'matrix 右侧相邻为培养方案');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => window.__gv.getView()), 'passed', '末页培养方案按 ArrowRight 循环到首项已通过学分表');

  await page.evaluate(({ attempts, program }) => {
    window.GradeViews.render(document.getElementById('host'), { attempts, program });
    window.GradeViews.render(document.getElementById('host'), { attempts, program });
  }, { attempts: sampleAttempts(), program: sampleProgram() });
  assert.equal(await page.locator('#host > .grade-views').count(), 1);
  assert.equal(await page.locator('#gradeHistoryTable').count(), 1);

  for (const [w, h] of [[980, 680], [1280, 860], [1920, 1080]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const key of ['passed', 'detail', 'best', 'matrix', 'program']) {
      await page.click(`[data-grade-view-tab="${key}"]`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `${w}x${h} ${key} 视图无页面级横向溢出（实测 ${overflow}）`);
    }
  }

  assert.deepEqual(errors, [], '零 pageerror、零控制台错误、零 CSP 违规');
});
