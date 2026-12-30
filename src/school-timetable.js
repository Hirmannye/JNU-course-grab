'use strict';

const Rules = require('../public/lib/course-rules.js');
const { academicPages, academicTargets, isAcademicLogin, verifyAcademicAccount } = require('./academic-progress');

const timetableTarget = academicTargets.timetable || 'https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do#/xskcb';
const timetableEntry = timetableTarget.split('#')[0];
// 裸深链（.../wdkb/*default/index.do#/xskcb）在实站会直接 403：学校只有在从教务首页点菜单或带上
// 动态参数（t_s、gid_ 等，由学校生成）时才放行。这里只走「门户首页 → 我的课表」菜单这条官方路径，
// 不构造、不复用、不回传任何参数；兜底仍保留裸深链，失败时给明确文案。
const PORTAL_HOME = 'https://jw.jnu.edu.cn/';
const TIMETABLE_MENU_NAMES = ['我的课表', '学生课表', '我的课程表', '课表查询', '学生课表查询'];
const TIMETABLE_MODULE_PREFIX = '/jwapp/sys/wdkb/';
const TIMETABLE_TERM_RE = /^\d{4}-\d{4}-[1-9]\d*$/;

function cleanReason(error) {
  const raw = String((error && error.message) || error || '');
  return raw.replace(/\?[^\s'"]*/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

function toTermCode(value) {
  const text = String(value === undefined || value === null ? '' : value).trim().replace(/[－—–]/g, '-');
  if (!text) return '';
  const normalized = Rules.normalizeTerm(text);
  if (TIMETABLE_TERM_RE.test(normalized)) return normalized;
  // 学校把第三学期显示成「2025-2026学年 暑期 / 暑假」等中文标签，统一映射为 -3。
  const summer = /(\d{4})\s*(?:-\s*(\d{4}))?\s*(?:学年|年)?\s*[-\s]*(?:暑(?:假|期)|第\s*三\s*学期\s*\(?\s*暑)/.exec(text);
  if (summer) {
    const start = summer[1];
    const end = summer[2] || String(Number(start) + 1);
    return `${start}-${end}-3`;
  }
  const m = /(\d{4})\s*-\s*(\d{4})\s*(?:学年|年)?\s*第?\s*([1-9一二三四])\s*学期/.exec(text);
  if (m) {
    const idx = { 一: '1', 二: '2', 三: '3', 四: '4' }[m[3]] || m[3];
    return `${m[1]}-${m[2]}-${idx}`;
  }
  return '';
}

function needLoginError() {
  return Object.assign(new Error('需要完成统一认证后继续读取'), { code: 'NEED_LOGIN' });
}

function needLoginResult() {
  return { ok: false, code: 'NEED_LOGIN', retryable: true, error: '需要完成统一认证后继续读取课表' };
}

function fail(code, error, extra) {
  const out = { ok: false, error };
  if (code) out.code = code;
  // 附加可机读的阶段/降级提示，界面据此决定是否改走历史存档或未排课展示。
  if (extra && typeof extra === 'object') for (const key of Object.keys(extra)) out[key] = extra[key];
  return out;
}

// 以下 browser* 函数会传给 page.evaluate 序列化执行，内部不得引用模块作用域变量。
function browserPageState() {
  const visible = node => {
    if (!node || !node.getClientRects().length) return false;
    const style = window.getComputedStyle(node);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  };
  const masks = document.querySelectorAll('.el-loading-mask, .loading-mask, .bh-loading-mask, .emap-loading, .layui-layer-loading, [class*="loading-mask"], .jqx-grid-load, [aria-busy="true"]');
  const loading = Array.from(masks).some(visible);
  const container = Array.from(document.querySelectorAll('table, .el-table, .jqx-grid, [role="grid"], [class*="timetable" i], [class*="kb-table"], [class*="course-table"], [class*="xskcb"], [class*="kb-grid"]')).some(visible);
  const bodyText = document.body ? String(document.body.innerText || '') : '';
  const emptyRe = /本学期(?:暂无|无)课程|暂无课程(?:安排|信息)?|当前学期(?:暂无|无)课程|无课程安排|没有课程安排|共\s*0\s*门(?:课程)?|没有查到课程/;
  let explicitEmpty = emptyRe.test(bodyText.slice(0, 60000));
  if (!explicitEmpty) {
    for (const node of document.querySelectorAll('.el-table__empty-text, .empty-text, .no-data, .bh-empty-text, [class*="empty" i]')) {
      if (visible(node) && emptyRe.test(String(node.textContent || ''))) { explicitEmpty = true; break; }
    }
  }
  const hasChange = Array.from(document.querySelectorAll('button, a, [role="button"], .bh-btn, input[type="button"], span, div')).some(node => {
    if (!visible(node)) return false;
    const t = String(node.tagName === 'INPUT' ? node.value : (node.innerText || node.textContent || '')).replace(/\s+/g, '');
    return t === '更改' || t === '更改学期' || t === '切换学期' || t === '选择学期';
  });
  return { loading, container, hasChange, explicitEmpty };
}

function browserReadTermRaw() {
  // 第三学期在实站显示为「2026-2027学年 暑期 / 暑假」，这里也认这种中文标签。
  // 学校暑期可能只写一个年份（如「2026 暑期」），也可能写学年区间，两种都要认。
  const pattern = /(?:\d{4}\s*[-－—]\s*\d{4}\s*(?:学年|年)?\s*[-\s]*暑(?:假|期))|(?:\d{4}\s*(?:学年|年)?\s*暑(?:假|期))|(?:\d{4}\s*[-－—]\s*\d{4}\s*(?:(?:学年|年)?\s*第?\s*[一二三四1-9]\s*学期|-\s*[1-9]))/
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
  // 切换后全局变量可能仍指向默认学期，优先核对「更改」旁的实际页头。
  const heading = clean(document.body?.innerText).split('更改', 1)[0].trim().slice(-40);
  const displayed = pattern.exec(heading);
  if (displayed && heading.endsWith(displayed[0])) return displayed[0];
  const summerOnly = /\d{4}\s*(?:学年|年)?\s*暑(?:假|期)/.exec(heading);
  if (summerOnly) return summerOnly[0];
  for (const key of ['CURRENT_XNXQ', 'CURRENT_DQXNXQ', 'CURRENT_XNXQDM']) {
    const value = window[key];
    if (typeof value === 'string' || typeof value === 'number') {
      const m = pattern.exec(String(value));
      if (m) return m[0];
    }
  }
  const metaParams = (window.pageMeta && window.pageMeta.params) || {};
  for (const key of ['XNXQ', 'XNXQDM', 'DQXNXQ', 'xnxq']) {
    const m = pattern.exec(String(metaParams[key] || ''));
    if (m) return m[0];
  }
  const visible = node => {
    if (!node || !node.getClientRects().length) return false;
    const style = window.getComputedStyle(node);
    return style.display !== 'none' && style.visibility !== 'hidden';
  };
  const selects = Array.from(document.querySelectorAll('select'));
  const orderedSelects = [...selects.filter(s => visible(s)), ...selects.filter(s => !visible(s))];
  for (const select of orderedSelects) {
    const option = select.selectedOptions && select.selectedOptions[0];
    const text = option ? `${option.textContent} ${option.value}` : String(select.value || '');
    const m = pattern.exec(text);
    if (m) return m[0];
  }
  const controls = document.querySelectorAll('input[value], .bh-select-selected, .select2-selection__rendered, .el-select__placeholder, [class*="term" i], [class*="xnxq"], [id*="term" i], [id*="xnxq"]');
  const candidates = [];
  for (const node of controls) {
    if (node.tagName === 'OPTION' || node.tagName === 'SELECT') continue;
    const text = clean(node.tagName === 'INPUT' ? node.value : node.textContent).slice(0, 120);
    const m = pattern.exec(text);
    if (!m) continue;
    candidates.push({ text: m[0], pri: visible(node) ? 0 : 1, len: text.length });
  }
  candidates.sort((a, b) => a.pri - b.pri || a.len - b.len);
  if (candidates.length) return candidates[0].text;
  const hits = [];
  for (const node of document.querySelectorAll('span, div, a, button, h1, h2, h3, h4, td, th')) {
    if (!visible(node)) continue;
    const text = clean(node.textContent);
    if (!text || text.length > 60) continue;
    const m = pattern.exec(text);
    if (m) hits.push({ text: m[0], len: text.length });
  }
  hits.sort((a, b) => a.len - b.len);
  return hits.length ? hits[0].text : '';
}

// 页面内执行：按可见菜单文案点击，返回是否命中（只认文案，不依赖学校 DOM 结构）。
function browserClickTimetableMenu() {
  const names = ['我的课表', '学生课表', '我的课程表', '课表查询', '学生课表查询'];
  const clean = value => String(value || '').replace(/\s+/g, '');
  const visible = node => {
    if (!node || !node.getClientRects().length) return false;
    const style = window.getComputedStyle(node);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  };
  const clickableSelector = 'a, button, [role=link], [role=button], [onclick]';
  const click = node => { try { node.click(); return true; } catch (_) { return false; } };
  // 1) 可点击元素里文本完全等于菜单名：最可靠，优先命中真正的菜单项。
  for (const name of names) {
    for (const node of document.querySelectorAll(clickableSelector)) {
      if (!visible(node)) continue;
      if (clean(node.innerText || node.textContent) !== name) continue;
      if (click(node)) return true;
    }
  }
  // 2) 文本完全等于菜单名的节点：点它最近的可点击祖先（图标+文字的菜单项）。
  for (const name of names) {
    for (const node of document.querySelectorAll('span, li, div, p, td')) {
      if (!visible(node)) continue;
      if (clean(node.innerText || node.textContent) !== name) continue;
      const target = node.closest(clickableSelector) || node;
      if (click(target)) return true;
    }
  }
  // 3) 最后才放宽到「以菜单名结尾」，并取文本最短的那个，避免点到包住整块导航的外层容器。
  const loose = [];
  for (const name of names) {
    for (const node of document.querySelectorAll(clickableSelector)) {
      if (!visible(node)) continue;
      const value = clean(node.innerText || node.textContent);
      if (value.endsWith(name)) loose.push({ node, len: value.length });
    }
  }
  loose.sort((a, b) => a.len - b.len);
  for (const item of loose) if (click(item.node)) return true;
  return false;
}
// 页面内执行：识别学校返回的 403/无权限页（正常课表页不会命中）。
function browserIsForbiddenPage() {
  const text = String(document.body ? document.body.innerText : '').slice(0, 8000);
  if (!text) return false;
  if (!/403|Forbidden|无权访问|没有权限|禁止访问|访问被拒绝|未授权/.test(text)) return false;
  return !document.querySelector('table, [role=grid], [class*=timetable i], [class*=kb-table i]');
}

function isTimetableModuleUrl(value) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.hostname === 'jw.jnu.edu.cn' && url.pathname.startsWith(TIMETABLE_MODULE_PREFIX);
}



function isForbiddenPage(status) {
  return status === 401 || status === 403;
}

// 官方路径（优先）：教务首页 → 「我的课表」菜单，让学校自己生成动态参数并跳转。
// 学校可能用新开标签页打开课表，这里同时兼容「原标签跳转」与「新标签打开」。
// 菜单可能晚于首帧渲染，点击后也可能延迟弹标签，所以两段都用有界轮询。
// 返回最终落在课表模块的页面，失败返回 null；不记录、不构造、不回传任何参数。
async function openTimetableByMenu(page, options = {}) {
  const timeoutMs = options.menuTimeoutMs || 6000;
  const navTimeoutMs = options.menuNavTimeoutMs || 10000;
  await page.goto(PORTAL_HOME, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
  // 门户可能晚一帧才渲染菜单：短暂轮询「课表」字样，确实没有就快速返回走兜底，不空等整段超时。
  const textDeadline = Date.now() + Math.min(timeoutMs, 1200);
  let menuVisible = false;
  while (!menuVisible && Date.now() < textDeadline) {
    menuVisible = await page.evaluate(() => /课表/.test(document.body ? document.body.innerText : '')).catch(() => true);
    if (!menuVisible) await page.waitForTimeout(120);
  }
  if (!menuVisible) return null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (page.isClosed()) return null;
    if (isAcademicLogin(page.url())) throw needLoginError();
    const known = new Set(page.context().pages());
    const clicked = await page.evaluate(browserClickTimetableMenu).catch(() => false);
    if (clicked) {
      // 点击后同时盯「当前标签」和「新标签」，任何一边进入课表模块就立刻返回，不空等。
      const navDeadline = Date.now() + navTimeoutMs;
      while (Date.now() < navDeadline) {
        const candidates = [page, ...page.context().pages().filter(candidate => !known.has(candidate))];
        for (const candidate of candidates) {
          if (!candidate || candidate.isClosed()) continue;
          if (isAcademicLogin(candidate.url())) throw needLoginError();
          if (isTimetableModuleUrl(candidate.url())) {
            if (candidate !== page) {
              academicPages.add(candidate);
              await candidate.waitForLoadState('domcontentloaded').catch(() => {});
            }
            return candidate;
          }
        }
        await page.waitForTimeout(120);
      }
      return null;
    }
    await page.waitForTimeout(150);
  }
  return null;
}

// 供登录回跳（course-agent）复用：门户菜单优先，失败再退回裸深链。
async function openTimetableEntry(page, options = {}) {
  const viaMenu = await openTimetableByMenu(page, options).catch(error => {
    if (error && error.code === 'NEED_LOGIN') throw error;
    return null;
  });
  if (viaMenu) return viaMenu;
  await page.goto(timetableTarget, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
  return page;
}

function browserReadViewer() {
  const direct = String(window.CURRENT_PYFACX_USERID || window.CURRENT_USERID ||
    (window.pageMeta && window.pageMeta.params && (window.pageMeta.params.USERID || window.pageMeta.params.XH)) || '').trim();
  if (/^[A-Za-z0-9]{4,24}$/.test(direct)) return direct;
  const bodyText = document.body ? String(document.body.innerText || '').slice(0, 8000) : '';
  const m = /学号\s*[:：]\s*([A-Za-z0-9]{6,24})/.exec(bodyText);
  return m ? m[1] : '';
}

function browserClickChange() {
  const visible = node => {
    if (!node || !node.getClientRects().length) return false;
    const style = window.getComputedStyle(node);
    return style.display !== 'none' && style.visibility !== 'hidden';
  };
  const pool = Array.from(document.querySelectorAll('button, a, [role="button"], .bh-btn, input[type="button"], .el-button, span, div'))
    .filter(node => visible(node));
  const textOf = node => String(node.tagName === 'INPUT' ? node.value : (node.innerText || node.textContent || '')).replace(/\s+/g, '');
  for (const label of ['更改', '更改学期', '切换学期', '选择学期']) {
    const hit = pool.find(node => textOf(node) === label);
    if (hit) { hit.click(); return label; }
  }
  const fuzzy = pool.find(node => { const t = textOf(node); return t.length <= 8 && /更改|切换学期/.test(t); });
  if (fuzzy) { fuzzy.click(); return textOf(fuzzy); }
  return '';
}

function browserTermDialogStep({ targetTerm, step, opened }) {
  const termCode = value => {
    const text = String(value || '').trim().replace(/[－—–]/g, '-');
    if (!text) return '';
    let m = /^(\d{4})-(\d{4})-0*([1-9]\d*)$/.exec(text);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = /(\d{4})\s*-\s*(\d{4})\s*(?:学年|年)?\s*第?\s*([1-9一二三四])\s*学期/.exec(text);
    if (m) {
      const idx = { 一: '1', 二: '2', 三: '3', 四: '4' }[m[3]] || m[3];
      return `${m[1]}-${m[2]}-${idx}`;
    }
    return '';
  };
  const visible = node => {
    if (!node || !node.getClientRects().length) return false;
    const s = window.getComputedStyle(node);
    return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
  };
  const btnText = node => String(node.tagName === 'INPUT' ? node.value : (node.innerText || node.textContent || '')).replace(/\s+/g, '');
  const dialogSelectors = '[role="dialog"], .el-dialog__wrapper, .el-dialog, .bh-dialog, .jqx-window, .emap-dialog, .modal, .layui-layer, [class*="dialog" i], [class*="modal" i]';
  const dialogs = Array.from(document.querySelectorAll(dialogSelectors)).filter(node => {
    if (!visible(node)) return false;
    const r = node.getBoundingClientRect();
    return r.width >= 120 && r.height >= 60;
  });
  const scored = dialogs.map(d => ({
    d,
    ok: !!(d.querySelector('select, button, [role="button"], .bh-btn, li, [role="option"]')),
    area: d.getBoundingClientRect().width * d.getBoundingClientRect().height,
  })).filter(x => x.ok).sort((a, b) => b.area - a.area);
  const dialogFound = scored.length > 0;
  const scope = dialogFound ? scored[0].d : document;

  if (step === 'cancel') {
    const cancelBtn = Array.from(scope.querySelectorAll('button, [role="button"], .bh-btn, a, input[type="button"]'))
      .find(node => visible(node) && /^(取消|关闭|返回)$/.test(btnText(node)));
    if (cancelBtn) { cancelBtn.click(); return { ok: true }; }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    return { ok: true };
  }

  if (step === 'select') {
    for (const select of scope.querySelectorAll('select')) {
      if (!visible(select)) continue;
      const option = Array.from(select.options || []).find(o => termCode(o.value) === targetTerm || termCode(o.textContent) === targetTerm);
      if (!option) continue;
      select.value = option.value;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return { changed: true, picked: false, dialogFound };
    }
    // 菜单常直接挂在 body 下，等待选项时再次点触发器会把它收起。
    const options = document.querySelectorAll('[role="option"], .jqx-listitem-element, .jqx-listitem-state-normal, .el-select-dropdown__item, .bh-select-option, .dropdown-menu li, [role="listbox"] li, [role="dialog"] li');
    const hit = Array.from(options).find(node => visible(node) &&
      (termCode(node.dataset.value) === targetTerm || termCode(node.textContent) === targetTerm));
    if (hit) {
      hit.scrollIntoView({ block: 'nearest' });
      hit.click();
      return { picked: true, dialogFound };
    }
    const trigger = Array.from(scope.querySelectorAll('[role="combobox"], .jqx-dropdownlist, .el-select, .bh-select, .select-trigger, [class*="select-trigger"]'))
      .find(node => visible(node) && (dialogFound || termCode(node.textContent)));
    if (trigger && !opened && trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
    return { opened: opened || !!trigger };
  }

  if (step === 'confirm') {
    const searchRoots = dialogFound ? [scope] : [document];
    for (const root of searchRoots) {
      const buttons = Array.from(root.querySelectorAll('button, [role="button"], .bh-btn, .el-button, a, input[type="button"], input[type="submit"]'))
        .filter(node => visible(node) && /^(确定|确认|确 定|保存|应用)$/.test(btnText(node)));
      if (!buttons.length) continue;
      const primary = buttons.find(b => b.matches('.bh-btn-primary, .el-button--primary, .primary, [type="submit"]'));
      (primary || buttons[buttons.length - 1]).click();
      return { clicked: true };
    }
    return { clicked: false };
  }
  return {};
}

function browserExtractBlocks() {
  const visible = node => {
    if (!node || !node.getClientRects().length) return false;
    const s = window.getComputedStyle(node);
    return s.display !== 'none' && s.visibility !== 'hidden';
  };
  const clean = value => String(value || '').replace(/\u00a0/g, ' ').replace(/\r/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n[ \t]*/g, '\n').trim();
  const emptyRe = /本学期(?:暂无|无)课程|暂无课程(?:安排|信息)?|当前学期(?:暂无|无)课程|无课程安排|没有课程安排|共\s*0\s*门(?:课程)?|没有查到课程/;
  const bodyText = document.body ? String(document.body.innerText || '') : '';
  let explicitEmpty = emptyRe.test(bodyText.slice(0, 60000));
  if (!explicitEmpty) {
    for (const node of document.querySelectorAll('.el-table__empty-text, .empty-text, .no-data, .bh-empty-text, [class*="empty" i]')) {
      if (visible(node) && emptyRe.test(String(node.textContent || ''))) { explicitEmpty = true; break; }
    }
  }
  // 明细表头和数据区可能分属两张表，按列取值，避免将操作或班号读成课名。
  for (const root of document.querySelectorAll('.jqx-grid, .ui-jqgrid, [role="grid"], .el-table, table')) {
    if (!visible(root)) continue;
    const headers = Array.from(root.querySelectorAll('[role="columnheader"], .jqx-grid-column-header, th'))
      .filter(node => !node.parentElement.closest('[role="columnheader"], .jqx-grid-column-header, th'));
    const labels = headers.map(node => clean(node.textContent).replace(/\s/g, ''));
    if (!labels.includes('课程名称') || !labels.includes('授课时间')) continue;
    const blocks = [];
    for (const row of root.querySelectorAll('[role="row"], tr, .jqx-grid-row, [id^="row"]:has(> .jqx-grid-cell)')) {
      if (!visible(row)) continue;
      const cells = Array.from(row.children).filter(cell => cell.matches('td, [role="gridcell"], .jqx-grid-cell'));
      if (!cells.length || !clean(row.innerText)) continue;
      const value = label => {
        const cell = cells[labels.indexOf(label)];
        if (!cell) return '';
        const text = clean(cell.innerText || cell.textContent);
        const title = clean(cell.title || cell.querySelector('[title]')?.title);
        return title && (title.length > text.length || /(?:…|\.\.\.)$/.test(text)) ? title : text;
      };
      const attrs = {
        'data-course-name': value('课程名称'), 'data-kch': value('课程编号'),
        'data-jxbid': value('排课班号'), 'data-teacher': value('任课教师'), 'data-credits': value('学分'),
      };
      const time = value('授课时间');
      const room = value('授课地点');
      const clipped = [time, room, ...Object.values(attrs)].some(field => /(?:…|\.\.\.)$/.test(field));
      if (cells.length !== labels.length || !attrs['data-course-name'] || clipped) {
        return { incomplete: true };
      }
      blocks.push({ attrs, text: time, room });
    }
    const range = /(\d+)\s*[-–~]\s*(\d+)\s*总记录数/.exec(bodyText);
    const total = /总记录数\s*[:：]?\s*(\d+)/.exec(bodyText);
    const pages = /总页数\s*[:：]?\s*(\d+)/.exec(bodyText);
    if (!total && !pages && root.querySelector('.jqx-grid-pager, .bh-pagination, .ui-jqgrid-pager')) return { incomplete: true };
    return {
      blocks, explicitEmpty: explicitEmpty || total?.[1] === '0', detail: true,
      total: total && Number(total[1]), pages: pages && Number(pages[1]),
      first: range && Number(range[1]), last: range && Number(range[2]),
    };
  }
  const attrsOf = node => {
    const out = {};
    if (!node.attributes) return out;
    for (const attr of node.attributes) {
      if (attr.name.indexOf('data-') === 0 || attr.name === 'title') out[attr.name] = attr.value;
    }
    return out;
  };
  const dayFromText = text => {
    const m = /(?:星期|周)\s*([一二三四五六日天])/.exec(String(text || ''));
    return m ? m[1] : '';
  };
  const periodFromText = text => {
    const m = /(第\s*\d+(?:\s*[-~—–至]\s*\d+)?\s*节|\d+\s*[-~—–至]\s*\d+\s*节)/.exec(String(text || ''));
    return m ? m[1] : '';
  };
  const entries = [];
  const push = (node, extra) => {
    const text = clean(node.innerText || node.textContent || '');
    if (!text || text.length > 1500) return;
    if (emptyRe.test(text) && text.length <= 40) return;
    entries.push({ node, item: { text, attrs: attrsOf(node), dayHint: '', periodHint: '', ...(extra || {}) } });
  };

  const selector = '[data-course-name], [data-kcm], [data-jxbid], [data-jxb], .course-item, .kc-item, .course-card, .kc-card, .course-block, .timetable-course, .kb-course, .kb-item';
  for (const node of document.querySelectorAll(selector)) {
    if (visible(node)) push(node);
  }

  for (const table of Array.from(document.querySelectorAll('table')).filter(visible)) {
    const rows = Array.from(table.querySelectorAll('tr')).filter(visible);
    if (rows.length < 2) continue;
    const headerRow = rows.find(r => (((r.innerText || '').match(/星期|周[一二三四五六日]/g)) || []).length >= 2) || rows[0];
    const headCells = Array.from(headerRow.children);
    const headTexts = headCells.map(h => clean(h.innerText || h.textContent));
    if (headTexts.filter(t => dayFromText(t)).length < 2) continue;
    for (const row of rows) {
      if (row === headerRow || row.contains(headerRow)) continue;
      const cells = Array.from(row.children).filter(c => c.tagName === 'TD');
      if (!cells.length) continue;
      const firstText = clean(cells[0].innerText || cells[0].textContent);
      const rowPeriod = periodFromText(firstText);
      const rowOffset = (rowPeriod || (/^[\d\s\-~—至]+$/.test(firstText) && firstText)) ? 1 : 0;
      for (let i = rowOffset; i < cells.length; i++) {
        const cell = cells[i];
        const cellText = clean(cell.innerText || cell.textContent);
        if (!cellText) continue;
        const dayHint = dayFromText(headTexts[i] || '');
        const childBlocks = Array.from(cell.children).filter(ch => visible(ch) && clean(ch.innerText || ch.textContent).length >= 4);
        if (childBlocks.length > 1 || (childBlocks.length === 1 && childBlocks[0].children.length > 0)) {
          for (const ch of childBlocks) {
            const t = clean(ch.innerText || ch.textContent);
            if (!t || t.length > 1200) continue;
            push(ch, { dayHint: dayFromText(t) ? '' : dayHint, periodHint: periodFromText(t) ? '' : rowPeriod });
          }
        } else {
          push(cell, { dayHint: dayFromText(cellText) ? '' : dayHint, periodHint: periodFromText(cellText) ? '' : rowPeriod });
        }
      }
    }
  }

  // 非表格的列表式排课兜底：同时包含周次与星期，且不重复包含已选课程块
  if (!entries.length) {
    for (const node of document.querySelectorAll('li, tr, .list-item, [class*="course-row" i]')) {
      if (!visible(node)) continue;
      const t = clean(node.innerText || node.textContent || '');
      if (t.length < 10 || t.length > 800) continue;
      if (!/\d+\s*[-~—–至]\s*\d+\s*周/.test(t)) continue;
      if (!/(?:星期|周)\s*[一二三四五六日天]/.test(t)) continue;
      push(node);
    }
  }

  const byNode = new Map();
  for (const entry of entries) {
    const prev = byNode.get(entry.node);
    if (!prev) byNode.set(entry.node, entry);
    else {
      prev.item.dayHint = prev.item.dayHint || entry.item.dayHint;
      prev.item.periodHint = prev.item.periodHint || entry.item.periodHint;
    }
  }
  const uniqueEntries = [...byNode.values()];
  for (const e of uniqueEntries) {
    for (const p of uniqueEntries) {
      if (p.node !== e.node && p.node.contains(e.node)) {
        e.item.dayHint = e.item.dayHint || p.item.dayHint;
        e.item.periodHint = e.item.periodHint || p.item.periodHint;
      }
    }
  }
  const leaves = uniqueEntries.filter(e => !uniqueEntries.some(other => other !== e && e.node.contains(other.node)));
  const seen = new Set();
  const blocks = [];
  for (const { item } of leaves) {
    const key = JSON.stringify([item.text, item.dayHint, item.periodHint]);
    if (seen.has(key)) continue;
    seen.add(key);
    blocks.push(item);
  }
  return { explicitEmpty, blocks };
}

function normalizeDayText(day) {
  const m = /([一二三四五六日天])/.exec(String(day || ''));
  if (!m) return '';
  return `星期${m[1] === '天' ? '日' : m[1]}`;
}

function parsePeriodNumbers(text) {
  const nums = String(text || '').replace(/第/g, '').replace(/节/g, '').match(/\d+/g);
  if (!nums || !nums.length) return null;
  let a = Number(nums[0]);
  let b = nums[1] ? Number(nums[1]) : a;
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < 1 || a > 16 || b > 16) return null;
  if (a > b) { const tmp = a; a = b; b = tmp; }
  return a === b ? `第${a}节` : `第${a}节-第${b}节`;
}

function extractSegments(block) {
  if (block.room !== undefined) {
    const times = block.text.split(/[;；\n]+/).filter(Boolean);
    const rooms = block.room.split(/[;；\n]+/);
    const places = times.map((time, i) => [time, rooms.length === 1 ? rooms[0] : rooms[i]].join(' ').trim());
    if (places.length && places.every(place => Rules.parseTeachingPlace(place).ok)) return places;
  }
  const text = String(block.text || '')
    .replace(/###/g, '周,').replace(/\*\*\*/g, '),')
    .replace(/[－—–~～]/g, '-').replace(/\u00a0/g, ' ');
  const hintDay = normalizeDayText(block.dayHint || (block.attrs && (block.attrs['data-day'] || block.attrs['data-xq'])));
  const hintPeriod = parsePeriodNumbers(block.periodHint || (block.attrs && (block.attrs['data-periods'] || block.attrs['data-jc'])) || '');
  const tokenRe = /((?:\d+\s*-\s*\d+|\d+)\s*(?:单|双)?\s*周(?:\s*\(\s*(?:单|双)\s*\))?)|((?:星期|周)\s*[一二三四五六日天])|(第\s*\d+\s*节\s*-\s*第\s*\d+\s*节|第\s*\d+\s*-\s*第?\s*\d+\s*节|第?\s*\d+\s*-\s*\d+\s*节|第\s*\d+\s*节)/g;
  const tokens = [];
  let m;
  while ((m = tokenRe.exec(text)) !== null) {
    const raw = m[0];
    if (m[1]) {
      const nums = /(\d+)\s*(?:-\s*(\d+))?/.exec(raw);
      if (!nums) continue;
      const a = Number(nums[1]);
      const b = nums[2] ? Number(nums[2]) : a;
      if (a < 1 || a > 30 || b < 1 || b > 30) continue;
      const parity = /\(单\)|单\s*周|周\s*单/.test(raw) ? '(单)' : /\(双\)|双\s*周|周\s*双/.test(raw) ? '(双)' : '';
      const week = `${a === b ? a : `${a}-${b}`}周${parity}`;
      tokens.push({ type: 'week', start: m.index, end: m.index + raw.length, value: week });
    } else if (m[2]) {
      tokens.push({ type: 'day', start: m.index, end: m.index + raw.length, value: normalizeDayText(raw) });
    } else {
      const period = parsePeriodNumbers(raw);
      if (period) tokens.push({ type: 'period', start: m.index, end: m.index + raw.length, value: period });
    }
  }

  const segments = [];
  const seen = new Set();
  const addSegment = seg => {
    const cleanSeg = String(seg || '').replace(/\s+/g, ' ').trim();
    if (!cleanSeg || seen.has(cleanSeg)) return;
    const parsed = Rules.parseTeachingPlace(cleanSeg);
    if (parsed.ok && parsed.meetings.length) {
      seen.add(cleanSeg);
      segments.push(cleanSeg);
    }
  };

  let lastWeek = '';
  let lastDay = '';
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type === 'week') { lastWeek = tok.value; continue; }
    if (tok.type === 'day') { lastDay = tok.value; continue; }
    const weeks = lastWeek;
    const day = lastDay || hintDay;
    if (!weeks || !day) continue;
    const nextStart = i + 1 < tokens.length ? tokens[i + 1].start : text.length;
    let room = text.slice(tok.end, nextStart)
      .split(/教师|任课|授课|学分|课程号|课程代码|班号|教学班|课序号|考核|学时/)[0]
      .replace(/^[\s,，、;；:：]+/, '')
      .replace(/^(?:上课)?(?:地点|教室)\s*[:：]?\s*/, '')
      .replace(/[\s,，、;；:：]+$/, '')
      .replace(/\s+/g, ' ');
    if (room.length > 40) room = room.slice(0, 40).trim();
    addSegment(`${weeks} ${day} ${tok.value}${room ? ' ' + room : ''}`);
  }

  if (!segments.length && lastWeek && hintDay) {
    const period = hintPeriod || parsePeriodNumbers(text);
    if (period) addSegment(`${lastWeek} ${hintDay} ${period}`);
  }
  if (!segments.length) {
    const attrs = block.attrs || {};
    const candidates = [attrs['data-time'], attrs['data-sjc']];
    for (const line of String(block.text || '').split('\n')) candidates.push(line);
    for (const cand of candidates) {
      const trimmed = String(cand || '').replace(/\s+/g, ' ').trim();
      if (!trimmed) continue;
      if (Rules.parseTeachingPlace(trimmed).ok) addSegment(trimmed);
    }
  }
  return segments;
}

const META_LINE_RE = /^(课程号|课程代码|课程编号|课程名称|课程名|班号|教学班|课序号|教学|教师|任课|授课|学分|上课|时间|地点|教室|周次|星期|考核|学时|课程类别|课程性质|校区|备注)\s*[:：]/;

function looksLikeMetaLine(line) {
  const s = String(line || '').trim();
  if (!s) return true;
  if (META_LINE_RE.test(s)) return true;
  if (/^(?:星期|周)\s*[一二三四五六日天]/.test(s)) return true;
  if (/^\d+\s*-\s*\d+\s*周/.test(s) || /^第?\d+/.test(s)) return true;
  if (/^[\d\s\-~—至()（）,，、:：单双周节]+$/.test(s)) return true;
  return false;
}

function parseCreditsFromText(text, attrs) {
  const attrVal = attrs['data-credits'] || attrs['data-xf'];
  const candidates = [];
  if (attrVal !== undefined) candidates.push(String(attrVal));
  const full = String(text || '');
  let m = /学分\s*[:：]?\s*(\d+(?:\.\d+)?)/.exec(full);
  if (m) candidates.push(m[1]);
  m = /(\d+(?:\.\d+)?)\s*学分/.exec(full);
  if (m) candidates.push(m[1]);
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isFinite(n) && n > 0 && n <= 50) return n;
  }
  return null;
}

function cleanFieldValue(value) {
  return String(value || '')
    .split(/\s{2,}|\n/)[0]
    .split(/[\s,，、;；|]*(?:学分|上课地点|地点|教室|上课时间|课程号|课程代码|班号|教学班|教师|任课)\s*[:：]/)[0]
    .replace(/^[\s:：,，、;；]+|[\s,，、;；:：]+$/g, '')
    .trim();
}

function parseBlock(block) {
  const text = String(block.text || '');
  const attrs = block.attrs || {};
  const segments = extractSegments(block);

  const attrClassId = attrs['data-teaching-class-id'] || attrs['data-class-id'] || attrs['data-jxbid'] || attrs['data-jxb'] || '';
  let teachingClassId = String(attrClassId || '').trim();
  if (!teachingClassId) {
    const cm = /(?:教学班号|教学班|班号|课序号)\s*[:：]?\s*([A-Za-z0-9-]{1,30})/.exec(text);
    if (cm) teachingClassId = cm[1];
  }

  let courseNumber = String(attrs['data-course-number'] || attrs['data-course-no'] || attrs['data-kch'] || '').trim();
  if (!courseNumber) {
    const nm = /课程(?:号|代码|编号)\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9-]{1,24})/.exec(text);
    if (nm) courseNumber = nm[1];
  }

  let courseName = String(attrs['data-course-name'] || attrs['data-kcm'] || '').trim();
  if (!courseName) {
    const lm = /课程(?:名称|名)\s*[:：]\s*([^\n|]+)/.exec(text);
    if (lm) courseName = cleanFieldValue(lm[1]);
  }
  if (!courseName) {
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      if (looksLikeMetaLine(line)) continue;
      if (/^\d+\s*[-~—–]\s*\d+\s*周/.test(line) || /^[\d.]+$/.test(line)) continue;
      let candidate = line.replace(/^课程(?:名称|名)\s*[:：]\s*/, '').trim();
      const codePrefix = /^([A-Za-z]{0,4}\d[A-Za-z0-9-]{3,15})\s+(.+)$/.exec(candidate);
      if (codePrefix && codePrefix[2].length >= 2) {
        if (!courseNumber) courseNumber = codePrefix[1];
        candidate = codePrefix[2].trim();
      }
      candidate = candidate.replace(/\s+(?:必修|选修|限选|任选)$/, '').trim();
      if (candidate && candidate.length <= 80) { courseName = candidate; break; }
    }
  }
  if (!attrs['data-course-name']) {
    courseName = courseName.split(/(?:\d+\s*-\s*\d+|\d+)\s*周|第\s*\d+\s*节|(?:星期|周)\s*[一二三四五六日天]/)[0].trim();
  }

  let teacherName = String(attrs['data-teacher-name'] || attrs['data-teacher'] || attrs['data-jsxm'] || '').trim();
  if (!teacherName) {
    const tm = /(?:任课教师|授课教师|教师姓名|主讲教师|教师|主讲|老师)\s*[:：]?\s*([^\n|]+)/.exec(text);
    if (tm) teacherName = cleanFieldValue(tm[1]);
  }

  const credits = parseCreditsFromText(text, attrs);
  const localClassId = !teachingClassId;
  return {
    courseNumber,
    courseName,
    teachingClassId,
    teacherName,
    credits,
    segments,
    localClassId,
    localKey: `${courseNumber || courseName}|${teacherName}`,
  };
}

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function buildCoursesFromBlocks(blocks, targetTerm) {
  const explicitIds = new Set();
  const parsed = [];
  for (const block of blocks) {
    const item = parseBlock(block);
    if (!item.courseName) continue;
    if (!item.localClassId) explicitIds.add(item.teachingClassId);
    parsed.push(item);
  }
  const groups = new Map();
  const localGroupById = new Map();
  for (const item of parsed) {
    let id = item.teachingClassId;
    const groupKey = item.localClassId ? `local:${targetTerm}:${item.localKey}` : `cls:${id}`;
    if (item.localClassId) {
      const existing = [...localGroupById.entries()].find(([, k]) => k === groupKey);
      if (existing) {
        id = existing[0];
      } else {
        let candidate = 'TT-LOCAL-' + fnv1a(groupKey);
        let salt = 1;
        while (explicitIds.has(candidate) || (localGroupById.has(candidate) && localGroupById.get(candidate) !== groupKey)) {
          salt += 1;
          candidate = 'TT-LOCAL-' + fnv1a(groupKey + ':' + salt);
        }
        localGroupById.set(candidate, groupKey);
        id = candidate;
      }
    }
    if (!groups.has(id)) {
      groups.set(id, {
        id,
        localClassId: item.localClassId,
        courseNumber: item.courseNumber,
        courseName: item.courseName,
        teacherName: item.teacherName,
        credits: item.credits,
        segments: [],
      });
    }
    const group = groups.get(id);
    if (!group.courseNumber && item.courseNumber) group.courseNumber = item.courseNumber;
    if (!group.teacherName && item.teacherName) group.teacherName = item.teacherName;
    if (group.credits === null && item.credits !== null) group.credits = item.credits;
    for (const seg of item.segments) {
      if (!group.segments.includes(seg)) group.segments.push(seg);
    }
  }

  const rows = [...groups.values()].map(group => ({
    courseNumber: group.courseNumber,
    teachingClassId: group.id,
    term: targetTerm,
    courseName: group.courseName,
    teacherName: group.teacherName,
    credits: group.credits,
    teachingPlace: group.segments.join(' '),
  }));
  const localIds = new Set([...groups.values()].filter(g => g.localClassId).map(g => g.id));
  const built = Rules.buildTimetableCourses(rows, []);
  return built.map(course => localIds.has(course.teachingClassId) ? { ...course, localClassId: true } : course);
}

