'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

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

const COURSES = [
  { courseName: '高等数学II', courseCode: 'M1', teacher: '虚构教师', place: '番禺A101', weeks: '1-16周', weekday: 1, startSection: 1, endSection: 2, credits: 3 },
  { courseName: '大学英语', courseCode: 'E1', teacher: '虚构教师二', place: '番禺B202', weeks: '1-8周', weekday: 3, startSection: 3, endSection: 4, credits: 3 },
];

test('课表 403 HTTP 仅对 TIMETABLE_FORBIDDEN 透传 code/stage/fallback，保留校验且不改写本地存档', async t => {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-tt403-http-'));
  process.env.JNU_RUNTIME_DIR = runtime;
  for (const rel of ['../src/server', '../src/store', '../src/profile']) {
    try { delete require.cache[require.resolve(rel)]; } catch (_) {}
  }
  const { startServer } = require('../src/server');
  const service = await startServer(0);
  t.after(async () => {
    await service.shutdown();
    fs.rmSync(runtime, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + service.port;
  const post = (route, body) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json() }));
  const made = await post('/api/profiles', { displayName: '课表403透传虚构档案', accountId: '009933' });
  const profileId = made.body.activeProfileId;
  const read = extra => post('/api/school-timetable', { profileId, ...extra });

  service.agent.readSchoolTimetable = async () => ({ ok: true, term: '2025-2026-1', courses: COURSES });
  assert.equal((await read({})).status, 200);

  for (const stage of ['entry', 'switch-term']) {
    service.agent.readSchoolTimetable = async () => ({
      ok: false,
      code: 'TIMETABLE_FORBIDDEN',
      error: stage === 'entry' ? '进入课表被学校拒绝（403 · 进入课表阶段）' : '切换到历史学期后被学校拒绝（403 · 切换学期阶段）：已保留上一次课表存档',
      stage,
      fallback: 'timetable-archive',
    });
    const res = await read({ term: '2025-2026-1' });
    assert.equal(res.status, 409);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.code, 'TIMETABLE_FORBIDDEN');
    assert.equal(res.body.stage, stage);
    assert.equal(res.body.fallback, 'timetable-archive');
    assert.match(res.body.error, /403/);
    assert.equal(res.body.courses, undefined, '403 不回传课程列表');
  }

  service.agent.readSchoolTimetable = async () => ({ ok: false, code: 'NEED_LOGIN', retryable: true, error: '需要完成统一认证后继续读取课表' });
  const needLogin = await read({});
  assert.equal(needLogin.status, 409);
  assert.equal('fallback' in needLogin.body, false, 'NEED_LOGIN 不透传 fallback');
  assert.equal('stage' in needLogin.body, false, 'NEED_LOGIN 不透传 stage');

  service.agent.readSchoolTimetable = async () => ({ ok: false, error: '普通读取失败' });
  const generic = await read({ term: '2025-2026-1' });
  assert.equal(generic.status, 409);
  assert.deepEqual(generic.body, { ok: false, error: '普通读取失败' }, '非 TIMETABLE_FORBIDDEN 不附带透传字段');

  const wrongProfile = await post('/api/school-timetable', { profileId: 'not-active' });
  assert.equal(wrongProfile.status, 409, '非当前档案仍拒绝');
  assert.deepEqual((await read({ preferSaved: true, term: '2025-2026-1' })).body.courses, COURSES, '失败不覆盖本地存档');
});

async function openPanelEnv(t) {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge'); return null; }
  const rootDir = path.join(__dirname, '..');
  const files = {
    '/course-rules.js': path.join(rootDir, 'public/lib/course-rules.js'),
    '/lib/timetable.js': path.join(rootDir, 'public/lib/timetable.js'),
    '/timetable-panel.js': path.join(rootDir, 'public/lib/timetable-panel.js'),
    '/timetable.css': path.join(rootDir, 'public/timetable.css'),
  };
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:"><link rel="stylesheet" href="/timetable.css"></head><body>
  <dialog id="timetableDialog"><div class="schedule-filters"><label><input type="checkbox" value="selected" checked>本期已选</label><label><input type="checkbox" value="tasks">活动已选</label><label><input type="checkbox" value="preset">选课预设</label><label><input type="checkbox" value="past">过往学期</label><input type="checkbox" id="timetablePrimaryOnly"></div>
  <select id="timetableTerm"></select><select id="timetableWeek"></select><select id="timetablePreset"></select>
  <button id="readSchoolTimetable">读取教务课表</button><button id="exportTimetableButton">导出</button><button id="printTimetableButton">打印</button><button id="closeTimetableButton">关闭</button>
  <span id="timetableStatus"></span><div class="schedule-scroll"><h2 id="timetablePrintTitle"></h2><div id="timetableView"></div><div id="timetableUnscheduled"></div></div></dialog>
  <script src="/course-rules.js"></script><script src="/lib/timetable.js"></script><script src="/timetable-panel.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (req.url === '/' || req.url.startsWith('/?')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (files[req.url]) { res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(files[req.url])); return; }
    res.writeHead(404); res.end('not found');
  });
  await listenBrowserSafe(server);
  let browser = null;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error' || /Content Security Policy|Refused to/i.test(m.text())) errors.push('console: ' + m.text()); });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
    return {
      page,
      errors,
      close: async () => {
        await browser?.close().catch(() => {});
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      },
    };
  } catch (error) {
    await browser?.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    throw error;
  }
}

