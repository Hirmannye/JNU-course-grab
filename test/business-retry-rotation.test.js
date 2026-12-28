'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-bug0304-'));
process.env.JNU_RUNTIME_DIR = runtimeDir;

const CourseRules = require('../public/lib/course-rules');
const { Store } = require('../src/store');
const { CourseAgent } = require('../src/course-agent');
const { startServer } = require('../src/server');

test.after(() => {
  try { fs.rmSync(runtimeDir, { recursive: true, force: true }); } catch (_) {}
});

function makeClock() {
  let t = Date.UTC(2026, 11, 25, 2, 0, 0); // 北京时间 10:00
  return { now: () => t, set: v => { t = v; }, sleep: async ms => { t += Math.max(0, ms); } };
}

function makeEnv({ courses = [], settings = {}, profileAccount = 'ACC-DEMO' } = {}) {
  const clock = makeClock();
  const state = {
    settings: {
      portal: 'standard', dryRun: false, autoConfirm: true, rushActionGapMs: 0,
      maxAttempts: 8, baseBackoffMs: 1000, maxBackoffMs: 15_000, batchDeadlineAt: null,
      ...settings,
    },
    courses,
    completed: [],
    profile: { accountId: profileAccount },
  };
  const store = {
    state, profile: { accountId: profileAccount }, activeProfileId: '00000000-0000-4000-8000-000000000001',
    save() {}, snapshot() { return JSON.parse(JSON.stringify(this.state)); },
  };
  const agent = new CourseAgent({ store, profileDir: runtimeDir, emit: () => {}, sleepFn: clock.sleep, nowFn: clock.now });
  agent.running = true;
  agent.page = { isClosed: () => false, url: () => 'https://jwxk.jnu.edu.cn/mock', evaluate: async () => profileAccount };
  const toBeijingText = ms => new Date(ms + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 19);
  agent.readCatalogContext = async () => ({
    ok: true,
    context: {
      campus: '2', serverTime: toBeijingText(clock.now()),
      batches: store.state.courses.filter(c => c && c.batchCode).map(t => ({
        code: t.batchCode, name: '虚拟批次', campus: t.campus || '2', isMajor: t.isMajor || '1',
        beginTime: t.beginTime || '', endTime: t.endTime || toBeijingText(clock.now() + 3600_000),
      })),
    },
  });
  return { agent, store, clock };
}

function makeTask(id, extra = {}) {
  return {
    id, courseNumber: 'C60001', courseName: '虚构业务课', teachingClassId: 'TC-6001', testTeachingClassId: '',
    batchCode: 'B-1', mode: 'rush', submitType: 'XGXK', queryType: 'XGXK', teachingClassType: 'XGXK',
    startAt: new Date(Date.UTC(2026, 11, 25, 1, 59, 0)).toISOString(), status: 'queued', nextCheckAt: 0, attempts: 0,
    ...extra,
  };
}

test('BUG-03 已满按目标退避，开抢前三分钟短间隔，之后延长，到截止自动停止', async () => {
  const endIso = new Date(Date.UTC(2026, 11, 25, 2, 5, 0)).toISOString();
  const course = makeTask('full-window', { endTime: endIso });
  const { agent, store, clock } = makeEnv({ courses: [course] });
  agent.notify = agent.beep = () => {};
  agent.completeCourse = () => {};
  let submits = 0;
  agent.attemptPreheatedEnrollment = async () => { submits += 1; return { success: false, kind: 'full', message: '教学班人数已满' }; };

  const intervals = [];
  for (let round = 1; round <= 25; round++) {
    const before = clock.now();
    await agent.checkCourse(course);
    assert.equal(course.status, 'full', `第 ${round} 次后仍应在窗口内保持 full，而非 max-attempts`);
    intervals.push(course.nextCheckAt - before);
    assert.match(course.lastResult.message, /退避/);
    clock.set(course.nextCheckAt);
  }
  assert.equal(submits, 25, '超过默认 8 次仍可继续到窗口结束');
  assert.deepEqual(intervals.slice(0, 3), [1000, 2000, 3000]);
  assert.ok(intervals.slice(3).every(ms => ms === 3000));
  clock.set(Date.parse(course.startAt) + 180_000);
  await agent.checkCourse(course);
  assert.equal(course.nextCheckAt - clock.now(), 10_000);
  assert.ok(store.state.courses.length === 1 && !course.pendingVerification);

  // 截止点之后不再提交
  clock.set(Date.parse(endIso) + 1_000);
  await agent.checkCourse(course);
  assert.equal(course.status, 'deadline');
  assert.equal(submits, 26);
});