async function openTimetablePage(context, options = {}) {
  const navOptions = { waitUntil: 'domcontentloaded', timeout: 20000 };
  // 1) 已有课表标签：先还原成纯净深链并重载（同一文档只改 hash 不触发导航）。
  const existing = context.pages().slice().reverse().find(p => {
    if (p.isClosed() || !URL.canParse(p.url())) return false;
    const u = new URL(p.url());
    return u.origin + u.pathname === timetableEntry;
  });
  if (existing) {
    academicPages.add(existing);
    const wantedTerm = toTermCode(options.wantedTerm || '');
    // 已打开且可用：只有「页面显示的学期明确不同于目标学期」才跳过 reload，
    // 交给后面的 switchAndWaitTerm 原地切换（历史学期 reload 会被学校打回 403）；
    // 同学期或未指定学期时仍 reload，保留「退选后刷新取最新」的语义。
    if (!(await existing.evaluate(browserIsForbiddenPage).catch(() => true)) && wantedTerm) {
      const displayed = await readDisplayedTermCode(existing);
      if (displayed && displayed !== wantedTerm) return existing;
    }
    try {
      // 学校正常打开的标签（可能带 ?from=portal 等 query）：一律原地 reload，保留原地址，
      // 不再主动清 query、也不 goto 裸深链（实站会 403）。真的被拒时由 403 分支从门户重开。
      await existing.reload(navOptions);
      if (await existing.evaluate(browserIsForbiddenPage).catch(() => false)) {
        const rescued = await openTimetableByMenu(existing, options).catch(error => {
          if (error && error.code === 'NEED_LOGIN') throw error;
          return null;
        });
        if (rescued && rescued !== existing) return rescued;
      }
    } catch (error) {
      if (isAcademicLogin(existing.url())) throw needLoginError();
    }
    const forbiddenExisting = await existing.evaluate(browserIsForbiddenPage).catch(() => false);
    if (!forbiddenExisting) return existing;
    const rescued = await openTimetableByMenu(existing, options).catch(error => {
      if (error && error.code === 'NEED_LOGIN') throw error;
      return null;
    });
    if (rescued) return rescued;
    throw Object.assign(new Error('教务课表入口被拒绝（403 · 进入课表阶段）：请从教务首页的「我的课表」菜单进入后重试'), { code: 'TIMETABLE_FORBIDDEN' });
  }
  // 2) 门户优先：新标签打开教务首页 → 点「我的课表」（学校可能新开标签）。
  const page = await context.newPage();
  academicPages.add(page);
  const viaMenu = await openTimetableByMenu(page, options).catch(error => {
    if (error && error.code === 'NEED_LOGIN') throw error;
    return null;
  });
  if (viaMenu) return viaMenu;
  // 3) 兜底：门户菜单不可用时才走裸深链；仍 403 则给可识别错误。
  let status = null;
  try {
    const response = await page.goto(timetableTarget, navOptions);
    status = response ? response.status() : null;
  } catch (error) {
    if (isAcademicLogin(page.url())) throw needLoginError();
    // 导航被取消（ERR_ABORTED）之类不等于 403，交给后面的 403 判定与页面状态检查。
    status = null;
  }
  // 真 403 由状态码判定；页面文案只作为「没进入模块」时的补充信号，避免把正常课表误判成 403。
  const forbidden = isForbiddenPage(status) ||
    (!isTimetableModuleUrl(page.url()) && await page.evaluate(browserIsForbiddenPage).catch(() => false));
  if (forbidden) {
    throw Object.assign(new Error('教务课表入口被拒绝（403 · 进入课表阶段）：请从教务首页的「我的课表」菜单进入后重试'), { code: 'TIMETABLE_FORBIDDEN' });
  }
  return page;
}