function envSetup({ stage = 'entry', mode = 'archive', holdTerm = '', withArchiveMissing = false }) {
  const year = new Date().getFullYear();
  const termA = `${year}-${year + 1}-1`;
  const termB = `${year}-${year + 1}-2`;
  const rowA = { courseNumber: '01001', teachingClassId: 'TC-A', term: termA, batchCode: 'B1', courseName: '目标学期存档课', credits: 2, teachingPlace: '1-16周 星期一 第1-2节 A101' };
  const rowB = { courseNumber: '02002', teachingClassId: 'TC-B', term: termB, batchCode: 'B1', courseName: '另一学期存档课', credits: 3, teachingPlace: '1-16周 星期二 第3-4节 B202' };
  window.__schoolCalls = [];
  window.__pastCalls = 0;
  window.__releaseArchive = null;

  let archives = { [termA]: [rowA] };
  if (mode === 'past') archives = {};
  if (mode === 'no-target' || mode === 'race') archives = { [termB]: [rowB] };
  if (withArchiveMissing) {
    archives[termA] = [
      rowA,
      { courseNumber: '01002', teachingClassId: 'TC-A2', term: termA, batchCode: 'B1', courseName: '存档缺时间课', credits: 2, teachingPlace: '' },
      { courseNumber: '01003', teachingClassId: '', term: termA, batchCode: 'B1', courseName: '存档缺班号课', credits: 1.5, teachingPlace: '' },
    ];
    archives[termB] = [rowB];
  }
  window.__setArchive = (t, rows) => { archives[t] = rows; };
  window.__schoolMode = 'forbid';
  window.__schoolRows = null;

  const pastPool = mode === 'past'
    ? [
      { term: termA, courseNumber: 'H101', teachingClassId: 'TH1', courseName: '目标学期推算排课课', credits: 2, teachingPlace: '1-16周 星期三 第3-4节 C301', scheduleMissing: false },
      { term: termA, courseNumber: 'H102', teachingClassId: '', courseName: '目标学期推算未排课', credits: 1.5, teachingPlace: '', scheduleMissing: true },
      { term: termB, courseNumber: 'H201', teachingClassId: 'TH2', courseName: '别期推算排课课', credits: 2, teachingPlace: '1-16周 星期四 第1-2节 D202', scheduleMissing: false },
      { term: termB, courseNumber: 'H202', teachingClassId: '', courseName: '别期未排课混入检查', credits: 2, teachingPlace: '', scheduleMissing: true },
    ]
    : mode === 'no-target'
      ? [{ term: termB, courseNumber: 'H201', teachingClassId: 'TH2', courseName: '仅别期有的课', credits: 2, teachingPlace: '1-16周 星期四 第1-2节 D202', scheduleMissing: false }]
      : [];

  const api = (url, method, body) => {
    if (url !== '/api/school-timetable') return Promise.resolve({ catalog: {} });
    window.__schoolCalls.push(body);
    if (!body.preferSaved) {
      if (window.__schoolMode === 'ok') {
        const target = body.term || termA;
        return Promise.resolve({ ok: true, source: 'school', term: target, courses: (window.__schoolRows || [rowA]).map(r => ({ ...r, term: target })), savedAt: '2026-12-31T02:00:00.000Z', terms: Object.keys(archives) });
      }
      if (mode === 'generic-error') {
        const err = new Error('网络连接中断（模拟）');
        err.status = 500;
        err.body = { ok: false, error: err.message };
        return Promise.reject(err);
      }
      const msg = stage === 'switch-term' ? '切换到历史学期后被学校拒绝（403 · 切换学期阶段）：已保留上一次课表存档' : '进入课表被学校拒绝（403 · 进入课表阶段）';
      const err = new Error(msg);
      err.status = 409;
      err.body = { ok: false, code: 'TIMETABLE_FORBIDDEN', stage, fallback: 'timetable-archive', error: msg };
      return Promise.reject(err);
    }
    const key = body.term || termA;
    const rows = archives[key] || [];
    const respond = () => ({ ok: true, source: rows.length ? 'local' : 'empty', term: key, courses: rows, savedAt: rows.length ? '2026-12-30T02:00:00.000Z' : null, terms: Object.keys(archives) });
    if (holdTerm && body.term === holdTerm) {
      return new Promise(resolve => {
        window.__releaseArchive = () => { window.__releaseArchive = null; resolve(respond()); };
      });
    }
    return Promise.resolve(respond());
  };
  const workbench = {
    state: {
      activeProfileId: 'p1',
      profile: { accountId: (year - 2) + '000001' },
      runtime: { login: 'ok' },
      presets: [],
      settings: {},
      timetableSelectedCourses: [],
      courses: [],
      catalogs: [],
    },
    loadedCatalogs: new Map(),
    pastTermCourses: [],
  };
  if (pastPool.length) {
    workbench.loadPastTermCourses = async () => {
      window.__pastCalls += 1;
      workbench.pastTermCourses = pastPool.map(r => ({ ...r }));
    };
  }
  window.__workbench = workbench;
  window.__panel = window.createTimetablePanel(workbench, { api, downloadFn: () => {} });
  window.__panel.open('selected');
  return { termA, termB };
}

