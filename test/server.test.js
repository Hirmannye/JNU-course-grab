const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('allows duplicate course tasks and returns both to the frontend', async t => {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-course-test-'));
  process.env.JNU_RUNTIME_DIR = runtimeDir;
  const { startServer } = require('../src/server');
  // 模拟 Windows 给本机服务分配了浏览器禁用的临时端口。
  const { Server } = require('node:http');
  const address = t.mock.method(Server.prototype, 'address', () => ({ port: 6667 }), { times: 1 });
  const service = await startServer(0);
  address.mock.restore();
  const endpoint = `http://127.0.0.1:${service.port}/api/courses`;
  const payload = { courseNumber: '08060169', teachingClassId: '2627100562', mode: 'snip' };

  try {
    assert.notEqual(service.port, 6667);
    const externalOrigin = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://example.com', Connection: 'close' },
      body: JSON.stringify(payload),
    });
    assert.equal(externalOrigin.status, 403);

    const invalidMode = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ ...payload, mode: 'unexpected' }),
    });
    assert.equal(invalidMode.status, 400);

    const invalidGrab = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ courseNumber: '08060169', mode: 'grab', startAt: new Date(Date.now() + 60_000).toISOString() }),
    });
    assert.equal(invalidGrab.status, 400);
    assert.match((await invalidGrab.json()).error, /教学班号/);
    for (let index = 0; index < 2; index++) {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Connection: 'close' },
        body: JSON.stringify(payload),
      });
      assert.equal(response.status, 200);
    }
    const stateResponse = await fetch(`http://127.0.0.1:${service.port}/api/state`, {
      headers: { Connection: 'close' },
    });
    assert.match(stateResponse.headers.get('content-security-policy'), /default-src 'self'/);
    const state = await stateResponse.json();
    assert.equal(state.courses.length, 2);
    assert.notEqual(state.courses[0].id, state.courses[1].id);
    assert.equal(Object.hasOwn(state.settings, 'rushRoundSeconds'), false);
    assert.equal(state.settings.grabActionGapMs, 300);

    for (const [patch, expected] of [[{}, 300], [{ grabActionGapMs: 450 }, 450], [{}, 450], [{ grabActionGapMs: 0 }, 0]]) {
      const response = await fetch(`http://127.0.0.1:${service.port}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Connection: 'close' },
        body: JSON.stringify({ snipMinSeconds: 20, snipMaxSeconds: 30, ...patch }),
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).settings.grabActionGapMs, expected);
    }

    const legacy = await fetch(`http://127.0.0.1:${service.port}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ watchMinSeconds: 23, watchMaxSeconds: 35, rushActionGapMs: 480 }),
    });
    assert.equal(legacy.status, 200);
    const { settings } = await legacy.json();
    assert.equal(settings.snipMinSeconds, 23);
    assert.equal(settings.snipMaxSeconds, 35);
    assert.equal(settings.grabActionGapMs, 480);
    assert.doesNotMatch(JSON.stringify(settings), /watch|rush/);

    const invalidSettings = await fetch(`http://127.0.0.1:${service.port}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ snipMinSeconds: 30, snipMaxSeconds: 20, grabActionGapMs: 0 }),
    });
    assert.equal(invalidSettings.status, 400);

    const invalidPortal = await fetch(`http://127.0.0.1:${service.port}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ portal: 'unknown', snipMinSeconds: 20, snipMaxSeconds: 30, grabActionGapMs: 0 }),
    });
    assert.equal(invalidPortal.status, 400);

    for (const portal of ['graduate', 'freshman']) {
      const settings = await fetch(`http://127.0.0.1:${service.port}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Connection: 'close' },
        body: JSON.stringify({ portal, snipMinSeconds: 20, snipMaxSeconds: 30 }),
      });
      assert.equal(settings.status, 400);
      assert.match((await settings.json()).error, /本科生/);
    }

    const stateAfterRejectedPortalChange = await fetch(`http://127.0.0.1:${service.port}/api/state`, {
      headers: { Connection: 'close' },
    });
    assert.equal((await stateAfterRejectedPortalChange.json()).settings.portal, 'standard');

    const missingDelete = await fetch(`http://127.0.0.1:${service.port}/api/courses/not-found`, {
      method: 'DELETE',
      headers: { Connection: 'close' },
    });
    assert.equal(missingDelete.status, 404);

    const eventStream = await fetch(`http://127.0.0.1:${service.port}/api/events`, {
      headers: { Accept: 'text/event-stream', Connection: 'close' },
    });
    assert.equal(eventStream.status, 200);
    const shutdownStartedAt = Date.now();
    await service.shutdown();
    assert.ok(Date.now() - shutdownStartedAt < 3_000);
    await eventStream.body.cancel();
  } finally {
    await service.shutdown();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
