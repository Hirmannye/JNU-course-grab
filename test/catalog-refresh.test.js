'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-cat-refresh-'));
process.env.JNU_RUNTIME_DIR = runtimeDir;
const { startServer } = require('../src/server');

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

async function httpJson(base, pathname, method = 'GET', body) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: { 'Content-Type': 'application/json', Connection: 'close' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch (_) { json = { raw: text }; }
  return { status: res.status, body: json };
}

const BATCHES_FULL = [
  { code: 'B-PRE', name: '虚拟预选第一批', typeCode: '01', campus: '2', campusName: '番禺（虚构）', beginTime: '2026-12-29T10:00:00+08:00', isMajor: '1' },
  { code: 'B-MAIN', name: '虚拟正选第二批', typeCode: '02', campus: '2', campusName: '番禺（虚构）', beginTime: '2026-12-30T10:00:00+08:00', isMajor: '1' },
];

function makeMockCatalog(batchCode, typeCode, tag) {
  return {
    schemaVersion: 1, kind: 'course-catalog',
    fetchedAt: new Date().toISOString(), term: '2026-2027-2', batchCode,
    batchName: `批次${batchCode}`, teachingClassType: typeCode, queryType: typeCode, submitType: typeCode,
    typeName: typeCode, campus: '2', campusName: '番禺（虚构）', source: 'mock-agent',
    complete: true, truncated: false, incompleteReasons: [],
    total: 2,
    rows: [
      { courseNumber: `CR-${tag}-1`, courseName: `批次${batchCode}课程甲`, teachingClassId: `TC-${tag}-1`, testTeachingClassId: '', batchCode, teachingClassType: typeCode, queryType: typeCode, submitType: typeCode, teacherName: '虚构教师甲', credit: 2, teachingPlace: '1-16周 星期一 第1节-第2节 1-101', capacity: 50, capacityKnown: true, people: 1, peopleKnown: true, selected: false, isConflict: false, canSelect: true, isFull: false, testClasses: [] },
      { courseNumber: `CR-${tag}-2`, courseName: `批次${batchCode}课程乙`, teachingClassId: `TC-${tag}-2`, testTeachingClassId: '', batchCode, teachingClassType: typeCode, queryType: typeCode, submitType: typeCode, teacherName: '虚构教师乙', credit: 2, teachingPlace: '1-16周 星期二 第3节-第4节 1-102', capacity: 50, capacityKnown: true, people: 0, peopleKnown: true, selected: false, isConflict: false, canSelect: true, isFull: false, testClasses: [] },
    ],
  };
}

function installMockReaders(service, state) {
  const agent = service.agent;
  agent.readCatalogContext = async () => {
    state.ctxCalls += 1;
    if (state.onContext) return state.onContext(state.ctxCalls);
    const list = state.batchList || BATCHES_FULL;
    return { ok: true, context: { batches: list, campus: '2', campusName: '番禺（虚构）', currentBatchCode: list[0] ? list[0].code : '', hintType: state.hintType || 'XGXK', serverTime: '2026-12-28T10:00:00+08:00' } };
  };
  agent.readCatalog = async (options) => {
    state.readCalls.push({ ...options });
    if (state.readDelayMs) await new Promise(r => setTimeout(r, state.readDelayMs));
    if (state.failRead) return { ok: false, error: state.failRead };
    return { ok: true, catalog: makeMockCatalog(options.batchCode, options.teachingClassType || 'XGXK', state.tag || 'M'), batches: state.readBatches || BATCHES_FULL };
  };
}

async function bootPage(t, service, accountId, name) {
  const browser = await launchEdge(t);
  if (!browser) return null;
  const base = `http://127.0.0.1:${service.port}`;
  await httpJson(base, '/api/profiles', 'POST', { displayName: name, accountId });
  const page = await browser.newPage({ viewport: { width: 1360, height: 920 } });
  page.setDefaultTimeout(12000);
  page.on('dialog', d => d.accept());
  return { browser, page, base };
}

const noticeState = (page) => page.evaluate(() => {
  const n = document.getElementById('liveCatalogNotice');
  return { source: n?.dataset.source || '', kind: n ? (n.classList.contains('is-error') ? 'error' : (n.classList.contains('is-ok') ? 'ok' : 'info')) : '', text: n?.textContent || '', title: n?.title || '' };
});

async function openSchoolTimetable(t, read, prepare) {
  const service = await startServer(0);
  const { agent } = service;
  let launched;
  t.after(async () => {
    await launched?.browser.close();
    agent.keepBrowserOpen = false;
    await service.shutdown();
  });
  launched = await bootPage(t, service, '009957', '教务课表切学期');
  if (!launched) return null;
  const { page, base } = launched;
  agent.runtime.login = 'ok';
  agent.knownSelectedRows = [];
  if (prepare) await prepare(base, agent);
  await page.route('**/api/school-timetable', async route => {
    const body = route.request().postDataJSON();
    const result = await read(body);
    await route.fulfill({ status: result.status || 200, json: result });
  });
  await page.goto(base);
  await page.click('#openTimetableNavButton');
  await page.locator('.tt-b-name', { hasText: '第一学期课' }).waitFor();
  assert.equal(await page.inputValue('#timetableTerm'), firstTerm);
  return page;
}

