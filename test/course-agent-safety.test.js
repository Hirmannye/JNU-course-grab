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
  assert.match(identityWarns()[0].payload.message, /仅提示，不拦截/);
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
  const first = await agent.syncSelectedCourses('B');
  assert.equal(first.ok, true);
  assert.equal(first.count, 2, '同课号只算一次');
  assert.equal(first.credits, 2.5);
  assert.equal(first.unknown, 1);
  assert.equal(first.complete, true);
  assert.deepEqual(first.sources.map(item => item.source), ['courseResult', 'publicCourseResult']);
  assert.equal(agent.knownSelectedRows.length, 3, '两端返回同一教学班只保留一行');
  agent.courseResultProvider = async () => ({ ok: false, complete: false, rows: [] });
  const stripSource = list => list.map(({ source, ...rest }) => rest);
  assert.equal((await agent.syncSelectedCourses('B')).ok, false);
  assert.deepEqual(stripSource(agent.publicState().selectedCourses), rows);
  const restarted = new CourseAgent({ store });
  assert.deepEqual(stripSource(restarted.publicState().timetableSelectedCourses), rows);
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

test('批次同步覆盖通选与混合批次，单查或缺页仅更新读全的来源', async () => {
  const { agent, store } = setupAgent([]);
  agent.running = true;
  const major = { batchCode: 'B', teachingClassId: 'M', credit: 3 };
  const elective = { batchCode: 'B', teachingClassId: 'E', credit: 2 };
  const success = rows => ({ ok: true, complete: true, rows });
  let majors = success([]);
  let electives = success([elective]);
  agent.courseResultProvider = async ({ teachingClassType }) =>
    teachingClassType.toUpperCase() === 'XGXK' ? electives : majors;
  const first = await agent.syncSelectedCourses('B', 'xgxk');
  assert.equal(first.complete, false);
  assert.equal(first.sources.length, 1);
  assert.equal(first.sources[0].source, 'publicCourseResult');
  assert.deepEqual(store.state.timetableSyncedBatches, []);
  const legacy = { batchCode: 'B', teachingClassId: 'old' };
  store.state.timetableSelectedCourses.push(legacy);
  agent.rememberSelection({ ...elective, teachingClassId: 'V', teachingClassType: 'XGXK' }, {});
  majors = success([major]);
  electives = { ok: true, complete: false, rows: [] };
  const partial = await agent.syncSelectedCourses('B');
  assert.equal(partial.complete, false);
  assert.match(partial.partialNote, /通选/);
  const ids = rows => rows.map(row => row.teachingClassId).sort();
  assert.deepEqual(ids(agent.knownSelectedRows), ['E', 'M']);
  assert.deepEqual(ids(agent.publicState().selectedCourses), ['E', 'M', 'V']);
  assert.deepEqual(ids(new CourseAgent({ store }).publicState().timetableSelectedCourses), ['E', 'M', 'V', 'old']);
  assert.deepEqual(agent.publicState().syncedSelectionBatches, []);
  electives = success([elective]);
  assert.equal((await agent.syncSelectedCourses('B')).credits, 5);
  assert.deepEqual(ids(store.state.timetableSelectedCourses), ['E', 'M']);
  majors = success([]);
  const onlyElectives = await agent.syncSelectedCourses('B');
  assert.equal(onlyElectives.credits, 2);
  assert.deepEqual(ids(agent.knownSelectedRows), ['E']);
  assert.deepEqual(store.state.timetableSyncedBatches, ['B']);
});

test('跨来源替换依赖两边实时结果，缺页时不能用上次的原课判定', async () => {
  const { agent } = setupAgent([]);
  agent.running = true;
  agent.replacementReady = async () => true;
  const original = { batchCode: 'B', courseNumber: 'E', teachingClassId: '1', source: 'publicCourseResult' };
  const target = { batchCode: 'B', courseNumber: 'M', teachingClassId: '2', teachingClassType: 'TJKC' };
  const course = { ...target, replacement: { original } };
  let complete = true;
  agent.courseResultProvider = async ({ teachingClassType }) => teachingClassType === 'XGXK'
    ? { ok: true, complete, rows: [original] } : { ok: true, complete: true, rows: [target] };
  const pair = await agent.replacementSelections(course);
  assert.equal(pair?.original?.teachingClassId, '1');
  assert.equal(pair?.target?.teachingClassId, '2');
  complete = false;
  assert.equal(await agent.replacementSelections(course), null);
});

test('单来源同步仅阻止同来源的迟到核验，保存失败不推进顺序', async () => {
  const { agent, store } = setupAgent([]);
  agent.running = true;
  const major = { batchCode: 'B', teachingClassId: 'M' };
  const elective = { batchCode: 'B', teachingClassId: 'E', teachingClassType: 'XGXK' };
  const delayed = { selectionOrder: ++agent.selectionReadSeq };
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [] });
  await agent.syncSelectedCourses('B', 'XGXK');
  store.save = () => { throw Error('disk'); };
  await assert.rejects(agent.syncSelectedCourses('B', 'TJKC'), /disk/);
  agent.rememberSelection(elective, delayed);
  agent.rememberSelection(major, delayed);
  assert.deepEqual(agent.publicState().selectedCourses.map(row => row.teachingClassId), ['M']);
});

test('timetableSyncedBatches：随完整同步落盘、保存失败回滚、切学号失效', async () => {
  const { agent, store } = setupAgent([]);
  agent.running = true;
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [{ batchCode: 'B', courseNumber: 'C', teachingClassId: '1', credit: '2' }] });
  assert.equal((await agent.syncSelectedCourses('B')).ok, true);
  assert.deepEqual(store.state.timetableSyncedBatches, ['B'], '完整同步后写入持久批次');
  assert.deepEqual(agent.publicState().timetableSyncedBatches, ['B'], 'publicState 输出持久批次');
  assert.deepEqual(JSON.parse(JSON.stringify(store.state)).timetableSyncedBatches, ['B'], '批次已随档案状态持久化');
  assert.deepEqual(agent.publicState().syncedSelectionBatches, ['B'], '实时核验批次与本字段各自独立存在');
  const before = [...store.state.timetableSyncedBatches];
  const originalSave = store.save;
  store.save = () => { throw new Error('disk'); };
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [{ batchCode: 'C', courseNumber: 'D', teachingClassId: '9', credit: '1' }] });
  await assert.rejects(() => agent.syncSelectedCourses('C'));
  store.save = originalSave;
  assert.deepEqual(store.state.timetableSyncedBatches, before, '保存失败回滚，不写入新批次');
  store.profile.accountId = '2024999999';
  store.state.profile = { accountId: '2024999999' };
  agent.store.profile.accountId = '2024999999';
  agent.store.state.profile = { accountId: '2024999999' };
  assert.deepEqual(agent.publicState().timetableSyncedBatches, [], '切学号后旧批次失效');
});

test('切学号后新同步只记新账号批次，旧批次不复活；rememberSelection 换号前清空', async () => {
  const { agent, store } = setupAgent([]);
  agent.running = true;
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [{ batchCode: 'B', courseNumber: 'C', teachingClassId: '1', credit: '2' }] });
  assert.equal((await agent.syncSelectedCourses('B')).ok, true);
  assert.deepEqual(store.state.timetableSyncedBatches, ['B']);
  store.profile.accountId = '2024999999';
  store.state.profile = { accountId: '2024999999' };
  agent.page.evaluate = async () => '2024999999';
  assert.deepEqual(agent.publicState().timetableSyncedBatches, [], '旧学号批次失效');
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [{ batchCode: 'C', courseNumber: 'D', teachingClassId: '9', credit: '1' }] });
  assert.equal((await agent.syncSelectedCourses('C')).ok, true);
  assert.deepEqual(store.state.timetableSyncedBatches, ['C'], '新账号同步不会把旧账号的 B 带回来');
  store.profile.accountId = '2024888888';
  store.state.profile = { accountId: '2024888888' };
  agent.rememberSelection({ teachingClassId: '7', batchCode: 'B', courseNumber: 'X' }, { selectionOrder: 999 });
  assert.deepEqual(store.state.timetableSyncedBatches, [], '换学号记住新行前清空旧批次');
  assert.equal(store.state.timetableAccountId, '2024888888', '快照归属已更新到新学号');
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
    let released = false;
    const started = new Promise(resolve => {
      agent.courseResultProvider = async target => {
        const rows = target.id ? [bug02ExactRow(a)] : [];
        // 手动同步会查两个来源，只挂起第一次读取。
        if (!!target.id === verifyFirst && !released) {
          await new Promise(done => { release = () => { released = true; done(); }; resolve(); });
        }
        return { ok: true, complete: true, rows };
      };
    });
    const sync = () => agent.syncSelectedCourses('B1');
    const verify = () => agent.verifyDisplayedSelection(a, agent.modeToken('grab'));
    const slow = verifyFirst ? verify() : sync();
    await started;
    await (verifyFirst ? sync() : verify());
    if (typeof release === 'function') release();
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
    const reads = [];
    agent.searchCourse = async item => {
      reads.push(item.id);
      return { matches: [] };
    };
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
    // A1 与已选 B 冲突时，保留 A 的只读观察，跳过 A1。
    assert.equal(a.status, 'not-found');
    assert.equal(a.securedWatch, true);
    assert.deepEqual(a.fallbackIds, []);
    assert.deepEqual(reads, ['A']);
    if (result === 'full') {
      assert.equal(a2.status, 'paused');
      assert.equal(a2.groupCompleted, true);
    } else {
      assert.equal(a1.status, 'paused');
      assert.equal(a1.groupCompleted, true);
      assert.equal(a.securedRank, 2);
    }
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

test('首选成功后同组备选立即从待命发包队列踢出，不再进入发送', async () => {
  const a = grabChoice('A', '一', { fallbackIds: ['A1'] });
  const a1 = grabChoice('A1', '二', { fallbackFor: 'A', fallbackRank: 1 });
  const { agent } = setupAgent([a, a1], { dryRun: false });
  agent.running = true;
  agent.runningModes.add('grab');
  // 走真实 activeCourses() 入队：fallbackQueue 保存 course 对象而不是 id。
  a.status = 'manual';
  a.capacityRejected = true;
  a1.status = 'queued';
  a1.nextCheckAt = 0;
  assert.deepEqual(agent.activeCourses().map(item => item.id), ['A1']);
  assert.equal(agent.fallbackQueue.has(a1), true);
  assert.equal([...agent.fallbackQueue].every(item => item && typeof item === 'object'), true);
  agent.completeCourse(a, bug02ExactRow(a));
  assert.equal(agent.fallbackQueue.has(a1), false, '首选成功后 a1 对象必须从待命发包队列踢出');
  assert.equal([...agent.fallbackQueue].some(item => item && item.id === a1.id), false);
  assert.equal(a1.groupCompleted, true);
  assert.equal(a1.status, 'paused');
  let checks = 0;
  const originalCheck = agent.checkCourse.bind(agent);
  agent.checkCourse = async course => { checks++; return originalCheck(course); };
  await agent.processDueCourses([a1]);
  assert.equal(checks, 0, '已排 due 的 a1 在首选成功之后也不得再被调度');
});

