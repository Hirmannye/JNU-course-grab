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

test('队列查询 HTTP 429 保留 Retry-After，网关错误不能解析为业务拒绝', async () => {
  installPage(async () => new Response('', { status: 429, headers: { 'Retry-After': '45' } }));
  const limited = await EnrollApi.readStudentStatusInPage({});
  assert.equal(limited.code, '429');
  assert.equal(limited.retryAfterMs, 45000);
  installPage(async () => jsonResponse({ code: '-1' }, 503));
  assert.equal((await EnrollApi.readStudentStatusInPage({})).code, 'NETWORK');
});

test('HTTP 限流的学校原文只送回执，提交和队列仍按 Retry-After 处理', async () => {
  const msg = '  操作太频繁\n请等待  30 秒。';
  installPage(async () => new Response(JSON.stringify({ code: '0', msg }), { status: 429, headers: { 'Retry-After': '45' } }));
  const { agent } = makeAgent(fakePage({ submit: () => EnrollApi.submitVolunteerInPage({}) }).page);
  const receipts = [];
  agent.traceGrab = (_, event, details) => { if (event === 'response') receipts.push(details.msg); };
  const result = await agent.attemptStandardFastEnrollment(grabCourse());
  assert.equal(result.kind, 'rate_limit');
  assert.equal(result.retryAfterMs, 45000);
  assert.deepEqual(receipts, [msg]);
  assert.equal(JSON.stringify(result).includes('操作太频繁'), false);
  const status = await EnrollApi.readStudentStatusInPage({});
  assert.equal(status.receiptMessage, msg);
  assert.equal(status.retryAfterMs, 45000);
});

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
  assert.equal(res.code, 'REDIRECT');
  assert.ok(!res.auth);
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

test('submitVolunteerInPage keeps explicit chooseVolunteer and omits missing TJKC key', async () => {
  const calls = [];
  installPage(async (url, init) => { calls.push({ url, init }); return jsonResponse({ code: '1' }); });
  await EnrollApi.submitVolunteerInPage({
    pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassId: 'TC-A',
    teachingClassType: 'XGXK', chooseVolunteer: '1', timeoutMs: 500,
  });
  const withKey = JSON.parse(new URLSearchParams(calls[0].init.body).get('addParam')).data;
  assert.equal(withKey.chooseVolunteer, '1');
  await EnrollApi.submitVolunteerInPage({
    pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassId: 'TC-A',
    teachingClassType: 'TJKC', timeoutMs: 500,
  });
  const withoutKey = JSON.parse(new URLSearchParams(calls[1].init.body).get('addParam')).data;
  assert.equal(Object.prototype.hasOwnProperty.call(withoutKey, 'chooseVolunteer'), false);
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

test('deleteVolunteerInPage uses GET deleteVolunteer.do with timestamp and deleteParam only', async () => {
  const calls = [];
  installPage(async (url, init) => {
    calls.push({ url, init });
    return jsonResponse({ code: '1', msg: '退选成功' });
  });
  const res = await EnrollApi.deleteVolunteerInPage({
    pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassId: 'TC-A', isMajor: '1', timeoutMs: 500,
  });
  assert.equal(res.stage, 'withdraw');
  assert.equal(res.ok, true);
  assert.equal(res.code, '1');
  assert.equal(res.message, '退选成功');
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin + url.pathname, 'https://jwxk.example.test/xsxkapp/sys/xsxkapp/elective/deleteVolunteer.do');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.body, undefined);
  assert.equal(calls[0].init.headers.token, 'fake-token-for-test-only');
  assert.equal(calls[0].init.headers['X-Requested-With'], 'XMLHttpRequest');
  assert.deepEqual([...url.searchParams.keys()].sort(), ['deleteParam', 'timestamp']);
  const deleteParam = JSON.parse(url.searchParams.get('deleteParam'));
  assert.deepEqual(deleteParam.data, {
    operationType: '2', studentCode: '20260001', electiveBatchCode: 'B1', teachingClassId: 'TC-A', isMajor: '1',
  });
  assert.match(url.searchParams.get('timestamp'), /^\d+$/);
});

test('deleteVolunteerInPage refuses missing isMajor without guessing and maps uncertain failures', async () => {
  let fetched = 0;
  installPage(async () => { fetched += 1; return jsonResponse({ code: '1' }); });
  const missing = await EnrollApi.deleteVolunteerInPage({ batchCode: 'B1', teachingClassId: 'TC-A' });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'ISMAJOR_MISSING');
  assert.equal(missing.manual, true);
  assert.equal(fetched, 0);
  installPage(async () => ({ type: 'opaqueredirect', status: 0, text: async () => '' }));
  const redirect = await EnrollApi.deleteVolunteerInPage({ batchCode: 'B1', teachingClassId: 'TC-A', isMajor: '1' });
  assert.equal(redirect.ok, false);
  assert.equal(redirect.code, 'REDIRECT');
  assert.equal(redirect.uncertain, true);
  installPage(async () => jsonResponse({ code: '0', msg: '退选失败' }));
  const failed = await EnrollApi.deleteVolunteerInPage({ batchCode: 'B1', teachingClassId: 'TC-A', isMajor: '1' });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, '0');
  assert.equal(failed.receiptMessage, '退选失败');
});

