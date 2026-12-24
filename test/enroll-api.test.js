'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const EnrollApi = require('../src/enroll-api');
const { CourseAgent } = require('../src/course-agent');

const saved = { fetch: global.fetch, sessionStorage: global.sessionStorage, location: global.location };
after(() => {
  global.fetch = saved.fetch;
  if (saved.sessionStorage === undefined) delete global.sessionStorage; else global.sessionStorage = saved.sessionStorage;
  if (saved.location === undefined) delete global.location; else global.location = saved.location;
});

function installPage(handler, overrides = {}) {
  const store = {
    studentInfo: JSON.stringify({ code: '20260001', name: '示例学生', campus: '2' }),
    token: 'fake-token-for-test-only',
    language: 'zh_cn',
    currentCampus: JSON.stringify({ code: '2', name: '虚设校区' }),
    ...overrides,
  };
  global.sessionStorage = { getItem: (key) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null) };
  global.location = { origin: 'https://jwxk.example.test', pathname: '/xsxkapp/sys/xsxkapp/index.html' };
  global.fetch = async (url, init = {}) => handler(String(url), init);
  return store;
}
function jsonResponse(payload, status = 200) {
  return { type: 'basic', status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(payload) };
}

test('submitVolunteerInPage posts official addParam including type, test class and optional needBook', async () => {
  const calls = [];
  installPage(async (url, init) => { calls.push({ url, init }); return jsonResponse({ code: '1', msg: '选课成功' }); });
  const result = await EnrollApi.submitVolunteerInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassId: '000123', teachingClassType: 'XGXK', testTeachingClassId: '0099', timeoutMs: 500 });
  assert.equal(result.stage, 'submit');
  assert.equal(result.code, '1');
  assert.equal(result.message, '选课成功');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://jwxk.example.test/xsxkapp/sys/xsxkapp/elective/volunteer.do');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.token, 'fake-token-for-test-only');
  assert.equal(calls[0].init.headers['X-Requested-With'], 'XMLHttpRequest');
  assert.match(calls[0].init.headers['Content-Type'], /application\/x-www-form-urlencoded/);
  const form = new URLSearchParams(calls[0].init.body);
  const addParam = JSON.parse(form.get('addParam'));
  assert.deepEqual(addParam.data, { operationType: '1', studentCode: '20260001', electiveBatchCode: 'B1', teachingClassId: '000123', isMajor: '1', campus: '2', teachingClassType: 'XGXK', testTeachingClassID: '0099' });
  installPage(async (url, init) => { calls.push({ url, init }); return jsonResponse({ code: '1', msg: '已提交' }); });
  await EnrollApi.submitVolunteerInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassId: '000123', teachingClassType: 'TJKC', needBook: '1', isMajor: '0', timeoutMs: 500 });
  const second = JSON.parse(new URLSearchParams(calls[1].init.body).get('addParam'));
  assert.equal(second.data.needBook, '1');
  assert.equal(second.data.isMajor, '0');
  assert.equal(second.data.teachingClassType, 'TJKC');
  assert.equal(Object.prototype.hasOwnProperty.call(second.data, 'testTeachingClassID'), false);
});

test('submitVolunteerInPage reports server failure, auth, non-JSON and timeout without throwing', async () => {
  installPage(async () => jsonResponse({ code: '0', msg: '当前时间不在选课开放时间范围内' }));
  let res = await EnrollApi.submitVolunteerInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassId: '000123', teachingClassType: 'XGXK' });
  assert.equal(res.code, '0');
  assert.match(res.message, /不在选课开放时间范围内/);
  installPage(async () => ({ type: 'opaqueredirect', status: 0, text: async () => '' }));
  res = await EnrollApi.submitVolunteerInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassId: '000123', teachingClassType: 'XGXK' });
  assert.equal(res.code, '302');
  assert.equal(res.auth, true);
  installPage(async () => ({ type: 'basic', status: 200, text: async () => '<html>login</html>' }));
  res = await EnrollApi.submitVolunteerInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassId: '000123', teachingClassType: 'XGXK' });
  assert.equal(res.code, 'BAD_JSON');
  installPage(async (url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => { const err = new Error('aborted'); err.name = 'AbortError'; reject(err); });
  }));
  res = await EnrollApi.submitVolunteerInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassId: '000123', teachingClassType: 'XGXK', timeoutMs: 20 });
  assert.equal(res.code, 'TIMEOUT');
  assert.match(res.message, /无响应/);
  let fetchCalls = 0;
  installPage(async () => { fetchCalls += 1; return jsonResponse({ code: '1' }); }, { token: '' });
  res = await EnrollApi.submitVolunteerInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassId: '000123', teachingClassType: 'XGXK' });
  assert.equal(res.code, 'AUTH');
  assert.equal(res.auth, true);
  assert.equal(fetchCalls, 0);
});

