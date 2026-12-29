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
      portal: 'standard', snipMinSeconds: 20, snipMaxSeconds: 30, grabActionGapMs: 0,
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

function makeGrabTask(id, overrides = {}) {
  return {
    id,
    courseNumber: overrides.courseNumber || 'C10001',
    teachingClassId: overrides.teachingClassId || 'TC-101',
    testTeachingClassId: overrides.testTeachingClassId !== undefined ? overrides.testTeachingClassId : '',
    mode: 'grab',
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
    agent.grabWarmups.set(c.id, {
      page: agent.page,
      generation: 1,
      result: { courseName: c.courseName || '合成课程', teachingClassId: c.teachingClassId, hasTest: !!c.hasTest },
    });
  }
  return { agent, store, clock, events };
}

test('调度循环按同一时钟等待，任务未推进时让出事件循环', async () => {
  const course = makeGrabTask('clock', { mode: 'snip', startAt: null });
  const { agent, clock } = setupAgent([course]);
  clock.set(1000);
  course.nextCheckAt = 1500;
  agent.running = true;
  agent.runningModes.add('snip');
  agent.ensureBrowser = async () => {};
  agent.recoverLogin = async () => true;
  agent.activeCourses = () => [course];
  agent.preheatGrabAfterEntry = agent.maintainGrabReadiness = agent.preheatGrabCourses = async () => {};
  const waits = [];
  const checks = [];
  agent.sleep = async ms => {
    waits.push(ms);
    await clock.sleep(ms);
    if (waits.length >= 2) agent.running = false;
  };
  agent.processDueCourses = async () => {
    checks.push(clock.now());
    if (checks.length >= 2) agent.running = false;
  };
  await agent.runLoop();
  assert.deepEqual(checks, [1500]);
  assert.equal(waits[0], 500);
  assert.ok(waits[1] > 0);
});

test('蹲课满员结果和下次检查时间一起保存', async () => {
  const course = makeGrabTask('full-snip', { mode: 'snip', startAt: null });
  const { agent, store, clock } = setupAgent([course]);
  agent.refreshSnipCourseData = async () => {};
  agent.searchCourse = async () => ({ matches: [{
    courseName: '虚构课程', teachingClassId: course.teachingClassId, capacityText: '50/50', fullFlag: '1', isFull: true,
  }] });
  await agent.checkSnipCourse(course);
  assert.equal(course.status, 'full');
  assert.ok(course.nextCheckAt > clock.now());
  assert.equal(store.saves, 2);
});

test('waiting sessions are opt-in, rate limited, and report clock skew and lost login', async () => {
  const { agent, store, clock } = setupAgent([]);
  agent.running = true;
  let reads = 0;
  agent.page.evaluate = async () => {
    reads++;
    return { ok: true, context: { serverTime: new Date(clock.now() + 8000).toISOString() } };
  };
  await agent.checkIdleSession();
  assert.equal(reads, 0);
  store.state.settings.keepAlive = true;
  await agent.checkIdleSession();
  await agent.checkIdleSession();
  assert.equal(reads, 1);
  assert.equal(agent.runtime.diagnostic.code, 'clock_skew');
  clock.set(clock.now() + 60_000);
  agent.running = false;
  agent.keepBrowserOpen = true;
  let resumed = false;
  agent.resumeLoop = () => { resumed = true; };
  agent.page.evaluate = async () => ({ ok: false, auth: true });
  await agent.checkIdleSession();
  assert.equal(agent.runtime.login, 'manual');
  assert.equal(resumed, true);
});

test('cached enrollment alone cannot complete a task', async () => {
  const course = makeGrabTask('cached', { batchCode: 'B' });
  const { agent, store } = setupAgent([course], { dryRun: false });
  agent.knownSelectedRows = [{ batchCode: 'B', teachingClassId: course.teachingClassId }];
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [] });
  assert.equal((await agent.preflightCourseExecution(course)).ok, false);
  assert.equal(course.status, 'manual');
  assert.equal(store.state.completed.length, 0);
});

test('accepted task keeps verifying while the login differs from the profile（只提示不拦截，非阻塞去重）', async () => {
  const course = makeGrabTask('changed-login');
  const { agent, store, events } = setupAgent([course], { dryRun: false });
  await agent.handlePostSubmitAttempt(course, { kind: 'manual', accepted: true, message: '身份变更' }, {}, store.state, agent.runSeq);
  assert.equal(course.status, 'pending-verification');
  agent.page.evaluate = async () => '2024999999';
  store.profile.accountId = '2024101762';
  store.state.profile = { accountId: '2024101762' };
  const identityWarns = () => events.filter(e => e.type === 'log' && e.payload.data && e.payload.data.identityWarning === true);
  let verified = 0;
  agent.courseResultProvider = async () => { verified += 1; return { ok: true, complete: true, rows: [] }; };
  await agent.recheckPendingCourse(course, store.state);
  assert.equal(verified, 1, '身份不一致也必须继续核验，不拦截');
  assert.equal(course.status, 'pending-verification');
  assert.equal(/请恢复原档案|登录身份/.test(String(course.lastResult?.message || '')), false, '不得出现恢复登录身份的误导提示');
  assert.equal(identityWarns().length, 1, '提交后阶段只提示一次');
  assert.equal(identityWarns()[0].payload.level, 'warn');
  assert.deepEqual(identityWarns()[0].payload.data, { identityWarning: true });
  assert.match(identityWarns()[0].payload.message, /仅提示/);
  const warnJson = JSON.stringify(identityWarns().map(e => ({ message: e.payload.message, data: e.payload.data })));
  assert.equal(warnJson.includes('2024101762'), false, '日志不得写入档案学号');
  assert.equal(warnJson.includes('2024999999'), false, '日志不得写入登录学号');
  assert.equal(course.identityMismatch, undefined, '任务不得写入身份不一致明细');
  assert.equal(course.lastResult && course.lastResult.identityWarning, undefined, '任务不得写入身份提示');
  assert.notEqual(agent.runtime.diagnostic.code, 'identity_mismatch_advisory');
  assert.notEqual(agent.runtime.diagnostic.code, 'program_error');
  // 同一阶段重复核验：不再重复提示，但核验继续
  await agent.recheckPendingCourse(course, store.state);
  assert.equal(verified, 2);
  assert.equal(identityWarns().length, 1);
  // 登录学号恢复一致后清除去重；再次不一致可再次提示
  agent.page.evaluate = async () => '2024101762';
  await agent.recheckPendingCourse(course, store.state);
  assert.equal(verified, 3);
  assert.equal(identityWarns().length, 1);
  agent.page.evaluate = async () => '2024999999';
  await agent.recheckPendingCourse(course, store.state);
  assert.equal(verified, 4);
  assert.equal(identityWarns().length, 2);
  // 登录账号切换后仍是连续不一致：提交后阶段再次提示
  agent.page.evaluate = async () => '2024888888';
  await agent.recheckPendingCourse(course, store.state);
  assert.equal(verified, 5);
  assert.equal(identityWarns().length, 3);
});

test('selected courses sync by batch, count credits once, and discard partial or stale results', async () => {
  const { agent, store } = setupAgent([]);
  agent.running = true;
  const rows = [
    { batchCode: 'B', courseNumber: 'C', teachingClassId: '1', credit: '2.5' },
    { batchCode: 'B', courseNumber: 'C', teachingClassId: '2', credit: '2.5' },
    { batchCode: 'B', courseNumber: 'D', teachingClassId: '3', credit: null },
  ];
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows });
  assert.deepEqual(await agent.syncSelectedCourses('B'), { ok: true, count: 2, credits: 2.5, unknown: 1 });
  agent.courseResultProvider = async () => ({ ok: false, complete: false, rows: [] });
  assert.equal((await agent.syncSelectedCourses('B')).ok, false);
  assert.deepEqual(agent.publicState().selectedCourses, rows);
  const restarted = new CourseAgent({ store });
  assert.deepEqual(restarted.publicState().timetableSelectedCourses, rows);
  store.profile.accountId = 'OTHER';
  assert.deepEqual(restarted.publicState().timetableSelectedCourses, []);
  store.profile.accountId = 'TEST-ACCOUNT';
  assert.deepEqual(restarted.publicState().selectedCourses, [], '重启后的课表快照不能用作实时核验');
  agent.courseResultProvider = async () => {
    store.state = { ...store.state };
    agent.knownSelectedRows = [];
    return { ok: true, complete: true, rows };
  };
  assert.equal((await agent.syncSelectedCourses('B')).ok, false);
  assert.deepEqual(agent.publicState().selectedCourses, []);
});