test('课表 entry 与 switch-term 两种 403 均优先回退目标学期本地存档并严格隔离学期（浏览器严格 CSP）', { timeout: 60_000 }, async t => {
  for (const stage of ['entry', 'switch-term']) {
    const env = await openPanelEnv(t);
    if (!env) return;
    try {
      const { termA } = await env.page.evaluate(envSetup, { stage, mode: 'archive' });
      await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('目标学期存档课'));
      await env.page.click('#readSchoolTimetable');
      await env.page.waitForFunction(() => document.getElementById('timetableStatus')?.textContent.includes('学校读取失败，正在显示本地存档'));
      assert.equal(await env.page.inputValue('#timetableTerm'), termA);
      assert.match(await env.page.innerText('#timetableStatus'), /非学校最新课表.*403/);
      assert.equal(await env.page.evaluate(() => document.getElementById('timetableStatus').classList.contains('red')), false);
      assert.match(await env.page.innerText('#timetableView'), /目标学期存档课/);
      assert.doesNotMatch(await env.page.innerText('#timetableView'), /另一学期存档课/);
      const calls = await env.page.evaluate(() => window.__schoolCalls);
      assert.equal(calls.at(-2).preferSaved, false, stage + ' 先向学校读取');
      assert.equal(calls.at(-1).preferSaved, true, stage + ' 随后只读本机存档');
      assert.equal(calls.at(-1).term, termA);
      assert.deepEqual(env.errors, [], '零 pageerror / CSP 报错: ' + env.errors.join(' | '));
    } finally {
      await env.close();
    }
  }
});

test('课表两种 403 无本机存档时回退目标学期过往课程与未排课，严格不混入其他学期（浏览器严格 CSP）', { timeout: 60_000 }, async t => {
  for (const stage of ['entry', 'switch-term']) {
    const env = await openPanelEnv(t);
    if (!env) return;
    try {
      const { termA } = await env.page.evaluate(envSetup, { stage, mode: 'past' });
      await env.page.waitForFunction(() => document.getElementById('timetableTerm').options.length > 1);
      assert.equal(await env.page.inputValue('#timetableTerm'), termA);
      await env.page.click('#readSchoolTimetable');
      await env.page.waitForFunction(() => document.getElementById('timetableStatus')?.textContent.includes('依据历史课程推算'));
      assert.equal(await env.page.inputValue('#timetableTerm'), termA, '目标学期保持不被改成别期');
      assert.match(await env.page.innerText('#timetableStatus'), /非学校课表.*403/);
      assert.equal(await env.page.evaluate(() => document.getElementById('timetableStatus').classList.contains('red')), false);
      assert.equal(await env.page.isChecked('input[value="past"]'), true);
      assert.equal(await env.page.isChecked('input[value="selected"]'), false);
      assert.match(await env.page.innerText('#timetableView'), /目标学期推算排课课/);
      assert.doesNotMatch(await env.page.innerText('#timetableView'), /别期推算排课课|别期未排课混入检查/);
      assert.match(await env.page.innerText('#timetableUnscheduled'), /目标学期推算未排课/);
      assert.doesNotMatch(await env.page.innerText('#timetableUnscheduled'), /别期未排课混入检查|别期推算排课课/, '未排课列表也只含目标学期');
      assert.equal(await env.page.evaluate(() => window.__pastCalls), 1, '调用一次本地过往课程推算，不写回教务存档');
      assert.deepEqual(env.errors, [], '零 pageerror / CSP 报错: ' + env.errors.join(' | '));
    } finally {
      await env.close();
    }
  }
});

