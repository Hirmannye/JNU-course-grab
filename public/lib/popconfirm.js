/*
 * 气泡确认（Popconfirm）
 * 浏览器全局：window.Popconfirm；Node：require('./lib/popconfirm.js')
 * CSP 安全：仅用 textContent 与 CSSOM setProperty，不拼 innerHTML、不写内联样式属性。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Popconfirm = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const GAP = 10;
  const VIEWPORT_MARGIN = 10;
  const DEFAULT_WIDTH = 260;

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), Math.max(min, max));
  }

  function computePlacement(anchorRect, box, viewport, options = {}) {
    const gap = options.gap == null ? GAP : options.gap;
    const margin = options.margin == null ? VIEWPORT_MARGIN : options.margin;
    if (!anchorRect || !(anchorRect.width > 0) || !(anchorRect.height > 0)) {
      return {
        placement: 'center',
        x: Math.max(margin, (viewport.width - box.width) / 2),
        y: Math.max(margin, (viewport.height - box.height) / 2),
        arrowX: box.width / 2,
      };
    }
    const maxX = Math.max(margin, viewport.width - box.width - margin);
    const maxY = Math.max(margin, viewport.height - box.height - margin);
    const centerX = anchorRect.left + anchorRect.width / 2;
    const anchorBottom = anchorRect.bottom != null ? anchorRect.bottom : anchorRect.top + anchorRect.height;
    const x = clamp(centerX - box.width / 2, margin, maxX);

    const topY = anchorRect.top - box.height - gap;
    const bottomY = anchorBottom + gap;
    const topFits = topY >= margin;
    const bottomFits = bottomY + box.height <= viewport.height - margin;

    let placement = 'top';
    let y;
    if (topFits) y = topY;
    else if (bottomFits) { placement = 'bottom'; y = bottomY; }
    else {
      const spaceAbove = anchorRect.top - margin;
      const spaceBelow = viewport.height - margin - anchorBottom;
      placement = spaceBelow >= spaceAbove ? 'bottom' : 'top';
      y = clamp(placement === 'top' ? topY : bottomY, margin, maxY);
    }
    y = clamp(y, margin, maxY);
    const arrowX = clamp(centerX - x, 14, Math.max(14, box.width - 14));
    return { placement, x, y, arrowX };
  }

  function deriveCopy(opts = {}) {
    const raw = String(opts.fallbackMessage != null ? opts.fallbackMessage : (opts.message != null ? opts.message : '')).trim();
    const clean = raw.replace(/\s*\n+\s*/g, ' ').replace(/[ \t]+/g, ' ').trim();
    let title = typeof opts.title === 'string' && opts.title.trim() ? opts.title.trim() : '';
    let detail = opts.detail != null ? String(opts.detail) : '';
    if (!title) {
      const m = clean.match(/^(.{1,34}?[？?])(.*)$/);
      if (m) {
        title = m[1];
        if (opts.detail == null) detail = m[2].replace(/^[\s（(]+|[\s）)]+$/g, '').trim() || clean;
      } else {
        title = clean.length > 28 ? clean.slice(0, 27) + '…' : (clean || '请确认操作');
        if (opts.detail == null) detail = clean.length > 28 ? clean : '';
      }
    } else if (opts.detail == null) {
      detail = raw;
    }
    return { title, detail };
  }

  let docRef = null;
  let winRef = null;
  let bubble = null;
  let iconEl = null;
  let titleEl = null;
  let detailEl = null;
  let cancelBtn = null;
  let confirmBtn = null;
  let active = null;

  function isVisibleElement(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function' || el.nodeType !== 1) return false;
    if (el.isConnected === false) return false;
    const rect = el.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return false;
    try {
      const style = (winRef || el.ownerDocument?.defaultView)?.getComputedStyle?.(el);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    } catch (_) {}
    return true;
  }

  function ensureDom() {
    if (bubble && bubble.isConnected && docRef === document) return;
    docRef = document;
    winRef = docRef.defaultView || window;

    bubble = docRef.createElement('div');
    bubble.id = 'kcPopconfirm';
    bubble.className = 'kc-pc';
    bubble.setAttribute('role', 'alertdialog');
    bubble.setAttribute('aria-labelledby', 'kcPcTitle');
    bubble.setAttribute('aria-describedby', 'kcPcDetail');
    bubble.hidden = true;

    const arrow = docRef.createElement('span');
    arrow.className = 'kc-pc-arrow';
    arrow.setAttribute('aria-hidden', 'true');

    const head = docRef.createElement('div');
    head.className = 'kc-pc-head';
    iconEl = docRef.createElement('span');
    iconEl.className = 'kc-pc-icon';
    iconEl.setAttribute('aria-hidden', 'true');
    iconEl.textContent = '!';
    titleEl = docRef.createElement('strong');
    titleEl.id = 'kcPcTitle';
    titleEl.className = 'kc-pc-title';
    head.append(iconEl, titleEl);

    detailEl = docRef.createElement('p');
    detailEl.id = 'kcPcDetail';
    detailEl.className = 'kc-pc-detail';

    const foot = docRef.createElement('div');
    foot.className = 'kc-pc-foot';
    cancelBtn = docRef.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'kc-pc-btn kc-pc-cancel';
    cancelBtn.textContent = '取消';
    confirmBtn = docRef.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'kc-pc-btn kc-pc-confirm';
    confirmBtn.textContent = '确认';
    foot.append(cancelBtn, confirmBtn);

    bubble.append(arrow, head, detailEl, foot);
    bubble.addEventListener('click', event => event.stopPropagation());
    (docRef.body || docRef.documentElement).appendChild(bubble);
  }

  function positionBubble(anchor) {
    if (!bubble || !active) return;
    if (anchor && !isVisibleElement(anchor)) {
      close(false);
      return;
    }
    const rect = anchor ? anchor.getBoundingClientRect() : null;
    const boxRect = bubble.getBoundingClientRect();
    const box = { width: boxRect.width || DEFAULT_WIDTH, height: boxRect.height || 110 };
    const viewport = { width: winRef.innerWidth || 1024, height: winRef.innerHeight || 768 };
    const pos = computePlacement(rect, box, viewport);
    bubble.setAttribute('data-placement', pos.placement);
    bubble.style.setProperty('--pc-x', Math.round(pos.x) + 'px');
    bubble.style.setProperty('--pc-y', Math.round(pos.y) + 'px');
    bubble.style.setProperty('--pc-arrow-left', Math.round(pos.arrowX - 6) + 'px');
  }

  function close(value) {
    const current = active;
    if (!current) return false;
    active = null;
    try { current.ac.abort(); } catch (_) {}
    if (bubble) {
      bubble.hidden = true;
      bubble.classList.remove('is-open', 'is-danger');
      bubble.setAttribute('data-placement', 'top');
    }
    const restoreTarget = isVisibleElement(current.anchor) ? current.anchor :
      (isVisibleElement(current.previousFocus) ? current.previousFocus : null);
    if (restoreTarget && typeof restoreTarget.focus === 'function') {
      try { restoreTarget.focus({ preventScroll: true }); } catch (_) {}
    }
    current.resolve(Boolean(value));
    return true;
  }

  function show(opts = {}) {
    ensureDom();
    close(false);

    const copy = deriveCopy(opts);
    const isDanger = Boolean(opts.danger);
    const explicitAnchor = opts.anchor && typeof opts.anchor.getBoundingClientRect === 'function' ? opts.anchor : null;
    const anchor = isVisibleElement(explicitAnchor) ? explicitAnchor :
      (isVisibleElement(docRef.activeElement) && docRef.activeElement !== docRef.body ? docRef.activeElement : null);
    const previousFocus = docRef.activeElement;

    titleEl.textContent = copy.title;
    detailEl.textContent = copy.detail;
    detailEl.hidden = !copy.detail;
    confirmBtn.textContent = opts.confirmText || '确认';
    cancelBtn.textContent = opts.cancelText || '取消';
    bubble.classList.toggle('is-danger', isDanger);
    iconEl.textContent = isDanger ? '!' : '?';

    const ac = new AbortController();
    let resolvePromise;
    const promise = new Promise(resolve => { resolvePromise = resolve; });
    active = { ac, resolve: resolvePromise, anchor, previousFocus };

    bubble.hidden = false;
    bubble.classList.add('is-open');
    positionBubble(anchor);
    detailEl.scrollTop = 0;
    try { cancelBtn.focus({ preventScroll: true }); } catch (_) {}

    cancelBtn.addEventListener('click', () => close(false), { signal: ac.signal });
    confirmBtn.addEventListener('click', () => close(true), { signal: ac.signal });

    bubble.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      event.preventDefault();
      const targets = [cancelBtn, confirmBtn];
      if (!detailEl.hidden && detailEl.scrollHeight > detailEl.clientHeight) targets.push(detailEl);
      const index = targets.indexOf(docRef.activeElement);
      const next = targets[(index + (event.shiftKey ? targets.length - 1 : 1)) % targets.length];
      if (next === detailEl) detailEl.tabIndex = -1;
      try { next.focus({ preventScroll: true }); } catch (_) {}
    }, { signal: ac.signal });

    docRef.addEventListener('pointerdown', event => {
      if (!active) return;
      if (bubble.contains(event.target)) return;
      if (anchor && anchor.contains(event.target)) return;
      close(false);
    }, { capture: true, signal: ac.signal });

    winRef.addEventListener('keydown', event => {
      if (!active || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close(false);
    }, { capture: true, signal: ac.signal });

    const reposition = () => positionBubble(anchor);
    winRef.addEventListener('resize', reposition, { signal: ac.signal });
    docRef.addEventListener('scroll', reposition, { capture: true, signal: ac.signal });

    return promise;
  }

  function destroy() {
    close(false);
    if (bubble && bubble.parentNode) bubble.parentNode.removeChild(bubble);
    bubble = null;
    iconEl = null;
    titleEl = null;
    detailEl = null;
    cancelBtn = null;
    confirmBtn = null;
  }

  return {
    computePlacement,
    deriveCopy,
    show,
    close: value => close(value === undefined ? false : value),
    isOpen: () => Boolean(active),
    destroy,
  };
});
