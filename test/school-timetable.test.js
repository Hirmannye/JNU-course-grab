'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function boot(t) {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-timetable-'));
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
  const made = await post('/api/profiles', { displayName: '课表虚构人', accountId: '009921' });
  const profileId = made.body.activeProfileId;
  const file = path.join(runtime, 'profiles', profileId, 'school-timetable.json');
  const read = (extra = {}) => post('/api/school-timetable', { profileId, ...extra });
  return { profileId, file, read, post, service, runtime };
}

const COURSES = [
  { courseName: '高等数学II', courseCode: 'M1', teacher: '虚构教师', place: '番禺A101', weeks: '1-16周', weekday: 1, startSection: 1, endSection: 2, credits: 3 },
  { courseName: '大学英语', courseCode: 'E1', teacher: '虚构教师二', place: '番禺B202', weeks: '1-8周', weekday: 3, startSection: 3, endSection: 4, credits: 3 },
];

test('教务课表：本机优先返回空态，学校读取后按学期落盘并按最新学期回读', async t => {
  const { file, read, service } = await boot(t);
  service.agent.readSchoolTimetable = async () => ({ ok: true, term: '2025-2026-1', courses: COURSES });
  const empty = await read({ preferSaved: true });
  assert.equal(empty.body.ok, true);
  assert.equal(empty.body.source, 'empty');
  assert.deepEqual(empty.body.terms, []);
  assert.equal(fs.existsSync(file), false, '只读本机不写文件');

  const school = await read({});
  assert.equal(school.status, 200, JSON.stringify(school.body));
  assert.equal(school.body.source, 'school');
  assert.equal(school.body.term, '2025-2026-1');
  assert.equal(school.body.courses.length, 2);
  assert.ok(school.body.savedAt);
  assert.deepEqual(school.body.terms, ['2025-2026-1']);
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.accountId, '009921', '学号字段在前便于核验');
  assert.equal(disk.terms['2025-2026-1'].courses.length, 2);

  service.agent.readSchoolTimetable = async () => ({ ok: true, term: '2024-2025-2', courses: [COURSES[0]] });
  const older = await read({ term: '2024-2025-2' });
  assert.equal(older.body.source, 'school');
  assert.deepEqual(older.body.terms, ['2025-2026-1', '2024-2025-2']);
  const latest = await read({ preferSaved: true });
  assert.equal(latest.body.source, 'local');
  assert.equal(latest.body.term, '2025-2026-1', 'term 为空默认最新');
  const specified = await read({ preferSaved: true, term: '2024-2025-2' });
  assert.equal(specified.body.term, '2024-2025-2');
  assert.equal(specified.body.courses.length, 1);
});

test('教务课表：空课表可清空该学期，读取失败与学号不符不覆盖旧档', async t => {
  const { file, read, service } = await boot(t);
  service.agent.readSchoolTimetable = async () => ({ ok: true, term: '2025-2026-1', courses: COURSES });
  assert.equal((await read({})).status, 200);

  assert.equal((await read({ preferSaved: 'true' })).status, 400);
  for (const result of [
    { term: '2025-2026-2', courses: [] }, { courses: [] }, { term: '2025-2026-1' },
    { term: '2025-2026-1', courses: [null] },
    { term: '2025-2026-1', courses: [{ ...COURSES[0], term: '2025-2026-2' }] },
  ]) {
    service.agent.readSchoolTimetable = async () => ({ ok: true, ...result });
    assert.equal((await read({ term: '2025-2026-1' })).status, 409);
    assert.deepEqual((await read({ preferSaved: true })).body.courses, COURSES);
  }
  service.agent.readSchoolTimetable = async () => ({ ok: true, term: '2025-2026-1', courses: [] });
  const cleared = await read({});
  assert.equal(cleared.body.courses.length, 0);
  const afterClear = await read({ preferSaved: true });
  assert.equal(afterClear.body.source, 'local');
  assert.deepEqual(afterClear.body.courses, [], '空课表清空该学期');

  service.agent.readSchoolTimetable = async () => ({ ok: false, error: '模拟读取失败' });
  const failed = await read({});
  assert.equal(failed.status, 409);
  assert.match(JSON.stringify(failed.body), /模拟读取失败/);
  assert.deepEqual((await read({ preferSaved: true })).body.courses, [], '失败不改动上次结果');

  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  disk.accountId = '别人的学号';
  fs.writeFileSync(file, JSON.stringify(disk), 'utf8');
  const foreign = await read({ preferSaved: true });
  assert.equal(foreign.body.source, 'empty', '学号不符的存档不返回');
  assert.deepEqual(foreign.body.courses, []);
  fs.writeFileSync(file, '{', 'utf8');
  service.agent.readSchoolTimetable = async () => ({ ok: true, term: '2025-2026-1', courses: [] });
  assert.equal((await read({})).status, 500);
  assert.equal(fs.readFileSync(file, 'utf8'), '{', '无法读出其他学期时保留原文件');
});

test('教务课表：并发旧结果不覆盖新结果，切档拒绝写入', async t => {
  const { read, service } = await boot(t);
  const pending = [];
  service.agent.readSchoolTimetable = () => new Promise(resolve => pending.push(resolve));
  async function waitForCount(count) {
    const deadline = Date.now() + 3000;
    while (pending.length < count && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(pending.length, count);
  }
  try {
    // 先让旧请求进入读取阶段，避免并发连接的到达顺序与发起顺序相反。
    const first = read({ term: '2025-2026-1' });
    await waitForCount(1);
    const second = read({ term: '2025-2026-2' });
    await waitForCount(2);
    pending[1]({ ok: true, term: '2025-2026-2', courses: COURSES });
    assert.equal((await second).body.term, '2025-2026-2');
    pending[0]({ ok: true, term: '2025-2026-1', courses: [] });
    assert.equal((await first).status, 409, '迟到的旧结果被拒绝');
  } finally {
    while (pending.length) {
      const settle = pending.shift();
      try { settle({ ok: false, error: '测试收尾：未结算的读取' }); } catch (_) {}
    }
  }
  const saved = await read({ preferSaved: true });
  assert.equal(saved.body.term, '2025-2026-2');
  assert.equal(saved.body.courses.length, 2);
});

test('旧已选快照的实际落盘情况：state.timetableSelectedCourses 随 state.json 保存，重启可读；knownSelectedRows 只在内存', async t => {
  const { service, runtime } = await boot(t);
  service.store.state.timetableSelectedCourses = [{ courseCode: 'X1', term: '2025-2026-1' }];
  service.store.save();
  const stateFile = fs.readFileSync(path.join(runtime, 'profiles', service.store.activeProfileId, 'state.json'), 'utf8');
  assert.match(stateFile, /timetableSelectedCourses/, '快照写在 state.json');
  const { Store } = require('../src/store');
  const reloaded = new Store(path.join(runtime, 'state.json'));
  assert.deepEqual(reloaded.state.timetableSelectedCourses, [{ courseCode: 'X1', term: '2025-2026-1' }], '重启后可读');
  assert.equal(reloaded.state.knownSelectedRows, undefined, 'knownSelectedRows 不在 state 里');
});