const firstTerm = '2025-2026-1';
const secondTerm = '2025-2026-2';
function schoolResult({ term = '', preferSaved }, courses) {
  term = term || firstTerm;
  const row = makeMockCatalog('B-PRE', '01', 'M').rows[0];
  const courseName = term === firstTerm ? '第一学期课' : '第二学期课';
  return {
    ok: true, source: preferSaved ? 'local' : 'school', term, terms: [firstTerm, secondTerm],
    courses: courses || [{ ...row, term, courseName }],
  };
}

async function assertSwitchPending(page) {
  assert.equal(await page.inputValue('#timetableTerm'), secondTerm);
  assert.equal(await page.innerText('.tt-b-name'), '第一学期课');
  assert.equal(await page.locator('#timetableView .tt-period-slot').count(), 12);
  assert.equal(await page.isDisabled('#timetableTerm'), false);
  assert.equal(await page.isDisabled('#timetableWeek'), true);
  assert.equal(await page.isDisabled('#timetablePrimaryOnly'), true);
  assert.equal(await page.isDisabled('#exportTimetableButton'), true);
  assert.equal(await page.isDisabled('#printTimetableButton'), true);
}

async function exportedCourses(page) {
  const download = page.waitForEvent('download');
  await page.click('#exportTimetableButton');
  const file = await download;
  const html = fs.readFileSync(await file.path(), 'utf8');
  const match = html.match(/decodeURIComponent\("([^"]*)"\)/);
  assert.ok(match, '导出 HTML 应包含课表数据');
  const { term, courses } = JSON.parse(decodeURIComponent(match[1]));
  return { term, names: courses.map(course => course.courseName) };
}

for (const refreshFromSchool of [false, true]) {
  const source = refreshFromSchool ? '主动读取教务后' : '仅有本地存档';
  test('课表切学期：' + source + '，延迟存档时保留旧视图，导出不混学期', async t => {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const page = await openSchoolTimetable(t, async body => {
      if (body.term === secondTerm) await pending;
      return schoolResult(body);
    });
    if (!page) return;
    if (refreshFromSchool) {
      await page.click('#readSchoolTimetable');
      await page.waitForFunction(() => !document.getElementById('readSchoolTimetable').disabled);
    }
    try {
      const request = page.waitForRequest(req => req.url().endsWith('/api/school-timetable') && req.postDataJSON().term === secondTerm);
      await page.selectOption('#timetableTerm', secondTerm);
      assert.equal((await request).postDataJSON().preferSaved, true);
      await assertSwitchPending(page);
    } finally {
      release();
    }
    await page.locator('.tt-b-name', { hasText: '第二学期课' }).waitFor();
    assert.deepEqual(await exportedCourses(page), { term: secondTerm, names: ['第二学期课'] });
  });

  test('课表切学期：' + source + '，预读失败保留旧学期旧课，成功空课表清空', async t => {
    let fail = true;
    const page = await openSchoolTimetable(t, body => {
      if (body.term !== secondTerm) return schoolResult(body);
      if (fail) return { status: refreshFromSchool ? 403 : 500, error: '模拟本地存档读取失败' };
      return schoolResult(body, []);
    });
    if (!page) return;
    if (refreshFromSchool) {
      await page.click('#readSchoolTimetable');
      await page.waitForFunction(() => !document.getElementById('readSchoolTimetable').disabled);
    }
    await page.selectOption('#timetableTerm', secondTerm);
    await page.getByText('模拟本地存档读取失败').waitFor();
    assert.equal(await page.inputValue('#timetableTerm'), firstTerm);
    assert.equal(await page.innerText('.tt-b-name'), '第一学期课');
    assert.equal(await page.isDisabled('#printTimetableButton'), false);
    assert.deepEqual(await exportedCourses(page), { term: firstTerm, names: ['第一学期课'] });
    fail = false;
    await page.selectOption('#timetableTerm', secondTerm);
    await page.waitForFunction(() => document.querySelector('#timetableStatus').textContent.includes('0 门'));
    assert.equal(await page.inputValue('#timetableTerm'), secondTerm);
    assert.equal(await page.locator('.tt-block').count(), 0);
    assert.equal(await page.isDisabled('#exportTimetableButton'), true);
  });
}