function makeAgent(page, settings = {}, emit = () => {}) {
  const store = {
    state: { courses: [], completed: [], settings: { dryRun: false, autoConfirm: true, grabActionGapMs: 0, maxAttempts: 8, ...settings } },
    profile: { accountId: 'TEST-ACCOUNT' },
    save() {},
    snapshot: () => ({ settings: {}, courses: [], completed: [] }),
  };
  const agent = new CourseAgent({ store, profileDir: '', emit });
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
      if (src.includes('studentInfo')) {
        const code = handlers.studentCode !== undefined ? handlers.studentCode : 'TEST-ACCOUNT';
        return typeof code === 'function' ? code() : code;
      }
      calls.other.push(arg);
      return handlers.other || {};
    },
  };
  return { page, calls };
}
const grabCourse = (extra = {}) => ({
  id: 'r1', courseNumber: '01009075', courseName: '日语I', teachingClassId: '000123', testTeachingClassId: '',
  batchCode: 'B1', teachingClassType: 'XGXK', queryType: 'XGXK', submitType: 'XGXK', mode: 'grab', ...extra,
});

test('fast enrollment uses direct volunteer.do for typed tasks, confirms via studentstatus + courseResult, and keeps dry-run at 0', async () => {
  const { page, calls } = fakePage({
    submit: { stage: 'submit', code: '1', message: '选课请求已提交' },
    status: { ok: true, code: '0', message: '处理中' },
    results: { ok: true, rows: [{ courseNumber: '01009075', teachingClassId: '000123', testTeachingClassId: '', batchCode: 'B1', courseName: '日语I' }] },
  });
  const { agent } = makeAgent(page);
  const result = await agent.attemptStandardFastEnrollment(grabCourse(), { result: { hasTest: false } });
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.kind, 'accepted-confirmed');
  assert.equal(result.exactSelected, true);
  assert.equal(calls.submit.length, 1);
  assert.equal(calls.submit[0].teachingClassType, 'XGXK');
  assert.equal(calls.submit[0].batchCode, 'B1');
  assert.equal(calls.submit[0].teachingClassId, '000123');
  assert.equal(calls.submit[0].isMajor, '1');
  assert.equal(calls.submit[0].chooseVolunteer, '1');
  assert.equal(calls.submit[0].timeoutMs, 1800);
  assert.ok(calls.status.length >= 1);
  assert.ok(calls.results.length >= 1);
  const dry = makeAgent(fakePage({}).page, { dryRun: true });
  const dryResult = await dry.agent.attemptStandardFastEnrollment(grabCourse(), { result: { hasTest: false } });
  assert.equal(dryResult.dryRun, true);
  assert.equal(dryResult.kind, 'dry-run');
});

test('fast enrollment sends explicit testTeachingClassId, retries only on definitive queue failure, and maps not-open/permanent failures', async () => {
  const ok = fakePage({ submit: { stage: 'submit', code: '1' }, status: { ok: true, code: '-1', message: '队列处理失败，请重试' } });
  const { agent } = makeAgent(ok.page);
  const withTest = grabCourse({ hasTest: true, testTeachingClassId: '0099', submitType: 'TJKC', teachingClassType: 'TJKC' });
  const queued = await agent.attemptStandardFastEnrollment(withTest, { result: { hasTest: true } });
  assert.equal(queued.success, false);
  assert.equal(queued.accepted, false);
  assert.equal(queued.kind, 'temporary');
  assert.equal(queued.code, '-1');
  assert.equal(ok.calls.submit[0].testTeachingClassId, '0099');
  assert.equal(ok.calls.submit[0].teachingClassType, 'TJKC');
  const manual = await agent.attemptStandardFastEnrollment(grabCourse({ hasTest: true, testTeachingClassId: '' }), { result: { hasTest: true } });
  assert.equal(manual.manual, true);
  assert.equal(ok.calls.submit.length, 1, 'missing test class must not submit');
  for (const message of ['当前时间不在选课开放时间范围内', '当前未在选课开放时间', '非选课时间，暂时不能提交']) {
    const notOpen = fakePage({ submit: { stage: 'submit', code: '0', message } });
    const { agent } = makeAgent(notOpen.page);
    const result = await agent.attemptStandardFastEnrollment(grabCourse(), { result: { hasTest: false } });
    assert.equal(result.success, false);
    assert.equal(result.kind, 'not_open');
    assert.equal(result.accepted, false);
    assert.equal(result.message, message);
    assert.equal(notOpen.calls.status.length, 0);
  }
  const permanent = fakePage({ submit: { stage: 'submit', code: '0', message: '课程不可选：存在冲突' } });
  const p = makeAgent(permanent.page);
  const rPerm = await p.agent.attemptStandardFastEnrollment(grabCourse(), { result: { hasTest: false } });
  assert.equal(rPerm.kind, 'permanent');
});

