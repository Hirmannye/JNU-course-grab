const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Keep these HTTP/profile tests independent of the concurrently edited browser engine:
// a tiny in-memory agent implements the exact store/runtime boundary the server uses.
class FakeCourseAgent {
  constructor({ store, emit }) {
    this.store = store;
    this.emit = emit;
    this.runtime = { running: false, message: 'idle' };
    this.academicCloseCount = 0;
    this.selectionSessions = new WeakMap();
  }
  publicState() { return { ...this.store.snapshot(), runtime: { ...this.runtime }, selectedCourses: [] }; }
  findExactResultRow(course, rows) {
    const { isExactResultMatch } = require('../public/lib/course-rules');
    return rows.find(row => isExactResultMatch(row, course));
  }
  log(level, message) { this.emit('log', { level, message }); }
  async start(options) {
    this.lastStart = options;
    this.runtime.running = true;
    this.runtime.message = 'running';
    this.emit('state', this.publicState());
  }
  async stop() {
    this.runtime.running = false;
    this.runtime.message = 'stopped';
    this.emit('state', this.publicState());
  }
  async closeAcademicLogin() {
    this.academicCloseCount += 1;
  }
  async verifyTaskNow(id) {
    this.lastVerify = id;
    return { ok: true };
  }
  async clearPendingVerification(id) {
    const task = this.store.state.courses.find((item) => item.id === id);
    if (!task) return false;
    delete task.pendingVerification;
    delete task.needsVerification;
    delete task.needsVerificationReason;
    delete task.pausedFromStatus;
    task.status = 'queued';
    task.nextCheckAt = 0;
    this.store.save();
    this.emit('state', this.publicState());
    return true;
  }
  async readCatalogContext() {
    if (!this.runtime.running) return { ok: false, error: '请先启动任务，让受控浏览器登录并进入选课系统后再读取' };
    return { ok: true, context: { batches: [{ code: 'B1', name: '虚设第一轮预选', typeCode: '01', beginTime: '2026-12-29T10:00:00+08:00', currentTime: '2026-12-24T19:00:00+08:00', canSelect: '1' }], campus: '2', campusName: '虚设校区', currentBatchCode: 'B1', currentTypeCode: '01', currentTypeName: '', serverTime: '2026-12-24 19:00:00', needBook: '', canSelectALLKC: '0', termHint: '2026-2027学年 第2学期', url: 'https://jwxk.example.test/xsxkapp/sys/xsxkapp/index.html' } };
  }
  async readCatalog(args = {}) {
    if (!this.runtime.running) return { ok: false, error: '请先启动任务，让受控浏览器登录并进入选课系统后再读取' };
    this.lastCatalogArgs = args;
    const row = (courseNumber, courseName, teachingClassId, extra = {}) => ({ courseNumber, courseName, teachingClassId, testTeachingClassId: '', batchCode: 'B1', teachingClassType: 'XGXK', queryType: 'XGXK', submitType: 'XGXK', typeCode: '', teacherName: '示例教师', credit: 2, teachingPlace: '虚设地点', testClasses: [], capacity: 60, capacityKnown: true, people: 0, peopleKnown: true, selected: false, isConflict: false, conflictDesc: '', canSelect: true, isFull: false, limitGender: '', ...extra });
    return { ok: true, catalog: { schemaVersion: 1, kind: 'course-catalog', fetchedAt: '2026-12-29T02:00:00.000Z', term: '2026-2027学年 第2学期', batchCode: 'B1', batchName: '虚设第一轮预选', teachingClassType: 'XGXK', typeName: '通识选修课', campus: '2', campusName: '虚设校区', source: 'live-read', complete: true, truncated: false, incompleteReasons: [], total: 2, rows: [row('01009075', '日语I', '000123', { testTeachingClassId: '0099' }), row('01009268', '书法鉴赏', '000124')] } };
  }
}
const agentPath = require.resolve('../src/course-agent');
require.cache[agentPath] = { id: agentPath, filename: agentPath, loaded: true, exports: { CourseAgent: FakeCourseAgent } };

let runtimeDir;
let service;
let baseUrl;

async function request(pathname, options = {}) {
  const response = await fetch(baseUrl + pathname, {
    method: options.method || 'GET',
    headers: {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
      Connection: 'close',
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : null; } catch (_) { body = text; }
  return { status: response.status, body, headers: response.headers };
}

function pendingEntry(overrides = {}) {
  return {
    term: '2026-2027学年 第2学期',
    batchCode: 'B1',
    teachingClassId: 'TC-001',
    testTeachingClassId: '',
    courseNumber: 'DEMO-001',
    courseName: '示例课程甲',
    reason: '待核验',
    updatedAt: '2026-12-24T00:00:00.000Z',
    lastMessage: '',
    ...overrides,
  };
}

function courseListPayload(courses) {
  return { schemaVersion: 1, kind: 'course-list', courses };
}

before(async () => {
  runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-profiles-api-'));
  process.env.JNU_RUNTIME_DIR = runtimeDir;
  fs.writeFileSync(path.join(runtimeDir, 'state.json'), JSON.stringify({
    settings: { portal: 'graduate', snipMinSeconds: 20, snipMaxSeconds: 30, grabActionGapMs: 0 },
    courses: [{ id: 'legacy-1', courseNumber: 'LEG001', teachingClassId: '', mode: 'snip', status: 'queued' }],
    completed: [{ id: 'legacy-done', courseNumber: 'LEG001', mode: 'snip', status: 'selected', selectedAt: '2026-01-02T03:04:05.000Z', result: { courseName: '旧版完成课', alreadySelected: false } }],
  }), 'utf8');
  const { startServer } = require('../src/server');
  service = await startServer(0);
  baseUrl = `http://127.0.0.1:${service.port}`;
});

after(async () => {
  if (service) await service.shutdown();
  try { fs.rmSync(runtimeDir, { recursive: true, force: true }); } catch (_) {}
});

test('state keeps legacy data, exposes profile fields, dryRun default and enriched SSE', async () => {
  const initial = await request('/api/state');
  assert.equal(initial.status, 200);
  assert.equal(initial.body.activeProfileId, null);
  assert.equal(initial.body.profile, null);
  assert.deepEqual(initial.body.profiles, []);
  assert.equal(initial.body.settings.portal, 'standard');
  assert.equal(initial.body.settings.dryRun, true);
  assert.equal(initial.body.settings.maxAttempts, 8);
  assert.equal(initial.body.settings.baseBackoffMs, 1000);
  assert.equal(initial.body.settings.batchDeadlineAt, null);
  assert.equal(initial.body.courses[0].id, 'legacy-1');
  assert.equal(initial.body.completed[0].id, 'legacy-done');
  assert.ok(Array.isArray(initial.body.logs));

  const unconfirmedRealSubmission = await request('/api/settings', {
    method: 'PATCH',
    body: { portal: 'standard', snipMinSeconds: 20, snipMaxSeconds: 30, grabActionGapMs: 0, dryRun: false },
  });
  assert.equal(unconfirmedRealSubmission.status, 409);
  const patched = await request('/api/settings', {
    method: 'PATCH',
    body: { portal: 'standard', snipMinSeconds: 20, snipMaxSeconds: 30, grabActionGapMs: 0, dryRun: false, realSubmissionConfirmed: true },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.settings.dryRun, false);  const patchedAgain = await request('/api/settings', {
    method: 'PATCH',
    body: { portal: 'standard', snipMinSeconds: 20, snipMaxSeconds: 30, grabActionGapMs: 0 },
  });
  assert.equal(patchedAgain.status, 200);
  assert.equal(patchedAgain.body.settings.dryRun, false);
  const backToDryRun = await request('/api/settings', {
    method: 'PATCH',
    body: { portal: 'standard', snipMinSeconds: 20, snipMaxSeconds: 30, grabActionGapMs: 0, dryRun: true },
  });
  assert.equal(backToDryRun.body.settings.dryRun, true);
  const extended = await request('/api/settings', {
    method: 'PATCH',
    body: { portal: 'standard', snipMinSeconds: 20, snipMaxSeconds: 30, grabActionGapMs: 0, maxAttempts: 5, baseBackoffMs: 250, batchDeadlineAt: '2026-12-31T00:00:00.000Z' },
  });
  assert.equal(extended.status, 200);
  assert.equal(extended.body.settings.maxAttempts, 5);
  assert.equal(extended.body.settings.baseBackoffMs, 250);
  assert.equal(extended.body.settings.batchDeadlineAt, '2026-12-31T00:00:00.000Z');
  const clearedDeadline = await request('/api/settings', {
    method: 'PATCH',
    body: { portal: 'standard', snipMinSeconds: 20, snipMaxSeconds: 30, grabActionGapMs: 0, batchDeadlineAt: null },
  });
  assert.equal(clearedDeadline.body.settings.batchDeadlineAt, null);
  for (const bad of [
    { autoConfirm: 'false' },
    { dryRun: 'yes' }, { maxAttempts: 0 }, { baseBackoffMs: -1 }, { batchDeadlineAt: 'not-a-date' },
    { grabActionGapMs: -1 }, { grabActionGapMs: '' }, { grabActionGapMs: false },
  ]) {
    const rejected = await request('/api/settings', {
      method: 'PATCH',
      body: { portal: 'standard', snipMinSeconds: 20, snipMaxSeconds: 30, grabActionGapMs: 0, ...bad },
    });
    assert.equal(rejected.status, 400, JSON.stringify(bad));
  }

  const stream = await fetch(`${baseUrl}/api/events`, { headers: { Accept: 'text/event-stream', Connection: 'close' } });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  const first = await reader.read();
  const chunk = Buffer.from(first.value).toString('utf8');
  assert.match(chunk, /event: state/);
  assert.match(chunk, /\"activeProfileId\":null/);
  assert.match(chunk, /\"profiles\":\[\]/);
  await reader.cancel();
});

test('SSE 断开持续积压的客户端，重连可读最新状态', async () => {
  let stalled;
  service.server.once('request', (_, response) => { stalled = response; });
  const stream = await fetch(baseUrl + '/api/events');
  const reader = stream.body.getReader();
  await reader.read();
  stalled.cork();
  try {
    const state = { runtime: { message: 'x'.repeat(8192) } };
    for (let i = 0; i < 256; i++) service.agent.emit('state', state);
    assert.equal(stalled.destroyed, true);
  } finally {
    stalled.uncork();
    await reader.cancel().catch(() => {});
  }
  const fresh = await fetch(baseUrl + '/api/events');
  const next = fresh.body.getReader();
  assert.match(Buffer.from((await next.read()).value).toString(), /event: state/);
  await next.cancel();
});

test('profiles isolate tasks/completed, switching stops old engine and preserves pending records', async () => {
  const createdAlpha = await request('/api/profiles', {
    method: 'POST',
    body: { displayName: '样例甲', school: 'JNU', accountId: '0020241001' },
  });
  assert.equal(createdAlpha.status, 200);
  const alphaId = createdAlpha.body.profile.profileId;
  assert.equal(createdAlpha.body.activeProfileId, alphaId);
  assert.equal(createdAlpha.body.profile.maskedAccountId, '00****01');
  assert.ok(fs.existsSync(path.join(runtimeDir, 'profiles', alphaId, 'profile.json')));
  assert.ok(fs.existsSync(path.join(runtimeDir, 'profiles', alphaId, 'state.json')));

  const addedA = await request('/api/courses', { method: 'POST', body: { courseNumber: 'AAA201', teachingClassId: 'TC-A1', mode: 'snip' } });
  assert.equal(addedA.status, 200);
  const taskA = addedA.body.courses[0];
  assert.equal(taskA.courseNumber, 'AAA201');
  const maxOrder = await request('/api/courses', { method: 'POST', body: { courseNumber: 'AAA202', teachingClassId: 'TC-A2', mode: 'snip', order: 100000 } });
  assert.equal(maxOrder.status, 200, 'order accepts the documented upper bound');
  const orderedTask = maxOrder.body.courses.at(-1);
  assert.equal(orderedTask.order, 100000);
  assert.equal((await request('/api/courses/batch-delete', { method: 'POST', body: { ids: [orderedTask.id] } })).status, 200);
  const oversizedOrder = await request('/api/courses', { method: 'POST', body: { courseNumber: 'AAA203', teachingClassId: 'TC-A3', mode: 'snip', order: 100001 } });
  assert.equal(oversizedOrder.status, 400, 'order rejects values above the documented upper bound');
  service.store.state.completed = [{ id: 'done-a', courseNumber: 'AAA201', mode: 'snip', status: 'selected', selectedAt: '2026-12-24T00:00:00.000Z', result: { courseName: '示例课程甲', alreadySelected: false } }];
  service.store.save();

  const alphaProfile = service.store.getProfile(alphaId);
  const alphaWithPending = { ...alphaProfile, pendingVerifications: [pendingEntry({ teachingClassId: 'TC-A1', courseNumber: 'AAA201' })] };
  const preview = await request('/api/profiles/import/preview', { method: 'POST', body: { profile: alphaWithPending } });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.action, 'update');
  const applied = await request('/api/profiles/import', {
    method: 'POST',
    body: { profile: alphaWithPending, baseFingerprint: preview.body.baseFingerprint, confirm: true, activate: false },
  });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.profile.pendingVerifications.length, 1);

  service.agent.runtime.running = true;
  const createdBeta = await request('/api/profiles', {
    method: 'POST',
    body: { displayName: '样例乙', school: 'JNU', accountId: '0020241002' },
  });
  assert.equal(createdBeta.status, 200);
  assert.equal(service.agent.runtime.running, false, 'switching profiles must stop the old task engine first');
  const betaId = createdBeta.body.profile.profileId;
  assert.equal(createdBeta.body.activeProfileId, betaId);
  assert.deepEqual(createdBeta.body.courses, []);
  assert.deepEqual(createdBeta.body.completed, []);

  const addedB = await request('/api/courses', { method: 'POST', body: { courseNumber: 'BBB202', teachingClassId: 'TC-B1', mode: 'snip' } });
  assert.equal(addedB.status, 200);
  assert.equal(addedB.body.courses.length, 1);
  assert.equal(addedB.body.courses[0].courseNumber, 'BBB202');

  const backToAlpha = await request(`/api/profiles/${alphaId}/activate`, { method: 'POST', body: {} });
  assert.equal(backToAlpha.status, 200);
  assert.equal(backToAlpha.body.activeProfileId, alphaId);
  assert.deepEqual(backToAlpha.body.courses.map((c) => c.id), [taskA.id]);
  assert.deepEqual(backToAlpha.body.completed.map((c) => c.id), ['done-a']);
  assert.equal(backToAlpha.body.profile.pendingVerifications.length, 1);

  const list = await request('/api/profiles');
  assert.equal(list.status, 200);
  assert.equal(list.body.profiles.length, 2);
  assert.equal(JSON.stringify(list.body).includes('0020241001'), false);
  assert.equal(JSON.stringify(list.body).includes('0020241002'), false);

  const exported = await request(`/api/profiles/${alphaId}/export`);
  assert.equal(exported.status, 200);
  assert.equal(exported.body.fileName, `${alphaId}.json`);
  assert.equal(exported.body.profile.accountId, '0020241001');
  assert.equal(exported.body.profile.pendingVerifications.length, 1);
  assert.equal(exported.body.profile.courses.length, 0, 'profile courses are planner candidates, not runtime tasks');

  const backToBeta = await request('/api/profiles/activate', { method: 'POST', body: { profileId: betaId } });
  assert.equal(backToBeta.status, 200);
  assert.deepEqual(backToBeta.body.courses.map((c) => c.courseNumber), ['BBB202']);
  assert.deepEqual(backToBeta.body.completed, []);

  const legacy = await request('/api/profiles/default/activate', { method: 'POST', body: {} });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.activeProfileId, null);
  assert.equal(legacy.body.profile, null);
  assert.deepEqual(legacy.body.courses.map((c) => c.id), ['legacy-1']);

  assert.equal((await request(`/api/profiles/${crypto.randomUUID()}/activate`, { method: 'POST', body: {} })).status, 404);
  assert.equal((await request('/api/profiles/not-a-uuid/activate', { method: 'POST', body: {} })).status, 400);
});

test('profile import preview/apply validates identity and secrets, and preserves local pending records', async () => {
  const id = crypto.randomUUID();
  const baseProfile = {
    schemaVersion: 1, profileId: id, displayName: '导入样例', school: 'JNU', accountId: '00042',
    courses: [{ name: '示例课程甲', credits: 2, category: '虚构类别', group: '', status: '待修' }],
    plans: [],
    pendingVerifications: [pendingEntry()],
  };
  const preview = await request('/api/profiles/import/preview', { method: 'POST', body: { profile: baseProfile } });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.action, 'create');
  assert.notEqual(preview.body.profile.maskedAccountId, '00042');
  assert.equal(Object.hasOwn(preview.body.profile, 'accountId'), false);
  const listBefore = await request('/api/profiles');
  assert.equal(listBefore.body.profiles.some((p) => p.profileId === id), false);

  const unconfirmed = await request('/api/profiles/import', { method: 'POST', body: { profile: baseProfile } });
  assert.equal(unconfirmed.status, 400);
  const afterUnconfirmed = await request('/api/profiles');
  assert.equal(afterUnconfirmed.body.profiles.some((p) => p.profileId === id), false);

  const created = await request('/api/profiles/import', { method: 'POST', body: { profile: baseProfile, confirm: true } });
  assert.equal(created.status, 200);
  assert.equal(created.body.activeProfileId, id);
  assert.equal(created.body.profile.pendingVerifications.length, 1);

  const updatedProfile = {
    ...baseProfile,
    displayName: '导入样例2',
    courses: [{ name: '示例课程乙', credits: 3, category: '虚构类别', group: '', status: '待修' }],
    pendingVerifications: [pendingEntry({ teachingClassId: 'TC-002', courseName: '示例课程乙' })],
  };
  const updatePreview = await request('/api/profiles/import/preview', { method: 'POST', body: { profile: updatedProfile } });
  assert.equal(updatePreview.status, 200);
  assert.equal(updatePreview.body.action, 'update');
  assert.equal(updatePreview.body.pending.merged, 2);
  const stale = await request('/api/profiles/import', { method: 'POST', body: { profile: updatedProfile, baseFingerprint: 'wrong', confirm: true } });
  assert.equal(stale.status, 409);
  const applied = await request('/api/profiles/import', { method: 'POST', body: { profile: updatedProfile, baseFingerprint: updatePreview.body.baseFingerprint, confirm: true, activate: false } });
  assert.equal(applied.status, 200);
  const exported = await request(`/api/profiles/${id}/export`);
  assert.equal(exported.body.profile.displayName, '导入样例2');
  assert.deepEqual(exported.body.profile.courses.map((c) => c.name), ['示例课程乙']);
  assert.equal(new Set(exported.body.profile.pendingVerifications.map((p) => p.teachingClassId)).size, 2);

  const mismatch = await request('/api/profiles/import/preview', { method: 'POST', body: { profile: { ...updatedProfile, accountId: '99999' } } });
  assert.equal(mismatch.status, 409);
  assert.match(mismatch.body.error, /身份不一致/);
  const secret = await request('/api/profiles/import/preview', { method: 'POST', body: { profile: { ...updatedProfile, token: 'fake-token-1234567890' } } });
  assert.equal(secret.status, 400);
  assert.match(secret.body.error, /令牌|口令/);

  const edit = (profileId, accountId) => request('/api/profiles/' + profileId + '/account-id', {
    method: 'PATCH', body: { accountId, previousAccountId: '00042' },
  });
  for (const bad of ['', '123x', 123, '0'.repeat(21)]) assert.equal((await edit(id, bad)).status, 400);
  assert.equal((await edit(crypto.randomUUID(), '00099')).status, 409);
  const changed = await edit(id, ' 00099 ');
  assert.equal(changed.status, 200);
  assert.equal(changed.body.activeProfileId, id);
  assert.deepEqual(changed.body.profile, { ...applied.body.profile, accountId: '00099', maskedAccountId: '***99' });
  assert.equal((await edit(id, '00098')).status, 409, '旧窗口不能覆盖新学号');
  assert.deepEqual((await request('/api/profiles/' + id + '/export')).body.profile, { ...exported.body.profile, accountId: '00099' });
});

test('course-list import requires preview, confirmation and fresh fingerprint', async () => {
  const created = await request('/api/profiles', { method: 'POST', body: { displayName: '清单样例', accountId: '0020241001' } });
  assert.equal(created.status, 200);
  const id = created.body.activeProfileId;
  const setupProfile = { ...service.store.getProfile(id), pendingVerifications: [pendingEntry()] };
  const previewProfile = await request('/api/profiles/import/preview', { method: 'POST', body: { profile: setupProfile } });
  const savedProfile = await request('/api/profiles/import', { method: 'POST', body: { profile: setupProfile, baseFingerprint: previewProfile.body.baseFingerprint, confirm: true, activate: false } });
  assert.equal(savedProfile.status, 200);

  const payload = courseListPayload([
    { name: '示例课程甲', credits: 2, category: '虚构类别', group: '', status: '待修' },
    { name: '示例课程丙', credits: 1, category: '虚构类别', group: '', status: '待重修' },
  ]);
  const preview = await request('/api/profiles/active/course-list/preview', { method: 'POST', body: { payload } });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.added.length, 2);
  assert.ok(preview.body.baseFingerprint);
  const beforeApply = await request(`/api/profiles/${id}/export`);
  assert.deepEqual(beforeApply.body.profile.courses, []);

  const noConfirm = await request('/api/profiles/active/course-list/apply', { method: 'POST', body: { payload, baseFingerprint: preview.body.baseFingerprint } });
  assert.equal(noConfirm.status, 400);
  const stale = await request('/api/profiles/active/course-list/apply', { method: 'POST', body: { payload, baseFingerprint: 'stale', confirm: true } });
  assert.equal(stale.status, 409);
  const applied = await request('/api/profiles/active/course-list/apply', { method: 'POST', body: { payload, baseFingerprint: preview.body.baseFingerprint, confirm: true } });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.profile.courses.length, 2);
  assert.equal(applied.body.profile.pendingVerifications.length, 1);
  const exported = await request(`/api/profiles/${id}/export`);
  assert.deepEqual(exported.body.profile.courses.map((c) => c.name), ['示例课程甲', '示例课程丙']);

  const invalid = await request('/api/profiles/active/course-list/preview', { method: 'POST', body: { payload: courseListPayload([{ name: '示例课程丁', credits: 2, category: '虚构类别', group: '', status: '已通过' }]) } });
  assert.equal(invalid.status, 400);
  const extraField = await request('/api/profiles/active/course-list/preview', { method: 'POST', body: { payload: courseListPayload([{ name: '示例课程戊', credits: 2, category: '虚构类别', group: '', status: '待修', term: 'x' }]) } });
  assert.equal(extraField.status, 400);

  assert.equal((await request('/api/profiles/default/activate', { method: 'POST', body: {} })).status, 200);
  const noProfile = await request('/api/profiles/active/course-list/preview', { method: 'POST', body: { payload } });
  assert.equal(noProfile.status, 409);
});