test('课表切学期：双页返回选课台时保留旧视图并继续补查缺学分课程目录', async t => {
  const catalog = makeMockCatalog('B-PRE', '01', 'M');
  catalog.term = secondTerm;
  const { courseNumber, teachingClassId, batchCode, courseName } = catalog.rows[0];
  const bareCourse = { courseNumber, teachingClassId, batchCode, courseName };
  let catalogUrl;
  const page = await openSchoolTimetable(t, body => {
    return schoolResult(body, body.term === secondTerm ? [bareCourse] : undefined);
  }, async (base, agent) => {
    agent.readCatalog = async () => ({ ok: true, batches: BATCHES_FULL, catalog });
    const { activeProfileId } = (await httpJson(base, '/api/state')).body;
    const saved = await httpJson(base, '/api/catalogs/read', 'POST', { profileId: activeProfileId, batchCode, teachingClassType: '01' });
    assert.equal(saved.status, 200, saved.body.error);
    assert.ok(saved.body.catalogId);
    catalogUrl = '**/api/catalogs/' + encodeURIComponent(saved.body.catalogId);
  });
  if (!page) return;
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route(catalogUrl, async route => {
    await pending;
    await route.continue();
  });
  await page.click('#splitViewButton');
  await page.click('#pane2Title');
  await page.click('#workspaceNav [aria-controls="grabTasksPage"]');
  try {
    const request = page.waitForRequest(catalogUrl);
    await page.selectOption('#timetableTerm', secondTerm);
    await request;
    await assertSwitchPending(page);
    await page.click('#closeTimetableButton');
    await assertSwitchPending(page);
    assert.equal(await page.getAttribute('#workspaceNav [aria-current]', 'aria-controls'), 'grabTasksPage');
  } finally {
    release();
  }
  await page.locator('.tt-b-name', { hasText: courseName }).waitFor();
  assert.equal(await page.innerText('.tt-b-credit'), '2 学分');
  assert.match(await page.innerText('.tt-b-sub'), /1-101/);
  assert.deepEqual(await exportedCourses(page), { term: secondTerm, names: [courseName] });
});