test('批次开放前等待，学校指定等待只约束被暂拒的目标，其他首发按配置间隔执行', async () => {
  const first = makeTask('first', { beginTime: '2026-12-25 10:01:00', endTime: '2026-12-25 11:00:00' });
  const second = makeTask('second', { courseNumber: 'C60002', teachingClassId: 'TC-6002', batchCode: 'B-2' });
  const { agent, clock } = makeEnv({ courses: [first, second], settings: { rushActionGapMs: 300 } });
  const calls = [];
  agent.attemptPreheatedEnrollment = async task => {
    calls.push([task.id, clock.now()]);
    return { success: false, kind: 'not_open', retryAfterMs: 12_000, message: '尚未开放' };
  };
  const opening = clock.now() + 60_000;
  await agent.checkCourse(first);
  assert.equal(first.nextCheckAt, opening);
  assert.equal(first.attempts, 0);
  clock.set(opening);
  await agent.checkCourse(first);
  assert.equal(first.nextCheckAt, opening + 12_000);
  await agent.checkCourse(second);
  assert.deepEqual(calls, [['first', opening], ['second', opening + 300]]);
});

test('BUG-03 无截止日期保持默认上限，用户显式上限（任务级/设置级）始终优先', async () => {
  const noDeadline = makeTask('no-deadline');
  const env1 = makeEnv({ courses: [noDeadline] });
  env1.agent.notify = env1.agent.beep = () => {};
  let s1 = 0;
  env1.agent.attemptPreheatedEnrollment = async () => { s1 += 1; return { success: false, kind: 'full', message: '已满' }; };
  for (let i = 0; i < 10; i++) {
    env1.clock.set(Math.max(env1.clock.now(), noDeadline.nextCheckAt || 0));
    await env1.agent.checkCourse(noDeadline);
  }
  assert.equal(s1, 8, '无截止日期时默认上限 8 次必须保留');
  assert.equal(noDeadline.status, 'max-attempts');

  const explicitTask = makeTask('task-explicit', { maxAttempts: 3, batchEndAt: '2026-12-25 12:10' });
  const env2 = makeEnv({ courses: [explicitTask] });
  env2.agent.notify = env2.agent.beep = () => {};
  let s2 = 0;
  env2.agent.attemptPreheatedEnrollment = async () => { s2 += 1; return { success: false, kind: 'full', message: '已满' }; };
  for (let i = 0; i < 5; i++) {
    env2.clock.set(Math.max(env2.clock.now(), explicitTask.nextCheckAt || 0));
    await env2.agent.checkCourse(explicitTask);
  }
  assert.equal(s2, 3, '任务显式 maxAttempts=3 即使有截止窗口也只提交 3 次');
  assert.equal(explicitTask.status, 'max-attempts');

  const explicitSetting = makeTask('setting-explicit', { batchEndAt: '2026-12-25 12:10' });
  const env3 = makeEnv({ courses: [explicitSetting], settings: { maxAttempts: 4, maxAttemptsExplicit: true } });
  env3.agent.notify = env3.agent.beep = () => {};
  let s3 = 0;
  env3.agent.attemptPreheatedEnrollment = async () => { s3 += 1; return { success: false, kind: 'not_open', code: '0', message: '当前不在选课开放时间范围内' }; };
  for (let i = 0; i < 6; i++) {
    env3.clock.set(Math.max(env3.clock.now(), explicitSetting.nextCheckAt || 0));
    await env3.agent.checkCourse(explicitSetting);
  }
  assert.equal(s3, 4, '设置显式 maxAttempts=4 覆盖默认窗口策略');
  assert.equal(explicitSetting.status, 'max-attempts');
});

test('BUG-03 maxAttemptsExplicit 经 HTTP 设置保存并跨 Store 重启持久化，默认 8 值也可显式固定', async () => {
  const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-maxatt-store-'));
  try {
    const st1 = new Store(path.join(localDir, 'state.json'));
    st1.state.settings.maxAttempts = 8;
    st1.save();
    const st2 = new Store(path.join(localDir, 'state.json'));
    assert.equal(st2.state.settings.maxAttemptsExplicit, false, '默认 8 且无显式标记时不误判为显式上限');

    const service = await startServer(0);
    try {
      const res = await fetch(`http://127.0.0.1:${service.port}/api/settings`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', Connection: 'close' },
        body: JSON.stringify({ portal: 'standard', watchMinSeconds: 20, watchMaxSeconds: 30, rushActionGapMs: 0, dryRun: true, maxAttempts: 8 }),
      });
      assert.equal(res.status, 200, JSON.stringify(await res.text()));
      assert.equal(service.store.state.settings.maxAttemptsExplicit, true);
      assert.equal(CourseRules.explicitMaxAttempts({}, service.store.state.settings, 8), 8);

      const diskStore = new Store(path.join(process.env.JNU_RUNTIME_DIR, 'state.json'));
      assert.equal(diskStore.state.settings.maxAttemptsExplicit, true, '显式设置 8 后落盘重载仍为显式');
    } finally {
      await service.shutdown();
    }
  } finally {
    fs.rmSync(localDir, { recursive: true, force: true });
  }
});