test('readStudentStatusInPage posts studentCode and maps code/msg or auth loss', async () => {
  const calls = [];
  installPage(async (url, init) => { calls.push({ url, init }); return jsonResponse({ code: '-1', msg: '选课队列处理失败' }); });
  const res = await EnrollApi.readStudentStatusInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp', timeoutMs: 500 });
  assert.equal(res.ok, true);
  assert.equal(res.code, '-1');
  assert.equal(res.message, '选课队列处理失败');
  assert.equal(calls[0].url, 'https://jwxk.example.test/xsxkapp/sys/xsxkapp/elective/studentstatus.do');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(new URLSearchParams(calls[0].init.body).get('studentCode'), '20260001');
  installPage(async () => ({ type: 'opaqueredirect', status: 0, text: async () => '' }));
  const auth = await EnrollApi.readStudentStatusInPage({ pathPrefix: '/xsxkapp/sys/xsxkapp' });
  assert.equal(auth.ok, false);
  assert.equal(auth.auth, true);
  assert.equal(auth.code, '302');
});

function makeAgent(page, settings = {}) {
  const store = {
    state: { courses: [], completed: [], settings: { dryRun: false, autoConfirm: true, rushActionGapMs: 0, maxAttempts: 8, ...settings } },
    save() {},
    snapshot: () => ({ settings: {}, courses: [], completed: [] }),
  };
  const agent = new CourseAgent({ store, profileDir: '', emit: () => {} });
  agent.sleep = async () => {};
  agent.page = page;
  agent.running = true;
  return { agent, store };
}
function fakePage(handlers = {}) {
  const calls = { submit: [], status: [], results: [], other: [] };
  const page = {
    isClosed() { return false; },
    async evaluate(fn, arg) {
      const src = typeof fn === 'function' ? fn.toString() : '';
      if (fn === EnrollApi.submitVolunteerInPage) { calls.submit.push(arg); const v = handlers.submit; return typeof v === 'function' ? v(arg) : v; }
      if (fn === EnrollApi.readStudentStatusInPage) { calls.status.push(arg); const v = handlers.status; return typeof v === 'function' ? v(arg) : v; }
      if (src.includes('courseResult.do')) { calls.results.push(arg); const v = handlers.results; return typeof v === 'function' ? v(arg) : v; }
      calls.other.push(arg);
      return handlers.other || {};
    },
  };
  return { page, calls };
}
const rushCourse = (extra = {}) => ({
  id: 'r1', courseNumber: '01009075', courseName: '日语I', teachingClassId: '000123', testTeachingClassId: '',
  batchCode: 'B1', teachingClassType: 'XGXK', queryType: 'XGXK', submitType: 'XGXK', mode: 'rush', ...extra,
});

test('fast enrollment uses direct volunteer.do for typed tasks, confirms via studentstatus + courseResult, and keeps dry-run at 0', async () => {
  const { page, calls } = fakePage({
    submit: { stage: 'submit', code: '1', message: '选课请求已提交' },
    status: { ok: true, code: '0', message: '处理中' },
    results: { ok: true, rows: [{ courseNumber: '01009075', teachingClassId: '000123', testTeachingClassId: '', batchCode: 'B1', courseName: '日语I' }] },
  });
  const { agent } = makeAgent(page);
  const result = await agent.attemptStandardFastEnrollment(rushCourse(), { result: { hasTest: false } });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.kind, 'accepted-confirmed');
  assert.equal(result.exactSelected, true);
  assert.equal(calls.submit.length, 1);
  assert.equal(calls.submit[0].teachingClassType, 'XGXK');
  assert.equal(calls.submit[0].batchCode, 'B1');
  assert.equal(calls.submit[0].teachingClassId, '000123');
  assert.equal(calls.submit[0].isMajor, '1');
  assert.equal(calls.submit[0].timeoutMs, 1800);
  assert.ok(calls.status.length >= 1);
  assert.ok(calls.results.length >= 1);
  const dry = makeAgent(fakePage({}).page, { dryRun: true });
  const dryResult = await dry.agent.attemptStandardFastEnrollment(rushCourse(), { result: { hasTest: false } });
  assert.equal(dryResult.dryRun, true);
  assert.equal(dryResult.kind, 'dry-run');
});