async function waitReady(pageRef, options) {
  const timeoutMs = options.readyTimeoutMs || 15000;
  const deadline = Date.now() + timeoutMs;
  let retriedRoot = false;
  let retriedMenu = false;
  let lastState = null;
  const active = () => pageRef.page;
  while (Date.now() < deadline) {
    const page = active();
    if (page.isClosed()) throw new Error('课表标签已关闭');
    if (isAcademicLogin(page.url())) throw needLoginError();
    // 裸深链在实站会渲染 403：改走门户菜单一次，仍失败则给明确文案。
    if (!retriedMenu && await page.evaluate(browserIsForbiddenPage).catch(() => false)) {
      retriedMenu = true;
      const rescue = await openTimetableByMenu(page, options).catch(error => {
        if (error && error.code === 'NEED_LOGIN') throw error;
        return null;
      });
      if (!rescue) {
        throw Object.assign(new Error('教务课表入口被拒绝（403 · 进入课表阶段）：请从教务首页的「我的课表」菜单进入后重试'), { code: 'TIMETABLE_FORBIDDEN' });
      }
      // 门户可能把课表开在新标签：接住这个引用，后续都在新页上继续。
      if (rescue !== page) {
        pageRef.page = rescue;
        academicPages.add(rescue);
      }
      continue;
    }
    if (URL.canParse(page.url())) {
      const u = new URL(page.url());
      if (u.origin === 'https://jw.jnu.edu.cn' && u.pathname === '/' && !retriedRoot) {
        retriedRoot = true;
        // 停在教务首页时按正常路径点门户菜单；菜单不可用（老测试/老页面）才退回裸深链。
        const viaMenu = await openTimetableByMenu(page, options).catch(error => {
          if (error && error.code === 'NEED_LOGIN') throw error;
          return null;
        });
        if (viaMenu && viaMenu !== page) { pageRef.page = viaMenu; academicPages.add(viaMenu); }
        else if (!viaMenu) await page.goto(timetableTarget, { waitUntil: 'commit', timeout: 20000 }).catch(() => {});
        if (isAcademicLogin(page.url())) throw needLoginError();
        await page.waitForTimeout(250);
        continue;
      }
    }
    lastState = await page.evaluate(browserPageState).catch(() => null);
    if (lastState && !lastState.loading && (lastState.container || lastState.hasChange || lastState.explicitEmpty)) {
      return lastState;
    }
    await page.waitForTimeout(250);
  }
  if (isAcademicLogin(active().url())) throw needLoginError();
  return lastState && !lastState.loading && (lastState.container || lastState.hasChange || lastState.explicitEmpty)
    ? lastState
    : null;
}
async function readDisplayedTermCode(page) {
  const raw = await page.evaluate(browserReadTermRaw).catch(() => '');
  return toTermCode(raw);
}