test('课表 403 目标学期无本地与过往课程时禁止拿有数据的别期冒充；空目标学期同理', { timeout: 60_000 }, async t => {
  const env = await openPanelEnv(t);
  if (!env) return;
  try {
    const { termA, termB } = await env.page.evaluate(envSetup, { stage: 'switch-term', mode: 'no-target' });
    await env.page.waitForFunction(() => document.getElementById('timetableTerm').options.length > 1);
    // 初始 termA 本机无本地存档、过往只有 termB 数据；termB 有本地存档，证明程序不是全局无数据而是拒绝跨期顶替
    assert.equal(await env.page.inputValue('#timetableTerm'), termA);
    await env.page.click('#readSchoolTimetable');
    await env.page.waitForFunction(() => document.getElementById('timetableStatus')?.classList.contains('red'));
    assert.match(await env.page.innerText('#timetableStatus'), /403/);
    assert.equal(await env.page.inputValue('#timetableTerm'), termA, '不切换到别的学期');
    assert.doesNotMatch(await env.page.innerText('#timetableView'), /仅别期有的课|另一学期存档课/);
    assert.equal(await pageDisabled(env.page), false, '报错后按钮恢复可用');
    let calls = await env.page.evaluate(() => window.__schoolCalls);
    assert.ok(calls.filter(c => c.preferSaved).every(c => c.term === termA || c.term === ''), '回退只查目标学期 termA 本机存档，未查别期存档');

    // 对照：切到确实有本地存档的 termB 再点学校读取，能正常回退 termB 本地存档
    await env.page.selectOption('#timetableTerm', termB);
    await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('另一学期存档课'));
    await env.page.click('#readSchoolTimetable');
    await env.page.waitForFunction(() => document.getElementById('timetableStatus')?.textContent.includes('学校读取失败，正在显示本地存档'));
    assert.equal(await env.page.inputValue('#timetableTerm'), termB);
    assert.match(await env.page.innerText('#timetableView'), /另一学期存档课/);

    // 目标学期为空（'' 选项）时不拿任何学期顶替，也不发起本地存档回退
    await env.page.selectOption('#timetableTerm', '');
    await env.page.waitForFunction(() => document.getElementById('timetableTerm').value === '');
    await env.page.click('#readSchoolTimetable');
    await env.page.waitForFunction(() => document.getElementById('timetableStatus')?.classList.contains('red') && document.getElementById('timetableStatus').textContent.includes('403'));
    calls = await env.page.evaluate(() => window.__schoolCalls);
    assert.equal(calls.at(-1).preferSaved, false, '目标学期为空时不发起本地存档回退读取');
    assert.equal(await pageDisabled(env.page), false);
    assert.deepEqual(env.errors, [], '零 pageerror / CSP 报错: ' + env.errors.join(' | '));
  } finally {
    await env.close();
  }
});

function pageDisabled(page) {
  return page.evaluate(() => document.getElementById('readSchoolTimetable').disabled);
}

test('普通错误（非 TIMETABLE_FORBIDDEN）不触发 403 回退，保留旧视图报错并恢复按钮', { timeout: 60_000 }, async t => {
  const env = await openPanelEnv(t);
  if (!env) return;
  try {
    const { termA } = await env.page.evaluate(envSetup, { stage: 'entry', mode: 'generic-error' });
    await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('目标学期存档课'));
    await env.page.click('#readSchoolTimetable');
    await env.page.waitForFunction(() => document.getElementById('timetableStatus')?.textContent.includes('网络连接中断'));
    assert.equal(await env.page.evaluate(() => document.getElementById('timetableStatus').classList.contains('red')), true);
    assert.equal(await env.page.inputValue('#timetableTerm'), termA);
    assert.match(await env.page.innerText('#timetableView'), /目标学期存档课/);
    const calls = await env.page.evaluate(() => window.__schoolCalls);
    assert.equal(calls.at(-1).preferSaved, false, '普通错误不补读本地存档回退');
    assert.equal(await pageDisabled(env.page), false);
    assert.deepEqual(env.errors, [], '零 pageerror / CSP 报错: ' + env.errors.join(' | '));
  } finally {
    await env.close();
  }
});

