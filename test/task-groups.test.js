'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Groups = require('../src/task-groups');

function grabTask(id, extra = {}) {
  return { id, mode: 'grab', courseNumber: 'CN-' + id, teachingClassId: 'TC-' + id, order: 1, ...extra };
}

function snipTask(id, group, rank, extra = {}) {
  return { id, mode: 'snip', courseNumber: 'CN-' + id, teachingClassId: 'TC-' + id, order: 1, replacement: { group, rank, original: null }, ...extra };
}

test('抢课旧字段重建：fallbackIds + fallbackFor/fallbackRank 得到 0 起顺位的组', () => {
  const primary = grabTask('A', { fallbackIds: ['A1', 'A2'] });
  const a1 = grabTask('A1', { fallbackFor: 'A', fallbackRank: 1 });
  const a2 = grabTask('A2', { fallbackFor: 'A', fallbackRank: 2 });
  const { groups, byId, invalid } = Groups.buildGroups([a2, primary, a1]);
  assert.equal(invalid.length, 0);
  const group = groups.get('A');
  assert.deepEqual(group.memberIds, ['A', 'A1', 'A2']);
  assert.deepEqual(group.members.map(member => member.rank), [0, 1, 2]);
  assert.equal(group.mode, 'grab');
  assert.equal(Groups.rankOf(a2), 2, '抢课备选顺位保持 1..n（首选 0）');
  assert.equal(Groups.groupIdOf(a1), 'A');
  assert.equal(byId.get('A2'), a2);
});

test('蹲课旧字段重建：replacement.rank 1 起转 0 起，且与输入顺序无关', () => {
  const members = [1, 2, 3].map(rank => snipTask('S' + rank, 'G', rank));
  const first = Groups.buildGroups(members);
  const second = Groups.buildGroups([...members].reverse());
  assert.deepEqual(first.groups.get('G').memberIds, ['S1', 'S2', 'S3']);
  assert.deepEqual(first.groups.get('G').members.map(member => member.rank), [0, 1, 2]);
  assert.deepEqual([...first.groups.keys()], [...second.groups.keys()]);
  assert.deepEqual(first.groups.get('G').memberIds, second.groups.get('G').memberIds);
  assert.equal(Groups.rankOf(members[0]), 0, '旧 replacement.rank=1 转成 0');
});

test('重建幂等：同一份 courses 重复重建结果完全一致', () => {
  const courses = [grabTask('A', { fallbackIds: ['A1'] }), grabTask('A1', { fallbackFor: 'A', fallbackRank: 1 }), snipTask('S1', 'G', 1)];
  const first = Groups.buildGroups(courses);
  const second = Groups.buildGroups(courses);
  assert.deepEqual([...first.groups.entries()], [...second.groups.entries()]);
  assert.deepEqual(first.invalid, second.invalid);
  assert.equal(first.groups.get('A').memberIds.length, 2);
});

test('双模式共用同一套顺位：同 rank 时按组序、再按成员序，互不干扰', () => {
  const candidates = [
    { id: 'snip-1', rank: 1, groupOrder: 1, memberSeq: 0 },
    { id: 'grab-1', rank: 1, groupOrder: 2, memberSeq: 0 },
    { id: 'grab-0', rank: 0, groupOrder: 9, memberSeq: 0 },
  ];
  assert.equal(Groups.pickNext(candidates, 1000).id, 'grab-0', 'rank 0 先于任何 rank 1');
  const rest = candidates.filter(item => item.id !== 'grab-0');
  assert.equal(Groups.pickNext(rest, 1000).id, 'snip-1', '同 rank 按组序');
  const blocked = Groups.pickNext(candidates, 1000, item => item.id === 'grab-0' ? 2000 : 0);
  assert.equal(blocked.id, 'snip-1', '被时间闸门拦住的成员不阻塞其它可发成员');
});

test('组内队首：跳过明确满员/确认冲突/锁定，在途与待核验成员保留为队首', () => {
  const courses = [grabTask('A', { fallbackIds: ['A1', 'A2'] }), grabTask('A1', { fallbackFor: 'A', fallbackRank: 1 }), grabTask('A2', { fallbackFor: 'A', fallbackRank: 2 })];
  const { groups, byId } = Groups.buildGroups(courses);
  const group = groups.get('A');
  assert.equal(Groups.headOf(group, byId).id, 'A');
  assert.equal(Groups.headOf(group, byId, { isFull: course => course.id === 'A' }).id, 'A1', '首选满员后放到下一顺位');
  assert.equal(Groups.headOf(group, byId, { isFull: course => course.id !== 'A2' }).id, 'A2');
  assert.equal(Groups.headOf(group, byId, { isFull: () => true }), null);
  const inFlight = Groups.headOf(group, byId, { isFull: course => course.id === 'A' });
  inFlight.submissionInFlight = true;
  assert.equal(Groups.headOf(group, byId, { isFull: course => course.id === 'A' }).id, 'A1', '在途成员仍是队首，不被跳过');
});