test('fast enrollment verifies once then retries on no-response, rotates type on mismatch, and handles done-without-result and legacy fallback', async () => {
  const timeout = fakePage({ submit: { stage: 'submit', code: 'TIMEOUT', message: '请求超时：选课服务器无响应' }, results: { ok: true, rows: [] } });
  const t = makeAgent(timeout.page);
  t.agent.noResponseGraceMs = 0;
  t.store.state.courses.push(grabCourse());
  const rTimeout = await t.agent.attemptStandardFastEnrollment(grabCourse(), { result: { hasTest: false } });
  assert.equal(rTimeout.success, false);
  assert.equal(rTimeout.uncertain, false);
  assert.equal(rTimeout.kind, 'temporary');
  assert.match(rTimeout.message, /继续重试/);
  assert.equal(timeout.calls.submit.length, 1);
  assert.equal(timeout.calls.status.length, 0);
  assert.equal(timeout.calls.results.length, 1);
  const dropButAccepted = fakePage({ submit: { stage: 'submit', code: 'NETWORK', message: '网络错误' }, results: { ok: true, rows: [{ teachingClassId: '000123', testTeachingClassId: '', batchCode: 'B1', courseNumber: '01009075', courseName: '日语I' }] } });
  const da = makeAgent(dropButAccepted.page);
  da.store.state.courses.push(grabCourse());
  const rDrop = await da.agent.attemptStandardFastEnrollment(grabCourse(), { result: { hasTest: false } });
  assert.equal(rDrop.success, true);
  assert.equal(rDrop.kind, 'accepted-confirmed');
  const mismatch = fakePage({ submit: { stage: 'submit', code: '0', message: '课程类型不匹配' } });
  const mm = makeAgent(mismatch.page);
  const mismatchCourse = grabCourse({ submitType: 'FANKC', queryType: 'FANKC', teachingClassType: 'FANKC' });
  const rMismatch = await mm.agent.attemptStandardFastEnrollment(mismatchCourse, { result: { hasTest: false } });
  assert.equal(rMismatch.kind, 'temporary');
  assert.equal(mismatchCourse.submitType, 'QXKC');
  assert.match(rMismatch.message, /已换课型 QXKC/);
  const asyncMismatch = fakePage({ submit: { stage: 'submit', code: '1' }, status: { ok: true, code: '-1', message: '类型不匹配' } });
  const am = makeAgent(asyncMismatch.page);
  const asyncCourse = grabCourse({ submitType: 'TJKC', queryType: 'TJKC', teachingClassType: 'TJKC' });
  const rAsync = await am.agent.attemptStandardFastEnrollment(asyncCourse, { result: { hasTest: false } });
  assert.equal(rAsync.kind, 'temporary');
  assert.equal(asyncCourse.submitType, 'QXKC');
  const doneNoResult = fakePage({ submit: { stage: 'submit', code: '1' }, status: { ok: true, code: '1', message: '处理完成' }, results: { ok: true, rows: [] } });
  const d = makeAgent(doneNoResult.page);
  const rDone = await d.agent.attemptStandardFastEnrollment(grabCourse(), { result: { hasTest: false } });
  assert.equal(rDone.kind, 'accepted');
  assert.equal(rDone.accepted, true);
  assert.equal(doneNoResult.calls.results.length, 1);
  const legacy = fakePage({ other: { stage: 'confirm', code: '1', message: '成功' } });
  const l = makeAgent(legacy.page);
  const rLegacy = await l.agent.attemptStandardFastEnrollment(grabCourse({ submitType: '', queryType: '', teachingClassType: '' }), { result: { hasTest: false } });
  assert.equal(rLegacy.success, true);
  assert.equal(rLegacy.kind, 'accepted-confirmed');
  assert.equal(legacy.calls.submit.length, 0);
  const auth = fakePage({ submit: { stage: 'submit', code: '302', auth: true, message: '登录状态失效' } });
  const au = makeAgent(auth.page);
  const rAuth = await au.agent.attemptStandardFastEnrollment(grabCourse(), { result: { hasTest: false } });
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
    agent.noResponseGraceMs = 0;
    const task = grabCourse({ ...exact, hasTest: true, status: 'queued' });
    store.state.courses.push(task);
    await agent.checkGrabCourse(task);
    assert.equal(store.state.completed[0]?.status || task.status, expected);
    assert.ok(calls.results.length >= 1);
    if (expected === 'pending-verification') await agent.checkGrabCourse(task);
    else assert.equal(calls.results.length, 1);
    assert.equal(calls.submit.length, 1);
  }
});

test('finished queue entries yield to another due task while their exact result is delayed', async () => {
  const { page, calls } = fakePage({ submit: { code: '1' }, status: { code: '1' }, results: { ok: true, rows: [] } });
  const { agent, store } = makeAgent(page);
  let now = 1000;
  agent.now = () => now;
  agent.sleep = async ms => { now += ms; };
  const first = grabCourse();
  const second = grabCourse({ id: 'r2', courseNumber: 'OTHER', teachingClassId: '000456' });
  store.state.courses.push(first, second);
  await agent.checkCourse(first);
  assert.equal(first.status, 'pending-verification');
  assert.equal(now, 1000);
  await agent.checkCourse(second);
  assert.deepEqual(calls.submit.map(call => call.teachingClassId), ['000123', '000456']);
  assert.equal(second.status, 'pending-verification');
  assert.equal(calls.results.length, 2);
});

test('opaque redirects require a read-only result probe before declaring login expired', async () => {
  for (const [results, kind] of [
    [{ ok: true, rows: [] }, 'temporary'],
    [{ ok: false, auth: true, rows: [] }, 'auth'],
    [{ ok: false, transient: true, rows: [] }, 'ambiguous'],
  ]) {
    const { page, calls } = fakePage({ submit: { code: 'REDIRECT' }, results });
    const { agent, store } = makeAgent(page);
    agent.noResponseGraceMs = 0;
    const task = grabCourse();
    store.state.courses.push(task);
    const outcome = await agent.attemptStandardFastEnrollment(task);
    assert.equal(calls.results.length, 1);
    assert.equal(outcome.kind, kind);
    assert.equal(calls.submit.length, 1);
  }
});