async function verifyPageIdentity(context, page, accountId, options) {
  const identityTimeoutMs = options.identityTimeoutMs === undefined ? 1500 : options.identityTimeoutMs;
  const deadline = Date.now() + identityTimeoutMs;
  do {
    if (isAcademicLogin(page.url())) return needLoginResult();
    const viewer = await page.evaluate(browserReadViewer).catch(() => '');
    if (viewer) {
      if (String(viewer).trim() !== String(accountId).trim()) {
        return fail('ACCOUNT_MISMATCH', '课表登录学号与当前档案不一致，请核对登录账号');
      }
      return { ok: true, via: 'page' };
    }
    if (Date.now() >= deadline) break;
    await page.waitForTimeout(250);
  } while (!page.isClosed());
  if (page.isClosed() || isAcademicLogin(page.url())) {
    return isAcademicLogin(page.url()) ? needLoginResult() : fail(null, '课表标签已关闭');
  }
  try {
    const matched = await verifyAcademicAccount(context, accountId);
    if (matched) return { ok: true, via: 'academic' };
    return fail('ACCOUNT_MISMATCH', '课表登录学号与当前档案不一致，请核对登录账号');
  } catch (error) {
    if ((error && error.code === 'NEED_LOGIN') || isAcademicLogin(page.url())) return needLoginResult();
    return fail('ACCOUNT_UNVERIFIED', '未能核对教务登录学号，请确认已登录后重试');
  }
}