test('403 回退在途时切学期：旧回退响应不覆盖新视图且按钮可恢复（严格 CSP 无报错）', { timeout: 60_000 }, async t => {
  const env = await openPanelEnv(t);
  if (!env) return;
  try {
    const { a: termA, b: termB } = await env.page.evaluate(() => {
      const year = new Date().getFullYear();
      const a = `${year}-${year + 1}-1`, b = `${year}-${year + 1}-2`;
      const rowA = { courseNumber: '01001', teachingClassId: 'TC-A', term: a, courseName: '正常本地存档课A', credits: 2, teachingPlace: '1-16周 星期一 第1-2节 A101' };
      const rowB = { courseNumber: '02002', teachingClassId: 'TC-B', term: b, courseName: '新学期当前课B', credits: 3, teachingPlace: '1-16周 星期二 第3-4节 B202' };
      window.__holdNextA = false;
      window.__releaseA = null;
      const api = (url, method, body) => {
        if (url !== '/api/school-timetable') return Promise.resolve({ catalog: {} });
        if (!body.preferSaved) {
          const err = new Error('切换到历史学期后被学校拒绝（403 · 切换学期阶段）');
          err.body = { ok: false, code: 'TIMETABLE_FORBIDDEN', stage: 'switch-term', fallback: 'timetable-archive' };
          return Promise.reject(err);
        }
        if (body.term === a && window.__holdNextA) {
          window.__holdNextA = false;
          return new Promise(resolve => {
            window.__releaseA = () => {
              window.__releaseA = null;
              resolve({ ok: true, source: 'local', term: a, courses: [{ ...rowA, courseName: '迟到旧回退哨兵课名' }], savedAt: '2026-12-29T02:00:00.000Z', terms: [a] });
            };
          });
        }
        return (body.term || a) === a
          ? Promise.resolve({ ok: true, source: 'local', term: a, courses: [rowA], savedAt: '2026-12-30T02:00:00.000Z', terms: [a, b] })
          : Promise.resolve({ ok: true, source: 'local', term: b, courses: [rowB], savedAt: '2026-12-30T02:00:00.000Z', terms: [a, b] });
      };
      window.__panel = window.createTimetablePanel({
        state: { activeProfileId: 'p1', profile: { accountId: (year - 2) + '000001' }, runtime: { login: 'ok' }, presets: [], settings: {}, timetableSelectedCourses: [], courses: [], catalogs: [] },
        loadedCatalogs: new Map(),
      }, { api, downloadFn: () => {} });
      window.__panel.open('selected');
      return { a, b };
    });
    await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('正常本地存档课A'));
    assert.equal(await env.page.inputValue('#timetableTerm'), termA);
    await env.page.evaluate(() => { window.__holdNextA = true; });
    await env.page.click('#readSchoolTimetable');
    await env.page.waitForFunction(() => typeof window.__releaseA === 'function');
    assert.equal(await pageDisabled(env.page), true, '回退在途时按钮处于加载禁用');
    await env.page.selectOption('#timetableTerm', termB);
    await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('新学期当前课B') && !document.getElementById('readSchoolTimetable').disabled);
    await env.page.evaluate(() => window.__releaseA());
    await env.page.waitForTimeout(120);
    assert.equal(await env.page.inputValue('#timetableTerm'), termB, '迟到旧回退不改学期');
    assert.doesNotMatch(await env.page.innerText('#timetableView'), /迟到旧回退哨兵课名/, '旧回退响应不覆盖新视图');
    assert.match(await env.page.innerText('#timetableView'), /新学期当前课B/);
    assert.doesNotMatch(await env.page.innerText('#timetableStatus'), /正在显示本地存档/, '旧回退不覆盖新状态文案');
    assert.equal(await pageDisabled(env.page), false, '按钮最终恢复可用');
    assert.deepEqual(env.errors, [], '零 pageerror / CSP 报错: ' + env.errors.join(' | '));
  } finally {
    await env.close();
  }
});


