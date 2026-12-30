'use strict';

// #1939 一键登录转业务页：离线核验登录目标、先登录再读、抢蹲启动与成绩读取。
// 不启动浏览器、不连学校、不落 Git。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CourseAgent } = require('../src/course-agent');
const { academicTargets } = require('../src/academic-progress');

function makeAgent(overrides = {}) {
  const state = { settings: {}, courses: [], completed: [], profile: { accountId: 'A1' } };
  const store = {
    state,
    profile: { accountId: 'A1' },
    activeProfileId: 'p1',
    snapshot: () => ({ ...state, courses: [], completed: [] }),
    save() {},
  };
  const agent = new CourseAgent({ store, profileDir: '', emit: () => {} });
  agent.running = false;
  const started = [];
  agent.startLoop = reopen => { started.push(reopen); };
  const { browserActive, ...rest } = overrides;
  Object.assign(agent, rest);
  if (browserActive !== undefined) Object.defineProperty(agent, 'browserActive', { value: browserActive, configurable: true });
  return { agent, started, store };
}

function fakePage({ ready, url, closeAfter = Infinity, navigate = [] }) {
  let closed = 0;
  return {
    url: () => url,
    isClosed: () => ++closed > closeAfter,
    goto: async target => { navigate.push(target); },
    evaluate: async () => ready,
  };
}

async function bootServer(t) {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-login-target-'));
  process.env.JNU_RUNTIME_DIR = runtime;
  for (const rel of ['../src/server', '../src/store', '../src/profile']) {
    try { delete require.cache[require.resolve(rel)]; } catch (_) {}
  }
  const { startServer } = require('../src/server');
  const service = await startServer(0);
  t.after(async () => {
    await service.shutdown();
    fs.rmSync(runtime, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + service.port;
  const post = (route, body) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json() }));
  const made = await post('/api/profiles', { displayName: '登录目标虚构人', accountId: '009931' });
  const profileId = made.body.activeProfileId;
  return { service, base, post, profileId, runtime };
}

test('登录目标接口：四类目标透传，非法目标拒绝且不触碰登录', async t => {
  const { service, post, profileId } = await bootServer(t);
  const calls = [];
  service.agent.login = async target => { calls.push(target); };
  for (const target of ['selection', 'grades', 'academic', 'timetable']) {
    const result = await post('/api/login', { profileId, target });
    assert.equal(result.status, 200, target + ' 应受理：' + JSON.stringify(result.body));
  }
  assert.deepEqual(calls, ['selection', 'grades', 'academic', 'timetable']);
  const invalid = await post('/api/login', { profileId, target: 'transcript' });
  assert.equal(invalid.status, 400);
  assert.equal(calls.length, 4, '非法目标不得调用登录');
});