test('同课顺序组抢到 A2 后每轮只取最高可用班，A0 明确满员才查 A1', async () => {
  const a0 = grabChoice('A0', '一', { fallbackIds: ['A1', 'A2', 'A3'] });
  const [a1, a2, a3] = a0.fallbackIds.map((id, i) => grabChoice(id, '二', {
    courseNumber: a0.courseNumber, fallbackFor: a0.id, fallbackRank: i + 1,
  }));
  const tasks = [a0, a1, a2, a3];
  const { agent, calls, replies } = runChoices([...tasks]);
  replies.set('A0', capacityReply);
  replies.set('A1', capacityReply);
  await agent.processDueCourses(tasks);
  assert.deepEqual(calls, ['A0', 'A1', 'A2']);
  assert.deepEqual(agent.activeCourses().map(c => c.id), ['A0', 'A1']);
  assert.equal(agent.fallbackQueue.size, 0);
  assert.equal(await agent.preheatGrabCourse(a1), false);
  agent.deleteOriginalByApi = agent.attemptEnrollment = async () => calls.push('unexpected');
  for (const first of ['available', 'full', 'available', 'unknown']) {
    const reads = [];
    agent.searchCourse = async item => {
      reads.push(item.id);
      if (item === a0 && first === 'unknown') return { matches: [] };
      const full = item === a0 && first === 'full';
      return { matches: [{ teachingClassId: item.teachingClassId, courseName: '模拟课',
        choiceVisible: !full, capacityText: full ? '50/50' : '1/50', isFull: full }] };
    };
    a0.nextCheckAt = a1.nextCheckAt = 0;
    await agent.processDueCourses([a3, a1, a0]);
    assert.deepEqual(reads, first === 'full' ? ['A0', 'A1'] : ['A0']);
    assert.equal(a1.status, first === 'full' ? 'available' : 'queued');
    assert.ok(a1.nextCheckAt > agent.now());
    assert.deepEqual(calls, ['A0', 'A1', 'A2']);
  }
});

test('H1 抢课备选组保留 A2 时学分刚好够，先选 A0，核验两门后才退 A2', async () => {
  for (const scenario of ['刚好够', '差一点', '并存冲突', '改号', '核验缺页', '提交前学分减少', '同课换班', '原课改时段', '连续替换', '重新满员']) {
    const a0 = grabChoice('A0', '一', { courseName: '虚构甲', credit: 3, fallbackIds: ['A1', 'A2'] });
    const a1 = grabChoice('A1', '二', { courseName: '虚构乙', credit: 3, fallbackFor: 'A0', fallbackRank: 1 });
    const a2 = grabChoice('A2', scenario === '并存冲突' ? '一' : '三', {
      courseName: '虚构丙', fallbackFor: 'A0', fallbackRank: 2, isMajor: '1',
    });
    if (scenario === '同课换班') Object.assign(a0, { courseNumber: a2.courseNumber, courseName: a2.courseName });
    if (scenario === '连续替换') Object.assign(a1, { credit: 2, isMajor: '1' });
    const unrelated = grabChoice('X', '四', { mode: 'snip' });
    const { agent, store, replies, calls } = runChoices([a0, a1, a2, unrelated], {
      creditTerm: 'T1', termCredits: 0, termCreditLimit: scenario === '差一点' ? 4.99 : 5,
    });
    agent.checkBatchSnapshot = async () => '';
    replies.set('A0', capacityReply);
    replies.set('A1', capacityReply);
    replies.set('A2', { kind: 'accepted-confirmed', verifiedRow: { ...bug02ExactRow(a2), credit: '2.0' } });
    await agent.processDueCourses([a0, a1, a2]);
    assert.deepEqual(calls, ['A0', 'A1', 'A2']);
    assert.equal(store.state.settings.termCredits, 2);
    if (scenario === '改号') store.profile.accountId = 'OTHER';
    const actions = [];
    const row = item => ({ ...bug02ExactRow(item), credit: item.credit, term: item.term, teachingPlace: item.teachingPlace });
    let rows = [row(a2)];
    agent.refreshSnipCourseData = async () => {};
    if (scenario === '原课改时段') rows[0].teachingPlace = a0.teachingPlace;
    agent.searchCourse = async item => {
      const full = (scenario === '连续替换' && item === a0 && !actions.length) ||
        (scenario === '重新满员' && !item.securedWatch);
      return { matches: [{ teachingClassId: item.teachingClassId, isFull: full,
        courseName: item.courseName, choiceVisible: !full, capacityText: full ? '50/50' : '49/50' }] };
    };
    agent.courseResultProvider = async () => {
      if (scenario === '提交前学分减少') store.state.settings.termCredits = 3;
      const complete = scenario !== '核验缺页' || rows.length === 1;
      if (rows.length === 2 && complete && actions.at(-1)?.startsWith('选')) actions.push('核验两门');
      return { ok: true, complete, rows: [...rows] };
    };
    agent.attemptEnrollment = async item => {
      actions.push('选' + item.id);
      rows.push(row(item));
      return { kind: 'dom-selected', exactSelected: true, success: true };
    };
    agent.page.evaluate = async (fn, args) => {
      if (!args?.teachingClassId) return 'TEST-ACCOUNT';
      actions.push('退' + args.teachingClassId);
      rows = rows.filter(item => item.teachingClassId !== args.teachingClassId);
      return { code: '1' };
    };
    for (let round = 0; round < 4; round++) {
      const active = agent.activeCourses();
      assert.ok(!active.includes(unrelated));
      await agent.processDueCourses(active);
    }
    const expected = {
      刚好够: ['选A0', '核验两门', '退TC-A2'],
      连续替换: ['选A1', '核验两门', '退TC-A2', '选A0', '核验两门', '退TC-A1'],
      核验缺页: ['选A0'],
    };
    assert.deepEqual(actions, expected[scenario] || [], scenario + ' ' + a0.lastResult?.message);
    const replaced = scenario === '刚好够' || scenario === '连续替换';
    assert.equal(store.state.settings.termCredits, replaced || scenario === '提交前学分减少' ? 3 : 2);
    assert.equal(rows.some(item => item.teachingClassId === 'TC-A2'), !replaced);
    if (scenario === '重新满员') assert.ok(a0.securedWatch && a1.securedWatch);
  }
});

test('抢课组转 H2，满学分仍观察，只在单次确认和重新查位后退选', async () => {
  for (const scenario of ['满学分', '同课换班', '取消', '学校锁定', '退后仍不足', '确认后满员']) {
    const parallel = ['同课换班', '学校锁定'].includes(scenario);
    const a0 = grabChoice('A0', '一', { courseName: '甲', fallbackIds: ['A1', 'A2'], isMajor: '1',
      credit: scenario === '退后仍不足' ? 3 : 2 });
    const a1 = grabChoice('A1', '二', { courseName: '乙', fallbackFor: 'A0', fallbackRank: 1 });
    const a2 = grabChoice('A2', '三', { courseName: parallel ? '甲' : '丙', courseNumber: parallel ? 'A0' : 'A2',
      fallbackFor: 'A0', fallbackRank: 2, isMajor: '1' });
    const { agent, store, replies, calls } = runChoices([a0, a1, a2], {
      creditTerm: 'T1', termCredits: 0, termCreditLimit: parallel ? 5 : scenario === '退后仍不足' ? 3 : 2,
    });
    store.activeProfileId = 'test-profile';
    agent.checkBatchSnapshot = async () => '';
    replies.set('A0', capacityReply);
    replies.set('A1', capacityReply);
    const row = item => ({ ...bug02ExactRow(item), credit: item.credit, term: item.term, teachingPlace: item.teachingPlace });
    let rows = [row(a2)];
    replies.set('A2', { kind: 'accepted-confirmed', verifiedRow: rows[0] });
    await agent.processDueCourses([a0, a1, a2]);
    assert.deepEqual(calls, ['A0', 'A1', 'A2']);
    if (scenario === '退后仍不足') {
      store.state.settings.termCreditLimit = 2;
      agent.stopGrabAtLimit();
    }
    if (!parallel) assert.deepEqual([...agent.runningModes], ['snip']);
    const actions = [];
    let full = false;
    agent.refreshSnipCourseData = async () => {};
    agent.searchCourse = async item => ({ matches: [{ teachingClassId: item.teachingClassId, courseName: item.courseName,
      choiceVisible: true, disabled: scenario === '学校锁定', isFull: full, capacityText: full ? '50/50' : '49/50' }] });
    agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [...rows] });
    agent.page.evaluate = async (fn, args) => {
      if (!args?.teachingClassId) return 'TEST-ACCOUNT';
      actions.push('退' + args.teachingClassId);
      rows = [];
      return { code: '1' };
    };
    agent.attemptEnrollment = async item => {
      actions.push('选' + item.teachingClassId);
      rows.push(row(item));
      return { kind: 'dom-selected', exactSelected: true, success: true };
    };
    for (let i = 0; i < 3; i++) await agent.processDueCourses(agent.activeCourses());
    assert.deepEqual(actions, []);
    const prompt = agent.publicState().pendingReplacementConfirm;
    if (scenario === '学校锁定' || scenario === '退后仍不足') {
      assert.ok(!prompt);
      if (parallel) assert.equal(a0.status, 'locked');
      continue;
    }
    assert.equal(prompt?.reason, parallel ? 'same_course_parallel' : 'credit_insufficient', scenario + ' ' + a0.lastResult?.message);
    full = scenario === '确认后满员';
    assert.ok(agent.confirmReplacement({ ...prompt, accept: scenario !== '取消' }));
    await agent.processDueCourses(agent.activeCourses());
    const replaced = !full && scenario !== '取消';
    assert.deepEqual(actions, replaced ? ['退TC-A2', '选TC-A0'] : [], scenario + ' ' + a0.lastResult?.message);
    assert.equal(rows[0].teachingClassId, replaced ? 'TC-A0' : 'TC-A2');
    assert.equal(store.state.settings.termCredits, 2);
    assert.equal(agent.confirmReplacement({ ...prompt, accept: true }), false);
  }
});

