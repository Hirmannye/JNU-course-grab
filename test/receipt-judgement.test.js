'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { CourseAgent } = require('../src/course-agent');
const EnrollApi = require('../src/enroll-api');

function makeClock(start = Date.UTC(2026, 11, 24, 4, 0, 0)) { // 2026-12-24 12:00 北京时间
  let t = start;
  return { now: () => t, set: v => { t = v; }, sleep: async ms => { t += Math.max(0, ms); } };
}

function makeStore(courses = [], settings = {}, completed = []) {
  const state = {
    settings: {
      portal: 'standard', snipMinSeconds: 20, snipMaxSeconds: 30, grabActionGapMs: 0,
      autoConfirm: true, autoPickExperiment: false, dryRun: false,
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
    save() {},
    snapshot() { return JSON.parse(JSON.stringify(this.state)); },
  };
}

function makeGrabTask(id, extra = {}) {
  return {
    id,
    courseNumber: 'SIM-' + id,
    courseName: '虚构课程' + id,
    teachingClassId: 'TC-' + id,
    testTeachingClassId: '',
    mode: 'grab',
    batchCode: 'B-SIM',
    term: '2026-2027-2',
    credit: 2,
    submitType: 'TJKC',
    queryType: 'TJKC',
    teachingClassType: 'TJKC',
    startAt: new Date(Date.UTC(2026, 11, 24, 3, 59, 0)).toISOString(),
    status: 'queued',
    nextCheckAt: 0,
    attempts: 0,
    lastResult: null,
    lastError: null,
    ...extra,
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
  agent.page = {
    isClosed: () => false,
    url: () => 'https://jwxk.jnu.edu.cn/mock',
    evaluate: async () => 'TEST-ACCOUNT',
  };
  agent.selectionGeneration = 1;
  agent.verifyTimeoutMs = 1000;
  agent.verifyPollMs = 200;
  agent.running = true;
  agent.runningModes.add('grab');
  agent.beep = agent.notify = () => {};
  return { agent, store, clock, events };
}

function stubReceiptPage(agent, replies) {
  const calls = { submit: 0, status: 0 };
  agent.page = {
    isClosed: () => false,
    url: () => 'https://jwxk.jnu.edu.cn/mock',
    async evaluate(fn, arg) {
      if (fn === EnrollApi.submitVolunteerInPage) { calls.submit += 1; return typeof replies.submit === 'function' ? replies.submit(arg) : replies.submit; }
      if (fn === EnrollApi.readStudentStatusInPage) { calls.status += 1; return typeof replies.status === 'function' ? replies.status(calls.status) : replies.status; }
      const src = typeof fn === 'function' ? fn.toString() : '';
      if (src.includes('studentInfo')) return 'TEST-ACCOUNT';
      return replies.other || {};
    },
  };
  return calls;
}

function captureReceipts(agent) {
  const rows = [];
  agent.traceGrab = (_, event, details = {}) => {
    if (event === 'response' || event === 'status' || event === 'capacity-rejected') {
      rows.push({ event, kind: details.kind, code: details.code });
    }
  };
  return rows;
}

test('实站回执五类：超过课容量归 full，未处理完归 processing，开放时间/成功保持原判定', async () => {
  for (const [message, expected] of [
    ['该课程超过课容量', 'full'],
    ['上次提交的选课还没有处理完，请稍后', 'processing'],
    ['当前时间不在选课开放时间范围内', 'not_open'],
  ]) {
    const task = makeGrabTask('A');
    const { agent } = setupAgent([task]);
    const receipts = captureReceipts(agent);
    const calls = stubReceiptPage(agent, { submit: { stage: 'submit', code: '2', message } });
    const result = await agent.attemptStandardFastEnrollment(task, { result: { hasTest: false } });
    assert.equal(result.kind, expected, message);
    assert.equal(result.success, false, message + ' 不得当成功');
    assert.equal(result.accepted, false, message + ' 未受理');
    assert.equal(result.code, '2', message);
    assert.equal(calls.submit, 1, message);
    assert.equal(calls.status, 0, message + ' 未受理不查询队列');
    assert.equal(receipts.find(row => row.event === 'response')?.kind, expected, message + ' 回执分类');
  }
});

test('提交成功 code=1 后状态 query... 归 processing，精确核验前不得当成功', async () => {
  const task = makeGrabTask('B');
  const { agent } = setupAgent([task]);
  const receipts = captureReceipts(agent);
  agent.verifyTimeoutMs = 0;
  agent.queryExactSelection = async () => ({ res: { ok: true, rows: [] }, row: null, complete: true });
  const calls = stubReceiptPage(agent, {
    submit: { stage: 'submit', code: '1', message: '添加选课成功' },
    status: { ok: true, code: '0', message: 'query...' },
  });
  const result = await agent.attemptStandardFastEnrollment(task, { result: { hasTest: false } });
  assert.equal(result.success, false);
  assert.equal(result.accepted, true);
  assert.equal(result.kind, 'accepted');
  assert.equal(calls.submit, 1);
  assert.equal(calls.status, 1);
  const statusReceipt = receipts.find(row => row.event === 'status');
  assert.equal(statusReceipt?.kind, 'processing');
  assert.equal(statusReceipt?.code, '0');
  assert.equal(receipts.find(row => row.event === 'response')?.kind, 'accepted');
  assert.deepEqual(agent.store.state.completed, []);
});

test('状态已完成但仍未精确命中时保持待核验，不降格为成功', async () => {
  const task = makeGrabTask('C');
  const { agent } = setupAgent([task]);
  const receipts = captureReceipts(agent);
  agent.verifyTimeoutMs = 0;
  agent.queryExactSelection = async () => ({ res: { ok: true, rows: [] }, row: null, complete: true });
  stubReceiptPage(agent, {
    submit: { stage: 'submit', code: '1', message: '添加选课成功' },
    status: { ok: true, code: '1', message: '处理完成' },
  });
  const result = await agent.attemptStandardFastEnrollment(task, { result: { hasTest: false } });
  assert.equal(result.kind, 'accepted');
  assert.equal(result.queueFinished, true);
  assert.equal(result.success, false);
  assert.equal(receipts.find(row => row.event === 'status')?.kind, 'finished');
});

test('超过课容量放行备选顺位；系统队列已满等非容量文案不误切', async () => {
  const primary = makeGrabTask('P', { fallbackIds: ['P1'] });
  const alternative = makeGrabTask('P1', { fallbackFor: 'P', fallbackRank: 1 });
  const { agent, store } = setupAgent([primary, alternative]);
  captureReceipts(agent);
  stubReceiptPage(agent, { submit: { stage: 'submit', code: '2', message: '该课程超过课容量' } });
  const attempt = await agent.attemptStandardFastEnrollment(primary, { result: { hasTest: false } });
  assert.equal(attempt.kind, 'full');
  await agent.handlePostSubmitAttempt(primary, attempt, null, store.state, agent.runSeq);
  assert.equal(primary.capacityRejected, true);
  assert.equal(primary.status, 'manual');
  assert.match(primary.lastResult.message, /按顺位评估备选/);
  assert.equal(alternative.capacityRejected, undefined);

  const other = makeGrabTask('Q', { fallbackIds: ['Q1'] });
  const otherAlt = makeGrabTask('Q1', { fallbackFor: 'Q', fallbackRank: 1 });
  const second = setupAgent([other, otherAlt]);
  captureReceipts(second.agent);
  await second.agent.handlePostSubmitAttempt(other,
    { success: false, accepted: false, code: '-1', kind: 'full', message: '系统队列已满', evidence: [] },
    null, second.store.state, second.agent.runSeq);
  assert.equal(other.capacityRejected, undefined, '非容量文案不得按满员切换备选');
  assert.equal(other.status, 'full');
});

test('上次提交未处理完：未受理不成功、保留尝试数与学分预留、退避并在重试前只读核验', async () => {
  const task = makeGrabTask('R', { attempts: 8, endTime: '2026-12-24 13:00:00', creditPending: true });
  const { agent, store, clock } = setupAgent([task], { creditTerm: '2026-2027-2', termCredits: 0, termCreditLimit: 5 });
  const receipts = captureReceipts(agent);
  stubReceiptPage(agent, { submit: { stage: 'submit', code: '2', message: '上次提交的选课还没有处理完，请稍后' } });
  const attempt = await agent.attemptStandardFastEnrollment(task, { result: { hasTest: false } });
  assert.equal(attempt.kind, 'processing');
  assert.equal(attempt.accepted, false);
  assert.equal(attempt.success, false);
  await agent.handlePostSubmitAttempt(task, attempt, null, store.state, agent.runSeq);
  assert.equal(task.status, 'retry-wait');
  assert.equal(task.verifyBeforeRetry, true);
  assert.equal(task.pendingVerification, undefined, '未处理完不是已受理待核验，不能死等');
  assert.equal(task.attempts, 8, '不清空尝试数');
  assert.equal(task.creditPending, true, '上次提交可能落库，学分预留不能提前释放');
  assert.equal(task.businessWindowRetry, true, '批次窗口内继续有界等待');
  assert.equal(receipts.find(row => row.event === 'response')?.kind, 'processing');
  assert.ok(task.nextCheckAt > clock.now(), '必须退避等待');
  assert.equal(task.lastResult.diagnostic.code, 'site_rejected');
  assert.deepEqual(store.state.completed, []);

  // 下次执行：先只读精确核验；命中即完成，不能再提交一次。
  let submitCalls = 0;
  let verifyCalls = 0;
  agent.fallbackReady = () => true;
  agent.checkFallbackSchedule = () => true;
  agent.checkCreditBudget = () => true;
  agent.throttle = async () => {};
  agent.preflightCourseExecution = async () => ({ ok: true, stateRef: store.state });
  agent.attemptPreheatedEnrollment = async () => { submitCalls += 1; return { success: true, kind: 'accepted-confirmed', exactSelected: true }; };
  agent.verifyCourseResult = async () => {
    verifyCalls += 1;
    return { verified: true, row: { term: task.term, batchCode: task.batchCode, courseNumber: task.courseNumber, teachingClassId: task.teachingClassId, testTeachingClassId: '', courseName: task.courseName, credit: 2, teacher: '虚构教师' } };
  };
  task.nextCheckAt = 0;
  await agent.checkGrabCourse(task);
  assert.equal(verifyCalls, 1, '重试前必须先做只读精确核验');
  assert.equal(submitCalls, 0, '核验命中后不得重复提交');
  assert.equal(store.state.courses.length, 0);
  assert.equal(store.state.completed.length, 1);
  assert.equal(store.state.completed[0].status, 'selected');
});

test('队列状态回包语义：code=0 查询中、1 已完成、-1 失败', async () => {
  const saved = { fetch: global.fetch, sessionStorage: global.sessionStorage, location: global.location };
  const store = { studentInfo: JSON.stringify({ code: '00112233' }), token: 'fake-test-token' };
  global.sessionStorage = { getItem: key => Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null };
  global.location = { origin: 'https://jwxk.example.test' };
  try {
    for (const [code, expected] of [['0', 'pending'], ['1', 'finished'], ['-1', 'failed'], ['9', 'unknown']]) {
      global.fetch = async () => ({ type: 'basic', status: 200, ok: true, text: async () => JSON.stringify({ code, msg: code === '0' ? 'query...' : '虚构回执' }) });
      const result = await EnrollApi.readStudentStatusInPage({});
      assert.equal(result.ok, true);
      assert.equal(result.code, code);
      assert.equal(result.queueState, expected);
    }
  } finally {
    global.fetch = saved.fetch;
    if (saved.sessionStorage === undefined) delete global.sessionStorage; else global.sessionStorage = saved.sessionStorage;
    if (saved.location === undefined) delete global.location; else global.location = saved.location;
  }
});