test('pause/resume, atomic batch delete and completed history filters work over HTTP', async () => {
  const created = await request('/api/profiles', { method: 'POST', body: { displayName: '样例丙', accountId: '003' } });
  assert.equal(created.status, 200);
  const startAt = new Date(Date.now() + 3600_000).toISOString();
  await request('/api/courses', { method: 'POST', body: { courseNumber: 'AAA301', teachingClassId: 'TC-A3', mode: 'snip' } });
  await request('/api/courses', { method: 'POST', body: { courseNumber: 'BBB302', teachingClassId: 'TC-B3', mode: 'snip' } });
  await request('/api/courses', { method: 'POST', body: { courseNumber: 'CCC303', teachingClassId: 'TC-C3', mode: 'grab', startAt } });
  let state = (await request('/api/state')).body;
  assert.equal(state.courses.length, 3);
  const idA = state.courses.find((c) => c.courseNumber === 'AAA301').id;
  const idB = state.courses.find((c) => c.courseNumber === 'BBB302').id;
  const idC = state.courses.find((c) => c.courseNumber === 'CCC303').id;
  assert.equal(state.courses.find((c) => c.id === idC).status, 'scheduled');

  const pausedA = await request(`/api/courses/${idA}`, { method: 'PATCH', body: { paused: true } });
  assert.equal(pausedA.status, 200);
  let courseA = pausedA.body.courses.find((c) => c.id === idA);
  assert.equal(courseA.status, 'paused');
  assert.equal(courseA.nextCheckAt, 0);
  assert.equal(courseA.pausedFromStatus, 'queued');
  const resumedA = await request(`/api/courses/${idA}`, { method: 'PATCH', body: { paused: false } });
  courseA = resumedA.body.courses.find((c) => c.id === idA);
  assert.equal(courseA.status, 'queued');
  assert.equal(courseA.nextCheckAt, 0);
  assert.equal(Object.hasOwn(courseA, 'pausedFromStatus'), false);

  const pausedC = await request(`/api/courses/${idC}`, { method: 'PATCH', body: { paused: true } });
  assert.equal(pausedC.body.courses.find((c) => c.id === idC).status, 'paused');
  const resumedC = await request(`/api/courses/${idC}`, { method: 'PATCH', body: { paused: false } });
  const courseC = resumedC.body.courses.find((c) => c.id === idC);
  assert.equal(courseC.status, 'scheduled');
  assert.equal(courseC.nextCheckAt, Date.parse(startAt));

  assert.equal((await request(`/api/courses/${crypto.randomUUID()}`, { method: 'PATCH', body: { paused: true } })).status, 404);
  assert.equal((await request(`/api/courses/${idA}`, { method: 'PATCH', body: { paused: 'yes' } })).status, 400);

  const partial = await request('/api/courses/batch-delete', { method: 'POST', body: { ids: [idA, 'missing-task'] } });
  assert.equal(partial.status, 404);
  assert.deepEqual(partial.body.missingIds, ['missing-task']);
  state = (await request('/api/state')).body;
  assert.equal(state.courses.length, 3, 'atomic batch delete must not remove anything when an id is missing');
  assert.equal((await request('/api/courses/batch-delete', { method: 'POST', body: { ids: [] } })).status, 400);
  assert.equal((await request('/api/courses/batch-delete', { method: 'POST', body: { ids: 'x' } })).status, 400);
  const deleted = await request('/api/courses/batch-delete', { method: 'POST', body: { ids: [idA, idA, idB] } });
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.body.courses.map((c) => c.id), [idC]);
  assert.equal((await request('/api/state')).body.courses.length, 1);

  service.store.state.completed = [
    { id: 'done-1', courseNumber: 'AAA401', mode: 'snip', status: 'selected', selectedAt: '2026-12-01T10:00:00.000Z', result: { courseName: '示例课程甲', teacher: '样例教师甲', alreadySelected: false } },
    { id: 'done-2', courseNumber: 'BBB402', mode: 'grab', status: 'selected', selectedAt: '2026-12-02T10:00:00.000Z', result: { courseName: '示例课程乙', teacher: '样例教师乙', alreadySelected: true } },
    { id: 'done-3', courseNumber: 'CCC403', mode: 'snip', status: 'selected', selectedAt: '2026-12-03T10:00:00.000Z', result: { courseName: '示例课程丙', teacher: '样例教师丙', alreadySelected: false } },
    { id: 'done-4', courseNumber: 'DDD404', mode: 'snip', status: 'selected', selectedAt: '2026-12-04T10:00:00.000Z', result: { courseName: '示例课程丁', teacher: '样例教师丁', alreadySelected: false } },
  ];
  service.store.save();
  const all = await request('/api/completed');
  assert.equal(all.status, 200);
  assert.equal(all.body.total, 4);
  assert.equal(all.body.items.length, 4);
  const snipHistory = await request('/api/completed?mode=snip');
  assert.deepEqual(snipHistory.body.items.map((i) => i.id), ['done-1', 'done-3', 'done-4']);
  const selected = await request('/api/completed?status=selected');
  assert.deepEqual(selected.body.items.map((i) => i.id), ['done-1', 'done-3', 'done-4']);
  const already = await request('/api/completed?status=alreadySelected');
  assert.deepEqual(already.body.items.map((i) => i.id), ['done-2']);
  const byText = await request('/api/completed?q=' + encodeURIComponent('教师丙'));
  assert.deepEqual(byText.body.items.map((i) => i.id), ['done-3']);
  const byRange = await request('/api/completed?from=2026-12-02T00:00:00.000Z&to=2026-12-02T23:59:59.999Z');
  assert.deepEqual(byRange.body.items.map((i) => i.id), ['done-2']);
  const page = await request('/api/completed?limit=1&offset=1');
  assert.equal(page.body.total, 4);
  assert.deepEqual(page.body.items.map((i) => i.id), ['done-2']);
  for (const bad of ['mode=bad', 'status=bad', 'from=bad', 'to=bad', 'limit=0', 'offset=-1', 'from=2026-12-04&to=2026-12-01']) {
    assert.equal((await request('/api/completed?' + bad)).status, 400, bad);
  }
  const cleared = await request('/api/completed', { method: 'DELETE' });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body.completed, []);
  assert.equal((await request('/api/completed')).body.total, 0);
  assert.deepEqual(service.store.state.completed, []);
});

