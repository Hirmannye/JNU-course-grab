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
    if (p === '/api/catalogs' && req.method === 'GET') return sendJson(200, { items: state.catalogs || [] });
    if (p === '/api/catalogs/demo') return sendJson(200, { catalog: state.catalogs[0] });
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
    if (p === '/api/academic-progress' && req.method === 'POST') {
      const body = await readBody();
      state.academicCalls.push({ method: req.method, body });
      const out = state.responder(body) || {};
      if (out.delayMs) await new Promise(r => setTimeout(r, out.delayMs));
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

test('工作台四页键盘切换、114 文件只读预览与切档清理', async t => {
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
    await page.waitForSelector('#recordOpen');
    assert.equal(await page.textContent('#auditPreview'), '');
    await page.setInputFiles('#recordFile', file(record));
    await page.waitForSelector('#auditPreview table');
    assert.deepEqual(await page.locator('#auditPreview .stat-box b').allTextContents(), ['100', '3', '3', '97']);
    assert.match(await page.textContent('#auditPreview'), /基础必修/);
    assert.doesNotMatch(await page.textContent('#auditPreview'), /private-id/);
    assert.equal(await page.isHidden('#recordOpen'), true);
    await nav.nth(2).press('Space');
    await page.setInputFiles('#planFile', file(plan));
    await page.waitForSelector('#planPreview table');
    assert.match(await page.textContent('#planPreview'), /【占位】<img>待定/);
    assert.equal(await page.locator('#planPreview img').count(), 0);
    assert.equal(await page.locator('#planningMatchButton').isDisabled(), true);
    for (const [width, height] of [[980, 680], [1280, 860], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      for (const target of ['profilesPage', 'creditsPage', 'planningPage', 'tasksPage']) {
        await page.click('[aria-controls="' + target + '"]');
        assert.equal(await page.getAttribute('#workspaceNav [aria-current]', 'aria-controls'), target);
        assert.ok(await page.isVisible('#' + target));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
          document.documentElement.scrollHeight <= innerHeight &&
          [...document.querySelectorAll('.workspace-page:not([hidden]), .workspace-nav')].every(el => el.scrollWidth <= el.clientWidth)));
      }
    }
    assert.deepEqual(posts, []);
    assert.equal(stub.state.academicCalls.length, 0);
    await nav.nth(2).click();
    await page.click('#planClear');
    assert.equal(await page.textContent('#planPreview'), '');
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
    await nav.first().click();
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

test('学业完成查询 UI①：显式手动查询不自动请求、学校三项汇总与一级分类、null 未知、无本地副本', async t => {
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
      { id: '4', parentId: '1', name: '历史类', requiredCredits: 1, earnedCredits: 1, currentCredits: 0, courses: [] },
      { id: '5', parentId: '1', name: '艺术素养', requiredCredits: 2, earnedCredits: 2, currentCredits: 0, courses: [] },
    ];
    stub.state.presets = presets;
    stub.state.catalogs = [catalog, { ...catalog, catalogId: 'partial', complete: false }];
    stub.state.responder = ({ includeDetails }) => ({
      status: 200,
      body: {
        ok: true,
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
    await page.waitForTimeout(200);

    assert.equal(await page.locator('#academicProgressButton').textContent(), '学业完成查询');
    assert.equal(await page.locator('#academicProgressBox').isHidden(), true, '未点击查询前结果面板隐藏不占高度');
    assert.equal(stub.state.academicCalls.length, 0, '打开弹窗与加载批次不自动调用学业完成查询接口');
    assert.equal(await page.locator('#modalBody #academicProgressButton').count(), 0);
    await page.click('#modalCloseButton');
    await page.click('[aria-controls="creditsPage"]');
    assert.equal(stub.state.academicCalls.length, 0);
    await page.click('#academicProgressButton');
    await page.waitForSelector('#academicProgressBox[data-status="ok"]', { state: 'visible' });
    assert.equal(stub.state.academicCalls.length, 1, '点击按钮发起且只发起 1 次显式查询');
    assert.equal(stub.state.academicCalls[0].method, 'POST');
    assert.deepEqual(Object.keys(stub.state.academicCalls[0].body), ['profileId'], '请求体仅 { profileId }');
    assert.equal(stub.state.academicCalls[0].body.profileId, profileId);

    const metricVal = key => page.locator(`[data-metric="${key}"] .ap-metric-value`).textContent();
    assert.match(await page.locator('#academicProgressStatus').textContent(), /学校上次计算时间 2026-12-20 12:00:00/);
    assert.equal(await metricVal('required'), '160');
    assert.equal(await metricVal('earned'), '95.5');
    assert.equal(await metricVal('current'), '12');
    assert.equal(await page.locator('[data-metric="current"] .ap-metric-label').textContent(), '本学期已选');

    const catRow = page.locator('tr[data-cat-name="通识<实验>选修"]');
    assert.equal(await catRow.count(), 1);
    assert.equal(await catRow.locator('.ap-cat-req').textContent(), '20');
    assert.equal(await catRow.locator('.ap-cat-earned').textContent(), '未知');
    assert.equal(await catRow.locator('.ap-cat-current').textContent(), '未知', 'null 显示未知而非 0');
    assert.equal(await page.locator('tr[data-cat-name="公共必修"] .ap-cat-earned').textContent(), '35');

    const boxText = await page.locator('#academicProgressBox').textContent();
    assert.ok(!boxText.includes('不应显示的学生姓名XYZ') && !boxText.includes('999888777666') && !boxText.includes('secret-should-never-show'), '非白名单身份/凭据字段不渲染');
    assert.equal(await page.locator('#academicProgressBox script, #academicProgressBox style').count(), 0);

    // 精简口径：仅学校 3 项汇总与分类表，不重复本地“本批次已选”副本或下拉
    assert.equal(await page.locator('#academicProgressBox .ap-metric').count(), 3, '只有要求/已修/本学期已选 3 个学校汇总卡片');
    assert.equal(await page.locator('#academicLocalTypeSelect, #academicLocalBatchText, .ap-local-batch').count(), 0, '不包含本地副本下拉或本地合计行');
    assert.equal(stub.state.academicCalls.length, 1, '查看汇总分类不发额外请求');

    await page.click('#academicDetailsButton');
    await page.waitForSelector('.ap-scroll tbody');
    assert.deepEqual(stub.state.academicCalls[1].body, { profileId, includeDetails: true });
    assert.equal(await page.locator('#academicPreset option').count(), 2);
    assert.equal(await page.locator('#academicCatalog option').count(), 2);
    assert.match(await page.innerText('.ap-plan-info'), /预选首选 1 门 · 2 分/);
    assert.match(await page.innerText('.ap-detail'), /刚好补齐.*需重修/s);
    await page.selectOption('#academicCatalog', 'demo');
    await page.getByText('目录推荐 · 1 门').waitFor();
    assert.match(await page.innerText('.ap-detail'), /乙老师/);
    assert.doesNotMatch(await page.innerText('.ap-detail'), /已满老师/);
    await page.selectOption('#academicPreset', '');
    assert.match(await page.innerText('.ap-plan-info'), /预选首选 0 门/);
    await page.selectOption('#academicFilter', '已达标');
    assert.deepEqual(await page.locator('.ap-scroll button').allInnerTexts().then(items => items.map(s => s.trim())), ['历史类', '艺术素养']);
    await page.selectOption('#academicFilter', '知识群');
    assert.match(await page.innerText('.ap-detail'), /按上级「公共课」/);
    await page.selectOption('#academicFilter', '必修');
    await page.setInputFiles('#academicRecord', { name: 'record.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
      kind: 'student-academic-record', schemaVersion: 1, recordId: 'sample', attempts: [
        { courseCode: 'B', courseName: '虚构乙', credits: 2, passed: true },
        { courseCode: 'A', courseName: '虚构甲', credits: 2, passed: false, score: 50 },
        { courseName: '虚构丙', credits: 1, passed: false, score: 45 },
      ],
    })) });
    await page.getByText('移除成绩参考').waitFor();
    assert.match(await page.innerText('.ap-detail'), /已修 · 1 门/);
    assert.match(await page.innerText('.ap-detail'), /114 未通过，核对重修.*虚构甲/s);
    assert.doesNotMatch(await page.innerText('.ap-detail'), /需重修/);
    assert.match(await page.textContent('.ap-plan-info'), /虚构丙.*核对重修.*缺课号/);
    await page.getByText('移除成绩参考').click();
    assert.match(await page.innerText('.ap-detail'), /需重修/);
    await page.click('#modalCloseButton');

    await page.click('#academicProgressCloseButton');
    assert.equal(await page.locator('#academicProgressBox').isHidden(), true);
    assert.deepEqual(jsErrors, []);
    assert.deepEqual(cspErrors.filter(x => /Content Security Policy|Refused to/.test(x)), [], `无 CSP 违规：${cspErrors.join(' | ')}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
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
      await page.click('#academicDetailsButton');
      await page.waitForSelector('.ap-scroll tbody');
    };
    await open();
    assert.match(await page.innerText('.ap-plan-info'), /选课学期 剩余 2 分/);
    await page.selectOption('#academicPreset', '');
    assert.match(await page.innerText('.ap-detail'), /刚好补齐.*在读已选 · 1 门.*虚构甲.*候选（含下级） · 1 门.*虚构乙/s);
    await page.selectOption('#academicPreset', 'plan');
    assert.match(await page.innerText('.ap-detail'), /刚好补齐.*在读已选 · 1 门/s);
    assert.doesNotMatch(await page.innerText('.ap-detail'), /预设首选 ·|已修 ·/);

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
    assert.doesNotMatch(await page.innerText('.ap-detail'), /在读已选 ·|已修 ·/);

    // 已同步且结果为空时，预设和目录旧标记都不能让 A、B 重新成为已选。
    progress.currentTerm = term;
    stub.state.creditSettings.termCredits = 0;
    stub.state.selected = [];
    stub.state.synced = ['batch'];
    stub.state.presets[0].batchCode = 'batch';
    stub.state.catalogs = [{ catalogId: 'demo', term, batchCode: 'batch', complete: true, rows: [
      { courseNumber: 'B', teachingClassId: 'TB', courseName: '虚构乙', credits: 2, selected: true,
        teachingPlace: '1-16周 星期二 第1-2节 虚设B', canSelect: true },
    ] }];
    await open();
    assert.match(await page.innerText('.ap-plan-info'), /选课学期 剩余 2 分/);
    await page.selectOption('#academicCatalog', 'demo');
    await page.getByText('目录推荐 · 1 门').waitFor();
    assert.match(await page.innerText('.ap-detail'), /预设首选 · 1 门.*虚构甲.*目录推荐 · 1 门.*虚构乙/s);
    assert.doesNotMatch(await page.innerText('.ap-detail'), /在读已选 ·/);
  } finally {
    if (browser) await browser.close();
    await stub.close();
  }
});

test('学业完成查询 UI②：{error} 失败、全 null 未知、切档/收起丢弃迟到响应且不自动补查', async t => {
  const stub = await startStubServer();
  let browser = null;
  try {
    await stub.createProfile('学业测试乙', '009951');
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
    await page.waitForSelector('#academicProgressBox[data-status="error"]', { state: 'visible' });
    assert.match(await page.locator('#academicProgressBox .ap-error-text').textContent(), /学业完成查询页未就绪（模拟）/);
    assert.match(await page.locator('#academicProgressStatus').getAttribute('title'), /\/api\/academic-progress/);
    assert.match(await page.locator('#academicProgressStatus').getAttribute('title'), /HTTP 409/);

    stub.state.responder = () => ({ status: 200, body: { error: '学校返回业务错误码 code=0' } });
    await page.click('#academicProgressButton');
    await page.waitForFunction(() => {
      const box = document.getElementById('academicProgressBox');
      return box && box.dataset.status === 'error' && box.textContent.includes('code=0');
    });

    stub.state.responder = () => ({ status: 200, body: { ok: true, progress: { requiredCredits: null, earnedCredits: null, currentCredits: null, categories: [] } } });
    await page.click('#academicProgressButton');
    await page.waitForSelector('#academicProgressBox[data-status="ok"]', { state: 'visible' });
    for (const key of ['required', 'earned', 'current']) assert.equal(await page.locator(`[data-metric="${key}"] .ap-metric-value`).textContent(), '未知');
    assert.match(await page.locator('#academicProgressCategories').textContent(), /未返回分类明细/);

    // 收起丢弃迟到响应
    stub.state.responder = () => ({ status: 200, delayMs: 600, body: { ok: true, progress: { requiredCredits: 99, earnedCredits: 1, currentCredits: 1, categories: [{ name: '迟到关窗分类', requiredCredits: 99, earnedCredits: 1, currentCredits: 1 }] } } });
    await page.click('#academicProgressButton');
    await page.waitForTimeout(100);
    await page.click('#academicProgressCloseButton');
    await page.waitForTimeout(800);
    assert.equal(await page.locator('#academicProgressBox').isHidden(), true);
    assert.equal(await page.textContent('#academicProgressBox'), '');

    await page.click('[aria-controls="tasksPage"]');
    await page.click('#openCatalogsButton');
    await page.waitForSelector('#liveCatalogBatchSelect');
    const callsBeforeReopen = stub.state.academicCalls.length;
    await page.waitForTimeout(250);
    assert.equal(stub.state.academicCalls.length, callsBeforeReopen, '重开目录弹窗不自动查学业');
    await page.click('#modalCloseButton');

    stub.state.responder = () => ({ status: 200, delayMs: 700, body: { ok: true, progress: { requiredCredits: 180, earnedCredits: 10, currentCredits: 1, categories: [{ name: '迟到旧档案专属分类Z', requiredCredits: 180, earnedCredits: 10, currentCredits: 1 }] } } });
    await page.click('[aria-controls="creditsPage"]');
    await page.click('#academicProgressButton');
    await page.waitForTimeout(120);
    const newPid = await stub.createProfile('切档后新学业档案', '009952');
    await page.waitForTimeout(1000);
    const stateAfter = await page.evaluate(() => ({
      activeId: window.jnuWorkbench.state?.activeProfileId,
      modalClosed: document.getElementById('modalBackdrop').classList.contains('hidden'),
      leaked: document.body.textContent.includes('迟到旧档案专属分类Z'),
    }));
    assert.equal(stateAfter.activeId, newPid);
    assert.equal(stateAfter.modalClosed, true, '切档后旧弹窗关闭且不被旧响应重开');
    assert.equal(stateAfter.leaked, false, '切档后旧档案学业结果不显示');
    assert.equal(await page.locator('#academicProgressBox').isHidden(), true);
    assert.equal(await page.textContent('#academicProgressBox'), '');

    await page.click('[aria-controls="tasksPage"]');
    await page.click('#openCatalogsButton');
    await page.waitForSelector('#liveCatalogBatchSelect');
    const callsAfterSwitchOpen = stub.state.academicCalls.length;
    await page.waitForTimeout(300);
    assert.equal(stub.state.academicCalls.length, callsAfterSwitchOpen, '切档后打开弹窗仍不自动查询学业');
    assert.deepEqual(jsErrors, []);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stub.close();
  }
});

test('学业完成查询 UI③：三档视口下目录独立，切页保留查询结果与任务表', async t => {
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
    assert.equal(await page.locator('#modalBody #academicProgressBox').count(), 0);

    for (const [w, h] of [[980, 680], [1280, 860], [2821, 1486]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(60);
      const sizes = await page.evaluate(() => {
        const r = s => document.querySelector(s).getBoundingClientRect();
        return {
          width: r('.modal-box').width, tableHeight: r('.catalog-table-wrap').height,
          bottom: r('#basketApplyTasksButton').bottom, right: r('#addCheckedCatalogRowsButton').right,
        };
      });
      assert.ok(sizes.width > w * 0.9 && sizes.tableHeight > h * 0.3, `未查询时 ${w}x${h} 布局正常：${JSON.stringify(sizes)}`);
      assert.ok(sizes.bottom < h && sizes.right < w, `未查询时 ${w}x${h} 底部按钮在视口内：${JSON.stringify(sizes)}`);
    }
    assert.equal(stub.state.academicCalls.length, 0);
    await page.click('#modalCloseButton');
    await page.click('[aria-controls="creditsPage"]');
    await page.click('#academicProgressButton');
    await page.waitForSelector('#academicProgressSummary .ap-metric');
    for (const [width, height] of [[980, 680], [1280, 860], [2821, 1486]]) {
      await page.setViewportSize({ width, height });
      await page.click('[aria-controls="creditsPage"]');
      const close = await page.locator('#academicProgressCloseButton').boundingBox();
      assert.ok(close.y >= 0 && close.x + close.width <= width);
      await page.click('[aria-controls="tasksPage"]');
      assert.equal(stub.state.academicCalls.length, 1);
      for (const id of ['#taskTableScroll', '#historyTableScroll']) {
        const rect = await page.locator(id).boundingBox();
        assert.ok(rect.height >= 30 && rect.y + rect.height <= height, JSON.stringify({ width, height, id, rect }));
      }
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stub.close();
  }
});