test('403 回退在途时切档、关闭页面与连续重读：旧回退均不覆盖且按钮恢复（严格 CSP 无报错）', { timeout: 60_000 }, async t => {
  const env = await openPanelEnv(t);
  if (!env) return;
  try {
    const { a, b } = await env.page.evaluate(() => {
      const year = new Date().getFullYear();
      const a = `${year}-${year + 1}-1`, b = `${year}-${year + 1}-2`;
      const rowA = { courseNumber: '01001', teachingClassId: 'TC-A', term: a, courseName: '本地正常存档课', credits: 2, teachingPlace: '1-16周 星期一 第1-2节 A101' };
      const rowB = { courseNumber: '02002', teachingClassId: 'TC-B', term: b, courseName: '学期B本地存档课', credits: 3, teachingPlace: '1-16周 星期二 第3-4节 B202' };
      window.__releaseCalls = [];
      window.__armHold = false;
      window.__schoolOk = false;
      window.__workbench = {
        state: { activeProfileId: 'p1', profile: { accountId: (year - 2) + '000001' }, runtime: { login: 'ok' }, presets: [], settings: {}, timetableSelectedCourses: [], courses: [], catalogs: [] },
        loadedCatalogs: new Map(),
      };
      const api = (url, method, body) => {
        if (url !== '/api/school-timetable') return Promise.resolve({ catalog: {} });
        if (!body.preferSaved) {
          if (window.__schoolOk) {
            return Promise.resolve({ ok: true, source: 'school', term: body.term || b, courses: [{ ...rowB, courseName: '第二次学校新课', term: body.term || b }], savedAt: '2026-12-30T02:00:00.000Z', terms: [a, b] });
          }
          const err = new Error('进入课表被学校拒绝（403 · 进入课表阶段）');
          err.body = { ok: false, code: 'TIMETABLE_FORBIDDEN', stage: 'entry', fallback: 'timetable-archive' };
          return Promise.reject(err);
        }
        const target = body.term || a;
        if (window.__armHold && target === a) {
          window.__armHold = false;
          return new Promise(resolve => {
            window.__releaseCalls.push(() => {
              resolve({ ok: true, source: 'local', term: a, courses: [{ ...rowA, courseName: '迟到旧回退课名' }], savedAt: '2026-12-28T02:00:00.000Z', terms: [a, b] });
            });
          });
        }
        return Promise.resolve(target === b
          ? { ok: true, source: 'local', term: b, courses: [rowB], savedAt: '2026-12-30T02:00:00.000Z', terms: [a, b] }
          : { ok: true, source: 'local', term: a, courses: [rowA], savedAt: '2026-12-30T02:00:00.000Z', terms: [a, b] });
      };
      window.__panel = window.createTimetablePanel(window.__workbench, { api, downloadFn: () => {} });
      window.__panel.open('selected');
      return { a, b };
    });
    await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('本地正常存档课') && !document.getElementById('readSchoolTimetable').disabled);

    // ① 回退在途时切档并 reset：旧回退迟到不写入、按钮保持可用
    await env.page.evaluate(() => { window.__armHold = true; });
    await env.page.click('#readSchoolTimetable');
    await env.page.waitForFunction(() => window.__releaseCalls.length === 1);
    await env.page.evaluate(() => {
      window.__workbench.state.activeProfileId = 'p2';
      window.__panel.reset();
      for (const f of window.__releaseCalls.splice(0)) f();
    });
    await env.page.waitForTimeout(120);
    assert.doesNotMatch(await env.page.innerText('#timetableView'), /迟到旧回退课名/);
    assert.equal(await pageDisabled(env.page), false, '切档 reset 后按钮恢复可用');

    // ② 回退在途时关闭页面：旧回退迟到不写入、重新打开可用
    await env.page.evaluate(() => {
      window.__workbench.state.activeProfileId = 'p1';
      window.__panel.open('selected');
    });
    await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('本地正常存档课') && !document.getElementById('readSchoolTimetable').disabled);
    await env.page.evaluate(() => { window.__armHold = true; });
    await env.page.click('#readSchoolTimetable');
    await env.page.waitForFunction(() => window.__releaseCalls.length === 1);
    await env.page.click('#closeTimetableButton');
    await env.page.evaluate(() => { for (const f of window.__releaseCalls.splice(0)) f(); });
    await env.page.waitForTimeout(120);
    assert.equal(await env.page.evaluate(() => document.getElementById('timetableDialog').open), false, '弹窗保持关闭');
    assert.doesNotMatch(await env.page.innerText('#timetableView'), /迟到旧回退课名/);
    assert.equal(await pageDisabled(env.page), false, '关闭页面后按钮不卡死');

    // ③ 回退在途时改选学期触发新读取、再手动重读学校成功：迟到旧回退不覆盖新视图
    await env.page.evaluate(() => { window.__panel.open('selected'); });
    await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('本地正常存档课') && !document.getElementById('readSchoolTimetable').disabled);
    await env.page.evaluate(() => { window.__armHold = true; });
    await env.page.click('#readSchoolTimetable');
    await env.page.waitForFunction(() => window.__releaseCalls.length === 1 && document.getElementById('readSchoolTimetable').disabled);
    await env.page.selectOption('#timetableTerm', b);
    await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('学期B本地存档课') && !document.getElementById('readSchoolTimetable').disabled);
    await env.page.evaluate(() => { window.__schoolOk = true; });
    await env.page.click('#readSchoolTimetable');
    await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('第二次学校新课') && !document.getElementById('readSchoolTimetable').disabled);
    await env.page.evaluate(() => { for (const f of window.__releaseCalls.splice(0)) f(); });
    await env.page.waitForTimeout(120);
    assert.equal(await env.page.inputValue('#timetableTerm'), b, '迟到旧回退不改当前学期');
    assert.match(await env.page.innerText('#timetableView'), /第二次学校新课/);
    assert.doesNotMatch(await env.page.innerText('#timetableView'), /迟到旧回退课名/, '连续重读后旧回退不覆盖');
    assert.doesNotMatch(await env.page.innerText('#timetableStatus'), /正在显示本地存档/);
    assert.equal(await pageDisabled(env.page), false);
    assert.deepEqual(env.errors, [], '零 pageerror / CSP 报错: ' + env.errors.join(' | '));
  } finally {
    await env.close();
  }
});


