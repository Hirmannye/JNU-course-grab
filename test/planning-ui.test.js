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
    await page.locator('#academicRefreshButton:enabled').waitFor();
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

    // 4) 三方核算提示与成绩未读时不按 0 欠修；历史五表未读成绩不以 0 冒充
    await page.click('[aria-controls="creditsPage"]');
    assert.match(await page.innerText('#threeWayBlock'), /不需要另外导入 114/);
    assert.match(await page.innerText('#gradeHistoryTable'), /尚未载入历次成绩/);
    await page.click('[data-grade-view-tab="passed"]');
    assert.equal(await page.locator('#academicHistory [data-attempts-missing]').count(), 1);
    assert.match(await page.innerText('#gradePassedTable'), /尚未载入历次成绩/);
    assert.equal(await page.locator('#academicHistory .gv-summary-grid').count(), 0, '未读成绩时不显示合计为 0 的三张汇总表');
    await page.click('[data-grade-view-tab="matrix"]');
    assert.match(await page.innerText('#gradeMatrixTable'), /尚未载入历次成绩/);

    await page.evaluate(() => {
      const result = window.ThreeWayReconcile.reconcileFromSources({
        attempts: [],
        record: { ok: false, error: '虚构成绩接口超时', attempts: [] },
        progress: { earnedCredits: 95.5, requiredCredits: 160 },
        program: { programId: 'SIM-PLAN', totalCredits: 160, requirements: [{ id: 'r1', name: '基础必修课', minCredits: 4, match: { group: ['基础必修课'] } }] },
      });
      window.jnuWorkbench.renderThreeWayResult(document.getElementById('threeWayResult'), result, { schemeLabel: '虚构方案', recordLabel: '未载入', savedAt: null });
    });
    assert.equal(await page.locator('#threeWayResult [data-record-unknown="1"]').count(), 1);
    assert.equal(await page.locator('#threeWayResult [data-code="grade_record_missing"]').count(), 1);
    assert.equal(await page.locator('#threeWayResult [data-code="missing_required"]').count(), 0, '成绩未读时不报 missing_required 欠修');
    const twText = await page.innerText('#threeWayResult');
    assert.match(twText, /未知/);
    assert.match(twText, /95\.5/, '学校学业已修仍照常显示');
    assert.ok(!twText.includes('学校学业 − 明细核算 ='), '成绩未知时不输出学校−明细假差额');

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
    await page.check('#timetablePage input[value="selected"]');
    await page.waitForFunction(() => document.querySelectorAll('#timetableTerm option').length > 3);
    const termOpts = await page.locator('#timetableTerm option').evaluateAll(opts => opts.map(o => o.value).filter(Boolean));
    assert.deepEqual(termOpts.slice().sort(), [
      '2024-2025-1', '2024-2025-2', '2024-2025-3',
      '2025-2026-1', '2025-2026-2', '2025-2026-3',
      '2026-2027-1', '2026-2027-2', '2026-2027-3',
    ], '2024 级在 2026 年学期范围为入学年至当年（含 2026-2027-3 暑期），无 2019 与未来学年');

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
    await page.locator('#academicRefreshButton:enabled').waitFor();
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
