const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CourseAgent } = require('../src/course-agent');

function makeClock(start = Date.UTC(2026, 11, 24, 4, 0, 0)) { // 2026-12-24 12:00 北京时间
  let t = start;
  return { now: () => t, set: v => { t = v; }, sleep: async ms => { t += Math.max(0, ms); } };
}

function makeStore(courses = [], settings = {}, completed = []) {
  const state = {
    settings: {
      portal: 'standard', watchMinSeconds: 20, watchMaxSeconds: 30, rushActionGapMs: 0,
      autoConfirm: true, autoPickExperiment: false, dryRun: true,
      maxAttempts: 8, baseBackoffMs: 1000, batchDeadlineAt: null,
      ...settings,
    },
    courses,
    completed,
    profile: { accountId: 'TEST-ACCOUNT' },
  };
  return {
    state,
    profile: { accountId: 'TEST-ACCOUNT' },
    saves: 0,
    save() { this.saves += 1; },
    snapshot() { return JSON.parse(JSON.stringify(this.state)); },
  };
}

function makeRushTask(id, overrides = {}) {
  return {
    id,
    courseNumber: overrides.courseNumber || 'C10001',
    teachingClassId: overrides.teachingClassId || 'TC-101',
    testTeachingClassId: overrides.testTeachingClassId !== undefined ? overrides.testTeachingClassId : '',
    mode: 'rush',
    startAt: new Date(Date.UTC(2026, 11, 24, 4, 0, 0) - 60_000).toISOString(),
    status: 'queued',
    nextCheckAt: 0,
    attempts: 0,
    lastResult: null,
    lastError: null,
    createdAt: new Date(Date.now() - 10_000).toISOString(),
    ...overrides,
  };
}

function setupAgent(courses, settings = {}) {
  const clock = makeClock();
  const store = makeStore(courses, settings);
  const events = [];
  const agent = new CourseAgent({
    store, profileDir: '', emit: (type, payload) => events.push({ type, payload }),
    sleepFn: ms => clock.sleep(ms), nowFn: () => clock.now(),
  });
  agent.page = { isClosed: () => false, url: () => 'https://jwxk.jnu.edu.cn/mock', evaluate: async () => 'TEST-ACCOUNT' };
  agent.selectionGeneration = 1;
  agent.verifyTimeoutMs = 1000;
  agent.verifyPollMs = 200;
  for (const c of courses) {
    agent.rushWarmups.set(c.id, {
      page: agent.page,
      generation: 1,
      result: { courseName: c.courseName || '合成课程', teachingClassId: c.teachingClassId, hasTest: !!c.hasTest },
    });
  }
  return { agent, store, clock, events };
}

test('默认演练：抢课与蹲课均 0 次提交，不把模拟结果写进 completed', async () => {
  const rush = makeRushTask('r1');
  const watch = { ...makeRushTask('w1', { teachingClassId: 'TC-201', courseNumber: 'C20002' }), mode: 'watch', startAt: null };
  const { agent, store } = setupAgent([rush, watch], { autoConfirm: true }); // 未传 dryRun 时默认演练

  let rushSubmits = 0, watchClicks = 0, evalCalls = 0;
  agent.attemptPreheatedEnrollment = async () => { rushSubmits += 1; return { success: true }; };
  agent.attemptEnrollment = async () => { watchClicks += 1; return { success: true }; };
  agent.page.evaluate = async () => { evalCalls += 1; return {}; };
  agent.refreshWatchCourseData = async () => {};
  agent.searchCourse = async c => ({
    matches: [{
      courseNumber: c.courseNumber, courseName: '合成课程', teachingClassId: c.teachingClassId,
      capacityText: '1/50', fullFlag: '0', isFull: false, choiceVisible: true,
      disabled: false, isConflict: false, alreadySelected: false, hasTest: false,
    }],
    durationMs: 5, totalRows: 1, pagesScanned: 1,
  });

  await agent.checkCourse(rush);
  await agent.checkCourse(watch);
  const lowLevel = await agent.attemptStandardFastEnrollment(rush, { result: { hasTest: false } });

  assert.equal(lowLevel.dryRun, true);
  assert.equal(rushSubmits, 0);
  assert.equal(watchClicks, 0);
  assert.equal(evalCalls, 0, '底层直选函数 evaluate 也不得在演练中被调用');
  assert.equal(rush.status, 'dry-run-ok');
  assert.equal(watch.status, 'dry-run-ok');
  assert.equal(store.state.completed.length, 0);
  assert.equal(store.state.courses.length, 2);
});