test('同课顺序组有在途提交、待核验或重试前核验时，其他班等待', () => {
  const [a0, a1] = [0, 1].map(rank => grabChoice('A' + rank, '一', {
    mode: 'snip', courseNumber: 'C1', teachingClassId: 'TC-' + rank,
    replacement: { group: 'A', rank: rank + 1, original: null, accountId: 'TEST-ACCOUNT' },
  }));
  const { agent } = setupAgent([a0, a1], { dryRun: false });
  for (const flag of ['submissionInFlight', 'pendingVerification', 'verifyBeforeRetry']) {
    a0[flag] = true;
    assert.equal(agent.hasSameCourseConflict(a1), a0, flag);
    assert.ok(agent.replacementBlocked(a1), flag);
    delete a0[flag];
  }
  assert.equal(agent.hasSameCourseConflict(a1), undefined);
  assert.equal(agent.replacementBlocked(a1), false);
});

test('同组高顺位同课不同班保留只读观察，跨组同课程号仍互斥', async () => {
  const makeMember = (id, rank, group = 'A') => grabChoice(id, '一', {
    mode: 'snip', courseNumber: 'C1', teachingClassId: 'TC-' + id,
    replacement: { group, rank, original: null, accountId: 'TEST-ACCOUNT' },
  });
  const a0 = makeMember('A0', 1);
  const selected = makeMember('A1', 2);
  const a2 = makeMember('A2', 3);
  const a3 = makeMember('A3', 4);
  const cross = makeMember('X0', 1, 'B');
  const { agent } = setupAgent([a0, selected, a2, a3, cross], { dryRun: false });
  agent.running = true;
  agent.runningModes.add('snip');
  agent.completeCourse(selected, bug02ExactRow(selected), true);
  assert.equal(a0.status, 'queued');
  assert.equal(a0.securedWatch, true);
  assert.equal(a0.lastResult.diagnostic.code, 'secured_watch');
  assert.equal(a2.status, 'manual');
  assert.equal(a2.replacement, undefined);
  assert.equal(cross.status, 'manual', '跨组同课程号仍走同课互斥');
  agent.checkSnipFull = async () => null;
  agent.searchCourse = async () => ({ matches: [{
    teachingClassId: a0.teachingClassId, courseNumber: a0.courseNumber, courseName: '虚构同课',
    choiceVisible: true, capacityText: '1/50', fullFlag: '0', isFull: false,
  }], totalRows: 1, pagesScanned: 1, durationMs: 1 });
  let submits = 0;
  agent.attemptEnrollment = async () => { submits += 1; return { kind: 'manual' }; };
  await agent.checkSnipCourse(a0);
  assert.equal(submits, 0, '同组高顺位只读观察不得提交');
  assert.equal(a0.status, 'available');
  assert.match(a0.lastResult.message, /只读观察/);
  assert.match(a0.lastResult.message, /组内已选中第 \d+ 顺位/);
  assert.match(a0.lastResult.message, /本目标顺位更高/);
  assert.equal(a0.securedRank, 1, '统一 0 起顺位：替换组第 2 个成员即顺位 1');
  assert.doesNotMatch(a0.lastResult.message, /已选中更高顺位课程/);
  agent.searchCourse = async () => ({ matches: [{
    teachingClassId: a0.teachingClassId, courseName: '虚构同课', choiceVisible: true,
    capacityText: '49/50', fullFlag: '0', isFull: false, disabled: true,
  }] });
  await agent.checkSnipCourse(a0);
  assert.equal(a0.securedWatch, true);
  assert.equal(a0.status, 'locked');
  assert.equal(a0.lastResult.diagnostic.code, 'same_course_selected_lock');
  assert.doesNotMatch(a0.lastResult.message, /有余量/);
  assert.ok(!a0.capacityRejected);
  assert.equal(agent.activeCourses().includes(a0), false);
  assert.equal(a0.nextCheckAt, null);
  assert.equal(submits, 0);
});

test('抢课组内选中第2顺位后，0/1 保留只读顺序、3 退役，跨组同课程号仍互斥', async () => {
  const primary = grabChoice('A0', '一', { courseNumber: 'C1', teachingClassId: 'TC-A0' });
  primary.fallbackIds = ['A1', 'A2', 'A3'];
  primary.status = 'manual';
  primary.capacityRejected = true;
  const a1 = grabChoice('A1', '二', { courseNumber: 'C1', teachingClassId: 'TC-A1', fallbackFor: 'A0', fallbackRank: 1, status: 'manual', capacityRejected: true });
  const selected = grabChoice('A2', '三', { courseNumber: 'C1', teachingClassId: 'TC-A2', fallbackFor: 'A0', fallbackRank: 2 });
  const a3 = grabChoice('A3', '四', { courseNumber: 'C1', teachingClassId: 'TC-A3', fallbackFor: 'A0', fallbackRank: 3 });
  const cross = grabChoice('X0', '五', { courseNumber: 'C1', teachingClassId: 'TC-X0' });
  const { agent, clock } = setupAgent([primary, a1, selected, a3, cross], { dryRun: false });
  agent.running = true;
  agent.runningModes.add('grab');
  let submits = 0;
  agent.attemptPreheatedEnrollment = async () => { submits += 1; return { kind: 'manual' }; };
  agent.completeCourse(selected, bug02ExactRow(selected), true);

  assert.equal(primary.status, 'queued', '首选 A0 顺位更高，保留在组内');
  assert.equal(primary.securedWatch, true);
  assert.equal(primary.groupCompleted, undefined);
  assert.deepEqual(primary.fallbackIds, ['A1'], '活动组只保留更高顺位的备选');
  assert.equal(a1.status, 'queued');
  assert.equal(a1.securedWatch, true);
  assert.equal(a1.fallbackFor, 'A0');
  assert.match(primary.lastResult.message, /组内已选中第 \d+ 顺位/);
  assert.match(primary.lastResult.message, /顺位更高/);
  assert.equal(primary.securedRank, 2, '抢课组顺位与旧 fallbackRank 一致：A2 是第 3 个成员，顺位 2');
  assert.equal(a3.status, 'paused', '低顺位 A3 已无意义，退役');
  assert.equal(a3.groupCompleted, true);
  assert.equal(cross.status, 'manual', '跨组同课程号仍走同课互斥');
  assert.equal(cross.lastResult.diagnostic.code, 'same_course_mutex');

  const startedAt = clock.now();
  agent.searchCourse = async () => ({ matches: [] });
  await agent.checkGrabCourse(primary);
  await agent.checkGrabCourse(a1);
  assert.equal(submits, 0, '组内只读观察的抢课任务不得提交');
  assert.ok(primary.nextCheckAt >= startedAt + 20_000);
  assert.equal(a1.nextCheckAt, primary.nextCheckAt);
  assert.match(a1.lastResult.message, /保留只读观察/);
});

