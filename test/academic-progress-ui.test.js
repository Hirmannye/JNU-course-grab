'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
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
    academicCalls: [],
    savedReads: [],
    responder: () => ({ status: 200, body: { ok: true, progress: { requiredCredits: 1, earnedCredits: 0, currentCredits: 0, categories: [] } } }),
  };
  const sseClients = new Set();

  const buildState = () => {
    const active = state.profiles.find(p => p.profileId === state.activeProfileId) || null;
    return {
      settings: { dryRun: true, portal: 'standard', ...state.creditSettings },
      courses: [], completed: [],
      runtime: { running: true, login: 'ok' },
      selectedCourses: state.selected || [], syncedSelectionBatches: state.synced || [],
      activeProfileId: state.activeProfileId || null,
      profile: active ? { ...active, maskedAccountId: '***' } : null,
      profiles: state.profiles.map(p => ({ ...p, maskedAccountId: '***' })),
      catalogs: state.catalogs || [], presets: state.presets || [], appointment: null, logs: [],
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
    if (p.startsWith('/api/presets/') && req.method === 'PUT') {
      const { preset } = await readBody();
      const index = state.presets.findIndex(item => item.presetId === preset.presetId);
      if (index < 0) return sendJson(404, { error: '预设不存在' });
      state.presets[index] = preset;
      return sendJson(200, { preset, items: state.presets });
    }
    if (p === '/api/catalogs' && req.method === 'GET') return sendJson(200, { items: state.catalogs || [] });
    if (p.startsWith('/api/catalogs/') && req.method === 'GET') {
      return sendJson(200, { catalog: state.catalogs?.find(c => p === '/api/catalogs/' + c.catalogId) });
    }
    if (p === '/api/catalogs/context' && req.method === 'POST') {
      await readBody();
      return sendJson(200, { ok: true, context: {
        batches: [{ code: 'B-AC1', name: '本科测试批次甲', typeCode: '01', campus: '2', campusName: '番禺（虚构）', isMajor: '1' }],
        campus: '2', campusName: '番禺（虚构）', currentBatchCode: 'B-AC1', hintType: 'TJKC', serverTime: '2026-12-28T10:00:00+08:00',
      } });
    }
    if (p === '/api/profiles' && req.method === 'POST') {
      const body = await readBody();
      const profile = { profileId: crypto.randomUUID(), displayName: body.displayName || '虚构档案', accountId: String(body.accountId || ''), courses: [] };
      state.profiles.push(profile);
      state.activeProfileId = profile.profileId;
      broadcastState();
      return sendJson(200, { ok: true, profile, activeProfileId: state.activeProfileId, profiles: state.profiles });
    }
    if (p === '/api/academic-progress' && req.method === 'GET') {
      const profileId = u.searchParams.get('profileId');
      state.savedReads.push(profileId);
      return sendJson(200, state.saved || { progress: null });
    }
    if (p === '/api/academic-progress' && req.method === 'POST') {
      const body = await readBody();
      state.academicCalls.push({ method: req.method, body });
      const out = await state.responder(body);
      return sendJson(out.status || 200, out.body);
    }
    if (p.startsWith('/api/')) {
      if (req.method === 'GET') return sendJson(200, { items: [], presets: [], courses: [], completed: [] });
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
    createProfile: async (displayName, accountId) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/profiles`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Connection: 'close' },
        body: JSON.stringify({ displayName, accountId }),
      });
      const json = await res.json();
      assert.equal(res.status, 200);
      return json.profile.profileId;
    },
    close: async () => {
      for (const r of sseClients) { try { r.end(); } catch (_) {} }
      sseClients.clear();
      if (server.closeAllConnections) server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

test('工作台五页键盘切换、114 文件只读预览与切档清理', async t => {
  const stub = await startStubServer();
  let browser;
  try {
    await stub.createProfile('样例甲', '009965');
    browser = await launchEdge(t);
    if (!browser) return;
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const posts = [];
    page.on('request', request => { if (request.method() === 'POST') posts.push(request.url()); });
    await page.goto(stub.base);
    await page.waitForFunction(() => window.jnuWorkbench.state?.activeProfileId);
    const nav = page.locator('#workspaceNav button');
    assert.deepEqual(await nav.locator('.nav-text').allTextContents(), ['档案管理', '学业情况', '未来规划', '课程目录', '抢课', '蹲课', '选课预设', '我的课表'], '八页左侧导航顺序与名称（抢课与蹲课独立成页）');
    assert.deepEqual(await nav.evaluateAll(btns => btns.map(b => b.getAttribute('aria-controls'))), ['profilesPage', 'creditsPage', 'planningPage', 'catalogPage', 'grabTasksPage', 'snipTasksPage', 'presetsPage', 'timetablePage']);
    const audit = {
      schemaVersion: 1, kind: 'credit-audit', programId: 'mock', recordId: 'private-id',
      totals: { planCredits: 100, selectedCredits: 60, earnedCredits: 51, remainingCredits: 49 },
      requirements: [{ requirementId: 'r', name: '选修', required: 10, earned: 2, remaining: 8,
        subRequirements: [{ requirementId: 's', name: '知识群甲', required: 3, earned: 0, remaining: 3 }] }],
      termTotals: [{ term: 'T1', selectedCredits: 6, earnedCredits: 0 }], unclassified: ['未归类甲'],
    };
    const plan = {
      schemaVersion: 1, kind: 'ideal-study-plan', planId: 'p', programId: 'mock',
      summary: { earnedCredits: 51, remainingCredits: 49, plannedCredits: 10 },
      terms: [{ term: 'T2', targetCredits: 10, courses: [{ courseName: '<img>待定', credits: 2, placeholder: true }] }],
    };
    const file = data => ({ name: 'preview.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
    await nav.nth(1).press('Enter');
    assert.equal(await page.locator('#editBudgetButton').count(), 0);
    assert.ok(await page.isVisible('#openCreditsButton'));
    await page.click('#openCreditsButton');
    assert.ok(await page.isVisible('#modalBody #readTermCredits'));
    assert.ok(await page.isVisible('#modalBody #termCreditLimit'));
    await page.click('#modalCloseButton');
    await page.setInputFiles('#auditFile', file(audit));
    await page.waitForSelector('#auditPreview table');
    assert.match(await page.textContent('#auditPreview'), /知识群甲/);
    assert.doesNotMatch(await page.textContent('#auditPreview'), /private-id/);
    assert.deepEqual(await page.locator('#auditPreview .stat-box b').allTextContents(), ['100', '60', '51', '49']);
    assert.deepEqual(await page.locator('[aria-label="学期汇总"] td').allTextContents(), ['T1', '6', '0', '—', '—']);
    await page.setInputFiles('#auditFile', file(plan));
    await page.waitForSelector('#toast.error');
    assert.match(await page.textContent('#auditPreview'), /未归类甲/);
    const program = {
      kind: 'curriculum-plan', schemaVersion: 1, programId: 'mock', totalCredits: 100,
      requirements: [{ id: 'core', name: '基础必修', dimension: 'category', minCredits: 6, match: { category: ['必修'] } }],
    };
    const record = {
      kind: 'student-academic-record', schemaVersion: 1, programId: 'mock', recordId: 'private-id',
      attempts: [{ attemptId: 'a-1', term: '2025-2026学年 第1学期', courseCode: '01', courseName: '高数', category: '必修', credits: 3, passed: true }],
    };
    await page.setInputFiles('#programFile', file(program));
    await page.getByText(/已选方案 mock/).waitFor();
    assert.equal(await page.textContent('#auditPreview'), '');
    assert.equal(await page.locator('#recordFile, #threeWayRecordFile, #academicRecord').count(), 0);
    const imports = [];
    await page.route('**/api/grade-history/import', route => {
      const body = route.request().postDataJSON();
      imports.push(body);
      return route.fulfill({ json: { ok: true, attempts: record.attempts, termScope: 'all' } });
    });
    const sheet = { name: '全部成绩.xlsx', buffer: Buffer.from('mock-sheet'), mimeType: 'application/octet-stream' };
    await page.setInputFiles('#gradeWorkbook', sheet);
    await page.click('.kc-pc-cancel');
    assert.deepEqual(imports.map(item => item.confirm), [false]);
    assert.equal(await page.isHidden('#modalBackdrop'), true);
    await page.setInputFiles('#gradeWorkbook', sheet);
    await page.click('.kc-pc-confirm');
    await page.locator('#gradeHistoryStatus').filter({ hasText: '学校 XLSX' }).waitFor();
    assert.deepEqual(imports.map(item => item.confirm), [false, false, true]);
    assert.ok(imports.every(item => item.accountId === '009965' && item.xlsxBase64 === sheet.buffer.toString('base64')));
    assert.match(await page.textContent('#threeWayStatus'), /学校 XLSX 1 条/);
    await page.click('[data-grade-view-tab="matrix"]');
    assert.equal(await page.textContent('#gradeMatrixTable [data-matrix-grand-total]'), '3');
    await page.getByRole('button', { name: '按方案 mock 核算' }).click();
    await page.waitForSelector('#auditPreview table');
    assert.deepEqual(await page.locator('#auditPreview .stat-box b').allTextContents(), ['100', '3', '3', '97']);
    assert.match(await page.textContent('#auditPreview'), /基础必修/);
    assert.doesNotMatch(await page.textContent('#auditPreview'), /private-id/);
    assert.deepEqual(posts.map(url => new URL(url).pathname).filter(path => path !== '/api/grade-history'), Array(3).fill('/api/grade-history/import'));
    posts.length = 0;
    await nav.nth(2).press('Space');
    await page.setInputFiles('#planFile', file(plan));
    await page.waitForSelector('#planPreview table');
    assert.match(await page.textContent('#planPreview'), /【占位】<img>待定/);
    assert.equal(await page.locator('#planPreview img').count(), 0);
    assert.equal(await page.locator('#planningMatchButton').isDisabled(), true);
    assert.deepEqual(posts, [], '预览本地规划文件无需发起 POST');
    for (const [width, height] of [[980, 680], [1280, 860], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      for (const target of ['profilesPage', 'creditsPage', 'planningPage', 'catalogPage', 'grabTasksPage', 'snipTasksPage']) {
        await page.click('[aria-controls="' + target + '"]');
        assert.equal(await page.getAttribute('#workspaceNav [aria-current]', 'aria-controls'), target);
        assert.ok(await page.isVisible('#' + target));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
          document.documentElement.scrollHeight <= innerHeight &&
          [...document.querySelectorAll('.workspace-page:not([hidden]), .workspace-nav')].every(el => el.scrollWidth <= el.clientWidth)));
      }
    }
    assert.deepEqual(posts.map(url => new URL(url).pathname), Array(3).fill('/api/catalogs/context'),
      '每次进入目录页只读取批次上下文');
    assert.equal(stub.state.academicCalls.length, 0);
    await nav.nth(2).click();
    await page.click('#planClear');
    assert.equal(await page.textContent('#planPreview'), '');
    await nav.nth(1).click();
    assert.equal(await page.locator('#academicLoginButton').count(), 0);
    await page.route('**/api/login', async route => {
      const stateRes = await fetch(stub.base + '/api/state');
      const stateJson = await stateRes.json();
      await route.fulfill({ json: stateJson });
    });
    await page.route('**/api/grade-history', route => route.fulfill({ json: {
      ok: true, attempts: [{ ...record.attempts[0], score: '85' }, { ...record.attempts[0], score: '56', passed: false }],
    } }));
    await page.evaluate(() => { document.getElementById('startButton').disabled = false; });
    await page.click('#startButton');
    await page.setInputFiles('#programFile', file(program));
    await page.getByText(/已选方案 mock/).waitFor();
    await page.click('#gradeHistoryButton');
    await page.locator('#gradeHistoryTable tbody tr').nth(1).waitFor();
    assert.equal(await page.locator('#gradeHistoryTable tbody tr').count(), 2);
    assert.match(await page.innerText('#gradeHistoryTable'), /2025-2026-1.*高数.*85.*通过/);
    await page.getByRole('button', { name: '按方案 mock 核算' }).click();
    assert.deepEqual(await page.locator('#auditPreview .stat-box b').allTextContents(), ['100', '3', '3', '97']);
    assert.deepEqual(posts.slice(-2).map(url => new URL(url).pathname), ['/api/login', '/api/grade-history']);
    await nav.nth(2).click();
    await page.evaluate(() => {
      window.jnuDesktop = { openTextFile: async options => ({ tooLarge: options.plannerPreview }) };
    });
    const rejected = page.waitForEvent('dialog');
    const open = page.click('#planOpen');
    const dialog = await rejected;
    const message = dialog.message();
    await dialog.dismiss();
    await open;
    assert.match(message, /2 MiB/);
    await page.evaluate(() => {
      window.jnuDesktop = { openTextFile: () => new Promise(resolve => { window.finishPicker = resolve; }) };
    });
    await page.click('#planOpen');
    await page.click('[aria-controls="grabTasksPage"]');
    const newProfile = await stub.createProfile('样例乙', '009966');
    await page.waitForFunction(id => window.jnuWorkbench.state.activeProfileId === id, newProfile);
    const accepted = await page.evaluate(async plan => {
      let changed = false;
      document.getElementById('planFile').addEventListener('change', () => { changed = true; });
      window.finishPicker({ text: JSON.stringify(plan) });
      await new Promise(requestAnimationFrame);
      return changed;
    }, plan);
    assert.equal(accepted, false, '切档后应丢弃原生文件选择器迟到的结果');
    for (const id of ['auditPreview', 'planPreview', 'profileOverview', 'planningCourses']) {
      assert.equal(await page.textContent('#' + id), '');
    }
  } finally {
    if (browser) await browser.close();
    await stub.close();
  }
});

test('学业完成查询 UI①：单次直达明细、整行选择与分组已修、预设与本地成绩', async t => {
  const stub = await startStubServer();
  let browser = null;
  try {
    const profileId = await stub.createProfile('学业测试甲', '009950');
    browser = await launchEdge(t);
    if (!browser) { await stub.close(); return; }
    const page = await browser.newPage({ viewport: { width: 1360, height: 920 } });
    page.setDefaultTimeout(12000);
    const jsErrors = [];
    const cspErrors = [];
    page.on('pageerror', e => jsErrors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') cspErrors.push(m.text()); });

    const term = '2026-2027学年 第二学期';
    const primary = { courseName: '虚构甲', courseNumber: 'A', credits: 2, teachingClassId: 'T1', teachingPlace: '1-16周 星期一 第1-2节 虚设A', order: 1 };
    const backup = { courseName: '虚构乙', courseNumber: 'B', credits: 2, teachingClassId: 'T2', teachingPlace: '1-16周 星期二 第1-2节 虚设B', fallbackForOrder: 1 };
    const presets = [{ presetId: 'future', name: '下学期计划', term, targets: [primary, backup] }, { presetId: 'past', name: '旧学期', term: '2026-2027-1', targets: [] }];
    const catalog = { catalogId: 'demo', term, batchCode: '虚构批次', complete: true, rows: [
      { ...backup, canSelect: '1', teacherName: '乙老师' },
      { ...backup, canSelect: '1', teachingClassId: 'T0', isFull: true, teacherName: '已满老师' },
    ] };
    const nodes = [
      { id: '1', parentId: '-1', name: '公共课', requiredCredits: 15, earnedCredits: 5, currentCredits: 2, courses: [] },
      { id: '2', parentId: '1', name: '专业基础', kind: '必修', requiredCredits: 8, earnedCredits: 2, currentCredits: 2, courses: [
        { courseNumber: 'A', courseName: primary.courseName, credits: 2, status: '3' },
        { courseNumber: 'B', courseName: backup.courseName, credits: 2, status: '需重修' },
      ] },
      { id: '3', parentId: '1', name: '信息知识群', requiredCredits: 0, earnedCredits: 0, currentCredits: 0, courses: [] },
      { id: '4', parentId: '1', name: '历史类', requiredCredits: 1, earnedCredits: 1, currentCredits: 0, courses: [
        { courseNumber: 'H', courseName: '虚构史学', credits: 1, status: '已通过' },
      ] },
      { id: '5', parentId: '1', name: '艺术素养', requiredCredits: 2, earnedCredits: 2, currentCredits: 0, courses: [
        { courseNumber: 'M', courseName: '虚构绘画', credits: 2, status: '已通过' },
      ] },
    ];
    stub.state.presets = presets;
    stub.state.catalogs = [catalog, { ...catalog, catalogId: 'partial', complete: false }];
    stub.state.responder = ({ includeDetails }) => ({
      status: 200,
      body: {
        ok: true, savedAt: '2026-12-21T02:00:00.000Z',
        progress: {
          currentTerm: '2026-2027-1', selectionTerm: '2026-2027-2', nodes: includeDetails ? nodes : undefined,
          requiredCredits: 160, earnedCredits: 95.5, currentCredits: 12, calculatedAt: '2026-12-20 12:00:00',
          studentName: '不应显示的学生姓名XYZ', accountId: '999888777666', token: 'secret-should-never-show',
          categories: [
            { name: '公共必修', requiredCredits: 40, earnedCredits: 35, currentCredits: 4 },
            { name: '通识<实验>选修', requiredCredits: 20, earnedCredits: null, currentCredits: null },
          ],
        },
      },
    });

    await page.goto(stub.base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.activeProfileId);
    await page.click('#openCatalogsButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1');

    assert.equal(await page.locator('#academicProgressButton').textContent(), '学业完成查询');
    assert.equal(await page.locator('#academicProgressBox').count(), 0, '任务栏上方不放学业查询结果');
    assert.equal(stub.state.academicCalls.length, 0, '打开目录页与加载批次不自动调用学业完成查询接口');
    assert.equal(await page.locator('#catalogPage #academicProgressButton').count(), 0);
    await page.click('[aria-controls="creditsPage"]');
    assert.equal(stub.state.academicCalls.length, 0);
    await page.click('#academicProgressButton');
    await page.getByRole('button', { name: '查看学分计划' }).click();
    await page.waitForSelector('#planningGroups .ap-scroll tbody');
    assert.equal(await page.locator('#academicPanel .ap-scroll').count(), 0);
    assert.deepEqual(await page.locator('#creditPlan th').allTextContents(), ['课程名称', '学分', '计划学期', '课程类别', '课程组', '修读状态']);
    assert.match(await page.innerText('#creditPlan'), /虚构乙.*需重修/s);
    assert.deepEqual(stub.state.academicCalls, [{ method: 'POST', body: { profileId, preferSaved: true, includeDetails: true } }]);
    assert.match(await page.textContent('#academicProgressStatus'), /已保存.*2026-12-20 12:00:00/);
    assert.match(await page.textContent('#academicPanel'), /总要求\s*160.*已修\s*95.5.*本学期已选\s*12/s);
    const boxText = await page.textContent('#academicPanel');
    assert.ok(!boxText.includes('不应显示的学生姓名XYZ') && !boxText.includes('999888777666') && !boxText.includes('secret-should-never-show'), '非白名单身份/凭据字段不渲染');
    assert.equal(await page.locator('#academicPanel script, #academicPanel style, #academicDetailsButton').count(), 0);
    assert.equal(await page.locator('#academicPreset option').count(), 2);
    assert.equal(await page.locator('#academicCatalog option').count(), 2);
    assert.match(await page.innerText('.ap-plan-info'), /预选首选 1 门 · 2 分/);
    assert.match(await page.innerText('.ap-detail'), /刚好补齐.*需重修/s);
    await page.selectOption('#academicCatalog', 'demo');
    await page.getByText('目录推荐 · 1 门').waitFor();
    assert.match(await page.innerText('.ap-detail'), /乙老师/);
    assert.doesNotMatch(await page.innerText('.ap-detail'), /已满老师/);
    const root = page.locator('.ap-scroll tbody tr').filter({ hasText: '公共课' }).first();
    await root.locator('td').last().click();
    assert.equal(await root.locator('button').getAttribute('aria-pressed'), 'true');
    assert.match(await page.innerText('.ap-detail'), /专业基础.*虚构乙.*信息知识群/s);
    assert.match(await page.innerText('.ap-passed'), /历史类.*虚构史学.*艺术素养.*虚构绘画/s);
    assert.doesNotMatch(await page.innerText('.ap-passed'), /虚构甲|虚构乙/);
    await page.locator('.ap-scroll button').filter({ hasText: '历史类' }).press('Enter');
    assert.match(await page.innerText('.ap-passed'), /虚构史学/);
    assert.doesNotMatch(await page.innerText('.ap-passed'), /虚构绘画/);
    await page.selectOption('#academicPreset', '');
    assert.match(await page.innerText('.ap-plan-info'), /预选首选 0 门/);
    await page.selectOption('#academicFilter', '已达标');
    const met = await page.locator('.ap-scroll button').allInnerTexts();
    assert.equal(met.length, 2);
    assert.match(met.join(' '), /历史类.*艺术素养/s);
    await page.selectOption('#academicFilter', '知识群');
    assert.match(await page.innerText('.ap-detail'), /按上级「公共课」/);
    await page.selectOption('#academicFilter', '必修');
    await page.route('**/api/grade-history', route => route.fulfill({ json: {
      ok: true, source: 'local', attempts: [
        { courseCode: 'B', courseName: '虚构乙', credits: 2, passed: true },
        { courseCode: 'A', courseName: '虚构甲', credits: 2, passed: false, score: 50 },
        { courseName: '虚构丙', credits: 1, passed: false, score: 45 },
        { courseCode: 'D', courseName: '虚构丁', credits: 3, passed: true },
      ],
    } }));
    await page.getByText('核对本地成绩', { exact: true }).click();
    await page.locator('.ap-passed').filter({ hasText: '虚构乙' }).waitFor();
    assert.match(await page.innerText('.ap-passed'), /虚构乙.*分类待核对.*虚构丁/s);
    assert.match(await page.innerText('#creditPlan'), /虚构甲.*需重修/s);
    assert.doesNotMatch(await page.innerText('#creditPlan'), /虚构乙/);
    assert.match(await page.textContent('.ap-plan-info'), /虚构丙.*核对重修.*缺课号/);
    await page.click('[aria-controls="creditsPage"]');
    await page.click('#academicPanelClose');
    assert.equal(await page.locator('#academicPanel').isHidden(), true);
    assert.deepEqual(jsErrors, []);
    assert.deepEqual(cspErrors.filter(x => /Content Security Policy|Refused to/.test(x)), [], `无 CSP 违规：${cspErrors.join(' | ')}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stub.close();
  }
});