test('accepts confirmed task metadata with leading-zero strings, batch status actions and explicit clear-pending', async () => {
  const createdProfile = await request('/api/profiles', { method: 'POST', body: { displayName: '样例丁', accountId: '004' } });
  assert.equal(createdProfile.status, 200);
  const longCourseNumber = '0'.repeat(60) + '1234';
  const extended = await request('/api/courses', { method: 'POST', body: {
    courseNumber: longCourseNumber, teachingClassId: '000123', testTeachingClassId: '0099',
    mode: 'snip', term: '2026-2027学年 第2学期', batchCode: 'BATCH-01', courseName: '示例课程丁',
    teacher: '样例教师丁', place: '番禺教学大楼101室', confirmed: true, timeUnparseable: false,
    dryRun: true, maxAttempts: 3,
  } });
  assert.equal(extended.status, 200, JSON.stringify(extended.body));
  const task = extended.body.courses.find((c) => c.courseNumber === longCourseNumber);
  assert.ok(task);
  assert.equal(task.courseNumber.length, 64);
  assert.equal(task.teachingClassId, '000123');
  assert.equal(task.testTeachingClassId, '0099');
  assert.equal(task.hasTest, true);
  assert.equal(task.term, '2026-2027学年 第2学期');
  assert.equal(task.batchCode, 'BATCH-01');
  assert.equal(task.courseName, '示例课程丁');
  assert.equal(task.teacher, '样例教师丁');
  assert.equal(task.place, '番禺教学大楼101室');
  assert.equal(task.confirmed, true);
  assert.equal(task.timeUnparseable, false);
  assert.equal(task.dryRun, true);
  assert.equal(task.maxAttempts, 3);
  assert.equal(task.status, 'queued');

  const badBodies = [
    { courseNumber: 12345, mode: 'snip' },
    { courseNumber: 'A'.repeat(65), mode: 'snip' },
    { courseNumber: 'BAD ID', mode: 'snip' },
    { courseNumber: 'OK-1', teachingClassId: 12345, mode: 'snip' },
    { courseNumber: 'OK-1', teachingClassId: 'B'.repeat(65), mode: 'snip' },
    { courseNumber: 'OK-1', testTeachingClassId: 'BAD ID', mode: 'snip' },
    { courseNumber: 'OK-1', term: 123, mode: 'snip' },
    { courseNumber: 'OK-1', confirmed: 'yes', mode: 'snip' },
    { courseNumber: 'OK-1', hasTest: '0', mode: 'snip' },
    { courseNumber: 'OK-1', maxAttempts: 0, mode: 'snip' },
  ];
  for (const body of badBodies) {
    const rejected = await request('/api/courses', { method: 'POST', body: { mode: 'snip', ...body } });
    assert.equal(rejected.status, 400, JSON.stringify(body));
  }
  const boundary = await request('/api/courses', { method: 'POST', body: { courseNumber: 'A', teachingClassId: '000', mode: 'snip' } });
  assert.equal(boundary.status, 200);
  const boundaryTask = boundary.body.courses.find((c) => c.courseNumber === 'A');
  assert.equal(boundaryTask.teachingClassId, '000');

  const idA = task.id;
  const idB = boundaryTask.id;
  const paused = await request('/api/courses/batch-status', { method: 'POST', body: { ids: [idA, idB], action: 'pause' } });
  assert.equal(paused.status, 200);
  assert.deepEqual(paused.body.courses.map((c) => [c.id, c.status, c.nextCheckAt]), [[idA, 'paused', 0], [idB, 'paused', 0]]);
  const resumed = await request('/api/courses/batch-status', { method: 'POST', body: { ids: [idA, idB], action: 'resume' } });
  assert.equal(resumed.status, 200);
  assert.deepEqual(resumed.body.courses.map((c) => c.status), ['queued', 'queued']);
  const partialPause = await request('/api/courses/batch-status', { method: 'POST', body: { ids: [idA, 'missing'], action: 'pause' } });
  assert.equal(partialPause.status, 404);
  assert.equal((await request('/api/state')).body.courses.find((c) => c.id === idA).status, 'queued');
  assert.equal((await request('/api/courses/batch-status', { method: 'POST', body: { ids: [idA], action: 'delete' } })).status, 400);
  const aliasPause = await request('/api/courses/batch', { method: 'POST', body: { ids: [idA], action: 'pause' } });
  assert.equal(aliasPause.status, 200);
  assert.equal(aliasPause.body.courses.find((c) => c.id === idA).status, 'paused');

  const storedTask = service.store.state.courses.find((c) => c.id === idA);
  storedTask.status = 'paused';
  storedTask.pendingVerification = { reason: '结果待核验', updatedAt: '2026-12-24T00:00:00.000Z', teachingClassId: '000123', testTeachingClassId: '0099', term: '2026-2027学年 第2学期', batchCode: 'BATCH-01' };
  service.store.save();
  const verifyResponse = await request(`/api/courses/${idA}/verify`, { method: 'POST', body: {} });
  assert.equal(verifyResponse.status, 200);
  assert.equal(service.agent.lastVerify, idA);
  assert.equal((await request('/api/courses/not-found/verify', { method: 'POST', body: {} })).status, 404);
  const cleared = await request(`/api/courses/${idA}/clear-pending`, { method: 'POST', body: {} });
  assert.equal(cleared.status, 200);
  const clearedTask = cleared.body.courses.find((c) => c.id === idA);
  assert.equal(clearedTask.status, 'queued');
  assert.equal(clearedTask.nextCheckAt, 0);
  assert.equal(Object.hasOwn(clearedTask, 'pendingVerification'), false);
  assert.equal((await request('/api/courses/not-found/clear-pending', { method: 'POST', body: {} })).status, 404);
});

test('preset round trip preserves lab and demo restrictions and excludes book settings', async () => {
  const created = await request('/api/profiles', { method: 'POST', body: { displayName: '预设测试', accountId: '008' } });
  const profileId = created.body.activeProfileId;
  const target = { courseNumber: '001', courseName: '虚拟课程', teachingClassId: '002', teachingClassType: 'FANKC', mode: 'snip', credits: 2, dryRun: true, hasTest: true, needBook: '1', hasBook: true };
  const payload = { schemaVersion: 1, kind: 'selection-preset', name: '虚拟预设', term: 'T', batchCode: 'B', targets: [target] };
  const post = () => request('/api/presets/import', { method: 'POST', body: { profileId, payload, confirm: true } });
  assert.equal((await post()).status, 400);
  target.testTeachingClassId = '003';
  target.term = 'T2';
  assert.equal((await post()).status, 400, '跨学期目标不能被静默改写为预设学期');
  target.term = payload.term;
  target.mode = 'watch';
  const saved = await post();
  assert.equal(saved.status, 200);
  const exported = await request('/api/presets/' + saved.body.presetId + '/export');
  const presetId = saved.body.presetId;
  const select = id => request('/api/presets/selection/current', { method: 'PUT', body: { profileId, presetId: id } });
  assert.equal((await select(presetId)).status, 200);
  assert.equal((await select('missing')).status, 404);
  assert.equal((await request('/api/state')).body.catalogPresetId, presetId);
  const update = () => request('/api/presets/' + presetId, { method: 'PUT', body: { profileId, payload, expectedUpdatedAt: exported.body.preset.updatedAt } });
  assert.equal((await update()).status, 200);
  assert.equal((await update()).status, 409);
  assert.equal((await select('')).status, 200);
  assert.equal((await request('/api/state')).body.catalogPresetId, '');
  const row = exported.body.preset.targets[0];
  assert.equal(row.mode, 'snip');
  assert.equal(row.hasTest, true);
  assert.equal(row.testTeachingClassId, '003');
  assert.equal(row.dryRun, true);
  assert.equal(row.needBook, undefined);
  assert.equal(row.hasBook, undefined);
});

test('preset import keeps teacher and class time from legacy aliases and still rejects unknown credits', async () => {
  const created = await request('/api/profiles', { method: 'POST', body: { displayName: '预设别名字段', accountId: '0081' } });
  const profileId = created.body.activeProfileId;
  const legacy = { order: 1, mode: 'snip', courseNumber: '901', courseName: '旧档课程', teachingClassId: '902', teachingClassType: 'TJKC', credits: 2, teacher: '旧版教师', place: '1-16周 星期三 第3-4节 番禺B202' };
  const payload = name => ({ schemaVersion: 1, kind: 'selection-preset', name, term: 'T', batchCode: 'B', targets: [legacy] });
  const preview = await request('/api/presets/import/preview', { method: 'POST', body: { profileId, payload: payload('旧档别名') } });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.preset.targets[0].teacherName, '旧版教师', 'teacher 别名映射为 teacherName');
  assert.equal(preview.body.preset.targets[0].teachingPlace, '1-16周 星期三 第3-4节 番禺B202', 'place 别名映射为 teachingPlace');

  // 原有正数契约保持：缺失或 null 学分仍拒绝，不把未知当 0
  const noCredits = await request('/api/presets/import/preview', { method: 'POST', body: { profileId, payload: { ...payload('缺学分'), targets: [{ ...legacy, credits: null }] } } });
  assert.equal(noCredits.status, 400, '学分未知必须拒绝，不能按 0 保存');
  const negative = await request('/api/presets/import/preview', { method: 'POST', body: { profileId, payload: { ...payload('负数'), targets: [{ ...legacy, credits: -1 }] } } });
  assert.equal(negative.status, 400);
  // 缺失教师/时间不臆造（仍为空串）
  const bare = await request('/api/presets/import/preview', { method: 'POST', body: { profileId, payload: { ...payload('无额外字段'), targets: [{ ...legacy, teacher: undefined, place: undefined }] } } });
  assert.equal(bare.status, 200);
  assert.equal(bare.body.preset.targets[0].teacherName, '', '缺失教师不臆造');
  assert.equal(bare.body.preset.targets[0].teachingPlace, '', '缺失时间不臆造');

  // 同义学期写法（代码 vs 中文学期）不应被拒；真正跨学期仍然拒绝
  const sameTermPreview = await request('/api/presets/import/preview', { method: 'POST', body: { profileId, payload: {
    schemaVersion: 1, kind: 'selection-preset', name: '同义学期', term: '2026-2027学年 第1学期', batchCode: 'B',
    targets: [{ ...legacy, term: '2026-2027-1' }],
  } } });
  assert.equal(sameTermPreview.status, 200, '代码学期与中文学期按同一学期接受');
  const crossTermPreview = await request('/api/presets/import/preview', { method: 'POST', body: { profileId, payload: {
    schemaVersion: 1, kind: 'selection-preset', name: '跨学期', term: '2026-2027学年 第1学期', batchCode: 'B',
    targets: [{ ...legacy, term: '2026-2027学年 第2学期' }],
  } } });
  assert.equal(crossTermPreview.status, 400, '真正跨学期仍必须拒绝');
});


test('reconfirmation preserves the original task subset, checks stale IDs and consumes once', async () => {
  const created = await request('/api/profiles', { method: 'POST', body: { displayName: '预约测试', accountId: '007' } });
  const profileId = created.body.activeProfileId;
  const tasks = ['A', 'B'].map(id => ({ courseNumber: id, teachingClassId: id, mode: 'snip', hasTest: true }));
  const added = await request('/api/courses/batch-add', { method: 'POST', body: { profileId, tasks } });
  assert.equal(added.body.courses[0].hasTest, true);
  const taskIds = [added.body.courses[1].id];
  const scheduledAt = new Date(Date.now() + 60000).toISOString();
  const post = (route, body) => request('/api/appointment' + route, { method: 'POST', body: { profileId, confirm: true, ...body } });
  assert.equal((await post('', { taskIds, scheduledAt })).status, 200);
  service.store.state.appointment.status = 'expired-pending-confirm';
  const changed = await post('/reconfirm', { scheduledAt });
  assert.deepEqual(changed.body.appointment.taskIds, taskIds);
  service.store.state.appointment.status = 'expired-pending-confirm';
  const run = { runNow: true, appointmentId: changed.body.appointment.id };
  assert.equal((await post('/reconfirm', { ...run, appointmentId: 'stale' })).status, 409);
  assert.equal((await post('/reconfirm', { ...run, taskIds: added.body.courses.map(c => c.id) })).status, 409);
  service.store.state.courses[1].nextCheckAt = Date.now();
  assert.equal((await post('/reconfirm', run)).body.appointment.status, 'fired');
  assert.deepEqual(service.agent.lastStart, { taskIds });
  assert.equal((await post('/reconfirm', run)).status, 409);
  await request('/api/stop', { method: 'POST', body: {} });
});