test('教务目标登录：登记目标并打开教务入口，不依赖选课门户', async () => {
  const { agent, started } = makeAgent();
  await agent.login('grades');
  assert.equal(agent.loginTarget, 'grades');
  assert.equal(agent.keepBrowserOpen, true, '登录窗口保持在受控浏览器里');
  assert.equal(agent.runtime.login, 'unknown');
  assert.deepEqual(started, [false], '只启动一次登录循环');
  assert.match(academicTargets.grades, /\/cjcx\//, '成绩目标就是历次成绩入口');
  assert.ok(academicTargets.academic && academicTargets.timetable, '学业与课表同样有教务入口');
});

test('已有受控浏览器时只登记登录目标，不重启循环；已登录则不改目标', async () => {
  const { agent, started } = makeAgent();
  Object.defineProperty(agent, 'browserActive', { value: true, configurable: true });
  await agent.login('timetable');
  assert.equal(agent.loginTarget, 'timetable');
  assert.deepEqual(started, [], '不得重启登录循环');
  agent.loginTarget = null;
  agent.runtime.login = 'ok';
  await agent.login('grades');
  assert.equal(agent.loginTarget, null, '已登录时不再改动目标');
});

test('教务页就绪即算登录完成：置 login=ok 并停在教务页', async () => {
  const { agent } = makeAgent();
  Object.defineProperty(agent, 'browserActive', { value: true, configurable: true });
  const navigate = [];
  const target = academicTargets.grades;
  agent.page = fakePage({ ready: true, url: target.split('#')[0], navigate });
  assert.equal(await agent.waitForAcademicLogin(target), true);
  assert.equal(agent.runtime.login, 'ok');
  assert.equal(agent.runtime.page, 'cas');
  assert.deepEqual(navigate, [target], '打开的就是教务入口深链');
  assert.match(agent.runtime.message, /教务/);
});

test('认证成功页和教务首页均自动续跳成绩入口一次，成功后清除旧目标', async () => {
  for (const landing of ['https://icas.jnu.edu.cn/cas/login', 'https://jw.jnu.edu.cn/']) {
    const { agent } = makeAgent({ keepBrowserOpen: true, loginTarget: 'grades' });
    const navigate = [];
    agent.page = fakePage({ ready: true, navigate });
    agent.page.url = () => navigate.length === 1 ? landing : academicTargets.grades;
    assert.equal(await agent.waitForAcademicLogin(academicTargets.grades), true);
    assert.deepEqual(navigate, [academicTargets.grades, academicTargets.grades]);
    assert.equal(agent.loginTarget, null);
  }
});

test('教务页未就绪时保持等待态：不改 login、返回 false', async () => {
  const { agent } = makeAgent();
  Object.defineProperty(agent, 'browserActive', { value: true, configurable: true });
  agent.page = fakePage({ ready: false, url: 'https://auth4.jnu.edu.cn/login', closeAfter: 3 });
  assert.equal(await agent.waitForAcademicLogin(academicTargets.academic), false);
  assert.equal(agent.runtime.login, 'manual');
});

test('恢复登录：教务目标走教务页分支，不回退选课门户', async () => {
  const { agent } = makeAgent();
  Object.defineProperty(agent, 'browserActive', { value: true, configurable: true });
  agent.loginTarget = 'grades';
  agent.isSelectionApp = async () => false;
  agent.accessDeniedText = async () => '';
  const waited = [];
  agent.waitForAcademicLogin = async target => { waited.push(target); return true; };
  agent.waitForCas = async () => { throw new Error('教务目标不应等待选课门户'); };
  assert.equal(await agent.recoverLogin(), true);
  assert.deepEqual(waited, [academicTargets.grades]);
});

test('先登录再读：登录态有效时成绩读取直接读，不再拉起登录', async () => {
  const calls = [];
  const { agent } = makeAgent({
    browserActive: true,
    getSessionStudentCode: async () => 'A1',
    readAcademicRecord: async () => { calls.push('read'); return { ok: true, attempts: [] }; },
    login: async () => { calls.push('login'); },
  });
  const result = await agent.readGradeHistory({ allowLogin: true });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ['read'], '已登录不重复拉起登录');
});

test('先登录再读：需要认证时拉起登录后只续读一次', async () => {
  const calls = [];
  let attempt = 0;
  const { agent } = makeAgent({
    browserActive: true,
    getSessionStudentCode: async () => 'A1',
    readAcademicRecord: async () => {
      calls.push('read');
      return attempt++ === 0
        ? { ok: false, code: 'NEED_LOGIN', retryable: true, error: '需要完成统一认证' }
        : { ok: true, attempts: [] };
    },
    login: async () => { calls.push('login'); },
    waitForLogin: async () => { calls.push('wait'); return true; },
  });
  agent.runtime.login = 'ok';
  const result = await agent.readGradeHistory({ allowLogin: true });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ['read', 'login', 'wait', 'read'], '登录成功后只续读一次，不多读');
});

test('抢课/蹲课启动：已登录时复用同一受控浏览器，不新开登录循环', async () => {
  const { agent, started } = makeAgent();
  let resumed = 0;
  agent.keepBrowserOpen = true;
  agent.resumeLoop = () => { resumed += 1; };
  await agent.start({ mode: 'snip' });
  assert.equal(agent.running, true);
  assert.deepEqual([...agent.runningModes], ['snip']);
  assert.deepEqual(started, [], '不得重新启动登录循环');
  assert.equal(resumed, 1, '直接恢复调度循环');
  await agent.start({ mode: 'grab' });
  assert.deepEqual([...agent.runningModes].sort(), ['grab', 'snip'], '再点抢课只是加入模式');
  assert.deepEqual(started, []);
});