test('live batch, campus, major and time changes prevent stale submissions', async () => {
  for (const batch of [{ code: 'B2' }, { campus: '4' }, { isMajor: '0' }, { endTime: '2025-01-01 00:00' }]) {
    const { page, calls } = fakePage({ submit: { code: '0' } });
    const { agent, store } = makeAgent(page);
    const task = grabCourse({ campus: '2', isMajor: '1', endTime: '2030-12-25 12:00' });
    store.state.courses.push(task);
    agent.readCatalogContext = async () => ({ ok: true, context: { batches: [{ code: 'B1', ...batch }] } });
    await agent.checkGrabCourse(task);
    assert.equal(calls.submit.length, 0);
    assert.equal(task.status, 'manual');
    assert.equal(task.campus, '2');
    assert.equal(task.attempts || 0, 0);
  }
});

test('typed demo tasks stay read-only with a visible dry run result even when global dry run is off', async () => {
  const { page, calls } = fakePage();
  const { agent, store } = makeAgent(page);
  const task = grabCourse({ dryRun: true, submitType: 'FANKC', status: 'queued' });
  store.state.courses.push(task);
  await agent.checkGrabCourse(task);
  assert.equal(task.status, 'dry-run-ok');
  assert.equal(calls.submit.length, 0);
  assert.equal(store.state.completed.length, 0);
});

test('direct grab with type context submits without requiring DOM preheat warmup', async () => {
  const { page, calls } = fakePage({ submit: { stage: 'submit', code: '1' }, status: { ok: true, code: '1', message: '成功' }, results: { ok: true, rows: [{ teachingClassId: '000123', testTeachingClassId: '', batchCode: 'B1', courseNumber: '01009075', courseName: '日语I' }] } });
  const store = { state: { settings: { dryRun: false, autoConfirm: true, grabActionGapMs: 0, maxAttempts: 8 }, courses: [] }, profile: { accountId: 'TEST-ACCOUNT' }, snapshot: () => ({ settings: {}, courses: [], completed: [] }), save() {} };
  const agent = new CourseAgent({ store, profileDir: '', emit: () => {} });
  agent.sleep = async () => {};
  agent.page = page;
  agent.running = true;
  const course = grabCourse({ id: 'r-direct', mode: 'grab', startAt: new Date(Date.now() - 1000).toISOString(), status: 'queued' });
  store.state.courses.push(course);
  agent.preflightCourseExecution = async () => ({ ok: true });
  agent.persistAndEmit = () => {};
  agent.updateRuntime = () => {};
  let captured = null;
  agent.handlePostSubmitAttempt = async (c, attempt, fallback) => { captured = { attempt, fallback }; };
  let preheatCalled = false;
  agent.preheatGrabCourse = async () => { preheatCalled = true; return false; };
  await agent.checkGrabCourse(course);
  assert.equal(preheatCalled, false);
  assert.ok(captured);
  assert.equal(calls.submit.length, 1);
  assert.equal(captured.attempt.success, true);
  assert.equal(captured.attempt.kind, 'accepted-confirmed');
  assert.equal(captured.fallback.teachingClassId, '000123');
});

