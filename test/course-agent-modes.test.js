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

test('watch and rush can start together on one loop and stop independently', async () => {
  const { agent, store } = await makeAgent([
    { id: 'w1', courseNumber: 'W100', mode: 'watch', status: 'queued', nextCheckAt: 0 },
    { id: 'r1', courseNumber: 'R100', mode: 'rush', status: 'queued', nextCheckAt: 0 },
  ]);
  try {
    await agent.start({ mode: 'watch' });
    let state = agent.publicState();
    assert.equal(state.runtime.running, true);
    assert.deepEqual(state.runtime.runningModes, ['watch']);
    assert.equal(state.runtime.watchRunning, true);
    assert.equal(state.runtime.rushRunning, false);
    assert.deepEqual(agent.runCourses().map(c => c.id), ['w1']);
    const loop = agent.loopPromise;
    const seq = agent.runSeq;

    await agent.start({ mode: 'rush' });
    state = agent.publicState();
    assert.deepEqual(state.runtime.runningModes, ['watch', 'rush']);
    assert.equal(state.runtime.watchRunning, true);
    assert.equal(state.runtime.rushRunning, true);
    assert.equal(agent.loopCalls, 1, '同时启动第二种模式复用同一调度循环');
    assert.equal(agent.loopPromise, loop, '不得重启或创建第二个循环');
    assert.equal(agent.runSeq, seq, '添加模式不得使另一模式在途回包失效');
    assert.deepEqual(agent.runCourses().map(c => c.id).sort(), ['r1', 'w1']);

    await agent.stop({ mode: 'watch' });
    state = agent.publicState();
    assert.equal(state.runtime.running, true);
    assert.deepEqual(state.runtime.runningModes, ['rush']);
    assert.equal(state.runtime.watchRunning, false);
    assert.equal(state.runtime.rushRunning, true);
    assert.equal(agent.contextCloses, 0, '停止 watch 不得关闭共享浏览器');
    assert.deepEqual(agent.runCourses().map(c => c.id), ['r1']);

    await agent.stop({ mode: 'watch' });
    assert.deepEqual(agent.publicState().runtime.runningModes, ['rush'], '重复停止 watch 不影响 rush');
    await agent.stop({ mode: 'rush' });
    state = agent.publicState();
    assert.equal(state.runtime.running, false);
    assert.deepEqual(state.runtime.runningModes, []);
    assert.equal(agent.contextCloses, 1, '最后一个模式停止后关闭共享浏览器');
  } finally {
    if (agent.running) await agent.stop();
  }
});

test('legacy start runs both modes, legacy stop stops both, and invalid mode is rejected', async () => {
  const { agent } = await makeAgent([{ id: 'w1', mode: 'watch', status: 'queued' }, { id: 'r1', mode: 'rush', status: 'queued' }]);
  try {
    await agent.start();
    assert.deepEqual(agent.publicState().runtime.runningModes, ['watch', 'rush']);
    await agent.stop({ mode: 'rush' });
    assert.deepEqual(agent.publicState().runtime.runningModes, ['watch']);
    await agent.start({ mode: 'rush' });
    assert.deepEqual(agent.publicState().runtime.runningModes, ['watch', 'rush']);
    await agent.stop();
    assert.equal(agent.publicState().runtime.running, false);
    assert.deepEqual(agent.publicState().runtime.runningModes, []);
    await assert.rejects(() => agent.start({ mode: 'invalid' }), /mode 必须是 watch 或 rush/);
    await assert.rejects(() => agent.stop({ mode: 'invalid' }), /mode 必须是 watch 或 rush/);
  } finally {
    if (agent.running) await agent.stop();
  }
});
