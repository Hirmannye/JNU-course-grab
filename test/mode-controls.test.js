const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function api(base, p, method = 'GET', body) {
  const res = await fetch(base + p, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, json, text };
}

test('mode start/stop APIs run independently, legacy APIs work, and task quick mode switch preserves fields', async () => {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-mode-api-'));
  process.env.JNU_RUNTIME_DIR = runtimeDir;
  const { startServer } = require('../src/server');
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const agent = service.agent;
  agent.ensureBrowser = async () => {};
  agent.clearBrowserSessionRestore = () => {};
  agent.loopCalls = 0;
  agent.runLoop = async function runLoopStub() {
    this.loopCalls += 1;
    while (this.running) await new Promise(resolve => setTimeout(resolve, 2));
  };
  try {
    let res = await api(base, '/api/start', 'POST', { mode: 'snip' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.runtime.runningModes, ['snip']);
    assert.equal(res.json.runtime.snipRunning, true);
    assert.equal(res.json.runtime.grabRunning, false);
    res = await api(base, '/api/start', 'POST', { mode: 'grab' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.runtime.runningModes, ['snip', 'grab']);
    assert.equal(agent.loopCalls, 1, '只创建一个调度循环');
    assert.equal(res.json.runtime.snipRunning, true);
    assert.equal(res.json.runtime.grabRunning, true);
    res = await api(base, '/api/stop?mode=snip', 'POST');
    assert.equal(res.status, 200);
    assert.equal(res.json.runtime.running, true);
    assert.deepEqual(res.json.runtime.runningModes, ['grab']);
    res = await api(base, '/api/stop', 'POST', { mode: 'grab' });
    assert.equal(res.json.runtime.running, false);
    assert.deepEqual(res.json.runtime.runningModes, []);
    res = await api(base, '/api/start', 'POST', { mode: 'bad' });
    assert.equal(res.status, 400);
    res = await api(base, '/api/stop?mode=bad', 'POST');
    assert.equal(res.status, 400);
    res = await api(base, '/api/start', 'POST', {});
    assert.deepEqual(res.json.runtime.runningModes, ['snip', 'grab']);
    res = await api(base, '/api/stop', 'POST', {});
    assert.deepEqual(res.json.runtime.runningModes, []);

    res = await api(base, '/api/start-mode', 'POST', { mode: 'snip' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.runtime.runningModes, ['snip']);
    res = await api(base, '/api/start?mode=grab', 'POST');
    assert.equal(res.json.runtime.grabRunning, true);
    res = await api(base, '/api/stop-mode', 'POST', { mode: 'grab' });
    assert.deepEqual(res.json.runtime.runningModes, ['snip']);
    res = await api(base, '/api/stop-mode', 'POST', { mode: 'snip' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.runtime.runningModes, []);
    res = await api(base, '/api/start-mode', 'POST', {});
    assert.equal(res.status, 400);
    res = await api(base, '/api/stop-mode', 'POST', {});
    assert.equal(res.status, 400);

    const created = await api(base, '/api/courses', 'POST', {
      courseNumber: 'MODE1001', teachingClassId: 'TCMODE-1', mode: 'snip',
      courseName: '模式保持虚构课', batchCode: 'B-MODE', term: 'T-MODE', campus: '2', isMajor: '1',
      teachingClassType: 'TJKC', testTeachingClassId: 'LAB-MODE', credit: 3,
    });
    assert.equal(created.status, 200);
    const task = created.json.courses.find(c => c.courseNumber === 'MODE1001');
    assert.ok(task);
    res = await api(base, `/api/courses/${task.id}`, 'PATCH', { mode: 'grab' });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /startAt/);
    const startAt = new Date(Date.now() + 3600000).toISOString();
    const stored = service.store.state.courses.find(c => c.id === task.id);
    stored.status = 'checking';
    res = await api(base, `/api/courses/${task.id}`, 'PATCH', { paused: true, mode: 'grab', startAt });
    assert.equal(res.status, 409);
    assert.equal(stored.status, 'checking');
    assert.equal(stored.mode, 'snip');
    stored.status = 'queued';
    res = await api(base, `/api/courses/${task.id}`, 'PATCH', { mode: 'grab', startAt });
    assert.equal(res.status, 200);
    let switched = res.json.courses.find(c => c.id === task.id);
    assert.equal(switched.mode, 'grab');
    assert.equal(switched.startAt, startAt);
    assert.equal(switched.status, 'scheduled');
    for (const key of ['courseNumber', 'teachingClassId', 'testTeachingClassId', 'courseName', 'batchCode', 'term', 'campus', 'isMajor', 'teachingClassType', 'credit']) {
      assert.deepEqual(switched[key], task[key], '快速切换必须保留字段 ' + key);
    }
    res = await api(base, `/api/courses/${task.id}/mode`, 'PATCH', { mode: 'snip' });
    assert.equal(res.status, 200);
    switched = res.json.courses.find(c => c.id === task.id);
    assert.equal(switched.mode, 'snip');
    assert.equal(switched.startAt, null);
    assert.equal(switched.status, 'queued');
    assert.equal(switched.teachingClassId, 'TCMODE-1');
    assert.equal(switched.batchCode, 'B-MODE');

    const noClass = await api(base, '/api/courses', 'POST', { courseNumber: 'MODE1002', mode: 'snip' });
    const noClassTask = noClass.json.courses.find(c => c.courseNumber === 'MODE1002');
    res = await api(base, `/api/courses/${noClassTask.id}`, 'PATCH', { mode: 'grab', startAt });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /教学班号/);

    res = await api(base, `/api/courses/${task.id}`, 'PATCH', { paused: true });
    assert.equal(res.status, 200);
    assert.equal(res.json.courses.find(c => c.id === task.id).status, 'paused');
    res = await api(base, `/api/courses/${task.id}`, 'PATCH', { paused: false });
    assert.equal(res.status, 200);

    const snipFile = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'snip-tasks.json'), 'utf8'));
    const grabFile = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'grab-tasks.json'), 'utf8'));
    assert.ok(snipFile.some(c => c.id === task.id), 'snip 任务写入 snip-tasks.json');
    assert.equal(grabFile.some(c => c.id === task.id), false);
    const stateFile = JSON.parse(fs.readFileSync(path.join(runtimeDir, 'state.json'), 'utf8'));
    assert.equal(stateFile.courses, undefined, 'state.json 不重复存课程任务');
  } finally {
    if (agent.running) await agent.stop();
    await service.shutdown();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