test('live catalog read endpoints call the agent, save timestamped snapshots and validate profile/input', async t => {
  const created = await request('/api/profiles', { method: 'POST', body: { displayName: '样例己', accountId: '006' } });
  assert.equal(created.status, 200);
  const profileId = created.body.profile.profileId;
  const log = t.mock.method(service.agent, 'log');
  const failure = t.mock.method(service.agent, 'readCatalog', async () => ({
    ok: false, stage: 'query', error: '请先连接（模拟学校原文）',
  }));
  assert.equal((await request('/api/catalogs/read', { method: 'POST', body: { profileId, batchCode: 'B1' } })).status, 409);
  const message = log.mock.calls.at(-1).arguments[1];
  assert.match(message, /^导入目录 · 课程查询 · 学校提示请先连接（[0-9]+ ms）$/);
  failure.mock.restore();
  const ctxBeforeStart = await request('/api/catalogs/context', { method: 'POST', body: { profileId } });
  assert.equal(ctxBeforeStart.status, 409);
  assert.equal((await request('/api/start', { method: 'POST', body: {} })).status, 200);
  const ctx = await request('/api/catalogs/context', { method: 'POST', body: { profileId } });
  assert.equal(ctx.status, 200);
  assert.equal(ctx.body.context.batches[0].code, 'B1');
  assert.equal(ctx.body.context.campusName, '虚设校区');
  assert.equal(ctx.body.context.studentCode, undefined);
  for (const route of ['context', 'read']) {
    assert.equal((await request('/api/catalogs/' + route, { method: 'POST', body: {} })).status, 409);
  }
  assert.equal((await request('/api/catalogs/read', { method: 'POST', body: { profileId: 'other', batchCode: 'B1' } })).status, 409);
  assert.equal((await request('/api/catalogs/read', { method: 'POST', body: { profileId, batchCode: 12 } })).status, 400);
  assert.equal((await request('/api/catalogs/read', { method: 'POST', body: { profileId, batchName: 12 } })).status, 400);
  assert.equal((await request('/api/catalogs/read', { method: 'POST', body: { profileId, batchCode: '  ' } })).status, 400);
  assert.equal((await request('/api/catalogs/read', { method: 'POST', body: { profileId, batchCode: 'B2' } })).status, 409);
  const first = await request('/api/catalogs/read', { method: 'POST', body: { profileId, batchCode: 'B1', batchName: '虚设第一轮预选', teachingClassType: 'XGXK', campus: '2' } });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.fileName, 'catalog-20261229-100000.json');
  assert.equal(first.body.catalog.complete, true);
  assert.equal(first.body.catalog.rows.length, 2);
  assert.deepEqual(service.agent.lastCatalogArgs, { batchCode: 'B1', batchName: '虚设第一轮预选', teachingClassType: 'XGXK', campus: '2' });
  const firstFile = path.join(runtimeDir, 'profiles', profileId, 'catalogs', first.body.fileName);
  assert.ok(fs.existsSync(firstFile));
  const second = await request('/api/catalogs/read', { method: 'POST', body: { profileId, batchCode: 'B1', teachingClassType: 'XGXK' } });
  assert.equal(second.status, 200);
  assert.equal(second.body.fileName, 'catalog-20261229-100000-1.json');
  const list = await request('/api/catalogs');
  assert.equal(list.body.items.length, 2);
  const state = await request('/api/state');
  assert.equal(state.body.catalogs.length, 2);
  assert.equal((await request('/api/stop', { method: 'POST', body: {} })).status, 200);
});

test('snapshot summary fields stay consistent through preview, save, restart and profile switches without mixing profiles', async () => {
  const makeCatalog = ({ fetchedAt, batchCode, batchName, teachingClassType, typeName, count, complete, truncated, total, reasons }) => {
    const rows = Array.from({ length: count }, (_, i) => {
      const id = String(i + 1).padStart(4, '0');
      return {
        courseNumber: 'C' + id, courseName: '虚设课程' + id, teachingClassId: 'T' + id, testTeachingClassId: '',
        batchCode, teachingClassType, queryType: teachingClassType, submitType: teachingClassType === 'FLQXKC' ? 'QXKC' : teachingClassType, typeCode: '',
        teacherName: '示例教师' + (i % 9), credit: 2, teachingPlace: '虚设地点' + (i % 13), testClasses: [],
        capacity: 60, capacityKnown: true, people: i % 5, peopleKnown: true, selected: false, hasTest: false, isConflict: false, conflictDesc: '', canSelect: true, isFull: false, limitGender: '',
      };
    });
    return { schemaVersion: 1, kind: 'course-catalog', fetchedAt, term: '2026-2027学年 第2学期', batchCode, batchName, teachingClassType, typeName, campus: '2', campusName: '虚设校区', source: 'live-read', complete, truncated, incompleteReasons: reasons, total, rows };
  };
  const expectedA = { batchName: '虚设第一批次（完整89）', typeName: '通识选修课', rowCount: 89, complete: true, truncated: false, incompleteReasons: [], total: 89 };
  const reasonsB = ['结果超过单次上限 1000 条，已截断', '已读取 1000 个教学班，与服务端 totalCount 1200 不一致'];
  const expectedB = { batchName: '虚设第二批次（截断1000）', typeName: '方案内课程', rowCount: 1000, complete: false, truncated: true, incompleteReasons: reasonsB, total: 1200 };
  const checkSummary = (summary, expected, id, fileName) => {
    assert.ok(summary, 'summary exists');
    assert.equal(summary.batchName, expected.batchName);
    assert.equal(summary.typeName, expected.typeName);
    assert.equal(summary.rowCount, expected.rowCount);
    assert.equal(summary.complete, expected.complete);
    assert.equal(summary.truncated, expected.truncated);
    assert.deepEqual(summary.incompleteReasons, expected.incompleteReasons);
    assert.equal(summary.total, expected.total);
    if (id) assert.equal(summary.catalogId, id);
    if (fileName) assert.equal(summary.fileName, fileName);
  };
  const catA = makeCatalog({ fetchedAt: '2026-12-29T02:00:01.000Z', batchCode: 'BATCH-A89', batchName: expectedA.batchName, teachingClassType: 'XGXK', typeName: expectedA.typeName, count: 89, complete: true, truncated: false, total: 89, reasons: [] });
  const catB = makeCatalog({ fetchedAt: '2026-12-29T02:00:02.000Z', batchCode: 'BATCH-B1000', batchName: expectedB.batchName, teachingClassType: 'FANKC', typeName: expectedB.typeName, count: 1000, complete: false, truncated: true, total: 1200, reasons: reasonsB });

  const createdA = await request('/api/profiles', { method: 'POST', body: { displayName: '快照甲', accountId: '901' } });
  assert.equal(createdA.status, 200);
  const profileA = createdA.body.profile.profileId;
  for (const term of ['2026-2027-1', 0]) {
    catA.rows[0].term = term;
    const invalid = await request('/api/catalogs/import/preview', { method: 'POST', body: { payload: catA, profileId: profileA } });
    assert.equal(invalid.status, 400);
  }
  catA.rows[0].term = '2026-2027-2';
  const previewA = await request('/api/catalogs/import/preview', { method: 'POST', body: { payload: catA, profileId: profileA } });
  assert.equal(previewA.status, 200, JSON.stringify(previewA.body));
  checkSummary(previewA.body.summary, expectedA);
  assert.equal(previewA.body.payload.rows.length, 89);
  const importedA = await request('/api/catalogs/import', { method: 'POST', body: { payload: catA, confirm: true, profileId: profileA } });
  assert.equal(importedA.status, 200, JSON.stringify(importedA.body));
  const idA = importedA.body.catalogId;
  const fileNameA = importedA.body.fileName;
  assert.equal(fileNameA, 'catalog-20261229-100001.json');
  checkSummary(importedA.body.items.find(item => item.catalogId === idA), expectedA, idA, fileNameA);
  const stateA = await request('/api/state');
  const listA = await request('/api/catalogs');
  assert.equal(stateA.body.catalogs.length, 1);
  checkSummary(stateA.body.catalogs[0], expectedA, idA, fileNameA);
  assert.equal(listA.body.items.length, 1);
  checkSummary(listA.body.items[0], expectedA, idA, fileNameA);
  const detailA = await request('/api/catalogs/' + idA);
  assert.equal(detailA.status, 200);
  assert.equal(detailA.body.catalog.rows.length, 89);
  assert.equal(detailA.body.catalog.batchName, expectedA.batchName);
  assert.equal(detailA.body.catalog.typeName, expectedA.typeName);
  assert.ok(fs.existsSync(path.join(runtimeDir, 'profiles', profileA, 'catalogs', fileNameA)));

  const createdB = await request('/api/profiles', { method: 'POST', body: { displayName: '快照乙', accountId: '902' } });
  assert.equal(createdB.status, 200);
  const profileB = createdB.body.profile.profileId;
  const stateB0 = await request('/api/state');
  assert.equal(stateB0.body.activeProfileId, profileB);
  assert.deepEqual(stateB0.body.catalogs, []);
  assert.deepEqual((await request('/api/catalogs')).body.items, []);
  assert.equal((await request('/api/start', { method: 'POST', body: {} })).status, 200);
  const originalReadCatalog = service.agent.readCatalog;
  service.agent.readCatalog = async () => ({ ok: true, catalog: catB });
  let idB;
  let fileNameB;
  try {
    const readB = await request('/api/catalogs/read', { method: 'POST', body: { profileId: profileB, batchCode: 'BATCH-B1000', teachingClassType: 'FANKC' } });
    assert.equal(readB.status, 200, JSON.stringify(readB.body));
    idB = readB.body.catalogId;
    fileNameB = readB.body.fileName;
    assert.equal(fileNameB, 'catalog-20261229-100002.json');
    assert.equal(readB.body.catalog.rows.length, 1000);
    assert.deepEqual(readB.body.catalog.incompleteReasons, reasonsB);
    assert.equal(readB.body.items.length, 1);
    checkSummary(readB.body.items[0], expectedB, idB, fileNameB);
  } finally {
    service.agent.readCatalog = originalReadCatalog;
  }
  const stateB = await request('/api/state');
  const listB = await request('/api/catalogs');
  assert.equal(stateB.body.catalogs.length, 1);
  assert.notEqual(stateB.body.catalogs[0].catalogId, idA);
  checkSummary(stateB.body.catalogs[0], expectedB, idB, fileNameB);
  assert.equal(listB.body.items.length, 1);
  checkSummary(listB.body.items[0], expectedB, idB, fileNameB);
  const detailB = await request('/api/catalogs/' + idB);
  assert.equal(detailB.status, 200);
  assert.equal(detailB.body.catalog.rows.length, 1000);
  assert.deepEqual(detailB.body.catalog.incompleteReasons, reasonsB);
  assert.ok(fs.existsSync(path.join(runtimeDir, 'profiles', profileB, 'catalogs', fileNameB)));
  assert.equal(fs.existsSync(path.join(runtimeDir, 'profiles', profileA, 'catalogs', fileNameB)), false);

  const switchedBack = await request('/api/profiles/' + profileA + '/activate', { method: 'POST', body: {} });
  assert.equal(switchedBack.status, 200, JSON.stringify(switchedBack.body));
  const stateBackA = await request('/api/state');
  const listBackA = await request('/api/catalogs');
  assert.equal(stateBackA.body.activeProfileId, profileA);
  assert.equal(stateBackA.body.catalogs.length, 1);
  checkSummary(stateBackA.body.catalogs[0], expectedA, idA, fileNameA);
  assert.equal(listBackA.body.items.length, 1);
  assert.equal(listBackA.body.items.some(item => item.catalogId === idB), false);
  checkSummary(listBackA.body.items[0], expectedA, idA, fileNameA);

  await service.shutdown();
  for (const rel of ['../src/server', '../src/plan-library', '../src/store', '../src/profile', '../src/catalog-schema']) {
    try { delete require.cache[require.resolve(rel)]; } catch (_) {}
  }
  const freshServer = require('../src/server');
  service = await freshServer.startServer(0);
  baseUrl = 'http://127.0.0.1:' + service.port;
  const stateAfterRestart = await request('/api/state');
  const listAfterRestart = await request('/api/catalogs');
  assert.equal(stateAfterRestart.status, 200);
  assert.equal(stateAfterRestart.body.activeProfileId, profileA);
  assert.equal(stateAfterRestart.body.catalogs.length, 1);
  checkSummary(stateAfterRestart.body.catalogs[0], expectedA, idA, fileNameA);
  assert.equal(listAfterRestart.body.items.length, 1);
  checkSummary(listAfterRestart.body.items[0], expectedA, idA, fileNameA);
  const detailAfterRestart = await request('/api/catalogs/' + idA);
  assert.equal(detailAfterRestart.status, 200);
  assert.equal(detailAfterRestart.body.catalog.rows.length, 89);
  assert.deepEqual(detailAfterRestart.body.catalog.incompleteReasons, []);
  const switchedToBAfterRestart = await request('/api/profiles/' + profileB + '/activate', { method: 'POST', body: {} });
  assert.equal(switchedToBAfterRestart.status, 200, JSON.stringify(switchedToBAfterRestart.body));
  const stateAfterRestartB = await request('/api/state');
  const listAfterRestartB = await request('/api/catalogs');
  assert.equal(stateAfterRestartB.body.activeProfileId, profileB);
  assert.equal(stateAfterRestartB.body.catalogs.length, 1);
  checkSummary(stateAfterRestartB.body.catalogs[0], expectedB, idB, fileNameB);
  assert.equal(listAfterRestartB.body.items.length, 1);
  checkSummary(listAfterRestartB.body.items[0], expectedB, idB, fileNameB);
  const detailAfterRestartB = await request('/api/catalogs/' + idB);
  assert.equal(detailAfterRestartB.status, 200);
  assert.equal(detailAfterRestartB.body.catalog.rows.length, 1000);
  assert.deepEqual(detailAfterRestartB.body.catalog.incompleteReasons, reasonsB);
});

