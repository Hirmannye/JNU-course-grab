'use strict';

// 统一有序任务组：抢课（grab）与蹲课（snip）共用同一套组结构与顺位语义。
// 组 = 有序 memberIds 数组；成员顺位 rank 从 0（最高优先级）到 99。
// 旧字段（抢课 fallbackFor/fallbackRank/fallbackIds；蹲课 replacement.group/replacement.rank 1 起）
// 只通过本模块的兼容读取函数解释，调度不再直接依赖它们。

const RANK_MIN = 0;
const { MAX_FALLBACKS: RANK_MAX } = require('../public/lib/course-rules');
const MAX_MEMBERS = RANK_MAX - RANK_MIN + 1;

function modeOf(course) {
  if (!course || typeof course !== 'object') return null;
  if (course.mode === 'grab') return 'grab';
  if (course.mode === 'snip') return 'snip';
  return course.fallbackFor || course.fallbackIds?.length ? 'grab' : 'snip';
}

// 组标识：新字段 groupId 优先，其次旧字段（蹲课 replacement.group / 抢课 fallbackFor、首选自身 id）。
function groupIdOf(course) {
  if (!course || typeof course !== 'object') return null;
  if (course.groupId) return String(course.groupId);
  if (course.group && typeof course.group === 'object' && course.group.id) return String(course.group.id);
  if (course.replacement && course.replacement.group) return String(course.replacement.group);
  if (course.fallbackFor) return String(course.fallbackFor);
  if (Array.isArray(course.fallbackIds) && course.fallbackIds.length) return String(course.id);
  // 组关系被清理但仍在只读观察的成员，自成单成员组，避免顺位判定拿到 null。
  if (course.securedWatch) return String(course.id);
  return null;
}

// 组内顺位（统一 0 起）：抢课首选 0、备选 1..n；蹲课旧 replacement.rank 1..n 转 0..n-1。
function rankOf(course, primary) {
  if (!course || typeof course !== 'object') return null;
  if (Number.isInteger(course.rank) && course.rank >= RANK_MIN) return course.rank;
  if (course.replacement && Number.isFinite(Number(course.replacement.rank))) {
    return Math.max(RANK_MIN, Number(course.replacement.rank) - 1);
  }
  if (course.fallbackFor) {
    const fallbackRank = Number(course.fallbackRank);
    if (Number.isInteger(fallbackRank) && fallbackRank > 0) return fallbackRank;
    const index = primary?.fallbackIds?.indexOf(course.id);
    return index >= 0 ? index + 1 : null;
  }
  if (Array.isArray(course.fallbackIds) && course.fallbackIds.length) return 0;
  if (groupIdOf(course)) return 0;
  return null;
}

function isGroupMember(course) {
  // 缺顺位的老成员也算组员：顺位在 buildGroups 里用 fallbackIds 顺序推导。
  return Boolean(groupIdOf(course));
}

// 建立组索引：Map<groupId, {id, mode, order, memberIds, selectedId, original}>。
// 纯函数：同样的 courses 与 meta 一定得到同样结果（memberIds 只由 rank 决定，与输入顺序无关）。
function buildGroups(courses, meta = {}) {
  const byId = new Map();
  for (const course of Array.isArray(courses) ? courses : []) {
    if (course && typeof course.id === 'string') byId.set(course.id, course);
  }
  const groups = new Map();
  const invalid = [];
  for (const course of byId.values()) {
    if (!isGroupMember(course)) continue;
    const id = groupIdOf(course);
    const rank = rankOf(course, byId.get(id));
    if (rank < RANK_MIN || rank > RANK_MAX) {
      invalid.push({ id: course.id, groupId: id, reason: 'rank_out_of_range', rank });
      continue;
    }
    if (!groups.has(id)) {
      // order 未知时保持 null，由组内显式 order 或调用方回退决定，避免把未知当成 0 抢先。
      groups.set(id, { id, mode: modeOf(course), order: Number.isFinite(Number(course.order)) && Number(course.order) >= 1 ? Number(course.order) : null, memberIds: [], members: [] });
    }
    const group = groups.get(id);
    group.members.push({ id: course.id, rank });
  }
  for (const group of groups.values()) {
    for (const member of group.members.filter(item => item.rank === null)) {
      invalid.push({ id: member.id, groupId: group.id, reason: 'rank_unknown' });
    }
    group.members = group.members.filter(member => member.rank !== null);
    group.members.sort((left, right) => left.rank - right.rank || String(left.id).localeCompare(String(right.id)));
    const seen = new Set();
    const kept = [];
    for (const member of group.members) {
      if (seen.has(member.rank)) {
        invalid.push({ id: member.id, groupId: group.id, reason: 'duplicate_rank', rank: member.rank });
        continue;
      }
      seen.add(member.rank);
      kept.push(member);
    }
    if (kept.length > MAX_MEMBERS) {
      invalid.push({ id: group.id, groupId: group.id, reason: 'too_many_members', count: kept.length });
      continue;
    }
    group.members = kept;
    group.memberIds = kept.map(member => member.id);
    // 组的用户顺序：首选任务的 order 优先；首选没设 order 时取组内最小的显式 order。
    const primaryOrder = Number(byId.get(kept.find(member => member.rank === 0)?.id)?.order);
    const memberOrders = group.members.map(member => Number(byId.get(member.id)?.order)).filter(value => Number.isFinite(value) && value >= 1);
    if (Number.isFinite(primaryOrder) && primaryOrder >= 1) group.order = primaryOrder;
    else if (memberOrders.length) group.order = Math.min(...memberOrders);
    const selected = meta.selectedIdByGroup?.[group.id] ?? null;
    group.selectedId = selected && group.memberIds.includes(selected) ? selected : null;
    group.original = meta.originalByGroup?.[group.id] ?? null;
  }
  return { groups, byId, invalid };
}

