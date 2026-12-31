'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { reconcileFromSources } = require('../public/lib/three-way-reconcile');

const publicDir = path.resolve(__dirname, '../public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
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

test('三方核算 record-only 口径：去重与英语二选一计入 recordEarned，不臆造方案差额', () => {
  const attempts = [
    { courseName: '高等数学II', courseCode: 'M1', credits: 3, term: '2025-2026-1', category: '基础必修课', passed: true },
    { courseName: '大学英语（高级）', courseCode: 'E1', credits: 3, term: '2025-2026-1', category: '通识教育必修课', passed: true },
    { courseName: '大学英语（中级）', courseCode: 'E2', credits: 3, term: '2025-2026-2', category: '通识教育必修课', passed: true },
    { courseName: '思想道德与法治', courseCode: 'T1', credits: 2, term: '2025-2026-1', category: '通识教育必修课', passed: false },
    { courseName: '思想道德与法治', courseCode: 'T1', credits: 2, term: '2026-2027-1', category: '通识教育必修课', passed: true },
  ];
  const result = reconcileFromSources({
    attempts,
    gradeYear: 2026,
    progress: { requiredCredits: 160, earnedCredits: 9, categories: [] },
  });
  assert.equal(result.source, 'record-only');
  assert.equal(result.totals.recordEarned, 8, '高数3 + 英语二选一计3 + 思修通过计一次2 = 8');
  assert.equal(result.totals.difference, null);
  assert.equal(result.totals.schoolEarned, 9);
  assert.equal(result.totals.schoolRequired, 160);
  assert.ok(result.items.some(item => item.code === 'english_exclusive_pair'));
  assert.ok(result.items.some(item => item.code === 'needs_recognition'));
});

function sampleProgram() {
  return {
    schemaVersion: 1,
    kind: 'curriculum-plan',
    programId: 'MOCK-PLAN-26',
    totalCredits: 12,
    requirements: [
      { id: 'r-math', name: '基础必修课', dimension: 'category', minCredits: 6, match: { category: ['基础必修课'] } },
      { id: 'r-eng', name: '通识教育必修课', dimension: 'category', minCredits: 6, match: { category: ['通识教育必修课'] } },
    ],
  };
}

function sampleSchoolAttempts() {
  return [
    { term: '2025-2026-1', courseCode: 'M1', courseName: '高等数学II', category: '基础必修课', credits: 3, passed: true, score: '88' },
    { term: '2025-2026-1', courseCode: 'E1', courseName: '大学英语（高级）', category: '通识教育必修课', credits: 3, passed: true, score: '90' },
    { term: '2025-2026-2', courseCode: 'E2', courseName: '大学英语（中级）', category: '通识教育必修课', credits: 3, passed: true, score: '85' },
    { term: '2025-2026-1', courseCode: 'T1', courseName: '思想道德与法治', category: '通识教育必修课', credits: 2, passed: false, score: '50' },
    { term: '2026-2027-1', courseCode: 'T1', courseName: '思想道德与法治', category: '通识教育必修课', credits: 2, passed: true, score: '80' },
  ];
}

async function startStubServer() {
  const profileA = { profileId: 'pa-mock', displayName: '虚构甲', accountId: '2026012345', courses: [] };
  const profileB = { profileId: 'pb-mock', displayName: '虚构乙', accountId: '2025019876', courses: [] };
  const state = {
    profiles: [profileA, profileB],
    activeProfileId: profileA.profileId,
    login: 'ok',
    gradeResult: { ok: true, attempts: sampleSchoolAttempts(), termScope: 'all' },
    savedByProfile: {
      [profileA.profileId]: {
        progress: {
          requiredCredits: 160, earnedCredits: 5, currentCredits: 4,
          categories: [
            { name: '基础必修课', requiredCredits: 40, earnedCredits: 5, currentCredits: 3 },
            { name: '通识教育必修课', requiredCredits: 20, earnedCredits: 0, currentCredits: 1 },
          ],
        },
        savedAt: '2026-12-29T08:00:00.000Z',
      },
    },
  };
  const sseClients = new Set();

  const buildState = () => {
    const active = state.profiles.find(p => p.profileId === state.activeProfileId) || null;
    return {
      settings: { dryRun: true, portal: 'standard', creditTerm: '2026-2027-1', termCredits: 0, termCreditLimit: 25 },
      courses: [], completed: [],
      runtime: { running: false, login: state.login },
      selectedCourses: [], syncedSelectionBatches: [],
      activeProfileId: state.activeProfileId || null,
      profile: active ? { ...active, maskedAccountId: '***' } : null,
      profiles: state.profiles.map(p => ({ ...p, maskedAccountId: '***' })),
      catalogs: [], presets: [], appointment: null, logs: [],
      hideDefaultWorkspace: false,
    };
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
    if (p === '/api/presets' && req.method === 'GET') return sendJson(200, { items: [] });
    if (p === '/api/catalogs' && req.method === 'GET') return sendJson(200, { items: [] });
    if (p === '/api/academic-progress' && req.method === 'GET') {
      const pid = u.searchParams.get('profileId');
      const saved = state.savedByProfile[pid] || null;
      return sendJson(200, saved ? { progress: saved.progress, savedAt: saved.savedAt } : { progress: null });
    }
    if (p === '/api/grade-history' && req.method === 'POST') {
      const body = await readBody();
      if (body.profileId !== state.activeProfileId) return sendJson(409, { error: '请核对当前档案' });
      if (body.preferSaved) return sendJson(200, { source: 'empty', attempts: [] });
      return sendJson(200, state.gradeResult);
    }
    const activate = /^\/api\/profiles\/([^/]+)\/activate$/.exec(p);
    if (activate && req.method === 'POST') {
      await readBody();
      state.activeProfileId = decodeURIComponent(activate[1]);
      const next = buildState();
      const frame = `event: state\ndata: ${JSON.stringify(next)}\n\n`;
      for (const client of sseClients) client.write(frame);
      return sendJson(200, next);
    }
    if (p.startsWith('/api/')) {
      if (req.method === 'GET') return sendJson(200, { items: [], presets: [], courses: [], completed: [] });
      return sendJson(200, {});
    }

    const rel = p === '/' ? '/index.html' : decodeURIComponent(p);
    const filePath = path.resolve(publicDir, '.' + rel);
    if (!filePath.startsWith(publicDir + path.sep) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(fs.readFileSync(filePath));
  });

  await listenBrowserSafe(server);
  return {
    base: 'http://127.0.0.1:' + server.address().port,
    state,
    close: async () => {
      for (const r of sseClients) { try { r.end(); } catch (_) {} }
      sseClients.clear();
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

test('学业情况页三方核算栏已删除，五表内部数据关联保留、学校刷新与切档隔离（#2140）', { timeout: 90_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge'); return; }

  const stub = await startStubServer();
  let browser = null;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(30000);
    page.setDefaultNavigationTimeout(30000);
    const errors = [];
    const dialogs = [];
    page.on('pageerror', err => errors.push('pageerror: ' + err.message));
    page.on('dialog', async d => { dialogs.push(d.message()); await d.dismiss(); });
    page.on('console', msg => {
      if (msg.type() === 'error' || /Content Security Policy|Refused to apply inline|Refused to execute inline/i.test(msg.text())) {
        errors.push('console: ' + msg.text());
      }
    });

    await page.goto(stub.base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.activeProfileId === 'pa-mock');
    assert.equal(await page.evaluate(() => typeof window.ThreeWayReconcile?.reconcileFromSources), 'function');

    await page.click('#workspaceNav [aria-controls="creditsPage"]');
    assert.equal(await page.locator('#threeWayBlock, #threeWayStatus, #threeWayResult, #auditPreview, #auditFile, #programOpen, #programFile, #academicArchiveButton').count(), 0, '三方核算与学分核算整栏 DOM 已删除');
    assert.equal(await page.locator('#creditsPage #openCreditsButton, #creditsPage #creditBudget, #creditsPage #readTimetableCredits').count(), 0, '学业页不再放读取学分控件');
    assert.equal(await page.locator('#timetablePage #readTimetableCredits').count(), 0, '课表页不再放读取学分按钮');
    assert.deepEqual(await page.locator('#creditsPage .academic-query-block button').allTextContents(), [
      '查询学业情况', '查询历次成绩', '导入教务系统成绩xlsx',
    ]);

    // 打开学业页自动本地预载：不弹学业面板，五表与简短状态直接可用
    await page.waitForFunction(() => document.getElementById('academicBriefStatus')?.textContent.includes('本机已载入'));
    assert.equal(await page.isHidden('#academicPanel'), true, '自动本地预载不弹额外学校统计面板');
    assert.equal(await page.locator('#gradeHistoryTable').count(), 1);

    // 顶部「查询历次成绩」直接向学校刷新
    await page.click('#gradeHistoryButton');
    await page.locator('#gradeHistoryStatus').filter({ hasText: '教务读取' }).waitFor();
    assert.equal(await page.locator('#gradeHistoryTable tbody tr:not(.gv-empty-row)').count(), 5);
    await page.waitForFunction(() => document.getElementById('academicBriefStatus')?.textContent.includes('教务读取 5 条'));

    for (const key of ['passed', 'detail', 'best', 'program']) {
      await page.click(`[data-grade-view-tab="${key}"]`);
      assert.ok(await page.locator('#gradeViewPanel .gv-filter-btn').count() > 0, `${key} 表支持列头筛选`);
    }
    await page.click('[data-grade-view-tab="matrix"]');
    assert.equal(await page.locator('#gradeMatrixTable .gv-filter-btn').count(), 0, '二维表无列筛选');

    for (const [width, height] of [[980, 680], [1280, 860], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      const overflow = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth - innerWidth,
        page: document.getElementById('creditsPage').scrollWidth - document.getElementById('creditsPage').clientWidth,
      }));
      assert.ok(overflow.doc <= 1 && overflow.page <= 1, `学业页 ${width}x${height} 不横向溢出: ${JSON.stringify(overflow)}`);
    }

    // 切档隔离：旧档案成绩与学业汇总清空，不残留到档案 B
    await page.selectOption('#profileSelect', 'pb-mock');
    await page.waitForFunction(() => window.jnuWorkbench.state.activeProfileId === 'pb-mock');
    await page.waitForFunction(() => document.getElementById('academicBriefStatus')?.textContent.includes('暂无本机存档'));
    await page.waitForFunction(() => document.getElementById('academicBriefStatus')?.textContent.includes('成绩：未载入'));
    await page.click('[data-grade-view-tab="detail"]');
    assert.doesNotMatch(await page.innerText('#gradeHistoryTable'), /高等数学II|大学英语/);
    assert.doesNotMatch(await page.innerText('#academicBriefStatus'), /教务读取 5 条/);

    assert.equal(dialogs.length, 0, '全程无 alert/confirm 原生弹窗');
    assert.ok(await page.isHidden('#modalBackdrop'), '全程不打开模态框');
    assert.deepEqual(errors, [], '无 pageerror 或 CSP 报错: ' + errors.join('\n'));
  } finally {
    if (browser) await browser.close();
    await stub.close();
  }
});