test('BUG-03 429 限流仍走 retryAfterMs 与指数退避并受默认次数上限，受理/超时/身份保护不进入窗口放开', async () => {
  const course = makeTask('rate-limit-keep', { batchEndAt: '2026-12-25 12:10' });
  const { agent, clock } = makeEnv({ courses: [course] });
  agent.notify = agent.beep = () => {};
  const waits = [];
  agent.attemptPreheatedEnrollment = async () => ({ success: false, kind: 'rate_limit', code: '429', retryAfterMs: 2000, message: '请求过于频繁' });
  for (let round = 1; round <= 9; round++) {
    const before = clock.now();
    await agent.checkCourse(course);
    if (course.status === 'max-attempts') break;
    waits.push(course.nextCheckAt - before);
    clock.set(course.nextCheckAt);
  }
  assert.equal(course.status, 'max-attempts', '429 限流仍受默认次数上限保护');
  assert.ok(waits[0] >= 2000, '首轮退避尊重 retryAfterMs=2000');
  assert.ok(waits.some((w, i) => i > 0 && w > waits[i - 1]) || waits.every(w => w >= 2000), '限流保持指数退避而非固定正常间隔');
  assert.ok(waits.some(w => w > 2000), `后续轮次应按指数退避增长：${waits.join(',')}`);

  assert.equal(agent.shouldRetryBusinessInWindow(course, 'ambiguous', { code: 'TIMEOUT', uncertain: true }), false);
  assert.equal(agent.shouldRetryBusinessInWindow(course, 'temporary', { code: 'TIMEOUT', message: '宽限内未命中' }), false);
  assert.equal(agent.shouldRetryBusinessInWindow(course, 'temporary', { code: '0', message: '请求超时，请稍后重试' }), false);
  assert.equal(agent.shouldRetryBusinessInWindow(course, 'auth', { code: '302' }), false);

  // code=1 受理未确认绝不因窗口放开而重发（用全新未终态任务）
  const acceptedTask = makeTask('accepted-keep', { batchEndAt: '2026-12-25 12:10' });
  const envOk = makeEnv({ courses: [acceptedTask] });
  envOk.agent.notify = envOk.agent.beep = () => {};
  let acceptedCalls = 0;
  envOk.agent.attemptPreheatedEnrollment = async () => { acceptedCalls += 1; return { success: false, accepted: true, code: '1', kind: 'accepted', message: '学校已受理' }; };
  envOk.agent.verifyTimeoutMs = 0;
  envOk.agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [] });
  await envOk.agent.checkCourse(acceptedTask);
  assert.equal(acceptedTask.status, 'pending-verification');
  envOk.clock.set(acceptedTask.nextCheckAt + 1);
  await envOk.agent.checkCourse(acceptedTask);
  assert.equal(acceptedCalls, 1);
});

test('BUG-04 确认教学班类型不匹配只在常用课型内轮换、每类一次，并锁定正确课型持久化', async () => {
  const common = new Set(['QXKC', 'XGXK', 'FANKC', 'TJKC']);
  const course = makeTask('rotate-ok', { submitType: 'FANKC', queryType: 'FANKC', teachingClassType: 'FANKC' });
  const submittedTypes = [];
  const { agent } = makeEnv({ courses: [course] });
  agent.noResponseGraceMs = 0;
  agent.verifyTimeoutMs = 0;
  agent.page = {
    isClosed: () => false,
    async evaluate(fn, arg) {
      const src = fn.toString();
      if (src.includes('volunteer.do')) {
        submittedTypes.push(arg.teachingClassType);
        if (arg.teachingClassType === 'XGXK') return { stage: 'submit', code: '1', message: '选课请求已提交' };
        return { stage: 'submit', code: '0', message: '选择的课程类型与教学班类型不匹配' };
      }
      if (src.includes('studentstatus.do')) return { ok: true, code: '1', message: '处理完成' };
      if (src.includes('studentInfo')) return 'ACC-DEMO';
      return { ok: true, code: '1' };
    },
  };
  agent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [{ teachingClassId: course.teachingClassId, testTeachingClassId: '', batchCode: 'B-1' }] });

  let last = await agent.attemptStandardFastEnrollment(course, { result: {} });
  let guard = 0;
  while (!last.success && last.kind === 'temporary' && /已换课型/.test(last.message) && guard++ < 10) {
    last = await agent.attemptStandardFastEnrollment(course, { result: {} });
  }
  assert.equal(last.success, true, `应在常用课型内找到正确课型：${JSON.stringify(last)}`);
  assert.equal(course.submitType, 'XGXK');
  assert.equal(course.teachingClassType, 'XGXK');
  assert.ok(submittedTypes.every(t => common.has(t)), `只允许常用课型轮换：${submittedTypes.join(',')}`);
  assert.equal(new Set(submittedTypes).size, submittedTypes.length, `成功前每个候选课型只提交一次：${submittedTypes.join(',')}`);
  assert.ok(Array.isArray(course.triedTypes) && course.triedTypes.length >= submittedTypes.length);

  // 持久化往返后锁定课型不丢失
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-rotate-store-'));
  try {
    const store = new Store(path.join(storeDir, 'state.json'));
    store.state.courses = [course];
    store.save();
    const reloaded = new Store(path.join(storeDir, 'state.json'));
    const loaded = reloaded.state.courses.find(c => c.id === course.id);
    assert.equal(loaded.submitType, 'XGXK');
    assert.deepEqual(loaded.triedTypes, course.triedTypes);
  } finally {
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});