test('目录、学业重读和成绩先等统一认证，成功续读一次，取消后丢弃', async t => {
  const service = await startServer(0);
  const { agent } = service;
  const st = { ctxCalls: 0, readCalls: [] };
  installMockReaders(service, st);
  st.onContext = () => agent.runtime.login === 'ok'
    ? { ok: true, context: { batches: BATCHES_FULL, currentBatchCode: 'B-MAIN' } }
    : { ok: false, auth: true, error: '尚未登录选课系统' };
  const login = t.mock.method(agent, 'login', async () => {
    agent.keepBrowserOpen = true;
    agent.updateRuntime({ login: 'manual', browser: 'open' });
  });
  const grades = t.mock.method(agent, 'readGradeHistory', async () => ({
    ok: true, termScope: 'current', hint: '仅覆盖当前学期', attempts: [{ courseName: '虚构课程' }],
  }));
  const academic = t.mock.method(agent, 'readAcademicProgress', async () => ({ ok: true, progress: { requiredCredits: 100 } }));
  const launched = await bootPage(t, service, '009912', '统一认证测试');
  if (!launched) { await service.shutdown(); return; }
  const { page, browser, base } = launched;
  const waitLogin = value => page.waitForFunction(login => window.jnuWorkbench.state.runtime.login === login, value);
  const offline = async () => {
    agent.keepBrowserOpen = false;
    agent.updateRuntime({ login: 'unknown', browser: 'closed' });
    await waitLogin('unknown');
  };
  const ready = () => agent.updateRuntime({ login: 'ok' });
  const checkRed = async selector => {
    const status = page.locator(selector + '.red');
    await status.waitFor();
    assert.equal(await status.evaluate(node => getComputedStyle(node).color), 'rgb(185, 28, 28)');
  };
  try {
    await page.goto(base);
    await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId);
    assert.equal((await httpJson(base, '/api/login', 'POST', { profileId: 'other' })).status, 409);
    assert.equal((await httpJson(base, '/api/login', 'POST', { target: 'https://example.invalid' })).status, 400);
    await page.click('#openCatalogsButton');
    await page.waitForSelector('#liveCatalogNotice.is-error');
    await checkRed('#liveCatalogStatus');
    assert.equal(login.mock.callCount(), 0);
    await page.click('#readLiveCatalogButton');
    await waitLogin('manual');
    await page.waitForSelector('#liveCatalogStatus.login-pending');
    assert.equal(st.readCalls.length, 0);
    ready();
    await page.waitForSelector('#liveCatalogNotice.is-ok');
    assert.equal(await page.locator('.login-pending').count(), 0);
    assert.deepEqual(st.readCalls.map(read => read.batchCode), ['B-MAIN']);
    assert.equal(st.ctxCalls, 2);
    assert.equal(agent.keepBrowserOpen, true);
    assert.equal(agent.running, false);

    await offline();
    await page.click('[aria-controls="creditsPage"]');
    await page.evaluate(() => window.jnuWorkbench.openAcademicDetails({ mode: 'local' }));
    await page.waitForSelector('#academicPanel:not([hidden])[data-state="ready"]');
    assert.equal(login.mock.callCount(), 1);
    await page.click('#academicProgressButton');
    await waitLogin('manual');
    await checkRed('#academicProgressStatus');
    assert.equal(academic.mock.callCount(), 0);
    ready();
    await page.waitForSelector('#academicPanel:not([hidden])[data-state="ready"]');
    assert.equal(academic.mock.callCount(), 1);
    assert.equal(await page.isVisible('#modalBackdrop'), false);
    await page.click('#academicPanelClose');

    await offline();
    await page.click('#gradeHistoryButton');
    await waitLogin('manual');
    await checkRed('#gradeHistoryStatus');
    assert.equal(grades.mock.callCount(), 0);
    ready();
    await page.locator('#gradeHistoryStatus').filter({ hasText: '教务读取' }).waitFor();
    assert.match(await page.innerText('#gradeHistoryStatus'), /当前显示范围.*仅覆盖当前学期/);
    assert.equal(grades.mock.callCount(), 1);
    assert.equal(login.mock.callCount(), 3);
    assert.deepEqual(login.mock.calls.map(call => call.arguments[0]), ['selection', 'academic', 'grades']);
    assert.equal(agent.keepBrowserOpen, true);

    await offline();
    await page.evaluate(() => window.jnuWorkbench.openGradeHistory(null, false));
    await page.waitForSelector('#gradeHistoryTable');
    await page.locator('#gradeHistoryStatus').filter({ hasText: '本地存档' }).waitFor();
    assert.equal(login.mock.callCount(), 3);
    await page.getByRole('button', { name: '重新读取', exact: true }).click();
    await waitLogin('manual');
    await offline();
    await page.getByText('登录已停止，请重新读取').waitFor();
    await checkRed('#gradeHistoryStatus');
    await page.getByRole('button', { name: '重新读取', exact: true }).click();
    await waitLogin('manual');
    await page.getByRole('button', { name: '取消读取' }).click();
    ready();
    await waitLogin('ok');
    await page.evaluate(() => window.jnuWorkbench.openGradeHistory(null, false));
    await page.waitForSelector('#gradeHistoryTable');
    await page.getByRole('button', { name: '重新读取', exact: true }).click();
    await page.waitForSelector('#gradeHistoryTable');
    await page.locator('#gradeHistoryStatus').filter({ hasText: '教务读取' }).waitFor();
    assert.equal(grades.mock.callCount(), 2);
    assert.equal(login.mock.callCount(), 5);
    await offline();
    await page.evaluate(() => window.jnuWorkbench.openAcademicDetails({ mode: 'local' }));
    await page.waitForSelector('#academicPanel:not([hidden])[data-state="ready"]');
    assert.equal(login.mock.callCount(), 5, '本地学业存档直接显示不登录');
    await page.click('#academicProgressButton');
    await waitLogin('manual');
    await page.click('#academicPanelClose');
    ready();
    await waitLogin('ok');
    assert.equal(academic.mock.callCount(), 1, '收起后取消续读');
    await offline();
    await page.evaluate(() => window.jnuWorkbench.openAcademicDetails({ mode: 'local' }));
    await page.waitForSelector('#academicPanel:not([hidden])[data-state="ready"]');
    await page.click('#academicProgressButton');
    await waitLogin('manual');
    const switched = await httpJson(base, '/api/profiles', 'POST', { displayName: '新档案', accountId: '009913' });
    await page.waitForFunction(id => window.jnuWorkbench.state.activeProfileId === id, switched.body.activeProfileId);
    ready();
    await waitLogin('ok');
    assert.equal(academic.mock.callCount(), 1, '切档后取消原档案的续读');
    assert.equal(await page.isVisible('#academicPanel'), false);
  } finally {
    await browser.close();
    agent.keepBrowserOpen = false;
    await service.shutdown();
  }
});