test('course field closure round-trips campus/isMajor/times through context and batch-add and exposes selected state', async () => {
  const created = await request('/api/profiles', { method: 'POST', body: { displayName: '字段闭环测试', accountId: '009911' } });
  assert.equal(created.status, 200);
  const profileId = created.body.profile.profileId;
  assert.equal(service.agent.store.activeProfileId, profileId);

  const origReadContext = service.agent.readCatalogContext;
  service.agent.readCatalogContext = async () => ({
    ok: true,
    context: { batches: [{ code: 'B-FIELD', isMajor: '0' }], campus: '3', campusName: '虚构校区三', isMajor: '0', serverTime: '2026-12-24 19:00:00' },
  });
  try {
    const ctx = await request('/api/catalogs/context', { method: 'POST', body: { profileId } });
    assert.equal(ctx.status, 200);
    assert.equal(ctx.body.context.isMajor, '0');
    assert.equal(ctx.body.context.campus, '3');
  } finally {
    service.agent.readCatalogContext = origReadContext;
  }

  const fields = {
    campus: '3', isMajor: '0',
    beginTime: '2026-12-29 10:00:00', endTime: '2026-12-29T12:00:00+08:00', serverTime: '2026-12-24T19:00:00+08:00',
  };
  const beforeCount = service.agent.store.state.courses.length;
  const bad = await request('/api/courses/batch-add', {
    method: 'POST',
    body: {
      profileId,
      tasks: [
        { courseNumber: 'CF1001', teachingClassId: 'TCF-1', mode: 'snip', courseName: '字段课甲', ...fields },
        { courseNumber: 'CF1002', teachingClassId: 'TCF-2', mode: 'snip', courseName: '字段课乙', isMajor: 0 },
      ],
    },
  });
  assert.equal(bad.status, 400, 'isMajor 非字符串必须拒绝');
  assert.equal(service.agent.store.state.courses.length, beforeCount, '批量校验失败不得部分落盘');

  const added = await request('/api/courses/batch-add', {
    method: 'POST',
    body: {
      profileId,
      tasks: [{ courseNumber: 'CF1001', teachingClassId: 'TCF-1', mode: 'snip', courseName: '字段课甲', ...fields, canSelect: true, isConflict: false, catalogComplete: true, alreadySelected: false }],
    },
  });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const stored = service.agent.store.state.courses.find(c => c.teachingClassId === 'TCF-1');
  assert.ok(stored);
  for (const [key, value] of Object.entries(fields)) assert.equal(stored[key], value, `任务持久化 ${key}`);
  const stateRes = await request('/api/state');
  const fromState = stateRes.body.courses.find(c => c.teachingClassId === 'TCF-1');
  assert.ok(fromState);
  for (const [key, value] of Object.entries(fields)) assert.equal(fromState[key], value, `state 返回 ${key}`);
  assert.equal(fromState.hasOwnProperty('canSelect'), false, '仅预检布尔不写入任务');
});

test('course field closure rejects non-string campus on single add without side effects', async () => {
  const stateBefore = await request('/api/state');
  const count = stateBefore.body.courses.length;
  const res = await request('/api/courses', { method: 'POST', body: { courseNumber: 'CF1002', teachingClassId: 'TCF-9', mode: 'snip', campus: 2 } });
  assert.equal(res.status, 400);
  assert.equal(service.agent.store.state.courses.length, count);
});

function createManualClock(initialMs) {
  let nowMs = initialMs;
  let nextId = 1;
  const pending = new Map();
  return {
    now: () => nowMs,
    setTimer(fn, ms) {
      const id = nextId++;
      pending.set(id, { fn, ms, dueAt: nowMs + Math.max(0, Number(ms) || 0) });
      return id;
    },
    clearTimer(id) { pending.delete(id); },
    nextCallback() { return pending.values().next().value.fn; },
    delays() { return Array.from(pending.values()).map(t => t.ms); },
    async fireNextAt(ms) {
      nowMs = ms;
      const first = Array.from(pending.entries()).sort((a, b) => a[1].dueAt - b[1].dueAt)[0];
      if (!first) return false;
      pending.delete(first[0]);
      await first[1].fn();
      return true;
    },
  };
}

async function setupClockAppointmentHarness(t, label) {
  const { appointmentTestHooks } = require('../src/server');
  const created = await request('/api/profiles', { method: 'POST', body: { displayName: label, accountId: '009912' } });
  assert.equal(created.status, 200);
  const profileId = created.body.profile.profileId;
  service.agent.runtime.running = false;
  service.agent.loopPromise = null;
  service.agent.store.state.settings.dryRun = true;
  service.agent.store.save();

  const added = await request('/api/courses/batch-add', {
    method: 'POST',
    body: {
      profileId,
      tasks: [
        { courseNumber: 'BUG08A', teachingClassId: 'TC-BUG08-A', mode: 'snip', courseName: '预约保护甲' },
        { courseNumber: 'BUG08B', teachingClassId: 'TC-BUG08-B', mode: 'snip', courseName: '预约保护乙' },
      ],
    },
  });
  assert.equal(added.status, 200);
  const subsetIds = [added.body.courses[0].id];
  const t0 = Date.parse('2026-12-25T12:00:00.000Z');
  const clock = createManualClock(t0);
  appointmentTestHooks.setClock({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const startCalls = [];
  const origStart = service.agent.start;
  service.agent.start = async options => { startCalls.push(options); };

  t.after(async () => {
    try { await request('/api/appointment/cancel', { method: 'POST', body: { profileId } }); } catch (_) {}
    service.agent.store.state.appointment = null;
    appointmentTestHooks.resetClock();
    service.agent.start = origStart;
  });

  return { appointmentTestHooks, profileId, subsetIds, allIds: added.body.courses.map(c => c.id), t0, clock, startCalls };
}

test('抢课组支持 99 个备选，重排后持久化，超限整组拒绝', async t => {
  const { profileId, t0 } = await setupClockAppointmentHarness(t, '备选上限');
  const tasks = Array.from({ length: 101 }, (_, index) => ({
    courseNumber: 'TEST', teachingClassId: 'ALT-' + index, mode: 'grab', term: 'T1',
    startAt: new Date(t0 + 60000).toISOString(), order: index + 1,
    ...(index ? { fallbackForOrder: 1 } : {}),
  }));
  const add = rows => request('/api/courses/batch-add', { method: 'POST', body: { profileId, tasks: rows } });
  const tooMany = await add(tasks);
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.body.error, /99/);
  assert.ok(!service.store.state.courses.some(row => row.courseNumber === 'TEST'));
  delete tasks[100].fallbackForOrder;
  const added = await add(tasks);
  assert.equal(added.status, 200);
  const byClass = new Map(added.body.courses.map(row => [row.teachingClassId, row]));
  const primary = byClass.get('ALT-0');
  assert.equal(primary.fallbackIds.length, 99);
  const update = fallbackIds => request('/api/courses/' + primary.id, { method: 'PATCH', body: { profileId, fallbackIds } });
  const reversed = primary.fallbackIds.slice().reverse();
  assert.equal((await update(reversed)).status, 200);
  const rejected = await update([...reversed, byClass.get('ALT-100').id]);
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /99/);
  const reopened = new (require('../src/store').Store)(path.join(runtimeDir, 'state.json'));
  const saved = new Map(reopened.state.courses.map(row => [row.id, row]));
  assert.deepEqual(saved.get(primary.id).fallbackIds, reversed);
  reversed.forEach((id, index) => assert.equal(saved.get(id).fallbackRank, index + 1));
});

test('整组切换模式核对档案和顺位，拒绝在途与已绑定原课，保存失败回滚并支持重载', async t => {
  const { profileId } = await setupClockAppointmentHarness(t, '整组转换');
  const startAt = new Date(Date.now() + 3600000).toISOString();
  const tasks = ['甲', '乙', '丙'].map((name, i) => ({ courseNumber: 'G' + i, courseName: name,
    teachingClassId: 'TC-' + i, mode: 'grab', startAt, term: 'T1', batchCode: 'B1' }));
  const added = await request('/api/courses/batch-add', { method: 'POST', body: { profileId, tasks } });
  assert.equal(added.status, 200);
  const [a, b, c] = tasks.map(task => added.body.courses.find(item => item.courseNumber === task.courseNumber).id);
  const pathA = '/api/courses/' + a;
  assert.equal((await request(pathA, { method: 'PATCH', body: { profileId, fallbackIds: [c, b] } })).status, 200);
  const groupIds = [a, c, b];
  const change = extra => request(pathA + '/mode', { method: 'PATCH', body: { profileId, mode: 'snip', groupIds, ...extra } });
  const members = groupIds.map(id => service.store.state.courses.find(item => item.id === id));
  for (const extra of [{ profileId: 'old' }, { groupIds: [a, b, c] }, { groupIds: [a, c] }]) assert.equal((await change(extra)).status, 409);
  members[2].submissionInFlight = true;
  assert.equal((await change()).status, 409);
  delete members[2].submissionInFlight;
  const save = service.store.save;
  let failedSave = false;
  service.store.save = () => { failedSave = true; throw new Error('模拟写入失败'); };
  try { assert.equal((await change()).status, 500); } finally { service.store.save = save; }
  assert.ok(failedSave);
  assert.deepEqual(members[0].fallbackIds, [c, b]);
  assert.ok(members.every(item => item.mode === 'grab' && !item.replacement));
  assert.equal((await change()).status, 200);
  const reload = () => new (require('../src/store').Store)(path.join(runtimeDir, 'state.json')).state.courses;
  const snip = reload();
  assert.deepEqual(groupIds.map(id => snip.find(item => item.id === id).replacement.rank), [1, 2, 3]);
  const reverse = { mode: 'grab', startAt };
  members[1].replacement.original = { teachingClassId: 'HELD' };
  assert.equal((await change(reverse)).status, 409);
  members[1].replacement.original = null;
  assert.equal((await change(reverse)).status, 200);
  assert.deepEqual(reload().find(item => item.id === a).fallbackIds, [c, b]);
});

test('学分和抢课分组随档案保存，阻止跨组、拆组预约与过时预约', async t => {
  const { profileId, t0, clock, startCalls } = await setupClockAppointmentHarness(t, '学分与备选');
  const scheduledAt = new Date(t0 + 60000).toISOString();
  const tasks = ['A', 'B', 'C', 'D', 'E'].map(id => ({
    courseNumber: id, teachingClassId: 'TC-' + id, mode: 'grab', startAt: scheduledAt,
    term: id === 'E' ? 'T2' : 'T1', credit: 2,
  }));
  const added = await request('/api/courses/batch-add', { method: 'POST', body: { profileId, tasks } });
  assert.equal(added.status, 200);
  const [a, b, c, d, e] = tasks.map(task => added.body.courses.find(row => row.teachingClassId === task.teachingClassId).id);
  const group = (id, fallbackIds) => request('/api/courses/' + id, { method: 'PATCH', body: { profileId, fallbackIds } });
  const settings = extra => request('/api/settings', { method: 'PATCH', body: {
    snipMinSeconds: 20, snipMaxSeconds: 30, profileId, creditTerm: 'T1', termCreditLimit: 20, termCredits: 15.25, ...extra,
  } });
  for (const extra of [{ creditTerm: '' }, { termCreditLimit: 0 }, { termCredits: -1 }, { termCredits: 2.123 }]) {
    assert.equal((await settings(extra)).status, 400);
  }
  assert.equal((await settings({ profileId: null })).status, 409);
  assert.equal((await settings()).status, 200);
  for (const ids of [[a], [b, b], [b, c, d, e], [e]]) assert.equal((await group(a, ids)).status, 400);
  assert.equal((await group(a, [c, b])).status, 200);
  assert.equal((await group(b, [d])).status, 400);
  // 学期写法不同但同属一个学期：备选分组必须能建立（代码学期 vs 中文学期）
  const mixedTasks = [
    { courseNumber: 'X1', teachingClassId: 'TC-X1', mode: 'grab', startAt: scheduledAt, term: '2026-2027-1', credit: 2 },
    { courseNumber: 'X2', teachingClassId: 'TC-X2', mode: 'grab', startAt: scheduledAt, term: '2026-2027学年 第1学期', credit: 2 },
  ];
  const mixed = await request('/api/courses/batch-add', { method: 'POST', body: { profileId, tasks: mixedTasks } });
  assert.equal(mixed.status, 200);
  const x1 = mixed.body.courses.find(row => row.teachingClassId === 'TC-X1').id;
  const x2 = mixed.body.courses.find(row => row.teachingClassId === 'TC-X2').id;
  assert.equal((await group(x1, [x2])).status, 200, '中文学期与代码学期视为同一学期，应允许合并备选组');
  assert.equal((await group(d, [b])).status, 400);
  assert.equal((await request('/api/courses/' + b, { method: 'PATCH', body: { mode: 'snip' } })).status, 409);
  assert.equal((await request('/api/courses/' + a, { method: 'DELETE' })).status, 409);
  const remove = ids => request('/api/courses/batch-delete', { method: 'POST', body: { ids } });
  for (const ids of [[a, b, d], [b, c], [c]]) assert.equal((await remove(ids)).status, 409);
  assert.ok(service.store.state.courses.some(item => item.id === d));
  const reopened = new (require('../src/store').Store)(path.join(runtimeDir, 'state.json'));
  assert.equal(reopened.state.settings.termCredits, 15.25);
  assert.deepEqual(reopened.state.courses.find(row => row.id === a).fallbackIds, [c, b]);
  assert.equal(reopened.state.courses.find(row => row.id === b).fallbackRank, 2);
  const schedule = taskIds => request('/api/appointment', {
    method: 'POST', body: { profileId, confirm: true, taskIds, scheduledAt },
  });
  assert.equal((await schedule([a, c])).status, 409);
  assert.equal((await schedule([b])).status, 409);
  assert.equal((await schedule([a, b, c])).status, 200);
  assert.equal((await settings({ termCredits: 16 })).status, 200);
  await clock.fireNextAt(t0 + 60000);
  assert.equal(startCalls.length, 0);
  assert.equal(service.store.state.appointment.status, 'expired-pending-confirm');
  const pending = service.store.state.courses.find(row => row.id === b);
  pending.submissionInFlight = true;
  assert.equal((await request('/api/courses/' + b + '/clear-pending', { method: 'POST', body: {} })).status, 409);
  assert.equal(pending.submissionInFlight, true);
  delete pending.submissionInFlight;
  pending.pendingVerification = { reason: '待核验' };
  assert.equal((await remove([a, b, c])).status, 409);
  assert.equal((await group(a, [])).status, 409);
  assert.equal((await request('/api/courses/' + a, { method: 'PATCH', body: { paused: false } })).status, 409);
  assert.equal((await request('/api/courses/batch-status', { method: 'POST', body: { action: 'resume', ids: [a, c] } })).status, 409);
  assert.equal((await settings()).status, 409);
  delete pending.pendingVerification;
  assert.equal((await group(a, [])).status, 200);
  pending.verifyBeforeRetry = true;
  assert.equal((await request('/api/courses/' + b, { method: 'PATCH', body: { mode: 'snip' } })).status, 409);
  delete pending.verifyBeforeRetry;
  assert.equal(service.store.state.courses.find(row => row.id === b).status, 'paused');
  assert.equal((await settings({ creditTerm: '', termCreditLimit: null, termCredits: null })).status, 200);
  assert.equal((await group(a, [b, c, d])).status, 200);
  const removed = await remove([d, b, a, c, e]);
  assert.equal(removed.status, 200);
  assert.ok(removed.body.courses.every(item => ![a, b, c, d, e].includes(item.id)));
});