test('学业分类联动目录：下级、同学期可选班、关键词与本档案存档', async t => {
  const stub = await startStubServer();
  const browser = await launchEdge(t);
  try {
    if (!browser) return;
    const profileId = await stub.createProfile('学业选课', '009958');
    stub.state.creditSettings = { creditTerm: '2026-2027-2', termCreditLimit: 22, termCredits: 4 };
    const course = (courseNumber, status = '3') => ({ courseNumber, courseName: '虚构' + courseNumber, credits: 2, status });
    const node = (id, parentId, name, courses) => ({ id, parentId, name, courses, requiredCredits: 8, earnedCredits: 0, currentCredits: 0 });
    const progress = { currentTerm: '2026-2027-1', selectionTerm: '2026-2027-2', nodes: [
      node('root', '-1', '专业课', [course('A')]),
      node('one', 'root', '第一知识群', [course('B'), course('C', '已通过'), course('D', '已选'), course('E')]),
      node('two', 'root', '第二知识群', [course('F')]),
    ] };
    stub.state.saved = { progress, savedAt: '2026-12-21T02:00:00.000Z' };
    stub.state.responder = () => ({ body: { ok: true, ...stub.state.saved } });
    const row = (code, id, flags) => ({ ...course(code), teachingClassId: id, teachingClassType: 'TJKC', canSelect: true, teacherName: '虚构教师',
      teachingPlace: '1-16周 星期一 第1-2节 虚构楼', ...flags });
    stub.state.catalogs = [
      { catalogId: 'demo', term: '2026-2027学年 第二学期', batchCode: 'B-AC1', complete: true, rows: [
        row('A', 'A1'), row('B', 'B1'), row('B', 'B2', { isFull: true }), row('B', 'B3', { isConflict: true }),
        row('B', 'B4', { teachingPlace: '1-16周 星期二 第1-2节 虚构楼', isConflict: false }),
        row('B', 'B5', { capacity: 40, people: 40, capacityKnown: true, peopleKnown: true, isFull: false }),
        row('C', 'C1'), row('D', 'D1'), row('E', 'E1', { alreadySelected: true, teachingPlace: '1-16周 星期二 第1-2节 虚构楼' }),
        row('E', 'E2', { canSelect: false }),
        row('F', 'F1'), row('X', 'X1', { courseName: '虚构B' }),
      ] },
      { catalogId: 'older', term: '2026-2027-1', batchCode: 'B-AC0', complete: true, rows: [row('B', 'B0')] },
    ];
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(8000);
    await page.goto(stub.base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId);
    await page.click('[aria-controls="creditsPage"]');
    await page.click('#academicProgressButton');
    await page.getByRole('button', { name: '查看学分计划' }).click();
    await page.locator('.ap-scroll button').filter({ hasText: '第一知识群' }).click();
    await page.click('#academicBrowseButton');
    const group = page.locator('#catAcademicGroup');
    const available = page.locator('#catAvailableOnly');
    const rows = page.locator('#catalogRowsBody input[data-cat-row]');
    const classIds = async () => (await page.locator('#catalogRowsBody .mono .muted').allTextContents()).sort();
    await rows.first().waitFor();
    assert.equal(await group.inputValue(), 'one');
    assert.ok(await available.isChecked());
    assert.deepEqual(await classIds(), ['B1']);
    const gaps = page.locator('#planningPage #catalogGaps');
    await page.click('#splitViewButton');
    assert.ok(await page.isVisible('#pane1 #catalogPage'));
    assert.equal(await gaps.evaluate(el => el.open), false);
    await gaps.locator('summary').click();
    const first = gaps.locator('button', { hasText: '第一知识群' });
    const second = gaps.locator('button', { hasText: '第二知识群' });
    assert.ok(await first.isVisible(), '右页展开课程群缺口后可筛选左页目录');
    assert.match(await first.innerText(), /还差 8.*可选 1 门.*1 班/s);
    assert.match(await gaps.getByRole('button', { name: /专业课/ }).innerText(), /可选 3 门.*3 班/);
    assert.match(await gaps.innerText(), /还可选 18 分/);
    await available.uncheck();
    const allClasses = await classIds();
    for (const id of ['B2', 'B4', 'B5']) assert.ok(allClasses.includes(id), id);
    await available.check();
    assert.deepEqual(await classIds(), ['B1']);
    assert.match(await group.locator('option').nth(1).innerText(), /全部方案课程/);
    await group.selectOption({ index: 1 });
    assert.deepEqual(await classIds(), ['A1', 'B1', 'F1']);
    await group.selectOption('root');
    assert.deepEqual(await classIds(), ['A1', 'B1', 'F1']);
    await page.fill('#catKeywordInput', '虚构B');
    assert.deepEqual(await classIds(), ['B1']);
    await rows.check();
    await available.uncheck();
    await second.press('Enter');
    assert.equal(await group.inputValue(), 'two');
    assert.ok(await available.isChecked());
    assert.equal(await second.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await classIds(), []);
    await page.fill('#catKeywordInput', '');
    assert.deepEqual(await classIds(), ['F1']);
    stub.state.presets = [{ presetId: 'selection', name: '虚构学期', term: progress.selectionTerm, batchCode: 'B-AC1', targets: [] }];
    await page.evaluate(async () => window.jnuWorkbench.renderState(await (await fetch('/api/state')).json()));
    await page.selectOption('#catalogPresetSelect', 'selection');
    await rows.check();
    await page.click('#addCheckedCatalogRowsButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.presets[0].targets.length === 1);
    await page.locator('#pane2 #presetsPage #presetTargetsBody tr').first().waitFor();
    const [added] = stub.state.presets[0].targets;
    assert.deepEqual([added.courseNumber, added.teachingClassId, added.credits, added.teacherName], ['F', 'F1', 2, '虚构教师']);
    assert.match(added.teachingPlace, /星期一/);
    assert.equal(await page.isVisible('#catalogPage'), true);
    assert.equal(await page.isVisible('#presetsPage'), true);
    assert.equal(await page.locator('#presetsPage #presetTargetsBody tr').count(), 1, '直投后右页预设立即渲染 1 行新增目标');
    assert.ok((await page.locator('#presetsPage #presetTargetsBody input.tc-id-input').evaluateAll(els => els.map(e => e.value))).includes('F1'), '新增行班号为 F1');
    assert.match(await page.innerText('#catalogRowsBody'), /取消「只看可选」/);
    assert.deepEqual(await classIds(), []);
    assert.match(await page.innerText('#catalogRowCount'), /0 行 · 已勾选 0/);
    assert.match(await second.innerText(), /还差 6.*可选 0 门/s);
    assert.match(await first.innerText(), /还差 8.*可选 0 门/s);
    assert.match(await gaps.innerText(), /预选 2 分.*还可选 16 分/);
    await page.selectOption('#catalogPresetSelect', '');
    assert.match(await second.innerText(), /还差 8.*可选 1 门/s);
    await page.getByRole('button', { name: '取消分类筛选' }).click();
    assert.equal(await group.inputValue(), '');
    assert.ok((await classIds()).includes('X1'));
    await page.click('[aria-controls="grabTasksPage"]');
    assert.equal(await page.getAttribute('#workspaceNav [aria-current]', 'aria-controls'), 'grabTasksPage');
    assert.ok(await page.isVisible('#grabTaskTableScroll'));
    await page.fill('#grabTaskSearchInput', '虚构F');

    // 重新打开页面，保证分类来自本档案已保存的查询。
    await page.setViewportSize({ width: 980, height: 680 });
    stub.state.catalogs[0].rows.push(row('B', 'B6'));
    stub.state.catalogs.push({ ...stub.state.catalogs[0], catalogId: 'duplicate', rows: [row('B', 'B1')] });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId);
    const reads = stub.state.savedReads.length;
    await page.click('#openCatalogsButton');
    await group.selectOption('one');
    await available.check();
    await rows.first().waitFor();
    await page.waitForSelector('#liveCatalogBatchSelect[data-context-ok="1"]');
    assert.ok((await page.locator('.catalog-table-wrap').boundingBox()).height >= 250, '低窗口保留选班空间');
    assert.match(await page.innerText('#catalogScope'), /第一知识群.*还差 8.*可选 1 门.*2 班/);
    assert.deepEqual(await classIds(), ['B1', 'B6']);
    await page.click('#splitViewButton');
    await gaps.locator('summary').click();
    assert.ok(await first.isVisible());
    await second.click();
    assert.deepEqual(await classIds(), ['F1']);
    assert.deepEqual(stub.state.savedReads.slice(reads), [profileId]);
    assert.equal(stub.state.academicCalls.length, 1);
  } finally {
    if (browser) await browser.close();
    await stub.close();
  }
});