test('我的课表按学期读教务，重开复用存档，退选清空，失败和切档隔离', async t => {
  const service = await startServer(0);
  const { agent } = service;
  const launched = await bootPage(t, service, '009954', '课表读取测试');
  if (!launched) { await service.shutdown(); return; }
  const { page, browser, base } = launched;
  const term = '2025-2026-1';
  const row = { ...makeMockCatalog('B', 'T', 'SIM').rows[0], term };
  agent.knownSelectedRows = [row];
  const login = t.mock.method(agent, 'login', async () => {
    agent.keepBrowserOpen = true;
    agent.updateRuntime({ login: 'manual', browser: 'open' });
  });
  let result = { ok: true, term, courses: [{ ...row, courseName: '教务课程', localClassId: true, teachingClassId: 'TT-LOCAL-SIM' }] };
  const read = t.mock.method(agent, 'readSchoolTimetable', async () => result);
  try {
    await page.goto(base);
    await page.click('#openTimetableNavButton');
    await page.locator('.tt-b-name', { hasText: row.courseName }).waitFor();
    assert.equal(read.mock.callCount(), 0);
    await page.click('#readSchoolTimetable');
    await page.waitForSelector('#timetableStatus.login-pending');
    assert.equal(login.mock.calls[0].arguments[0], 'timetable');
    agent.updateRuntime({ login: 'ok' });
    await page.locator('.tt-b-name', { hasText: '教务课程' }).waitFor();
    assert.deepEqual(read.mock.calls[0].arguments, [term, { allowLogin: true }]);
    assert.doesNotMatch(await page.innerText('#timetableView'), /TT-LOCAL/);
    await page.selectOption('#timetableTerm', '2025-2026-2');
    await page.waitForFunction(() => !document.querySelector('.tt-block'));
    assert.equal(await page.isDisabled('#exportTimetableButton'), true);
    await page.selectOption('#timetableTerm', term);
    await page.locator('.tt-b-name', { hasText: '教务课程' }).waitFor();
    assert.equal(read.mock.callCount(), 1);
    result = { ok: false, error: '模拟教务失败' };
    await page.click('#readSchoolTimetable');
    await page.getByText('模拟教务失败').waitFor();
    assert.equal(await page.innerText('.tt-b-name'), '教务课程');
    result = { ok: true, term, courses: [] };
    await page.click('#readSchoolTimetable');
    await page.waitForFunction(() => document.querySelector('#timetableStatus').textContent.includes('0 门'));
    await page.reload();
    await page.click('#openTimetableNavButton');
    await page.waitForFunction(() => document.querySelector('#timetableStatus').textContent.includes('0 门'));
    assert.equal(await page.locator('.tt-block').count(), 0);
    assert.equal(read.mock.callCount(), 3);
    const next = await httpJson(base, '/api/profiles', 'POST', { displayName: '课表新档案', accountId: '009955' });
    await page.waitForFunction(id => window.jnuWorkbench.state.activeProfileId === id, next.body.activeProfileId);
    await page.waitForFunction(() => document.querySelector('#timetableTerm').value === '');
    assert.doesNotMatch(await page.innerText('#timetableStatus'), /0 门/);
  } finally {
    await browser.close();
    agent.keepBrowserOpen = false;
    await service.shutdown();
  }
});

test('目录批次修复①：同一窗口两批连续读取保存，保存/刷新后保留有效批次和课型且不隐式多存', async t => {
  const service = await startServer(0);
  const st = { ctxCalls: 0, readCalls: [], tag: 'A' };
  installMockReaders(service, st);
  let browser = null;
  try {
    const launched = await bootPage(t, service, '009901', '目录连续读取测试');
    if (!launched) { await service.shutdown(); return; }
    browser = launched.browser;
    const { page, base } = launched;
    service.agent.runtime.login = 'ok';
    service.agent.runtime.running = true;
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.activeProfileId);
    await page.click('#openCatalogsButton');
    await page.waitForSelector('#liveCatalogBatchSelect option[value="B-MAIN"]', { state: 'attached' });
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1');

    assert.equal(await page.locator('#liveCatalogBatchSelect option:not([value=""])').count(), 2);
    const afterOpenCatalogs = await httpJson(base, '/api/catalogs');
    assert.equal(afterOpenCatalogs.body.items.length, 0, '打开目录页加载批次列表本身不得隐式保存目录快照');

    await page.selectOption('#liveCatalogBatchSelect', 'B-MAIN');
    await page.selectOption('#liveCatalogTypeSelect', 'FANKC');
    const initialCalls = st.ctxCalls;
    const select = page.locator('#liveCatalogBatchSelect');
    const firstOption = await select.locator('option').first().elementHandle();
    await page.click('#readLiveCatalogButton');
    await page.waitForFunction(() => {
      const n = document.getElementById('liveCatalogNotice');
      return n && n.dataset.source === 'read' && n.classList.contains('is-ok') && n.textContent.includes('B-MAIN');
    });
    assert.equal(await page.isEnabled('#readLiveCatalogButton'), true);
    assert.equal(st.ctxCalls, initialCalls, '保存后直接复用读取目录时取得的批次，避免等待第二次查询');
    assert.equal(await firstOption.evaluate(node => node.isConnected), true, '列表未变时保留原选项');
    assert.equal(await page.locator('#liveCatalogBatchSelect').inputValue(), 'B-MAIN', '保存后刷新批次保留下拉有效批次 B-MAIN');
    assert.equal(await page.locator('#liveCatalogTypeSelect').inputValue(), 'FANKC', '保存后刷新批次保留课型 FANKC');
    const afterFirst = await httpJson(base, '/api/catalogs');
    assert.equal(afterFirst.body.items.length, 1, '第一次读取只保存一份快照（保存后的批次刷新未再隐式保存）');
    assert.equal(afterFirst.body.items[0].batchCode, 'B-MAIN');

    st.tag = 'B';
    st.readBatches = [...BATCHES_FULL, { code: 'B-NEW', name: '虚拟第三批' }];
    await select.click();
    if (await select.evaluate(s => getComputedStyle(s).appearance === 'base-select')) {
      await select.locator('option[value="B-PRE"]').click();
    } else {
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Enter');
    }
    assert.equal(await select.inputValue(), 'B-PRE');
    await page.click('#readLiveCatalogButton');
    await page.waitForFunction(() => window.jnuWorkbench._catalogReadInFlight === false);
    await page.waitForFunction(() => {
      const n = document.getElementById('liveCatalogNotice');
      return n && n.dataset.source === 'read' && n.classList.contains('is-ok') && n.textContent.includes('B-PRE');
    });
    const afterSecond = await httpJson(base, '/api/catalogs');
    assert.equal(await select.locator('option').count(), 3);
    assert.equal(st.ctxCalls, initialCalls);
    assert.equal(afterSecond.body.items.length, 2, '两批快照都已落盘保存');
    assert.deepEqual(st.readCalls.map(c => c.batchCode), ['B-MAIN', 'B-PRE'], '两次目录读取均使用明确非空批次号');
    assert.deepEqual(st.readCalls.map(c => c.batchName), ['虚拟正选第二批', '虚拟预选第一批']);
    assert.ok(st.readCalls.every(c => c.batchCode), '绝未向 /api/catalogs/read 发送空批次号');

    await page.selectOption('#liveCatalogBatchSelect', 'B-MAIN');
    assert.match(await page.locator('#liveCatalogNotice').textContent(), /B-PRE/, '手动切换下拉不会清空上一次读取结果行内提示');
    await page.click('#refreshCatalogBatchButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').options.length === 2);
    assert.equal(await select.inputValue(), 'B-MAIN');
    assert.equal(await page.locator('#liveCatalogTypeSelect').inputValue(), 'FANKC');

    st.readBatches = [BATCHES_FULL[1]];
    st.readDelayMs = 250;
    await page.click('#readLiveCatalogButton');
    await select.selectOption('B-PRE');
    await page.waitForFunction(() => !window.jnuWorkbench._catalogReadInFlight);
    assert.equal(await select.inputValue(), 'B-PRE', '慢速保存返回时保留用户刚切换的批次');
    assert.equal(st.readCalls.at(-1).batchCode, 'B-MAIN', '保存仍使用点击时的批次');
  } finally {
    if (browser) await browser.close().catch(() => {});
    service.agent.runtime.running = false;
    await service.shutdown();
  }
});