test('超时/断线结果不明：先查结果，未查到保留待核验且绝不自动重发，后续精确匹配只记一次成功', async () => {
  const course = makeRushTask('r-timeout');
  const { agent, store } = setupAgent([course], { dryRun: false });
  let submits = 0;
  agent.attemptPreheatedEnrollment = async () => {
    submits += 1;
    return { success: false, code: 'TIMEOUT', kind: 'ambiguous', message: '学校未在 15 秒内返回最终结果', durationMs: 15000 };
  };
  const serverRows = [];
  agent.courseResultProvider = async () => ({ ok: true, rows: serverRows.slice() });

  await agent.checkCourse(course);
  assert.equal(submits, 1);
  assert.equal(course.status, 'pending-verification');
  assert.ok(course.pendingVerification);
  assert.equal(agent.publicState().pendingVerifications.length, 1);

  // 再跑多次检查也不重发
  await agent.checkCourse(course);
  assert.equal(submits, 1, '待核验状态下严禁再次调用选课提交');
  assert.equal(store.state.completed.length, 0);

  // 结果迟到出现（精确教学班匹配） -> 手动核验后成功移入历史一次
  serverRows.push({ teachingClassId: course.teachingClassId, testTeachingClassId: '', batchCode: '' });
  await agent.verifyTaskNow(course.id);
  assert.equal(store.state.completed.length, 1);
  assert.equal(store.state.courses.length, 0);
  await agent.verifyTaskNow(course.id);
  assert.equal(store.state.completed.length, 1, '重复核验只记录一次成功');
});

test('超时后核验窗口内迟到成功：自动核验通过，提交次数仍为 1', async () => {
  const course = makeRushTask('r-late');
  const { agent, store, clock } = setupAgent([course], { dryRun: false });
  let submits = 0, queries = 0;
  agent.attemptPreheatedEnrollment = async () => { submits += 1; return { success: false, kind: 'ambiguous', code: 'NETWORK', message: '网络超时' }; };
  agent.courseResultProvider = async () => {
    queries += 1;
    const appear = queries >= 4;
    return { ok: true, rows: appear ? [{ teachingClassId: 'TC-101', testTeachingClassId: '', batchCode: '' }] : [] };
  };
  await agent.checkCourse(course);
  assert.equal(submits, 1);
  assert.equal(store.state.completed.length, 1);
  assert.ok(queries >= 4);
  assert.ok(clock.now() > 0);
});

test('精确匹配：结果中教学班相同但实验班不同、或批次不同均不视为成功', async () => {
  const c1 = makeRushTask('c1', { teachingClassId: 'TC-9', testTeachingClassId: 'EX-1', batchCode: 'B1' });
  const { agent: agent1, store: store1 } = setupAgent([c1], { dryRun: false });
  agent1.attemptPreheatedEnrollment = async () => ({ success: true, kind: 'accepted-confirmed', code: '1', message: '受理' });
  agent1.courseResultProvider = async () => ({ ok: true, rows: [{ teachingClassId: 'TC-9', testTeachingClassId: 'EX-OTHER', batchCode: 'B1' }] });
  await agent1.checkCourse(c1);
  assert.equal(c1.status, 'pending-verification');
  assert.equal(store1.state.completed.length, 0);

  const c2 = makeRushTask('c2', { teachingClassId: 'TC-9', testTeachingClassId: '', batchCode: 'B1' });
  const { agent: agent2, store: store2 } = setupAgent([c2], { dryRun: false });
  agent2.attemptPreheatedEnrollment = async () => ({ success: true, kind: 'accepted-confirmed', code: '1', message: '受理' });
  agent2.courseResultProvider = async () => ({ ok: true, rows: [{ teachingClassId: 'TC-9', testTeachingClassId: '', batchCode: 'B2' }] });
  await agent2.checkCourse(c2);
  assert.equal(c2.status, 'pending-verification');
  assert.equal(c2.pendingVerification.batchCode, 'B1');
  assert.equal(store2.state.completed.length, 0);
});

