const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const model = require('../src/profile');

function course(name, credits, overrides = {}) {
  return { name, credits, category: '虚构类别', group: '', status: '待修', ...overrides };
}

function makeProfile(overrides = {}) {
  return {
    schemaVersion: 1,
    profileId: crypto.randomUUID(),
    displayName: '样例甲',
    school: 'JNU',
    accountId: '0020241001',
    courses: [course('示例课程甲', 2), course('示例课程乙', 3, { status: '待重修' })],
    plans: [{
      term: '2026-2027学年 第2学期',
      batchCode: 'B1',
      targets: [{
        courseNumber: 'DEMO-001',
        courseName: '示例课程甲',
        teachingClassId: 'TC-001',
        testTeachingClassId: '',
        confirmed: true,
      }],
    }],
    ...overrides,
  };
}

test('createBlankProfile keeps leading zeros, defaults to JNU and returns a valid v1 profile', () => {
  const profile = model.createBlankProfile({ displayName: ' 样例甲 ', accountId: '0020241001' });
  assert.match(profile.profileId, model.UUID_RE);
  assert.equal(profile.schemaVersion, 1);
  assert.equal(profile.school, 'JNU');
  assert.equal(profile.displayName, '样例甲');
  assert.equal(profile.accountId, '0020241001');
  assert.deepEqual(profile.courses, []);
  assert.deepEqual(profile.plans, []);
  assert.equal(model.validateProfile(profile).ok, true);
  assert.throws(() => model.createBlankProfile({ accountId: 42 }), /字符串/);
});

test('validateProfile rejects secrets, bad identity, invalid courses and duplicates', () => {
  const valid = model.validateProfile(makeProfile());
  assert.equal(valid.ok, true, valid.errors.join('；'));

  const withSecret = makeProfile();
  withSecret.token = 'fake-not-a-real-token';
  withSecret.plans[0].targets[0].cookie = 'a=1';
  const secretCheck = model.validateProfile(withSecret);
  assert.equal(secretCheck.ok, false);
  assert.match(secretCheck.errors.join('；'), /令牌|口令/);

  assert.equal(model.validateProfile(makeProfile({ profileId: 'not-a-uuid' })).ok, false);
  assert.equal(model.validateProfile(makeProfile({ accountId: 42 })).ok, false);

  const duplicate = makeProfile({ courses: [course('Demo Course', 2), course(' demo  course ', 2.0)] });
  const duplicateCheck = model.validateProfile(duplicate);
  assert.equal(duplicateCheck.ok, false);
  assert.match(duplicateCheck.errors.join('；'), /重复/);

  const badCourses = makeProfile({ courses: [
    course('示例课程丙', 0),
    course('示例课程丁', 2, { status: '已通过' }),
    { name: '示例课程戊', credits: 2, category: '虚构类别', group: '', status: '待修', courseNumber: 123 },
  ] });
  const badCheck = model.validateProfile(badCourses);
  assert.equal(badCheck.ok, false);
  assert.match(badCheck.errors.join('；'), /学分必须是大于 0 的数字/);
  assert.match(badCheck.errors.join('；'), /状态须为 待修 或 待重修/);
  assert.match(badCheck.errors.join('；'), /courseNumber/);
});