async function switchAndWaitTerm(page, targetTerm, options) {
  const timeoutMs = options.timeoutMs || 12000;
  const clicked = await page.evaluate(browserClickChange).catch(() => '');
  await page.waitForTimeout(250);
  let sel = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    sel = await page.evaluate(browserTermDialogStep, { targetTerm, step: 'select', opened: sel?.opened }).catch(() => null);
    if (sel && (sel.changed || sel.picked)) break;
    await page.waitForTimeout(300);
  }
  if (!sel || (!sel.changed && !sel.picked)) {
    await page.evaluate(browserTermDialogStep, { targetTerm, step: 'cancel' }).catch(() => {});
    return fail(clicked ? 'TERM_OPTION_MISSING' : 'TERM_CONTROL_MISSING',
      clicked ? '学期选择列表中未找到目标学期，未确认切换' : '课表页面未找到「更改」或学期选择控件');
  }
  const confirmExpected = sel.dialogFound === true;
  if (confirmExpected || clicked) {
    await page.waitForTimeout(150);
    const confirmed = await page.evaluate(browserTermDialogStep, { targetTerm, step: 'confirm' }).catch(() => null);
    if (confirmExpected && (!confirmed || !confirmed.clicked)) {
      await page.evaluate(browserTermDialogStep, { targetTerm, step: 'cancel' }).catch(() => {});
      return fail('TERM_CONFIRM_MISSING', '未找到学期「确定」按钮，未切换学期');
    }
  }

  const deadline = Date.now() + timeoutMs;
  let stableHits = 0;
  let confirmRetries = 0;
  while (Date.now() < deadline) {
    if (page.isClosed()) return fail(null, '课表标签已关闭');
    if (isAcademicLogin(page.url())) return needLoginResult();
    // 切学期后被学校拒绝：明确阶段，交回上层保留上一次存档，不再空等到超时。
    if (await page.evaluate(browserIsForbiddenPage).catch(() => false)) {
      return fail('TIMETABLE_FORBIDDEN', '切换到历史学期后被学校拒绝（403 · 切换学期阶段）：已保留上一次课表存档', { stage: 'switch-term', fallback: 'timetable-archive' });
    }
    const [displayed, state] = await Promise.all([
      readDisplayedTermCode(page),
      page.evaluate(browserPageState).catch(() => null),
    ]);
    const loading = state ? state.loading : true;
    if (displayed === targetTerm && !loading) {
      stableHits += 1;
      if (stableHits >= 2) {
        await page.waitForTimeout(200);
        const again = await readDisplayedTermCode(page);
        const after = await page.evaluate(browserPageState).catch(() => null);
        if (again === targetTerm && !(after && after.loading)) return { ok: true };
      }
    } else {
      stableHits = 0;
    }
    if (confirmExpected && displayed !== targetTerm && Date.now() + 1500 < deadline && confirmRetries < 2) {
      const c = await page.evaluate(browserTermDialogStep, { targetTerm, step: 'confirm' }).catch(() => null);
      if (c && c.clicked) confirmRetries += 1;
    }
    await page.waitForTimeout(250);
  }
  return fail('TERM_MISMATCH', '切换后课表页未稳定显示目标学期，未读取课程');
}