test('重启恢复：提交途中检查中断的任务转为待核验只查结果，纯只读检查恢复排队', async () => {
  const inFlight = makeRushTask('restart-inflight', { status: 'checking', submissionInFlight: true });
  const readOnly = makeRushTask('restart-readonly', { status: 'checking', submissionInFlight: false, courseNumber: 'C200' });
  const { agent, store } = setupAgent([inFlight, readOnly], { dryRun: false });
  agent.recoverInterruptedChecks();
  assert.equal(inFlight.status, 'pending-verification');
  assert.ok(inFlight.pendingVerification);
  assert.equal(readOnly.status, 'queued');

  let submits = 0, queries = 0;
  agent.attemptPreheatedEnrollment = async () => { submits += 1; return { success: true }; };
  agent.courseResultProvider = async () => { queries += 1; return { ok: true, rows: [] }; };
  await agent.checkCourse(inFlight);
  assert.equal(submits, 0, '重启恢复的待核验任务只查结果不重发');
  assert.ok(queries >= 1);
});

test('停止后在途提交迟到返回：记录待核验防盲重发，不调度新提交', async () => {
  const course = makeRushTask('stop-late');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-stop-test-'));
  const clock = makeClock();
  const store = makeStore([course], { dryRun: false });
  const agent = new CourseAgent({ store, profileDir: tmpDir, emit: () => {}, sleepFn: clock.sleep, nowFn: clock.now });
  agent.page = { isClosed: () => false, url: () => 'https://jwxk.jnu.edu.cn/mock', evaluate: async () => 'TEST-ACCOUNT' };
  agent.selectionGeneration = 1;
  agent.rushWarmups.set(course.id, { page: agent.page, generation: 1, result: { teachingClassId: 'TC-101', hasTest: false } });

  let release;
  let submits = 0;
  agent.attemptPreheatedEnrollment = () => { submits += 1; return new Promise(r => { release = r; }); };
  try {
    const pendingRun = agent.checkCourse(course);
    await new Promise(r => setImmediate(r));
    assert.equal(submits, 1);
    await agent.stop();
    release({ success: true, kind: 'accepted-confirmed', message: '迟到的受理成功' });
    await pendingRun;
    assert.equal(store.state.completed.length, 0);
    assert.equal(submits, 1);
    assert.equal(course.status, 'pending-verification', '停止时在途请求须转入待核验防重发');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('切换档案（store.state 被替换）后迟到回包只记原归属 lateResults，不污染新档案', async () => {
  const courseA = makeRushTask('task-A');
  const courseB = makeRushTask('task-B', { courseNumber: 'CB200', teachingClassId: 'TC-B' });
  const { agent, store, clock } = setupAgent([courseA], { dryRun: false });
  const stateA = store.state;
  let release;
  agent.attemptPreheatedEnrollment = () => new Promise(r => { release = r; });
  const runA = agent.checkCourse(courseA);
  await new Promise(r => setImmediate(r));

  // 模拟切到档案 B 的工作区
  const stateB = { settings: stateA.settings, courses: [courseB], completed: [] };
  store.state = stateB;
  agent.runSeq += 1;
  release({ success: true, kind: 'accepted-confirmed', message: 'A 的迟到受理' });
  await runA;

  assert.equal(store.state, stateB);
  assert.equal(store.state.courses.length, 1);
  assert.equal(courseB.status, 'queued');
  assert.equal(courseB.pendingVerification, undefined);
  assert.equal(store.state.completed.length, 0);
  assert.equal(agent.lateResults.length, 1);
  assert.equal(agent.lateResults[0].courseId, 'task-A');
});

test('限流退避遵循服务端等待时间并受尝试上限与批次截止约束', async () => {
  const course = makeRushTask('rate-limit', { maxAttempts: 3 });
  const { agent, clock } = setupAgent([course], { dryRun: false, maxAttempts: 3, baseBackoffMs: 500 });
  let submits = 0;
  agent.attemptPreheatedEnrollment = async () => {
    submits += 1;
    return { success: false, kind: 'rate_limit', code: '429', retryAfterMs: 5000, message: '请求过于频繁' };
  };
  const t0 = clock.now();
  await agent.checkCourse(course);
  assert.equal(submits, 1);
  assert.equal(course.status, 'retry-wait');
  assert.ok(course.nextCheckAt - t0 >= 5000, '退避必须不小于服务端要求的 5000ms');

  clock.set(course.nextCheckAt);
  await agent.checkCourse(course);
  clock.set(course.nextCheckAt);
  await agent.checkCourse(course);
  assert.equal(submits, 3);
  assert.equal(course.status, 'max-attempts');

  clock.set(course.nextCheckAt + 60_000);
  await agent.checkCourse(course);
  assert.equal(submits, 3, '达到尝试上限的终态任务不再提交');
});

test('批次截止时间已到：直接停止，0 次提交；永久拒绝只提交一次并终止自动重试', async () => {
  const expired = makeRushTask('expired');
  const env1 = setupAgent([expired], { dryRun: false, batchDeadlineAt: '2026-12-24 10:00' });
  let s1 = 0;
  env1.agent.attemptPreheatedEnrollment = async () => { s1 += 1; return { success: false }; };
  await env1.agent.checkCourse(expired);
  assert.equal(expired.status, 'deadline');
  assert.equal(s1, 0);

  const perm = makeRushTask('perm');
  const env2 = setupAgent([perm], { dryRun: false });
  let s2 = 0;
  env2.agent.attemptPreheatedEnrollment = async () => {
    s2 += 1;
    return { success: false, kind: 'permanent', code: '0', message: '不符合选课条件：专业受限' };
  };
  await env2.agent.checkCourse(perm);
  assert.equal(perm.status, 'permanent-failed');
  assert.equal(perm.lastResult.diagnostic.code, 'permanent_rejected');
  await env2.agent.checkCourse(perm);
  assert.equal(s2, 1, '永久拒绝后不再重试');
});

test('同课互斥（参考 x1nghao）：同一课程号两个不同班号只执行较早创建的一个', async () => {
  const first = makeRushTask('first', { courseNumber: 'C-MUTEX', teachingClassId: 'TC-A', createdAt: '2026-01-01T00:00:00.000Z' });
  const second = makeRushTask('second', { courseNumber: 'C-MUTEX', teachingClassId: 'TC-B', createdAt: '2026-01-01T00:01:00.000Z' });
  const { agent } = setupAgent([first, second], { dryRun: false });
  let submits = 0;
  agent.attemptPreheatedEnrollment = async () => { submits += 1; return { success: false, kind: 'permanent', message: '测试终止' }; };
  await agent.checkCourse(second);
  assert.equal(second.status, 'manual');
  assert.match(second.lastResult.message, /同课互斥/);
  assert.equal(submits, 0);
});

test('含实验班的课程未经本人指定 testTeachingClassId 时绝不自动选首个实验班', async () => {
  const course = makeRushTask('need-test');
  const { agent } = setupAgent([course], { dryRun: false, autoPickExperiment: true });
  let locatorCalls = 0, submits = 0;
  agent.page.locator = () => { locatorCalls += 1; throw new Error('不应打开/点击页面'); };
  agent.attemptPreheatedEnrollment = async () => { submits += 1; return { success: true }; };

  const r1 = await agent.attemptStandardEnrollment({ ...course, hasTest: true }, { hasTest: true });
  assert.equal(r1.success, false);
  assert.equal(r1.manual, true);

  const r2 = await agent.attemptStandardFastEnrollment(course, { result: { hasTest: true } });
  assert.equal(r2.manual, true);

  course.hasTest = true;
  course.place = '1-8周 周一 第2-3节';
  await agent.checkRushCourse(course);
  assert.equal(course.status, 'manual');
  course.mode = 'watch';
  course.status = 'queued';
  await agent.checkWatchCourse(course);
  assert.equal(course.status, 'manual');
  assert.equal(course.attempts, 0);
  assert.equal(submits, 0, '未确认实验班的抢课任务不能提交');
  assert.equal(locatorCalls, 0);
});

test('登录恢复流程仅用模拟页面对象验证：人工认证提示与未授权停止', async () => {
  const events = [];
  const clock = makeClock();
  const store = makeStore([], {});
  const agent = new CourseAgent({
    store, profileDir: '', emit: (type, payload) => {
      events.push({ type, payload });
      if (type === 'state' && agent.runtime.diagnostic?.code === 'auth_manual') agent.running = false;
    },
    sleepFn: ms => clock.sleep(ms), nowFn: () => clock.now(),
  });
  agent.beep = () => {};
  agent.notify = () => {};
  agent.running = true;
  agent.accessDeniedText = async () => '';
  agent.isSelectionApp = async () => false;
  agent.enterSelectionIfNeeded = async () => false;
  agent.graduateDomainPage = async () => null;
  agent.isManualAuthenticationPage = async () => true;
  agent.clickFirstVisible = async () => false;
  agent.page = {
    url: () => 'https://authserver.jnu.edu.cn/authserver/login',
    goto: async () => {},
  };
  // recoverLogin 内人工等待使用全局 sleep(2s)：首次进入 auth_manual 时置 running=false，第二轮循环条件退出
  let manualNotified = false;
  agent.updateRuntime = function (patch) {
    Object.assign(this.runtime, patch);
    if (this.runtime.diagnostic?.code === 'auth_manual' && !manualNotified) {
      manualNotified = true;
      this.running = false;
    }
  };
  await agent.recoverLogin();
  assert.equal(agent.runtime.login, 'manual');
  assert.equal(agent.runtime.diagnostic.code, 'auth_manual');

  const envDenied = setupAgent([]);
  envDenied.agent.beep = () => {};
  envDenied.agent.notify = () => {};
  envDenied.agent.running = true;
  envDenied.agent.accessDeniedText = async () => '未获得本系统访问授权';
  const rDenied = await envDenied.agent.recoverLogin();
  assert.equal(rDenied, false);
  assert.equal(envDenied.agent.running, false);
  assert.equal(envDenied.agent.runtime.diagnostic.code, 'access_denied');
});

test('BUG-13 日志脱敏：token/cookie/完整学号/邮箱不进入日志；提交途中的中断记录恢复为待核验且不重发', () => {
  const course = makeRushTask('bug13-recover', { status: 'checking', submissionInFlight: true });
  const { agent, store } = setupAgent([course], { dryRun: false });
  const events = [];
  agent.emit = (type, payload) => { if (type === 'log') events.push(payload); };
  agent.log('info', 'token=fake-token cookie=sid=abc 学号 2026123456 邮箱 fake@example.com', {
    token: 'secret-token', cookie: 'sid=abc', studentCode: '2026123456',
    nested: { authorization: 'Bearer secret', studentInfo: { code: '2026123456' } },
    courseNumber: '08060169', note: 'contact fake@example.com token=abc123456',
  });
  const raw = JSON.stringify(events);
  assert.ok(raw.includes('[redacted]'));
  for (const forbidden of ['fake-token', 'secret-token', 'sid=abc', '2026123456', 'fake@example.com', 'Bearer secret', 'abc123456']) {
    assert.equal(raw.includes(forbidden), false, '日志不得包含：' + forbidden);
  }

  const beforeSaves = store.saves;
  agent.recoverInterruptedChecks();
  assert.ok(store.saves > beforeSaves, '恢复状态必须持久化');
  assert.equal(course.status, 'pending-verification');
  assert.ok(course.pendingVerification);
  assert.equal(course.submissionInFlight, false);
});
