/*
 * 工作台双页与侧栏纯前端组件（零外部依赖，CSP 安全 DOM：不拼 innerHTML、不写内联 style）。
 * 浏览器：window.bindWorkspacePanes(onChange)
 * Node 测试：const bindWorkspacePanes = require('../public/lib/workspace.js')
 * MIT License（与主项目一致）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.bindWorkspacePanes = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PAGE_IDS = ['profilesPage', 'creditsPage', 'planningPage', 'catalogPage', 'grabTasksPage', 'snipTasksPage', 'presetsPage', 'timetablePage', 'settingsPage'];
  const controllers = new WeakMap();
  const sidebarBindings = new WeakSet();

  function textOf(node) {
    return node ? String(node.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }

  function labelOf(button) {
    if (!button) return '';
    const navText = button.querySelector ? button.querySelector('.nav-text') : null;
    return textOf(navText) || textOf(button) || String(button.getAttribute('aria-label') || '').trim();
  }

  function closestElement(target, selector) {
    return target && typeof target.closest === 'function' ? target.closest(selector) : null;
  }

  function bindWorkspacePanes(onChange) {
    const doc = typeof document !== 'undefined' ? document : null;
    if (!doc) return;

    const appShell = doc.getElementById('appShell');
    const toggleSidebar = doc.getElementById('toggleSidebarButton');
    const syncSidebar = () => {
      if (!appShell || !toggleSidebar) return;
      const collapsed = appShell.classList.contains('sidebar-collapsed');
      const label = collapsed ? '展开侧栏' : '收起侧栏';
      toggleSidebar.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      toggleSidebar.setAttribute('title', label);
      toggleSidebar.setAttribute('aria-label', label);
    };
    if (appShell && toggleSidebar) {
      if (!sidebarBindings.has(toggleSidebar)) {
        sidebarBindings.add(toggleSidebar);
        toggleSidebar.addEventListener('click', () => {
          appShell.classList.toggle('sidebar-collapsed');
          syncSidebar();
        });
      }
      syncSidebar();
    }

    const workspacePanes = doc.getElementById('workspacePanes');
    const pane1 = doc.getElementById('pane1');
    const pane2 = doc.getElementById('pane2');
    const nav = doc.getElementById('workspaceNav');
    if (!workspacePanes || !pane1 || !pane2 || !nav) return;

    if (controllers.has(workspacePanes)) {
      const existing = controllers.get(workspacePanes);
      existing.setChangeHandler(onChange);
      return existing;
    }

    const pages = new Map();
    for (const id of PAGE_IDS) {
      const page = doc.getElementById(id);
      if (page) pages.set(id, page);
    }
    if (!pages.size) return;

    const navButtons = Array.from(nav.querySelectorAll('button[aria-controls]'));
    const settingsButton = doc.getElementById('openSettingsButton');
    if (settingsButton) navButtons.push(settingsButton);
    const navById = new Map();
    for (const button of navButtons) {
      const id = button.getAttribute('aria-controls');
      if (id && pages.has(id) && !navById.has(id)) navById.set(id, button);
    }
    const pageOrder = PAGE_IDS.filter(id => pages.has(id));

    // 初始页固定为抢课工作台，避免新导航把默认落点改到档案页。
    let initialPageId = pages.has('grabTasksPage') ? 'grabTasksPage' : null;
    if (!initialPageId) {
      for (const button of navButtons) {
        if (button.getAttribute('aria-current') === 'page') {
          const id = button.getAttribute('aria-controls');
          if (pages.has(id)) { initialPageId = id; break; }
        }
      }
    }
    if (!initialPageId) initialPageId = pageOrder[0];

    const state = {
      split: false,
      activePane: 1,
      pane1PageId: initialPageId,
      pane2PageId: null,
      splitRatio: 0.5,
    };
    let changeHandler = typeof onChange === 'function' ? onChange : null;
    const setChangeHandler = value => { changeHandler = typeof value === 'function' ? value : null; };
    const emitChange = () => { if (changeHandler) changeHandler(); };
    const activePageId = () => state.split && state.activePane === 2 ? state.pane2PageId : state.pane1PageId;

    function snapshot() {
      return {
        split: state.split,
        activePane: state.activePane,
        pane1PageId: state.pane1PageId,
        pane2PageId: state.pane2PageId,
        activePageId: activePageId(),
        pageIds: pageOrder.slice(),
      };
    }

    function isPageVisible(pageId) {
      return pages.has(pageId) && (pageId === state.pane1PageId || (state.split && pageId === state.pane2PageId));
    }

    function focusExisting(pageId) {
      if (state.split && pageId === state.pane2PageId) {
        setActivePane(2);
        return true;
      }
      if (pageId === state.pane1PageId) {
        setActivePane(1);
        return true;
      }
      return false;
    }

    function assignPane(paneNumber, pageId) {
      if (paneNumber === 2 && !state.split) {
        if (pageId === state.pane1PageId) {
          const fallback = pageOrder.find(id => id !== pageId);
          if (!fallback) return false;
          state.pane1PageId = fallback;
        }
        state.split = true;
        state.pane2PageId = pageId;
        state.activePane = 2;
        return true;
      }
      if (paneNumber === 1) {
        if (state.split && pageId === state.pane2PageId) state.pane2PageId = state.pane1PageId;
        state.pane1PageId = pageId;
        state.activePane = 1;
        return true;
      }
      if (!state.split) {
        state.split = true;
      }
      if (pageId === state.pane1PageId) state.pane1PageId = state.pane2PageId;
      state.pane2PageId = pageId;
      state.activePane = 2;
      return true;
    }

    function openPage(pageId, opts = {}) {
      if (!pages.has(pageId)) return false;
      if (focusExisting(pageId)) return true;
      const pane = opts.pane === 1 || opts.pane === 2 ? opts.pane : (state.split ? state.activePane : 1);
      if (!assignPane(pane, pageId)) return false;
      render();
      emitChange();
      return true;
    }

    function openAdjacentPage(pageId, opts = {}) {
      if (!pages.has(pageId)) return false;
      const side = opts.side === 'left' ? 'left' : 'right';
      if (!state.split) return state.pane1PageId ? openPair(state.pane1PageId, pageId) : openPage(pageId);
      if (side === 'right') {
        if (state.pane2PageId === pageId) return focusExisting(pageId) || true;
        if (state.pane1PageId === pageId) {
          state.pane1PageId = state.pane2PageId;
          state.pane2PageId = pageId;
        } else {
          state.pane2PageId = pageId;
        }
        state.activePane = 2;
      } else {
        if (state.pane1PageId === pageId) return focusExisting(pageId) || true;
        if (state.pane2PageId === pageId) state.pane2PageId = state.pane1PageId;
        state.pane1PageId = pageId;
        state.activePane = 1;
      }
      render();
      emitChange();
      return true;
    }

    function openPair(leftPageId, rightPageId) {
      if (!state.pane1PageId && pages.has(rightPageId)) return openPage(rightPageId);
      if (!pages.has(leftPageId) || !pages.has(rightPageId) || leftPageId === rightPageId) return false;
      if (state.split && state.pane1PageId === leftPageId && state.pane2PageId === rightPageId) {
        setActivePane(1);
        return true;
      }
      state.split = true;
      state.pane1PageId = leftPageId;
      state.pane2PageId = rightPageId;
      state.activePane = 1;
      render();
      emitChange();
      return true;
    }

    function swapPanes() {
      if (!state.split) return false;
      const active = activePageId();
      const left = state.pane1PageId;
      state.pane1PageId = state.pane2PageId;
      state.pane2PageId = left;
      state.activePane = active === state.pane1PageId ? 1 : (active === state.pane2PageId ? 2 : state.activePane);
      render();
      emitChange();
      return true;
    }

    const pane1Title = pane1.querySelector('.pane-title');
    const pane2Title = pane2.querySelector('.pane-title');
    const paneCloseButtons = [];
    for (const [paneNumber, pane] of [[1, pane1], [2, pane2]]) {
      let closeBtn = pane.querySelector('.pane-close-button');
      if (!closeBtn) {
        closeBtn = doc.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'pane-close-button';
        closeBtn.setAttribute('aria-label', '关闭页面 ' + paneNumber);
        closeBtn.setAttribute('title', '关闭页面');
        closeBtn.setAttribute('data-pane-close', String(paneNumber));
        closeBtn.textContent = '×';
        const head = pane.querySelector('.pane-head') || pane;
        head.append(closeBtn);
      }
      closeBtn.addEventListener('click', event => { event.stopPropagation(); closePane(paneNumber); });
      paneCloseButtons.push(closeBtn);
    }
    const splitButton = pane1.querySelector('#splitViewButton') || doc.getElementById('splitViewButton');
    const closeButton = pane2.querySelector('#closeSplitButton') || doc.getElementById('closeSplitButton');
    const swapButton = doc.getElementById('swapPanesButton');
    let splitter = workspacePanes.querySelector('.workspace-splitter');
    if (!splitter) {
      splitter = doc.createElement('div');
      splitter.className = 'workspace-splitter';
      splitter.setAttribute('role', 'separator');
      splitter.setAttribute('aria-orientation', 'vertical');
      splitter.setAttribute('aria-label', '调整双页宽度');
      splitter.setAttribute('aria-valuemin', '20');
      splitter.setAttribute('aria-valuemax', '80');
      splitter.tabIndex = 0;
      splitter.hidden = true;
      workspacePanes.insertBefore(splitter, pane2);
    }

    const SPLIT_MIN = 0.2;
    const SPLIT_MAX = 0.8;
    let drag = null;

    function setSplitRatio(value) {
      const clamped = Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, Number.isFinite(value) ? value : 0.5));
      state.splitRatio = clamped;
      workspacePanes.style.setProperty('--split-ratio', String(clamped));
      splitter.setAttribute('aria-valuenow', String(Math.round(clamped * 100)));
    }

    function finishDrag(event) {
      if (!drag || (event && event.pointerId !== drag.pointerId)) return;
      const { pointerId } = drag;
      drag = null;
      doc.body.classList.remove('workspace-resizing');
      if (splitter.hasPointerCapture(pointerId)) splitter.releasePointerCapture(pointerId);
    }

    function makeGearSvg() {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = doc.createElementNS(ns, 'svg');
      svg.setAttribute('class', 'nav-icon pane-title-svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.8');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('aria-hidden', 'true');
      const circle = doc.createElementNS(ns, 'circle');
      circle.setAttribute('cx', '12'); circle.setAttribute('cy', '12'); circle.setAttribute('r', '3.2');
      const path = doc.createElementNS(ns, 'path');
      path.setAttribute('d', 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 8.9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 8.9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 8.9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1.1z');
      svg.append(circle, path);
      return svg;
    }

    function setPaneTitle(titleNode, pageId) {
      if (!titleNode) return;
      const cacheKey = pageId || '';
      titleNode.dataset.pageId = cacheKey;
      if (titleNode.getAttribute('data-rendered-page') === cacheKey && titleNode.querySelector('.pane-title-text')) return;
      titleNode.setAttribute('data-rendered-page', cacheKey);
      let iconWrap = titleNode.querySelector('.pane-title-icon');
      if (!iconWrap) {
        iconWrap = doc.createElement('span');
        iconWrap.className = 'pane-title-icon';
        iconWrap.setAttribute('aria-hidden', 'true');
      }
      iconWrap.replaceChildren();
      if (pageId) {
        const navBtn = navById.get(pageId);
        const srcIcon = navBtn && typeof navBtn.querySelector === 'function' ? navBtn.querySelector('.nav-icon') : null;
        let svg = srcIcon ? srcIcon.cloneNode(true) : null;
        if (!svg && pageId === 'settingsPage') svg = makeGearSvg();
        if (svg) {
          svg.classList.add('pane-title-svg');
          iconWrap.appendChild(svg);
        }
      }
      iconWrap.hidden = !iconWrap.childNodes.length;
      const textSpan = doc.createElement('span');
      textSpan.className = 'pane-title-text';
      textSpan.textContent = pageId ? labelOf(navById.get(pageId)) : '';
      titleNode.replaceChildren(iconWrap, textSpan);
    }

    function render() {
      workspacePanes.classList.toggle('is-split', state.split);
      workspacePanes.classList.toggle('is-empty', !state.pane1PageId && !(state.split && state.pane2PageId));
      if (splitter) {
        splitter.hidden = !state.split;
        setSplitRatio(state.splitRatio);
      }
      if (splitButton) splitButton.hidden = state.split || !state.pane1PageId;
      if (closeButton) closeButton.hidden = !state.split;
      if (swapButton) swapButton.hidden = !state.split;
      if (paneCloseButtons[0]) paneCloseButtons[0].hidden = !state.pane1PageId;
      if (paneCloseButtons[1]) paneCloseButtons[1].hidden = !(state.split && state.pane2PageId);
      if (!state.split) finishDrag();
      pane1.hidden = !state.pane1PageId;
      pane2.hidden = !state.split;
      for (const id of pageOrder) {
        const page = pages.get(id);
        const inPane2 = state.split && id === state.pane2PageId;
        const targetPane = inPane2 ? pane2 : pane1;
        if (page.parentElement !== targetPane) targetPane.appendChild(page);
        page.hidden = !(id === state.pane1PageId || inPane2);
      }
      const activeId = activePageId();
      pane1.classList.toggle('is-active', state.activePane === 1 || !state.split);
      pane2.classList.toggle('is-active', state.split && state.activePane === 2);
      for (const button of navButtons) {
        if (button.getAttribute('aria-controls') === activeId) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
      }
      setPaneTitle(pane1Title, state.pane1PageId);
      setPaneTitle(pane2Title, state.split ? state.pane2PageId : null);
    }

    function closePane(paneNumber) {
      if (paneNumber === 1) {
        if (state.split) {
          const remaining = state.pane2PageId;
          state.split = false;
          state.pane2PageId = null;
          state.pane1PageId = remaining;
          state.activePane = 1;
        } else if (state.pane1PageId) {
          state.pane1PageId = null;
        } else {
          return false;
        }
      } else {
        if (!state.split) return false;
        const remaining = state.pane1PageId;
        state.split = false;
        state.pane2PageId = null;
        state.pane1PageId = remaining;
        state.activePane = 1;
      }
      render();
      emitChange();
      return true;
    }

    function restorePageOrder() {
      for (const id of pageOrder) {
        const page = pages.get(id);
        if (page) pane1.appendChild(page);
      }
    }

    function setActivePane(paneNumber) {
      if (!state.split) paneNumber = 1;
      if (paneNumber !== 1 && paneNumber !== 2) return;
      if (state.activePane === paneNumber) return;
      state.activePane = paneNumber;
      render();
    }

    function focusPane(paneNumber, event) {
      if (closestElement(event && event.target, '#closeSplitButton')) return;
      if (paneNumber === 2 && !state.split) return;
      setActivePane(paneNumber);
    }

    pane1.addEventListener('click', event => focusPane(1, event));
    pane1.addEventListener('focusin', event => focusPane(1, event));
    pane2.addEventListener('click', event => focusPane(2, event));
    pane2.addEventListener('focusin', event => focusPane(2, event));

    for (const [pageId, button] of navById) {
      button.addEventListener('click', () => openPage(pageId));
    }

    if (swapButton) swapButton.addEventListener('click', () => swapPanes());

    if (splitButton) {
      splitButton.addEventListener('click', () => {
        if (state.split) return;
        let secondId = state.pane1PageId === 'creditsPage' ? 'grabTasksPage' : 'creditsPage';
        if (state.pane1PageId === 'catalogPage') secondId = 'planningPage';
        if (!pages.has(secondId) || secondId === state.pane1PageId) {
          secondId = pageOrder.find(id => id !== state.pane1PageId) || null;
        }
        if (!secondId) return;
        pane2.appendChild(pages.get(secondId));
        state.split = true;
        state.pane2PageId = secondId;
        state.activePane = 1;
        render();
        emitChange();
      });
    }

    if (closeButton) {
      closeButton.addEventListener('click', () => {
        if (!state.split) return;
        const keepId = state.activePane === 2 ? state.pane2PageId : state.pane1PageId;
        restorePageOrder();
        state.split = false;
        state.pane2PageId = null;
        state.pane1PageId = keepId || state.pane1PageId;
        state.activePane = 1;
        render();
        emitChange();
      });
    }

    splitter.addEventListener('pointerdown', event => {
      if (!state.split || drag || event.button !== 0) return;
      event.preventDefault();
      drag = { pointerId: event.pointerId, original: state.splitRatio };
      splitter.focus({ preventScroll: true });
      doc.body.classList.add('workspace-resizing');
      try { splitter.setPointerCapture(event.pointerId); } catch (_) {}
    });
    splitter.addEventListener('pointermove', event => {
      if (event.pointerId !== drag?.pointerId) return;
      const rect = workspacePanes.getBoundingClientRect();
      // Quilt DOM renderer 按分隔条中心计算比例，扣除分隔条占用的宽度。
      const gap = splitter.offsetWidth;
      setSplitRatio((event.clientX - rect.left - gap / 2) / Math.max(1, rect.width - gap));
    });
    splitter.addEventListener('pointerup', finishDrag);
    splitter.addEventListener('pointercancel', finishDrag);
    splitter.addEventListener('lostpointercapture', finishDrag);
    splitter.addEventListener('keydown', event => {
      if (!state.split) return;
      if (event.key === 'Escape' && drag) {
        setSplitRatio(drag.original);
        finishDrag();
        return;
      }
      let next = state.splitRatio;
      if (event.key === 'ArrowLeft') next -= event.shiftKey ? 0.05 : 0.02;
      else if (event.key === 'ArrowRight') next += event.shiftKey ? 0.05 : 0.02;
      else if (event.key === 'Home') next = SPLIT_MIN;
      else if (event.key === 'End') next = SPLIT_MAX;
      else return;
      event.preventDefault();
      setSplitRatio(next);
    });
    splitter.addEventListener('dblclick', () => { if (state.split) setSplitRatio(0.5); });

    const controller = { openPage, openAdjacentPage, openPair, swapPanes, getState: snapshot, isPageVisible, setChangeHandler };
    controllers.set(workspacePanes, controller);
    render();
    return controller;
  }

  return bindWorkspacePanes;
});
