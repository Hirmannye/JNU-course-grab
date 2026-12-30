const test = require('node:test');
const assert = require('node:assert/strict');
const { CourseAgent } = require('../src/course-agent');

function makeStore(courses) {
  return {
    state: { settings: { dryRun: true }, courses, completed: [] },
    saves: 0,
    save() { this.saves += 1; },
    snapshot() { return JSON.parse(JSON.stringify(this.state)); },
  };
}

async function makeAgent(courses) {
  const store = makeStore(courses);
  const agent = new CourseAgent({ store, profileDir: '', emit: () => {} });
  agent.loopCalls = 0;
  agent.browserCalls = 0;
  agent.contextCloses = 0;
  agent.ensureBrowser = async () => { agent.browserCalls += 1; };
  agent.clearBrowserSessionRestore = () => {};
  agent.context = { close: async () => { agent.contextCloses += 1; } };
  agent.runLoop = async function runLoopStub() {
    this.loopCalls += 1;
    while (this.running) await new Promise(resolve => setTimeout(resolve, 2));
  };
  return { agent, store };
}

test('单独登入只读目录，已有非演练任务保持原状，启停模式后仍可预约指定子集', async () => {
  const store = makeStore([
    { id: 'w1', mode: 'snip', status: 'checking', submissionInFlight: true },
    { id: 'r1', mode: 'grab', status: 'queued', nextCheckAt: 0 },
  ]);
  store.state.settings.dryRun = false;
  const agent = new CourseAgent({ store, profileDir: '' });
  const calls = [];
  agent.clearBrowserSessionRestore = () => {};
  agent.ensureBrowser = async () => {
    agent.page = { evaluate: async () => ({ ok: true, context: { batches: ['A', 'B'] } }) };
  };
  agent.recoverLogin = async () => {
    agent.updateRuntime({ login: 'ok', browser: 'open' });
    return true;
  };
  agent.preheatGrabAfterEntry = async () => calls.push('preheat');
  agent.checkCourse = async course => calls.push(course.id);
  try {
    await agent.login();
    const loop = agent.loopPromise;
    await agent.login();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(agent.loopPromise, loop);
    const { runtime } = agent.publicState();
    assert.equal(runtime.loginOnly, true);
    assert.equal(runtime.running, false);
    assert.deepEqual(runtime.runningModes, []);
    assert.deepEqual(runtime.modes, { snip: { running: false }, grab: { running: false } });
    assert.deepEqual(calls, []);
    assert.equal(store.saves, 0);
    assert.equal(store.state.courses[0].submissionInFlight, true);
    assert.deepEqual((await agent.readCatalogContext()).context.batches, ['A', 'B']);
    await agent.start({ mode: 'grab' });
    assert.deepEqual(agent.publicState().runtime.runningModes, ['grab']);
    await agent.stop({ mode: 'grab' });
    assert.equal(agent.publicState().runtime.loginOnly, true);
    assert.equal((await agent.readCatalogContext()).ok, true);
    await agent.start({ taskIds: ['r1'] });
    assert.deepEqual(agent.runCourses().map(c => c.id), ['r1']);
    assert.deepEqual(agent.publicState().runtime.runningModes, ['grab']);
    assert.equal(agent.loopPromise, loop);
  } finally {
    await agent.stop();
  }
  assert.equal(agent.publicState().runtime.loginOnly, false);
  assert.equal(agent.page, null);
});

test('直接开始蹲课和从统一认证页启动均自动进入选课系统', async () => {
  for (const fromLogin of [false, true]) {
    const agent = new CourseAgent({ store: makeStore([]), profileDir: '' });
    const visits = [];
    const portal = agent.portalConfig().startUrl;
    agent.ensureContext = async () => {
      agent.context = { close: async () => {} };
      agent.page = {
        isClosed: () => false,
        url: () => visits.at(-1) || 'about:blank',
        goto: async url => { visits.push(url); },
        evaluate: async () => false,
      };
    };
    agent.clearBrowserSessionRestore = () => {};
    agent.accessDeniedText = async () => '';
    agent.isSelectionApp = async () => false;
    agent.clickFirstVisible = async () => false;
    agent.enterSelectionIfNeeded = async () => agent.page.url() === portal;
    agent.sleep = async () => {
      if (!agent.running) await agent.start({ mode: 'snip' });
      else await new Promise(resolve => { agent.resumeLoop = resolve; });
    };
    try {
      if (fromLogin) await agent.login();
      else await agent.start({ mode: 'snip' });
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(visits, fromLogin ? ['https://icas.jnu.edu.cn/cas/login', portal] : [portal]);
      assert.equal(agent.selectionReady, true);
    } finally {
      await agent.stop();
    }
  }
});