test('403 两种回退经被动 syncPage/refresh 后保持稳定，draw 不丢提示，存档缺排课进未排课（浏览器严格 CSP）', { timeout: 60_000 }, async t => {
  for (const mode of ['archive', 'past']) {
    const env = await openPanelEnv(t);
    if (!env) return;
    try {
      const { termA, termB } = await env.page.evaluate(envSetup, { stage: 'switch-term', mode, withArchiveMissing: mode === 'archive' });
      await env.page.waitForFunction(() => document.getElementById('timetableTerm').options.length > 5 && !document.getElementById('readSchoolTimetable').disabled);
      await env.page.click('#readSchoolTimetable');
      const hint = mode === 'archive' ? '正在显示本地存档' : '依据历史课程推算';
      await env.page.waitForFunction(h => document.getElementById('timetableStatus')?.textContent.includes(h), hint);
      const optCount = await env.page.evaluate(() => document.getElementById('timetableTerm').options.length);
      assert.ok(optCount >= 10, mode + ' 回退菜单含完整学期列表，实际 ' + optCount);

      await env.page.evaluate(async () => {
        window.__panel.syncPage();
        await window.__panel.refresh();
        window.__panel.syncPage();
      });
      await env.page.waitForTimeout(100);

      assert.equal(await env.page.inputValue('#timetableTerm'), termA, mode + ' 被动刷新后保持目标学期');
      assert.equal(await env.page.evaluate(() => document.getElementById('timetableTerm').options.length), optCount, mode + ' 被动刷新后学期菜单项数不变');
      const statusText = await env.page.innerText('#timetableStatus');
      assert.ok(statusText.includes('学校读取失败') && statusText.includes(hint), mode + ' 被动刷新后来源提示保留: ' + statusText);
      assert.doesNotMatch(statusText, /共\d+个学期|教务课表 \d+ 门/, '不被通用来源汇总文案覆盖');
      assert.equal(await env.page.evaluate(() => document.getElementById('timetableStatus').classList.contains('red')), false);

      const viewText = await env.page.innerText('#timetableView');
      const unsText = await env.page.innerText('#timetableUnscheduled');
      if (mode === 'archive') {
        assert.match(viewText, /目标学期存档课/);
        assert.doesNotMatch(viewText, /另一学期存档课/);
        assert.match(unsText, /存档缺时间课/);
        assert.match(unsText, /存档缺班号课/);
        assert.doesNotMatch(unsText, /目标学期存档课|另一学期存档课/);
      } else {
        assert.match(viewText, /目标学期推算排课课/);
        assert.doesNotMatch(viewText, /别期推算排课课/);
        assert.match(unsText, /目标学期推算未排课/);
        assert.doesNotMatch(unsText, /别期未排课混入检查|别期推算排课课/);
      }
      assert.equal(unsText.includes(termB), false, '未排课列表不含其他学期文本: ' + unsText);

      // 周次与「只看首选」只走 draw()，必须保留回退视图、目标学期未排课与来源提示
      await env.page.selectOption('#timetableWeek', '1');
      await env.page.click('#timetablePrimaryOnly');
      await env.page.click('#timetablePrimaryOnly');
      const viewAfterDraw = await env.page.innerText('#timetableView');
      assert.match(viewAfterDraw, mode === 'archive' ? /目标学期存档课/ : /目标学期推算排课课/, '切换周次/只看首选后 draw 不空白');
      assert.match(await env.page.innerText('#timetableUnscheduled'), mode === 'archive' ? /存档缺时间课/ : /目标学期推算未排课/);
      assert.ok((await env.page.innerText('#timetableStatus')).includes(hint), 'draw 后回退来源提示仍在');
      assert.deepEqual(env.errors, [], '零 pageerror / CSP 报错: ' + env.errors.join(' | '));
    } finally {
      await env.close();
    }
  }
});