test('enroll-api in-page functions run self-contained inside real Edge page.evaluate', { timeout: 60_000 }, async t => {
  const fs = require('node:fs');
  const http = require('node:http');
  const { chromium } = require('playwright-core');
  const exe = [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean).find(p => fs.existsSync(p));
  if (!exe) { t.skip('未找到本机 Edge'); return; }

  const received = [];
  let loginFollows = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/login') {
        loginFollows += 1;
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body>login</body></html>');
        return;
      }
      if (u.pathname.endsWith('/elective/volunteer.do')) {
        const params = new URLSearchParams(raw);
        const addParam = JSON.parse(params.get('addParam') || '{}');
        received.push({ kind: 'submit', path: u.pathname, token: req.headers.token, data: addParam.data });
        if (addParam.data && addParam.data.teachingClassId === 'TC-REDIRECT') {
          res.writeHead(302, { Location: '/login' });
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json;charset=UTF-8' });
        res.end(JSON.stringify({ code: '0', msg: '当前未在选课开放时间' }));
        return;
      }
      if (u.pathname.endsWith('/elective/studentstatus.do')) {
        received.push({ kind: 'status', path: u.pathname, token: req.headers.token, body: raw });
        res.writeHead(200, { 'Content-Type': 'application/json;charset=UTF-8' });
        res.end(JSON.stringify({ code: '-1', msg: '处理失败：课程已满' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html;charset=UTF-8' });
      res.end('<html><body>mock school page</body></html>');
    });
  });
  // 避开 Chromium 拒绝访问的低位端口。并行测试可能已占用候选端口。
  const { once } = require('node:events');
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      server.listen(20000 + Math.floor(Math.random() * 20000), '127.0.0.1');
      await once(server, 'listening');
      break;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  if (!server.listening) throw new Error('本地模拟服务端口分配失败');
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser = null;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
    const page = await browser.newPage();
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
    await t.test('snip 遇到班号变化或重复按钮时转人工且零点击', async () => {
      const { agent } = makeAgent(page);
      const course = { mode: 'snip', courseNumber: 'C1', teachingClassId: 'TC1' };
      await page.setContent('<div class="cv-row"><span class="cv-school-number-col">C1</span><span class="cv-school-jxbid-col">TC2</span><button class="cv-choice" onclick="window.clicked = true">选课</button></div>');
      const result = { ...course, choice: page.locator('.cv-choice').first() };
      assert.equal((await agent.attemptStandardEnrollment(course, result)).kind, 'manual');
      await page.evaluate(() => {
        document.querySelector('.cv-school-jxbid-col').innerText = 'TC1';
        const button = document.querySelector('.cv-choice');
        button.after(button.cloneNode(true));
      });
      assert.equal((await agent.attemptStandardEnrollment(course, result)).kind, 'manual');
      assert.equal(await page.evaluate(() => Boolean(window.clicked)), false);
    });
    await t.test('snip 保留开放时间提示，仅页面提示时仍先核验', async () => {
      const { agent } = makeAgent(page);
      const course = { mode: 'snip', courseNumber: 'C1', teachingClassId: 'TC1' };
      await page.setContent(`<div class="cv-row"><span class="cv-school-number-col">C1</span>
        <span class="cv-school-jxbid-col">TC1</span><button class="cv-choice" onclick="document.querySelector('.bh-tip').hidden = false">选择</button>
        </div><div class="bh-tip" hidden>当前未在选课开放时间</div>`);
      const result = await agent.attemptStandardEnrollment(course, {
        ...course, row: page.locator('.cv-row'), choice: page.locator('.cv-choice'),
      });
      assert.equal(result.success, false);
      assert.equal(result.uncertain, true);
      assert.equal(result.message, '当前未在选课开放时间');
    });
    await t.test('snip 仅勾选唯一精确匹配的实验班号', async () => {
      const { agent } = makeAgent(page);
      const course = { mode: 'snip', teachingClassId: 'ABC', testTeachingClassId: '001' };
      const token = agent.modeToken('snip');
      await page.setContent(`<table class="syk-table">
        <tr><td><input type="radio" name="lab" value="1001"></td><td>1001</td></tr>
        <tr><td><input type="radio" name="lab" value="001"></td><td>001</td></tr>
      </table><button id="testCourse_choice_btn">确认</button>`);
      await agent.handleExperimentDialog(course, token);
      assert.equal(await page.locator('input:checked').inputValue(), '001');
      await page.evaluate(() => {
        document.querySelector('input:checked').checked = false;
        document.querySelector('input').value = '001';
      });
      await assert.rejects(agent.handleExperimentDialog(course, token), /实验班/);
      assert.equal(await page.locator('input:checked').count(), 0);
    });
    await page.evaluate(() => {
      sessionStorage.setItem('studentInfo', JSON.stringify({ code: '00999999', campus: '2' }));
      sessionStorage.setItem('token', 'fictional-browser-token-001');
      sessionStorage.setItem('language', 'zh_cn');
      sessionStorage.setItem('currentCampus', JSON.stringify({ code: '4', name: '虚构校区四' }));
    });

    const r1 = await page.evaluate(EnrollApi.submitVolunteerInPage, {
      pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B-REAL-1', teachingClassId: 'TC-REAL-1',
      teachingClassType: 'XGXK', testTeachingClassId: 'LAB-REAL-9', campus: '3', isMajor: '0', timeoutMs: 3000,
    });
    assert.deepEqual(r1, { stage: 'submit', code: '0', message: '当前未在选课开放时间' });
    assert.equal(received[0].path, '/xsxkapp/sys/xsxkapp/elective/volunteer.do');
    assert.equal(received[0].token, 'fictional-browser-token-001');
    assert.equal(received[0].data.campus, '3');
    assert.equal(received[0].data.isMajor, '0');
    assert.equal(received[0].data.electiveBatchCode, 'B-REAL-1');
    assert.equal(received[0].data.testTeachingClassID, 'LAB-REAL-9');

    const r2 = await page.evaluate(EnrollApi.submitVolunteerInPage, {
      batchCode: 'B-REAL-2', teachingClassId: 'TC-REAL-2',
      teachingClassType: 'TJKC', campus: '', isMajor: '', timeoutMs: 3000,
    });
    assert.equal(r2.code, '0');
    assert.equal(received[1].path, '/xsxkapp/sys/xsxkapp/elective/volunteer.do');
    assert.equal(received[1].data.campus, '4', '任务 campus 为空时回退页面 currentCampus');
    assert.equal(received[1].data.isMajor, '1', 'isMajor 为空时回退默认 "1"');

    const r3 = await page.evaluate(EnrollApi.submitVolunteerInPage, {
      batchCode: 'B-REAL-3', teachingClassId: 'TC-REDIRECT', teachingClassType: 'TJKC', timeoutMs: 3000,
    });
    assert.equal(r3.code, 'REDIRECT');
    assert.ok(!r3.auth);
    assert.equal(loginFollows, 0, 'redirect:manual 不得跟随 302 到登录页');

    const r4 = await page.evaluate(EnrollApi.readStudentStatusInPage, { timeoutMs: 3000 });
    assert.deepEqual(r4, { ok: true, code: '-1', message: '处理失败：课程已满', queueState: 'failed' });
    const statusCall = received.find(x => x.kind === 'status');
    assert.ok(statusCall);
    assert.equal(new URLSearchParams(statusCall.body).get('studentCode'), '00999999');
    assert.equal(statusCall.token, 'fictional-browser-token-001');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('queryCourseResults uses manual redirect, paginates all pages, and reports partial page failures as incomplete', async () => {
  const calls = [];
  installPage(async (url, init = {}) => {
    const u = new URL(url);
    const page = Number(u.searchParams.get('pageNumber'));
    calls.push({ page, size: u.searchParams.get('pageSize'), redirect: init.redirect, xrw: init.headers && init.headers['X-Requested-With'] });
    if (page === 0) {
      return jsonResponse({ code: '1', totalCount: '60', pageSize: '50', dataList: Array.from({ length: 50 }, (_, i) => ({ teachingClassID: 'FILL' + String(i).padStart(3, '0'), courseNumber: 'CF' + i })) });
    }
    if (page === 1) {
      return jsonResponse({ code: '1', totalCount: '60', pageSize: '50', dataList: [
        { teachingClassID: 'TARGET001', testTeachingClassID: 'LAB01', courseNumber: 'CN01', courseName: '虚构目标课', teacherName: '虚构教师' },
        ...Array.from({ length: 9 }, (_, i) => ({ teachingClassID: 'G' + i, courseNumber: 'CG' + i })),
      ] });
    }
    throw new Error('unexpected extra page request: ' + page);
  });
  const page = { isClosed: () => false, evaluate: async (fn, arg) => fn(arg) };
  const { agent } = makeAgent(page);
  const course = { batchCode: 'B1', teachingClassId: 'TARGET001', testTeachingClassId: 'LAB01', courseNumber: 'CN01' };
  const res = await agent.queryCourseResults(course);
  assert.equal(res.ok, true);
  assert.equal(res.complete, true);
  assert.equal(res.pages, 2);
  assert.equal(res.rows.length, 60);
  assert.ok(agent.findExactResultRow(course, res.rows), '第二页中的精确教学班必须被找到');
  assert.deepEqual(calls.map(c => c.page), [0, 1]);
  assert.equal(calls.every(c => c.size === '50' && c.redirect === 'manual' && c.xrw === 'XMLHttpRequest'), true);

  installPage(async (url) => {
    const pageNo = Number(new URL(url).searchParams.get('pageNumber'));
    if (pageNo === 0) return jsonResponse({ code: '1', totalCount: '60', pageSize: '50', dataList: Array.from({ length: 50 }, (_, i) => ({ teachingClassID: 'ONLY' + i })) });
    return { type: 'basic', status: 200, ok: true, text: async () => '<html><body>网关错误页</body></html>' };
  });
  const { agent: agent2 } = makeAgent(page);
  const partial = await agent2.queryCourseResults(course);
  assert.equal(partial.ok, false, '后续页失败时必须返回 ok:false，同时保留已读 rows 供安全核验');
  assert.equal(partial.rows.length, 50);
  assert.equal(partial.complete, false);
  assert.ok(partial.incompleteReasons.some(r => r.includes('非 JSON')));
  assert.equal(agent2.findExactResultRow(course, partial.rows), null);
});

test('repeated or unreadable result rows cannot establish a complete miss', async () => {
  const { agent } = makeAgent({ evaluate: (fn, arg) => fn(arg) });
  const row = { teachingClassID: 'OTHER' };
  for (const result of [
    { totalCount: 2, pageSize: 1, dataList: [row] },
    { pageSize: 1, dataList: [row] },
    { totalCount: 1, dataList: [{}] },
  ]) {
    installPage(async () => jsonResponse({ code: '1', ...result }));
    const response = await agent.queryCourseResults(grabCourse());
    assert.equal(response.complete, false);
    assert.equal(response.ok, false);
    assert.ok(response.incompleteReasons.length);
  }
});

test('queryCourseResults 保留教学地点与学期，供课表解析使用', async () => {
  installPage(async (url) => {
    const pageNo = Number(new URL(url).searchParams.get('pageNumber'));
    if (pageNo > 0) return jsonResponse({ code: '1', totalCount: '3', pageSize: '50', dataList: [] });
    return jsonResponse({ code: '1', totalCount: '3', pageSize: '50', dataList: [
      { teachingClassID: 'TC-A', testTeachingClassID: '', courseNumber: 'CN01', courseName: '虚构课甲', teacherName: '虚构教师', credit: '3', batchCode: 'B1', term: '2026-2027学年 第1学期', teachingPlace: '1-17周 星期一 第1节-第2节 虚设101', isMajor: '1', campus: '2', teachingClassType: 'XGXK', chooseVolunteer: '1', hasTest: '0' },
      { teachingClassID: 'TC-B', courseNumber: 'CN02', courseName: '虚构课乙', place: '2-16周 星期二 第5节 虚设205' },
      { teachingClassID: 'TC-C', courseNumber: 'CN03', courseName: '虚构课丙' },
    ] });
  });
  const { agent } = makeAgent({ evaluate: (fn, arg) => fn(arg) });
  const res = await agent.queryCourseResults({ batchCode: 'B1' });
  assert.equal(res.ok, true);
  const byId = Object.fromEntries(res.rows.map((row) => [row.teachingClassId, row]));
  assert.equal(byId['TC-A'].teachingPlace, '1-17周 星期一 第1节-第2节 虚设101');
  assert.equal(byId['TC-A'].term, '2026-2027学年 第1学期');
  assert.equal(byId['TC-A'].isMajor, '1');
  assert.equal(byId['TC-A'].campus, '2');
  assert.equal(byId['TC-A'].teachingClassType, 'XGXK');
  assert.equal(byId['TC-A'].chooseVolunteer, '1');
  assert.equal(byId['TC-A'].hasTest, '0');
  assert.equal(byId['TC-A'].batchCode, 'B1');
  assert.equal(byId['TC-B'].teachingPlace, '2-16周 星期二 第5节 虚设205', 'place 作为教学地点别名保留');
  assert.equal(byId['TC-B'].term, undefined, '缺失的学期不编造字段');
  assert.equal(byId['TC-C'].teachingPlace, '');
  assert.equal(agent.findExactResultRow(grabCourse({ teachingClassId: 'TC-A', testTeachingClassId: '' }), res.rows).teachingClassId, 'TC-A');
});

test('queryCourseResults 规范化学分：数字字符串转数字，空值与无效值保留为 null 而非 0', async () => {
  installPage(async () => jsonResponse({ code: '1', totalCount: '6', pageSize: '50', dataList: [
    { teachingClassID: 'CR-A', courseNumber: 'CN01', credit: '3' },
    { teachingClassID: 'CR-B', courseNumber: 'CN02', credit: ' 2.5 ' },
    { teachingClassID: 'CR-C', courseNumber: 'CN03', credit: '' },
    { teachingClassID: 'CR-D', courseNumber: 'CN04', credit: 'abc' },
    { teachingClassID: 'CR-E', courseNumber: 'CN05', credit: null },
    { teachingClassID: 'CR-F', courseNumber: 'CN06' },
  ] }));
  const { agent } = makeAgent({ evaluate: (fn, arg) => fn(arg) });
  const res = await agent.queryCourseResults({ batchCode: 'B1' });
  assert.equal(res.ok, true);
  const credits = Object.fromEntries(res.rows.map(row => [row.teachingClassId, row.credit]));
  assert.deepEqual(credits, { 'CR-A': 3, 'CR-B': 2.5, 'CR-C': null, 'CR-D': null, 'CR-E': null, 'CR-F': null });
  assert.equal(typeof credits['CR-A'], 'number');
});

test('queryCourseResults uses publicCourseResult for XGXK and courseResult for major courses', async () => {
  const paths = [];
  installPage(async url => {
    paths.push(new URL(url).pathname);
    return jsonResponse({ code: '1', totalCount: '0', dataList: [] });
  });
  const { agent } = makeAgent({ evaluate: (fn, arg) => fn(arg) });
  await agent.queryCourseResults({ batchCode: 'B1', teachingClassType: 'XGXK' });
  await agent.queryCourseResults({ batchCode: 'B1', teachingClassType: 'FANKC' });
  assert.deepEqual(paths, [
    '/xsxkapp/sys/xsxkapp/elective/publicCourseResult.do',
    '/xsxkapp/sys/xsxkapp/elective/courseResult.do',
  ]);
});

test('queryCourseResults treats manual redirect/html first page as read-only failure without throwing', async () => {
  const inits = [];
  installPage(async (url, init = {}) => {
    inits.push(init);
    return { type: 'opaqueredirect', status: 0, ok: false, text: async () => '' };
  });
  const page = { isClosed: () => false, evaluate: async (fn, arg) => fn(arg) };
  const { agent } = makeAgent(page);
  const auth = await agent.queryCourseResults({ batchCode: 'B1' });
  assert.equal(auth.ok, false);
  assert.equal(auth.auth, true);
  assert.equal(auth.code, '302');
  assert.deepEqual(auth.rows, []);
  assert.equal(inits[0].redirect, 'manual');

  installPage(async () => ({ type: 'basic', status: 200, ok: true, text: async () => '<html>未开放或限流页面</html>' }));
  const nonJson = await agent.queryCourseResults({ batchCode: 'B1' });
  assert.equal(nonJson.ok, false);
  assert.equal(nonJson.transient, true);
  assert.equal(nonJson.code, 'BAD_JSON');
  assert.deepEqual(nonJson.rows, []);

  installPage(async () => jsonResponse({ code: '1', totalCount: '0', dataList: [] }));
  const empty = await agent.queryCourseResults({ batchCode: 'B1' });
  assert.equal(empty.ok, true);
  assert.equal(empty.complete, true);
  assert.deepEqual(empty.rows, []);
});

test('submitVolunteerInPage refuses missing campus with manual result and no volunteer.do request', async () => {
  let fetched = 0;
  installPage(async () => { fetched += 1; return jsonResponse({ code: '1', msg: 'should not send' }); }, {
    studentInfo: JSON.stringify({ code: '20260001' }),
    currentCampus: JSON.stringify({}),
  });
  const res = await EnrollApi.submitVolunteerInPage({
    pathPrefix: '/xsxkapp/sys/xsxkapp', batchCode: 'B1', teachingClassId: 'TC1', teachingClassType: 'TJKC', campus: '',
  });
  assert.equal(res.stage, 'prepare');
  assert.equal(res.code, 'CAMPUS_MISSING');
  assert.equal(res.manual, true);
  assert.match(res.message, /缺少校区/);
  assert.equal(fetched, 0, '缺失校区不得发送任何 volunteer.do 请求');
});

test('学号核对只发去重脱敏提示日志，不拦截发送也不写任务字段', async () => {
  function makeEnv(profile, activeProfileId, sessionCode) {
    const store = {
      state: { settings: { dryRun: false }, courses: [], completed: [], profile },
      profile,
      activeProfileId,
      save() {},
      snapshot() { return { settings: { dryRun: false }, courses: [], completed: [] }; },
    };
    const events = [];
    const agent = new CourseAgent({ store, profileDir: '', emit: (type, payload) => events.push({ type, payload }) });
    agent.page = { evaluate: async () => sessionCode };
    return { agent, store, events };
  }
  const warns = env => env.events.filter(e => e.type === 'log' && e.payload.data && e.payload.data.identityWarning === true);
  const warnPayload = env => JSON.stringify(warns(env).map(e => ({ message: e.payload.message, data: e.payload.data })));
  const course = id => ({ id, courseNumber: 'C1', teachingClassId: 'T1', mode: 'snip', status: 'queued' });

  let env = makeEnv(null, null, '20260001');
  let c = course('default-workspace');
  assert.equal(await env.agent.checkIdentityBeforeAction(c), true);
  assert.equal(c.status, 'queued');
  assert.equal(warns(env).length, 1);
  assert.match(warns(env)[0].payload.message, /默认工作区/);
  assert.equal(warnPayload(env).includes('20260001'), false);
  assert.equal(env.agent.running, false);

  env = makeEnv({ accountId: '001' }, 'p1', '002');
  c = course('mismatch');
  assert.equal(await env.agent.checkIdentityBeforeAction(c), true);
  assert.equal(c.status, 'queued');
  assert.equal(c.identityMismatch, undefined);
  assert.equal(c.lastError, undefined);
  assert.equal(warns(env).length, 1);
  assert.equal(warns(env)[0].payload.level, 'warn');
  assert.deepEqual(warns(env)[0].payload.data, { identityWarning: true });
  assert.match(warns(env)[0].payload.message, /仅提示/);
  const warnJson = warnPayload(env);
  assert.equal(warnJson.includes('001'), false);
  assert.equal(warnJson.includes('002'), false);
  // 同一阶段重复检查去重
  assert.equal(await env.agent.checkIdentityBeforeAction(c), true);
  assert.equal(warns(env).length, 1);
  // 一致后清除去重，再次不一致可再次提示
  env.agent.page.evaluate = async () => '001';
  assert.equal(await env.agent.checkIdentityBeforeAction(c), true);
  assert.equal(warns(env).length, 1);
  env.agent.page.evaluate = async () => '002';
  assert.equal(await env.agent.checkIdentityBeforeAction(c), true);
  assert.equal(warns(env).length, 2);
  // 连续不一致但切换登录账号：重新提示
  env.agent.page.evaluate = async () => '003';
  assert.equal(await env.agent.checkIdentityBeforeAction(c), true);
  assert.equal(warns(env).length, 3, '切换登录账号后重新提示');
  env.agent.page.evaluate = async () => '002';
  assert.equal(await env.agent.checkIdentityBeforeAction(c), true);
  assert.equal(warns(env).length, 4, '切回先前的登录账号也要重新提示');
  // 学号变更：重新提示
  env.store.profile.accountId = '004';
  env.store.state.profile = { accountId: '004' };
  assert.equal(await env.agent.checkIdentityBeforeAction(c), true);
  assert.equal(warns(env).length, 5, '学号变更后重新提示');

  env = makeEnv({ accountId: '001' }, 'p1', '001');
  c = course('match');
  assert.equal(await env.agent.checkIdentityBeforeAction(c), true);
  assert.equal(c.status, 'queued');
  assert.equal(warns(env).length, 0);

  env.store.profile = { accountId: '002' };
  env.store.state.profile = { accountId: '002' };
  c = course('after-switch');
  assert.equal(await env.agent.checkIdentityBeforeAction(c), true, '切换档案后继续按登录账号发送');
  assert.equal(warns(env).length, 1);

  env = makeEnv({ accountId: '001' }, 'p1', '');
  c = course('no-session-code');
  assert.equal(await env.agent.checkIdentityBeforeAction(c), true);
  assert.match(warns(env)[0].payload.message, /无法从选课页面确认/);

  env = makeEnv({}, 'p1', '001');
  c = course('missing-account');
  assert.equal(await env.agent.checkIdentityBeforeAction(c), true);
  assert.match(warns(env)[0].payload.message, /未填写学号/);
});

test('身份不一致时继续状态轮询并精确核验，只提示一次且同一任务不重复提交', async () => {
  const events = [];
  const exactRow = {
    courseNumber: '01009075', teachingClassId: '000123', testTeachingClassId: '',
    batchCode: 'B1', courseName: '日语I',
  };
  const page = fakePage({
    submit: { stage: 'submit', code: '1', message: '选课请求已提交' },
    status: { ok: true, code: '0', message: '处理中' },
    results: { ok: true, rows: [exactRow] },
    studentCode: () => 'OTHER-STUDENT',
  });
  const { agent } = makeAgent(page.page, { dryRun: false }, (type, payload) => events.push({ type, payload }));
  const course = grabCourse();
  const res = await agent.attemptStandardFastEnrollment(course, {});
  assert.equal(res.success, true, JSON.stringify(res));
  assert.equal(res.kind, 'accepted-confirmed');
  assert.equal(res.exactSelected, true);
  assert.ok(page.calls.status.length >= 1, '身份不一致时仍继续状态轮询');
  assert.ok(page.calls.results.length >= 1, '身份不一致时仍继续精确结果核验');
  assert.equal(page.calls.submit.length, 1, '同一任务不得重复提交');
  const warns = events.filter(e => e.type === 'log' && e.payload.data && e.payload.data.identityWarning === true);
  assert.equal(warns.length, 1, '提交后阶段只提示一次');
  assert.equal(warns[0].payload.level, 'warn');
  assert.deepEqual(warns[0].payload.data, { identityWarning: true });
  assert.match(warns[0].payload.message, /仅提示/);
  const warnJson = JSON.stringify(warns.map(e => ({ message: e.payload.message, data: e.payload.data })));
  assert.equal(warnJson.includes('OTHER-STUDENT'), false, '日志不得写入登录学号');
  assert.equal(warnJson.includes('TEST-ACCOUNT'), false, '日志不得写入档案学号');
  assert.equal(course.identityMismatch, undefined);
  assert.equal(course.lastResult && course.lastResult.identityWarning, undefined);
});