test('抢课、蹲课和选课读取在统一认证成功页补跳一次选课入口', async () => {
  for (const mode of ['grab', 'snip', 'selection']) {
    const agent = new CourseAgent({ store: makeStore([]), profileDir: '' });
    const visits = [];
    const portal = agent.portalConfig().startUrl;
    agent.keepBrowserOpen = true;
    if (mode === 'selection') agent.loginTarget = mode;
    else {
      agent.running = true;
      agent.runningModes.add(mode);
    }
    agent.page = {
      url: () => visits.length === 1 ? 'https://icas.jnu.edu.cn/cas/login' : portal,
      goto: async url => { visits.push(url); },
      evaluate: async () => true,
    };
    agent.accessDeniedText = async () => '';
    agent.isSelectionApp = async () => false;
    agent.clickFirstVisible = async () => false;
    agent.enterSelectionIfNeeded = async () => {
      assert.deepEqual(visits, [portal, portal], mode);
      return true;
    };
    assert.equal(await agent.recoverLogin(), true);
    assert.equal(agent.runtime.page, 'selection');
  }
});

test('snip and grab can start together on one loop and stop independently', async () => {
  const { agent, store } = await makeAgent([
    { id: 'w1', courseNumber: 'W100', mode: 'snip', status: 'queued', nextCheckAt: 0 },
    { id: 'r1', courseNumber: 'R100', mode: 'grab', status: 'queued', nextCheckAt: 0 },
  ]);
  try {
    await agent.start({ mode: 'snip' });
    let state = agent.publicState();
    assert.equal(state.runtime.running, true);
    assert.deepEqual(state.runtime.runningModes, ['snip']);
    assert.equal(state.runtime.snipRunning, true);
    assert.equal(state.runtime.grabRunning, false);
    assert.deepEqual(state.runtime.modes, { snip: { running: true }, grab: { running: false } });
    assert.deepEqual(state.runningModes, state.runtime.runningModes);
    assert.equal(state.snipRunning, state.runtime.snipRunning);
    assert.equal(state.grabRunning, state.runtime.grabRunning);
    assert.deepEqual(agent.runCourses().map(c => c.id), ['w1']);
    const loop = agent.loopPromise;
    const seq = agent.runSeq;

    await agent.start({ mode: 'grab' });
    state = agent.publicState();
    assert.deepEqual(state.runtime.runningModes, ['snip', 'grab']);
    assert.equal(state.runtime.snipRunning, true);
    assert.equal(state.runtime.grabRunning, true);
    assert.deepEqual(state.runtime.modes, { snip: { running: true }, grab: { running: true } });
    assert.equal(agent.loopCalls, 1, '同时启动第二种模式复用同一调度循环');
    assert.equal(agent.loopPromise, loop, '不得重启或创建第二个循环');
    assert.equal(agent.runSeq, seq, '添加模式不得使另一模式在途回包失效');
    assert.deepEqual(agent.runCourses().map(c => c.id).sort(), ['r1', 'w1']);

    await agent.stop({ mode: 'snip' });
    state = agent.publicState();
    assert.equal(state.runtime.running, true);
    assert.deepEqual(state.runtime.runningModes, ['grab']);
    assert.equal(state.runtime.snipRunning, false);
    assert.equal(state.runtime.grabRunning, true);
    assert.deepEqual(state.runtime.modes, { snip: { running: false }, grab: { running: true } });
    assert.equal(agent.contextCloses, 0, '停止 snip 不得关闭共享浏览器');
    assert.deepEqual(agent.runCourses().map(c => c.id), ['r1']);

    await agent.stop({ mode: 'snip' });
    assert.deepEqual(agent.publicState().runtime.runningModes, ['grab'], '重复停止 snip 不影响 grab');
    await agent.stop({ mode: 'grab' });
    state = agent.publicState();
    assert.equal(state.runtime.running, false);
    assert.deepEqual(state.runtime.runningModes, []);
    assert.deepEqual(state.runtime.modes, { snip: { running: false }, grab: { running: false } });
    assert.equal(agent.contextCloses, 0, '最后一个模式停止只暂停任务，不关闭登录窗口');
    assert.equal(agent.publicState().runtime.loginOnly, true, '停止后保留登录窗口待命');
    assert.equal(agent.keepBrowserOpen, true);
    await agent.stop();
    assert.equal(agent.contextCloses, 1, '仅顶栏登出停止/显式全停才关闭浏览器');
  } finally {
    if (agent.running) await agent.stop();
  }
});