test('旧模式预约快照可以核对，任务变更仍然失效', async t => {
  const { profileId, subsetIds, t0, clock, startCalls } = await setupClockAppointmentHarness(t, '旧模式预约');
  const scheduledAt = new Date(t0 + 60000).toISOString();
  const response = await request('/api/appointment', {
    method: 'POST', body: { profileId, confirm: true, taskIds: subsetIds, scheduledAt, mode: 'watch' },
  });
  assert.equal(response.status, 200);
  const { courses, settings, appointment } = service.store.state;
  const { dryRun, portal } = settings;
  const { nextCheckAt, ...task } = courses[0];
  const tasks = [{ ...task, mode: 'watch' }];
  appointment.snapshot = crypto.createHash('sha256').update(JSON.stringify({ tasks, dryRun, portal })).digest('hex');
  assert.deepEqual((await request('/api/appointment')).body.problems, []);
  assert.equal(courses[0].mode, 'snip');
  courses[0].courseName += '变更';
  assert.equal((await request('/api/appointment')).body.problems[0].code, 'snapshot_changed');
  await clock.fireNextAt(t0 + 60000);
  assert.equal(startCalls.length, 0);
});

test('预约不接受全部暂停的范围，自动确认设置变化时要求重新确认', async t => {
  const { profileId, subsetIds, t0, clock, startCalls } = await setupClockAppointmentHarness(t, '预约执行条件');
  const scheduledAt = new Date(t0 + 60000).toISOString();
  const schedule = () => request('/api/appointment', {
    method: 'POST', body: { profileId, confirm: true, taskIds: subsetIds, scheduledAt },
  });
  const change = action => request('/api/courses/batch-status', { method: 'POST', body: { ids: subsetIds, action } });
  assert.equal((await change('pause')).status, 200);
  assert.equal((await schedule()).status, 409);
  assert.equal((await change('resume')).status, 200);
  assert.equal((await schedule()).status, 200);
  const changed = await request('/api/settings', {
    method: 'PATCH', body: { snipMinSeconds: 20, snipMaxSeconds: 30, autoConfirm: false },
  });
  assert.equal(changed.status, 200);
  await clock.fireNextAt(t0 + 60000);
  assert.equal(startCalls.length, 0);
  assert.equal(service.store.state.appointment.status, 'expired-pending-confirm');
});