test('目录批次修复②：context 报错保留原来源且 contextOk 置0、简短文案接口名入详情、空批次先拉列表仍空拦截', async t => {
  const service = await startServer(0);
  const st = { ctxCalls: 0, readCalls: [], mode: 'fail' };
  installMockReaders(service, st);
  st.onContext = async () => {
    if (st.mode === 'fail') return { ok: false, auth: false, error: '模拟批次服务返回异常XYZ' };
    if (st.mode === 'empty') return { ok: true, context: { batches: [], campus: '2', campusName: '番禺（虚构）', currentBatchCode: '', hintType: '', serverTime: '2026-12-28T10:00:00+08:00' } };
    const one = st.mode === 'single' ? [BATCHES_FULL[0]] : BATCHES_FULL;
    return { ok: true, context: { batches: one, campus: '2', campusName: '番禺（虚构）', currentBatchCode: BATCHES_FULL[0].code, hintType: 'XGXK', serverTime: '2026-12-28T10:00:00+08:00' } };
  };
  let browser = null;
  try {
    const launched = await bootPage(t, service, '009902', '目录错误来源测试');
    if (!launched) { await service.shutdown(); return; }
    browser = launched.browser;
    const { page, base } = launched;
    service.agent.runtime.login = 'ok';
    service.agent.runtime.running = true;
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.activeProfileId);
    await page.click('#openCatalogsButton');

    await page.waitForSelector('#liveCatalogNotice.is-error');
    const firstErr = await noticeState(page);
    assert.equal(firstErr.source, 'context');
    assert.match(firstErr.text, /模拟批次服务返回异常XYZ/);
    assert.match(firstErr.text, /登录正常/);
    assert.match(firstErr.title, /\/api\/catalogs\/context/, '接口路径放 title 详情');
    assert.match(firstErr.title, /HTTP 409/);
    assert.equal(await page.locator('#liveCatalogBatchSelect').getAttribute('data-context-ok'), '0', '刷新失败后 contextOk 置 0');

    const toastInfo = await page.evaluate(() => {
      const t = document.getElementById('toast');
      return { cls: t.className, text: t.textContent, bg: getComputedStyle(t).backgroundColor, right: getComputedStyle(t).right, bottom: getComputedStyle(t).bottom };
    });
    assert.ok(toastInfo.cls.includes('error') && toastInfo.cls.includes('show'), '右下角红 toast 显示');
    assert.equal(toastInfo.bg, 'rgb(254, 242, 242)');
    assert.ok(parseFloat(toastInfo.right) < 40 && parseFloat(toastInfo.bottom) < 40, 'toast 固定在右下角');

    // before-read 拉取 context 再次报错：保留 context 原错误与来源，不被“空批次”提示覆盖
    await page.click('#readLiveCatalogButton');
    await page.waitForFunction(() => window.jnuWorkbench._catalogReadInFlight === false);
    const afterPreFail = await noticeState(page);
    assert.equal(afterPreFail.source, 'context', 'before-read 报错时来源仍是 context，不被批次检查覆盖');
    assert.match(afterPreFail.text, /模拟批次服务返回异常XYZ/);
    assert.equal(st.readCalls.length, 0, 'context 报错时未调用 /api/catalogs/read');
    assert.equal(await page.locator('#liveCatalogBatchSelect').getAttribute('data-context-ok'), '0');

    // context 返回成功但 0 批次：context 原“未读到批次”提示保留，同样不发 /api/catalogs/read
    st.mode = 'empty';
    await page.click('#readLiveCatalogButton');
    await page.waitForFunction(() => window.jnuWorkbench._catalogReadInFlight === false);
    const afterEmptyPre = await noticeState(page);
    assert.equal(afterEmptyPre.source, 'context', '0 批次结果保留 context 来源提示');
    assert.match(afterEmptyPre.text, /未读到|刷新批次/);
    assert.equal(st.readCalls.length, 0, '批次为空时未发起 /api/catalogs/read 请求');

    // 手动刷新补全下拉：从失败 -> 1 项 -> 2 项，无需重启
    st.mode = 'single';
    await page.click('#refreshCatalogBatchButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1');
    assert.equal(await page.locator('#liveCatalogBatchSelect option:not([value=""])').count(), 1);
    st.mode = 'full';
    await page.click('#refreshCatalogBatchButton');
    await page.waitForFunction(() => document.querySelectorAll('#liveCatalogBatchSelect option:not([value=""])').length === 2);
    assert.equal(await page.locator('#liveCatalogBatchSelect option:not([value=""])').count(), 2, '刷新批次后下拉从单项补全为两项');
  } finally {
    if (browser) await browser.close().catch(() => {});
    service.agent.runtime.running = false;
    await service.shutdown();
  }
});