test('fast enrollment sends explicit testTeachingClassId, retries only on definitive queue failure, and maps not-open/permanent failures', async () => {
  const ok = fakePage({ submit: { stage: 'submit', code: '1' }, status: { ok: true, code: '-1', message: '队列处理失败，请重试' } });
  const { agent } = makeAgent(ok.page);
  const withTest = rushCourse({ hasTest: true, testTeachingClassId: '0099', submitType: 'TJKC', teachingClassType: 'TJKC' });
  const queued = await agent.attemptStandardFastEnrollment(withTest, { result: { hasTest: true } });
  assert.equal(queued.success, false);
  assert.equal(queued.accepted, false);
  assert.equal(queued.kind, 'temporary');
  assert.equal(queued.code, '-1');
  assert.equal(ok.calls.submit[0].testTeachingClassId, '0099');
  assert.equal(ok.calls.submit[0].teachingClassType, 'TJKC');
  const manual = await agent.attemptStandardFastEnrollment(rushCourse({ hasTest: true, testTeachingClassId: '' }), { result: { hasTest: true } });
  assert.equal(manual.manual, true);
  assert.equal(ok.calls.submit.length, 1, 'missing test class must not submit');
  const notOpen = fakePage({ submit: { stage: 'submit', code: '0', message: '当前时间不在选课开放时间范围内' } });
  const n = makeAgent(notOpen.page);
  const rNotOpen = await n.agent.attemptStandardFastEnrollment(rushCourse(), { result: { hasTest: false } });
  assert.equal(rNotOpen.success, false);
  assert.equal(rNotOpen.kind, 'not_open');
  assert.equal(rNotOpen.accepted, false);
  const permanent = fakePage({ submit: { stage: 'submit', code: '0', message: '课程不可选：存在冲突' } });
  const p = makeAgent(permanent.page);
  const rPerm = await p.agent.attemptStandardFastEnrollment(rushCourse(), { result: { hasTest: false } });
  assert.equal(rPerm.kind, 'permanent');
});

test('fast enrollment verifies once then retries on no-response, rotates type on mismatch, and handles done-without-result and legacy fallback', async () => {
  const timeout = fakePage({ submit: { stage: 'submit', code: 'TIMEOUT', message: '请求超时：选课服务器无响应' }, results: { ok: true, rows: [] } });
  const t = makeAgent(timeout.page);
  const rTimeout = await t.agent.attemptStandardFastEnrollment(rushCourse(), { result: { hasTest: false } });
  assert.equal(rTimeout.success, false);
  assert.equal(rTimeout.uncertain, false);
  assert.equal(rTimeout.kind, 'temporary');
  assert.match(rTimeout.message, /继续重试/);
  assert.equal(timeout.calls.submit.length, 1);
  assert.equal(timeout.calls.status.length, 0);
  assert.equal(timeout.calls.results.length, 1);
  const dropButAccepted = fakePage({ submit: { stage: 'submit', code: 'NETWORK', message: '网络错误' }, results: { ok: true, rows: [{ teachingClassId: '000123', testTeachingClassId: '', batchCode: 'B1', courseNumber: '01009075', courseName: '日语I' }] } });
  const da = makeAgent(dropButAccepted.page);
  const rDrop = await da.agent.attemptStandardFastEnrollment(rushCourse(), { result: { hasTest: false } });
  assert.equal(rDrop.success, true);
  assert.equal(rDrop.kind, 'accepted-confirmed');
  const mismatch = fakePage({ submit: { stage: 'submit', code: '0', message: '课程类型不匹配' } });
  const mm = makeAgent(mismatch.page);
  const mismatchCourse = rushCourse({ submitType: 'FANKC', queryType: 'FANKC', teachingClassType: 'FANKC' });
  const rMismatch = await mm.agent.attemptStandardFastEnrollment(mismatchCourse, { result: { hasTest: false } });
  assert.equal(rMismatch.kind, 'temporary');
  assert.equal(mismatchCourse.submitType, 'QXKC');
  assert.match(rMismatch.message, /已换课型 QXKC/);
  const asyncMismatch = fakePage({ submit: { stage: 'submit', code: '1' }, status: { ok: true, code: '-1', message: '类型不匹配' } });
  const am = makeAgent(asyncMismatch.page);
  const asyncCourse = rushCourse({ submitType: 'TJKC', queryType: 'TJKC', teachingClassType: 'TJKC' });
  const rAsync = await am.agent.attemptStandardFastEnrollment(asyncCourse, { result: { hasTest: false } });
  assert.equal(rAsync.kind, 'temporary');
  assert.equal(asyncCourse.submitType, 'QXKC');
  const doneNoResult = fakePage({ submit: { stage: 'submit', code: '1' }, status: { ok: true, code: '1', message: '处理完成' }, results: { ok: true, rows: [] } });
  const d = makeAgent(doneNoResult.page);
  const rDone = await d.agent.attemptStandardFastEnrollment(rushCourse(), { result: { hasTest: false } });
  assert.equal(rDone.kind, 'accepted');
  assert.equal(rDone.accepted, true);
  assert.equal(doneNoResult.calls.results.length, 1);
  const legacy = fakePage({ other: { stage: 'confirm', code: '1', message: '成功' } });
  const l = makeAgent(legacy.page);
  const rLegacy = await l.agent.attemptStandardFastEnrollment(rushCourse({ submitType: '', queryType: '', teachingClassType: '' }), { result: { hasTest: false } });
  assert.equal(rLegacy.success, true);
  assert.equal(rLegacy.kind, 'accepted-confirmed');
  assert.equal(legacy.calls.submit.length, 0);
  const auth = fakePage({ submit: { stage: 'submit', code: '302', auth: true, message: '登录状态失效' } });
  const au = makeAgent(auth.page);
  const rAuth = await au.agent.attemptStandardFastEnrollment(rushCourse(), { result: { hasTest: false } });
  assert.equal(rAuth.kind, 'auth');
});