test('课表只合并本次核验成功的班级，完整同步覆盖，其他任务与档案独立', async () => {
  const a = grabChoice('A', '五', { courseName: '虚构物流', testTeachingClassId: 'L1' });
  const b = grabChoice('B', '一', { teachingPlace: '' });
  const { agent, store } = runChoices([a, b]);
  const selected = () => agent.publicState().selectedCourses;
  const exact = { ...bug02ExactRow(a), credit: 2.5, teachingPlace: '1-16周 星期五 第6-8节' };
  agent.courseResultProvider = async () => [exact];
  await agent.verifyDisplayedSelection(a, agent.modeToken('grab'));
  assert.equal(selected().length, 1);
  assert.equal(selected()[0].teachingPlace, exact.teachingPlace);
  assert.equal(selected()[0].term, a.term);
  assert.equal(selected()[0].credit, 2.5);
  assert.equal((await agent.preflightCourseExecution(b)).ok, true, '另一个无时间任务不能被课表缓存误停');
  agent.courseResultProvider = async () => ({ ok: true, complete: false, rows: [] });
  assert.equal((await agent.syncSelectedCourses('B1')).ok, false);
  assert.equal(selected().length, 1);
  assert.deepEqual(agent.publicState().syncedSelectionBatches, []);
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [exact] });
  assert.equal((await agent.syncSelectedCourses('B1')).ok, true);
  const again = { ...a, id: 'again' };
  store.state.courses.push(again);
  await agent.verifyDisplayedSelection(again, agent.modeToken('grab'));
  assert.equal(selected().length, 1, '与已同步同班合并');
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [] });
  await agent.syncSelectedCourses('B2');
  assert.equal(selected().length, 1);
  await agent.syncSelectedCourses('B1');
  assert.deepEqual(selected(), [], '完整同步后已退课程不从历史恢复');
  assert.deepEqual(agent.publicState().timetableSelectedCourses, []);
  assert.deepEqual(agent.publicState().syncedSelectionBatches.sort(), ['B1', 'B2']);
  assert.equal(store.state.completed.length, 2);
  agent.completeCourse(b, bug02ExactRow(b), true);
  assert.equal(selected().length, 1);
  assert.equal(new CourseAgent({ store }).publicState().timetableSelectedCourses.length, 1);
  store.state = makeStore().state;
  assert.deepEqual(agent.publicState().timetableSelectedCourses, []);
  assert.deepEqual(selected(), [], '切档丢弃旧核验');
  assert.deepEqual(agent.publicState().syncedSelectionBatches, []);
});

test('同批次的慢同步与慢核验按查询发起顺序合并课表', async () => {
  for (const verifyFirst of [true, false]) {
    const a = grabChoice('A', '五');
    const { agent } = runChoices([a]);
    let release;
    const started = new Promise(resolve => {
      agent.courseResultProvider = async target => {
        const rows = target.id ? [bug02ExactRow(a)] : [];
        if (!!target.id === verifyFirst) await new Promise(done => { release = done; resolve(); });
        return { ok: true, complete: true, rows };
      };
    });
    const sync = () => agent.syncSelectedCourses('B1');
    const verify = () => agent.verifyDisplayedSelection(a, agent.modeToken('grab'));
    const slow = verifyFirst ? verify() : sync();
    await started;
    await (verifyFirst ? sync() : verify());
    release();
    const summary = await slow;
    if (!verifyFirst) assert.equal(summary.count, 1, '同步摘要与当前已选课表一致');
    assert.equal(agent.publicState().selectedCourses.length, verifyFirst ? 0 : 1);
  }
});

test('missing browser and changed selection controls give actionable diagnostics', async () => {
  const { agent } = setupAgent([]);
  agent.findBrowser = () => null;
  agent.page = null;
  await assert.rejects(agent.ensureBrowser(), { code: 'browser_missing' });
  const course = makeGrabTask('unknown-row', { mode: 'snip' });
  const env = setupAgent([course], { dryRun: false });
  env.agent.refreshSnipCourseData = async () => {};
  env.agent.searchCourse = async () => ({ matches: [{ teachingClassId: course.teachingClassId, choiceExists: false }] });
  let clicks = 0;
  env.agent.attemptEnrollment = async () => { clicks++; };
  await env.agent.checkCourse(course);
  assert.equal(clicks, 0);
  assert.equal(course.status, 'manual');
  assert.equal(course.lastResult.diagnostic.code, 'page_changed');
});

test('默认演练：抢课与蹲课均 0 次提交，不把模拟结果写进 completed', async () => {
  const grab = makeGrabTask('r1');
  const snip = { ...makeGrabTask('w1', { teachingClassId: 'TC-201', courseNumber: 'C20002' }), mode: 'snip', startAt: null };
  const { agent, store } = setupAgent([grab, snip], { autoConfirm: true }); // 未传 dryRun 时默认演练

  let grabSubmits = 0, snipClicks = 0, evalCalls = 0;
  agent.attemptPreheatedEnrollment = async () => { grabSubmits += 1; return { success: true }; };
  agent.attemptEnrollment = async () => { snipClicks += 1; return { success: true }; };
  agent.page.evaluate = async () => { evalCalls += 1; return {}; };
  agent.refreshSnipCourseData = async () => {};
  agent.searchCourse = async c => ({
    matches: [{
      courseNumber: c.courseNumber, courseName: '合成课程', teachingClassId: c.teachingClassId,
      capacityText: '1/50', fullFlag: '0', isFull: false, choiceVisible: true,
      disabled: false, isConflict: false, alreadySelected: false, hasTest: false,
    }],
    durationMs: 5, totalRows: 1, pagesScanned: 1,
  });

  await agent.checkCourse(grab);
  await agent.checkCourse(snip);
  const lowLevel = await agent.attemptStandardFastEnrollment(grab, { result: { hasTest: false } });

  assert.equal(lowLevel.dryRun, true);
  assert.equal(grabSubmits, 0);
  assert.equal(snipClicks, 0);
  assert.equal(evalCalls, 0, '底层直选函数 evaluate 也不得在演练中被调用');
  assert.equal(grab.status, 'dry-run-ok');
  assert.equal(snip.status, 'dry-run-ok');
  assert.equal(store.state.completed.length, 0);
  assert.equal(store.state.courses.length, 2);
});

test('超时/断线结果不明：先查结果，未查到保留待核验且绝不自动重发，后续精确匹配只记一次成功', async () => {
  const course = makeGrabTask('r-timeout');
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
  const course = makeGrabTask('r-late');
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
  const c1 = makeGrabTask('c1', { teachingClassId: 'TC-9', testTeachingClassId: 'EX-1', batchCode: 'B1' });
  const { agent: agent1, store: store1 } = setupAgent([c1], { dryRun: false });
  agent1.attemptPreheatedEnrollment = async () => ({ success: true, kind: 'accepted-confirmed', code: '1', message: '受理' });
  agent1.courseResultProvider = async () => ({ ok: true, rows: [{ teachingClassId: 'TC-9', testTeachingClassId: 'EX-OTHER', batchCode: 'B1' }] });
  await agent1.checkCourse(c1);
  assert.equal(c1.status, 'pending-verification');
  assert.equal(store1.state.completed.length, 0);

  const c2 = makeGrabTask('c2', { teachingClassId: 'TC-9', testTeachingClassId: '', batchCode: 'B1' });
  const { agent: agent2, store: store2 } = setupAgent([c2], { dryRun: false });
  agent2.attemptPreheatedEnrollment = async () => ({ success: true, kind: 'accepted-confirmed', code: '1', message: '受理' });
  agent2.courseResultProvider = async () => ({ ok: true, rows: [{ teachingClassId: 'TC-9', testTeachingClassId: '', batchCode: 'B2' }] });
  await agent2.checkCourse(c2);
  assert.equal(c2.status, 'pending-verification');
  assert.equal(c2.pendingVerification.batchCode, 'B1');
  assert.equal(store2.state.completed.length, 0);
});

test('重启恢复：提交途中检查中断的任务转为待核验只查结果，纯只读检查恢复排队', async () => {
  const inFlight = makeGrabTask('restart-inflight', { status: 'checking', submissionInFlight: true });
  const readOnly = makeGrabTask('restart-readonly', { status: 'checking', submissionInFlight: false, courseNumber: 'C200' });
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
  const course = makeGrabTask('stop-late');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-stop-test-'));
  const clock = makeClock();
  const store = makeStore([course], { dryRun: false });
  const agent = new CourseAgent({ store, profileDir: tmpDir, emit: () => {}, sleepFn: clock.sleep, nowFn: clock.now });
  agent.page = { isClosed: () => false, url: () => 'https://jwxk.jnu.edu.cn/mock', evaluate: async () => 'TEST-ACCOUNT' };
  agent.selectionGeneration = 1;
  agent.grabWarmups.set(course.id, { page: agent.page, generation: 1, result: { teachingClassId: 'TC-101', hasTest: false } });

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
  const courseA = makeGrabTask('task-A');
  const courseB = makeGrabTask('task-B', { courseNumber: 'CB200', teachingClassId: 'TC-B' });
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
  const course = makeGrabTask('rate-limit', { maxAttempts: 3 });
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
  const expired = makeGrabTask('expired');
  const env1 = setupAgent([expired], { dryRun: false, batchDeadlineAt: '2026-12-24 10:00' });
  let s1 = 0;
  env1.agent.attemptPreheatedEnrollment = async () => { s1 += 1; return { success: false }; };
  await env1.agent.checkCourse(expired);
  assert.equal(expired.status, 'deadline');
  assert.equal(s1, 0);

  const perm = makeGrabTask('perm');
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
  const first = makeGrabTask('first', { courseNumber: 'C-MUTEX', teachingClassId: 'TC-A', createdAt: '2026-01-01T00:00:00.000Z' });
  const second = makeGrabTask('second', { courseNumber: 'C-MUTEX', teachingClassId: 'TC-B', createdAt: '2026-01-01T00:01:00.000Z' });
  const { agent } = setupAgent([first, second], { dryRun: false });
  let submits = 0;
  agent.attemptPreheatedEnrollment = async () => { submits += 1; return { success: false, kind: 'permanent', message: '测试终止' }; };
  await agent.checkCourse(second);
  assert.equal(second.status, 'manual');
  assert.match(second.lastResult.message, /同课互斥/);
  assert.equal(submits, 0);
});