test('同档案按计划学期对比预设，联动学业与缺课目录，换档清理', async t => {
  const stub = await startStubServer();
  let browser;
  try {
    await stub.createProfile('计划档案甲', '009971');
    const term = '2026-2027-2';
    const other = '2026-2027-1';
    const course = code => ({ courseNumber: code, courseName: '虚构' + code, credits: 2, teachingClassId: code + '1', teachingClassType: 'TJKC', canSelect: true });
    const plan = {
      schemaVersion: 1, kind: 'ideal-study-plan', planId: 'p', programId: 'mock',
      summary: { earnedCredits: 0, remainingCredits: 8, plannedCredits: 8 },
      terms: [
        { term: '2027-2028-1', targetCredits: 2, courses: [course('Z')] },
        { term: '2026-2027学年 第二学期', targetCredits: 6, courses: [course('A'), course('B'), { ...course('C'), placeholder: true }] },
      ],
    };
    stub.state.creditSettings = { creditTerm: term, termCreditLimit: 20, termCredits: 0 };
    stub.state.presets = [
      { presetId: 'old', name: '上期', term: other, targets: [course('B')] },
      { presetId: 'a', name: '首选甲', term, targets: [course('A'), { ...course('B'), fallbackForOrder: 1 }] },
      { presetId: 'b', name: '首选乙', term, targets: [course('B')] },
    ];
    stub.state.catalogs = [term, other].map(value => ({ catalogId: value, batchCode: value, term: value, complete: true,
      rows: [course('A'), { ...course('B'), teachingClassId: value === term ? 'B1' : 'B0' }, course('C'), course('D'), course('X')] }));
    stub.state.saved = { progress: { currentTerm: other, selectionTerm: term, nodes: [
      { id: 'n', name: '专业课', requiredCredits: 6, earnedCredits: 2, currentCredits: 0, courses: [course('A'), course('B'), { ...course('C'), status: '已通过' }] },
      { id: 'd', name: '达标组', requiredCredits: 2, earnedCredits: 2, currentCredits: 0, courses: [course('D')] },
    ] } };
    browser = await launchEdge(t);
    if (!browser) return;
    const page = await browser.newPage({ viewport: { width: 980, height: 680 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(stub.base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId);
    await page.click('[aria-controls="profilesPage"]');
    await page.getByRole('button', { name: '学业完成', exact: true }).click();
    await page.waitForSelector('#academicPreset', { state: 'attached' });
    await page.evaluate(() => window.jnuWorkbench.workspace.openPair('creditsPage', 'planningPage'));
    await page.setInputFiles('#planFile', { name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(plan)) });
    await page.waitForSelector('#planningPresetCompare table');
    assert.equal(await page.inputValue('#planningCompareSource'), '1');
    assert.equal(await page.locator('#planningComparePreset option').count(), 2);
    assert.match(await page.textContent('#planningPresetCompare'), /计划 2 门.*待定占位 1 门.*已进预设 1 门.*未进预设 1 门/);
    assert.match(await page.textContent('#planningPresetCompare table'), /虚构B/);
    await page.selectOption('#planningComparePreset', 'b');
    assert.equal(await page.inputValue('#academicPreset'), 'b');
    assert.match(await page.textContent('#planningPresetCompare table'), /虚构A/);
    stub.state.presets[2].targets.push(course('A'));
    stub.broadcastState();
    await page.waitForFunction(() => document.querySelector('#planningCompareMatchButton').disabled);
    const cells = await page.locator('#planningGroups .ap-scroll tbody tr').first().locator('td').allTextContents();
    assert.deepEqual(cells.slice(-2), ['4', '0']);
    await page.selectOption('#academicPreset', 'a');
    assert.equal(await page.inputValue('#planningComparePreset'), 'a');
    await page.selectOption('#planningCompareSource', '0');
    assert.match(await page.textContent('#planningComparePreset'), /暂无预设/);
    assert.match(await page.textContent('#planningPresetCompare table'), /虚构Z/);
    await page.selectOption('#planningCompareSource', '1');
    await page.click('#planningCompareMatchButton');
    const classes = page.locator('#catalogRowsBody .mono .muted');
    await classes.first().waitFor();
    assert.deepEqual(await classes.allTextContents(), ['B1']);
    assert.equal(await page.inputValue('#catalogPresetSelect'), 'a');
    await page.uncheck('#catPlannedOnly');
    assert.ok((await classes.allTextContents()).includes('B0'));
    await page.check('#catPlannedOnly');
    assert.deepEqual(await classes.allTextContents(), ['B1']);
    stub.state.presets[1].targets = [course('A'), course('B')];
    stub.broadcastState();
    await page.waitForFunction(() => document.querySelector('#catalogRowCount').textContent.includes('0') && !document.querySelector('#catalogRowsBody input[data-cat-row]'));
    stub.state.presets[1].targets = [course('A')];
    stub.broadcastState();
    await classes.first().waitFor();
    await page.click('#catalogPlanRecommendButton');
    await page.waitForFunction(() => document.querySelector('#catalogScope')?.textContent.includes('培养方案缺口推荐'));
    assert.deepEqual(await classes.allTextContents(), ['B1']);
    await page.selectOption('#catalogPresetSelect', 'b');
    assert.equal(await classes.count(), 0);
    stub.state.saved = null;
    stub.state.presets = [];
    stub.state.catalogs = [];
    const next = await stub.createProfile('计划档案乙', '009972');
    await page.waitForFunction(id => window.jnuWorkbench.state.activeProfileId === id, next);
    await page.click('[aria-controls="planningPage"]');
    assert.equal(await page.locator('#planningCompareSource option').count(), 1);
    assert.doesNotMatch(await page.textContent('#planningPage'), /虚构A|首选甲|计划档案甲/);
    assert.equal(await page.locator('#academicPreset').count(), 0);
    assert.deepEqual(stub.state.academicCalls, []);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await stub.close();
  }
});

test('学业明细按学期分开核对已选与首选，切换预设不重复抵扣在读课程', async t => {
  const stub = await startStubServer();
  let browser;
  try {
    await stub.createProfile('学期核对', '009954');
    browser = await launchEdge(t);
    if (!browser) return;
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const term = '2026-2027-2';
    const primary = { courseNumber: 'A', courseName: '虚构甲', teachingClassId: 'TA', credits: 3, order: 1 };
    const backup = { courseNumber: 'B', courseName: '虚构乙', teachingClassId: 'TB', credits: 2, fallbackForOrder: 1 };
    const node = { id: 'N', name: '专业必修', kind: '必修', requiredCredits: 5, earnedCredits: 0, currentCredits: 3,
      courses: [primary, backup].map(c => ({ courseNumber: c.courseNumber, courseName: c.courseName, credits: c.credits, status: '3' })) };
    const progress = { currentTerm: term, selectionTerm: term, nodes: [node], currentCredits: 3 };
    stub.state.responder = () => ({ body: { ok: true, progress } });
    stub.state.creditSettings = { creditTerm: term, termCreditLimit: 5, termCredits: 3 };
    stub.state.presets = [{ presetId: 'plan', name: '虚构预设', term, targets: [primary, backup] }];
    stub.state.selected = [{ ...primary, term: '2026-2027学年 第二学期' }, { ...backup, term: '2024-2025-1' }];
    const open = async () => {
      await page.goto(stub.base, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId);
      await page.click('[aria-controls="creditsPage"]');
      await page.click('#academicProgressButton');
      await page.evaluate(() => window.jnuWorkbench.workspace.openPair('creditsPage', 'planningPage'));
      await page.waitForSelector('.ap-scroll tbody');
    };
    await open();
    await page.locator('#academicRefreshButton:enabled').waitFor();
    const refreshButton = page.locator('#academicRefreshButton');
    assert.equal((await refreshButton.innerText()).trim(), '重新读取学业完成情况');
    const refreshMetrics = await refreshButton.evaluate(node => {
      const style = getComputedStyle(node);
      const icon = getComputedStyle(node, '::before');
      return {
        background: style.backgroundColor,
        height: node.getBoundingClientRect().height,
        fontSize: parseFloat(style.fontSize),
        iconWidth: icon.width,
        iconMask: icon.maskImage || icon.webkitMaskImage,
      };
    });
    assert.equal(refreshMetrics.background, 'rgb(22, 115, 68)', '绿色实心强调');
    assert.ok(refreshMetrics.height >= 34, '按钮放大后高度 ' + refreshMetrics.height);
    assert.ok(refreshMetrics.fontSize > 12, '按钮字号 ' + refreshMetrics.fontSize);
    assert.equal(refreshMetrics.iconWidth, '16px');
    assert.match(String(refreshMetrics.iconMask), /data:image\/svg\+xml/);
    assert.match(await page.innerText('.ap-plan-info'), /选课学期 剩余 2 分/);
    await page.selectOption('#academicPreset', '');
    assert.match(await page.innerText('.ap-detail'), /刚好补齐.*在读已选 · 1 门.*虚构甲.*候选（含下级） · 1 门.*虚构乙/s);
    await page.selectOption('#academicPreset', 'plan');
    assert.match(await page.innerText('.ap-detail'), /刚好补齐.*在读已选 · 1 门/s);
    assert.doesNotMatch(await page.innerText('.ap-detail'), /预设首选 ·/);
    assert.doesNotMatch(await page.innerText('.ap-passed'), /虚构甲|虚构乙/);

    node.coursesComplete = null;
    await open();
    const uncertain = await page.innerText('.ap-detail');
    assert.doesNotMatch(uncertain, /刚好补齐/);
    assert.match(uncertain, /可选总分待核对/);
    assert.match(uncertain, /虚构乙/);
    node.coursesComplete = true;

    stub.state.selected = [];
    node.courses[0].status = '已选';
    await open();
    assert.match(await page.innerText('.ap-plan-info'), /选课学期 剩余 2 分/);
    assert.match(await page.innerText('.ap-detail'), /刚好补齐.*在读已选 · 1 门/s);

    progress.currentTerm = '2026-2027-1';
    progress.currentCredits = 0;
    node.currentCredits = 0;
    node.courses[0].status = '3';
    primary.alreadySelected = true;
    stub.state.selected = [{ ...backup, term: '' }];
    await open();
    assert.match(await page.innerText('.ap-plan-info'), /选课学期 剩余 2 分/);
    assert.match(await page.innerText('.ap-plan-info'), /学期.*待核对/);
    assert.match(await page.innerText('.ap-detail'), /预计还差 2 分.*刚好补齐.*预设首选 · 1 门.*虚构甲/s);
    assert.doesNotMatch(await page.innerText('.ap-detail'), /在读已选 ·/);
    assert.doesNotMatch(await page.innerText('.ap-passed'), /虚构甲|虚构乙/);

    await page.click('#academicBrowseButton');
    await page.waitForSelector('#catalogScope');
    assert.match(await page.innerText('#catalogScope'), /专业必修.*还差 2 分/);
    assert.match(await page.textContent('#catalogGaps'), /还可选 2 分/);

    // 已同步且结果为空时，预设和目录旧标记都不能让 A、B 重新成为已选。
    progress.currentTerm = term;
    stub.state.creditSettings.termCredits = 0;
    stub.state.selected = [];
    stub.state.synced = ['batch'];
    stub.state.presets[0].batchCode = 'batch';
    primary.teachingClassType = backup.teachingClassType = 'TJKC';
    stub.state.catalogs = [{ catalogId: 'demo', term, batchCode: 'batch', complete: true, rows: [
      { courseNumber: 'B', teachingClassId: 'TB2', teachingClassType: 'TJKC', courseName: '虚构乙', credits: 2, selected: true,
        teachingPlace: '1-16周 星期二 第1-2节 虚设B', canSelect: true },
    ] }];
    await open();
    assert.match(await page.innerText('.ap-plan-info'), /选课学期 剩余 2 分/);
    await page.selectOption('#academicCatalog', 'demo');
    await page.getByText('目录推荐 · 1 门').waitFor();
    const detail = await page.innerText('.ap-detail');
    assert.match(detail, /预设首选 · 1 门\s*虚构甲/);
    assert.match(detail, /目录推荐 · 1 门\s*虚构乙/);
    assert.doesNotMatch(detail, /在读已选 ·/);
    await page.click('#academicBrowseButton');
    await page.waitForSelector('#catalogScope');
    const candidate = page.locator('#catalogRowsBody input[data-cat-row]');
    await candidate.waitFor();
    assert.match(await page.innerText('#catalogRowsBody'), /虚构乙.*可选/s);
    await candidate.check();
    await page.click('#addCheckedCatalogRowsButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.presets[0].targets.length === 3);
    await page.uncheck('#catAvailableOnly');
    assert.ok(await candidate.isEnabled(), '预设首选仍可勾选');
    assert.match(await page.innerText('#catalogScope'), /预计达标/);
  } finally {
    if (browser) await browser.close();
    await stub.close();
  }
});

test('学业完成查询 UI②：失败读取本档案存档，空值与切档、关窗时的迟到响应', async t => {
  const stub = await startStubServer();
  let browser = null;
  try {
    const profileId = await stub.createProfile('学业测试乙', '009951');
    browser = await launchEdge(t);
    if (!browser) { await stub.close(); return; }
    const page = await browser.newPage({ viewport: { width: 1360, height: 920 } });
    page.setDefaultTimeout(12000);
    const jsErrors = [];
    page.on('pageerror', e => jsErrors.push(e.message));

    stub.state.responder = () => ({ status: 409, body: { error: '学业完成查询页未就绪（模拟）' } });
    await page.goto(stub.base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.activeProfileId);

    await page.click('[aria-controls="creditsPage"]');
    await page.click('#academicProgressButton');
    const status = page.locator('#academicProgressStatus');
    await status.filter({ hasText: '学业完成查询页未就绪（模拟）' }).waitFor();
    await page.locator('#academicRefreshButton:enabled').waitFor();
    assert.deepEqual(stub.state.academicCalls, [{ method: 'POST', body: { profileId, preferSaved: true, includeDetails: true } }]);
    assert.deepEqual(stub.state.savedReads, [profileId, profileId]);
    stub.state.saved = { savedAt: '2026-12-21T02:00:00.000Z', progress: {
      requiredCredits: 40, earnedCredits: 35, currentCredits: 4,
      categories: [{ name: '通识<实验>选修', requiredCredits: 20, earnedCredits: null, currentCredits: null }],
    } };
    stub.state.responder = () => ({ status: 200, body: { error: '学校返回业务错误码 code=0' } });
    await page.click('#academicRefreshButton');
    await page.locator('#academicPanel').filter({ hasText: '通识<实验>选修' }).waitFor();
    assert.match(await status.innerText(), /code=0/);
    assert.match(await status.innerText(), /本地|上次|存档/);
    assert.match(await page.innerText('#academicPanel'), /通识<实验>选修.*20.*未知.*未知/s);
    assert.deepEqual(stub.state.savedReads, [profileId, profileId, profileId]);

    stub.state.responder = () => ({ body: { ok: true, saveError: '保存档案失败', progress: {
      requiredCredits: null, earnedCredits: null, currentCredits: null, categories: [],
    } } });
    await page.click('#academicRefreshButton');
    await page.getByText(/未返回分类明细/).first().waitFor();
    assert.match(await status.innerText(), /保存档案失败/);
    assert.match(await page.innerText('.ap-plan-info'), /总要求\s*未知.*已修\s*未知.*本学期已选\s*未知/s);
    assert.doesNotMatch(await page.innerText('#academicPanel'), /通识<实验>选修/);
    assert.equal(stub.state.savedReads.length, 3);

    // 保持请求在途，直到关窗或切档完成。
    async function delayProgress(button, name) {
      let release;
      const pending = new Promise(resolve => { release = resolve; });
      stub.state.responder = () => pending;
      const request = page.waitForRequest(r => r.url().endsWith('/api/academic-progress') && r.method() === 'POST');
      await page.click(button);
      const sent = await request;
      return async () => {
        release({ body: { ok: true, progress: { requiredCredits: 99, earnedCredits: 1, currentCredits: 1,
          categories: [{ name, requiredCredits: 99, earnedCredits: 1, currentCredits: 1 }] } } });
        await (await sent.response()).finished();
        await page.evaluate(() => new Promise(requestAnimationFrame));
      };
    }
    const finishClosed = await delayProgress('#academicRefreshButton', '迟到关窗分类');
    await page.click('#academicPanelClose');
    await finishClosed();
    assert.equal(await page.locator('#academicPanel').isHidden(), true);
    assert.doesNotMatch(await page.textContent('body'), /迟到关窗分类/);

    await page.click('[aria-controls="grabTasksPage"]');
    const callsBeforeReopen = stub.state.academicCalls.length;
    await page.click('#openCatalogsButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1');
    assert.equal(stub.state.academicCalls.length, callsBeforeReopen, '重开目录页不自动查学业');

    await page.click('[aria-controls="creditsPage"]');
    const finishSwitched = await delayProgress('#academicProgressButton', '迟到旧档案专属分类Z');
    const newPid = await stub.createProfile('切档后新学业档案', '009952');
    await page.waitForFunction(id => window.jnuWorkbench.state?.activeProfileId === id, newPid);
    await finishSwitched();
    const stateAfter = await page.evaluate(() => ({
      activeId: window.jnuWorkbench.state?.activeProfileId,
      panelHidden: document.getElementById('academicPanel').hidden,
      leaked: document.body.textContent.includes('迟到旧档案专属分类Z'),
    }));
    assert.equal(stateAfter.activeId, newPid);
    assert.equal(stateAfter.panelHidden, true, '切档后旧学业面板关闭且不被旧响应重开');
    assert.equal(stateAfter.leaked, false, '切档后旧档案学业结果不显示');
    await page.click('[aria-controls="grabTasksPage"]');
    const callsAfterSwitchOpen = stub.state.academicCalls.length;
    await page.click('#openCatalogsButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1');
    assert.equal(stub.state.academicCalls.length, callsAfterSwitchOpen, '切档后打开目录页仍不自动查询学业');
    assert.deepEqual(jsErrors, []);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stub.close();
  }
});

test('学业完成查询 UI③：三档视口下目录独立、明细三栏与关窗后任务列表可用', async t => {
  const stub = await startStubServer();
  let browser = null;
  try {
    await stub.createProfile('学业布局测试', '009953');
    browser = await launchEdge(t);
    if (!browser) { await stub.close(); return; }
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(12000);
    await page.goto(stub.base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.activeProfileId);
    await page.click('#openCatalogsButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1');
    assert.equal(await page.locator('#catalogPage .ap-plan').count(), 0);

    for (const [w, h] of [[980, 680], [1280, 860], [2821, 1486]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(60);
      const sizes = await page.evaluate(() => {
        const r = s => document.querySelector(s).getBoundingClientRect();
        return {
          width: r('#catalogPage').width, pane: r('#pane1').width, tableHeight: r('.catalog-table-wrap').height,
          bottom: r('.catalog-table-wrap').bottom, right: r('#addCheckedCatalogRowsButton').right,
        };
      });
      assert.ok(sizes.width > sizes.pane * 0.95 && sizes.tableHeight > h * 0.3, `未查询时 ${w}x${h} 布局正常：${JSON.stringify(sizes)}`);
      assert.ok(sizes.bottom < h && sizes.right < w, `未查询时 ${w}x${h} 底部按钮在视口内：${JSON.stringify(sizes)}`);
    }
    assert.equal(stub.state.academicCalls.length, 0);
    await page.click('[aria-controls="grabTasksPage"]');
    stub.state.responder = () => ({ body: { ok: true, progress: {
      requiredCredits: 30, earnedCredits: 2, currentCredits: 0,
      nodes: [{ id: '1', name: '专业基础', requiredCredits: 30, earnedCredits: 2, currentCredits: 0,
        courses: [{ courseNumber: 'A', courseName: '虚构课程', credits: 2, status: '已通过' }] }],
    } } });
    for (const [width, height] of [[980, 680], [1280, 860], [2821, 1486]]) {
      await page.setViewportSize({ width, height });
      const before = await page.locator('#grabTaskTableScroll').boundingBox();
      await page.click('[aria-controls="creditsPage"]');
      await page.click('#academicProgressButton');
      await page.getByRole('button', { name: '查看学分计划' }).click();
      await page.waitForSelector('.ap-passed');
      const inlinePanel = await page.locator('#planningGroups').boundingBox();
      assert.ok(inlinePanel.width >= 300 && inlinePanel.height >= 200, JSON.stringify(inlinePanel));
      const [table, detail, passed] = await Promise.all(['.ap-scroll', '.ap-detail', '.ap-passed'].map(s => page.locator(s).boundingBox()));
      if (width <= 1200) {
        assert.ok(table.y + table.height <= detail.y + 1 && detail.y + detail.height <= passed.y + 1, '窄屏明细三栏竖向排列');
        for (const box of [table, detail, passed]) assert.ok(box.width >= 300 && box.height <= 281, JSON.stringify(box));
      } else {
        assert.ok(table.x + table.width <= detail.x && detail.x + detail.width <= passed.x, '宽屏明细三栏并排');
        assert.ok(passed.width >= 150, JSON.stringify(passed));
      }
      assert.ok(passed.width >= 200 && passed.x + passed.width <= width, '明细在面板内不越界 ' + JSON.stringify(passed));
      await page.click('[aria-controls="creditsPage"]');
      const close = await page.locator('#academicPanelClose').boundingBox();
      assert.ok(close.y >= 0 && close.x + close.width <= width);
      await page.click('#academicPanelClose');
      await page.click('[aria-controls="grabTasksPage"]');
      assert.deepEqual(await page.locator('#grabTaskTableScroll').boundingBox(), before);
      for (const id of ['#grabTaskTableScroll', '#grabHistoryTableScroll']) {
        const rect = await page.locator(id).boundingBox();
        assert.ok(rect.height >= 30 && rect.y + rect.height <= height, JSON.stringify({ width, height, id, rect }));
      }
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stub.close();
  }
});

test('学业本地存档入口不访问学校、关闭重开即时可见且主动刷新按计算时间更新', async t => {
  const stub = await startStubServer();
  let browser = null;
  try {
    const profileId = await stub.createProfile('本地存档甲', '009960');
    browser = await launchEdge(t);
    if (!browser) { await stub.close(); return; }
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(8000);
    const jsErrors = [];
    page.on('pageerror', e => jsErrors.push(e.message));
    stub.state.saved = { savedAt: '2026-12-21T02:00:00.000Z', progress: {
      requiredCredits: 160, earnedCredits: 88, currentCredits: 6, calculatedAt: '2026-09-16 14:31:43',
      categories: [{ name: '存档专属分类', requiredCredits: 20, earnedCredits: 10, currentCredits: 2 }],
    } };
    stub.state.responder = body => {
      if (body.preferSaved && stub.state.saved) return { status: 200, body: { ok: true, source: 'local', ...stub.state.saved } };
      const nextProgress = { ...stub.state.saved.progress, calculatedAt: '2026-09-20 10:00:00',
        categories: [{ name: '学校刷新后分类', requiredCredits: 20, earnedCredits: 18, currentCredits: 3 }] };
      stub.state.saved = { savedAt: '2026-12-22T03:00:00.000Z', progress: nextProgress };
      return { status: 200, body: { ok: true, savedAt: '2026-12-22T03:00:00.000Z', progress: nextProgress } };
    };
    await page.goto(stub.base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId);
    await page.click('[aria-controls="creditsPage"]');
    await page.click('#academicArchiveButton');
    await page.getByText('存档专属分类').first().waitFor();
    assert.match(await page.innerText('#academicProgressStatus'), /本地存档/);
    assert.match(await page.innerText('#academicProgressStatus'), /2026-09-16 14:31:43/);
    assert.equal(stub.state.academicCalls.length, 0, '本地存档入口只发 GET 不发学校查询 POST');
    await page.click('#academicPanelClose');
    assert.ok(await page.isHidden('#academicPanel'));

    await page.click('#academicProgressButton');
    await page.getByText('存档专属分类').first().waitFor();
    assert.equal(stub.state.academicCalls.length, 1);
    assert.deepEqual(stub.state.academicCalls[0].body, { profileId, preferSaved: true, includeDetails: true });
    await page.click('#academicRefreshButton');
    await page.getByText('学校刷新后分类').first().waitFor();
    assert.equal(stub.state.academicCalls.length, 2);
    assert.deepEqual(stub.state.academicCalls[1].body, { profileId, includeDetails: true });
    assert.match(await page.innerText('#academicProgressStatus'), /2026-09-20 10:00:00/);
    await page.click('#academicPanelClose');

    await page.click('#academicProgressButton');
    await page.getByText('学校刷新后分类').first().waitFor();
    assert.match(await page.innerText('#academicProgressStatus'), /本地存档/);
    assert.match(await page.innerText('#academicProgressStatus'), /2026-09-20 10:00:00/);
    assert.deepEqual(jsErrors, []);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stub.close();
  }
});