test('目录批次修复③：登录完成自动补读、并发串行不重叠、离页/切档迟到 context 不覆盖', async t => {
  const service = await startServer(0);
  const st = { ctxCalls: 0, readCalls: [] };
  installMockReaders(service, st);
  let activeCtx = 0, maxConcurrentCtx = 0;
  st.onContext = async () => {
    activeCtx += 1;
    maxConcurrentCtx = Math.max(maxConcurrentCtx, activeCtx);
    try {
      await new Promise(r => setTimeout(r, 120));
      if (service.agent.runtime.login !== 'ok') return { ok: false, auth: true, error: '尚未登录选课系统' };
      return { ok: true, context: { batches: BATCHES_FULL, campus: '2', campusName: '番禺（虚构）', currentBatchCode: 'B-PRE', hintType: 'XGXK', serverTime: '2026-12-28T10:00:00+08:00' } };
    } finally {
      activeCtx -= 1;
    }
  };
  let browser = null;
  try {
    const launched = await bootPage(t, service, '009903', '目录自动补读测试');
    if (!launched) { await service.shutdown(); return; }
    browser = launched.browser;
    const { page, base } = launched;
    service.agent.runtime.login = 'manual';
    service.agent.runtime.running = false;
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.activeProfileId);
    await page.click('#openCatalogsButton');
    await page.waitForSelector('#liveCatalogNotice.is-error');

    service.agent.runtime.running = true;
    service.agent.updateRuntime({ running: true, login: 'ok' });
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1' && document.querySelectorAll('#liveCatalogBatchSelect option:not([value=""])').length === 2, null, { timeout: 10000 });

    maxConcurrentCtx = 0;
    await page.evaluate(() => Promise.all([
      window.jnuWorkbench.loadCatalogLiveContext({ reason: 'manual', preserveSelection: true }),
      window.jnuWorkbench.loadCatalogLiveContext({ reason: 'manual', preserveSelection: true }),
      window.jnuWorkbench.loadCatalogLiveContext({ reason: 'manual', preserveSelection: true }),
    ]));
    assert.equal(maxConcurrentCtx, 1, `串行链保证最大并发上下文请求为 1，实际 ${maxConcurrentCtx}`);

    // 等服务端成功响应后再离页或切档，让旧结果在页面变化后送达。
    st.onContext = null;
    async function holdContext() {
      st.batchList = [{ ...BATCHES_FULL[0], code: 'LATE-CLOSED' }];
      let capture;
      const pending = new Promise(resolve => { capture = resolve; });
      await page.route('**/api/catalogs/context', capture, { times: 1 });
      const request = page.waitForRequest('**/api/catalogs/context');
      await page.evaluate(() => {
        window.pendingContext = window.jnuWorkbench.loadCatalogLiveContext({ reason: 'manual' });
      });
      await request;
      const route = await pending;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      assert.equal((await response.json()).context.currentBatchCode, 'LATE-CLOSED');
      return async () => {
        await route.fulfill({ response });
        const result = await page.evaluate(() => window.pendingContext);
        assert.equal(result.skipped, true, '迟到的成功响应应被跳过');
      };
    }

    const releaseAfterLeave = await holdContext();
    await page.click('[aria-controls="grabTasksPage"]');
    await releaseAfterLeave();
    assert.equal(await page.isHidden('#catalogPage'), true);
    assert.equal(await page.evaluate(() => window.jnuWorkbench.liveCatalogContext.currentBatchCode), 'B-PRE', '离页后迟到 context 不覆盖缓存');

    st.batchList = BATCHES_FULL;
    await page.click('#openCatalogsButton');
    await page.waitForSelector('#liveCatalogBatchSelect[data-context-ok="1"]');
    const releaseAfterSwitch = await holdContext();
    st.batchList = [BATCHES_FULL[1]];
    const newProfile = await httpJson(base, '/api/profiles', 'POST', { displayName: '切档后新档案', accountId: '009904' });
    const newPid = newProfile.body.profile.profileId;
    await page.waitForFunction(id => window.jnuWorkbench.state.activeProfileId === id, newPid);
    await releaseAfterSwitch();
    await page.waitForSelector('#liveCatalogBatchSelect[data-context-ok="1"]');
    assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.liveCatalogContext.batches.map(b => b.code)), ['B-MAIN']);
    assert.equal(await page.inputValue('#liveCatalogBatchSelect'), 'B-MAIN', '切档后只显示新档案自动读取的批次');
  } finally {
    if (browser) await browser.close().catch(() => {});
    service.agent.runtime.running = false;
    await service.shutdown();
  }
});