test('同课三个班时，末行的待核验记录也阻止新提交', async () => {
  const a = makeGrabTask('a', { createdAt: '2025-01-01', teachingClassId: 'A' });
  const b = makeGrabTask('b', { createdAt: '2025-01-02', teachingClassId: 'B' });
  const c = makeGrabTask('c', { teachingClassId: 'C', status: 'paused', pendingVerification: {} });
  const { agent } = setupAgent([a, b, c], { dryRun: false });
  assert.equal((await agent.preflightCourseExecution(a)).ok, false);
  assert.equal(a.status, 'manual');
  assert.match(a.lastResult.message, /班号 C/);
});

test('含实验班的课程未经本人指定 testTeachingClassId 时绝不自动选首个实验班', async () => {
  const course = makeGrabTask('need-test');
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
  await agent.checkGrabCourse(course);
  assert.equal(course.status, 'manual');
  course.mode = 'snip';
  course.status = 'queued';
  await agent.checkSnipCourse(course);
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
  const course = makeGrabTask('bug13-recover', { status: 'checking', submissionInFlight: true });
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

test('中文与代码学期待遇一致：备选放行、跨组备选互斥、已选互斥都不漏判', async () => {
  const code = '2026-2027-1';
  const cn = '2026-2027学年 第1学期';
  // 首选写代码学期，备选写中文学期，实际是同一学期；每组用全新对象，避免复用被上一段改过的任务
  const makeGroup = () => {
    const a = grabChoice('A', '一', { fallbackIds: ['A1'], term: code });
    const a1 = grabChoice('A1', '二', { fallbackFor: 'A', fallbackRank: 1, term: cn });
    const b = grabChoice('B', '四', { fallbackIds: ['B1'], term: cn });
    const b1 = grabChoice('B1', '三', { fallbackFor: 'B', fallbackRank: 1, term: code, courseNumber: 'A1', teachingClassId: 'TC-A1' });
    return { a, a1, b, b1 };
  };

  // 1) 首选代码学期、备选中文学期：备选应放行
  const first = makeGroup();
  const { agent } = setupAgent([first.a, first.a1, first.b, first.b1], { dryRun: false });
  agent.running = true;
  agent.runningModes.add('grab');
  agent.runTaskIds = new Set(['A', 'A1', 'B', 'B1']);
  first.a.capacityRejected = true;
  assert.equal(agent.fallbackReady(first.a1), true, '首选是代码学期、备选是中文学期时仍应放行');

  // 2) A1 被选中后，另一组里同一门课（代码学期）的备选必须被标冲突
  agent.resolveFallbacks(first.a1);
  assert.equal(first.b1.fallbackConflict, true, '跨组同学期同课程号的备选不能被漏判');
  assert.equal(first.b1.status, 'manual');

  // 3) 学校已选行用代码学期时，同学期备选也要被拦下
  const second = makeGroup();
  const selection = setupAgent([second.a, second.a1, second.b, second.b1], { dryRun: false });
  selection.agent.running = true;
  selection.agent.runningModes.add('grab');
  selection.agent.runTaskIds = new Set(['A', 'A1', 'B', 'B1']);
  selection.agent.knownSelectedRows = [{ term: code, batchCode: 'B1', courseNumber: 'A1' }];
  assert.equal(selection.agent.checkFallbackSchedule(second.a1), false, '已选行写代码学期时仍要拦下同学期备选');
  assert.equal(second.a1.fallbackConflict, true);
});
function grabChoice(id, day, extra = {}) {
  return makeGrabTask(id, {
    courseNumber: id, teachingClassId: 'TC-' + id, batchCode: 'B1', term: 'T1', credit: 2,
    teachingPlace: '1-16周 星期' + day + ' 第1-2节', submitType: 'TJKC', ...extra,
  });
}

function runChoices(tasks, settings = {}) {
  const { agent, store } = setupAgent(tasks, { dryRun: false, ...settings });
  agent.running = true;
  agent.runningModes.add('grab');
  agent.beep = agent.notify = () => {};
  const calls = [];
  const replies = new Map();
  agent.attemptPreheatedEnrollment = async task => {
    calls.push(task.id);
    return replies.get(task.id) || { kind: 'accepted-confirmed', verifiedRow: bug02ExactRow(task) };
  };
  return { agent, store, calls, replies };
}

const capacityReply = { kind: 'full', code: '-1', message: '教学班人数已满' };

test('冲突备选等首选 B：B 精确成功转 A2，B 满员才放行 A1，普通失败继续等待', async () => {
  for (const result of ['success', 'full', 'error']) {
    const a = grabChoice('A', '一', { fallbackIds: ['A1', 'A2'] });
    const b = grabChoice('B', '二');
    const a1 = grabChoice('A1', '二', { fallbackFor: 'A', fallbackRank: 1 });
    const a2 = grabChoice('A2', '三', { fallbackFor: 'A', fallbackRank: 2 });
    const { agent, replies, calls } = runChoices([a, a1, a2, b]);
    replies.set('A', capacityReply);
    if (result === 'full') replies.set('B', capacityReply);
    if (result === 'error') replies.set('B', { kind: 'temporary', code: '-1', message: '系统繁忙' });
    await agent.processDueCourses([a1, a, a1, a2, b]);
    assert.deepEqual(calls, ['A', 'B']);
    await agent.processDueCourses([a2, a1, a]);
    if (result === 'error') {
      assert.deepEqual(calls, ['A', 'B']);
      continue;
    }
    assert.deepEqual(calls, ['A', 'B', result === 'full' ? 'A1' : 'A2']);
    assert.equal(a.status, 'paused');
    assert.equal(a.fallbackIds, undefined);
    assert.equal((result === 'full' ? a2 : a1).status, 'paused');
  }
});

test('备选排队不抢占：本地等待、学校受理和退避期间，冲突组按结果继续', async () => {
  for (const outcome of ['pending', 'full', 'selected']) {
    const a = grabChoice('A', '一', { fallbackIds: ['A1'] });
    const a1 = grabChoice('A1', '二', { fallbackFor: 'A', fallbackRank: 1 });
    const b = grabChoice('B', '三', { fallbackIds: ['B1', 'B2'] });
    const b1 = grabChoice('B1', '二', { fallbackFor: 'B', fallbackRank: 1, order: 1 });
    const b2 = grabChoice('B2', '四', { fallbackFor: 'B', fallbackRank: 2 });
    const { agent, replies, calls } = runChoices([a, b, b1, b2, a1]);
    replies.set('A', capacityReply);
    replies.set('B', capacityReply);
    // 同一轮先解锁 A1，后来的 B1 即使 order 更靠前也不能抢占或越级到 B2。
    await agent.processDueCourses([a, b, b1, b2]);
    assert.deepEqual(calls, ['A', 'B']);
    assert.equal(agent.fallbackReady(a1), true);
    assert.equal(agent.fallbackReady(b1), false);
    assert.ok(!b1.fallbackConflict);

    replies.set('A1', outcome === 'pending'
      ? { kind: 'accepted', accepted: true, code: '1', message: '学校已受理' }
      : { kind: 'temporary', code: '-1', message: '系统繁忙' });
    await agent.processDueCourses([a1, b1, b2]);
    assert.deepEqual(calls, ['A', 'B', 'A1']);
    assert.equal(b1.attempts, 0);
    assert.equal(b1.status, 'queued');
    if (outcome === 'pending') {
      assert.ok(a1.pendingVerification);
      continue;
    }
    assert.equal(a1.status, 'retry-wait');
    a1.nextCheckAt = 0;
    if (outcome === 'full') replies.set('A1', capacityReply);
    else replies.delete('A1');
    await agent.processDueCourses([b1, a1]);
    if (outcome === 'selected') assert.equal(b1.fallbackConflict, true);
    await agent.processDueCourses([b1, b2]);
    assert.deepEqual(calls, ['A', 'B', 'A1', 'A1', outcome === 'full' ? 'B1' : 'B2']);
  }
});

test('同课不同班的跨组备选同时到期按 order 入队，尚未开抢的任务不占位', () => {
  const a = grabChoice('A', '一', { status: 'manual', capacityRejected: true, fallbackIds: ['A1'] });
  const b = grabChoice('B', '二', { status: 'manual', capacityRejected: true, fallbackIds: ['B1'] });
  const a1 = grabChoice('A1', '三', { fallbackFor: 'A', courseNumber: 'X', order: 2 });
  const b1 = grabChoice('B1', '四', { fallbackFor: 'B', courseNumber: 'X', order: 1 });
  const { agent } = runChoices([a, b, a1, b1]);
  assert.deepEqual(agent.activeCourses(), [b1]);
  assert.equal(agent.hasSameCourseConflict(b1), undefined);
  agent.recoverInterruptedChecks();
  b1.startAt = new Date(agent.now() + 60000).toISOString();
  assert.equal(agent.fallbackReady(a1), true);
  b1.startAt = a1.startAt;
  assert.equal(agent.fallbackReady(b1), false);
});

test('恢复备选队列时退避任务优先，等待者不占时段，暂停后释放', () => {
  const tasks = ['A', 'B', 'C'].flatMap(id => [
    grabChoice(id, '一', { status: 'manual', capacityRejected: true, fallbackIds: [id + '1'] }),
    grabChoice(id + '1', '二', { fallbackFor: id, fallbackRank: 1 }),
  ]);
  const [, a1, , b1, , c1] = tasks;
  const { agent } = runChoices(tasks);
  a1.status = 'retry-wait';
  a1.attempts = 1;
  a1.nextCheckAt = agent.now() + 5000;
  a1.teachingPlace = '1-8周 星期二 第1-2节';
  c1.teachingPlace = '9-16周 星期二 第1-2节';
  b1.order = 1;
  assert.deepEqual(agent.activeCourses(), [a1, c1]);
  a1.status = 'paused';
  assert.deepEqual(agent.activeCourses(), [c1]);
  agent.runTaskIds = new Set(['B', 'B1']);
  assert.deepEqual(agent.activeCourses(), [b1]);
});

test('备选遇到已选时间冲突跳到下一项，缺少完整时间则等待本人核对', async () => {
  for (const scenario of ['cached', 'selected-first', 'incomplete']) {
    const a = grabChoice('A', '一', { fallbackIds: ['A1', 'A2'] });
    const a1 = grabChoice('A1', '二', { fallbackFor: 'A', fallbackRank: 1 });
    const a2 = grabChoice('A2', '三', { fallbackFor: 'A', fallbackRank: 2 });
    const b = grabChoice('B', '二');
    const tasks = [a, a1, a2];
    if (scenario === 'selected-first') tasks.unshift(b);
    const { agent, calls, replies } = runChoices(tasks);
    replies.set('A', capacityReply);
    if (scenario === 'cached') agent.knownSelectedRows = [b];
    if (scenario === 'incomplete') a1.teachingPlace += '，星期五 时间待定';
    await agent.processDueCourses([...tasks]);
    if (scenario === 'incomplete') {
      assert.deepEqual(calls, ['A']);
      assert.equal(a1.status, 'manual');
    } else {
      assert.deepEqual(calls, scenario === 'cached' ? ['A', 'A2'] : ['B', 'A', 'A2']);
    }
  }
});

test('模拟直选和队列的满员回包均能放行下一顺位，核验未完成时锁住整组', async t => {
  const trace = require('../src/grab-trace');
  trace.__setNowForTests(() => trace.TRACE_DAY_START_MS + 36_000_000);
  t.after(() => trace.__resetForTests());
  for (const queued of [false, true]) {
    const a = grabChoice('A', '一', { fallbackIds: ['A1'] });
    const a1 = grabChoice('A1', '二', { fallbackFor: 'A', fallbackRank: 1 });
    const { agent, store } = setupAgent([a, a1], { dryRun: false });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grab-full-'));
    store.runtimeDir = dir;
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    agent.running = true;
    agent.runningModes.add('grab');
    agent.page.evaluate = async fn => {
      if (fn.toString().includes('volunteer.do')) return queued ? { code: '1' } : capacityReply;
      if (fn.toString().includes('studentstatus')) return capacityReply;
      return 'TEST-ACCOUNT';
    };
    await agent.processDueCourses([a]);
    assert.equal(a.capacityRejected, true);
    const receipt = JSON.parse(fs.readFileSync(path.join(dir, trace.RECEIPT_FILE_NAME), 'utf8').trim().split('\n').at(-1));
    assert.equal(receipt.msg, capacityReply.message);
    assert.equal(receipt.kind, 'full');
    assert.equal(receipt.stage, queued ? 'status' : 'submit');
    assert.equal(receipt.code, '-1');
    assert.match(fs.readFileSync(path.join(dir, trace.TRACE_FILE_NAME), 'utf8'), /capacity-rejected/);
    assert.equal(agent.fallbackReady(a1), true);
    a1.pendingVerification = { reason: '核验中' };
    delete a.capacityRejected;
    assert.equal(agent.fallbackReady(a), false);
  }
});

test('页面抢课分开记录首次受理和最终回执，演练及蹲课不写实战回执', async t => {
  const trace = require('../src/grab-trace');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grab-page-'));
  trace.__setNowForTests(() => trace.TRACE_DAY_START_MS + 36_000_000);
  t.after(() => {
    trace.__resetForTests();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const task = makeGrabTask('page');
  const { agent, store } = setupAgent([task], { dryRun: false });
  store.runtimeDir = dir;
  agent.running = true;
  agent.runningModes.add('grab');
  agent.traceGrab({ ...task, dryRun: true }, 'response', { msg: '演练' });
  agent.traceGrab({ ...task, mode: 'snip' }, 'response', { msg: '蹲课' });
  agent.page.evaluate = (fn, arg) => require('node:vm').runInNewContext('(' + fn + ')(arg)', {
    arg, setTimeout() {},
    window: {
      buildAddVolunteerParam: id => id,
      addVolunteer: () => ({ done(cb) { cb({ code: '1', msg: '  已受理\t' }); return this; }, fail() {} }),
      initProcessInterval: cb => cb({ code: '-1', message: '课容量不足，\n  请重新选择' }),
    },
  });
  const result = await agent.attemptStandardFastEnrollment(task);
  assert.equal(result.evidence[0].message, '课容量不足， 请重新选择');
  const receipts = fs.readFileSync(path.join(dir, trace.RECEIPT_FILE_NAME), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(receipts.map(row => [row.stage, row.code, row.msg]), [
    ['submit', '1', '  已受理\t'], ['confirm', '-1', '课容量不足，\n  请重新选择'],
  ]);
});

test('只有明确容量拒绝才转备选，同课不同班按三个顺位逐项执行', async () => {
  for (const reply of [{ kind: 'full', code: '-1', message: '系统队列已满' },
    { kind: 'temporary', code: '500', message: '服务器异常' }, { kind: 'ambiguous', code: 'TIMEOUT', message: '超时' }]) {
    const a = grabChoice('A', '一', { fallbackIds: ['A1'] });
    const a1 = grabChoice('A1', '二', { fallbackFor: 'A', fallbackRank: 1 });
    const { agent, calls, replies } = runChoices([a1, a]);
    agent.verifyCourseResult = async () => ({ verified: false });
    replies.set('A', reply);
    await agent.processDueCourses([a, a1]);
    assert.deepEqual(calls, ['A']);
    assert.equal(await agent.preheatGrabCourse(a1), false);
  }
  const a = grabChoice('Z', '一', { fallbackIds: ['A1', 'A2', 'A3'] });
  const choices = a.fallbackIds.map((id, i) => grabChoice(id, '二', { fallbackFor: 'Z', fallbackRank: i + 1, courseNumber: 'Z' }));
  const { agent, replies, calls } = runChoices([a, ...choices]);
  for (const id of ['Z', 'A1', 'A2']) replies.set(id, capacityReply);
  await agent.processDueCourses([a, ...choices]);
  assert.deepEqual(calls, ['Z', 'A1', 'A2', 'A3']);
});

test('学分预算精确到百分位，拦截学期错误、未知和超额项，满额只停止抢课', async () => {
  const tasks = [grabChoice('A', '一', { credit: 0.11 }), grabChoice('B', '二', { credit: undefined }),
    grabChoice('C', '三', { term: 'T2' }), grabChoice('D', '四', { credit: 0.1 }), grabChoice('E', '五')];
  const { agent, store, calls } = runChoices(tasks, { creditTerm: 'T1', termCredits: 2.2, termCreditLimit: 2.3 });
  agent.runningModes.add('snip');
  await agent.processDueCourses([...tasks]);
  assert.deepEqual(calls, ['D']);
  assert.equal(store.state.settings.termCredits, 2.3);
  assert.deepEqual([...agent.runningModes], ['snip']);
  assert.equal(agent.running, true);
  assert.deepEqual(tasks.slice(0, 3).map(item => item.status), ['manual', 'manual', 'manual']);
});

test('官网学期文字与目录代码对应同一学期，已完成课程不重复计分', () => {
  const task = grabChoice('A', '一', { term: '2026-2027-2' });
  const { agent, store } = runChoices([task], { creditTerm: '2026-2027学年 第二学期', termCredits: 2, termCreditLimit: 5 });
  store.state.completed.push({ courseNumber: task.courseNumber, term: '2026-2027学年 第2学期' });
  assert.equal(agent.completeCourse(task, bug02ExactRow(task)), true);
  assert.equal(store.state.settings.termCredits, 2);
});

test('待核验预留学分，迟到精确结果只计一次，已选基数不重复累加', async () => {
  const a = grabChoice('A', '一');
  const b = grabChoice('B', '二');
  const c = grabChoice('C', '三');
  const { agent, store, replies, calls } = runChoices([a, b, c], { creditTerm: 'T1', termCredits: 3, termCreditLimit: 5 });
  replies.set('A', { kind: 'already_selected', verifiedRow: bug02ExactRow(a) });
  replies.set('B', { kind: 'processing', accepted: true, queueFinished: true });
  await agent.processDueCourses([a, b, c]);
  assert.deepEqual(calls, ['A', 'B']);
  assert.equal(store.state.settings.termCredits, 3);
  agent.verifyCourseResult = async () => ({ verified: true, row: bug02ExactRow(b) });
  await agent.verifyTaskNow('B');
  assert.equal(await agent.verifyTaskNow('B'), false);
  assert.equal(store.state.settings.termCredits, 5);
  assert.equal(agent.running, false);
});

test('重试耗尽后仍为迟到结果预留学分，停止后手动核验只计一次', async () => {
  const a = grabChoice('A', '一', { maxAttempts: 1 });
  const b = grabChoice('B', '二');
  const { agent, store, calls, replies } = runChoices([a, b], { creditTerm: 'T1', termCredits: 3, termCreditLimit: 5 });
  replies.set('A', { code: 'TIMEOUT', kind: 'temporary', verifiedMiss: true });
  await agent.processDueCourses([a, b]);
  assert.equal(a.status, 'max-attempts');
  assert.deepEqual(calls, ['A']);
  agent.finishTasks();
  agent.verifyCourseResult = async () => ({ verified: true, row: bug02ExactRow(a) });
  assert.equal(await agent.verifyTaskNow('A'), true);
  assert.equal(await agent.verifyTaskNow('A'), false);
  assert.equal(store.state.settings.termCredits, 5);
});

function setupBug02FastSubmitAgent(course, settings = {}) {
  const { agent, store, clock } = setupAgent([course], { dryRun: false, autoConfirm: true, maxAttempts: 8, ...settings });
  const calls = { submit: 0 };
  agent.page = {
    isClosed: () => false,
    url: () => 'https://jwxk.jnu.edu.cn/mock',
    async evaluate(fn) {
      const src = typeof fn === 'function' ? fn.toString() : '';
      if (src.includes('volunteer.do')) {
        calls.submit += 1;
        return { stage: 'submit', code: 'TIMEOUT', message: '请求超时：模拟学校响应延迟' };
      }
      if (src.includes('studentInfo')) return 'TEST-ACCOUNT';
      return {};
    },
  };
  return { agent, store, clock, calls };
}

const bug02ExactRow = (course) => ({
  teachingClassId: course.teachingClassId, testTeachingClassId: course.testTeachingClassId || '',
  batchCode: course.batchCode || 'B1', courseNumber: course.courseNumber, courseName: course.courseName,
});

test('A1 超时后 8 秒宽限和 2 秒退避，A2 已选后等待精确结果，日志可关联两次尝试', async t => {
  const trace = require('../src/grab-trace');
  const course = makeGrabTask('trace-test', { batchCode: 'B1', submitType: 'XGXK', term: 'T1', credit: 2 });
  const { agent, clock, store } = setupBug02FastSubmitAgent(course, { creditTerm: 'T1', termCredits: 0, termCreditLimit: 3 });
  const start = clock.now();
  trace.__setNowForTests(() => trace.TRACE_DAY_START_MS + 36_000_000 + clock.now() - start);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grab-check-'));
  store.runtimeDir = dir;
  t.after(() => {
    trace.__resetForTests();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const sends = [];
  agent.page.evaluate = async (fn, args) => {
    if (!fn.toString().includes('volunteer.do')) return 'TEST-ACCOUNT';
    sends.push(clock.now() - start);
    if (sends.length === 2) return { code: '-1', message: '已选该门课程' };
    await clock.sleep(args.timeoutMs);
    return { code: 'TIMEOUT' };
  };
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: clock.now() - start >= 12000 ? [bug02ExactRow(course)] : [] });
  agent.running = true;
  agent.runningModes.add('grab');
  await agent.checkCourse(course);
  assert.deepEqual(sends, [0]);
  assert.equal(course.nextCheckAt, start + 11800);
  clock.set(course.nextCheckAt);
  await agent.checkCourse(course);
  assert.deepEqual(sends, [0, 11800]);
  assert.equal(store.state.settings.termCredits, 2);
  assert.equal(store.state.completed.length, 1);
  assert.equal(store.state.completed[0].result.alreadySelected, true);
  const records = fs.readFileSync(path.join(dir, trace.TRACE_FILE_NAME), 'utf8').trim().split(/\r?\n/).map(JSON.parse);
  assert.equal(new Set(records.map(r => r.task)).size, 1);
  assert.deepEqual(records.filter(r => r.event === 'submit').map(r => r.attempts), [1, 2]);
  assert.ok(records.some(r => r.code === 'TIMEOUT'));
  assert.ok(records.some(r => r.kind === 'already_selected' && r.code === '-1'));
  assert.ok(records.some(r => r.complete && !r.matched));
  assert.ok(records.some(r => r.matched));
  assert.equal(records.at(-1).event, 'done');
});

test('已选和处理中遇到其他实验班，保留待核验且不再提交', async () => {
  for (const message of ['您已选修该课程', '正在处理请勿重复提交']) {
    const course = makeGrabTask('wrong-lab', { batchCode: 'B1', submitType: 'XGXK', testTeachingClassId: 'LAB1' });
    const { agent, store } = setupBug02FastSubmitAgent(course);
    agent.page.evaluate = async fn => fn.toString().includes('volunteer.do') ? { code: '-1', message } : 'TEST-ACCOUNT';
    agent.courseResultProvider = async () => [{ ...bug02ExactRow(course), testTeachingClassId: 'LAB2' }];
    await agent.checkCourse(course);
    await agent.checkCourse(course);
    assert.equal(course.status, 'pending-verification');
    assert.equal(course.attempts, 1);
    assert.equal(store.state.completed.length, 0);
  }
});

test('抢课预热和蹲课看到页面已选时，错实验班或缺页只读复查，精确命中才完成', async () => {
  for (const mode of ['grab', 'snip']) {
    const course = makeGrabTask('dom-' + mode, { mode, batchCode: 'B1', hasTest: true, testTeachingClassId: 'LAB1' });
    const { agent, store } = setupAgent([course], { dryRun: false });
    agent.grabWarmups.clear();
    agent.refreshSnipCourseData = async () => {};
    agent.searchCourse = async () => ({ matches: [{ teachingClassId: course.teachingClassId, alreadySelected: true, hasTest: true }] });
    agent.attemptEnrollment = agent.attemptPreheatedEnrollment = async () => assert.fail('页面已选时不应提交');
    const exact = bug02ExactRow(course);
    let result = { ok: true, complete: true, rows: [{ ...exact, testTeachingClassId: 'LAB2' }] };
    let queries = 0;
    agent.courseResultProvider = async () => { queries++; return result; };
    await agent.checkCourse(course);
    assert.equal(queries, 1);
    assert.equal(course.status, 'pending-verification');
    assert.equal(store.state.completed.length, 0);
    result = { ok: true, complete: false, rows: [] };
    await agent.checkCourse(course);
    assert.equal(course.status, 'pending-verification');
    assert.equal(store.state.completed.length, 0);
    result = { ok: true, complete: true, rows: [exact] };
    await agent.checkCourse(course);
    assert.equal(course.attempts, 0);
    assert.equal(store.state.completed.length, 1);
    assert.equal(store.state.completed[0].result.alreadySelected, true);
  }
});

test('演练看到页面已选只提示，真实模式精确命中时保留已选学分基数', async () => {
  for (const mode of ['grab', 'snip']) {
    const course = makeGrabTask('selected-' + mode, { mode, batchCode: 'B1', term: 'T1', credit: 2 });
    const { agent, store } = setupAgent([course], { creditTerm: 'T1', termCredits: 3, termCreditLimit: 20 });
    agent.grabWarmups.clear();
    agent.refreshSnipCourseData = async () => {};
    agent.searchCourse = async () => ({ matches: [{ teachingClassId: course.teachingClassId, alreadySelected: true }] });
    agent.courseResultProvider = async () => [bug02ExactRow(course)];
    await agent.checkCourse(course);
    assert.equal(course.status, 'dry-run-ok');
    assert.equal(store.state.completed.length, 0);
    assert.deepEqual(agent.publicState().selectedCourses, []);
    store.state.settings.dryRun = false;
    await agent.checkCourse(course);
    assert.equal(course.attempts, 0);
    assert.equal(store.state.completed.length, 1);
    assert.equal(store.state.settings.termCredits, 3);
  }
});

test('蹲课点击后页面显示已选，其他批次不算成功，迟到结果只计一次学分', async () => {
  const course = makeGrabTask('snip-after-click', { mode: 'snip', batchCode: 'B1', term: 'T1', credit: 2 });
  const { agent, store } = setupAgent([course], { dryRun: false, creditTerm: 'T1', termCredits: 3, termCreditLimit: 20 });
  agent.notify = agent.beep = () => {};
  agent.refreshSnipCourseData = async () => {};
  agent.searchCourse = async () => ({ matches: [{
    teachingClassId: course.teachingClassId, courseName: '合成课程', capacityText: '1/50', choiceVisible: true,
  }] });
  let clicks = 0;
  agent.attemptEnrollment = async () => {
    clicks++;
    return { kind: 'dom-selected', exactSelected: true, success: true };
  };
  const exact = bug02ExactRow(course);
  agent.courseResultProvider = async () => [{ ...exact, batchCode: 'B2' }];
  await agent.checkCourse(course);
  assert.equal(course.status, 'pending-verification');
  assert.equal(store.state.completed.length, 0);
  assert.equal(store.state.settings.termCredits, 3);
  agent.courseResultProvider = async () => [exact];
  await agent.checkCourse(course);
  assert.equal(clicks, 1);
  assert.equal(store.state.completed.length, 1);
  assert.equal(store.state.settings.termCredits, 5);
});

test('替换型蹲课按顺位先选后退，身份变化、结果不全或退选不明停止整组，演练零提交', async () => {
  for (const scenario of ['正常', '演练', '改号', '缺页', '退选不明']) {
    const original = { batchCode: 'B1', term: 'T1', courseNumber: 'A', teachingClassId: 'TC-A', teachingPlace: '1-16周 星期五 第1-2节' };
    const candidates = ['B', 'C', 'D'].map((id, i) => makeGrabTask(id, {
      mode: 'snip', startAt: null, courseNumber: id, teachingClassId: 'TC-' + id, term: 'T1', batchCode: 'B1',
      teachingPlace: '1-16周 星期' + '一二三'[i] + ' 第1-2节',
      replacement: { group: 'group', rank: i + 1, original, accountId: 'TEST-ACCOUNT' },
    }));
    const [first, second, third] = candidates;
    const { agent, store } = setupAgent([...candidates], { dryRun: scenario === '演练' });
    agent.running = true;
    agent.runningModes.add('snip');
    agent.notify = agent.beep = () => {};
    agent.refreshSnipCourseData = async () => {};
    let rows = [original];
    let firstAvailable = false;
    const actions = [];
    if (scenario === '改号') store.profile.accountId = 'OTHER';
    agent.searchCourse = async item => ({ matches: [{
      teachingClassId: item.teachingClassId, courseName: '合成课程', choiceVisible: true,
      capacityText: item === first && !firstAvailable ? '50/50' : '1/50',
    }] });
    agent.courseResultProvider = async () => ({ ok: true, complete: scenario !== '缺页', rows: [...rows] });
    agent.attemptEnrollment = async item => {
      actions.push('选' + item.id);
      rows.push({ ...bug02ExactRow(item), term: item.term, teachingPlace: item.teachingPlace });
      return { kind: 'dom-selected', exactSelected: true, success: true };
    };
    agent.withdrawOriginal = async item => {
      if (!rows.some(row => row.courseNumber === item.id)) throw new Error('尚未选上新课');
      const old = item.replacement.original;
      actions.push('退' + old.courseNumber);
      if (scenario === '退选不明') return false;
      rows = rows.filter(row => row.teachingClassId !== old.teachingClassId);
      await agent.syncSelectedCourses(item.batchCode);
      return true;
    };
    await agent.processDueCourses([third, second, first]);
    if (scenario === '正常') {
      assert.deepEqual(actions, ['选C', '退A']);
      assert.equal(first.replacement.original.teachingClassId, 'TC-C');
      assert.equal(third.status, 'manual');
      firstAvailable = true;
      first.nextCheckAt = 0;
      await agent.processDueCourses([first]);
      assert.deepEqual(actions, ['选C', '退A', '选B', '退C'], JSON.stringify(first.lastResult));
    } else {
      await agent.processDueCourses(candidates);
      assert.deepEqual(actions, scenario === '退选不明' ? ['选C', '退A'] : [], scenario);
      if (scenario !== '演练') assert.ok(candidates.every(item => item.replacement.review), scenario);
    }
  }
});

test('侧栏设置仅关闭普通核验提示，跳过开抢等待仍保留失败退避', async () => {
  const task = makeGrabTask('future', { status: 'scheduled', startAt: '2030-01-01T00:00:00Z', nextCheckAt: Date.parse('2030-01-01T00:00:00Z') });
  const { agent, clock } = setupAgent([task], { disableIdentityWarning: true, ignoreBatchOpenTime: true });
  let reads = 0;
  agent.getSessionStudentCode = async () => { reads++; return 'OTHER'; };
  await agent.checkIdentityBeforeAction();
  assert.equal(reads, 0);
  assert.equal(await agent.sessionIdentityMatchesProfile(), false);
  assert.equal(reads, 1);
  agent.running = true;
  agent.runningModes.add('grab');
  let attempts = 0;
  agent.checkCourse = async item => { attempts++; agent.scheduleNext(item, true); };
  await agent.processDueCourses([task]);
  await agent.processDueCourses([task]);
  assert.equal(attempts, 1);
  assert.ok(task.nextCheckAt > clock.now() && task.nextCheckAt < Date.parse(task.startAt));
});

test('同一账号多门课按序等待处理，快速回包也遵守最小间隔，0 仍串行', async () => {
  for (const gap of [0, 300]) {
    const a = makeGrabTask('a', { batchCode: 'B1', submitType: 'XGXK' });
    const b = makeGrabTask('b', { batchCode: 'B1', submitType: 'XGXK', courseNumber: 'C2', teachingClassId: 'TC2' });
    const { agent, store, clock } = setupBug02FastSubmitAgent(a, { grabActionGapMs: gap });
    store.state.courses.push(b);
    agent.running = true;
    agent.runningModes.add('grab');
    agent.notify = agent.beep = () => {};
    const sends = [];
    let release;
    const first = new Promise(resolve => { release = resolve; });
    agent.page.evaluate = async (fn, args) => {
      if (fn.toString().includes('studentstatus.do')) return first;
      if (!fn.toString().includes('volunteer.do')) return 'TEST-ACCOUNT';
      sends.push([args.teachingClassId, clock.now()]);
      return { code: '1' };
    };
    agent.courseResultProvider = async () => [bug02ExactRow(a), bug02ExactRow(b)];
    const start = clock.now();
    const work = agent.processDueCourses([a, b]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sends, [[a.teachingClassId, start]]);
    await clock.sleep(100);
    release({ code: '1' });
    await work;
    assert.deepEqual(sends, [[a.teachingClassId, start], [b.teachingClassId, start + Math.max(gap, 100)]]);
    assert.deepEqual(store.state.completed.map(c => c.id), ['b', 'a']);
  }
});

test('同批次先完成的任务移出活动表后，不会再自动提交同课另一班', async () => {
  const a = makeGrabTask('a', { batchCode: 'B1', submitType: 'XGXK' });
  const b = makeGrabTask('b', { batchCode: 'B1', submitType: 'XGXK', teachingClassId: 'TC2' });
  const { agent, store } = setupBug02FastSubmitAgent(a);
  store.state.courses.push(b);
  agent.running = true;
  agent.runningModes.add('grab');
  agent.notify = agent.beep = () => {};
  agent.attemptPreheatedEnrollment = async () => ({ kind: 'accepted', verifiedRow: bug02ExactRow(a) });
  await agent.processDueCourses([a, b]);
  assert.equal(store.state.completed[0].id, 'a');
  assert.equal(b.status, 'manual');
  assert.equal(b.attempts, 0);
});

test('账号有未确认提交或本次提示已选时，只等本班结果，不采信可能串课的失败状态', async () => {
  for (const message of ['', '已选该门课程，请勿重复提交']) {
    const b = makeGrabTask('b', { batchCode: 'B1', submitType: 'XGXK' });
    const { agent, store, clock } = setupBug02FastSubmitAgent(b);
    if (!message) store.state.courses.push(makeGrabTask('a', { courseNumber: 'OTHER', pendingVerification: {} }));
    agent.notify = agent.beep = () => {};
    let statusReads = 0;
    agent.page.evaluate = async fn => {
      if (fn.toString().includes('volunteer.do')) return { code: '1', message };
      if (fn.toString().includes('studentstatus.do')) {
        statusReads++;
        return { code: '-1', message: '课程冲突' };
      }
      return 'TEST-ACCOUNT';
    };
    const start = clock.now();
    agent.courseResultProvider = async () => clock.now() - start >= 600 ? [bug02ExactRow(b)] : [];
    await agent.checkCourse(b);
    assert.equal(statusReads, 0);
    assert.equal(store.state.completed[0]?.id, 'b');
    assert.equal(store.state.completed[0].result.alreadySelected, Boolean(message));
  }
});

test('补发前查询缺页、暂停或核对身份期间截止时，均不提交', async () => {
  for (const expected of ['pending-verification', 'paused', 'deadline']) {
    const course = makeGrabTask('retry', { batchCode: 'B1', submitType: 'XGXK', attempts: 1, verifyBeforeRetry: true });
    const { agent, calls, clock } = setupBug02FastSubmitAgent(course);
    course.batchDeadlineAt = new Date(clock.now() + 1000).toISOString();
    agent.courseResultProvider = async () => {
      if (expected === 'paused') course.status = 'paused';
      if (expected === 'deadline') agent.getSessionStudentCode = async () => {
        await clock.sleep(1100);
        return 'TEST-ACCOUNT';
      };
      return { ok: true, complete: expected !== 'pending-verification', rows: [] };
    };
    await agent.checkCourse(course);
    assert.equal(calls.submit, 0, expected);
    assert.equal(course.attempts, 1);
    assert.equal(course.status, expected);
  }
});

test('A1 在 5 秒后落库，或退避期间迟到，均跳过 A2', async () => {
  for (const delay of [5000, 9500]) {
    const course = makeGrabTask('late', { batchCode: 'B1', submitType: 'XGXK' });
    const { agent, store, clock, calls } = setupBug02FastSubmitAgent(course);
    const start = clock.now();
    agent.notify = agent.beep = () => {};
    agent.courseResultProvider = async () => clock.now() - start >= delay ? [bug02ExactRow(course)] : [];
    await agent.checkCourse(course);
    if (course.status === 'retry-wait') {
      clock.set(course.nextCheckAt);
      await agent.checkCourse(course);
    }
    assert.equal(calls.submit, 1);
    assert.equal(store.state.completed.length, 1);
  }
});

test('队列状态限流后尊重等待时间，受理中的任务只读核验', async () => {
  for (const code of ['-1', '429']) {
    const task = makeGrabTask('limited', { batchCode: 'B1', submitType: 'XGXK' });
    const { agent, clock } = setupBug02FastSubmitAgent(task);
    let reads = 0;
    agent.page.evaluate = async fn => {
      if (fn.toString().includes('volunteer.do')) return { code: '1' };
      if (fn.toString().includes('studentstatus.do')) {
        reads++;
        return { code, message: '请求过于频繁，请等待 45 秒', retryAfterMs: 45000 };
      }
      return 'TEST-ACCOUNT';
    };
    agent.courseResultProvider = async () => [];
    await agent.checkCourse(task);
    assert.equal(reads, 1);
    assert.ok(agent.grabPausedUntil >= clock.now() + 45000);
    assert.ok(task.nextCheckAt >= agent.grabPausedUntil);
    assert.equal(task.status, code === '429' ? 'pending-verification' : 'retry-wait');
  }
});

test('结果查询限流后暂停核验，同账号后续任务等待限流解除', async () => {
  const task = makeGrabTask('limited-results', { batchCode: 'B1', submitType: 'XGXK' });
  const { agent, clock, calls } = setupBug02FastSubmitAgent(task);
  let reads = 0;
  const evaluate = agent.page.evaluate;
  agent.page.evaluate = async fn => {
    if (!fn.toString().includes('courseResult.do')) return evaluate(fn);
    reads++;
    return { ok: false, rows: [], complete: false, code: '429', retryAfterMs: 45000 };
  };
  await agent.checkCourse(task);
  await agent.checkCourse(task);
  assert.equal(reads, 1);
  assert.equal(calls.submit, 1);
  assert.equal(task.status, 'pending-verification');
  assert.ok(agent.grabPausedUntil >= clock.now() + 45000);
  assert.ok(task.nextCheckAt >= agent.grabPausedUntil);
});

test('调度中 A 收到限流后，B 也等待服务器指定间隔', async () => {
  const a = makeGrabTask('a', { batchCode: 'B1', submitType: 'XGXK' });
  const b = makeGrabTask('b', { batchCode: 'B1', submitType: 'XGXK', courseNumber: 'C2', teachingClassId: 'TC2' });
  const { agent, store, clock } = setupBug02FastSubmitAgent(a);
  store.state.courses.push(b);
  agent.running = true;
  agent.runningModes.add('grab');
  agent.attemptPreheatedEnrollment = async () => ({ code: '429', kind: 'rate_limit', retryAfterMs: 3000 });
  const start = clock.now();
  await agent.processDueCourses([a, b]);
  assert.equal(a.attempts, 1);
  assert.equal(b.attempts, 0);
  assert.equal(b.nextCheckAt, start + 3000);
});

test('BUG-02 复现与修复：grab 提交超时但结果延迟落库，宽限内只读核验命中，绝不二次提交', async () => {
  const course = makeGrabTask('bug02-delay', { batchCode: 'B1', submitType: 'XGXK', teachingClassType: 'XGXK' });
  const { agent, store, clock, calls } = setupBug02FastSubmitAgent(course);
  agent.noResponseGraceMs = 8_000;
  agent.noResponseGracePollMs = 1_000;
  let queries = 0;
  agent.courseResultProvider = async () => {
    queries += 1;
    // 前 3 次只读查询（0s/1s/2s）学校结果尚未落库，第 4 次（3s）落库成功
    return { ok: true, complete: true, rows: queries >= 4 ? [bug02ExactRow(course)] : [] };
  };

  await agent.checkCourse(course);
  assert.equal(calls.submit, 1, '结果延迟落库期间不得重发 volunteer.do');
  assert.ok(queries >= 4, '必须在宽限期内持续只读核验直到查到延迟落库结果');
  assert.equal(store.state.completed.length, 1, '宽限内核验命中应直接记成功');
  assert.equal(store.state.completed[0].status, 'selected');
  assert.equal(store.state.courses.length, 0, '成功后移出活动任务');

  clock.set(clock.now() + 3600_000);
  await agent.checkCourse(course);
  assert.equal(calls.submit, 1, '一小时后复查仍只有最初 1 次提交');
  assert.equal(store.state.completed.length, 1);
});

test('BUG-02 完整查询明确未命中且在允许窗口内：按 retryAfterMs 间隔重试并受 maxAttempts 约束', async () => {
  const course = makeGrabTask('bug02-retry', { batchCode: 'B1', submitType: 'XGXK', teachingClassType: 'XGXK', maxAttempts: 2 });
  const { agent, store, clock, calls } = setupBug02FastSubmitAgent(course, { maxAttempts: 2, baseBackoffMs: 100, maxBackoffMs: 200 });
  agent.noResponseGraceMs = 2_000;
  agent.noResponseGracePollMs = 1_000;
  agent.noResponseRetryIntervalMs = 2_000;
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [] });

  await agent.checkCourse(course);
  assert.equal(calls.submit, 1, '第 1 次提交超时且宽限内完整未命中');
  assert.equal(course.status, 'retry-wait');
  const firstRetryAt = course.nextCheckAt;
  assert.ok(firstRetryAt - clock.now() >= 2_000, `重试间隔不得小于 noResponseRetryIntervalMs(2000ms)，实际 ${firstRetryAt - clock.now()}`);

  clock.set(firstRetryAt + 10);
  await agent.checkCourse(course);
  assert.equal(calls.submit, 2, '到达重试间隔后允许第 2 次提交');
  assert.equal(course.status, 'max-attempts', '第 2 次尝试后 attempts 已达 maxAttempts=2 预算，直接终止不再排第 3 次');

  clock.set(clock.now() + 60_000);
  await agent.checkCourse(course);
  assert.equal(calls.submit, 2, '已达 maxAttempts 后不再提交');
  assert.equal(course.status, 'max-attempts');
});

test('BUG-02 核验失败或结果分页不完整不能当成未命中：转只读待核验，迟到精确结果只记一次成功', async () => {
  const responses = [
    { ok: false, rows: [], transient: true, code: 'TIMEOUT', message: '结果查询超时' },
    { ok: false, complete: false, rows: [{ teachingClassId: 'OTHER-TC', testTeachingClassId: '', batchCode: 'B1' }], incompleteReasons: ['第 2 页查询失败'] },
  ];
  for (let idx = 0; idx < responses.length; idx++) {
    const course = makeGrabTask(`bug02-fail-${idx}`, { batchCode: 'B1', submitType: 'XGXK', teachingClassType: 'XGXK' });
    const { agent, store, clock, calls } = setupBug02FastSubmitAgent(course);
    agent.noResponseGraceMs = 3_000;
    agent.noResponseGracePollMs = 1_000;
    agent.verifyTimeoutMs = 0;
    let failQuery = true;
    agent.courseResultProvider = async () => (failQuery ? responses[idx] : { ok: true, complete: true, rows: [bug02ExactRow(course)] });

    await agent.checkCourse(course);
    assert.equal(calls.submit, 1);
    assert.equal(course.status, 'pending-verification', `场景 ${idx}：查询失败/缺页必须转 pending-verification 而非 retry-wait`);
    assert.ok(course.pendingVerification);

    clock.set(clock.now() + 60_000);
    await agent.checkCourse(course);
    assert.equal(calls.submit, 1, '待核验期间即使复查也未命中学校响应失败，仍不得重发提交');

    failQuery = false;
    await agent.verifyTaskNow(course.id);
    assert.equal(store.state.completed.length, 1, '后续精确查到结果应记成功');
    assert.equal(store.state.completed[0].teachingClassId, course.teachingClassId);
    assert.equal(calls.submit, 1, '从超时到迟到成功全程只提交一次');
    await agent.verifyTaskNow(course.id);
    assert.equal(store.state.completed.length, 1, '重复手动核验不重复记成功');
  }
});

test('BUG-02 宽限期中停止或切换档案：立即中断只读宽限、不重发提交，切档只记原 lateResults', async () => {
  // 停止场景：使用真实 agent.stop() 清理运行状态
  const courseStop = makeGrabTask('bug02-stop', { batchCode: 'B1', submitType: 'XGXK', teachingClassType: 'XGXK' });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bug02-stop-'));
  try {
    const { agent, store, calls } = setupBug02FastSubmitAgent(courseStop);
    // 使用真实 stop 前把 profileDir 指向临时目录
    agent.profileDir = tmpDir;
    let q = 0;
    agent.courseResultProvider = async () => {
      q += 1;
      if (q === 2) await agent.stop();
      return { ok: true, complete: true, rows: [] };
    };
    await agent.checkCourse(courseStop);
    assert.equal(calls.submit, 1, '停止后不得重发提交');
    const storedAfterStop = store.state.courses.find(c => c.id === courseStop.id);
    assert.equal(storedAfterStop?.status, 'pending-verification', '停止时在途提交转待核验防盲重发');
    await agent.stop();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 切档场景：宽限第 2 次查询时替换 store.state 为新档案 B
  const courseA = makeGrabTask('bug02-profileA', { batchCode: 'B1', submitType: 'XGXK', teachingClassType: 'XGXK' });
  const courseB = makeGrabTask('bug02-profileB', { courseNumber: 'CB900', teachingClassId: 'TC-B900', status: 'queued' });
  const { agent, store, calls } = setupBug02FastSubmitAgent(courseA);
  const stateA = store.state;
  let q = 0;
  agent.courseResultProvider = async () => {
    q += 1;
    if (q === 2) {
      const stateB = { settings: stateA.settings, courses: [courseB], completed: [] };
      store.state = stateB;
      agent.runSeq += 1;
    }
    return { ok: true, complete: true, rows: [] };
  };
  await agent.checkCourse(courseA);
  assert.equal(calls.submit, 1, '切档后不得为新档案重发原档案提交');
  assert.equal(store.state.courses.length, 1);
  assert.equal(courseB.status, 'queued');
  assert.equal(courseB.pendingVerification, undefined);
  assert.equal(store.state.completed.length, 0, '不污染档案 B 的已完成记录');
  assert.ok(agent.lateResults.some(item => item.courseId === 'bug02-profileA'), '原档案迟到记录只归入 lateResults');
});


test('grab 等待提交间隔时截止、暂停或删除任务，均零提交且不消耗次数', async () => {
  for (const action of ['deadline', 'paused', 'deleted']) {
    const course = makeGrabTask('waiting', { submitType: 'XGXK', batchCode: 'B1', endTime: '2026-12-24 12:00:01' });
    const { agent, store, clock, calls } = setupBug02FastSubmitAgent(course);
    agent.throttle = async () => {
      if (action === 'deadline') clock.set(clock.now() + 1000);
      if (action === 'paused') course.status = 'paused';
      if (action === 'deleted') store.state.courses = [];
    };
    await agent.checkCourse(course);
    assert.equal(calls.submit, 0, action);
    assert.equal(course.attempts, 0);
    assert.ok(!course.submissionInFlight);
    if (action !== 'deleted') assert.equal(course.status, action);
  }
});

test('grab 目录批次与设置取较早截止时间，到点零提交', async () => {
  for (const [endTime, batchDeadlineAt] of [
    ['2026-12-24 12:00', null],
    ['2026-12-24T04:00:00Z', '2026-12-24 13:00'],
    ['2026-12-24 13:00', '2026-12-24 12:00'],
  ]) {
    const course = makeGrabTask('catalog-end', { batchCode: 'B1', submitType: 'XGXK', endTime });
    const { agent, calls } = setupBug02FastSubmitAgent(course, { batchDeadlineAt });
    await agent.checkCourse(course);
    assert.equal(calls.submit, 0);
    assert.equal(course.status, 'deadline');
  }
});

test('BUG-02 批次截止时间：宽限不越过截止时间，超时后过期未命中转 deadline 不再提交', async () => {
  const course = makeGrabTask('bug02-deadline', { batchCode: 'B1', submitType: 'XGXK', teachingClassType: 'XGXK' });
  const { agent, clock, calls } = setupBug02FastSubmitAgent(course, { batchDeadlineAt: '2026-12-24 12:00:05' });
  agent.noResponseGraceMs = 8_000; // 请求 8s 宽限，但批次仅剩 5s 必须截断到截止时间
  const deadline = clock.now() + 5_000;
  agent.noResponseGracePollMs = 1_000;
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [] });

  await agent.checkCourse(course);
  assert.equal(calls.submit, 1);
  assert.equal(course.status, 'deadline', `超过截止时间应终止为 deadline，实际 ${course.status}`);
  const stopAt = clock.now();
  assert.equal(stopAt, deadline);

  clock.set(stopAt + 3600_000);
  await agent.checkCourse(course);
  assert.equal(calls.submit, 1, '截止后过 1 小时也不再提交');
  assert.equal(course.status, 'deadline');
});

test('选课前学号不一致只发去重脱敏 SSE 日志、继续发送，匹配后可再提示', async () => {
  const task = makeGrabTask('ID-MISMATCH', { courseNumber: 'IM1', teachingClassId: 'TC-IM1', batchCode: 'B1', term: 'T1', credit: 2 });
  const { agent, store, events } = setupAgent([task], { dryRun: false });
  store.activeProfileId = 'p1';
  agent.running = true;
  agent.runningModes.add('grab');
  agent.page.evaluate = async () => '2024999999';
  store.profile.accountId = '2024101762';
  store.state.profile = { accountId: '2024101762' };
  const identityWarns = () => events.filter(e => e.type === 'log' && e.payload.data && e.payload.data.identityWarning === true);
  assert.equal(await agent.checkIdentityBeforeAction(task), true, '不一致不得拦截发送');
  assert.equal(agent.running, true, '不得因此停止引擎');
  assert.equal(task.status, 'queued');
  assert.equal(identityWarns().length, 1);
  assert.equal(identityWarns()[0].payload.level, 'warn');
  assert.deepEqual(identityWarns()[0].payload.data, { identityWarning: true });
  assert.match(identityWarns()[0].payload.message, /仅提示/);
  const warnJson = JSON.stringify(identityWarns().map(e => ({ message: e.payload.message, data: e.payload.data })));
  assert.equal(warnJson.includes('2024101762'), false, '日志不得写入档案学号');
  assert.equal(warnJson.includes('2024999999'), false, '日志不得写入登录学号');
  assert.equal(task.identityMismatch, undefined);
  assert.equal(task.lastResult?.identityWarning, undefined);
  assert.notEqual(agent.runtime.diagnostic.code, 'identity_mismatch_advisory');
  assert.notEqual(agent.runtime.diagnostic.code, 'program_error');
  // 同一阶段重复检查：去重，不重复提示
  assert.equal(await agent.checkIdentityBeforeAction(task), true);
  assert.equal(identityWarns().length, 1);
  // 一致后清除去重；再次不一致可再次提示
  agent.page.evaluate = async () => '2024101762';
  assert.equal(await agent.checkIdentityBeforeAction(task), true);
  assert.equal(identityWarns().length, 1);
  agent.page.evaluate = async () => '2024999999';
  assert.equal(await agent.checkIdentityBeforeAction(task), true);
  assert.equal(identityWarns().length, 2);
  // 连续不一致但切换登录账号：应重新提示
  agent.page.evaluate = async () => '2024777777';
  assert.equal(await agent.checkIdentityBeforeAction(task), true);
  assert.equal(identityWarns().length, 3, '切换登录账号后重新提示');
  assert.equal(await agent.checkIdentityBeforeAction(task), true);
  assert.equal(identityWarns().length, 3, '同一档案+登录组合连续检查去重');
  // 学号变更：应重新提示
  store.profile.accountId = '2024101763';
  store.state.profile = { accountId: '2024101763' };
  assert.equal(await agent.checkIdentityBeforeAction(task), true);
  assert.equal(identityWarns().length, 4, '档案学号变更后重新提示');
  // 切换档案：应重新提示
  store.activeProfileId = 'p2';
  store.profile = { accountId: '2024101764' };
  store.state.profile = { accountId: '2024101764' };
  assert.equal(await agent.checkIdentityBeforeAction(task), true);
  assert.equal(identityWarns().length, 5, '切换档案后重新提示');
  // 选课前已提示后，提交后阶段仍可独立提示（阶段去重）
  const after = makeGrabTask('ID-AFTER', { courseNumber: 'IM2', teachingClassId: 'TC-IM2', batchCode: 'B1', term: 'T1', credit: 2 });
  store.state.courses.push(after);
  await agent.handlePostSubmitAttempt(after, { kind: 'manual', accepted: true, message: '已受理' }, {}, store.state, agent.runSeq);
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [] });
  await agent.recheckPendingCourse(after, store.state);
  assert.equal(identityWarns().length, 6, '选课前与提交后分阶段各提示一次');
});