test('组规模上限：100 个成员合法，第 101 个同顺位成员被判无效且不破坏组', () => {
  const primary = grabTask('P', { fallbackIds: [] });
  const members = [];
  for (let rank = 1; rank <= 99; rank++) members.push(grabTask('P' + rank, { fallbackFor: 'P', fallbackRank: rank }));
  primary.fallbackIds = members.map(member => member.id);
  const full = Groups.buildGroups([primary, ...members]);
  assert.equal(full.invalid.length, 0);
  assert.equal(full.groups.get('P').memberIds.length, 100);
  const overflow = grabTask('PX', { fallbackFor: 'P', fallbackRank: 99 });
  const withExtra = Groups.buildGroups([primary, ...members, overflow]);
  assert.equal(withExtra.groups.get('P').memberIds.length, 100, '超限成员被拒但组仍完整');
  assert.equal(withExtra.invalid.some(item => item.reason === 'duplicate_rank'), true);
  assert.equal(Groups.MAX_MEMBERS, 100);
});

test('校验组结构：重复成员、顺位越界、组为空都报错', () => {
  assert.deepEqual(Groups.validateGroup({ id: 'G', memberIds: ['a', 'b'], members: [{ id: 'a', rank: 0 }, { id: 'b', rank: 1 }] }), { ok: true, errors: [] });
  assert.equal(Groups.validateGroup({ id: 'G', memberIds: ['a', 'a'], members: [{ id: 'a', rank: 0 }] }).errors.includes('members_duplicate'), true);
  assert.equal(Groups.validateGroup({ id: 'G', memberIds: ['a'], members: [{ id: 'a', rank: 100 }] }).errors.includes('rank_out_of_range'), true);
  assert.equal(Groups.validateGroup({ id: 'G', memberIds: [], members: [] }).errors.includes('members_empty'), true);
});

test('双写字段：新字段与原字段同步，旧数据只读兼容', () => {
  const grabMember = Groups.withNewFields(grabTask('A1', { fallbackFor: 'A', fallbackRank: 2 }));
  assert.equal(grabMember.groupId, 'A');
  assert.equal(grabMember.rank, 2);
  assert.equal(grabMember.fallbackRank, 2, '抢课备选旧字段保持同步');
  const snipMember = Groups.withNewFields(snipTask('S2', 'G', 2));
  assert.equal(snipMember.groupId, 'G');
  assert.equal(snipMember.rank, 1);
  assert.equal(snipMember.replacement.rank, 2, '蹲课旧字段保持 1 起');
  const loose = Groups.withNewFields(grabTask('loose'));
  assert.equal(loose.groupId, undefined, '非组成员不写新字段');
  assert.equal(loose.rank, undefined);
});


test('统一调度键：先组内 rank 再组序，跨模式同一规则', () => {
  const fallbackRank1 = Groups.scheduleKeyOf({ id: 'A1', fallbackFor: 'A0', fallbackRank: 1 }, 1);
  const otherPrimary = Groups.scheduleKeyOf({ id: 'B0' }, 9);
  assert.equal(fallbackRank1.rank, 1);
  assert.equal(otherPrimary.rank, 0);
  assert.ok(Groups.compareSchedule(otherPrimary, fallbackRank1) < 0, 'rank 0 先于 rank 1，与组序无关');
  const early = { ...Groups.scheduleKeyOf({ id: 'C0' }, 2), index: 0 };
  const late = { ...Groups.scheduleKeyOf({ id: 'D0' }, 8), index: 1 };
  assert.ok(Groups.compareSchedule(early, late) < 0, '同 rank 按组序');
  const snipRank0 = Groups.scheduleKeyOf({ id: 'S1', replacement: { group: 'G', rank: 1 } }, 3);
  const grabRank0 = Groups.scheduleKeyOf({ id: 'G0' }, 5);
  assert.equal(snipRank0.rank, grabRank0.rank, '蹲课旧 rank 1 与抢课首选同为 0');
  assert.ok(Groups.compareSchedule(snipRank0, grabRank0) < 0, '同 rank 时组序小的先，与模式无关');
});
test('跨档案与纯函数隔离：组索引只依赖输入，不含档案字段', () => {
  const courses = [grabTask('A', { fallbackIds: ['A1'] }), grabTask('A1', { fallbackFor: 'A', fallbackRank: 1 })];
  const { groups } = Groups.buildGroups(courses, { selectedIdByGroup: { A: 'A1' }, originalByGroup: { A: { teachingClassId: 'ORIG' } } });
  const group = groups.get('A');
  assert.equal(group.selectedId, 'A1');
  assert.deepEqual(group.original, { teachingClassId: 'ORIG' });
  assert.equal(Object.keys(group).some(key => /profile/i.test(key)), false);
  const other = Groups.buildGroups([snipTask('X', 'Z', 1)]);
  assert.equal(groups.has('Z'), false, '不同输入互不影响');
  assert.equal(other.groups.has('A'), false);
});
