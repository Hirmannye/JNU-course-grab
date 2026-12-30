'use strict';

// 真实调度入口回归：activeCourses → sortDueCourses → processDueCourses 必须按统一顺位（先 rank 再组序）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { CourseAgent, sortDueCourses } = require('../src/course-agent');
const Groups = require('../src/task-groups');

const NOW = Date.UTC(2026, 11, 30, 2, 0, 0);

function task(id, extra = {}) {
  return {
    id, mode: 'grab', courseNumber: 'CN-' + id, teachingClassId: 'TC-' + id, testTeachingClassId: '',
    batchCode: 'B1', term: 'T1', credit: 2, status: 'queued', nextCheckAt: 0, attempts: 0,
    lastResult: null, lastError: null, startAt: null, submitType: 'TJKC', order: 1,
    teachingPlace: '1-16周 星期一 第1-2节', createdAt: new Date(NOW - 10_000).toISOString(),
    ...extra,
  };
}

function setup(courses) {
  const store = {
    state: {
      settings: {
        portal: 'standard', snipMinSeconds: 20, snipMaxSeconds: 30, grabActionGapMs: 0,
        autoConfirm: true, dryRun: false, maxAttempts: 8, baseBackoffMs: 1000, batchDeadlineAt: null,
      },
      courses, completed: [], profile: { accountId: 'TEST-ACCOUNT' },
    },
    save() {},
    snapshot() { return JSON.parse(JSON.stringify(this.state)); },
    profile: { accountId: 'TEST-ACCOUNT' },
  };
  const agent = new CourseAgent({ store, profileDir: '', emit: () => {}, sleepFn: async () => {}, nowFn: () => NOW });
  agent.page = { isClosed: () => false, url: () => 'https://jwxk.jnu.edu.cn/mock', evaluate: async () => 'TEST-ACCOUNT' };
  agent.selectionGeneration = 1;
  agent.running = true;
  agent.runningModes.add('grab');
  const calls = [];
  agent.checkCourse = async course => { calls.push(course.id); course.nextCheckAt = NOW + 60_000; };
  return { agent, calls };
}

test('别组首选 rank 0 先于本组备选 rank 1，即使备选 order 更小', async () => {
  const a0 = task('A0', { status: 'manual', capacityRejected: true, fallbackIds: ['A1'], order: 1 });
  const a1 = task('A1', { fallbackFor: 'A0', fallbackRank: 1, order: 1 });
  const b0 = task('B0', { order: 9, teachingPlace: '1-16周 星期二 第1-2节' });
  const { agent, calls } = setup([a0, a1, b0]);
  await agent.processDueCourses([a1, b0]);
  assert.deepEqual(calls, ['B0', 'A1'], 'rank 0 先于 rank 1，order 不参与跨 rank 比较');
});

test('缺顺位的旧备选按首选列表恢复，与蹲课同顺位按各自首选的组序派发', async () => {
  const a0 = task('A0', { order: 8, fallbackIds: ['A1'], capacityRejected: true, status: 'manual' });
  const a1 = task('A1', { order: 1, fallbackFor: 'A0' });
  const s0 = task('S0', { order: 2, mode: 'snip', replacement: { group: 'S', rank: 1 }, nextCheckAt: NOW + 30000 });
  const s1 = task('S1', { order: 9, mode: 'snip', replacement: { group: 'S', rank: 2 } });
  const b0 = task('B0', { order: 12 });
  const { agent, calls } = setup([a1, s1, s0, b0, a0]);
  agent.runningModes.add('snip');
  await agent.processDueCourses([a1, s1, b0]);
  assert.deepEqual(calls, ['B0', 'S1', 'A1']);
  assert.equal(agent.orderedGroupOf(a1).rank, 1);
  agent.resolveFallbacks(a1);
  assert.equal(a0.securedRank, 1);
});

test('同 rank 时按用户组序发送', async () => {
  const late = task('LATE', { order: 8 });
  const early = task('EARLY', { order: 2, teachingPlace: '1-16周 星期三 第1-2节' });
  const { agent, calls } = setup([late, early]);
  await agent.processDueCourses([late, early]);
  assert.deepEqual(calls, ['EARLY', 'LATE']);
});

test('未到时间的队首不挡其他组：只派发到期任务', async () => {
  const waiting = task('WAITING', { order: 1, nextCheckAt: NOW + 60_000 });
  const ready = task('READY', { order: 5, teachingPlace: '1-16周 星期四 第1-2节' });
  const { agent, calls } = setup([waiting, ready]);
  const due = sortDueCourses([waiting, ready], NOW, false);
  assert.deepEqual(due.map(course => course.id), ['READY'], '未到期任务在排序前就被剔除');
  await agent.processDueCourses([waiting, ready]);
  assert.deepEqual(calls, ['READY']);
});

test('组内按 rank 顺序派发，非队首成员不被放行', async () => {
  const a0 = task('A0', { status: 'manual', capacityRejected: true, fallbackIds: ['A1', 'A2'], order: 1 });
  const a1 = task('A1', { fallbackFor: 'A0', fallbackRank: 1, order: 1 });
  const a2 = task('A2', { fallbackFor: 'A0', fallbackRank: 2, order: 1, teachingPlace: '1-16周 星期五 第1-2节' });
  const { agent, calls } = setup([a0, a1, a2]);
  assert.equal(agent.groupHead('A0').id, 'A1', '队首是 rank 最小的可发成员');
  assert.equal(agent.fallbackEligible(a2), false, '非队首成员不得放行');
  await agent.processDueCourses([a2, a1]);
  assert.deepEqual(calls, ['A1', 'A2'], '派发顺序按 rank：先 A1 再 A2（A2 自身仍被资格挡住）');
});

test('蹲课替换组成员与抢课组按同一顺位规则排序', async () => {
  const snipMember = task('S1', { mode: 'snip', replacement: { group: 'G', rank: 2, original: null }, order: 1 });
  const grabHead = task('G0', { order: 7, teachingPlace: '1-16周 星期六 第1-2节' });
  const { agent, calls } = setup([snipMember, grabHead]);
  agent.runningModes.add('snip');
  await agent.processDueCourses([snipMember, grabHead]);
  assert.deepEqual(calls, ['G0', 'S1'], '蹲课顺位转 0 起后与抢课同一比较规则');
  const groups = Groups.buildGroups([snipMember, grabHead]);
  assert.equal(groups.groups.get('G').members[0].rank, 1, '蹲课旧 rank 2 转 1');
});
