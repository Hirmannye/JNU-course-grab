'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');

const publicDir = path.resolve(__dirname, '../public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

function findEdge() {
  return [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean).find(p => fs.existsSync(p)) || null;
}

async function launchEdge(t) {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge'); return null; }
  return chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
}

async function startStubServer() {
  const state = {
    profiles: [],
    activeProfileId: '',
    selected: [],
    synced: [],
    presets: [],
    catalogs: [],
    creditSettings: {},
    byProfile: {},
    schoolTimetableCalls: [],
  };
  const sseClients = new Set();

  const buildState = () => {
    const active = state.profiles.find(p => p.profileId === state.activeProfileId) || null;
    return {
      settings: { dryRun: true, portal: 'standard', ...state.creditSettings },
      courses: [], completed: [],
      runtime: { running: true, login: 'ok' },
      selectedCourses: state.selected, syncedSelectionBatches: state.synced,
      activeProfileId: state.activeProfileId || null,
      profile: active ? { ...active, maskedAccountId: '***' } : null,
      profiles: state.profiles.map(p => ({ ...p, maskedAccountId: '***' })),
      catalogs: state.catalogs, presets: state.presets, appointment: null, logs: [],
    };
  };
  const broadcastState = () => {
    const frame = `event: state\ndata: ${JSON.stringify(buildState())}\n\n`;
    for (const res of sseClients) res.write(frame);
  };

  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'");
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;
    const sendJson = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    const readBody = () => new Promise(resolve => {
      let raw = '';
      req.on('data', c => { raw += c; });
      req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch (_) { resolve({}); } });
    });

    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': ok\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    if (p === '/api/state') return sendJson(200, buildState());
    if (p === '/api/presets/selection/current' && req.method === 'PUT') return sendJson(200, await readBody());
    if (p === '/api/catalogs' && req.method === 'GET') return sendJson(200, { items: state.catalogs });
    if (p === '/api/catalogs/context' && req.method === 'POST') {
      await readBody();
      return sendJson(200, { ok: true, context: { batches: [], campus: '2', campusName: '虚构校区', currentBatchCode: '' } });
    }
    if (p === '/api/profiles' && req.method === 'POST') {
      const body = await readBody();
      const profile = { profileId: body.profileId, displayName: body.displayName, accountId: String(body.accountId || ''), courses: [] };
      state.profiles.push(profile);
      state.activeProfileId = profile.profileId;
      broadcastState();
      return sendJson(200, { ok: true, profile, activeProfileId: state.activeProfileId, profiles: state.profiles });
    }
    if (p === '/api/school-timetable') {
      const body = req.method === 'POST' ? await readBody() : {};
      state.schoolTimetableCalls.push(body);
      return sendJson(200, { ok: true, source: 'empty', term: body.term || '', courses: [] });
    }
    if (p.startsWith('/api/')) {
      if (req.method === 'GET') return sendJson(200, { items: [], presets: state.presets, courses: [], completed: [] });
      return sendJson(200, {});
    }

    const rel = p === '/' ? '/index.html' : decodeURIComponent(p);
    const filePath = path.resolve(publicDir, '.' + rel);
    if (!filePath.startsWith(publicDir + path.sep) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404); res.end('not found'); return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(fs.readFileSync(filePath));
  });

  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(20000 + Math.floor(Math.random() * 20000), '127.0.0.1', resolve);
      });
      break;
    } catch (e) { if (!e || e.code !== 'EADDRINUSE') throw e; }
  }
  if (!server.listening) throw new Error('测试服务端口分配失败');
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    state,
    broadcastState,
    close: async () => {
      for (const r of sseClients) { try { r.end(); } catch (_) {} }
      sseClients.clear();
      if (server.closeAllConnections) server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

test('学业规划前端接管：真实 TJKC 联动、切目录不丢本期开课、刷新保留手选、逐群与三方文案、切档与学期范围', { timeout: 90_000 }, async t => {
  const stub = await startStubServer();
  let browser;
  try {
    const term = '2026-2027-2';
    const progressA = {
      currentTerm: term, selectionTerm: term, requiredCredits: 160, earnedCredits: 0, currentCredits: 0,
      nodes: [
        { id: 'b-req', name: '基础必修课', kind: '必修', requiredCredits: 4, earnedCredits: 0, currentCredits: 0, courses: [
          { courseNumber: '9201', courseName: '虚构本期必修甲', credits: 2 },
          { courseNumber: '9202', courseName: '虚构后续必修乙', credits: 2 },
        ] },
        { id: 'm-sel', name: '专业选修课', kind: '选修', requiredCredits: 4, earnedCredits: 0, currentCredits: 0, courses: [
          { courseNumber: '9101', courseName: '虚构推荐选修甲', credits: 2 },
        ] },
        { id: 'a-only', name: '甲方向必修组', kind: '必修', requiredCredits: 2, earnedCredits: 0, currentCredits: 0, courses: [
          { courseNumber: '9701', courseName: '虚构甲专属未修课', credits: 2 },
        ] },
      ],
    };
    const progressB = {
      currentTerm: term, selectionTerm: term, requiredCredits: 160, earnedCredits: 0, currentCredits: 0,
      nodes: [
        { id: 'b-req-b', name: '基础必修课', kind: '必修', requiredCredits: 2, earnedCredits: 0, currentCredits: 0, courses: [
          { courseNumber: '9601', courseName: '虚构乙专属课', credits: 2 },
        ] },
      ],
    };
    const profileA = 'prof-sim-a';
    const profileB = 'prof-sim-b';
    stub.state.byProfile = { [profileA]: progressA, [profileB]: progressB };
    stub.state.profiles.push(
      { profileId: profileA, displayName: '规划甲', accountId: '2024000001', courses: [] },
      { profileId: profileB, displayName: '规划乙', accountId: '2024100002', courses: [] },
    );
    stub.state.activeProfileId = profileA;
    stub.state.creditSettings = { creditTerm: term, termCreditLimit: 22, termCredits: 0 };
    stub.state.presets = [
      { presetId: 'p-one', name: '虚构首选计划一', term, batchCode: 'B-TJK', targets: [
        { courseNumber: '9201', courseName: '虚构本期必修甲', credits: 2, teachingClassId: 'TJK-9201-A', order: 1, batchCode: 'B-TJK', teachingClassType: 'TJKC' },
      ] },
      { presetId: 'p-two', name: '虚构首选计划二', term, batchCode: 'B-TJK', targets: [
        { courseNumber: '9101', courseName: '虚构推荐选修甲', credits: 2, teachingClassId: 'TJK-9101-A', order: 1, batchCode: 'B-TJK', teachingClassType: 'TJKC' },
      ] },
    ];
    const tjkRows = [
      { courseNumber: '9101', courseName: '虚构推荐选修甲', credit: 2, teachingClassId: 'TJK-9101-A', teachingClassType: 'TJKC', typeCode: 'TJKC', courseNatureName: '专业选修课', teacherName: '虚构教师甲', teachingPlace: '1-16周 星期一 第1节-第2节 虚构A101', batchCode: 'B-TJK', term, capacity: 50, capacityKnown: true, people: 3, peopleKnown: true, canSelect: true, hasTest: false, testClasses: [] },
      { courseNumber: '9201', courseName: '虚构本期必修甲', credit: 2, teachingClassId: 'TJK-9201-A', teachingClassType: 'TJKC', typeCode: 'TJKC', courseNatureName: '专业必修课', teacherName: '虚构教师乙', teachingPlace: '1-16周 星期二 第3节-第4节 虚构B202', batchCode: 'B-TJK', term, capacity: 40, capacityKnown: true, people: 5, peopleKnown: true, canSelect: true, hasTest: true, testClasses: [{ testTeachingClassId: 'EX-9201', name: '虚构实验甲班' }] },
    ];
    const qxRows = [
      { courseNumber: '9501', courseName: '虚构全校选修丙', credit: 2, teachingClassId: 'QX-9501-A', teachingClassType: 'QXKC', courseNatureName: '通识选修课', teacherName: '虚构教师丙', teachingPlace: '1-16周 星期五 第5节-第6节 虚构C303', batchCode: 'B-QX', term, canSelect: true },
    ];
    const tjk2Rows = [
      { courseNumber: '9101', courseName: '虚构推荐选修甲', credit: 2, teachingClassId: 'TJK2-9101', teachingClassType: 'TJKC', courseNatureName: '专业选修课', batchCode: 'B-TJK2', term, canSelect: true },
    ];
    const fullById = {
      'cat-tjk': { catalogId: 'cat-tjk', term, batchCode: 'B-TJK', batchName: '虚构推荐班批次', teachingClassType: 'TJKC', typeName: '推荐班课程', complete: true, fetchedAt: '2026-12-20T01:00:00.000Z', rows: tjkRows },
      'cat-qxk': { catalogId: 'cat-qxk', term, batchCode: 'B-QX', batchName: '虚构全校批次', teachingClassType: 'QXKC', typeName: '全校课程', complete: true, fetchedAt: '2026-12-20T02:00:00.000Z', rows: qxRows },
    };
    stub.state.catalogs = [
      { catalogId: 'cat-tjk', term, batchCode: 'B-TJK', batchName: '虚构推荐班批次', teachingClassType: 'TJKC', typeName: '推荐班课程', complete: true, fetchedAt: '2026-12-20T01:00:00.000Z' },
      { catalogId: 'cat-qxk', term, batchCode: 'B-QX', batchName: '虚构全校批次', teachingClassType: 'QXKC', typeName: '全校课程', complete: true, fetchedAt: '2026-12-20T02:00:00.000Z' },
    ];

    browser = await launchEdge(t);
    if (!browser) return;
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    page.setDefaultTimeout(10000);
    const jsErrors = [];
    page.on('pageerror', e => jsErrors.push(e.message));

    const apiCounts = { savedGet: 0, acadPost: 0, gradePost: 0, catalogGet: {} };
    await page.route('**/api/catalogs/*', async route => {
      const url = new URL(route.request().url());
      const id = decodeURIComponent(url.pathname.split('/').pop());
      if (route.request().method() === 'GET') {
        apiCounts.catalogGet[id] = (apiCounts.catalogGet[id] || 0) + 1;
        return route.fulfill({ json: { catalog: fullById[id] || null } });
      }
      return route.continue();
    });
    await page.route('**/api/academic-progress**', async route => {
      const req = route.request();
      if (req.method() === 'GET') {
        apiCounts.savedGet++;
        const pid = new URL(req.url()).searchParams.get('profileId');
        return route.fulfill({ json: { progress: stub.state.byProfile[pid] || null, savedAt: '2026-12-20T04:00:00.000Z' } });
      }
      const body = req.postDataJSON() || {};
      apiCounts.acadPost++;
      return route.fulfill({ json: { ok: true, progress: stub.state.byProfile[body.profileId] || null, savedAt: '2026-12-20T04:00:00.000Z' } });
    });
    await page.route('**/api/grade-history**', async route => {
      apiCounts.gradePost++;
      return route.fulfill({ json: { ok: true, source: 'local', attempts: [] } });
    });

    await page.goto(stub.base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId === 'prof-sim-a');
    await page.click('[aria-controls="creditsPage"]');
    await page.click('#academicProgressButton');
    await page.locator('#academicPanel:not([hidden])[data-state="ready"]').waitFor();
    await page.evaluate(() => window.jnuWorkbench.workspace.openPage('planningPage'));
    await page.waitForFunction(() => document.getElementById('academicCatalog')?.value === 'cat-tjk' && document.getElementById('creditPlan')?.innerText.includes('虚构推荐选修甲'));
    await page.waitForFunction(() => document.querySelector('#planningGroups [role="status"]')?.textContent.includes('快照'));

    const rowInfo = name => page.evaluate(n => {
      const tr = [...document.querySelectorAll('#creditPlan tbody tr')].find(r => r.cells[0]?.textContent === n);
      if (!tr) return null;
      return { cells: [...tr.cells].map(c => c.textContent), offered: tr.dataset.offered, status: tr.dataset.status, title: tr.title };
    }, name);

    assert.deepEqual(await page.locator('#creditPlan th').allTextContents(), ['课程名称', '学分', '计划学期', '课程类别', '课程组', '修读状态']);
    assert.match(await page.innerText('#planSourceStatus'), /本期 TJKC 开课 2 门/);
    assert.equal(await page.inputValue('#academicPreset'), '', '两个同学期预设时不强选单一预设');
    assert.equal(apiCounts.catalogGet['cat-tjk'], 1, '选中 TJKC 目录与自动 TJKC 开课源共用一次快照请求');
    const el9101 = await rowInfo('虚构推荐选修甲');
    assert.equal(el9101.offered, '1', '本期 TJKC 推荐班带 offered=1');
    assert.equal(el9101.cells[1], '2', '目录行 credit 字段进入学分列');
    assert.equal(el9101.cells[2], term, '本期推荐班计划学期为选课学期');
    assert.equal(el9101.cells[3], '专业选修课', '课程群列填真实课程群');
    const el9201 = await rowInfo('虚构本期必修甲');
    assert.equal(el9201.offered, '1');
    assert.equal(el9201.status, '待修必修');
    const el9202 = await rowInfo('虚构后续必修乙');
    assert.equal(el9202.offered, '0', '本期未开的必修不标本期开课');
    assert.equal(el9202.cells[2], '待定', '无计划学期来源时显示待定不瞎猜');

    // 1) 切换目录为「仅看培养方案」与非 TJKC 目录，均不丢本期 TJKC 开课推荐
    await page.selectOption('#academicCatalog', '');
    assert.equal(await page.inputValue('#academicCatalog'), '');
    assert.equal((await rowInfo('虚构推荐选修甲')).offered, '1', '仅看培养方案仍保留本期 TJKC 开课信息');
    assert.equal((await rowInfo('虚构推荐选修甲')).cells[2], term);

    await page.selectOption('#academicCatalog', 'cat-qxk');
    await page.waitForFunction(() => document.querySelector('#planningGroups [role="status"]')?.textContent.includes('快照') && document.getElementById('academicCatalog')?.value === 'cat-qxk');
    assert.equal((await rowInfo('虚构推荐选修甲')).offered, '1', '切到非 TJKC 候选目录仍保留本期 TJKC 开课信息');

    // 2) #2089 逐群必修候选文案：方案池与本期已开班次分开说清
    await page.selectOption('#academicCatalog', 'cat-tjk');
    await page.waitForFunction(() => document.getElementById('academicCatalog')?.value === 'cat-tjk' && document.querySelector('#planningGroups [role="status"]')?.textContent.includes('快照'));
    assert.equal(apiCounts.catalogGet['cat-tjk'], 1, '切回已读目录使用缓存不重复拉快照');
    await page.locator('#planningGroups .ap-scroll button').filter({ hasText: '基础必修课' }).first().click();
    let detailText = await page.innerText('.ap-detail');
    assert.match(detailText, /方案剩余必修候选 4 分（方案池合计，含非本期开课）：刚好补齐/);
    assert.match(detailText, /本期所选目录已开必修候选 2 分（仅计当前目录已开班次）：仍差 2 分/);
    assert.ok(!detailText.includes('选课学期剩余必修候选'), '不再把方案池叫作选课学期剩余必修候选');

    await page.selectOption('#academicCatalog', '');
    detailText = await page.innerText('.ap-detail');
    assert.match(detailText, /方案剩余必修候选 4 分/);
    assert.ok(!detailText.includes('本期所选目录已开必修候选'), '未选目录时不显示本期目录已开对照行');

    // 3) 手选「仅看培养方案」+ 预设 + 筛选 + 选中行，在后台目录刷新（含新 TJKC 推荐目录出现）后全部保留且不重建面板
    await page.selectOption('#academicPreset', 'p-one');
    await page.selectOption('#academicFilter', '缺口');
    await page.locator('#planningGroups .ap-scroll button').filter({ hasText: '基础必修课' }).first().click();
    await page.evaluate(() => {
      window.__catRef = document.getElementById('academicCatalog');
      window.__presetRef = document.getElementById('academicPreset');
    });
    const catTjk2Full = { catalogId: 'cat-tjk2', term, batchCode: 'B-TJK2', batchName: '虚构新推荐批次', teachingClassType: 'TJKC', typeName: '推荐班课程', complete: true, fetchedAt: '2026-12-22T01:00:00.000Z', rows: tjk2Rows };
    fullById['cat-tjk2'] = catTjk2Full;
    stub.state.catalogs.push({ catalogId: 'cat-tjk2', term, batchCode: 'B-TJK2', batchName: '虚构新推荐批次', teachingClassType: 'TJKC', typeName: '推荐班课程', complete: true, fetchedAt: '2026-12-22T01:00:00.000Z' });
    stub.state.catalogs[0].fetchedAt = '2026-12-22T00:30:00.000Z';
    stub.broadcastState();
    await page.waitForTimeout(400);
    assert.equal(await page.inputValue('#academicCatalog'), '', '后台出现更新 TJKC 目录后手选「仅看培养方案」不被重置');
    assert.equal(await page.inputValue('#academicPreset'), 'p-one', '手选预设保持');
    assert.equal(await page.inputValue('#academicFilter'), '缺口', '筛选条件保持');
    assert.equal(await page.evaluate(() => window.__catRef === document.getElementById('academicCatalog')), true, '目录刷新原地更新选项，不销毁重建 #academicCatalog');
    assert.equal(await page.evaluate(() => window.__presetRef === document.getElementById('academicPreset')), true);
    const pressed = await page.locator('#planningGroups .ap-scroll button[aria-pressed="true"]').innerText();
    assert.match(pressed, /基础必修课/, '当前选中课程群保持');

    await page.selectOption('#academicPreset', '');
    stub.broadcastState();
    await page.waitForTimeout(250);
    assert.equal(await page.inputValue('#academicPreset'), '', '手选空预设不被后台 state 广播重置');

    await page.evaluate(() => {
      const w = window.jnuWorkbench;
      w._threeWayProgress = { ...w._threeWayProgress, progress: { ...w._threeWayProgress.progress } };
      w.renderAcademicViews();
    });
    assert.equal(await page.inputValue('#academicCatalog'), '', '面板重建后仍保留手选「仅看培养方案」');

    const beforeCalls = { ...apiCounts, catalogGet: { ...apiCounts.catalogGet } };
    await page.evaluate(() => { for (let i = 0; i < 5; i++) window.jnuWorkbench.renderWorkspace(); });
    await page.waitForTimeout(300);
    assert.deepEqual(apiCounts, beforeCalls, '重复 renderWorkspace 不新增学业/成绩/目录读取请求');

    // 4) 三方核算栏已删除，内部纯规则仍在成绩未读时不按 0 欠修；历史五表未读成绩不以 0 冒充
    await page.click('[aria-controls="creditsPage"]');
    assert.equal(await page.locator('#threeWayBlock, #threeWayStatus, #threeWayResult').count(), 0, '三方核算栏已整体移除');
    assert.doesNotMatch(await page.innerText('#creditsPage'), /三方核算/);
    assert.match(await page.innerText('#gradeHistoryTable'), /尚未载入历次成绩/);
    await page.click('[data-grade-view-tab="passed"]');
    assert.equal(await page.locator('#academicHistory [data-attempts-missing]').count(), 1);
    assert.match(await page.innerText('#gradePassedTable'), /尚未载入历次成绩/);
    assert.equal(await page.locator('#academicHistory .gv-summary-grid, #gradeTermSummaryTable, #gradeGroupSummaryTable, #gradeCategorySummaryTable').count(), 0, '已通过学分三张汇总表已移除');
    await page.click('[data-grade-view-tab="matrix"]');
    assert.match(await page.innerText('#gradeMatrixTable'), /尚未载入历次成绩/);

    const twPure = await page.evaluate(() => {
      const result = window.ThreeWayReconcile.reconcileFromSources({
        attempts: [],
        record: { ok: false, error: '虚构成绩接口超时', attempts: [] },
        progress: { earnedCredits: 95.5, requiredCredits: 160 },
        program: { programId: 'SIM-PLAN', totalCredits: 160, requirements: [{ id: 'r1', name: '基础必修课', minCredits: 4, match: { group: ['基础必修课'] } }] },
      });
      return {
        recordKnown: result.recordKnown, schoolEarned: result.totals?.schoolEarned, schoolVsRecord: result.totals?.schoolVsRecord,
        codes: (result.items || []).map(i => i.code),
      };
    });
    assert.equal(twPure.recordKnown, false);
    assert.ok(twPure.codes.includes('grade_record_missing'));
    assert.ok(!twPure.codes.includes('missing_required'), '成绩未读时不报 missing_required 欠修');
    assert.equal(twPure.schoolEarned, 95.5, '学校学业已修仍照常保留');
    assert.equal(twPure.schoolVsRecord ?? null, null, '成绩未知时不输出学校−明细假差额');

    // 4b) 第六表 picked 契约视图渲染：保留需重修行并显示「需重修 · 已列首选」，status 枚举不膨胀
    const pickedView = await page.evaluate(() => {
      const Rules = window.CourseRules;
      const orig = Rules.futureCourses;
      try {
        Rules.futureCourses = () => [
          { courseKey: '["9201","虚构本期必修甲"]', courseName: '虚构本期必修甲', courseNumber: '9201', credits: 2, planTerm: '2026-2027-2', group: '基础必修课', status: '需重修', picked: true, offered: true },
        ];
        window.jnuWorkbench.showAcademicTables({ nodes: [], attempts: [], program: { courses: [] } }, { picked: [], rows: [] }, []);
        const tr = document.querySelector('#creditPlan tbody tr');
        return { text: tr.textContent, cells: [...tr.cells].map(c => c.textContent), status: tr.dataset.status, picked: tr.dataset.picked, heads: [...document.querySelectorAll('#creditPlan th')].map(th => th.textContent) };
      } finally {
        Rules.futureCourses = orig;
        window.jnuWorkbench.renderAcademicViews();
      }
    });
    assert.deepEqual(pickedView.heads, ['课程名称', '学分', '计划学期', '课程类别', '课程组', '修读状态']);
    assert.equal(pickedView.cells[5], '需重修 · 已列首选');
    assert.equal(pickedView.status, '需重修');
    assert.equal(pickedView.picked, '1');

    // 5) 切档隔离规划手选状态与课程数据；学期菜单按学号前 4 位裁剪
    await stubPost(stub.base, '/api/profiles', { profileId: profileB, displayName: '规划乙', accountId: '2024100002' });
    await page.evaluate(() => window.jnuWorkbench.workspace.openPage('planningPage'));
    await page.waitForFunction(() => document.getElementById('creditPlan')?.innerText.includes('虚构乙专属课'));
    await page.waitForFunction(() => document.getElementById('academicCatalog')?.value === 'cat-tjk2');
    assert.equal(await page.inputValue('#academicCatalog'), 'cat-tjk2', '乙档案默认自动联动最新完整 TJKC 目录，不继承甲的手选空目录');
    assert.equal(await page.inputValue('#academicFilter'), '', '乙档案筛选重置为默认全部分类');
    const bPlanText = await page.innerText('#creditPlan');
    assert.ok(bPlanText.includes('虚构乙专属课') && !bPlanText.includes('虚构甲专属未修课'), '乙第六表含乙学业池课程，且不含甲私有学业池专属课程');
    assert.equal(await page.inputValue('#academicPreset'), '', '乙档案不继承甲手选的预设首选');
    assert.equal(await page.evaluate(() => window.jnuWorkbench._planningUi.profileId), profileB);

    await page.evaluate(() => window.jnuWorkbench.workspace.openPage('timetablePage'));
    await page.locator('#timetablePage:not([hidden])').waitFor();
    assert.equal(await page.locator('#timetableTerm, #readSchoolTimetable, #timetablePage input[value="past"], #timetablePage .schedule-filters').count(), 0, '课表页已移除读取课表、历史学期下拉与过往学期勾选');
    assert.equal(await page.locator('#timetablePage .schedule-head label').count(), 1, '标题行只保留只看首选');
    assert.deepEqual(stub.state.schoolTimetableCalls, [], '进入课表页不请求教务课表接口');

    // 6) 面板反复重建与双页往返后 DOM 规模稳定、无重复 ID 根节点堆积
    await page.evaluate(() => window.jnuWorkbench.workspace.openPage('planningPage'));
    await page.waitForFunction(() => !!document.getElementById('academicCatalog'));
    const domBefore = await page.evaluate(() => document.querySelectorAll('*').length);
    for (let round = 0; round < 80; round++) {
      await page.evaluate(() => {
        const w = window.jnuWorkbench;
        w.renderAcademicViews();
        w.workspace.openPage('creditsPage');
        w.workspace.openPage('planningPage');
      });
    }
    const domState = await page.evaluate(() => {
      const ids = [...document.querySelectorAll('[id]')].map(n => n.id);
      return {
        total: document.querySelectorAll('*').length,
        duplicateIds: ids.length - new Set(ids).size,
        gradeViewsRoots: document.querySelectorAll('#academicHistory .grade-views').length,
        presetSelects: document.querySelectorAll('#planningGroups #academicPreset').length,
        catalogSelects: document.querySelectorAll('#planningGroups #academicCatalog').length,
      };
    });
    assert.equal(domState.duplicateIds, 0);
    assert.equal(domState.gradeViewsRoots, 1);
    assert.equal(domState.presetSelects, 1);
    assert.equal(domState.catalogSelects, 1);
    assert.equal(domState.total, domBefore, '80 轮重建与切页后 DOM 节点总数不增长');

    assert.deepEqual(jsErrors, []);
  } finally {
    await browser?.close().catch(() => {});
    await stub.close();
  }
});

async function stubPost(base, pathname, body) {
  const res = await fetch(base + pathname, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(res.status, 200);
  return res.json();
}

test('学业规划规则联测：已落地契约端到端（picked 首选保留、alreadySelected 单次抵扣、已选/缓考/补考与历史承接）', { timeout: 90_000 }, async t => {
  const stub = await startStubServer();
  let browser;
  try {
    const term = '2026-2027-2';
    const cur = '2026-2027-1';
    const profileId = 'prof-sim-joint';
    const progress = {
      currentTerm: cur, selectionTerm: term, requiredCredits: 160, earnedCredits: 12, currentCredits: 0,
      nodes: [
        { id: 'n-req', name: '基础必修课', kind: '必修', requiredCredits: 10, earnedCredits: 0, currentCredits: 0, courses: [
          { courseNumber: 'R1', courseName: '虚构重修课甲', credits: 2, status: '需重修' },
          { courseNumber: 'R2', courseName: '虚构普通必修乙', credits: 2 },
          { courseNumber: 'R3', courseName: '虚构补考已过必修', credits: 2 },
          { courseNumber: 'R4', courseName: '虚构缓考待考必修', credits: 2 },
          { courseNumber: 'R5', courseName: '虚构无分未过必修', credits: 2 },
          { courseNumber: 'R6', courseName: '虚构学校未通过必修', credits: 2, status: '未通过' },
          { courseNumber: 'Z1', courseName: '虚构先后次序必修', credits: 2 },
        ] },
        { id: 'n-exact', name: '专业必修冲刺组', kind: '必修', requiredCredits: 2, earnedCredits: 0, currentCredits: 0, courses: [
          { courseNumber: 'Q2', courseName: '虚构恰好补齐必修', credits: 2 },
        ] },
        { id: 'n-sel-done', name: '通识选修课', kind: '选修', requiredCredits: 8, earnedCredits: 8, currentCredits: 0, courses: [
          { courseNumber: 'E1', courseName: '虚构达标组曾挂选修', credits: 2, category: '通识选修课' },
        ] },
        { id: 'n-sel', name: '专业选修课', kind: '选修', requiredCredits: 8, earnedCredits: 4, currentCredits: 0, courses: [
          { courseNumber: 'A1', courseName: '虚构目录已选首选甲', credits: 2 },
          { courseNumber: 'A2', courseName: '虚构目录已选候选乙', credits: 2 },
          { courseNumber: 'S9', courseName: '虚构目录明确已选丙', credits: 2 },
        ] },
      ],
    };
    const attempts = [
      { courseCode: 'R3', courseName: '虚构补考已过必修', credits: 2, term: '2025-2026-2', passed: false, score: '42', category: '专业必修课', group: '基础必修课' },
      { courseCode: 'R3', courseName: '虚构补考已过必修', credits: 2, term: '2026-2027-1', passed: true, score: '78', category: '专业必修课', group: '基础必修课' },
      { courseCode: 'R4', courseName: '虚构缓考待考必修', credits: 2, term: term, passed: null, score: '缓考', category: '专业必修课', group: '基础必修课' },
      { courseCode: 'E1', courseName: '虚构达标组曾挂选修', credits: 2, term: '2025-2026-1', passed: false, score: '40', category: '通识选修课', group: '通识选修课' },
      { courseCode: 'R5', courseName: '虚构无分未过必修', credits: 2, term: term, passed: false, score: '', gpa: '' },
      { courseCode: 'X9', courseName: '虚构池外失败必修', credits: 2, term: '2025-2026-2', passed: false, score: '35', category: '专业必修课', group: '基础必修课' },
      { courseCode: 'Z1', courseName: '虚构先后次序必修', credits: 2, term: '2026-2027-1', passed: true, score: '80' },
      { courseCode: 'Z1', courseName: '虚构先后次序必修', credits: 2, term: '2025-2026-2', passed: false, score: '35' },
      { courseCode: 'U9', courseName: '虚构池外缺性质未过', credits: 2, term: '2025-2026-2', passed: false, score: '' },
    ];
    stub.state.profiles.push({ profileId, displayName: '联测档案', accountId: '2024100099', courses: [] });
    stub.state.activeProfileId = profileId;
    stub.state.creditSettings = { creditTerm: term, termCreditLimit: 22, termCredits: 0 };
    stub.state.presets = [
      { presetId: 'p-main', name: '虚构主预设', term, batchCode: 'B-TJK', targets: [
        { courseNumber: 'R1', courseName: '虚构重修课甲', credits: 2, teachingClassId: 'TC-R1', order: 1, batchCode: 'B-TJK', teachingClassType: 'TJKC' },
        { courseNumber: 'R2', courseName: '虚构普通必修乙', credits: 2, teachingClassId: 'TC-R2', order: 2, batchCode: 'B-TJK', teachingClassType: 'TJKC' },
        { courseNumber: 'A1', courseName: '虚构目录已选首选甲', credits: 2, teachingClassId: 'TC-A1', order: 3, batchCode: 'B-TJK', teachingClassType: 'TJKC', alreadySelected: true },
        { courseNumber: 'Q2', courseName: '虚构恰好补齐必修', credits: 2, teachingClassId: 'TC-Q2', order: 4, batchCode: 'B-TJK', teachingClassType: 'TJKC' },
      ] },
    ];
    const tjkRows = [
      { courseNumber: 'A1', courseName: '虚构目录已选首选甲', credit: 2, teachingClassId: 'TC-A1', teachingClassType: 'TJKC', courseNatureName: '专业选修课', teacherName: '虚构教师一', batchCode: 'B-TJK', term, canSelect: true, alreadySelected: true, selected: false },
      { courseNumber: 'A2', courseName: '虚构目录已选候选乙', credit: 2, teachingClassId: 'TC-A2', teachingClassType: 'TJKC', courseNatureName: '专业选修课', teacherName: '虚构教师二', batchCode: 'B-TJK', term, canSelect: true, alreadySelected: true, selected: false },
      { courseNumber: 'S9', courseName: '虚构目录明确已选丙', credit: 2, teachingClassId: 'TC-S9', teachingClassType: 'TJKC', courseNatureName: '专业选修课', teacherName: '虚构教师三', batchCode: 'B-TJK', term, canSelect: true, selected: true },
    ];
    stub.state.catalogs = [
      { catalogId: 'cat-tjk', term, batchCode: 'B-TJK', batchName: '虚构推荐批次', teachingClassType: 'TJKC', typeName: '推荐班课程', complete: true, fetchedAt: '2026-12-24T01:00:00.000Z' },
    ];
    stub.state.saved = { progress, savedAt: '2026-12-24T00:00:00.000Z' };

    browser = await launchEdge(t);
    if (!browser) return;
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    page.setDefaultTimeout(10000);
    const jsErrors = [];
    page.on('pageerror', e => jsErrors.push(e.message));
    await page.route('**/api/catalogs/cat-tjk', route => route.fulfill({ json: { catalog: stub.state.catalogs[0] ? { ...stub.state.catalogs[0], rows: tjkRows } : null } }));
    await page.route('**/api/academic-progress**', route => route.fulfill({ json: { ok: true, progress, savedAt: '2026-12-24T00:00:00.000Z' } }));
    await page.route('**/api/grade-history**', route => route.fulfill({ json: { ok: true, source: 'local', attempts, savedAt: '2026-12-24T00:00:00.000Z' } }));

    await page.goto(stub.base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId);
    await page.click('[aria-controls="creditsPage"]');
    await page.click('#academicProgressButton');
    await page.locator('#academicPanel:not([hidden])[data-state="ready"]').waitFor();
    await page.evaluate(() => window.jnuWorkbench.workspace.openPage('planningPage'));
    await page.waitForFunction(() => document.getElementById('academicCatalog')?.value === 'cat-tjk' && document.querySelectorAll('#creditPlan tbody tr').length > 0 && document.querySelector('#planningGroups [role="status"]')?.textContent.includes('快照'));

    const rowInfo = name => page.evaluate(n => {
      const tr = [...document.querySelectorAll('#creditPlan tbody tr')].find(r => r.cells[0]?.textContent === n);
      if (!tr) return null;
      return { statusText: tr.cells[5].textContent, status: tr.dataset.status, picked: tr.dataset.picked, offered: tr.dataset.offered, unlinked: tr.dataset.unlinked, title: tr.title };
    }, name);

    assert.equal(await page.inputValue('#academicPreset'), 'p-main');
    assert.match(await page.innerText('.ap-plan-info'), /预选首选 4 门 · 8 分/);
    const selRow = page.locator('#planningGroups .ap-scroll tbody tr').filter({ hasText: '专业选修课' }).first();
    assert.deepEqual((await selRow.locator('td').allTextContents()).slice(1), ['8', '4', '0', '2', '2'], 'A1 首选只抵扣 2 分一次（要求8-已修4-首选2=剩2）');
    await selRow.locator('button').click();
    const selDetail = await page.innerText('.ap-detail');
    assert.ok(!/在读已选 ·[^\n]*目录已选首选甲/.test(selDetail), '目录 alreadySelected 首选不混作学校在读已选');

    const r1Picked = await rowInfo('虚构重修课甲');
    assert.equal(r1Picked.statusText, '需重修 · 已列首选');
    assert.equal(r1Picked.status, '需重修');
    assert.equal(r1Picked.picked, '1');
    const r2Picked = await rowInfo('虚构普通必修乙');
    assert.equal(r2Picked.statusText, '待修必修 · 已列首选');
    assert.equal(r2Picked.picked, '1');

    const a2 = await rowInfo('虚构目录已选候选乙');
    assert.ok(a2, '纯 alreadySelected 候选行保留在第六表');
    assert.equal(a2.status, '推荐选修');
    assert.equal(a2.offered, '1');
    assert.match(a2.title, /目录本期已选/);
    assert.equal(await rowInfo('虚构目录已选首选甲'), null, '已进首选抵扣的推荐选修不重复列第六表');
    assert.equal(await rowInfo('虚构目录明确已选丙'), null, 'selected=true 目录已选课不在第六表重复出现');

    assert.equal(await rowInfo('虚构补考已过必修'), null, '先 42 分后 78 分已通过课程不进第六表');
    const r4 = await rowInfo('虚构缓考待考必修');
    assert.equal(r4?.status, '待核对', '缓考在第六表列待核对而非需重修');
    assert.equal(await rowInfo('虚构达标组曾挂选修'), null, '选修已达标时纯失败记录留在历史，不强列第六表');
    assert.equal(await rowInfo('虚构先后次序必修'), null, '先收到新通过、后收到更早失败记录不误列重修');

    // 4b. P1-1 / P1-2：无分 passed=false、学校「未通过」状态、池外失败课按归属显示；remaining=0 首选补齐仍保留行
    assert.equal((await rowInfo('虚构无分未过必修'))?.status, '需重修', '无数字分数 passed:false 必修判需重修而非待修必修');
    assert.equal((await rowInfo('虚构学校未通过必修'))?.status, '需重修', '学校状态「未通过」判需重修');
    const x9 = await rowInfo('虚构池外失败必修');
    assert.equal(x9?.status, '需重修', '池外有必修类别证据失败课判需重修');
    assert.equal(x9?.unlinked, '1');
    assert.match(x9?.title || '', /方案归属待核对/);
    const u9 = await rowInfo('虚构池外缺性质未过');
    assert.equal(u9?.status, '待核对', '池外缺课程性质证据列待核对');
    assert.equal(u9?.unlinked, '1');
    assert.match(u9?.title || '', /方案归属待核对/);
    const q2 = await rowInfo('虚构恰好补齐必修');
    assert.equal(q2?.status, '待修必修', '必修缺口 2 首选 2 remaining=0 仍保留行');
    assert.equal(q2?.statusText, '待修必修 · 已列首选');
    assert.equal(q2?.picked, '1');
    await page.locator('#planningGroups .ap-scroll button').filter({ hasText: '基础必修课' }).first().click();
    assert.match(await page.innerText('.ap-detail'), /需重修 · \d+ 门[\s\S]*虚构学校未通过必修/, '逐群需重修列表包含学校标「未通过」课程');

    await page.selectOption('#academicPreset', '');
    assert.match(await page.innerText('.ap-plan-info'), /预选首选 0 门/);
    const r1Plain = await rowInfo('虚构重修课甲');
    assert.equal(r1Plain.statusText, '需重修');
    assert.equal(r1Plain.picked, '0');

    await page.click('[aria-controls="creditsPage"]');
    await page.click('[data-grade-view-tab="best"]');
    const bestText = await page.innerText('#gradeBestTable');
    assert.match(bestText, /虚构达标组曾挂选修/);
    assert.match(bestText, /虚构池外失败必修[\s\S]*待重修/);
    const bestR4Status = await page.evaluate(() => {
      const tr = [...document.querySelectorAll('#gradeBestTable tbody tr')].find(r => r.cells[0]?.textContent === '虚构缓考待考必修');
      return tr ? tr.dataset.courseStatus : null;
    });
    assert.equal(bestR4Status, '待核对', '历史最好成绩表缓考不判待重修');
    const bestR3 = await page.evaluate(() => {
      const tr = [...document.querySelectorAll('#gradeBestTable tbody tr')].find(r => r.cells[0]?.textContent === '虚构补考已过必修');
      return tr ? tr.dataset.courseStatus : null;
    });
    assert.equal(bestR3, '已通过', '历史最好成绩表补考后取已通过');
    const bestZ1 = await page.evaluate(() => {
      const tr = [...document.querySelectorAll('#gradeBestTable tbody tr')].find(r => r.cells[0]?.textContent === '虚构先后次序必修');
      return tr ? tr.dataset.courseStatus : null;
    });
    assert.equal(bestZ1, '已通过', '历史最好成绩表对先新通过后旧失败也取已通过');

    assert.deepEqual(jsErrors, []);
  } finally {
    await browser?.close().catch(() => {});
    await stub.close();
  }
});


test('#2140/#2160 学业情况三按钮五表、二维三行与无历史群、四表筛选、规划右栏已修与目录当期学分端到端', { timeout: 90_000 }, async t => {
  const stub = await startStubServer();
  let browser;
  try {
    const pid = 'prof-credit-ui';
    const selTerm = '2026-2027-2';
    const progress = {
      currentTerm: '2026-2027-1', selectionTerm: selTerm, requiredCredits: 160, earnedCredits: 13.4, currentCredits: 0,
      calculatedAt: '2026-12-30 10:00:00',
      nodes: [
        { id: 'g-jc', parentId: '-1', name: '基础必修课', kind: '必修', requiredCredits: 45, earnedCredits: 4, currentCredits: 0, courses: [
          { courseNumber: 'M101', courseName: '虚构高数甲', credits: 4, status: '已通过' },
          { courseNumber: 'M102', courseName: '虚构高数乙', credits: 4, status: '需重修' },
        ] },
        { id: 'g-zyx', parentId: '-1', name: '专业选修课', kind: '选修', requiredCredits: 18, earnedCredits: 0, currentCredits: 0, courses: [
          { courseNumber: 'P201', courseName: '虚构专选未过课', credits: 2.5, status: '需重修' },
        ] },
        { id: 'g-zyb', parentId: '-1', name: '专业必修课', kind: '必修', requiredCredits: 30, earnedCredits: 0, currentCredits: 0, courses: [] },
        { id: 'g-kg', parentId: '-1', name: '财会管理知识群', kind: '知识群', dimension: 'knowledge', requiredCredits: 12, earnedCredits: 0, currentCredits: 0, courses: [] },
      ],
    };
    const attempts = [
      { term: '2024-2025-1', courseNumber: 'M101', courseCode: 'M101', courseName: '虚构高数甲', credits: 4, score: '88', passed: true, group: '基础必修课', category: '基础必修课' },
      { term: '2024-2025-2', courseNumber: 'M102', courseCode: 'M102', courseName: '虚构高数乙', credits: 4, score: '52', passed: false, group: '基础必修课', category: '基础必修课' },
      { term: '2024-2025-2', courseNumber: 'E201', courseCode: 'E201', courseName: '虚构英语乙', credits: 2, score: '79', passed: true, group: '通识教育必修课', category: '通识教育必修课' },
      { term: '2025-2026-1', courseNumber: 'P201', courseCode: 'P201', courseName: '虚构专选未过课', credits: 2.5, score: '48', passed: false, group: '专业选修课', category: '专业选修课' },
      { term: '2024-2025-1', courseNumber: 'X901', courseCode: 'X901', courseName: '虚构跨专业高数', credits: 2, score: '90', passed: true, group: '基础必修课', category: '基础必修课' },
      { term: '2026-2027-3', courseNumber: 'S301', courseCode: 'S301', courseName: '虚构暑期选修', credits: 3.4, score: '75', passed: true, group: '专业选修课', category: '专业选修课' },
    ];
    stub.state.profiles.push({ profileId: pid, displayName: '虚构学分整合档案', accountId: '202412340001', courses: [] });
    stub.state.activeProfileId = pid;
    stub.state.creditSettings = { creditTerm: '', termCredits: null, termCreditLimit: null, termCreditLimits: [{ term: '2024-2025-1', termCreditLimit: 25 }] };

    const settingsPatches = [];
    const termCreditCalls = [];
    const gradeBodies = [];
    let termCreditResponder = () => ({ ok: true, creditTerm: selTerm, termCredits: 6, termCreditLimit: 22, limits: [22, 0] });
    const settingsState = () => ({ dryRun: true, portal: 'standard', ...stub.state.creditSettings });
    const fullState = () => ({
      settings: settingsState(), courses: [], completed: [],
      runtime: { running: false, login: 'ok' },
      selectedCourses: [], syncedSelectionBatches: [],
      activeProfileId: pid,
      profile: { profileId: pid, displayName: '虚构学分整合档案', accountId: '202412340001', maskedAccountId: '***', courses: [] },
      profiles: [{ profileId: pid, displayName: '虚构学分整合档案', accountId: '202412340001', maskedAccountId: '***', courses: [] }],
      catalogs: [], presets: [], appointment: null, logs: [],
    });

    browser = await launchEdge(t);
    if (!browser) return;
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => {
      if (m.type() === 'error' || /Content Security Policy|Refused to apply inline/i.test(m.text())) errors.push('console: ' + m.text());
    });

    await page.route('**/api/academic-progress**', route => {
      if (route.request().method() === 'GET') {
        return route.fulfill({ json: { progress, savedAt: '2026-12-30T02:00:00.000Z' } });
      }
      return route.fulfill({ json: { ok: true, source: 'school', progress, savedAt: '2026-12-30T02:00:00.000Z' } });
    });
    await page.route('**/api/grade-history', route => {
      const body = route.request().postDataJSON() || {};
      gradeBodies.push(body);
      return route.fulfill({ json: { ok: true, source: body.preferSaved ? 'local' : 'school', attempts, savedAt: '2026-12-30T02:00:00.000Z' } });
    });
    await page.route('**/api/term-credits', async route => {
      termCreditCalls.push(route.request().postDataJSON() || {});
      return route.fulfill({ json: termCreditResponder() });
    });
    await page.route('**/api/settings', async route => {
      const body = route.request().postDataJSON() || {};
      settingsPatches.push(body);
      Object.assign(stub.state.creditSettings, body);
      return route.fulfill({ json: fullState() });
    });

    await page.goto(stub.base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId === 'prof-credit-ui');
    await page.click('#workspaceNav [aria-controls="creditsPage"]');

    assert.deepEqual(await page.locator('#creditsPage .academic-query-block button').allTextContents(), [
      '查询学业情况', '查询历次成绩', '导入教务系统成绩xlsx',
    ]);
    assert.equal(await page.locator('#creditsPage #threeWayBlock, #creditsPage #auditPreview, #creditsPage #openCreditsButton').count(), 0);
    await page.waitForFunction(() => document.getElementById('academicBriefStatus')?.textContent.includes('本机已载入'));
    await page.waitForFunction(() => document.getElementById('academicBriefStatus')?.textContent.includes('本地存档 6 条'));

    // 二维表：含零已修但有要求的「专业必修课」列，不含知识群列；三行数值与总计闭合；分学期整数上限各期单算且只展示不 PATCH
    await page.click('[data-grade-view-tab="matrix"]');
    const heads = await page.locator('#gradeMatrixTable thead th').allTextContents();
    assert.ok(heads.includes('专业必修课'), '二维表含零已通过但有要求的专业必修课列');
    assert.ok(heads.includes('专业选修课'));
    assert.ok(!heads.some(h => h.includes('财会管理知识群')), '二维表不混入知识群列');
    const jcIdx = heads.indexOf('基础必修课');
    const zyxIdx = heads.indexOf('专业选修课');
    const zybIdx = heads.indexOf('专业必修课');
    const rowCells = async kind => (await page.locator(`#gradeMatrixTable tfoot tr[data-matrix-summary="${kind}"]`).locator('td').allTextContents());
    const selRow = await rowCells('selected'), reqRow = await rowCells('required'), passRow = await rowCells('passed');
    assert.equal(reqRow[jcIdx - 1], '45');
    assert.equal(selRow[jcIdx - 1], '10', '基础必修已选含未过高数乙 4 分与方案外跨专业高数 2 分');
    assert.equal(passRow[jcIdx - 1], '6', '基础必修已修含方案外跨专业高数 2 分');
    assert.equal(reqRow[zyxIdx - 1], '18');
    assert.equal(selRow[zyxIdx - 1], '5.9', '专业选修已选含未过 P201 2.5 与暑期 3.4，明细保留小数');
    assert.equal(passRow[zyxIdx - 1], '3.4');
    assert.equal(reqRow[zybIdx - 1], '30', '零已修要求群显示要求学分');
    assert.equal(passRow[zybIdx - 1], '0');
    assert.equal(await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent(), '11.4');
    assert.equal(await page.locator('#gradeMatrixTable .gv-filter-btn').count(), 0);
    const estText = await page.locator('[data-term-credit-estimate]').innerText();
    const handSeg = (estText.includes('：') ? estText.slice(estText.indexOf('：') + 1) : estText).split('；').find(s => s.includes('2024-2025-1')) || '';
    assert.equal(handSeg, '2024-2025-1 手填上限 25 学分', '手填明确上限按学期优先且原值展示，不带「估算」字样');
    assert.match(estText, /2024-2025-2 估算上限 6 学分/);
    assert.match(estText, /2025-2026-1 估算上限 3 学分/, '2.5 分按整学期求和后向上取整为 3');
    assert.match(estText, /2026-2027-3 估算上限 4 学分/, '暑期 3.4 分上限也显示整数 4');
    assert.doesNotMatch(estText, /3\.4/, '上限参考行不显示暑期小数原值');
    await page.waitForTimeout(150);
    assert.equal(settingsPatches.length, 0, '上限估算只展示，绝不自动 PATCH 抢课设置');

    // 四表筛选在真实工作台页面可用
    await page.click('[data-grade-view-tab="detail"]');
    await page.click('#gradeHistoryTable .gv-filter-btn[data-filter-col="6"]');
    await page.locator('.gv-filter-opt', { hasText: '未通过' }).locator('input').uncheck();
    await page.click('.gv-filter-pop [data-filter-act="ok"]');
    assert.equal(await page.locator('#gradeHistoryTable tbody tr').count(), 4, '筛选通过后剩高数甲、英语乙、跨专业高数、暑期选修四条通过成绩');
    await page.click('[data-clear-filters]');
    assert.equal(await page.locator('#gradeHistoryTable tbody tr').count(), 6);

    // 未来规划右侧栏：用历次成绩补齐已修明细，只显示本群、不混其他群或全局分类待核对、不把未过课算已修
    await page.evaluate(() => window.jnuWorkbench.workspace.openPage('planningPage'));
    await page.waitForSelector('#planningGroups .ap-scroll button');
    await page.locator('#planningGroups .ap-scroll button', { hasText: '基础必修课' }).first().click();
    const jcPassed = await page.innerText('#planningGroups .ap-passed');
    assert.match(jcPassed, /虚构高数甲/);
    assert.match(jcPassed, /2024-2025-1/);
    assert.match(jcPassed, /成绩 88/);
    assert.match(jcPassed, /虚构跨专业高数/, '右栏包含本群方案外跨专业已通过课');
    assert.doesNotMatch(jcPassed, /分类待核对|虚构英语乙|虚构高数乙|虚构专选未过课/);
    await page.locator('#planningGroups .ap-scroll button', { hasText: '专业选修课' }).first().click();
    const zyxPassed = await page.innerText('#planningGroups .ap-passed');
    assert.match(zyxPassed, /虚构暑期选修/);
    assert.match(zyxPassed, /成绩 75/);
    assert.doesNotMatch(zyxPassed, /分类待核对|虚构专选未过课|虚构高数甲|虚构跨专业高数/);
    assert.equal(settingsPatches.length, 0, '右栏计算与规划渲染不改设置');

    // 课程目录当期读取学分：页内工具条入口 + 弹窗核对保存；课表页不再有读取学分按钮且不请求 term-credits
    await page.click('#workspaceNav [aria-controls="catalogPage"]');
    assert.equal(await page.locator('#catalogPage .catalog-tools #openCreditsButton').innerText(), '读取当期学分');
    assert.ok(await page.isVisible('#catalogPage #creditBudget'));
    await page.evaluate(() => { window.jnuWorkbench.state.runtime.running = false; });
    await page.click('#catalogPage #openCreditsButton');
    await page.waitForFunction(() => document.querySelector('#termCreditLimit')?.value === '22' && document.querySelector('#termCredits')?.value === '6' && !document.getElementById('termCreditReadStatus')?.textContent.includes('正在读取'));
    assert.equal(settingsPatches.length, 0, '弹窗自动读取后须本人核对点击保存才写入');
    assert.ok(termCreditCalls.length >= 1, '目录点击读取当期学分调用选课学分接口');
    await page.click('#saveCreditsButton');
    await page.waitForSelector('#saveCreditsButton', { state: 'detached' });
    assert.equal(settingsPatches.length, 1, '本人确认后仅保存一次设置');
    assert.match(await page.innerText('#catalogPage #creditBudget'), /2026-2027-2 · 已选 6 学分 · 上限 22 学分/);
    assert.match(await page.innerText('#termCreditChip'), /6 \/ 22/);

    const tcBeforeTimetable = termCreditCalls.length;
    await page.click('#workspaceNav [aria-controls="timetablePage"]');
    assert.equal(await page.locator('#timetablePage #readTimetableCredits, #timetableTerm, #readSchoolTimetable, #timetablePage input[value="past"]').count(), 0);
    await page.locator('[data-stat="budget"]', { hasText: '6 / 22' }).waitFor();
    assert.equal(termCreditCalls.length, tcBeforeTimetable, '进入课表页不触发学分接口请求');
    assert.deepEqual(stub.state.schoolTimetableCalls, [], '进入课表页不触发教务课表接口请求');

    assert.deepEqual(errors, [], '全程无 pageerror / CSP 报错: ' + errors.join('\n'));
  } finally {
    await browser?.close().catch(() => {});
    await stub.close();
  }
});


test('规划右栏长名方案节点 + 短名成绩：方案外已修归并显示不重复、本级课程按规范群名过滤（a35）', { timeout: 90_000 }, async t => {
  const stub = await startStubServer();
  let browser;
  try {
    const pid = 'prof-canon-group-ui';
    const selTerm = '2026-2027-2';
    const progress = {
      currentTerm: '2026-2027-1', selectionTerm: selTerm, requiredCredits: 63, earnedCredits: 4, currentCredits: 0,
      calculatedAt: '2026-12-30 10:00:00',
      nodes: [
        { id: 'g-jc', parentId: '-1', name: '基础教育必修课', kind: '必修', requiredCredits: 45, earnedCredits: 4, currentCredits: 0, courses: [
          { courseNumber: 'M101', courseName: '长名组内高数', credits: 4, status: '已通过' },
        ] },
        { id: 'g-zyx', parentId: '-1', name: '专业教育选修课', kind: '选修', requiredCredits: 18, earnedCredits: 0, currentCredits: 0, courses: [
          { courseNumber: 'P201', courseName: '长名专选课', credits: 2, status: '已通过' },
        ] },
      ],
    };
    const attempts = [
      { term: '2024-2025-1', courseNumber: 'M101', courseCode: 'M101', courseName: '长名组内高数', credits: 4, score: '88', passed: true, group: '基础必修课', category: '基础必修课' },
      { term: '2024-2025-2', courseNumber: 'X901', courseCode: 'X901', courseName: '方案外短名已修课', credits: 2, score: '90', passed: true, group: '基础必修课', category: '基础必修课' },
      { term: '2024-2025-2', courseNumber: 'F201', courseCode: 'F201', courseName: '基础未过课勿入', credits: 2, score: '40', passed: false, group: '基础必修课', category: '基础必修课' },
      { term: '2025-2026-1', courseNumber: 'P201', courseCode: 'P201', courseName: '长名专选课', credits: 2, score: '80', passed: true, group: '专业选修课', category: '专业选修课' },
    ];
    stub.state.profiles.push({ profileId: pid, displayName: '虚构长名群档案', accountId: '202412340009', courses: [] });
    stub.state.activeProfileId = pid;

    browser = await launchEdge(t);
    if (!browser) return;
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => {
      if (m.type() === 'error' || /Content Security Policy|Refused to apply inline/i.test(m.text())) errors.push('console: ' + m.text());
    });

    await page.route('**/api/academic-progress**', route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { progress, savedAt: '2026-12-30T02:00:00.000Z' } });
      return route.fulfill({ json: { ok: true, source: 'school', progress, savedAt: '2026-12-30T02:00:00.000Z' } });
    });
    await page.route('**/api/grade-history', route => {
      return route.fulfill({ json: { ok: true, source: 'local', attempts, savedAt: '2026-12-30T02:00:00.000Z' } });
    });
    await page.route('**/api/term-credits', route => {
      return route.fulfill({ json: { ok: true, creditTerm: selTerm, termCredits: 0, termCreditLimit: 22, limits: [22, 0] } });
    });

    await page.goto(stub.base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId === 'prof-canon-group-ui');
    await page.click('#workspaceNav [aria-controls="creditsPage"]');
    await page.waitForFunction(() => document.getElementById('academicBriefStatus')?.textContent.includes('本地存档 4 条'));
    await page.waitForFunction(() => window.jnuWorkbench?._threeWayProgress?.progress && window.jnuWorkbench?._threeWayRecord?.attempts?.length === 4);

    await page.evaluate(() => window.jnuWorkbench.workspace.openPage('planningPage'));
    await page.waitForSelector('#planningGroups .ap-scroll button');
    await page.locator('#planningGroups .ap-scroll button', { hasText: '基础教育必修课' }).first().click();
    const jcPassed = await page.innerText('#planningGroups .ap-passed');
    assert.match(await page.innerText('#planningGroups .ap-detail'), /方案剩余必修候选 0 分.*仍差 41 分/, '明细齐全且无剩余候选时按零分核对缺口');
    assert.match(jcPassed, /长名组内高数/, '长名方案节点显示组内已通过课');
    assert.match(jcPassed, /方案外短名已修课/, '短名成绩的方案外已修课经规范名 gpMap 查询显示');
    assert.match(jcPassed, /已修明细 2 门/);
    assert.equal(jcPassed.split('方案外短名已修课').length - 1, 1, '方案外已修课只出现一次不重复');
    assert.doesNotMatch(jcPassed, /长名专选课|基础未过课勿入|分类待核对/);

    await page.locator('#planningGroups .ap-scroll button', { hasText: '专业教育选修课' }).first().click();
    const zyxPassed = await page.innerText('#planningGroups .ap-passed');
    assert.match(zyxPassed, /长名专选课/);
    assert.doesNotMatch(zyxPassed, /方案外短名已修课|长名组内高数/);

    // 直接核对「本级课程」的 item.group !== name 过滤：父节点长名、item.group 短名时应保留本群课，且不串入子节点
    const ownCheck = await page.evaluate(() => {
      const wb = window.jnuWorkbench;
      const data = wb.academicData(wb._threeWayProgress.progress);
      const row = {
        id: 'synth-parent', parentId: '-1', depth: 0, name: '基础教育必修课', kind: '必修', requiredCredits: 45, earnedCredits: 4, remaining: 41,
        pool: [], picked: [], passed: [{ courseNumber: 'M101', courseName: '长名组内高数', credits: 4, status: '已通过' }], enrolled: [], retakes: [],
      };
      const childRow = {
        id: 'synth-child', parentId: 'synth-parent', depth: 1, name: '基础方向子群', kind: '选修', requiredCredits: 0, earnedCredits: 0, remaining: 0,
        pool: [], picked: [], passed: [], enrolled: [], retakes: [],
      };
      const detail = document.createElement('div');
      const passed = document.createElement('div');
      wb.renderAcademicCategory(detail, passed, row, {
        plan: { rows: [row, childRow] },
        byId: new Map([[row.id, row], [childRow.id, childRow]]),
        candidates: [], selected: [], maxCredits: null, newPicks: [],
        describe: c => c.courseName || '', data,
      });
      const strongs = [...passed.querySelectorAll('strong')].map(s => s.textContent);
      const items = [...passed.querySelectorAll('li')].map(li => li.textContent);
      return { strongs, items, text: passed.textContent };
    });
    assert.deepEqual(ownCheck.strongs, ['本级课程 · 2 门'], '本级课程不因 item.group 短名与节点长名不同而漏课');
    assert.equal(ownCheck.items.length, 2);
    assert.ok(ownCheck.text.includes('长名组内高数') && ownCheck.text.includes('方案外短名已修课'));
    assert.deepEqual(errors, [], '零 pageerror / CSP 报错: ' + errors.join(' | '));
  } finally {
    await browser?.close().catch(() => {});
    await stub.close?.();
  }
});