async function readTimetablePages(page, term, accountId, options) {
  const blocks = [];
  const seen = new Set();
  const incomplete = fail('TIMETABLE_INCOMPLETE', '课表分页不完整或内容重复，未采用本次结果');
  let firstPage;
  for (let index = 1; index <= 100; index++) {
    const deadline = Date.now() + (options.timeoutMs || 8000);
    let snapshot;
    while (Date.now() < deadline) {
      if (isAcademicLogin(page.url())) return needLoginResult();
      const state = await page.evaluate(browserPageState);
      if (!state.loading) {
        const data = await page.evaluate(browserExtractBlocks);
        if (!data.detail && !data.incomplete && index === 1 && (data.blocks.length || data.explicitEmpty)) return data;
        if (data.detail && (data.blocks.length || data.explicitEmpty)) {
          // 页码与课程行可能先后更新，等范围与行数都相符再接收。
          const count = blocks.length + data.blocks.length;
          const inOrder = data.first === null || (data.first === blocks.length + 1 && data.last === count);
          if ((inOrder || data.total === 0) && !data.blocks.some(row => seen.has(JSON.stringify(row)))) {
            snapshot = data;
            break;
          }
        }
      }
      await page.waitForTimeout(150);
    }
    if (!snapshot) return firstPage ? incomplete : fail('TIMETABLE_UNLOADED', '课表尚未加载完整，未采用本次结果');
    firstPage ||= snapshot;
    const { total, pages } = snapshot;
    if (total !== firstPage.total || pages !== firstPage.pages) return incomplete;
    if (await readDisplayedTermCode(page) !== term) return fail('TERM_MISMATCH', '翻页时学期发生变化，未采用本次结果');
    const viewer = await page.evaluate(browserReadViewer);
    if (viewer && viewer !== accountId) return fail('ACCOUNT_MISMATCH', '翻页时学号发生变化，未采用本次结果');
    for (const row of snapshot.blocks) {
      const key = JSON.stringify(row);
      if (seen.has(key)) return incomplete;
      seen.add(key);
      blocks.push(row);
    }
    const more = total !== null ? blocks.length < total : pages !== null && index < pages;
    if (!more) {
      if ((total !== null && blocks.length !== total) || (pages && pages !== index)) return incomplete;
      return { blocks, explicitEmpty: snapshot.explicitEmpty };
    }
    if (!snapshot.blocks.length || (pages && index >= pages)) return incomplete;
    const next = page.locator([
      '[title="下一页"]', '[aria-label="下一页"]', '.bh-pagination .next', '.jqx-grid-pager-next',
      '.jqx-grid-pager .jqx-icon-arrow-right', '.ui-icon-seek-next', '[data-action="next"]',
      '.jqx-grid-pager [class*="arrowright"]', '.bh-pager [class*="next"]', '.pagination .next',
      'button:text-is("下一页")', 'a:text-is("下一页")',
    ].map(selector => selector + ':visible').join(', ')).first();
    try {
      await next.click({ timeout: 2000 });
    } catch {
      return incomplete;
    }
  }
  return incomplete;
}

