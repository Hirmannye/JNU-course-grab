const test = require('node:test');
const assert = require('node:assert/strict');
const { CourseAgent, sortDueCourses, isCourseDueAt } = require('../src/course-agent');

test('manual review survives a later scheduler pass', () => {
  assert.equal(isCourseDueAt({ status: 'manual', nextCheckAt: 10 }, 1000), false);
});
const UI = require('../public/app.js');

const NOW = Date.UTC(2026, 11, 25, 4, 0, 0); // 2026-12-25 12:00 北京时间

test('order 调度：先判断到达执行时间，再按 order 升序处理符合条件的目标', () => {
  const tasks = [
    { id: 't3', order: 3, mode: 'rush', startAt: new Date(NOW - 10_000).toISOString(), nextCheckAt: NOW - 100 },
    { id: 't1-future', order: 1, mode: 'rush', startAt: new Date(NOW + 60_000).toISOString(), nextCheckAt: NOW - 500 },
    { id: 't2', order: 2, mode: 'watch', nextCheckAt: NOW - 200 },
    { id: 't0', order: 1, mode: 'watch', startAt: new Date(NOW - 1_000).toISOString(), nextCheckAt: 0 },
  ];
  const due = sortDueCourses(tasks, NOW).map(c => c.id);
  assert.deepEqual(due, ['t0', 't2', 't3'], 'order=1 的未来任务未到期跳过，其余按 order 1,2,3 排序');
  assert.equal(isCourseDueAt(tasks[1], NOW), false, '未来 startAt 不判为到期');
});

test('order 重排后立即改变处理顺序；终态与暂停目标不被调度', () => {
  const tasks = [
    { id: 'a', order: 2, mode: 'rush', nextCheckAt: 0 },
    { id: 'b', order: 1, mode: 'rush', nextCheckAt: 0 },
    { id: 'p', order: 0.5, mode: 'rush', status: 'paused', nextCheckAt: 0 },
    { id: 'term', order: 0.1, mode: 'rush', status: 'permanent-failed', nextCheckAt: 0 },
    { id: 'max', order: 0.2, mode: 'rush', status: 'max-attempts', nextCheckAt: 0 },
    { id: 'dl', order: 0.3, mode: 'rush', status: 'deadline', nextCheckAt: 0 },
  ];
  assert.deepEqual(sortDueCourses(tasks, NOW).map(c => c.id), ['b', 'a']);
  tasks[1].order = 5; // 拖拽下移 b
  tasks[0].order = 1;
  assert.deepEqual(sortDueCourses(tasks, NOW).map(c => c.id), ['a', 'b']);
});

test('无 order 的旧任务保持原 rush 优先与稳定插入顺序；带 order 预设任务优先于无序任务', () => {
  const legacy = [
    { id: 'w1', mode: 'watch', nextCheckAt: 0 },
    { id: 'r1', mode: 'rush', nextCheckAt: 0 },
    { id: 'w2', mode: 'watch', nextCheckAt: 0 },
    { id: 'r2', mode: 'rush', nextCheckAt: 0 },
  ];
  assert.deepEqual(sortDueCourses(legacy, NOW).map(c => c.id), ['r1', 'r2', 'w1', 'w2']);

  const mixed = [
    { id: 'legacyR', mode: 'rush', nextCheckAt: 0 },
    { id: 'o2', order: 2, mode: 'watch', nextCheckAt: 0 },
    { id: 'o1', order: 1, mode: 'watch', nextCheckAt: 0 },
  ];
  assert.deepEqual(sortDueCourses(mixed, NOW).map(c => c.id), ['o1', 'o2', 'legacyR']);
});

test('待核验目标进入 due 时仍只走结果核验，绝不发起提交，且保持相对顺序', async () => {
  const t2 = { id: 'p2', order: 2, courseNumber: 'C2', teachingClassId: 'TC-2', mode: 'rush', status: 'pending-verification', nextCheckAt: 0, pendingVerification: { reason: '超时' } };
  const t1 = { id: 'p1', order: 1, courseNumber: 'C1', teachingClassId: 'TC-1', mode: 'rush', status: 'pending-verification', nextCheckAt: 0, pendingVerification: { reason: '超时' } };
  const state = { settings: { dryRun: false }, courses: [t2, t1], completed: [] };
  const store = { state, save() {}, snapshot() { return JSON.parse(JSON.stringify(state)); } };
  const agent = new CourseAgent({ store, profileDir: '', emit: () => {} });
  agent.sessionIdentityMatchesProfile = async () => true;
  const order = [];
  agent.courseResultProvider = async course => { order.push(course.id); return { ok: true, rows: [] }; };
  let submits = 0;
  agent.attemptPreheatedEnrollment = async () => { submits += 1; return { success: true }; };

  const due = sortDueCourses(state.courses, NOW);
  assert.deepEqual(due.map(c => c.id), ['p1', 'p2']);
  for (const c of due) await agent.checkCourse(c);
  assert.deepEqual(order, ['p1', 'p2'], '按 order 顺序核验待核验目标');
  assert.equal(submits, 0, '待核验核验期间 0 提交');
  assert.ok(t1.status === 'pending-verification' && t2.status === 'pending-verification');
});

test('北京时间输入与 ISO 互转不偏移 8 小时，倒计时文本可读', () => {
  const iso = UI.beijingInputToIso('2026-12-25T13:30');
  assert.equal(iso, '2026-12-25T05:30:00.000Z');
  assert.equal(UI.isoToBeijingInput(iso), '2026-12-25T13:30');
  assert.equal(UI.beijingInputToIso('2026-12-25 08:00:15'), '2026-12-25T00:00:15.000Z');
  assert.equal(UI.beijingInputToIso(''), null);
  assert.equal(UI.formatCountdownText(65_000), '1 分 05 秒');
  assert.match(UI.formatBeijingFull(iso), /2026-12-25 13:30:00（北京时间）/);
});

test('本地虚构快照数据包含跨批次、明确 0 人与不完整快照原因', () => {
  const snaps = UI.buildDemoCatalogSnapshots();
  assert.equal(snaps.length, 2);
  assert.notEqual(snaps[0].batchCode, snaps[1].batchCode);
  const zeroRow = snaps[0].rows.find(r => r.people === 0);
  assert.ok(zeroRow && zeroRow.peopleKnown === true, '0 人数应明确 peopleKnown=true');
  assert.equal(snaps[1].complete, false);
  assert.ok(snaps[1].incompleteReasons.length > 0);
});