test('accepted requests stay verification-only; a missing response retries only after checking the exact class', async () => {
  const exact = { teachingClassId: '000123', testTeachingClassId: '001', batchCode: 'B1' };
  for (const [submit, status, expected] of [
    [{ code: '1' }, { code: '1' }, 'pending-verification'],
    [{ code: '1' }, { code: '302' }, 'pending-verification'],
    [{ code: '1' }, { code: 'TIMEOUT' }, 'pending-verification'],
    [{ code: 'BAD_JSON' }, null, 'retry-wait'],
    [undefined, null, 'retry-wait'],
    [{ code: 'NETWORK' }, null, 'selected'],
  ]) {
    const rows = expected === 'selected' ? [exact] : [{ ...exact, batchCode: 'B2' }, { ...exact, testTeachingClassId: '002' }];
    const { page, calls } = fakePage({ submit, status, results: { ok: true, rows } });
    const { agent, store } = makeAgent(page);
    agent.notify = agent.beep = () => {};
    agent.verifyTimeoutMs = 0;
    const task = rushCourse({ ...exact, hasTest: true, status: 'queued' });
    store.state.courses.push(task);
    await agent.checkRushCourse(task);
    assert.equal(store.state.completed[0]?.status || task.status, expected);
    assert.ok(calls.results.length >= 1);
    if (expected === 'pending-verification') await agent.checkRushCourse(task);
    else assert.equal(calls.results.length, 1);
    assert.equal(calls.submit.length, 1);
  }
});

test('typed demo tasks stay read-only with a visible dry run result even when global dry run is off', async () => {
  const { page, calls } = fakePage();
  const { agent, store } = makeAgent(page);
  const task = rushCourse({ dryRun: true, submitType: 'FANKC', status: 'queued' });
  store.state.courses.push(task);
  await agent.checkRushCourse(task);
  assert.equal(task.status, 'dry-run-ok');
  assert.equal(calls.submit.length, 0);
  assert.equal(store.state.completed.length, 0);
});

test('direct rush with type context submits without requiring DOM preheat warmup', async () => {
  const { page, calls } = fakePage({ submit: { stage: 'submit', code: '1' }, status: { ok: true, code: '1', message: '成功' }, results: { ok: true, rows: [{ teachingClassId: '000123', testTeachingClassId: '', batchCode: 'B1', courseNumber: '01009075', courseName: '日语I' }] } });
  const store = { state: { settings: { dryRun: false, autoConfirm: true, rushActionGapMs: 0, maxAttempts: 8 }, courses: [] }, snapshot: () => ({ settings: {}, courses: [], completed: [] }), save() {} };
  const agent = new CourseAgent({ store, profileDir: '', emit: () => {} });
  agent.sleep = async () => {};
  agent.page = page;
  agent.running = true;
  const course = rushCourse({ id: 'r-direct', mode: 'rush', startAt: new Date(Date.now() - 1000).toISOString(), status: 'queued' });
  store.state.courses.push(course);
  agent.preflightCourseExecution = async () => ({ ok: true });
  agent.persistAndEmit = () => {};
  agent.updateRuntime = () => {};
  let captured = null;
  agent.handlePostSubmitAttempt = async (c, attempt, fallback) => { captured = { attempt, fallback }; };
  let preheatCalled = false;
  agent.preheatRushCourse = async () => { preheatCalled = true; return false; };
  await agent.checkRushCourse(course);
  assert.equal(preheatCalled, false);
  assert.ok(captured);
  assert.equal(calls.submit.length, 1);
  assert.equal(captured.attempt.success, true);
  assert.equal(captured.attempt.kind, 'accepted-confirmed');
  assert.equal(captured.fallback.teachingClassId, '000123');
});