test('抢课组内同时只放行一个候选：A0 未确认满时 A1 不可用，A0 满后才轮到 A1', () => {
  const primary = grabChoice('A0', '一', { courseNumber: 'C2' });
  primary.fallbackIds = ['A1', 'A2'];
  const a1 = grabChoice('A1', '二', { courseNumber: 'C2', fallbackFor: 'A0', fallbackRank: 1 });
  const a2 = grabChoice('A2', '三', { courseNumber: 'C2', fallbackFor: 'A0', fallbackRank: 2 });
  const { agent } = runChoices([primary, a1, a2]);

  assert.equal(agent.fallbackEligible(a1), false, '首选未确认满员前备选不得进队');
  assert.equal(agent.fallbackEligible(a2), false);
  assert.deepEqual(agent.activeCourses(), [primary], '只有首选在发包范围');

  primary.status = 'manual';
  primary.capacityRejected = true;
  assert.equal(agent.fallbackEligible(a1), true);
  assert.equal(agent.fallbackEligible(a2), false, 'A1 未确认满员前 A2 不得同时可用');
  assert.deepEqual(agent.activeCourses(), [a1], '同组同时只放行一个候选');

  a1.status = 'manual';
  a1.capacityRejected = true;
  assert.equal(agent.fallbackEligible(a1), false);
  assert.equal(agent.fallbackEligible(a2), true);
  assert.deepEqual(agent.activeCourses(), [a2]);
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

test('无替换蹲课逐门比较剩余学分，不够只暂停该门，其他任务继续', async () => {
  const enough = makeGrabTask('enough', { mode: 'snip', batchCode: 'B1', term: 'T1', credit: 2, teachingPlace: '1-16周 星期一 第1-2节' });
  const poor = makeGrabTask('poor', { mode: 'snip', batchCode: 'B1', term: 'T1', credit: 4, teachingPlace: '1-16周 星期二 第1-2节' });
  const { agent, store } = setupAgent([enough, poor], { dryRun: false, creditTerm: 'T1', termCredits: 2, termCreditLimit: 5 });
  agent.running = true;
  agent.runningModes.add('snip');
  agent.refreshSnipCourseData = async () => {};
  agent.searchCourse = async item => ({ matches: [{ teachingClassId: item.teachingClassId, courseName: '虚构课', choiceVisible: true, capacityText: '1/50' }] });
  agent.preflightCourseExecution = async () => ({ ok: true });
  const submitted = [];
  agent.attemptEnrollment = async item => {
    submitted.push(item.id);
    return { success: false, kind: 'manual', message: '模拟未提交' };
  };
  await agent.checkSnipCourse(poor);
  assert.equal(poor.status, 'paused');
  assert.equal(poor.lastResult.diagnostic.code, 'snip_credit_insufficient');
  assert.match(poor.lastResult.diagnostic.title, /学分不足/);
  assert.match(poor.lastResult.message, /学分不足/);
  assert.deepEqual(submitted, []);
  assert.equal(agent.snipCreditState(enough).ok, true, '另一门学分够，不能被一起停');
  assert.equal(store.state.settings.termCredits, 2);
});

test('有替换蹲课按可并存/冲突/学分/其他已选冲突选择分支', () => {
  const original = { batchCode: 'B1', term: 'T1', courseNumber: 'A', teachingClassId: 'TC-A', credit: 2, isMajor: '1', teachingPlace: '1-16周 星期五 第1-2节' };
  const course = makeGrabTask('C', {
    mode: 'snip', batchCode: 'B1', term: 'T1', courseNumber: 'C', teachingClassId: 'TC-C', credit: 2,
    teachingPlace: '1-16周 星期四 第1-2节', replacement: { group: 'g', rank: 1, original, accountId: 'TEST-ACCOUNT' },
  });
  const run = (settings, selected) => {
    const { agent } = setupAgent([course], settings);
    agent.knownSelectedRows = selected;
    return agent.replacementBranch(course, { original, target: null });
  };
  assert.equal(run({ creditTerm: 'T1', termCredits: 2, termCreditLimit: 5 }, [original]).branch, 'select-then-withdraw');
  const conflictCourse = { ...course, teachingPlace: '1-16周 星期五 第1-2节' };
  const { agent: conflictAgent } = setupAgent([conflictCourse], { creditTerm: 'T1', termCredits: 2, termCreditLimit: 5 });
  conflictAgent.knownSelectedRows = [original];
  assert.deepEqual(
    { branch: conflictAgent.replacementBranch(conflictCourse, { original, target: null }).branch,
      reason: conflictAgent.replacementBranch(conflictCourse, { original, target: null }).reason },
    { branch: 'withdraw-then-select', reason: 'ab_conflict' });
  assert.equal(run({ creditTerm: 'T1', termCredits: 5, termCreditLimit: 5 }, [original]).branch, 'withdraw-then-select',
    '保留原课时没学分，退原课后有空间');
  assert.equal(run({ creditTerm: 'T1', termCredits: 2, termCreditLimit: 5 }, [original]).credit.ok, true);
  const other = { batchCode: 'B1', term: 'T1', courseNumber: 'D', teachingClassId: 'TC-D', credit: 1, teachingPlace: '1-16周 星期四 第1-2节' };
  const otherBranch = run({ creditTerm: 'T1', termCredits: 3, termCreditLimit: 5 }, [original, other]);
  assert.equal(otherBranch.branch, 'review');
  assert.equal(otherBranch.code, 'snip_replacement_other_conflict');
  assert.equal(run({}, [original]).branch, 'select-then-withdraw', '未设学分限制时按时间判断可并存');
});

test('自动转蹲课的组缺失原课时停止整组，普通无原课组仍可选目标', async () => {
  const course = makeGrabTask('A', { mode: 'snip', replacement: { group: 'g', rank: 1 } });
  const other = makeGrabTask('B', { mode: 'snip', replacement: { group: 'g', rank: 2 } });
  const { agent } = setupAgent([course, other]);
  assert.equal(agent.replacementBranch(course, {}).branch, 'select-target');
  course.replacement.securedRank = 2;
  assert.equal(agent.replacementBranch(course, {}).branch, 'hold');
  agent.running = true;
  agent.runningModes.add('snip');
  await agent.checkSnipCourse(course);
  assert.deepEqual([course.status, other.status], ['manual', 'manual']);
  assert.match(course.lastResult.message, /原课信息不完整/);
});

test('同课号同名换班即使教师和时段不同、学分充足也不能直接选退', async () => {
  const original = { batchCode: 'B1', term: 'T1', courseNumber: 'C1', courseName: '虚构课', credit: 2,
    teachingClassId: 'A2', teacher: '王老师', teachingPlace: '1-16周 星期五 第1-2节' };
  const course = makeGrabTask('A0', {
    ...original, mode: 'snip', teachingClassId: 'A0', teacher: '李老师', teachingPlace: '1-16周 星期四 第1-2节',
    replacement: { group: 'g', rank: 1, original, accountId: 'TEST-ACCOUNT' },
  });
  const { agent } = setupAgent([course], { dryRun: false, creditTerm: 'T1', termCredits: 2, termCreditLimit: 5 });
  agent.running = true;
  agent.runningModes.add('snip');
  agent.knownSelectedRows = [original];
  agent.refreshSnipCourseData = async () => {};
  agent.searchCourse = async () => ({ matches: [{ teachingClassId: 'A0', courseName: '虚构课', choiceVisible: true, capacityText: '49/50' }] });
  agent.preflightCourseExecution = async () => ({ ok: true });
  agent.replacementSelections = async () => ({ original, target: null });
  const actions = [];
  agent.deleteOriginalByApi = async () => { actions.push('退A2'); return { ok: false }; };
  agent.attemptEnrollment = async () => { actions.push('选A0'); return { kind: 'manual' }; };
  await agent.checkSnipCourse(course);
  assert.deepEqual(actions, []);
  assert.match(course.lastResult.message, /同课程号/);
});

test('先退后选（H2）没有单次风险确认时 0 次退课，只保留原课并提示两门都可能丢失', async () => {
  const build = () => {
    const original = { batchCode: 'B1', term: 'T1', courseNumber: 'OLD', courseName: '虚构旧课', credit: 2,
      teachingClassId: 'A2', teacher: '王老师', teachingPlace: '1-16周 星期五 第1-2节' };
    const course = makeGrabTask('C0', {
      mode: 'snip', batchCode: 'B1', term: 'T1', courseNumber: 'NEW', courseName: '虚构新课', credit: 2,
      teachingClassId: 'C0', teachingPlace: '1-16周 星期五 第1-2节',
      replacement: { group: 'g', rank: 1, original, accountId: 'TEST-ACCOUNT' },
    });
    const { agent } = setupAgent([course], { dryRun: false, creditTerm: 'T1', termCredits: 2, termCreditLimit: 5 });
    agent.running = true;
    agent.runningModes.add('snip');
    agent.knownSelectedRows = [original];
    agent.refreshSnipCourseData = async () => {};
    agent.searchCourse = async () => ({ matches: [{ teachingClassId: 'C0', courseName: '虚构新课', choiceVisible: true, capacityText: '49/50' }] });
    agent.preflightCourseExecution = async () => ({ ok: true });
    agent.replacementSelections = async () => ({ original, target: null });
    const actions = [];
    agent.deleteOriginalByApi = async () => { actions.push('退原课'); return { ok: false }; };
    agent.attemptEnrollment = async () => { actions.push('选目标'); return { kind: 'manual' }; };
    agent.store.activeProfileId = 'test-profile';
    return { agent, course, original, actions };
  };

  const unknown = build();
  unknown.agent.searchCourse = async () => ({ matches: [
    { teachingClassId: 'C0', courseName: '虚构新课', choiceVisible: true, capacityText: '可选' },
  ] });
  await unknown.agent.checkSnipCourse(unknown.course);
  assert.ok(!unknown.agent.publicState().pendingReplacementConfirm);
  assert.match(unknown.course.lastResult.message, /余量证据失效/);
  assert.deepEqual(unknown.actions, []);

  const unauthorized = build();
  assert.equal(unauthorized.agent.replacementBranch(unauthorized.course, { original: unauthorized.original, target: null }).branch, 'withdraw-then-select');
  await unauthorized.agent.checkSnipCourse(unauthorized.course);
  assert.deepEqual(unauthorized.actions, [], '未授权时不得退课也不得抢目标');
  assert.match(unauthorized.course.lastResult.message, /两门都可能丢失/);
  assert.equal(unauthorized.agent.activeCourses().length, 0);
  const prompt = unauthorized.agent.publicState().pendingReplacementConfirm;
  assert.equal(unauthorized.agent.confirmReplacement({ ...prompt, epoch: -1, accept: true }), false);
  assert.equal(unauthorized.agent.confirmReplacement({ ...prompt, profileId: 'other', accept: true }), false);
  assert.equal(unauthorized.agent.confirmReplacement({ ...prompt, accept: false }), true);
  assert.equal(unauthorized.agent.confirmReplacement({ ...prompt, accept: true }), false);
  assert.equal(unauthorized.course.replacement.review, true);

  const mismatched = build();
  mismatched.course.replacement.withdrawApproved = { confirmId: 'c1', group: 'g', originalKey: 'B1|A2|', targetKey: 'B1|C0|' };
  await mismatched.agent.checkSnipCourse(mismatched.course);
  assert.deepEqual(mismatched.actions, [], '任务文件中的旧确认不能用于退课');
  const old = mismatched.agent.publicState().pendingReplacementConfirm;
  mismatched.course.teachingClassId = 'OTHER';
  assert.equal(mismatched.agent.confirmReplacement({ ...old, accept: true }), false);

  const stopped = build();
  await stopped.agent.checkSnipCourse(stopped.course);
  const prev = stopped.agent.publicState().pendingReplacementConfirm;
  await stopped.agent.stop({ mode: 'snip' });
  assert.equal(stopped.agent.confirmReplacement({ ...prev, accept: true }), false);

  const stale = build();
  await stale.agent.checkSnipCourse(stale.course);
  assert.equal(stale.agent.confirmReplacement({ ...stale.agent.publicState().pendingReplacementConfirm, accept: true }), true);
  stale.agent.preflightCourseExecution = async () => {
    await stale.agent.sleep(40001);
    return { ok: true };
  };
  await stale.agent.checkSnipCourse(stale.course);
  assert.deepEqual(stale.actions, []);
  assert.match(stale.course.lastResult.message, /余量证据失效/);

  const approved = build();
  await approved.agent.checkSnipCourse(approved.course);
  const decision = { ...approved.agent.publicState().pendingReplacementConfirm, accept: true };
  assert.equal(approved.agent.confirmReplacement(decision), true);
  assert.equal(approved.agent.confirmReplacement(decision), false);
  await approved.agent.checkSnipCourse(approved.course);
  assert.equal(approved.agent.confirmReplacement(decision), false);
  assert.deepEqual(approved.actions, ['退原课'], '有匹配确认才执行一次退课');
  assert.match(approved.course.lastResult.message, /退选未确认|禁止重复退选/);
});


test('无替换蹲课与已选时间冲突时暂停并提示改用替换型蹲课', async () => {
  const course = makeGrabTask('conflict', {
    mode: 'snip', batchCode: 'B1', term: 'T1', credit: 2, teachingPlace: '1-16周 星期五 第1-2节',
  });
  const { agent } = setupAgent([course], { dryRun: false });
  agent.knownSelectedRows = [
    { batchCode: 'B1', term: 'T1', courseNumber: 'OLD', teachingClassId: 'TC-OLD', teachingPlace: '1-16周 星期五 第1-2节' },
  ];
  await agent.preflightCourseExecution(course);
  assert.equal(course.status, 'paused');
  assert.equal(course.lastResult.diagnostic.code, 'snip_needs_replacement');
  assert.match(course.lastResult.diagnostic.title, /替换型蹲课/);
  assert.equal(course.snipReplacementSuggested, true);
  assert.match(course.lastResult.message, /替换型蹲课/);
});

test('两个无替换蹲课目标互相冲突时按 order 只让先者继续', async () => {
  const first = makeGrabTask('first', { mode: 'snip', order: 1, batchCode: 'B1', term: 'T1', courseNumber: 'A', teachingClassId: 'TC-A', teachingPlace: '1-16周 星期五 第1-2节' });
  const second = makeGrabTask('second', { mode: 'snip', order: 2, batchCode: 'B1', term: 'T1', courseNumber: 'B', teachingClassId: 'TC-B', teachingPlace: '1-16周 星期五 第1-2节' });
  const { agent } = setupAgent([first, second], { dryRun: false });
  agent.running = true;
  agent.runningModes.add('snip');
  assert.equal(agent.snipPeerConflict(second), first);
  assert.equal(agent.snipPeerConflict(first), second);
  agent.refreshSnipCourseData = async () => {};
  agent.searchCourse = async item => ({ matches: [{ teachingClassId: item.teachingClassId, courseName: '虚构课', choiceVisible: true, capacityText: '1/50' }] });
  await agent.checkSnipCourse(second);
  assert.equal(second.status, 'paused');
  assert.equal(second.lastResult.diagnostic.code, 'snip_peer_conflict');
});

test('退选走 deleteVolunteer.do 回执后必须完整核验原课消失', async () => {
  const original = { batchCode: 'B1', term: 'T1', courseNumber: 'A', teachingClassId: 'TC-A', credit: 2, isMajor: '1', teachingPlace: '1-16周 星期五 第1-2节' };
  const course = makeGrabTask('C', {
    mode: 'snip', batchCode: 'B1', term: 'T1', courseNumber: 'C', teachingClassId: 'TC-C', credit: 2,
    replacement: { group: 'g', rank: 1, original, accountId: 'TEST-ACCOUNT' },
  });
  const { agent } = setupAgent([course], { dryRun: false, creditTerm: 'T1', termCredits: 2, termCreditLimit: 5 });
  agent.running = true;
  agent.runningModes.add('snip');
  agent.replacementReady = async () => true;
  let rows = [{ ...original }];
  let deleteCalls = 0;
  agent.replacementSelections = async () => ({ original: rows[0] || null, target: course });
  agent.page.evaluate = async (fn, args) => {
    if (fn.toString().includes('deleteVolunteer.do')) {
      deleteCalls += 1;
      assert.equal(args.teachingClassId, 'TC-A');
      assert.equal(args.batchCode, 'B1');
      if (deleteCalls === 1) rows = [];
      return { stage: 'withdraw', ok: true, code: '1', message: '退选成功' };
    }
    if (fn.toString().includes('studentInfo')) return 'TEST-ACCOUNT';
    return {};
  };
  const blocked = await agent.deleteOriginalByApi(course, { mode: 'snip' });
  assert.equal(blocked.ok, false);
  assert.equal(deleteCalls, 0);
  const result = await agent.deleteOriginalByApi(course, { mode: 'snip' }, { requireTarget: true });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(deleteCalls, 1);
  rows = [{ ...original }];
  const still = await agent.deleteOriginalByApi(course, { mode: 'snip' }, { requireTarget: true });
  assert.equal(still.ok, false);
  assert.equal(still.code, 'STILL_SELECTED');
  assert.equal(still.uncertain, true);
});

test('退选前核对原课批次/主辅修，先选后退后必须目标仍在原课消失', async () => {
  const original = { batchCode: 'B1', term: 'T1', courseNumber: 'A', teachingClassId: 'TC-A', credit: 2, isMajor: '1', teachingPlace: '1-16周 星期五 第1-2节' };
  const course = makeGrabTask('C', {
    mode: 'snip', batchCode: 'B1', term: 'T1', courseNumber: 'C', teachingClassId: 'TC-C', credit: 2,
    isMajor: '1', replacement: { group: 'g', rank: 1, original, accountId: 'TEST-ACCOUNT' },
  });
  const { agent } = setupAgent([course], { dryRun: false });
  agent.running = true;
  agent.runningModes.add('snip');
  agent.replacementReady = async () => true;
  let calls = 0;
  let rows = [];
  agent.page.evaluate = async fn => { if (fn.toString().includes('deleteVolunteer.do')) calls += 1; return {}; };
  agent.replacementSelections = async () => ({ original: rows[0] || null, target: null });
  const mismatch = await agent.deleteOriginalByApi({ ...course, batchCode: 'B2' }, { mode: 'snip' });
  assert.equal(mismatch.code, 'REPLACEMENT_SCOPE');
  const noMajor = await agent.deleteOriginalByApi({ ...course, isMajor: '', replacement: { ...course.replacement, original: { ...original, isMajor: '' } } }, { mode: 'snip' });
  assert.equal(noMajor.code, 'ISMAJOR_MISSING');
  rows = [];
  agent.page.evaluate = async (fn, args) => {
    if (fn.toString().includes('deleteVolunteer.do')) { calls += 1; assert.equal(args.batchCode, 'B1'); assert.equal(args.isMajor, '1'); return { stage: 'withdraw', ok: true, code: '1' }; }
    return {};
  };
  const noTarget = await agent.deleteOriginalByApi(course, { mode: 'snip' }, { requireTarget: true });
  assert.equal(noTarget.code, 'TARGET_MISSING');
  agent.replacementSelections = async () => ({ original: null, target: { teachingClassId: 'TC-C' } });
  const ok = await agent.deleteOriginalByApi(course, { mode: 'snip' }, { requireTarget: true });
  assert.equal(ok.ok, true);
  assert.equal(calls, 2, '批次/主辅修校验失败时不得发出退选请求');
});

test('学校返回课程已存在结果时转精确只读核验，不盲目重试', async () => {
  const course = makeGrabTask('already-result', { mode: 'grab', batchCode: 'B1', term: 'T1', submitType: 'TJKC', courseNumber: 'C1' });
  const { agent, store } = setupAgent([course], { dryRun: false });
  agent.running = true;
  agent.runningModes.add('grab');
  agent.page.evaluate = async (fn) => {
    const src = fn.toString();
    if (src.includes('volunteer.do')) return { stage: 'submit', code: '2', message: '该课程已经存在选课结果中' };
    if (src.includes('courseResult')) return { ok: true, complete: true, rows: [], code: '1', dataList: [] };
    return 'TEST-ACCOUNT';
  };
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [] });
  const attempt = await agent.attemptStandardFastEnrollment(course, { result: { hasTest: false } });
  assert.equal(attempt.kind, 'already_selected');
  assert.equal(attempt.code, '2');
  await agent.handlePostSubmitAttempt(course, attempt, {}, store.state, agent.runSeq);
  assert.equal(course.status, 'pending-verification');
  assert.equal(course.submissionInFlight, false);
  assert.equal(course.pendingVerification.message.includes('只读') || course.pendingVerification.message.includes('复查'), true);
});