test('BUG-04 实验班类型不匹配与普通拒绝不轮换；全部常用课型耗尽后转 manual 不重置循环', async () => {
  const labCourse = makeTask('rotate-lab', { hasTest: true, testTeachingClassId: 'LAB-1' });
  const { agent: labAgent } = makeEnv({ courses: [labCourse] });
  let labSubmits = 0;
  labAgent.page = {
    isClosed: () => false,
    async evaluate(fn) {
      if (fn.toString().includes('volunteer.do')) { labSubmits += 1; return { stage: 'submit', code: '0', message: '实验班类型不匹配，请重新选择' }; }
      if (fn.toString().includes('studentInfo')) return 'ACC-DEMO';
      return {};
    },
  };
  labAgent.verifyTimeoutMs = 0;
  labAgent.courseResultProvider = async () => ({ ok: true, complete: true, rows: [] });
  await labAgent.checkCourse(labCourse);
  assert.equal(labSubmits, 1);
  assert.equal(labCourse.status, 'manual', '实验班类型不匹配必须转人工');
  assert.equal(labCourse.submitType, 'XGXK', '实验班错误不得改变课型');

  const plain = makeTask('rotate-plain');
  const plainPlan = plain.submitType;
  assert.equal(agentPlanIsNone(plain, plainPlan), 'none');

  // 耗尽场景：4 个常用课型各试一次仍不匹配，经完整调度链路转 manual 且 triedTypes 不清空
  const exhaust = makeTask('rotate-exhaust', { submitType: 'QXKC', queryType: 'QXKC', teachingClassType: 'QXKC' });
  const seen = [];
  const { agent: exAgent, clock: exClock } = makeEnv({ courses: [exhaust] });
  exAgent.notify = exAgent.beep = () => {};
  exAgent.page = {
    isClosed: () => false,
    async evaluate(fn, arg) {
      const s = fn.toString();
      if (s.includes('volunteer.do')) { seen.push(arg.teachingClassType); return { stage: 'submit', code: '0', message: '课程类型不匹配' }; }
      if (s.includes('studentInfo')) return 'ACC-DEMO';
      return {};
    },
  };
  for (let i = 0; i < 8 && exhaust.status !== 'manual'; i++) {
    exClock.set(Math.max(exClock.now(), exhaust.nextCheckAt || 0));
    await exAgent.checkCourse(exhaust);
  }
  assert.equal(exhaust.status, 'manual', `轮换耗尽后必须进入 manual，实际 ${exhaust.status}`);
  assert.equal(seen.length, 4, `4 个常用课型各提交一次后即转人工，实际 ${seen.length} 次：${seen.join(',')}`);
  assert.equal(new Set(seen).size, seen.length, `每个候选课型最多尝试一次：${seen.join(',')}`);
  assert.equal(exhaust.submitType, seen[seen.length - 1], '耗尽后课型停留在最后尝试项，不重置回第一个');
  assert.ok(Array.isArray(exhaust.triedTypes) && exhaust.triedTypes.length === 4, 'triedTypes 持久保留全部 4 个已试课型');
  const triedAtEnd = JSON.stringify(exhaust.triedTypes);
  const replan = exAgent.planSubmitTypeRotation(exhaust, '课程类型不匹配');
  assert.equal(replan.action, 'manual');
  assert.equal(JSON.stringify(exhaust.triedTypes), triedAtEnd, '再次判定不匹配也不重置 triedTypes');
});

function agentPlanIsNone(course, originalType) {
  const { agent } = makeEnv({ courses: [course] });
  const plan = agent.planSubmitTypeRotation(course, '教学班人数已满');
  assert.equal(course.submitType, originalType);
  return plan.action;
}
