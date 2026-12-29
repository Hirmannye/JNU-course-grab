const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store');
const model = require('../src/profile');

function tempStore(seedState) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-profile-store-'));
  const filePath = path.join(directory, 'state.json');
  if (seedState !== undefined) fs.writeFileSync(filePath, JSON.stringify(seedState), 'utf8');
  return { directory, filePath, store: new Store(filePath) };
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

function validProfile(overrides = {}) {
  return {
    schemaVersion: 1,
    profileId: crypto.randomUUID(),
    displayName: '样例甲',
    school: 'JNU',
    accountId: '0020241001',
    courses: [{ name: '示例课程甲', credits: 2, category: '虚构类别', group: '', status: '待修' }],
    plans: [],
    ...overrides,
  };
}

test('keeps legacy state.json as default workspace and recovers old tasks and completions', () => {
  const { directory, filePath, store } = tempStore({
    settings: { portal: 'graduate', watchMinSeconds: 25, watchMaxSeconds: 35, rushActionGapMs: 0 },
    courses: [{ id: 'legacy-1', courseNumber: 'AAA111', mode: 'watch', status: 'queued' }],
    completed: [{ id: 'old-done', courseNumber: 'DONE001', mode: 'watch', status: 'selected', selectedAt: '2026-01-02T03:04:05.000Z', result: { courseName: '旧版完成课' } }],
  });
  try {
    assert.equal(store.activeProfileId, null);
    assert.equal(store.profile, null);
    assert.equal(store.state.settings.portal, 'standard');
    assert.equal(store.state.settings.dryRun, true);
    assert.equal(store.state.courses[0].id, 'legacy-1');
    assert.equal(store.state.completed[0].id, 'old-done');
    assert.deepEqual(store.listProfiles(), []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('creates profiles and keeps tasks, completions and pending verifications separated per profile', () => {
  const { directory, filePath } = tempStore({
    settings: { portal: 'standard' },
    courses: [{ id: 'legacy-1', courseNumber: 'LEG001', mode: 'watch', status: 'queued' }],
    completed: [],
  });
  try {
    const store = new Store(filePath);
    const alpha = store.createProfile({ displayName: '样例甲', accountId: '0020241001' });
    const beta = store.createProfile({ displayName: '样例乙', accountId: '0020241002' });
    assert.match(alpha.profileId, model.UUID_RE);
    assert.ok(fs.existsSync(path.join(directory, 'profiles', alpha.profileId, 'profile.json')));
    assert.ok(fs.existsSync(path.join(directory, 'profiles', alpha.profileId, 'state.json')));
    const listed = store.listProfiles();
    assert.equal(listed.length, 2);
    assert.equal(listed.find((p) => p.profileId === alpha.profileId).maskedAccountId, '00****01');
    assert.equal(JSON.stringify(listed).includes('0020241001'), false);

    const alphaPending = validProfile({ ...alpha, pendingVerifications: [pendingEntry()] });
    const preview = store.previewProfileImport(alphaPending);
    assert.equal(preview.ok, true);
    const applied = store.applyProfileImport(alphaPending, { confirmed: true, baseFingerprint: preview.baseFingerprint });
    assert.equal(applied.ok, true, (applied.errors || []).join('；'));
    assert.equal(applied.profile.pendingVerifications.length, 1);

    store.activateProfile(alpha.profileId);
    const reloadedAlpha = store.profile;
    assert.equal(reloadedAlpha.pendingVerifications.length, 1);
    store.state.courses.push({ id: 'task-a', courseNumber: 'AAA201', mode: 'watch', status: 'queued' });
    store.state.completed.push({ id: 'done-a', courseNumber: 'AAA201', mode: 'watch', status: 'selected', selectedAt: '2026-12-24T00:00:00.000Z' });
    store.save();

    store.activateProfile(beta.profileId);
    assert.deepEqual(store.state.courses, []);
    assert.deepEqual(store.state.completed, []);
    store.state.courses.push({ id: 'task-b', courseNumber: 'BBB202', mode: 'watch', status: 'queued' });
    store.state.completed.push({ id: 'done-b', courseNumber: 'BBB202', mode: 'watch', status: 'selected', selectedAt: '2026-12-24T01:00:00.000Z' });
    store.save();

    assert.throws(() => store.updateAccountId(alpha.profileId, alpha.accountId, '0007'), { statusCode: 409 });
    store.updateAccountId(beta.profileId, beta.accountId, '0008');

    const reopened = new Store(filePath);
    assert.equal(reopened.activeProfileId, beta.profileId);
    assert.equal(reopened.profile.accountId, '0008');
    assert.deepEqual(reopened.state.courses.map((c) => c.id), ['task-b']);
    assert.deepEqual(reopened.state.completed.map((c) => c.id), ['done-b']);

    reopened.activateProfile(alpha.profileId);
    assert.equal(reopened.profile.accountId, alpha.accountId);
    assert.deepEqual(reopened.state.courses.map((c) => c.id), ['task-a']);
    assert.deepEqual(reopened.state.completed.map((c) => c.id), ['done-a']);
    assert.equal(reopened.profile.pendingVerifications.length, 1);
    assert.equal(reopened.profile.displayName, '样例甲');

    // Re-saving and switching away must not erase the stored pending record.
    reopened.state.courses[0].lastError = '示例状态变化';
    reopened.save();
    const storedAlpha = JSON.parse(fs.readFileSync(path.join(directory, 'profiles', alpha.profileId, 'profile.json'), 'utf8'));
    assert.equal(storedAlpha.pendingVerifications.length, 1);

    reopened.activateProfile('default');
    assert.equal(reopened.activeProfileId, null);
    assert.equal(reopened.profile, null);
    assert.deepEqual(reopened.state.courses.map((c) => c.id), ['legacy-1']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'active-profile.json'), 'utf8')), { profileId: null });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('restores checking tasks conservatively as paused with needsVerification and keeps other fields', () => {
  const future = new Date(Date.now() + 3600_000).toISOString();
  const { directory, filePath, store } = tempStore({
    settings: { portal: 'standard' },
    courses: [
      { id: 'c1', courseNumber: 'AAA100', mode: 'watch', status: 'checking', nextCheckAt: 123, lastResult: { message: '提交中' }, customField: 'kept' },
      { id: 'c2', courseNumber: 'BBB100', mode: 'rush', status: 'queued', startAt: future, nextCheckAt: 0 },
      { id: 'c3', courseNumber: 'CCC100', mode: 'watch', status: 'paused', needsVerification: true, nextCheckAt: 999 },
      { id: 'c4', courseNumber: 'DDD100', mode: 'watch', status: 'retry-wait', nextCheckAt: Date.now() + 300_000 },
    ],
    completed: [],
  });
  try {
    const [c1, c2, c3, c4] = store.state.courses;
    assert.equal(c1.status, 'paused');
    assert.equal(c1.needsVerification, true);
    assert.match(c1.needsVerificationReason, /核验/);
    assert.equal(c1.pausedFromStatus, 'checking');
    assert.equal(c1.nextCheckAt, 0);
    assert.deepEqual(c1.lastResult, { message: '提交中' });
    assert.equal(c1.customField, 'kept');
    assert.equal(c1.pendingVerification.reason, c1.needsVerificationReason);
    assert.equal(c1.pendingVerification.teachingClassId, '');
    assert.equal(c1.pendingVerification.testTeachingClassId, '');
    assert.equal(c2.status, 'queued');
    assert.equal(c2.nextCheckAt, Date.parse(future));
    assert.equal(c3.status, 'paused');
    assert.equal(c3.needsVerification, true);
    assert.equal(c3.nextCheckAt, 0);
    assert.equal(c4.status, 'retry-wait');
    assert.ok(c4.nextCheckAt > Date.now() + 200_000, 'future retry backoff should survive a restart');

    store.save();
    const reloaded = new Store(filePath);
    const again = reloaded.state.courses[0];
    assert.equal(again.status, 'paused');
    assert.equal(again.needsVerification, true);
    assert.equal(again.pausedFromStatus, 'checking');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('falls back to the default workspace when the active profile is missing or corrupt', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-profile-fallback-'));
  try {
    const filePath = path.join(directory, 'state.json');
    fs.writeFileSync(filePath, JSON.stringify({ courses: [{ id: 'legacy-1', courseNumber: 'LEG001' }] }), 'utf8');
    const missingId = crypto.randomUUID();
    fs.writeFileSync(path.join(directory, 'active-profile.json'), JSON.stringify({ profileId: missingId }), 'utf8');
    const originalWarn = console.warn;
    console.warn = () => {};
    let store;
    try {
      store = new Store(filePath);
      assert.equal(store.activeProfileId, null);
      assert.equal(store.state.courses[0].id, 'legacy-1');
      fs.mkdirSync(path.join(directory, 'profiles', missingId), { recursive: true });
      fs.writeFileSync(path.join(directory, 'profiles', missingId, 'profile.json'), '{broken', 'utf8');
      const second = new Store(filePath);
      assert.equal(second.activeProfileId, null);
      assert.equal(second.state.courses[0].id, 'legacy-1');
    } finally {
      console.warn = originalWarn;
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('profile import preview and apply preserve existing pending records and reject stale or mismatched imports', () => {
  const { directory, filePath, store } = tempStore();
  try {
    const incoming = validProfile({
      pendingVerifications: [pendingEntry()],
      displayName: '导入样例',
    });
    const preview = store.previewProfileImport(incoming);
    assert.equal(preview.ok, true);
    assert.equal(preview.action, 'create');
    assert.equal(store.getProfile(incoming.profileId), null);
    const notConfirmed = store.applyProfileImport(incoming, {});
    assert.equal(notConfirmed.ok, false);
    assert.equal(store.getProfile(incoming.profileId), null);
    const created = store.applyProfileImport(incoming, { confirmed: true });
    assert.equal(created.ok, true);

    const update = validProfile({
      profileId: incoming.profileId,
      displayName: '导入样例改名',
      courses: [{ name: '示例课程乙', credits: 3, category: '虚构类别', group: '', status: '待修' }],
      pendingVerifications: [pendingEntry({ teachingClassId: 'TC-002', courseName: '示例课程乙' })],
    });
    const updatePreview = store.previewProfileImport(update);
    assert.equal(updatePreview.action, 'update');
    assert.equal(updatePreview.pending.existing, 1);
    assert.equal(updatePreview.pending.merged, 2);
    assert.ok(updatePreview.changes.displayName);

    const stale = store.applyProfileImport(update, { confirmed: true, baseFingerprint: 'wrong' });
    assert.equal(stale.ok, false);
    assert.equal(stale.status, 409);

    const applied = store.applyProfileImport(update, { confirmed: true, baseFingerprint: updatePreview.baseFingerprint });
    assert.equal(applied.ok, true, (applied.errors || []).join('；'));
    const saved = store.getProfile(incoming.profileId);
    assert.equal(saved.displayName, '导入样例改名');
    assert.deepEqual(saved.courses.map((c) => c.name), ['示例课程乙']);
    assert.deepEqual(new Set(saved.pendingVerifications.map((p) => p.teachingClassId)), new Set(['TC-001', 'TC-002']));

    const mismatch = validProfile({ profileId: incoming.profileId, accountId: '99999' });
    const mismatchPreview = store.previewProfileImport(mismatch);
    assert.equal(mismatchPreview.ok, false);
    assert.match(mismatchPreview.errors.join('；'), /身份不一致/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('course-list import preview and apply require confirmation, fresh fingerprint and keep pending', () => {
  const { directory, filePath, store } = tempStore();
  try {
    const profile = store.createProfile({ displayName: '清单样例', accountId: '0020241001' });
    const withPending = validProfile({
      ...profile,
      courses: [{ name: '示例课程甲', credits: 2, category: '虚构类别', group: '', status: '待修' }],
      plans: [{ term: '2026-2027学年 第2学期', batchCode: 'B1', targets: [{ courseNumber: 'DEMO-001', courseName: '示例课程甲', teachingClassId: 'TC-001', testTeachingClassId: '', confirmed: true }] }],
      pendingVerifications: [pendingEntry()],
    });
    const pv = store.previewProfileImport(withPending);
    assert.equal(store.applyProfileImport(withPending, { confirmed: true, baseFingerprint: pv.baseFingerprint }).ok, true);
    store.activateProfile(profile.profileId);

    const payload = { schemaVersion: 1, kind: 'course-list', courses: [
      { name: '示例课程甲', credits: 2, category: '虚构类别', group: '', status: '待重修' },
      { name: '示例课程丙', credits: 1, category: '虚构类别', group: '', status: '待修' },
    ] };
    const preview = store.previewCourseListImport('active', payload);
    assert.equal(preview.ok, true, (preview.errors || []).join('；'));
    assert.equal(preview.added.length, 1);
    assert.equal(preview.changed.length, 1);
    assert.ok(preview.baseFingerprint);

    const noConfirm = store.applyCourseListImport('active', payload, { baseFingerprint: preview.baseFingerprint, confirmed: false });
    assert.equal(noConfirm.ok, false);
    assert.equal(noConfirm.status, 400);
    const noFingerprint = store.applyCourseListImport('active', payload, { confirmed: true });
    assert.equal(noFingerprint.ok, false);
    assert.equal(noFingerprint.status, 400);
    const stale = store.applyCourseListImport('active', payload, { confirmed: true, baseFingerprint: 'stale' });
    assert.equal(stale.ok, false);
    assert.equal(stale.status, 409);

    const applied = store.applyCourseListImport('active', payload, { confirmed: true, baseFingerprint: preview.baseFingerprint });
    assert.equal(applied.ok, true, (applied.errors || []).join('；'));
    assert.deepEqual(applied.profile.courses.map((c) => c.name), ['示例课程甲', '示例课程丙']);
    assert.equal(applied.profile.courses[0].status, '待重修');
    assert.equal(applied.profile.pendingVerifications.length, 1);
    assert.equal(applied.profile.plans[0].targets[0].needsReview, true);
    assert.equal(applied.profile.plans[0].targets[0].confirmed, false);

    store.activateProfile('default');
    const noProfile = store.previewCourseListImport('active', payload);
    assert.equal(noProfile.ok, false);
    assert.equal(noProfile.status, 409);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('queryCompleted filters by text, mode, status, date range and pagination', () => {
  const { directory, filePath, store } = tempStore();
  try {
    store.state.completed = [
      { id: 'a', courseNumber: 'AAA101', mode: 'watch', status: 'selected', selectedAt: '2026-12-01T10:00:00.000Z', result: { courseName: '示例课程甲', teacher: '样例教师甲', alreadySelected: false } },
      { id: 'b', courseNumber: 'BBB202', mode: 'rush', status: 'selected', selectedAt: '2026-12-02T10:00:00.000Z', result: { courseName: '示例课程乙', teacher: '样例教师乙', alreadySelected: true } },
      { id: 'c', courseNumber: 'CCC303', mode: 'watch', status: 'selected', selectedAt: '2026-12-03T10:00:00.000Z', result: { courseName: '示例课程丙', teacher: '样例教师丙', alreadySelected: false } },
    ];
    assert.equal(store.queryCompleted({}).total, 3);
    assert.deepEqual(store.queryCompleted({ q: '教师乙' }).items.map((i) => i.id), ['b']);
    assert.deepEqual(store.queryCompleted({ mode: 'watch' }).items.map((i) => i.id), ['a', 'c']);
    assert.deepEqual(store.queryCompleted({ status: 'selected' }).items.map((i) => i.id), ['a', 'c']);
    assert.deepEqual(store.queryCompleted({ status: 'alreadySelected' }).items.map((i) => i.id), ['b']);
    assert.deepEqual(store.queryCompleted({ fromMs: Date.parse('2026-12-02T00:00:00.000Z'), toMs: Date.parse('2026-12-02T23:59:59.999Z') }).items.map((i) => i.id), ['b']);
    const page = store.queryCompleted({ limit: 1, offset: 1 });
    assert.equal(page.total, 3);
    assert.deepEqual(page.items.map((i) => i.id), ['b']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('profile workspace stores watch/rush tasks in separate mode files and reloads aggregated courses', () => {
  const { directory, filePath } = tempStore();
  try {
    const store = new Store(filePath);
    const alpha = store.createProfile({ displayName: '模式档案', accountId: '0020241999' });
    store.activateProfile(alpha.profileId);
    store.state.courses = [
      { id: 'profile-watch', courseNumber: 'PW100', mode: 'watch', status: 'queued' },
      { id: 'profile-rush', courseNumber: 'PR100', mode: 'rush', startAt: new Date(Date.now() + 3600000).toISOString(), status: 'scheduled' },
    ];
    store.save();
    const workspace = path.join(directory, 'profiles', alpha.profileId);
    const watchFile = path.join(workspace, 'watch-tasks.json');
    const rushFile = path.join(workspace, 'rush-tasks.json');
    assert.ok(fs.existsSync(watchFile));
    assert.ok(fs.existsSync(rushFile));
    assert.deepEqual(JSON.parse(fs.readFileSync(watchFile, 'utf8')).map(c => c.id), ['profile-watch']);
    assert.deepEqual(JSON.parse(fs.readFileSync(rushFile, 'utf8')).map(c => c.id), ['profile-rush']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(workspace, 'state.json'), 'utf8')).courses, undefined);

    const reopened = new Store(filePath);
    assert.equal(reopened.activeProfileId, alpha.profileId);
    assert.deepEqual(reopened.state.courses.map(c => c.id), ['profile-watch', 'profile-rush']);
    reopened.activateProfile('default');
    assert.deepEqual(reopened.state.courses, []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