// 调度键：组内顺位优先（统一 0 起），其次用户组序，再按模式与原始位置稳定。
function scheduleKeyOf(course, groupOrder = null, primary) {
  const groupId = groupIdOf(course);
  const rank = rankOf(course, primary);
  const grouped = Boolean(groupId) && rank !== null;
  const raw = groupOrder === null || groupOrder === undefined ? null : Number(groupOrder);
  return {
    grouped,
    rank: grouped ? rank : 0,
    groupOrder: Number.isFinite(raw) ? raw : null,
    mode: modeOf(course),
  };
}

function compareSchedule(left, right) {
  if (left.rank !== right.rank) return left.rank - right.rank;
  if (left.groupOrder !== right.groupOrder) {
    if (left.groupOrder !== null && right.groupOrder !== null) return left.groupOrder - right.groupOrder;
    return left.groupOrder !== null ? -1 : 1;
  }
  if (left.mode !== right.mode) return (left.mode === 'grab' ? 0 : 1) - (right.mode === 'grab' ? 0 : 1);
  return (left.index || 0) - (right.index || 0);
}

// 组内队首：按 rank 升序，跳过已满员/确认冲突/锁定/退役成员；在途与待核验成员保留为队首（等待而非跳过）。
function headOf(group, byId, options = {}) {
  if (!group) return null;
  const isFull = options.isFull || (() => false);
  const isConflict = options.isConflict || (() => false);
  const isLocked = options.isLocked || (() => false);
  const isRetired = options.isRetired || (() => false);
  for (const id of group.memberIds) {
    const course = byId.get(id);
    if (!course) continue;
    if (isRetired(course)) continue;
    if (isFull(course) || isConflict(course) || isLocked(course)) continue;
    return course;
  }
  return null;
}

// 全局顺位比较：先 rank，再组序，再成员序，最后 id。
function compareCandidates(left, right) {
  const rankDiff = (left.rank || 0) - (right.rank || 0);
  if (rankDiff) return rankDiff;
  const orderDiff = (left.groupOrder || 0) - (right.groupOrder || 0);
  if (orderDiff) return orderDiff;
  const memberDiff = (left.memberSeq || 0) - (right.memberSeq || 0);
  if (memberDiff) return memberDiff;
  return String(left.id).localeCompare(String(right.id));
}

// 从当前可发成员里取全局最小；不可发（被时间闸门拦住）的成员不参与比较，避免队头阻塞。
function pickNext(candidates, now, sendAt = () => 0) {
  let best = null;
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (!candidate) continue;
    if (sendAt(candidate) > now) continue;
    if (!best || compareCandidates(candidate, best) < 0) best = candidate;
  }
  return best;
}

// 校验组结构：memberIds 与 rank 连续、无重复、长度合法，选中/原课归属正确。
function validateGroup(group) {
  const errors = [];
  if (!group || typeof group !== 'object') return { ok: false, errors: ['group_missing'] };
  if (!group.id) errors.push('group_id_missing');
  if (!Array.isArray(group.memberIds) || !group.memberIds.length) errors.push('members_empty');
  else if (group.memberIds.length > MAX_MEMBERS) errors.push('members_too_many');
  else if (new Set(group.memberIds).size !== group.memberIds.length) errors.push('members_duplicate');
  const ranks = (group.members || []).map(member => member.rank);
  if (new Set(ranks).size !== ranks.length) errors.push('rank_duplicate');
  if (ranks.some(rank => rank < RANK_MIN || rank > RANK_MAX)) errors.push('rank_out_of_range');
  if (group.selectedId && !group.memberIds.includes(group.selectedId) && !group.original) errors.push('selected_outside_group');
  return { ok: errors.length === 0, errors };
}

// 把旧字段补写成新字段（双写），供落盘与后续调度共用；不改动其他字段。
function withNewFields(course) {
  const id = groupIdOf(course);
  const rank = rankOf(course);
  if (!course || id === null || rank === null) return course;
  const next = { ...course, groupId: id, rank };
  // 旧字段保持同步，前端与预设仍在使用。
  if (modeOf(course) === 'grab') {
    if (rank > 0) next.fallbackRank = rank;
    if (rank === 0) delete next.fallbackRank;
  } else if (next.replacement) {
    next.replacement = { ...next.replacement, group: id, rank: rank + 1 };
  }
  return next;
}

module.exports = {
  RANK_MIN,
  RANK_MAX,
  MAX_MEMBERS,
  modeOf,
  groupIdOf,
  rankOf,
  isGroupMember,
  buildGroups,
  headOf,
  compareCandidates,
  scheduleKeyOf,
  compareSchedule,
  pickNext,
  validateGroup,
  withNewFields,
};