test('403 两种回退下显式切学期读取目标存档、手动重读学校成功退出回退（浏览器严格 CSP）', { timeout: 60_000 }, async t => {
  for (const mode of ['past', 'archive']) {
    const env = await openPanelEnv(t);
    if (!env) return;
    try {
      const { termA, termB } = await env.page.evaluate(envSetup, { stage: 'entry', mode, withArchiveMissing: mode === 'archive' });
      await env.page.waitForFunction(() => document.getElementById('timetableTerm').options.length > 5 && !document.getElementById('readSchoolTimetable').disabled);
      await env.page.click('#readSchoolTimetable');
      const hint = mode === 'archive' ? '正在显示本地存档' : '依据历史课程推算';
      await env.page.waitForFunction(h => document.getElementById('timetableStatus')?.textContent.includes(h), hint);

      if (mode === 'past') {
        // 推算模式原本 selected 未勾选、term change 只 draw 导致空白；现在显式切到 termB 必须读 termB 本机存档
        await env.page.evaluate(({ tb }) => {
          window.__setArchive(tb, [{ courseNumber: '02002', teachingClassId: 'TC-B', term: tb, batchCode: 'B1', courseName: '学期B本机存档新课', credits: 3, teachingPlace: '1-16周 星期二 第3-4节 B202' }]);
        }, { tb: termB });
        await env.page.selectOption('#timetableTerm', termB);
        await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('学期B本机存档新课') && !document.getElementById('readSchoolTimetable').disabled);
        assert.equal(await env.page.inputValue('#timetableTerm'), termB);
        assert.equal(await env.page.isChecked('input[value="selected"]'), true);
        assert.equal(await env.page.isChecked('input[value="past"]'), false);
        assert.doesNotMatch(await env.page.innerText('#timetableStatus'), /依据历史课程推算/);
        assert.doesNotMatch(await env.page.innerText('#timetableUnscheduled'), /目标学期推算未排课/);
        const calls = await env.page.evaluate(() => window.__schoolCalls);
        assert.equal(calls.at(-1).preferSaved, true);
        assert.equal(calls.at(-1).term, termB, '显式切学期读取目标学期本机存档');
      } else {
        await env.page.selectOption('#timetableTerm', termB);
        await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('另一学期存档课') && !document.getElementById('readSchoolTimetable').disabled);
        assert.equal(await env.page.inputValue('#timetableTerm'), termB);
        assert.doesNotMatch(await env.page.innerText('#timetableStatus'), /学校读取失败/);
        assert.doesNotMatch(await env.page.innerText('#timetableUnscheduled'), /存档缺时间课|存档缺班号课/, '切到别期后不残留目标期未排课');

        await env.page.selectOption('#timetableTerm', termA);
        await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('目标学期存档课') && !document.getElementById('readSchoolTimetable').disabled);
        await env.page.click('#readSchoolTimetable');
        await env.page.waitForFunction(() => document.getElementById('timetableStatus')?.textContent.includes('学校读取失败，正在显示本地存档'));
      }

      // 在回退状态下再次手动读取学校：成功则退出回退并展示学校新课
      await env.page.evaluate(({ tb }) => {
        window.__schoolMode = 'ok';
        window.__schoolRows = [{ courseNumber: '02009', teachingClassId: 'TC-B9', term: tb, batchCode: 'B1', courseName: '学校重读新课B', credits: 2, teachingPlace: '1-16周 星期五 第1-2节 B905' }];
      }, { tb: termB });
      if (await env.page.inputValue('#timetableTerm') !== termB) {
        await env.page.selectOption('#timetableTerm', termB);
        await env.page.waitForFunction(() => !document.getElementById('readSchoolTimetable').disabled);
      }
      await env.page.click('#readSchoolTimetable');
      await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('学校重读新课B') && !document.getElementById('readSchoolTimetable').disabled);
      assert.equal(await env.page.inputValue('#timetableTerm'), termB);
      assert.match(await env.page.innerText('#timetableStatus'), /教务课表/);
      assert.doesNotMatch(await env.page.innerText('#timetableStatus'), /学校读取失败/);
      await env.page.evaluate(() => { window.__panel.syncPage(); });
      assert.match(await env.page.innerText('#timetableView'), /学校重读新课B/, '学校重读成功后被动 syncPage 不回退旧视图');
      assert.doesNotMatch(await env.page.innerText('#timetableView'), /学校重读新课B[\s\S]*目标学期推算/);
      assert.deepEqual(env.errors, [], '零 pageerror / CSP 报错: ' + env.errors.join(' | '));
    } finally {
      await env.close();
    }
  }
});


test('回退中被动刷新不重绘原 DOM（不取消在途导出），普通学校读取保留其他来源叠加勾选', { timeout: 60_000 }, async t => {
  const env = await openPanelEnv(t);
  if (!env) return;
  try {
    const { termA } = await env.page.evaluate(envSetup, { stage: 'entry', mode: 'archive' });
    await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('目标学期存档课') && !document.getElementById('readSchoolTimetable').disabled);
    await env.page.click('#readSchoolTimetable');
    await env.page.waitForFunction(() => document.getElementById('timetableStatus')?.textContent.includes('正在显示本地存档'));

    const keptNode = await env.page.evaluate(() => {
      const before = document.getElementById('timetableView').firstElementChild;
      window.__panel.syncPage();
      window.__panel.refresh();
      return document.getElementById('timetableView').firstElementChild === before;
    });
    assert.equal(keptNode, true, '被动 syncPage/refresh 直接返回不重绘视图节点');

    // 退出回退后正常叠加「活动已选」，再手动读取学校成功：只按原行为勾 selected，不清掉 tasks 勾选
    await env.page.evaluate(({ ta }) => {
      window.__workbench.state.courses = [{ courseNumber: '03003', teachingClassId: 'TC-C', term: ta, courseName: '活动来源叠加课', credits: 2, teachingPlace: '1-16周 星期四 第1-2节 D101' }];
    }, { ta: termA });
    await env.page.check('input[value="tasks"]');
    await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('活动来源叠加课'));

    await env.page.evaluate(({ ta }) => {
      window.__schoolMode = 'ok';
      window.__schoolRows = [{ courseNumber: '01001', teachingClassId: 'TC-A', term: ta, batchCode: 'B1', courseName: '学校重读叠加保留课', credits: 2, teachingPlace: '1-16周 星期一 第1-2节 A101' }];
    }, { ta: termA });
    await env.page.click('#readSchoolTimetable');
    await env.page.waitForFunction(() => document.getElementById('timetableView')?.textContent.includes('学校重读叠加保留课') && !document.getElementById('readSchoolTimetable').disabled);
    assert.equal(await env.page.isChecked('input[value="selected"]'), true);
    assert.equal(await env.page.isChecked('input[value="tasks"]'), true, '普通学校读取成功保留 tasks 叠加勾选');
    assert.match(await env.page.innerText('#timetableView'), /活动来源叠加课/);
    assert.deepEqual(env.errors, [], '零 pageerror / CSP 报错: ' + env.errors.join(' | '));
  } finally {
    await env.close();
  }
});