test('先退后选退选发出后停止或切档：持久化退选中标记、结果记回原档案且不继续选目标', async () => {
  const buildH2 = () => {
    const original = { batchCode: 'B1', term: 'T1', courseNumber: 'A', courseName: '虚构旧课', teachingClassId: 'TC-A', credit: 2, isMajor: '是', teachingPlace: '1-16周 星期五 第1-2节' };
    const course = makeGrabTask('C-stop', {
      mode: 'snip', batchCode: 'B1', term: 'T1', courseNumber: 'C', courseName: '虚构新课', teachingClassId: 'TC-C', credit: 2, isMajor: '是',
      teachingPlace: '1-16周 星期五 第1-2节', replacement: { group: 'g-stop', rank: 1, original, accountId: 'TEST-ACCOUNT' },
    });
    const { agent, store } = setupAgent([course], { dryRun: false, creditTerm: 'T1', termCredits: 4, termCreditLimit: 5 });
    store.activeProfileId = 'test-profile';
    store.state.profileId = 'test-profile';
    agent.running = true;
    agent.runningModes.add('snip');
    agent.refreshSnipCourseData = async () => {};
    agent.searchCourse = async item => ({ matches: [{ teachingClassId: item.teachingClassId, courseName: '虚构课', choiceVisible: true, capacityText: '1/50' }] });
    agent.preflightCourseExecution = async () => ({ ok: true });
    let rows = [{ ...original }];
    agent.knownSelectedRows = rows;
    agent.replacementSelections = async () => ({ original: rows.find(row => row.teachingClassId === 'TC-A') || null, target: null });
    agent.attemptEnrollment = async () => { throw new Error('不应继续提交目标班'); };
    return { agent, store, course, original, getRows: () => rows, clearRows: () => { rows = []; agent.knownSelectedRows = []; } };
  };
  const approveAndRun = async (ctx, onDelete) => {
    await ctx.agent.checkSnipCourse(ctx.course);
    assert.ok(ctx.agent.publicState().pendingReplacementConfirm, '首次生成 H2 确认');
    assert.equal(ctx.agent.confirmReplacement({ ...ctx.agent.publicState().pendingReplacementConfirm, accept: true }), true);
    ctx.agent.deleteOriginalByApi = async (c, token, opts) => {
      assert.equal(c.replacement.withdrawalInFlight != null, true, '发送退选前已写入 withdrawalInFlight 标记');
      assert.equal(c.submissionInFlight, true, '发送退选前已置 submissionInFlight');
      assert.ok(ctx.store.saves > 0, '发送退选前已调用 store.save 持久化');
      return onDelete(c, token, opts);
    };
    await ctx.agent.checkSnipCourse(ctx.course);
  };

  // 场景 1：退选在途用户停止蹲课，回包为不确定（学校可能已退）——保留原档案 manual/review 待人工核对，不重选
  const s1 = buildH2();
  await approveAndRun(s1, async () => {
    await s1.agent.stop({ mode: 'snip' });
    s1.clearRows();
    return { ok: false, code: 'VERIFY_UNAVAILABLE', uncertain: true, message: '退选回执成功，但已选结果无法完整核验' };
  });
  assert.equal(s1.course.status, 'manual');
  assert.equal(s1.course.replacement.review, true);
  assert.equal(s1.course.submissionInFlight, false);
  assert.equal(s1.course.replacement.withdrawalInFlight, undefined);
  assert.match(s1.course.lastResult.message, /任务已停止/);
  assert.match(s1.course.lastResult.message, /禁止重复退选/);
  assert.equal(s1.agent.replacementBlocked(s1.course), true, '停止后替换组被标记 review，不再进入自动调度');
  assert.ok(s1.agent.activeCourses().every(item => item.id !== s1.course.id), '停止后不再选目标班');
  assert.equal(s1.store.state.courses.includes(s1.course), true);

  // 场景 2：退选实际已成功但停止发生在核验前——记录 originalWithdrawn 与扣减学分，仍不继续选目标
  const s2 = buildH2();
  await approveAndRun(s2, async () => {
    s2.clearRows();
    await s2.agent.stop({ mode: 'snip' });
    return { ok: true, code: '1', message: '原课已退选' };
  });
  assert.equal(s2.course.replacement.originalWithdrawn, true, '确认退选成功时记录 originalWithdrawn');
  assert.equal(s2.course.replacement.review, true);
  assert.equal(s2.course.status, 'manual');
  assert.equal(s2.course.submissionInFlight, false);
  assert.equal(s2.course.replacement.withdrawalInFlight, undefined);
  assert.equal(s2.store.state.settings.termCredits, 2, '原课 2 学分已退则扣减 termCredits（4->2）');
  assert.match(s2.course.lastResult.message, /原课已退选/);
  assert.match(s2.course.lastResult.message, /未继续提交目标班/);

  // 场景 3：退选前 store.save 抛错——不发送退选，也不向外抛未捕获异常
  const s3 = buildH2();
  await s3.agent.checkSnipCourse(s3.course);
  assert.equal(s3.agent.confirmReplacement({ ...s3.agent.publicState().pendingReplacementConfirm, accept: true }), true);
  let deleteCalls = 0;
  s3.agent.deleteOriginalByApi = async () => { deleteCalls++; return { ok: true }; };
  const origSaveS3 = s3.store.save.bind(s3.store);
  s3.store.save = () => {
    if ((s3.store.state.courses || []).some(c => c.replacement?.withdrawalInFlight)) throw new Error('磁盘满模拟');
    return origSaveS3();
  };
  await s3.agent.checkSnipCourse(s3.course);
  assert.equal(deleteCalls, 0, '退选中状态无法持久化时绝不发出退选');
  assert.equal(s3.course.replacement.review, true);
  assert.equal(s3.course.status, 'manual');
  assert.equal(s3.course.submissionInFlight, false);
  assert.match(s3.course.lastResult.message, /退选状态保存失败/);

  // 场景 4：退选在途切到档案 B——只记归属档案 A 的 lateResults，不污染 B 的任务列表
  const s4 = buildH2();
  const stateA = s4.store.state;
  await approveAndRun(s4, async () => {
    const courseB = makeGrabTask('B-only', { mode: 'snip', courseNumber: 'CB', teachingClassId: 'TC-B' });
    s4.store.state = { settings: stateA.settings, courses: [courseB], completed: [], profile: { accountId: 'TEST-ACCOUNT' } };
    s4.agent.runSeq += 1;
    return { ok: false, code: 'NO_REPLY', uncertain: true, message: '退选请求无回应' };
  });
  assert.equal(s4.store.state.courses.length, 1);
  assert.equal(s4.store.state.courses[0].id, 'B-only');
  assert.equal(s4.store.state.courses[0].pendingVerification, undefined);
  assert.equal(s4.store.state.courses[0].replacement, undefined);
  assert.equal(s4.agent.lateResults.length, 1, '切档退选迟到结果记入 lateResults');
  assert.equal(s4.agent.lateResults[0].courseId, s4.course.id);
  assert.equal(s4.agent.lateResults[0].profileId, 'test-profile');
  assert.match(s4.agent.lateResults[0].message, /退选/);

  const s5 = buildH2();
  await approveAndRun(s5, async () => {
    s5.clearRows();
    s5.agent.replacementSelections = async () => {
      await s5.agent.stop({ mode: 'snip' });
      return null;
    };
    return { ok: true };
  });
  assert.equal(s5.course.status, 'manual', '退选确认后在复查时停止也要留下结果');
  assert.equal(s5.course.replacement.originalWithdrawn, true);
  assert.equal(s5.course.replacement.withdrawalInFlight, undefined);
  assert.equal(s5.store.state.settings.termCredits, 2);
  assert.match(s5.course.lastResult.message, /未继续提交目标班/);
});