test('appointment scheduler segments long waits, never fires early on clock rollback and fires once within late tolerance', async t => {
  const { appointmentTestHooks, profileId, subsetIds, t0, clock, startCalls } = await setupClockAppointmentHarness(t, '预约分段回拨');
  const segmentMaxMs = appointmentTestHooks.policy.segmentMaxMs;
  const targetMs = t0 + 20 * 3600_000; // 20 小时后的长预约

  const created = await request('/api/appointment', {
    method: 'POST',
    body: { profileId, confirm: true, taskIds: subsetIds, scheduledAt: new Date(targetMs).toISOString() },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.deepEqual(clock.delays(), [segmentMaxMs], '超过分段上限的长定时必须分段挂载，而非单次 20 小时 setTimeout');

  // 单段定时正常走过 1 小时但离目标仍很远：重新分段且不触发
  assert.equal(await clock.fireNextAt(t0 + segmentMaxMs), true);
  assert.equal(startCalls.length, 0);
  assert.deepEqual(clock.delays(), [segmentMaxMs]);

  // 模拟时钟回拨：定时器回调触发时墙钟只到目标前 10 秒，绝不能提前触发
  assert.equal(await clock.fireNextAt(targetMs - 10_000), true);
  assert.equal(startCalls.length, 0, '时钟回拨/未到点回调不得提前执行预约');
  assert.equal(clock.delays().length, 1);
  assert.ok(clock.delays()[0] <= 10_000 && clock.delays()[0] >= 20, `剩余 10 秒应按实际剩余重挂，实际 ${clock.delays()[0]}`);

  // 准点到点（容差内迟到 5 秒）：正常触发一次，只带原任务子集与档案
  assert.equal(await clock.fireNextAt(targetMs + 5_000), true);
  assert.equal(startCalls.length, 1, '容差内到点应触发一次');
  assert.deepEqual(startCalls[0], { taskIds: subsetIds });
  const after = (await request('/api/appointment')).body.appointment;
  assert.equal(after.status, 'fired');
  assert.equal(after.profileId, profileId);
  assert.deepEqual(after.taskIds, subsetIds);
  assert.equal(service.agent.store.state.settings.dryRun, true);

  assert.deepEqual(clock.delays(), []);
});

test('a stale appointment callback cannot detach the replacement timer before cancellation', async t => {
  const { clock, profileId, subsetIds, startCalls, t0 } = await setupClockAppointmentHarness(t, '预约改期取消');
  const schedule = seconds => request('/api/appointment', {
    method: 'POST',
    body: { profileId, confirm: true, taskIds: subsetIds, scheduledAt: new Date(t0 + seconds * 1000).toISOString() },
  });
  assert.equal((await schedule(60)).status, 200);
  const staleCallback = clock.nextCallback();
  const replacement = await schedule(120);
  assert.equal(replacement.status, 200);
  await staleCallback();
  assert.deepEqual(clock.delays(), [120_000]);
  const cancelled = await request('/api/appointment/cancel', {
    method: 'POST', body: { profileId, appointmentId: replacement.body.appointment.id },
  });
  assert.equal(cancelled.status, 200);
  assert.deepEqual(clock.delays(), []);
  assert.equal(startCalls.length, 0);
});

test('appointment sleeping far past target converts to expired-pending-confirm instead of catch-up run and reconfirms once', async t => {
  const { clock, profileId, subsetIds, allIds, startCalls, t0 } = await setupClockAppointmentHarness(t, '预约休眠过期');
  const targetMs = t0 + 60_000;
  const created = await request('/api/appointment', {
    method: 'POST',
    body: { profileId, confirm: true, taskIds: subsetIds, scheduledAt: new Date(targetMs).toISOString() },
  });
  assert.equal(created.status, 200);
  const appointmentId = created.body.appointment.id;

  // 系统休眠/时钟前跳：到点后 2 小时才唤醒回调
  assert.equal(await clock.fireNextAt(targetMs + 2 * 3600_000), true);
  assert.equal(startCalls.length, 0, '休眠迟到 2 小时不得自动补跑');
  const overdue = (await request('/api/appointment')).body.appointment;
  assert.equal(overdue.status, 'expired-pending-confirm');
  assert.equal(overdue.profileId, profileId);
  assert.deepEqual(overdue.taskIds, subsetIds, '过期转换保留原任务子集');
  assert.match(overdue.note || '', /不自动补跑/);

  // 本人重确认立即执行：沿用原子集与演练设置，且只消费一次
  const reconfirmBody = { profileId, confirm: true, appointmentId, runNow: true };
  const ok = await request('/api/appointment/reconfirm', { method: 'POST', body: reconfirmBody });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.appointment.status, 'fired');
  assert.equal(startCalls.length, 1);
  assert.deepEqual(startCalls[0], { taskIds: subsetIds });
  assert.equal(service.agent.store.state.settings.dryRun, true);
  assert.ok(allIds.length > subsetIds.length);

  const again = await request('/api/appointment/reconfirm', { method: 'POST', body: reconfirmBody });
  assert.equal(again.status, 409, '已 fired 的预约不得二次消费');
  assert.equal(startCalls.length, 1);
});

test('appointment cancel, mismatched cancel ID and changed snapshot block stale or altered firing', async t => {
  const { clock, profileId, subsetIds, startCalls, t0 } = await setupClockAppointmentHarness(t, '预约取消保护');
  const targetMs = t0 + 60_000;
  const created = await request('/api/appointment', {
    method: 'POST',
    body: { profileId, confirm: true, taskIds: subsetIds, scheduledAt: new Date(targetMs).toISOString() },
  });
  const appointmentId = created.body.appointment.id;

  const wrongCancel = await request('/api/appointment/cancel', { method: 'POST', body: { profileId, appointmentId: 'wrong-id' } });
  assert.equal(wrongCancel.status, 409);
  assert.ok(clock.delays().length > 0, '错误 appointmentId 不得取消有效预约');

  const cancelled = await request('/api/appointment/cancel', { method: 'POST', body: { profileId, appointmentId } });
  assert.equal(cancelled.status, 200);
  assert.equal(clock.delays().length, 0, '取消后定时器必须清理');

  // 任务或演练设置变化后旧快照不匹配 -> 转待确认而不直接执行
  const second = await request('/api/appointment', {
    method: 'POST',
    body: { profileId, confirm: true, taskIds: subsetIds, scheduledAt: new Date(targetMs + 10_000).toISOString() },
  });
  assert.equal(second.status, 200);
  service.agent.store.state.settings.dryRun = true;
  service.agent.store.state.courses = service.agent.store.state.courses.map(c => c.id === subsetIds[0] ? { ...c, courseName: '预约保护甲-已改名' } : c);
  await clock.fireNextAt(targetMs + 10_000);
  assert.equal(startCalls.length, 0, '执行条件变化不得静默触发');
  assert.equal(service.agent.store.state.appointment.status, 'expired-pending-confirm');
  assert.deepEqual(service.agent.store.state.appointment.taskIds, subsetIds);
});

test('批量删除目录只删本档案明确传入的快照，校验失败整体不生效且不动预设', async () => {
  const created = await request('/api/profiles', { method: 'POST', body: { displayName: '批删目录', accountId: '931' } });
  assert.equal(created.status, 200);
  const profileId = created.body.activeProfileId;
  const dir = path.join(runtimeDir, 'profiles', profileId, 'catalogs');
  const ids = [];
  const files = [];
  assert.equal((await request('/api/start', { method: 'POST', body: {} })).status, 200);
  try {
    for (let i = 0; i < 3; i += 1) {
      const read = await request('/api/catalogs/read', { method: 'POST', body: { profileId, batchCode: 'B1' } });
      assert.equal(read.status, 200, JSON.stringify(read.body));
      ids.push(read.body.catalogId);
      files.push(read.body.fileName);
    }
  } finally {
    await request('/api/stop', { method: 'POST', body: {} });
  }
  assert.equal(new Set(ids).size, 3);
  assert.equal(new Set(files).size, 3);
  for (const name of files) assert.ok(fs.existsSync(path.join(dir, name)), '导入的三份目录都应落盘');
  const preset = { schemaVersion: 1, kind: 'selection-preset', name: '批删预设', term: 'T', batchCode: 'B', targets: [
    { courseNumber: '001', courseName: '虚拟课程', teachingClassId: '002', teachingClassType: 'FANKC', mode: 'snip', credits: 2, dryRun: true, hasTest: false, term: 'T' },
  ] };
  assert.equal((await request('/api/presets/import', { method: 'POST', body: { profileId, payload: preset, confirm: true } })).status, 200);

  const del = body => request('/api/catalogs/batch-delete', { method: 'POST', body });
  // 参数校验：非数组、空、重复、非字符串、缺确认、跨档案都应被挡下
  assert.equal((await del({ profileId, catalogIds: 'x', confirm: true })).status, 400);
  assert.equal((await del({ profileId, catalogIds: [], confirm: true })).status, 400);
  assert.equal((await del({ profileId, catalogIds: [ids[0], ids[0]], confirm: true })).status, 400);
  assert.equal((await del({ profileId, catalogIds: [ids[0], 12], confirm: true })).status, 400);
  assert.equal((await del({ profileId, catalogIds: [ids[0], '  '], confirm: true })).status, 400);
  assert.equal((await del({ profileId, catalogIds: ids, confirm: false })).status, 400);
  assert.equal((await del({ profileId: 'other', catalogIds: ids, confirm: true })).status, 409);
  // 原子：有一个 ID 不存在时整体不删
  assert.equal((await del({ profileId, catalogIds: [ids[0], 'not-a-catalog'], confirm: true })).status, 404);
  assert.equal((await request('/api/catalogs')).body.items.length, 3);
  for (const name of files) assert.ok(fs.existsSync(path.join(dir, name)), '校验失败不得删除任何文件');

  // 文件归属：同名文件内容已换成别的快照 ID 时不能删（防误删新文件）
  const target = path.join(dir, files[0]);
  const original = fs.readFileSync(target, 'utf8');
  const hijacked = JSON.parse(original);
  hijacked.catalogId = 'other-catalog-id';
  fs.writeFileSync(target, JSON.stringify(hijacked), 'utf8');
  assert.equal((await del({ profileId, catalogIds: [ids[0]], confirm: true })).status, 409);
  assert.ok(fs.existsSync(target), '归属不符的文件不得删除');
  fs.writeFileSync(target, original, 'utf8');

  // 正常删除两份，只删传入的
  const removed = await del({ profileId, catalogIds: [ids[0], ids[2]], confirm: true });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.deepEqual(removed.body.items.map(item => item.catalogId), [ids[1]]);
  assert.equal(fs.existsSync(path.join(dir, files[0])), false);
  assert.equal(fs.existsSync(path.join(dir, files[2])), false);
  assert.equal(fs.existsSync(path.join(dir, files[1])), true);
  assert.equal((await request('/api/presets')).body.items.length, 1, '批量删目录不得影响预设');

  // 重启后列表与磁盘仍然一致
  await service.shutdown();
  for (const rel of ['../src/server', '../src/plan-library', '../src/store', '../src/profile', '../src/catalog-schema']) {
    try { delete require.cache[require.resolve(rel)]; } catch (_) {}
  }
  const freshServer = require('../src/server');
  service = await freshServer.startServer(0);
  baseUrl = 'http://127.0.0.1:' + service.port;
  const afterRestart = await request('/api/catalogs');
  assert.deepEqual(afterRestart.body.items.map(item => item.catalogId), [ids[1]]);
  assert.equal((await request('/api/presets')).body.items.length, 1);

  // 部分失败：模拟系统拒绝删除（文件被占用等）——必须报出已删/失败数量、按磁盘刷新列表，且不回显文件名或路径
  assert.equal((await request('/api/start', { method: 'POST', body: {} })).status, 200);
  const extra = await request('/api/catalogs/read', { method: 'POST', body: { profileId, batchCode: 'B1' } });
  await request('/api/stop', { method: 'POST', body: {} });
  assert.equal(extra.status, 200, JSON.stringify(extra.body));
  const extraId = extra.body.catalogId;
  const extraFile = extra.body.fileName;
  const realUnlink = fs.unlinkSync;
  let unlinkCalls = 0;
  fs.unlinkSync = target => {
    unlinkCalls += 1;
    if (unlinkCalls === 2) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    return realUnlink(target);
  };
  let partial;
  try {
    partial = await del({ profileId, catalogIds: [ids[1], extraId], confirm: true });
  } finally {
    fs.unlinkSync = realUnlink;
  }
  assert.equal(partial.status, 500, JSON.stringify(partial.body));
  assert.match(partial.body.error || '', /已删除 1 份，失败 1 份/);
  assert.equal((partial.body.error || '').includes(extraFile), false, '错误信息不得回显文件名');
  assert.equal((partial.body.error || '').includes(dir), false, '错误信息不得回显路径');
  assert.deepEqual((await request('/api/catalogs')).body.items.map(item => item.catalogId), [extraId], '失败后列表要按磁盘刷新，只剩未删掉的那份');
  assert.equal(fs.existsSync(path.join(dir, extraFile)), true);

  // 全删最后一份：目录清空、预设保留
  const cleared = await del({ profileId, catalogIds: [extraId], confirm: true });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.deepEqual(cleared.body.items, []);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal((await request('/api/presets')).body.items.length, 1, '全删目录也不得动预设');
});

test('预约区分抢课与蹲课：模式必须有效、只限该模式任务，旧版混合预约保持兼容', async t => {
  const { profileId, allIds, t0, clock, startCalls } = await setupClockAppointmentHarness(t, '预约模式');
  const at = new Date(t0 + 60_000).toISOString();
  const grab = await request('/api/courses/batch-add', { method: 'POST', body: { profileId, tasks: [
    { courseNumber: 'MODER1', teachingClassId: 'TC-MODER1', mode: 'grab', startAt: at },
    { courseNumber: 'MODER2', teachingClassId: 'TC-MODER2', mode: 'grab', startAt: at },
  ] } });
  assert.equal(grab.status, 200, JSON.stringify(grab.body));
  // batch-add 返回的是整个任务列表，按教学班号取新增的抢课任务
  const grabIds = ['TC-MODER1', 'TC-MODER2'].map(classId => grab.body.courses.find(item => item.teachingClassId === classId).id);
  const snipIds = allIds;
  assert.equal(grabIds.length, 2);
  assert.equal(snipIds.length, 2);
  const post = body => request('/api/appointment', { method: 'POST', body: { profileId, confirm: true, scheduledAt: at, ...body } });
  const current = async () => (await request('/api/appointment')).body.appointment;

  // 1) 非法模式直接拒绝（含显式 null / 空串 / 非字符串），且不落库
  for (const bad of ['both', null, '', 0]) {
    assert.equal((await post({ mode: bad })).status, 400, '非法模式应被拒绝：' + JSON.stringify(bad));
  }
  assert.equal(await current(), null, '非法模式不得静默退化成混合预约');

  // 2) 跨模式 taskIds 拒绝，且一份都不建
  assert.equal((await post({ mode: 'grab', taskIds: [grabIds[0], snipIds[0]] })).status, 409);
  assert.equal(await current(), null);
  assert.equal((await post({ mode: 'snip', taskIds: [grabIds[0]] })).status, 409);
  assert.equal(await current(), null);
  assert.equal((await post({ mode: 'grab', taskIds: ['not-a-task'] })).status, 409);

  // 3) 不传 ids 时只限定该模式；一次仅保留一份预约（后建覆盖）
  const grabOnly = await post({ mode: 'grab' });
  assert.equal(grabOnly.status, 200, JSON.stringify(grabOnly.body));
  assert.deepEqual(grabOnly.body.appointment.taskIds, grabIds);
  assert.equal(grabOnly.body.appointment.mode, 'grab');
  const snipOnly = await post({ mode: 'snip' });
  assert.equal(snipOnly.status, 200, JSON.stringify(snipOnly.body));
  assert.deepEqual(snipOnly.body.appointment.taskIds, snipIds);
  assert.equal(snipOnly.body.appointment.mode, 'snip');
  const alias = await post({ mode: 'garb' });
  assert.equal(alias.status, 200);
  assert.deepEqual(alias.body.appointment.taskIds, grabIds);
  assert.equal(alias.body.appointment.mode, 'grab');

  // 4) 不传 mode：保持旧行为（可混合、可只选子集）
  const legacy = await post({});
  assert.equal(legacy.status, 200, JSON.stringify(legacy.body));
  assert.deepEqual(legacy.body.appointment.taskIds.slice().sort(), [...grabIds, ...snipIds].sort());
  assert.equal('mode' in legacy.body.appointment, false, '旧语义不写入 mode');
  const legacySubset = await post({ taskIds: [snipIds[0]] });
  assert.equal(legacySubset.status, 200);
  assert.deepEqual(legacySubset.body.appointment.taskIds, [snipIds[0]]);

  // 5) 触发时把模式一并交给引擎
  assert.equal((await post({ mode: 'grab' })).status, 200);
  assert.equal(await clock.fireNextAt(t0 + 60_000), true);
  assert.deepEqual(startCalls.at(-1), { taskIds: grabIds, mode: 'grab' });

  // 6) 过期重确认沿用原范围与模式，改模式被拒
  const at2 = new Date(t0 + 180_000).toISOString();
  const snipLater = await request('/api/appointment', { method: 'POST', body: { profileId, confirm: true, scheduledAt: at2, mode: 'snip' } });
  assert.equal(snipLater.status, 200, JSON.stringify(snipLater.body));
  assert.equal(await clock.fireNextAt(t0 + 180_000 + 2 * 3_600_000), true);
  const overdue = await current();
  assert.equal(overdue.status, 'expired-pending-confirm');
  const reconfirm = extra => request('/api/appointment/reconfirm', { method: 'POST', body: { profileId, confirm: true, appointmentId: overdue.id, runNow: true, ...extra } });
  assert.equal((await reconfirm({ mode: 'grab' })).status, 409);
  const reconfirmed = await reconfirm({});
  assert.equal(reconfirmed.status, 200, JSON.stringify(reconfirmed.body));
  assert.deepEqual(startCalls.at(-1), { taskIds: snipIds, mode: 'snip' });
});

test('reorder 与快速插入排序、预约失配告警、目录不一致告警都按契约工作', async () => {
  const created = await request('/api/profiles', { method: 'POST', body: { displayName: '排序与告警', accountId: '009933' } });
  assert.equal(created.status, 200);
  const profileId = created.body.activeProfileId;
  const tasks = ['A', 'B', 'C'].map(id => ({ courseNumber: 'C' + id, teachingClassId: 'TC-' + id, mode: 'snip', courseName: '虚构' + id, batchCode: 'B1' }));
  const added = await request('/api/courses/batch-add', { method: 'POST', body: { profileId, tasks } });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const ids = added.body.courses.map(c => c.id);
  assert.equal((await request('/api/courses/' + ids[0], { method: 'PATCH', body: { profileId, order: 9 } })).status, 200);
  assert.equal((await request('/api/courses/' + ids[0], { method: 'PATCH', body: { profileId, order: 0 } })).status, 400);
  const reordered = await request('/api/courses/reorder', { method: 'POST', body: { profileId, ids: [ids[2], ids[0], ids[1]] } });
  assert.equal(reordered.status, 200, JSON.stringify(reordered.body));
  const orderById = Object.fromEntries(reordered.body.courses.map(c => [c.id, c.order]));
  assert.deepEqual([orderById[ids[2]], orderById[ids[0]], orderById[ids[1]]], [1, 2, 3]);
  assert.equal((await request('/api/courses/reorder', { method: 'POST', body: { profileId, ids: [ids[0], ids[0]] } })).status, 400);
  assert.equal((await request('/api/courses/reorder', { method: 'POST', body: { profileId, ids: [ids[0], 'nope'] } })).status, 409);
  const at = new Date(Date.now() + 3600_000).toISOString();
  const appt = await request('/api/appointment', { method: 'POST', body: { profileId, confirm: true, scheduledAt: at, taskIds: ids.slice() } });
  assert.equal(appt.status, 200, JSON.stringify(appt.body));
  let got = await request('/api/appointment');
  assert.deepEqual(got.body.problems, []);
  assert.equal((await request('/api/courses/' + ids[1], { method: 'DELETE' })).status, 200);
  got = await request('/api/appointment');
  assert.ok(got.body.problems.some(p => p.code === 'missing_tasks'), JSON.stringify(got.body.problems));
  const dir = path.join(runtimeDir, 'profiles', profileId, 'catalogs');
  fs.mkdirSync(dir, { recursive: true });
  const catalog = { schemaVersion: 1, kind: 'course-catalog', fetchedAt: '2026-12-29T00:00:00.000Z', batchCode: 'B1', rows: [{ teachingClassId: 'TC-A', testTeachingClassId: '', courseNumber: 'NEW-CA', courseName: '新名A' }] };
  fs.writeFileSync(path.join(dir, 'catalog-test.json'), JSON.stringify(catalog), 'utf8');
  const check = await request('/api/courses/catalog-check?profileId=' + profileId);
  assert.equal(check.status, 200, JSON.stringify(check.body));
  assert.equal(check.body.staleCount, 1, JSON.stringify(check.body.items));
  assert.equal(check.body.items[0].teachingClassId, 'TC-A');
  assert.deepEqual(check.body.items[0].mismatches.map(m => m.field), ['courseNumber', 'courseName']);
  assert.equal((await request('/api/courses/catalog-check?profileId=other')).status, 409);
});

test('建档必须填写本人学号（仅作与登录学号核对的提示，不拦截发送）', async () => {
  const missing = await request('/api/profiles', { method: 'POST', body: { displayName: '缺学号' } });
  assert.equal(missing.status, 400);
  assert.match(missing.body.error || '', /请填写本人学号/);
  const bad = await request('/api/profiles', { method: 'POST', body: { displayName: '乱填', accountId: 'abc' } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error || '', /纯数字/);
  const ok = await request('/api/profiles', { method: 'POST', body: { displayName: '本人', accountId: '2024101762' } });
  assert.equal(ok.status, 200);
});

test('PATCH /api/profiles/:id/info 原子更新昵称/学校/学号并做三旧值并发保护，兼容 /account-id', async () => {
  const created = await request('/api/profiles', { method: 'POST', body: { displayName: '并发原名', accountId: '00012345', activate: true } });
  assert.equal(created.status, 200);
  const pid = service.store.activeProfileId;
  await request('/api/profiles', { method: 'POST', body: { displayName: '其他档案', accountId: '00099999', activate: false } });
  const pidOther = service.store.listProfiles().find(p => p.displayName === '其他档案').profileId;
  assert.equal(service.store.activeProfileId, pid);

  let cur = service.store.profile;
  cur = service.store._writeProfile({
    ...cur,
    courses: [{ name: '保留清单课', credits: 2, category: '公选', group: '', status: '待修' }],
    pendingVerifications: [pendingEntry({ teachingClassId: 'TC-KEEP' })],
  });
  service.store.profile = cur;

  const closedBefore = service.agent.academicCloseCount;
  const baseBody = { previousDisplayName: cur.displayName, previousSchool: cur.school, previousAccountId: cur.accountId };
  service.agent.selectionSessions.set(service.store.state, {});
  const ok = await request('/api/profiles/' + pid + '/info', {
    method: 'PATCH',
    body: { ...baseBody, displayName: '改后昵称', school: 'JNU', accountId: '00667788' },
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.profile.displayName, '改后昵称');
  assert.equal(ok.body.profile.accountId, '00667788');
  assert.equal(service.agent.academicCloseCount, closedBefore + 1, '修改学号后关闭旧教务页面');
  assert.equal(service.agent.selectionSessions.has(service.store.state), false, '修改学号后清理旧已选记录');
  const disk = service.store.getProfile(pid);
  assert.equal(disk.displayName, '改后昵称');
  assert.equal(disk.school, 'JNU');
  assert.equal(disk.accountId, '00667788');
  assert.equal(disk.profileId, pid, 'profileId 不变');
  assert.equal(disk.courses.length, 1);
  assert.equal(disk.pendingVerifications.length, 1, '既有待核验记录不受 /info 影响');

  for (const stale of [{ previousDisplayName: '并发原名' }, { previousSchool: '旧学校' }, { previousAccountId: '00012345' }]) {
    const conflict = await request('/api/profiles/' + pid + '/info', {
      method: 'PATCH',
      body: {
        previousDisplayName: '改后昵称', previousSchool: 'JNU', previousAccountId: '00667788',
        ...stale, displayName: '不应写入', school: 'JNU', accountId: '00111111',
      },
    });
    assert.equal(conflict.status, 409, '旧值不符必须 409: ' + JSON.stringify(stale));
  }
  assert.equal(service.store.getProfile(pid).accountId, '00667788', '409 后原文件未改');
  assert.equal(service.agent.academicCloseCount, closedBefore + 1, '冲突请求保留当前教务页面');

  const otherPatch = await request('/api/profiles/' + pidOther + '/info', {
    method: 'PATCH',
    body: { previousDisplayName: '其他档案', previousSchool: 'JNU', previousAccountId: '00099999', displayName: 'X', school: 'JNU', accountId: '00111111' },
  });
  assert.equal(otherPatch.status, 409, '非当前激活档案拒绝修改');

  for (const bad of [{ displayName: '' }, { school: '  ' }, { accountId: 'abc' }, { previousAccountId: 12345 }]) {
    const res = await request('/api/profiles/' + pid + '/info', {
      method: 'PATCH',
      body: { previousDisplayName: '改后昵称', previousSchool: 'JNU', previousAccountId: '00667788', displayName: '改后昵称', school: 'JNU', accountId: '00667788', ...bad },
    });
    assert.equal(res.status, 400, '非法输入必须 400: ' + JSON.stringify(bad));
  }

  const legacy = await request('/api/profiles/' + pid + '/account-id', {
    method: 'PATCH', body: { previousAccountId: '00667788', accountId: '00778899' },
  });
  assert.equal(legacy.status, 200);
  assert.equal(service.store.getProfile(pid).accountId, '00778899');
  assert.equal(service.store.getProfile(pid).displayName, '改后昵称');
});


test('学分上限按规范学期分档保存、同学期覆盖并随档案隔离', async t => {
  t.after(async () => {
    try { await request('/api/profiles/activate', { method: 'POST', body: { profileId: 'default' } }); } catch (_) {}
  });
  const makeProfile = async (name, accountId) => {
    const created = await request('/api/profiles', { method: 'POST', body: { displayName: name, accountId } });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    return created.body.activeProfileId;
  };
  const saveCredit = (profileId, creditTerm, termCreditLimit, termCredits) => request('/api/settings', {
    method: 'PATCH',
    body: { snipMinSeconds: 20, snipMaxSeconds: 30, profileId, creditTerm, termCreditLimit, termCredits },
  });
  const p1 = await makeProfile('学分上限甲', '009910');
  assert.equal((await saveCredit(p1, '2026-2027学年 第2学期', 22, 3)).status, 200);
  let state = await request('/api/state');
  assert.deepEqual(state.body.settings.termCreditLimits, [{ term: '2026-2027-2', termCreditLimit: 22 }]);
  assert.equal((await saveCredit(p1, '2026-2027学年 第一学期', 20, 0)).status, 200);
  state = await request('/api/state');
  assert.deepEqual(state.body.settings.termCreditLimits, [
    { term: '2026-2027-2', termCreditLimit: 22 },
    { term: '2026-2027-1', termCreditLimit: 20 },
  ]);
  assert.equal((await saveCredit(p1, '2026-2027学年 第2学期', 24.5, 4)).status, 200);
  state = await request('/api/state');
  assert.deepEqual(state.body.settings.termCreditLimits, [
    { term: '2026-2027-2', termCreditLimit: 24.5 },
    { term: '2026-2027-1', termCreditLimit: 20 },
  ], '同学期重复核对应覆盖最高可选学分，不得出现重复学期');
  assert.equal((await saveCredit(p1, '', null, null)).status, 200);
  state = await request('/api/state');
  assert.deepEqual(state.body.settings.termCreditLimits, [
    { term: '2026-2027-2', termCreditLimit: 24.5 },
    { term: '2026-2027-1', termCreditLimit: 20 },
  ], '清空当前学分设置不得删除已保存的学期上限历史');
  const p2 = await makeProfile('学分上限乙', '009911');
  assert.equal((await saveCredit(p2, '2026-2027-2', 18.5, 1)).status, 200);
  state = await request('/api/state');
  assert.deepEqual(state.body.settings.termCreditLimits, [{ term: '2026-2027-2', termCreditLimit: 18.5 }], '新档案不继承其他档案历史');
  assert.equal((await request('/api/profiles/activate', { method: 'POST', body: { profileId: p1 } })).status, 200);
  state = await request('/api/state');
  assert.deepEqual(state.body.settings.termCreditLimits, [
    { term: '2026-2027-2', termCreditLimit: 24.5 },
    { term: '2026-2027-1', termCreditLimit: 20 },
  ], '切回原档案恢复自己的上限列表');
  const reopened = new (require('../src/store').Store)(path.join(runtimeDir, 'state.json'));
  assert.deepEqual(reopened.state.settings.termCreditLimits, [
    { term: '2026-2027-2', termCreditLimit: 24.5 },
    { term: '2026-2027-1', termCreditLimit: 20 },
  ], '重新加载后仍保留分档上限');
});

test('外框颜色只写本机设置，切档、重启沿用，拒绝非法色号与越界颜色', async t => {
  const { Store } = require('../src/store');
  const reload = () => new Store(path.join(runtimeDir, 'state.json'));
  const save = body => request('/api/appearance', { method: 'PUT', body });
  const initial = { color: '#f9fafb', unrestricted: false };
  assert.deepEqual((await request('/api/state')).body.appearance, initial);
  const dark = { color: '#0011aa', unrestricted: true };
  assert.deepEqual((await save({ color: '#0011AA', unrestricted: true, profileId: 'bogus' })).body, dark);
  for (const body of [{ ...dark, unrestricted: false }, { ...dark, unrestricted: 'yes' },
    { ...dark, color: '#fff' }, { ...dark, color: 'inherit' }, { color: '#ffdede', unrestricted: false },
    { color: '#e2edf8', unrestricted: false }]) {
    assert.equal((await save(body)).status, 400);
  }
  const switched = await request('/api/profiles/activate', { method: 'POST', body: { profileId: 'default' } });
  assert.equal(switched.status, 200);
  assert.deepEqual(switched.body.appearance, dark);
  assert.deepEqual(reload().appearance, dark);
  for (const swatch of require('../public/lib/appearance').SWATCHES) {
    const choice = { color: swatch.color, unrestricted: false };
    assert.deepEqual((await save(choice)).body, choice);
  }
  const light = { color: '#e3edf7', unrestricted: false };
  assert.deepEqual((await save(light)).body, light);
  const write = t.mock.method(service.store, '_writeAtomic', () => { throw new Error('模拟写入失败'); });
  assert.throws(() => service.store.saveAppearance(dark), /模拟写入失败/);
  write.mock.restore();
  assert.deepEqual(service.store.appearance, light);
  assert.deepEqual(reload().appearance, light);
  assert.equal((await save(initial)).status, 200);
  assert.deepEqual(reload().appearance, initial);
});

test('预设整组替换蹲课入队：需本人确认，按顺位绑定且失败零落盘', async t => {
  const { profileId } = await setupClockAppointmentHarness(t, '预设替换组');
  const rows = [
    { courseNumber: 'REP', mode: 'snip', term: 'T1', batchCode: 'B1', teachingClassId: 'R-1' },
    { courseNumber: 'REP', mode: 'snip', term: 'T1', batchCode: 'B1', teachingClassId: 'R-2', fallbackForOrder: 1 },
    { courseNumber: 'REP', mode: 'snip', term: 'T1', batchCode: 'B1', teachingClassId: 'R-3', fallbackForOrder: 1 },
  ];
  const add = extra => request('/api/courses/batch-add', { method: 'POST', body: { profileId, tasks: rows, ...extra } });
  const count = () => service.store.state.courses.filter(item => item.courseNumber === 'REP').length;
  const missing = await add({});
  assert.equal(missing.status, 409, JSON.stringify(missing.body));
  assert.match(missing.body.error, /确认/);
  assert.equal(count(), 0, '未确认时不落盘');
  const mismatch = await add({ confirmReplacement: true, tasks: rows.map((row, index) => (index ? { ...row, batchCode: 'B2' } : row)) });
  assert.ok(mismatch.status >= 400, JSON.stringify(mismatch.body));
  assert.match(mismatch.body.error, /学期|批次|班号/);
  assert.equal(count(), 0, '跨批次整组失败零落盘');
  const ok = await add({ confirmReplacement: true });
  assert.equal(ok.status, 200);
  const created = ok.body.courses.filter(item => item.courseNumber === 'REP').sort((a, b) => a.replacement.rank - b.replacement.rank);
  assert.deepEqual(created.map(item => item.replacement.rank), [1, 2, 3]);
  assert.equal(new Set(created.map(item => item.replacement.group)).size, 1);
  assert.ok(created.every(item => item.replacement.original === null && !item.fallbackForOrder));
});

test('历次成绩随档案保存：成功整体替换、失败保留旧档、学号不符与损坏不串档', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { profileId } = await setupClockAppointmentHarness(t, '成绩存档');
  const file = path.join(service.store.profilesDir, profileId, 'grades.json');
  const attemptsA = [{ term: '2024-2025-2', courseCode: 'A1', courseName: '甲课', credits: 3, score: '88', passed: true }];
  const attemptsB = [{ term: '2025-2026-1', courseCode: 'B1', courseName: '乙课', credits: 2, score: '90', passed: true }];
  let next = { ok: true, attempts: attemptsA, termScope: 'all' };
  service.agent.readGradeHistory = async () => next;
  const read = extra => request('/api/grade-history', { method: 'POST', body: { profileId, ...extra } });
  assert.equal((await read({ accountId: '别的学号', preferSaved: true })).status, 409);
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8'));

  const first = await read({});
  assert.equal(first.status, 200);
  assert.ok(first.body.savedAt);
  assert.deepEqual(first.body.attempts.map(item => item.courseCode), ['A1']);
  assert.equal(saved().profileId, profileId);
  assert.deepEqual(saved().attempts.map(item => item.courseCode), ['A1']);

  next = { ok: false, error: '模拟读取失败' };
  assert.equal((await read({})).status, 409);
  const kept = await read({ preferSaved: true });
  assert.equal(kept.body.source, 'local');
  assert.deepEqual(kept.body.attempts.map(item => item.courseCode), ['A1'], '失败不改动上次成功结果');

  next = { ok: true, attempts: attemptsB, termScope: 'all' };
  assert.equal((await read({})).status, 200);
  assert.deepEqual(saved().attempts.map(item => item.courseCode), ['B1'], '新结果整体替换旧结果');
  assert.equal(saved().attempts.length, 1, '不追加旧行');
  assert.equal((await read({ preferSaved: true })).body.attempts[0].courseCode, 'B1');

  const schoolOnly = { ok: true, attempts: [{ term: '2025-2026-1', courseCode: 'S1', courseName: '校课', credits: 1 }] };
  next = schoolOnly;
  fs.writeFileSync(file, JSON.stringify({ profileId, accountId: '别的学号', savedAt: new Date().toISOString(), attempts: attemptsA }), 'utf8');
  const foreign = await read({ preferSaved: true });
  assert.equal(foreign.body.source, 'empty', '学号不符的存档当没有记录');
  assert.deepEqual(foreign.body.attempts, [], '本地空态不返回别人的成绩');
  assert.equal((await read({})).status, 200);
  assert.deepEqual(saved().attempts.map(item => item.courseCode), ['S1'], '随后按需读取并写回本人学号');
  assert.equal(saved().accountId, service.store.profile.accountId);

  fs.writeFileSync(file, '{ 坏掉的 JSON', 'utf8');
  next = { ok: false, error: '模拟读取失败' };
  assert.equal((await read({ preferSaved: true })).body.source, 'empty', '损坏存档按没有记录处理');
  assert.equal(fs.readFileSync(file, 'utf8'), '{ 坏掉的 JSON', '损坏文件不被改写或删除');
});

test('部分或未知范围成绩不覆盖完整存档，响应与内存均返回保留的完整存档行并附原因', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { profileId } = await setupClockAppointmentHarness(t, '成绩范围保护');
  const file = path.join(service.store.profilesDir, profileId, 'grades.json');
  const fullRows = [
    { term: '2024-2025-1', courseCode: 'F1', courseName: '全量甲', credits: 3, score: '88', passed: true },
    { term: '2024-2025-2', courseCode: 'F2', courseName: '全量乙', credits: 2, score: '90', passed: true },
  ];
  const partialRows = [{ term: '2025-2026-1', courseCode: 'P1', courseName: '本期丙', credits: 2, score: '85', passed: true }];
  service.agent.readGradeHistory = async () => ({ ok: true, attempts: fullRows, termScope: 'all' });
  const read = extra => request('/api/grade-history', { method: 'POST', body: { profileId, ...extra } });
  assert.equal((await read({})).status, 200);

  for (const termScope of ['current', 'recent', 'unknown', undefined]) {
    service.agent.readGradeHistory = async () => ({ ok: true, attempts: partialRows, ...(termScope ? { termScope } : {}) });
    const res = await read({});
    assert.equal(res.status, 200, String(termScope));
    assert.equal(res.body.archiveKept, true, String(termScope));
    assert.match(res.body.archiveNote || '', /已保留上一次完整存档/, String(termScope));
    assert.deepEqual(res.body.attempts.map(item => item.courseCode), ['F1', 'F2'], `返回保留的完整存档行而非部分行（${termScope}）`);
    assert.equal(res.body.termScope, 'all', '返回行对应的范围与存档一致');
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(onDisk.attempts.map(item => item.courseCode), ['F1', 'F2'], '磁盘完整存档未被部分覆盖');
    assert.equal(onDisk.termScope, 'all');
    const local = await read({ preferSaved: true });
    assert.deepEqual(local.body.attempts.map(item => item.courseCode), ['F1', 'F2']);
  }
});
