/*
 * 备选清单拖拽手势纯规则（上/下边缘分割线插前插后、行中央悬停挂备选）与悬停计时器
 * 浏览器全局：window.FallbackDrag；Node：require('./lib/fallback-drag.js')
 * 上限直接读取共享 course-rules.js 的 MAX_FALLBACKS，不另设常量。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./course-rules.js'));
  else root.FallbackDrag = factory(root.CourseRules);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (SharedRules) {
  'use strict';

  const DEFAULT_HOVER_MS = 3000;

  function maxFallbacksOf(rules) {
    const source = rules || SharedRules;
    const value = source && source.MAX_FALLBACKS;
    if (!Number.isInteger(value) || value <= 0) throw new Error('共享规则 Rules.MAX_FALLBACKS 无效，请检查 course-rules.js 加载');
    return value;
  }

  // 上/下边缘为分割插入线热区（before/after），行中央为停留挂备选热区（attach）
  function resolveDropZone(clientY, rect) {
    if (!rect || !(rect.height > 0)) return { zone: 'before' };
    const y = Number(clientY);
    if (!Number.isFinite(y)) return { zone: 'before' };
    const edge = Math.min(Math.max(8, rect.height * 0.22), 16);
    if (y <= rect.top + edge) return { zone: 'before' };
    if (y >= rect.bottom - edge) return { zone: 'after' };
    return { zone: 'attach' };
  }

  function classKeyOf(item) {
    return JSON.stringify([item.batchCode || '', String(item.teachingClassId || ''), String(item.testTeachingClassId || '')]);
  }

  function canAttachFallback(opts = {}) {
    const dragged = opts.dragged;
    const targetPrimary = opts.targetPrimary;
    const maxFb = opts.maxFallbacks == null ? maxFallbacksOf() : opts.maxFallbacks;
    if (!Number.isInteger(maxFb) || maxFb <= 0) return { ok: false, reason: '备选上限参数无效' };
    const groupOf = opts.groupOf || new Map();
    const isGrab = typeof opts.isGrab === 'function' ? opts.isGrab : item => item && item.mode === 'grab';
    const sameTerm = typeof opts.sameTerm === 'function' ? opts.sameTerm : (a, b) => String(a || '').trim() === String(b || '').trim();

    if (!dragged || !targetPrimary || dragged === targetPrimary) {
      return { ok: false, reason: '不能把课程添加为它自己的备选' };
    }
    if (!isGrab(dragged) || !isGrab(targetPrimary)) {
      return { ok: false, reason: '只有定时抢课课程可以设置备选（蹲课请用替换型蹲课）' };
    }
    const targetGroup = groupOf.get(targetPrimary);
    if (targetGroup && targetGroup[0] !== targetPrimary) {
      return { ok: false, reason: '目标课程本身是备选，不能嵌套备选' };
    }
    const effectiveGroup = targetGroup || [targetPrimary];
    if (!sameTerm(dragged.term, targetPrimary.term)) {
      return { ok: false, reason: '只有同一学期的课程才能加入同一备选组' };
    }
    if (effectiveGroup.includes(dragged)) {
      return { ok: false, reason: '该课程已在此备选组中' };
    }
    const draggedGroup = groupOf.get(dragged);
    const draggedOwnsGroup = !draggedGroup || draggedGroup[0] === dragged;
    if ((draggedOwnsGroup && draggedGroup && draggedGroup.length > 1) || (Array.isArray(dragged.fallbackIds) && dragged.fallbackIds.length > 0)) {
      return { ok: false, reason: '该课程自身带有备选，请先解除它的备选组（不支持备选套备选）' };
    }
    if (effectiveGroup.length - 1 >= maxFb) {
      return { ok: false, reason: '每个首选最多 ' + maxFb + ' 个备选（已达上限）' };
    }
    if (dragged.teachingClassId) {
      const key = classKeyOf(dragged);
      if (effectiveGroup.some(item => item.teachingClassId && classKeyOf(item) === key)) {
        return { ok: false, reason: '同组不能重复指定同一教学班和实验班' };
      }
    }
    return { ok: true, reason: '' };
  }

  function insertIndexForMove(fromIndex, rawInsertIndex, sameList) {
    return sameList && fromIndex >= 0 && fromIndex < rawInsertIndex ? rawInsertIndex - 1 : rawInsertIndex;
  }

  function createHoverTimer(opts = {}) {
    const delayMs = Number.isFinite(opts.delayMs) && opts.delayMs > 0 ? opts.delayMs : DEFAULT_HOVER_MS;
    const intervalMs = Number.isFinite(opts.intervalMs) && opts.intervalMs > 0 ? opts.intervalMs : 80;
    let key = null;
    let startedAt = 0;
    let timer = null;
    let done = false;

    function tick() {
      if (key === null || done) return;
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      const remainMs = Math.max(0, delayMs - elapsedMs);
      if (typeof opts.onUpdate === 'function') opts.onUpdate({ key, elapsedMs, remainMs, ready: remainMs <= 0 });
      if (remainMs <= 0) {
        done = true;
        if (timer !== null) { clearInterval(timer); timer = null; }
        if (typeof opts.onComplete === 'function') opts.onComplete(key);
      }
    }

    function cancel() {
      if (timer !== null) { clearInterval(timer); timer = null; }
      key = null;
      startedAt = 0;
      done = false;
    }

    function start(nextKey) {
      if (nextKey === undefined || nextKey === null) return;
      if (key === nextKey && (timer !== null || done)) return;
      cancel();
      key = nextKey;
      startedAt = Date.now();
      done = false;
      tick();
      if (!done) {
        timer = setInterval(tick, intervalMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
      }
    }

    return {
      start,
      cancel,
      dispose: cancel,
      tick,
      activeKey: () => key,
      isReady: expectedKey => Boolean(key !== null && done && (expectedKey === undefined || key === expectedKey)),
      elapsedMs: () => (key === null ? 0 : Math.max(0, Date.now() - startedAt)),
      delayMs: () => delayMs,
    };
  }

  return {
    DEFAULT_HOVER_MS,
    maxFallbacksOf,
    resolveDropZone,
    canAttachFallback,
    insertIndexForMove,
    createHoverTimer,
  };
});
