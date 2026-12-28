'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const checkSchool = require('../scripts/check-school');

test('实站检查只访问入口和只读路由，登录失效时停止，区分旧后台与缺失学分', async t => {
  const runtime = { loginOnly: true, running: false, login: 'manual' };
  const context = { batches: [{ code: 'B1' }], campus: '1', termHint: '2026-2027-2', serverTime: '12:00' };
  const calls = [];
  const output = [];
  let credits;
  t.mock.method(console, 'log', (...args) => output.push(args.join(' ')));
  t.mock.method(global, 'fetch', async (url, options) => {
    const { pathname } = new URL(url);
    calls.push(pathname);
    if (pathname === '/') return new Response(null, { status: 302 });
    if (pathname === '/api/state') return Response.json({ activeProfileId: 'fixture-profile', runtime });
    assert.equal(options.body, JSON.stringify({ profileId: 'fixture-profile' }));
    if (pathname === '/api/catalogs/context') return Response.json({ ok: true, context });
    assert.equal(pathname, '/api/term-credits');
    return credits ? Response.json(credits) : new Response(null, { status: 404 });
  });
  await assert.rejects(checkSchool(), /登录窗口/);
  assert.deepEqual(calls.splice(0), ['/', '/api/state']);
  runtime.login = 'ok';
  await assert.rejects(checkSchool(), /重启网页后台/);
  credits = { ok: true, creditTerm: context.termHint, termCredits: null, termCreditLimit: 30 };
  await assert.rejects(checkSchool(), /学分信息不完整/);
  credits.termCredits = 0;
  calls.length = 0;
  await checkSchool();
  assert.deepEqual(calls, ['/', '/api/state', '/api/catalogs/context', '/api/term-credits']);
  assert.doesNotMatch(output.join(' '), /fixture-profile|B1|2026-2027/);
});