test('legacy start runs both modes, legacy stop stops both, and invalid mode is rejected', async () => {
  const { agent } = await makeAgent([{ id: 'w1', mode: 'snip', status: 'queued' }, { id: 'r1', mode: 'grab', status: 'queued' }]);
  try {
    await agent.start();
    assert.deepEqual(agent.publicState().runtime.runningModes, ['snip', 'grab']);
    await agent.stop({ mode: 'grab' });
    assert.deepEqual(agent.publicState().runtime.runningModes, ['snip']);
    await agent.start({ mode: 'grab' });
    assert.deepEqual(agent.publicState().runtime.runningModes, ['snip', 'grab']);
    await agent.stop();
    assert.equal(agent.publicState().runtime.running, false);
    assert.deepEqual(agent.publicState().runtime.runningModes, []);
    await assert.rejects(() => agent.start({ mode: 'invalid' }), /mode 必须是 snip 或 grab/);
    await assert.rejects(() => agent.stop({ mode: 'invalid' }), /mode 必须是 snip 或 grab/);
  } finally {
    if (agent.running) await agent.stop();
  }
});

test('grab 停止再启动后，旧提交的迟到成功只留待核验，snip 继续运行', async () => {
  const task = { id: 'r1', mode: 'grab', courseNumber: 'R1', teachingClassId: 'T1', submitType: 'XGXK', status: 'queued' };
  const { agent, store } = await makeAgent([task, { id: 'w1', mode: 'snip', status: 'queued' }]);
  store.state.settings.dryRun = false;
  agent.checkIdentityBeforeAction = async () => true;
  let finish;
  agent.attemptPreheatedEnrollment = () => new Promise(resolve => { finish = resolve; });
  try {
    await agent.start();
    const snipToken = agent.modeToken('snip');
    const pending = agent.checkCourse(task);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(task.submissionInFlight, true);
    await agent.stop({ mode: 'grab' });
    await agent.start({ mode: 'grab' });
    finish({ kind: 'accepted-confirmed', verifiedRow: { teachingClassId: 'T1' } });
    await pending;
    assert.equal(agent.modeTokenValid(snipToken), true);
    assert.equal(task.status, 'pending-verification');
    assert.equal(task.submissionInFlight, false);
    assert.equal(task.attempts, 1);
    assert.deepEqual(store.state.completed, []);
  } finally {
    if (agent.running) await agent.stop();
  }
});

test('停止 grab 时仍在等待提交间隔，恢复后旧操作不能发出请求', async () => {
  const task = { id: 'waiting', mode: 'grab', submitType: 'XGXK', teachingClassId: 'TC1', status: 'queued' };
  const { agent, store } = await makeAgent([task]);
  store.state.settings = { autoConfirm: true, dryRun: false };
  agent.checkIdentityBeforeAction = async () => true;
  let requests = 0;
  agent.page = { evaluate: async () => { requests++; return { code: '-1' }; } };
  agent.throttle = async () => {
    await agent.stop({ mode: 'grab' });
    await agent.start({ mode: 'grab' });
  };
  try {
    await agent.start();
    await agent.checkCourse(task);
    assert.equal(requests, 0);
    assert.equal(task.attempts, undefined);
    assert.equal(agent.publicState().runtime.snipRunning, true);
  } finally {
    await agent.stop();
  }
});
