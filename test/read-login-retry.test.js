'use strict';

// 读取需要统一认证时：只有用户主动点击才自动拉起登录并续读一次；其它路径不碰浏览器。
const test = require('node:test');
const assert = require('node:assert/strict');
const { CourseAgent } = require('../src/course-agent');

function makeAgent(readResults) {
  const store = { state: { settings: {}, courses: [], completed: [], profile: { accountId: 'A1' } }, profile: { accountId: 'A1' }, save() {}, snapshot: () => ({}) };
  const agent = new CourseAgent({ store, profileDir: '', emit: () => {} });
  agent.running = false;
  Object.defineProperty(agent, 'browserActive', { value: true, configurable: true });
  agent.context = { pages: () => [] };
  const calls = [];
  agent.readAcademicRecord = async () => { calls.push('read'); return readResults.shift() || { ok: false, error: 'done' }; };
  agent.login = async () => { calls.push('login'); };
  agent.waitForLogin = async () => { calls.push('wait'); return true; };
  return { agent, calls };
}

test('未授权自动登录时不拉起浏览器，直接返回 NEED_LOGIN', async () => {
  const { agent, calls } = makeAgent([{ ok: false, code: 'NEED_LOGIN', retryable: true, error: '需要完成统一认证后继续读取成绩' }]);
  const result = await agent.readGradeHistory();
  assert.equal(result.ok, false);
  assert.equal(result.code, 'NEED_LOGIN');
  assert.deepEqual(calls, ['read'], '不得调用 login');
});

test('用户主动点击时拉起登录并续读一次，成功即返回数据', async () => {
  const { agent, calls } = makeAgent([
    { ok: false, code: 'NEED_LOGIN', retryable: true, error: '需要完成统一认证后继续读取成绩' },
    { ok: true, attempts: [{ courseName: '虚构课', credits: 2, score: '90', term: '2025-2026-1' }] },
  ]);
  const result = await agent.readGradeHistory({ allowLogin: true });
  assert.equal(result.ok, true);
  assert.equal(result.attempts.length, 1);
  assert.deepEqual(calls, ['read', 'login', 'wait', 'read']);
});

test('登录等待超时只提示完成认证，不重复读取', async () => {
  const { agent, calls } = makeAgent([{ ok: false, code: 'NEED_LOGIN', retryable: true, error: '需要完成统一认证后继续读取成绩' }]);
  agent.waitForLogin = async () => { calls.push('wait'); return false; };
  const result = await agent.readGradeHistory({ allowLogin: true });
  assert.equal(result.ok, false);
  assert.match(result.error, /完成统一认证/);
  assert.deepEqual(calls, ['read', 'login', 'wait'], '超时后不再读第二次');
});

test('学业完成读取同样遵守 allowLogin 开关', async () => {
  const denied = makeAgent([{ ok: false, code: 'NEED_LOGIN', retryable: true, error: '需要完成统一认证后继续读取学业完成情况' }]);
  const first = await denied.agent.readAcademicProgress(true, {});
  assert.equal(first.code, 'NEED_LOGIN');
  assert.deepEqual(denied.calls, ['read']);
  const allowed = makeAgent([
    { ok: false, code: 'NEED_LOGIN', retryable: true, error: '需要完成统一认证后继续读取学业完成情况' },
    { ok: true, progress: { planName: '虚构方案' } },
  ]);
  const second = await allowed.agent.readAcademicProgress(true, { allowLogin: true });
  assert.equal(second.ok, true);
  assert.deepEqual(allowed.calls, ['read', 'login', 'wait', 'read']);
});

test('有选课会话也要核验教务身份，重载成绩页，再核对后返回', async () => {
  const { academicTargets } = require('../src/academic-progress');
  const accountId = '2026000001';
  for (const identities of [[accountId, accountId], ['2026000002'], [accountId, '2026000002']]) {
    const { agent } = makeAgent([]);
    delete agent.readAcademicRecord;
    agent.store.profile.accountId = accountId;
    agent.getSessionStudentCode = async () => '2026000003';
    const calls = [];
    const page = {
      isClosed: () => false,
      url: () => academicTargets.grades,
      reload: async () => { calls.push('reload'); },
      evaluate: async (fn, request) => {
        if (request?.url) {
          calls.push('read');
          return { status: 200, text: JSON.stringify({
            total: 1, rows: [{ XNM: '2026', XQM: '1', KCMC: '虚构课程', XF: 1, CJ: 90 }],
          }) };
        }
        return fn.name !== 'snapshotGradePage' && !fn.toString().includes('导出');
      },
      waitForTimeout: async () => { throw new Error('测试接口兜底'); },
    };
    let checked = 0;
    agent.context = {
      pages: () => [page],
      newPage: async () => ({
        goto: async () => { calls.push('verify'); },
        url: () => academicTargets.academic,
        waitForFunction: async () => ({ jsonValue: async () => identities[checked++] }),
        close: async () => { calls.push('close'); },
      }),
    };
    const result = await agent.readGradeHistory();
    assert.equal(result.ok, identities.length === 2 && identities[1] === accountId, result.error);
    assert.deepEqual(calls, identities.length === 1 ? ['verify', 'close'] :
      ['verify', 'close', 'reload', 'read', 'verify', 'close']);
  }
});

test('登出后迟到的成绩请求不会重开登录窗口', async () => {
  const { agent, calls } = makeAgent([]);
  delete agent.browserActive;
  agent.context = null;
  agent.getSessionStudentCode = async () => '';
  assert.equal((await agent.readGradeHistory({ allowLogin: true })).ok, false);
  assert.deepEqual(calls, []);
});

test('认证期间切档、改号或登出重启后，原学业查询作废', async () => {
  for (const change of [
    agent => { agent.store.profile = { accountId: 'A1' }; },
    agent => { agent.store.profile.accountId = 'B2'; },
    agent => { agent.runSeq++; },
  ]) {
    const { agent, calls } = makeAgent([{ ok: false, code: 'NEED_LOGIN' }, { ok: true }]);
    agent.waitForLogin = async () => { change(agent); return true; };
    assert.equal((await agent.readAcademicProgress(true, { allowLogin: true })).ok, false);
    assert.deepEqual(calls, ['read', 'login']);
  }
});

test('教务认证已完成时，成绩查询不依赖选课系统的登录状态', async () => {
  const { agent, calls } = makeAgent([{ ok: true }]);
  agent.context = { pages: () => [] };
  agent.getSessionStudentCode = async () => '';
  agent.runtime.login = 'manual';
  delete agent.waitForLogin;
  const page = { url: () => 'https://jw.jnu.edu.cn/' };
  assert.equal(await agent.waitForLogin(100, () => true, page), true);
  assert.equal((await agent.readGradeHistory({ allowLogin: true })).ok, true);
  assert.deepEqual(calls, ['read']);
});

test('选课已登录但教务仍在统一认证页，等待教务返回后才续读', async () => {
  const { agent, calls } = makeAgent([{ ok: false, code: 'NEED_LOGIN' }, { ok: true }]);
  const { academicPages } = require('../src/academic-progress');
  let address = 'https://auth4.jnu.edu.cn/';
  const page = { url: () => address, isClosed: () => false };
  academicPages.add(page);
  agent.context = { pages: () => [page] };
  agent.runtime.login = 'ok';
  delete agent.waitForLogin;
  agent.sleep = async () => { calls.push('wait'); address = 'https://jw.jnu.edu.cn/'; };
  assert.equal((await agent.readAcademicProgress(true, { allowLogin: true })).ok, true);
  assert.deepEqual(calls, ['read', 'login', 'wait', 'read']);
});