test('目录批次修复④：关闭重开后迟到的 read 不改新页面选择也不触发新页面批次刷新', async t => {
  const service = await startServer(0);
  const st = { ctxCalls: 0, readCalls: [], readDelayMs: 650, tag: 'OLD' };
  installMockReaders(service, st);
  let browser = null;
  try {
    const launched = await bootPage(t, service, '009906', '离页重开迟到读测试');
    if (!launched) { await service.shutdown(); return; }
    browser = launched.browser;
    const { page } = launched;
    const base = 'http://127.0.0.1:' + service.port;
    service.agent.runtime.login = 'ok';
    service.agent.runtime.running = true;
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.activeProfileId);
    await page.click('#openCatalogsButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1');

    // 选第二批发起慢速 read，未返回前离开并立即重开目录页
    await page.selectOption('#liveCatalogBatchSelect', 'B-MAIN');
    await page.evaluate(() => {
      window.pendingRead = window.jnuWorkbench.readCatalogFromSchool();
    });
    await page.waitForTimeout(100);
    assert.equal(st.readCalls.length, 1, '慢速 read 已发出');
    await page.click('[aria-controls="grabTasksPage"]');
    await page.click('#openCatalogsButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1');
    await page.selectOption('#liveCatalogBatchSelect', 'B-PRE'); // 用户在新页面手动选定第一批

    const selectedBefore = await page.evaluate(() => window.jnuWorkbench.selectedCatalogIds);
    const ctxCallsBeforeLateFinish = st.ctxCalls;

    // 等待旧 read 完成（已落盘属正常，但不能写新页面也不能触发新页面的 after-save 刷新）
    await page.evaluate(() => window.pendingRead);
    assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.selectedCatalogIds), selectedBefore);
    const afterLate = await page.evaluate(() => ({
      batchVal: document.getElementById('liveCatalogBatchSelect').value,
      typeVal: document.getElementById('liveCatalogTypeSelect').value,
      noticeSource: document.getElementById('liveCatalogNotice').dataset.source,
      noticeText: document.getElementById('liveCatalogNotice').textContent,
      readBusy: window.jnuWorkbench._catalogReadInFlight,
    }));
    assert.equal(afterLate.batchVal, 'B-PRE', '新页面用户所选批次未被迟到 read 覆盖');
    assert.equal(st.ctxCalls, ctxCallsBeforeLateFinish, '迟到 read 完成后未对新页面触发 after-save 批次刷新');
    assert.notEqual(afterLate.noticeSource === 'read' && afterLate.noticeText.includes('B-MAIN') && afterLate.noticeText.includes('已保存'), true, '新页面行内提示未被旧页面的保存成功文案覆盖');
    assert.equal(afterLate.readBusy, false, '读取锁已释放，新页面仍可正常读取');
  } finally {
    if (browser) await browser.close().catch(() => {});
    service.agent.runtime.running = false;
    await service.shutdown();
  }
});