test('parseCourseListPayload validates five-field course-list and credit-plan inputs', () => {
  const fiveFields = { schemaVersion: 1, kind: 'course-list', courses: [course('示例课程甲', 2)] };
  const ok = model.parseCourseListPayload(fiveFields);
  assert.equal(ok.ok, true);
  assert.equal(ok.sourceKind, 'course-list');
  assert.equal(ok.courses.length, 1);

  const extra = model.parseCourseListPayload({ schemaVersion: 1, kind: 'course-list', courses: [course('示例课程甲', 2, { term: 'x' })] });
  assert.equal(extra.ok, false);
  assert.match(extra.errors.join('；'), /非清单字段/);

  const creditPlan = { schemaVersion: 1, kind: 'credit-plan', courses: [
    { name: '示例课程甲', credits: 2, term: '', category: '虚构类别', group: '', status: '已通过' },
    { name: '示例课程乙', credits: 3, term: '', category: '虚构类别', group: '', status: '待修' },
  ] };
  const plan = model.parseCourseListPayload(creditPlan);
  assert.equal(plan.ok, true);
  assert.equal(plan.sourceKind, 'credit-plan');
  assert.equal(plan.courses.length, 1);
  assert.equal(plan.courses[0].name, '示例课程乙');

  const badVersion = model.parseCourseListPayload({ schemaVersion: 2, kind: 'course-list', courses: [] });
  assert.equal(badVersion.ok, false);
  assert.match(badVersion.errors.join('；'), /schemaVersion/);
  const badKind = model.parseCourseListPayload({ schemaVersion: 1, kind: 'other', courses: [] });
  assert.equal(badKind.ok, false);
  const duplicate = model.parseCourseListPayload({ schemaVersion: 1, kind: 'course-list', courses: [course('示例课程甲', 2), course(' 示例课程甲 ', 2)] });
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.errors.join('；'), /重复课程/);
});

test('previewCourseListImport reports diff and applyCourseListImport requires confirmation and fresh fingerprint', () => {
  const profile = makeProfile({
    courses: [course('示例课程甲', 2), course('示例课程乙', 3, { status: '待重修' })],
    pendingVerifications: [{
      term: '2026-2027学年 第2学期', batchCode: 'B1', teachingClassId: 'TC-001', testTeachingClassId: '',
      courseNumber: 'DEMO-001', courseName: '示例课程甲', reason: '待核验', updatedAt: '2026-12-24T00:00:00.000Z', lastMessage: '',
    }],
  });
  const payload = { schemaVersion: 1, kind: 'course-list', courses: [
    course('示例课程甲', 2, { status: '待重修' }),
    course('示例课程丙', 1),
  ] };
  const preview = model.previewCourseListImport(profile, payload);
  assert.equal(preview.ok, true, (preview.errors || []).join('；'));
  assert.equal(preview.profileId, profile.profileId);
  assert.notEqual(preview.maskedAccountId, profile.accountId);
  assert.deepEqual(preview.added.map((c) => c.name), ['示例课程丙']);
  assert.deepEqual(preview.removed.map((c) => c.name), ['示例课程乙']);
  assert.deepEqual(preview.changed.map((c) => c.after.name), ['示例课程甲']);
  assert.equal(preview.affectedTargets.length, 1);
  assert.ok(preview.baseFingerprint);

  assert.throws(() => model.applyCourseListImport(profile, preview, {}), /本人确认/);
  const next = model.applyCourseListImport(profile, preview, { confirmed: true });
  assert.deepEqual(next.courses.map((c) => c.name), ['示例课程甲', '示例课程丙']);
  assert.equal(next.courses[0].status, '待重修');
  assert.equal(next.plans[0].targets[0].needsReview, true);
  assert.equal(next.plans[0].targets[0].confirmed, false);
  assert.equal(next.pendingVerifications.length, 1);

  const changedProfile = { ...profile, displayName: '改过的名字' };
  assert.throws(() => model.applyCourseListImport(changedProfile, preview, { confirmed: true }), /档案已变化/);
});

test('pending verification helpers keep entries across serialize/validate', () => {
  let profile = makeProfile();
  profile = model.upsertPendingVerification(profile, {
    term: '2026-2027学年 第2学期', batchCode: 'B1', teachingClassId: 'TC-001', testTeachingClassId: '',
    courseNumber: 'DEMO-001', courseName: '示例课程甲', reason: '结果待核验',
  });
  assert.equal(profile.pendingVerifications.length, 1);
  const round = JSON.parse(model.serializeProfile(profile));
  assert.equal(round.pendingVerifications.length, 1);
  assert.equal(round.pendingVerifications[0].teachingClassId, 'TC-001');
  const cleared = model.clearPendingVerification(profile, {
    term: '2026-2027学年 第2学期', batchCode: 'B1', teachingClassId: 'TC-001', testTeachingClassId: '',
  });
  assert.equal(cleared.pendingVerifications, undefined);
});
