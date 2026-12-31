/*
 * 工作台功能提示气泡（Tooltip）与长说明卡片（Popover）
 * 浏览器全局：window.Tooltip；Node：require('./lib/tooltip.js')
 * CSP 安全：仅用 textContent 与 CSSOM setProperty，不拼 innerHTML、不写内联样式属性。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Tooltip = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const HOVER_DELAY_MS = 400;
  const LONG_PRESS_MS = 450;
  const GAP = 8;
  const VIEWPORT_MARGIN = 8;
  const POPOVER_TEXT_LENGTH = 56;
  const BUBBLE_ID = 'kcTooltipBubble';
  const TRIGGER_SELECTOR = '[data-tooltip], [data-popover], [title], button, [role="button"], summary, a[href]';

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), Math.max(min, max));
  }

  function computePlacement(anchorRect, box, viewport, options = {}) {
    const gap = options.gap == null ? GAP : options.gap;
    const margin = options.margin == null ? VIEWPORT_MARGIN : options.margin;
    const prefer = options.prefer === 'bottom' ? 'bottom' : 'top';
    const maxX = Math.max(margin, viewport.width - box.width - margin);
    const maxY = Math.max(margin, viewport.height - box.height - margin);
    const centerX = anchorRect.left + anchorRect.width / 2;
    const anchorBottom = anchorRect.bottom != null ? anchorRect.bottom : anchorRect.top + anchorRect.height;
    const x = clamp(centerX - box.width / 2, margin, maxX);

    const topY = anchorRect.top - box.height - gap;
    const bottomY = anchorBottom + gap;
    const topFits = topY >= margin;
    const bottomFits = bottomY + box.height <= viewport.height - margin;
    const other = prefer === 'top' ? 'bottom' : 'top';

    let placement = prefer;
    let y;
    if (prefer === 'top' && topFits) y = topY;
    else if (prefer === 'bottom' && bottomFits) y = bottomY;
    else if ((other === 'bottom' && bottomFits) || (other === 'top' && topFits)) {
      placement = other;
      y = other === 'top' ? topY : bottomY;
    } else {
      const spaceAbove = anchorRect.top - margin;
      const spaceBelow = viewport.height - margin - anchorBottom;
      placement = spaceBelow >= spaceAbove ? 'bottom' : 'top';
      y = clamp(placement === 'top' ? topY : bottomY, margin, maxY);
    }
    y = clamp(y, margin, maxY);
    const arrowX = clamp(centerX - x, 12, Math.max(12, box.width - 12));
    return { placement, x, y, arrowX };
  }

  function cleanText(value) {
    return String(value == null ? '' : value).replace(/[ \t]+/g, ' ').trim();
  }

  function createController(doc, win) {
    const savedTitles = new WeakMap();
    const savedDescribedBy = new Map();
    const touchedTriggers = new Set();
    let bubble = null;
    let activeTrigger = null;
    let activeAnchor = null;
    let activeKind = 'tooltip';
    let hoverTimer = null;
    let hoverTrigger = null;
    let pressTimer = null;
    let pressTrigger = null;
    let suppressClickUntil = 0;
    let lastEscapeTrigger = null;
    let destroyed = false;
    let lastPointerType = 'mouse';

    function ensureBubble() {
      if (bubble && bubble.isConnected) return bubble;
      bubble = doc.createElement('div');
      bubble.id = BUBBLE_ID;
      bubble.className = 'kc-bubble kc-tooltip';
      bubble.setAttribute('role', 'tooltip');
      bubble.setAttribute('aria-hidden', 'true');
      const arrow = doc.createElement('span');
      arrow.className = 'kc-bubble-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      const body = doc.createElement('span');
      body.className = 'kc-bubble-text';
      bubble.appendChild(arrow);
      bubble.appendChild(body);
      (doc.body || doc.documentElement).appendChild(bubble);
      return bubble;
    }

    function restoreTitle(el) {
      if (el && savedTitles.has(el)) {
        const original = savedTitles.get(el);
        if (el.getAttribute('title') === null) {
          if (original) el.setAttribute('title', original);
          else el.removeAttribute('title');
        }
        savedTitles.delete(el);
      }
    }

    function detachDescribedBy(el) {
      if (el && savedDescribedBy.has(el)) {
        const original = savedDescribedBy.get(el);
        if (original) el.setAttribute('aria-describedby', original);
        else el.removeAttribute('aria-describedby');
        savedDescribedBy.delete(el);
      }
    }

    function clearHoverTimer() {
      if (hoverTimer !== null) { win.clearTimeout(hoverTimer); hoverTimer = null; }
      if (hoverTrigger) {
        if (hoverTrigger !== activeTrigger) restoreTitle(hoverTrigger);
        hoverTrigger = null;
      }
    }

    function stashTitle(el) {
      const title = el.getAttribute('title');
      if (title != null && !savedTitles.has(el)) savedTitles.set(el, title);
      if (title != null) el.removeAttribute('title');
    }

    function clearPressTimer() {
      if (pressTimer !== null) { win.clearTimeout(pressTimer); pressTimer = null; }
      pressTrigger = null;
    }

    function isVisibleElement(el) {
      if (!el || el.nodeType !== 1 || !el.isConnected) return false;
      if (el.hidden) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }

    function findTrigger(target) {
      if (!target || target.nodeType !== 1 || typeof target.closest !== 'function') return null;
      if (bubble && bubble.contains(target)) return null;
      const ownTip = target.closest('[data-tooltip], [data-popover]');
      const direct = target.closest(TRIGGER_SELECTOR);
      const candidate = ownTip || direct;
      if (!candidate || !isVisibleElement(candidate)) return null;
      if (candidate.tagName === 'INPUT' || candidate.tagName === 'SELECT' || candidate.tagName === 'TEXTAREA') {
        if (!candidate.hasAttribute('data-tooltip') && !candidate.hasAttribute('data-popover')) return null;
      }
      return candidate;
    }

    function resolveAnchor(trigger) {
      if (!trigger) return null;
      if (trigger.matches('[data-tooltip], [data-popover]')) {
        const interactive = trigger.closest('button, [role="button"], summary, a[href]');
        return interactive || trigger;
      }
      if (!trigger.matches('button, [role="button"], summary, a[href]') && trigger.closest('button, [role="button"], summary, a[href]')) {
        return trigger.closest('button, [role="button"], summary, a[href]');
      }
      return trigger;
    }

    function describeTrigger(trigger) {
      if (!trigger) return { kind: 'tooltip', text: '', variant: 'dark' };
      const variant = trigger.getAttribute('data-tooltip-variant') === 'light' ? 'light' : 'dark';
      const popoverAttr = trigger.getAttribute('data-popover');
      if (popoverAttr != null && cleanText(popoverAttr)) {
        return { kind: 'popover', text: cleanText(popoverAttr), variant };
      }
      const explicit = trigger.getAttribute('data-tooltip');
      const title = savedTitles.has(trigger) ? savedTitles.get(trigger) : trigger.getAttribute('title');
      const label = trigger.getAttribute('aria-label');
      const visible = cleanText(trigger.textContent).replace(/\s+/g, ' ');
      const iconOnly = visible.length <= 2 || /^[⚙×✕↑↓←→+\-⟳↻▶◀☰…]+$/.test(visible);

      let text = cleanText(explicit || title || '');
      if (!text && iconOnly) text = cleanText(label || '');
      if (!text && !iconOnly && label && visible === '') text = cleanText(label);
      if (!text) return { kind: 'tooltip', text: '', variant };
      const kind = text.includes('\n') || text.length > POPOVER_TEXT_LENGTH ? 'popover' : 'tooltip';
      if (iconOnly && !label) trigger.setAttribute('aria-label', text);
      return { kind, text, variant };
    }

    function positionBubble() {
      if (!bubble || !activeTrigger || !activeAnchor) return false;
      if (!activeAnchor.isConnected || !activeTrigger.isConnected) { hide(); return false; }
      const anchorRect = activeAnchor.getBoundingClientRect();
      const box = { width: bubble.offsetWidth, height: bubble.offsetHeight };
      const viewport = { width: win.innerWidth || doc.documentElement.clientWidth || 1024, height: win.innerHeight || doc.documentElement.clientHeight || 768 };
      const pos = computePlacement(anchorRect, box, viewport, { prefer: 'top' });
      bubble.dataset.placement = pos.placement;
      bubble.style.setProperty('--tt-x', `${Math.round(pos.x)}px`);
      bubble.style.setProperty('--tt-y', `${Math.round(pos.y)}px`);
      bubble.style.setProperty('--tt-arrow-x', `${Math.round(pos.arrowX - 6)}px`);
      return true;
    }

    function showFor(trigger) {
      if (destroyed || !trigger || !isVisibleElement(trigger)) return false;
      const info = describeTrigger(trigger);
      if (!info.text) return false;
      if (activeTrigger !== trigger) hide();
      activeTrigger = trigger;
      activeAnchor = resolveAnchor(trigger) || trigger;
      activeKind = info.kind;
      touchedTriggers.add(trigger);

      stashTitle(trigger);

      const node = ensureBubble();
      node.querySelector('.kc-bubble-text').textContent = info.text;
      node.classList.toggle('kc-tooltip', info.kind === 'tooltip');
      node.classList.toggle('kc-popover', info.kind === 'popover');
      node.classList.toggle('is-light', info.variant === 'light');
      node.dataset.variant = info.variant;
      node.setAttribute('role', info.kind === 'tooltip' ? 'tooltip' : 'dialog');
      node.setAttribute('aria-label', info.kind === 'popover' ? '功能说明' : '');

      if (!savedDescribedBy.has(trigger)) savedDescribedBy.set(trigger, trigger.getAttribute('aria-describedby') || '');
      const prior = savedDescribedBy.get(trigger);
      trigger.setAttribute('aria-describedby', prior ? `${prior} ${BUBBLE_ID}` : BUBBLE_ID);

      node.classList.remove('is-visible');
      positionBubble();
      void node.offsetWidth;
      node.setAttribute('aria-hidden', 'false');
      node.classList.add('is-visible');
      return true;
    }

    function hide() {
      clearHoverTimer();
      if (activeTrigger) {
        restoreTitle(activeTrigger);
        detachDescribedBy(activeTrigger);
      }
      activeTrigger = null;
      activeAnchor = null;
      lastEscapeTrigger = null;
      if (bubble) {
        bubble.classList.remove('is-visible');
        bubble.setAttribute('aria-hidden', 'true');
      }
    }

    function scheduleHover(trigger, delay = HOVER_DELAY_MS) {
      clearHoverTimer();
      stashTitle(trigger);
      if (activeTrigger === trigger && bubble && bubble.classList.contains('is-visible')) return;
      hoverTrigger = trigger;
      hoverTimer = win.setTimeout(() => {
        hoverTimer = null;
        hoverTrigger = null;
        if (!trigger.isConnected || lastEscapeTrigger === trigger) { restoreTitle(trigger); return; }
        showFor(trigger);
      }, delay);
    }

    function onPointerOver(event) {
      if (event.pointerType === 'touch') return;
      lastPointerType = event.pointerType || 'mouse';
      const trigger = findTrigger(event.target);
      if (!trigger) return;
      if (trigger === lastEscapeTrigger) return;
      if (activeTrigger && !activeTrigger.contains(event.target) && activeTrigger !== trigger) hide();
      scheduleHover(trigger);
    }

    function onPointerOut(event) {
      if (event.pointerType === 'touch') return;
      const trigger = findTrigger(event.target);
      if (!trigger) return;
      if (lastEscapeTrigger === trigger) lastEscapeTrigger = null;
      if (event.relatedTarget && trigger.contains(event.relatedTarget)) return;
      if (hoverTimer !== null || activeTrigger === trigger) {
        clearHoverTimer();
        if (activeTrigger === trigger) hide();
      }
    }

    function onFocusIn(event) {
      const target = event.target;
      if (!target || target.nodeType !== 1) return;
      if (target.matches('input, select, textarea') && !target.hasAttribute('data-tooltip')) return;
      const trigger = findTrigger(target);
      if (!trigger) return;
      if (activeTrigger && activeTrigger !== trigger) hide();
      showFor(trigger);
    }

    function onFocusOut(event) {
      const trigger = findTrigger(event.target);
      if (!trigger) return;
      if (event.relatedTarget && trigger.contains(event.relatedTarget)) return;
      if (activeTrigger === trigger) hide();
    }

    function onKeyDown(event) {
      if (event.key === 'Escape') {
        if (activeTrigger) lastEscapeTrigger = activeTrigger;
        clearPressTimer();
        hide();
      }
    }

    function onPointerDown(event) {
      if (event.pointerType === 'touch') {
        lastPointerType = 'touch';
        clearPressTimer();
        const trigger = findTrigger(event.target);
        if (activeTrigger && activeTrigger !== trigger) hide();
        if (trigger) {
          pressTrigger = trigger;
          pressTimer = win.setTimeout(() => {
            pressTimer = null;
            const target = pressTrigger;
            pressTrigger = null;
            if (target && target.isConnected) {
              suppressClickUntil = Date.now() + 800;
              showFor(target);
            }
          }, LONG_PRESS_MS);
        }
        return;
      }
      if (activeTrigger && bubble && !bubble.contains(event.target) && !activeTrigger.contains(event.target)) {
        lastEscapeTrigger = null;
        hide();
      }
    }

    function onPointerUpOrCancel(event) {
      if (event.pointerType === 'touch') clearPressTimer();
    }

    function onClickCapture(event) {
      if (Date.now() < suppressClickUntil) {
        suppressClickUntil = 0;
        event.preventDefault();
        event.stopPropagation();
      } else if (lastPointerType === 'touch' && activeTrigger) {
        const trigger = findTrigger(event.target);
        if (!trigger || trigger !== activeTrigger) hide();
      }
    }

    function onViewportChange() {
      if (activeTrigger) positionBubble();
    }

    doc.addEventListener('pointerover', onPointerOver);
    doc.addEventListener('pointerout', onPointerOut);
    doc.addEventListener('focusin', onFocusIn);
    doc.addEventListener('focusout', onFocusOut);
    doc.addEventListener('keydown', onKeyDown);
    doc.addEventListener('pointerdown', onPointerDown);
    doc.addEventListener('pointerup', onPointerUpOrCancel);
    doc.addEventListener('pointercancel', onPointerUpOrCancel);
    doc.addEventListener('click', onClickCapture, true);
    win.addEventListener('resize', onViewportChange);
    doc.addEventListener('scroll', onViewportChange, true);

    return {
      show: (target) => {
        const el = typeof target === 'string' ? doc.querySelector(target) : target;
        const trigger = findTrigger(el) || el;
        return showFor(trigger);
      },
      hide,
      destroy() {
        if (destroyed) return;
        destroyed = true;
        clearHoverTimer();
        clearPressTimer();
        hide();
        for (const el of touchedTriggers) {
          restoreTitle(el);
          detachDescribedBy(el);
        }
        touchedTriggers.clear();
        savedDescribedBy.clear();
        if (bubble && bubble.parentNode) bubble.parentNode.removeChild(bubble);
        bubble = null;
        doc.removeEventListener('pointerover', onPointerOver);
        doc.removeEventListener('pointerout', onPointerOut);
        doc.removeEventListener('focusin', onFocusIn);
        doc.removeEventListener('focusout', onFocusOut);
        doc.removeEventListener('keydown', onKeyDown);
        doc.removeEventListener('pointerdown', onPointerDown);
        doc.removeEventListener('pointerup', onPointerUpOrCancel);
        doc.removeEventListener('pointercancel', onPointerUpOrCancel);
        doc.removeEventListener('click', onClickCapture, true);
        win.removeEventListener('resize', onViewportChange);
        doc.removeEventListener('scroll', onViewportChange, true);
      },
      get activeElement() { return activeTrigger; },
    };
  }

  let controller = null;
  const api = {
    computePlacement,
    HOVER_DELAY_MS,
    LONG_PRESS_MS,
    init(doc = typeof document !== 'undefined' ? document : null, win = typeof window !== 'undefined' ? window : null) {
      if (!doc || !win) return null;
      if (controller) return controller;
      controller = createController(doc, win);
      return controller;
    },
    show(target) { const c = api.init(); return c ? c.show(target) : false; },
    hide() { if (controller) controller.hide(); },
    destroy() { if (controller) { controller.destroy(); controller = null; } },
  };

  if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => api.init(), { once: true });
    } else {
      api.init();
    }
  }

  return api;
});
