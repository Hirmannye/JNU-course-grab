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

  const PAGE_IDS = ['tasksPage', 'creditsPage', 'planningPage', 'profilesPage', 'catalogPage'];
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
      controllers.get(workspacePanes).setChangeHandler(onChange);
      return;
    }

    const pages = new Map();
    for (const id of PAGE_IDS) {
      const page = doc.getElementById(id);
      if (page) pages.set(id, page);
    }
    if (!pages.size) return;

    const navButtons = Array.from(nav.querySelectorAll('button[aria-controls]'));
    const navById = new Map();
    for (const button of navButtons) {
      const id = button.getAttribute('aria-controls');
      if (id && pages.has(id) && !navById.has(id)) navById.set(id, button);
    }
    const pageOrder = PAGE_IDS.filter(id => pages.has(id));

    // 工具栏属于活动任务页；若旧标记仍在页外，随原节点归入 tasksPage。
    const tasksPage = pages.get('tasksPage');
    const taskToolbar = doc.getElementById('taskToolbar');
    if (tasksPage && taskToolbar && !tasksPage.contains(taskToolbar)) {
      tasksPage.insertBefore(taskToolbar, tasksPage.firstChild);
    }

    let initialPageId = null;
    for (const button of navButtons) {
      if (button.getAttribute('aria-current') === 'page') {
        const id = button.getAttribute('aria-controls');
        if (pages.has(id)) { initialPageId = id; break; }
      }
    }
    if (!initialPageId && pages.has('tasksPage')) initialPageId = 'tasksPage';
    if (!initialPageId) initialPageId = pageOrder[0];

    const state = {
      split: false,
      activePane: 1,
      pane1PageId: initialPageId,
      pane2PageId: null,
    };
    let changeHandler = typeof onChange === 'function' ? onChange : null;
    const setChangeHandler = value => { changeHandler = typeof value === 'function' ? value : null; };
    const emitChange = () => { if (changeHandler) changeHandler(); };
    const activePageId = () => state.split && state.activePane === 2 ? state.pane2PageId : state.pane1PageId;

    const pane1Title = pane1.querySelector('.pane-title');
    const pane2Title = pane2.querySelector('.pane-title');
    const splitButton = pane1.querySelector('#splitViewButton') || doc.getElementById('splitViewButton');
    const closeButton = pane2.querySelector('#closeSplitButton') || doc.getElementById('closeSplitButton');

    function setPaneTitle(titleNode, pageId) {
      if (!titleNode) return;
      titleNode.textContent = pageId ? labelOf(navById.get(pageId)) : '';
    }

    function render() {
      workspacePanes.classList.toggle('is-split', state.split);
      if (splitButton) splitButton.hidden = state.split;
      pane1.hidden = false;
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

    nav.addEventListener('click', event => {
      const button = closestElement(event.target, 'button[aria-controls]');
      if (!button || !nav.contains(button)) return;
      const targetId = button.getAttribute('aria-controls');
      if (!pages.has(targetId)) return;
      if (state.split && targetId === state.pane2PageId) {
        setActivePane(2);
        return;
      }
      if (targetId === state.pane1PageId) {
        setActivePane(1);
        return;
      }
      if (state.split && state.activePane === 2) {
        const oldPage = pages.get(state.pane2PageId);
        if (oldPage && oldPage.parentElement !== pane1) pane1.appendChild(oldPage);
        pane2.appendChild(pages.get(targetId));
        state.pane2PageId = targetId;
        state.activePane = 2;
      } else {
        state.pane1PageId = targetId;
        state.activePane = 1;
      }
      render();
      emitChange();
    });

    if (splitButton) {
      splitButton.addEventListener('click', () => {
        if (state.split) return;
        let secondId = state.pane1PageId === 'creditsPage' ? 'tasksPage' : 'creditsPage';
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

    controllers.set(workspacePanes, { setChangeHandler });
    render();
  }

  return bindWorkspacePanes;
});