test('有替换高风险分支先退原课再选目标，成功后学分重算', async () => {
  const original = { batchCode: 'B1', term: 'T1', courseNumber: 'A', teachingClassId: 'TC-A', credit: 2, teachingPlace: '1-16周 星期五 第1-2节' };
  const course = makeGrabTask('C', {
    mode: 'snip', batchCode: 'B1', term: 'T1', courseNumber: 'C', teachingClassId: 'TC-C', credit: 2,
    teachingPlace: '1-16周 星期五 第1-2节', replacement: { group: 'g', rank: 1, original, accountId: 'TEST-ACCOUNT' },
  });
  // H2 必须先拿到绑定本次替换的单次风险确认，否则引擎只保留原课。
  const { agent, store } = setupAgent([course], { dryRun: false, creditTerm: 'T1', termCredits: 2, termCreditLimit: 5 });
  store.activeProfileId = 'test-profile';
  agent.running = true;
  agent.runningModes.add('snip');
  agent.refreshSnipCourseData = async () => {};
  agent.searchCourse = async item => ({ matches: [{ teachingClassId: item.teachingClassId, courseName: '虚构课', choiceVisible: true, capacityText: '1/50' }] });
  agent.preflightCourseExecution = async () => ({ ok: true });
  let rows = [{ ...original }];
  const actions = [];
  agent.knownSelectedRows = rows;
  agent.replacementSelections = async () => ({ original: rows.find(row => row.teachingClassId === 'TC-A') || null, target: null });
  agent.deleteOriginalByApi = async () => {
    actions.push('退A');
    rows = [];
    agent.knownSelectedRows = rows;
    return { ok: true, code: '1', message: '退选成功' };
  };
  agent.attemptEnrollment = async item => {
    actions.push('选C');
    rows = [{ teachingClassId: item.teachingClassId, testTeachingClassId: '', courseNumber: item.courseNumber, courseName: '虚构课', batchCode: 'B1', term: 'T1', credit: 2, teachingPlace: item.teachingPlace }];
    agent.knownSelectedRows = rows;
    return { kind: 'dom-selected', exactSelected: true, success: true };
  };
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows });
  await agent.checkSnipCourse(course);
  assert.deepEqual(actions, []);
  assert.equal(agent.confirmReplacement({ ...agent.publicState().pendingReplacementConfirm, accept: true }), true);
  await agent.checkSnipCourse(course);
  assert.deepEqual(actions, ['退A', '选C'], JSON.stringify(course.lastResult));
  assert.equal(store.state.completed.length, 1);
  assert.equal(store.state.completed[0].courseNumber, 'C');
  assert.equal(store.state.settings.termCredits, 2, '退原课扣 2、选中目标加 2');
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