async function readSchoolTimetable(context, accountId, term, options = {}) {
  try {
    const expectedAccount = String(accountId === undefined || accountId === null ? '' : accountId).trim();
    if (!expectedAccount) return fail('ACCOUNT_REQUIRED', '请先填写当前档案学号');
    if (!context || typeof context.pages !== 'function' || typeof context.newPage !== 'function') {
      return fail('CONTEXT_MISSING', '受控浏览器不可用，请先启动浏览器并登录');
    }
    const rawTerm = term === undefined || term === null ? '' : String(term).trim();
    const wantedTerm = rawTerm ? toTermCode(rawTerm) : '';
    if (rawTerm && (!wantedTerm || !TIMETABLE_TERM_RE.test(wantedTerm))) {
      return fail('INVALID_TERM', '学期格式无效，请使用如 2025-2026-1 的学期');
    }

    const pageRef = { page: await openTimetablePage(context, { ...options, wantedTerm }) };
    academicPages.add(pageRef.page);
    const ready = await waitReady(pageRef, options);
    if (!ready) return fail('TIMETABLE_UNLOADED', '课表页面未加载完成，请确认已进入我的课表后重试');
    // 门户可能把课表开在新标签：waitReady 会把接管后的引用写回 pageRef，这里统一取最新的那一页。
    const page = pageRef.page;
    if (isAcademicLogin(page.url())) return needLoginResult();

    const beforeIdentity = await verifyPageIdentity(context, page, expectedAccount, options);
    if (!beforeIdentity.ok) return beforeIdentity;

    const displayed = await readDisplayedTermCode(page);
    const targetTerm = wantedTerm || displayed;
    if (!targetTerm || !TIMETABLE_TERM_RE.test(targetTerm)) {
      return fail('TERM_UNVERIFIED', '未能确认课表当前学期，请指定学期后重试');
    }

    if (displayed !== targetTerm) {
      const switched = await switchAndWaitTerm(page, targetTerm, options);
      if (!switched.ok) return switched;
    }

    const beforeExtractIdentity = await verifyPageIdentity(context, page, expectedAccount, { ...options, identityTimeoutMs: 500 });
    if (!beforeExtractIdentity.ok) return beforeExtractIdentity;
    const preExtractTerm = await readDisplayedTermCode(page);
    if (preExtractTerm !== targetTerm) {
      return fail('TERM_MISMATCH', '读取前课表学期与目标学期不一致，未读取课程');
    }

    const extracted = await readTimetablePages(page, targetTerm, expectedAccount, options);
    if (extracted.ok === false) return extracted;

    // 读后复核：学号与学期都必须仍与读取目标一致
    if (page.isClosed()) return fail(null, '课表标签已关闭');
    if (isAcademicLogin(page.url())) return needLoginResult();
    const postTerm = await readDisplayedTermCode(page);
    if (postTerm !== targetTerm) {
      return fail('TERM_MISMATCH', '读取后课表学期发生变化，结果未采用');
    }
    const postIdentity = await verifyPageIdentity(context, page, expectedAccount, { ...options, identityTimeoutMs: 500 });
    if (!postIdentity.ok) return postIdentity;

    if (extracted.blocks.length === 0) {
      if (extracted.explicitEmpty) {
        return { ok: true, term: targetTerm, courses: [] };
      }
      return fail('TIMETABLE_UNLOADED', '课表尚未渲染且页面未明确显示无课，未接受空课表');
    }

    const courses = buildCoursesFromBlocks(extracted.blocks, targetTerm);
    if (!courses.length) {
      return fail('TIMETABLE_PARSE_FAILED', '课表区域有内容但未解析出有效课程，未返回空课表');
    }
    return { ok: true, term: targetTerm, courses };
  } catch (error) {
    if ((error && error.code === 'NEED_LOGIN') || (context && isAcademicLogin(safePageUrl(context)))) return needLoginResult();
    // 入口被学校拒绝（403）属于可识别状态，保留自己的错误码，便于界面给出「从菜单进入」的指引。
    if (error && error.code === 'TIMETABLE_FORBIDDEN') {
      const stage = /切换学期阶段/.test(error.message) ? 'switch-term' : 'entry';
      return fail('TIMETABLE_FORBIDDEN', error.message, { stage, fallback: 'timetable-archive' });
    }
    return fail('TIMETABLE_READ_FAILED', '课表读取失败' + (cleanReason(error) ? '：' + cleanReason(error) : ''));
  }
}

function safePageUrl(context) {
  try {
    const pages = context.pages().filter(p => !p.isClosed() && academicPages.has(p));
    return pages.length ? pages[pages.length - 1].url() : '';
  } catch (_) {
    return '';
  }
}

module.exports = { readSchoolTimetable, timetableEntry, timetableTarget, openTimetableEntry, PORTAL_HOME, toTermCode };