test('侧栏开关开启时强制不核验、连登录学号都不读取，跳过开抢等待仍保留失败退避', async () => {
  const task = makeGrabTask('future', { status: 'scheduled', startAt: '2030-01-01T00:00:00Z', nextCheckAt: Date.parse('2030-01-01T00:00:00Z') });
  const { agent, clock } = setupAgent([task], { disableIdentityWarning: true, ignoreBatchOpenTime: true });
  let reads = 0;
  agent.getSessionStudentCode = async () => { reads++; return 'OTHER'; };
  await agent.checkIdentityBeforeAction();
  assert.equal(reads, 0, '运行中检查直接放行');
  assert.equal(await agent.sessionIdentityMatchesProfile(), true, '开关开启即视为通过');
  assert.equal(reads, 0, '开关开启时不读取登录学号');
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
    if (!fn.toString().includes('Result.do')) return evaluate(fn);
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

test('冷启动登录后首次提交前拦下异号，重启重新核验，已核验运行中只提示并保护课表', async () => {
  const task = makeGrabTask('cold');
  const { agent, store, events } = setupAgent([task], { dryRun: false });
  agent.runLoop = async () => {};
  agent.page = null;
  assert.equal((await agent.identityGate('start')).ok, true);
  await agent.start({ mode: 'grab' });
  agent.page = { evaluate: async () => 'OTHER' };
  assert.equal((await agent.preflightCourseExecution(task)).ok, false);
  assert.equal(task.status, 'paused');
  assert.equal(task.attempts, 0);
  const state = events.findLast(event => event.type === 'state').payload;
  assert.match(state.courses[0].lastResult.message, /学号不一致/);
  assert.equal(state.identityMismatch, null);

  task.status = 'queued';
  agent.page.evaluate = async () => store.profile.accountId;
  assert.equal((await agent.preflightCourseExecution(task)).ok, true);
  agent.page.evaluate = async () => 'OTHER';
  assert.equal((await agent.preflightCourseExecution(task)).ok, true);
  agent.rememberSelection(task, { batchCode: 'B' });
  assert.equal(store.state.timetableAccountId, undefined);
  assert.equal(agent.publicState().timetableSelectedCourses.length, 0);
  await agent.stop();
  await agent.start({ taskIds: [task.id] });
  agent.page = { evaluate: async () => 'OTHER' };
  assert.equal((await agent.preflightCourseExecution(task)).ok, false);
  await agent.stop();
});

test('选课前学号不一致只发去重脱敏 SSE 日志、运行中只提示不拦截', async () => {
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
  assert.match(identityWarns()[0].payload.message, /仅提示，不拦截/);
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

test('身份闸：开关关闭时学号不一致返回可弹窗错误码并写入状态，开关开启直接放行且不读学号', async () => {
  const task = makeGrabTask('GATE', { courseNumber: 'GT1', teachingClassId: 'TC-GT', batchCode: 'B1', term: 'T1', credit: 2 });
  const { agent, store } = setupAgent([task]);
  store.activeProfileId = 'p1';
  store.profile.accountId = '2024101762';
  store.state.profile = { accountId: '2024101762' };
  agent.page.evaluate = async () => '2024999999';
  const blocked = await agent.identityGate('start');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'IDENTITY_MISMATCH');
  assert.deepEqual({ expected: blocked.identity.expected, actual: blocked.identity.actual },
    { expected: '2024101762', actual: '2024999999' });
  assert.equal(agent.publicState().identityMismatch?.actual, '2024999999', '状态里带出弹窗所需字段');
  agent.page.evaluate = async () => '2024101762';
  assert.equal((await agent.identityGate('start')).ok, true);
  assert.equal(agent.publicState().identityMismatch, null, '一致后清空');
  let reads = 0;
  agent.page.evaluate = async () => { reads += 1; return '2024999999'; };
  store.state.settings.disableIdentityWarning = true;
  assert.equal((await agent.identityGate('start')).ok, true);
  assert.equal(reads, 0, '开关开启时完全不核验');
  assert.equal(agent.publicState().identityMismatch, null, '开关开启不产生不一致记录');
});

test('身份闸：开关关闭且学号不一致时不写课表，强制开启后才写入', async () => {
  const task = makeGrabTask('REM', { courseNumber: 'RM1', teachingClassId: 'TC-RM', batchCode: 'B1', term: 'T1', credit: 2 });
  const { agent, store } = setupAgent([task]);
  store.activeProfileId = 'p1';
  store.profile.accountId = '2024101762';
  store.state.profile = { accountId: '2024101762' };
  agent.page.evaluate = async () => '2024999999';
  await agent.identityGate('start');
  const before = JSON.stringify(store.state.timetableSelectedCourses || []);
  const row = { batchCode: 'B1', term: 'T1', courseNumber: 'RM1', courseName: '虚构课', credit: 2, teachingPlace: '1-2周 星期一 第1-2节 A101' };
  agent.rememberSelection(task, row);
  assert.equal(JSON.stringify(store.state.timetableSelectedCourses || []), before, '未确认时不得写入课表');
  assert.notEqual(store.state.timetableAccountId, '2024101762', '未确认时不得把课表标记为本档案学号');
  store.state.settings.disableIdentityWarning = true;
  agent.rememberSelection(task, row);
  assert.equal((store.state.timetableSelectedCourses || []).length, 1, '强制开启后写入课表');
  assert.equal(store.state.timetableAccountId, '2024101762');
});

test('原课学分为字符串 3 时：读取与载入转数字，覆盖先退后选、同号换班及先选后退学分合计', () => {
  const { normalizeState } = require('../src/store');
  const creditSettings = { dryRun: false, autoConfirm: true, creditTerm: '2026-2027-2', termCreditLimit: 25, termCredits: 20 };
  const loadOriginal = (overrides = {}) => normalizeState({
    settings: creditSettings,
    courses: [{
      id: 'load-holder', mode: 'snip', courseNumber: 'C-HOLD', teachingClassId: 'TC-HOLD',
      term: '2026-2027-2', batchCode: 'B1', status: 'queued',
      replacement: { group: 'g-load', rank: 1, original: {
        courseNumber: 'C-OLD', courseName: '虚构原课', teachingClassId: 'TC-OLD', testTeachingClassId: '',
        term: '2026-2027-2', batchCode: 'B1', isMajor: '1', credit: '3', teachingPlace: '1-16周 星期五 第1-2节',
        ...overrides,
      } },
    }],
  }).courses[0].replacement.original;

  const conflictOriginal = loadOriginal();
  assert.equal(conflictOriginal.credit, 3);
  assert.equal(typeof conflictOriginal.credit, 'number');
  const conflictCourse = makeGrabTask('CR-CONFLICT', {
    mode: 'snip', courseNumber: 'C-NEW', courseName: '虚构新课', teachingClassId: 'TC-NEW', testTeachingClassId: '',
    term: '2026-2027-2', batchCode: 'B1', isMajor: '1', credit: 3, teachingPlace: '1-16周 星期五 第1-2节',
    replacement: { group: 'g1', rank: 1, original: conflictOriginal, accountId: 'TEST-ACCOUNT' },
  });
  const { agent: conflictAgent } = setupAgent([conflictCourse], { ...creditSettings });
  conflictAgent.knownSelectedRows = [conflictOriginal];
  const conflictBranch = conflictAgent.replacementBranch(conflictCourse, { original: conflictOriginal, target: null });
  assert.deepEqual({ branch: conflictBranch.branch, reason: conflictBranch.reason },
    { branch: 'withdraw-then-select', reason: 'ab_conflict' });

  const parallelOriginal = loadOriginal({ courseNumber: 'C-PAR', courseName: '虚构平行课', teachingClassId: 'TC-P1', teachingPlace: '1-16周 星期四 第1-2节' });
  const parallelCourse = makeGrabTask('CR-PARALLEL', {
    mode: 'snip', courseNumber: 'C-PAR', courseName: '虚构平行课', teachingClassId: 'TC-P2', testTeachingClassId: '',
    term: '2026-2027-2', batchCode: 'B1', isMajor: '1', credit: 3, teachingPlace: '1-16周 星期四 第1-2节',
    replacement: { group: 'g2', rank: 1, original: parallelOriginal, accountId: 'TEST-ACCOUNT' },
  });
  const { agent: parallelAgent } = setupAgent([parallelCourse], { ...creditSettings });
  parallelAgent.knownSelectedRows = [parallelOriginal];
  const parallelBranch = parallelAgent.replacementBranch(parallelCourse, { original: parallelOriginal, target: null });
  assert.equal(parallelBranch.branch, 'withdraw-then-select', parallelBranch.message);

  const selectFirstOriginal = loadOriginal();
  const h1Course = makeGrabTask('CR-H1', {
    mode: 'snip', courseNumber: 'C-H1', courseName: '虚构先选课', teachingClassId: 'TC-H1', testTeachingClassId: '',
    term: '2026-2027-2', batchCode: 'B1', isMajor: '1', credit: 3, teachingPlace: '1-16周 星期四 第3-4节',
    replacement: { group: 'g3', rank: 1, original: selectFirstOriginal, accountId: 'TEST-ACCOUNT' },
  });
  const { agent: h1Agent, store: h1Store } = setupAgent([h1Course], { ...creditSettings });
  h1Agent.knownSelectedRows = [selectFirstOriginal];
  h1Agent.beep = () => {};
  h1Agent.notify = () => {};
  assert.equal(h1Agent.replacementBranch(h1Course, { original: selectFirstOriginal, target: null }).branch, 'select-then-withdraw');
  h1Agent.adjustTermCreditsForOriginal(selectFirstOriginal);
  assert.equal(h1Store.state.settings.termCredits, 17, '退掉 3 学分原课后已选学分从 20 减到 17');
  assert.equal(h1Agent.completeCourse(h1Course, { ...h1Course, credit: 3 }, false, { ...h1Course, credit: 3 }, true), true);
  assert.equal(h1Store.state.settings.termCredits, 20, '再选上 3 学分新课后回到 20，而不是未减原课的 23');

  for (const bad of ['', 'abc', null]) {
    assert.equal(loadOriginal({ credit: bad }).credit, null);
  }
});

test('蹲课快速查询在身份开关开启时不读学号并回退搜索，关闭时与学分读取仍严格核验身份', async () => {
  const task = makeGrabTask('SNIP-ID', {
    mode: 'snip', courseNumber: 'CS101', courseName: '虚构蹲课', teachingClassId: 'TC-S1', testTeachingClassId: '',
    hasTest: false, batchCode: 'B1', term: '2026-2027-2', campus: '2', teachingClassType: 'TJKC', isMajor: '0',
    status: 'queued', teachingPlace: '1-16周 星期一 第3-4节', credit: 2,
  });
  const { agent, store } = setupAgent([task], { dryRun: true, disableIdentityWarning: false });
  store.profile = { accountId: '2024101762', profileId: 'p1' };
  store.state.profile = { accountId: '2024101762' };
  store.activeProfileId = 'p1';
  agent.context = { pages: () => [] };
  agent.selectionReady = true;
  agent.selectionGeneration = 1;
  agent.running = true;
  agent.runningModes.add('snip');
  let codeReads = 0;
  let catalogEvals = 0;
  agent.getSessionStudentCode = async () => { codeReads += 1; return '2024999999'; };
  const fakeFrame = { evaluate: async () => { catalogEvals += 1; return { ok: true, rows: [] }; } };
  agent.catalogFrame = async () => ({ frame: fakeFrame });

  task.status = 'checking';
  await assert.rejects(
    agent.checkSnipFull(task, new Map(), agent.modeToken('snip')),
    /请先使用当前档案对应的账号登录选课系统/,
  );
  assert.equal(catalogEvals, 0, '开关关闭时异号不发快速目录请求');
  assert.ok(codeReads > 0, '开关关闭时快速查询确实核对了学号');

  store.state.settings.disableIdentityWarning = true;
  codeReads = 0;
  catalogEvals = 0;
  const enforced = await agent.readForCurrentProfile(async () => ({ ok: true }));
  assert.equal(enforced.ok, false, '默认 enforce 的学分等共用读取在开关开启后仍严格拒绝异号');
  assert.match(enforced.error, /当前档案对应的账号/);
  assert.ok(codeReads > 0);
  codeReads = 0;

  task.status = 'checking';
  const fast = await agent.checkSnipFull(task, new Map(), agent.modeToken('snip'));
  assert.equal(fast, null);
  assert.equal(codeReads, 0, '开关开启时快速查询不读登录学号');
  assert.equal(catalogEvals, 0, '开关开启时不发 enforce 快速查询');

  task.status = 'queued';
  let searchCalls = 0;
  agent.isSelectionApp = async () => true;
  agent.refreshSnipCourseData = async () => { throw new Error('不应重刷选课数据'); };
  agent.searchCourse = async () => {
    searchCalls += 1;
    return {
      matches: [{
        teachingClassId: task.teachingClassId, courseNumber: task.courseNumber, courseName: task.courseName,
        choiceVisible: true, capacityText: '1/50', isFull: false, disabled: false, isConflict: false, alreadySelected: false,
      }],
      totalRows: 1, pagesScanned: 1, durationMs: 1,
    };
  };
  await agent.checkSnipCourse(task, new Map());
  assert.equal(searchCalls, 1, '开关开启时进入既有 searchCourse 回退');
  assert.equal(task.status, 'dry-run-ok', task.lastResult?.message);
  assert.equal(codeReads, 0, '整个蹲课检查过程未读登录学号');
});

test('课表读取开关关闭且读不到登录学号时前后拒绝并保留原快照，start 仍放行', async () => {
  const { agent, store } = setupAgent([], { dryRun: true, disableIdentityWarning: false });
  store.profile = { accountId: '2024101762', profileId: 'p1' };
  store.state.profile = { accountId: '2024101762' };
  store.activeProfileId = 'p1';
  store.state.timetableSelectedCourses = [
    { batchCode: 'B1', courseNumber: 'OLD', courseName: '原有课', teachingClassId: 'OLD-1', term: '2026-2027-2', credit: 2 },
  ];
  store.state.timetableAccountId = '2024101762';
  const originalSnapshot = JSON.parse(JSON.stringify(store.state.timetableSelectedCourses));
  agent.context = { pages: () => [] };
  agent.running = true;

  let sessionCode = '';
  let evalCount = 0;
  let failEval = false;
  const fakeFrame = {
    evaluate: async () => {
      evalCount += 1;
      if (failEval) throw new Error('evaluate failed');
      return sessionCode;
    },
  };
  agent.catalogFrame = async () => ({ frame: fakeFrame });

  assert.deepEqual(await agent.identityGate('start', fakeFrame), { ok: true }, 'start 阶段空学号仍放行');

  const beforeSaves = store.saves;
  const preResult = await agent.readSelectionTimetable();
  assert.equal(preResult.ok, false);
  assert.match(preResult.error, /无法从选课页面确认登录学号/);
  assert.deepEqual(store.state.timetableSelectedCourses, originalSnapshot, '读前学号为空时原快照内容不变');
  assert.equal(store.state.timetableAccountId, '2024101762', '不把未知课表记到档案学号名下');
  assert.equal(store.saves, beforeSaves, '失败路径未写盘');
  assert.equal(agent.readingTimetable, false, 'readingTimetable 已复位');

  let readCalls = 0;
  const preDirect = await agent.readTimetableForCurrentProfile(async () => { readCalls += 1; return { ok: true }; });
  assert.equal(preDirect.ok, false);
  assert.equal(readCalls, 0, '读前即拒绝，未执行页面解析回调');

  failEval = true;
  sessionCode = '2024101762';
  const failEvalResult = await agent.readTimetableForCurrentProfile(async () => { readCalls += 1; return { ok: true }; });
  failEval = false;
  assert.equal(failEvalResult.ok, false, 'evaluate 异常读不到学号同样拒绝');
  assert.match(failEvalResult.error, /登录学号/);
  assert.equal(readCalls, 0);

  sessionCode = '2024101762';
  const postEmpty = await agent.readTimetableForCurrentProfile(async () => {
    readCalls += 1;
    sessionCode = '';
    return { ok: true, rows: [{ courseNumber: 'NEW' }] };
  });
  assert.equal(postEmpty.ok, false, '读取后登录学号变空也必须拒绝');
  assert.match(postEmpty.error, /登录学号/);
  assert.equal(readCalls, 1, '读前学号正常时执行了一次读取，读后为空被拦截');
  assert.deepEqual(store.state.timetableSelectedCourses, originalSnapshot, '读后拒绝未改快照');

  store.state.settings.disableIdentityWarning = true;
  sessionCode = '';
  const evalBeforeOn = evalCount;
  const switchOn = await agent.readTimetableForCurrentProfile(async () => { readCalls += 1; return { ok: true, value: 42 }; });
  assert.equal(switchOn.ok, true);
  assert.equal(switchOn.value, 42);
  assert.equal(evalCount, evalBeforeOn, '开关开启时完全不读学号');

  store.state.settings.disableIdentityWarning = false;
  sessionCode = '2024101762';
  const evalBeforeMatched = evalCount;
  const matched = await agent.readTimetableForCurrentProfile(async () => ({ ok: true, rows: ['M'] }));
  assert.equal(matched.ok, true, '开关关闭且学号一致时正常读取');
  assert.equal(evalCount - evalBeforeMatched, 2, '课表读取前后各核验一次登录学号');

  sessionCode = '2024999999';
  const mismatched = await agent.readTimetableForCurrentProfile(async () => ({ ok: true }));
  assert.equal(mismatched.ok, false);
  assert.equal(mismatched.code, 'IDENTITY_MISMATCH', '可读到的异号仍走 IDENTITY_MISMATCH 弹窗确认');
});

test('延迟核验命中替换目标：原课已退 originalWithdrawn 时完成并计学分，原课未退仍转人工', async () => {
  const makeReplacementTask = (id, originalWithdrawn) => makeGrabTask(id, {
    mode: 'snip', courseNumber: 'C-NEW', courseName: '虚构新课', teachingClassId: 'TC-' + id, testTeachingClassId: '',
    term: '2026-2027-2', batchCode: 'B1', credit: 3, status: 'pending-verification',
    pendingVerification: { reason: '结果延迟', term: '2026-2027-2', batchCode: 'B1', teachingClassId: 'TC-' + id, testTeachingClassId: '' },
    replacement: {
      group: 'g-' + id, rank: 1, originalWithdrawn,
      original: {
        courseNumber: 'C-OLD', courseName: '虚构原课', teachingClassId: 'TC-OLD-' + id, testTeachingClassId: '',
        term: '2026-2027-2', batchCode: 'B1', isMajor: '1', credit: 3, teachingPlace: '1-16周 星期五 第1-2节',
      },
    },
  });
  const doneTask = makeReplacementTask('WD-YES', true);
  const notWithdrawnTask = makeReplacementTask('WD-NO', false);
  const unconfirmedTask = makeReplacementTask('WD-UNKNOWN', 'false');
  const { agent, store } = setupAgent([doneTask, notWithdrawnTask, unconfirmedTask], {
    dryRun: false, autoConfirm: true, creditTerm: '2026-2027-2', termCreditLimit: 25, termCredits: 17,
  });
  agent.sessionIdentityMatchesProfile = async () => true;
  agent.beep = () => {};
  agent.notify = () => {};
  agent.verifyCourseResult = async stored => ({
    verified: true,
    row: {
      batchCode: 'B1', teachingClassId: stored.teachingClassId, testTeachingClassId: '',
      courseNumber: stored.courseNumber, courseName: stored.courseName, credit: 3, teacher: '虚构教师', term: '2026-2027-2',
    },
  });

  await agent.recheckPendingCourse(doneTask, store.state);
  assert.equal(store.state.courses.includes(doneTask), false, '原课已退的目标班核验后完成并移出活动表');
  assert.equal(store.state.completed.some(item => item.id === doneTask.id), true, '生成完成记录');
  assert.equal(store.state.settings.termCredits, 20, '原课退后 17 加回新课 3 学分为 20，不再停在 17');

  await agent.recheckPendingCourse(notWithdrawnTask, store.state);
  assert.equal(store.state.courses.includes(notWithdrawnTask), true, '原课未退时任务保留在活动表');
  assert.equal(notWithdrawnTask.status, 'manual', '原课未退仍转人工处理');
  assert.equal(notWithdrawnTask.replacement.review, true, '标记替换组待人工复核');
  await agent.recheckPendingCourse(unconfirmedTask, store.state);
  assert.equal(unconfirmedTask.status, 'manual', '字符串标记不能作为退选成功的证据');
  assert.equal(store.state.settings.termCredits, 20, '未退原课分支不虚增学分');
  assert.equal(store.state.completed.length, 1, '未退原课不产生完成记录');
});

test('手动替换组低顺位班先选中并更新原课后补齐 securedRank 可转替换准备，仍保留 H2 确认', async () => {
  const original = { term: '2026-2027-2', batchCode: 'B1', courseNumber: 'C-SEC', courseName: '同课换班课',
    teachingClassId: 'TC-ORIG', testTeachingClassId: '', credit: 2, isMajor: '1',
    teacher: '教师原', teachingPlace: '1-16周 星期三 第5-6节 教室原' };
  const a0 = grabChoice('A0', '一', {
    mode: 'snip', courseNumber: 'C-SEC', courseName: '同课换班课', teachingClassId: 'TC-A0', batchCode: 'B1',
    term: '2026-2027-2', credit: 2, isMajor: '1', teachingPlace: '1-16周 星期一 第1-2节 教室A',
    replacement: { group: 'grp-manual', rank: 1, original: { ...original }, accountId: 'TEST-ACCOUNT' },
  });
  const a1 = grabChoice('A1', '二', {
    mode: 'snip', courseNumber: 'C-SEC', courseName: '同课换班课', teachingClassId: 'TC-A1', batchCode: 'B1',
    term: '2026-2027-2', credit: 2, isMajor: '1', teachingPlace: '1-16周 星期二 第3-4节 教室B',
    replacement: { group: 'grp-manual', rank: 2, original: { ...original }, accountId: 'TEST-ACCOUNT' },
  });
  const { agent } = setupAgent([a0, a1], { dryRun: false, creditTerm: '2026-2027-2', termCredits: 4, termCreditLimit: 22 });
  agent.running = true;
  agent.runningModes.add('snip');
  agent.beep = agent.notify = () => {};
  const rowA1 = { term: '2026-2027-2', batchCode: 'B1', courseNumber: 'C-SEC', courseName: '同课换班课',
    teachingClassId: 'TC-A1', testTeachingClassId: '', credit: 2, isMajor: '1', teachingPlace: a1.teachingPlace };
  assert.equal(agent.completeCourse(a1, rowA1, true, rowA1, true), true);
  assert.equal(a0.securedWatch, true, '高顺位 A0 先进入只读观察');
  assert.equal(a0.replacement.original.teachingClassId, 'TC-A1', '原课已更新为本次选中的 A1');
  assert.ok(a0.replacement.securedRank != null, '计划内已选顺位 securedRank 已初始化');
  assert.equal(a0.replacement.securedRank, 1);

  agent.checkSnipFull = async () => null;
  agent.searchCourse = async () => ({ matches: [{
    teachingClassId: a0.teachingClassId, courseNumber: a0.courseNumber, courseName: a0.courseName,
    choiceVisible: true, capacityText: '49/50', fullFlag: '0', isFull: false,
  }], totalRows: 1, pagesScanned: 1, durationMs: 1 });
  let drops = 0;
  let submits = 0;
  agent.deleteOriginalByApi = async () => { drops += 1; return { ok: true }; };
  agent.attemptEnrollment = async () => { submits += 1; return { kind: 'accepted-confirmed' }; };
  await agent.checkSnipCourse(a0);
  assert.equal(a0.securedWatch, undefined, 'A0 有余量时退出只读观察转入替换准备');
  assert.match(a0.lastResult.message, /已转替换蹲课/);
  assert.equal(drops, 0, '未经过 H2 单次风险确认不得自动退原课');
  assert.equal(submits, 0, '转换本身不直接提交新课');
});
