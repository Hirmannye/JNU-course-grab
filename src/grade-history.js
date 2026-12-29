'use strict';

const KEY_SEP = String.fromCharCode(31);
const PAGE_SEP = String.fromCharCode(30);
const GRADE_PATH_RE = /^\/jwapp\/sys\/cjcx\/(?:\*default|default)\/index\.do$/;

function normText(value) {
  return String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
}

function compact(value) {
  return String(value === null || value === undefined ? '' : value).replace(/\s+/g, '');
}

function codeMatches(candidate, target) {
  const c = compact(candidate);
  const t = compact(target);
  return /^\d{6,24}$/.test(c) && /^\d{6,24}$/.test(t) && c === t;
}

function normalizeTerm(raw) {
  const text = normText(raw);
  const m = /(\d{4})\s*[-－—]\s*(\d{4})\s*学年\s*第?\s*([一二三四1-9])\s*学期/.exec(text);
  if (m) {
    const cn = { 一: '1', 二: '2', 三: '3', 四: '4' };
    return `${m[1]}-${m[2]}学年 第${cn[m[3]] || m[3]}学期`;
  }
  return text || '未识别学期';
}

function parseCredits(raw) {
  const text = String(raw === null || raw === undefined ? '' : raw).replace(/,/g, '').trim();
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parsePassed(flagRaw, scoreRaw) {
  const flag = compact(flagRaw);
  if (flag) {
    if (['是', '通过', '及格', '合格', 'true', '1', 'Y', 'y'].includes(flag)) return true;
    if (['否', '未通过', '不及格', '不合格', 'false', '0', 'N', 'n'].includes(flag)) return false;
  }
  const score = compact(scoreRaw);
  if (!score) return null;
  if (/^\d+(?:\.\d+)?$/.test(score)) {
    const n = Number(score);
    return n >= 0 && n <= 150 ? n >= 60 : null;
  }
  if (['优秀', '优', '良好', '良', '中等', '中', '及格', '合格', '通过'].includes(score)) return true;
  if (['不及格', '未通过', '未及格', '不合格'].includes(score)) return false;
  return null;
}

const HEADER_ALIASES = {
  term: ['学年学期', '学期', '修读学期'],
  courseName: ['课程名', '课程名称', '课程中文名'],
  courseCode: ['课程号', '课程编号', '课号', '课程代码'],
  credits: ['学分'],
  score: ['总成绩', '总评成绩', '最终成绩', '成绩', '考试成绩'],
  category: ['课程类别', '课程性质'],
  group: ['课程组', '课程群'],
  passedFlag: ['是否及格', '是否通过'],
};

function findColumn(headers, keys) {
  const norm = headers.map(h => compact(h));
  for (const key of keys) {
    const exact = norm.indexOf(key);
    if (exact >= 0) return exact;
  }
  for (const key of keys) {
    const idx = norm.findIndex(h => h.includes(key));
    if (idx >= 0) return idx;
  }
  return -1;
}

function mapHeaders(headers) {
  if (!Array.isArray(headers) || headers.length < 3) return { error: '未识别到成绩表表头' };
  const map = {};
  for (const [field, keys] of Object.entries(HEADER_ALIASES)) map[field] = findColumn(headers, keys);
  if (map.courseName < 0 || map.credits < 0 || map.score < 0 || map.term < 0) {
    return { error: '成绩表缺少学期、课程名、学分或成绩必要列' };
  }
  return { map };
}

function isSkippedRow(cells) {
  if (!cells.length || cells.every(c => !c)) return true;
  const joined = cells.join(' ');
  if (cells.length <= 1 || (cells.filter(Boolean).length === 1 && /暂无数据|无数据|没有数据|暂无记录|未查询到/.test(joined))) return true;
  return /^(合计|总计)$/.test(normText(cells[0]));
}

function parseTableRows(table, map) {
  const rawRows = table && Array.isArray(table.rows) ? table.rows : [];
  const attempts = [];
  const keys = [];
  for (const raw of rawRows) {
    const cells = (Array.isArray(raw) ? raw : []).map(c => String(c ?? '').trim());
    if (isSkippedRow(cells)) continue;
    const cell = key => (map[key] >= 0 && map[key] < cells.length ? cells[map[key]] : '');
    const courseName = normText(cell('courseName'));
    if (!courseName) continue;
    const credits = parseCredits(cell('credits'));
    if (credits === null) return { error: '存在学分缺失或非正数的成绩行，已中止读取' };
    const score = String(cell('score') ?? '').trim();
    attempts.push({
      term: normalizeTerm(cell('term')),
      courseName,
      courseCode: String(cell('courseCode') ?? '').trim(),
      credits,
      category: normText(cell('category')),
      group: normText(cell('group')),
      passed: parsePassed(cell('passedFlag'), score),
      score,
    });
    keys.push(cells.join(KEY_SEP));
  }
  return { attempts, keys };
}

function chooseTermControl(snap) {
  const selects = Array.isArray(snap.selects) ? snap.selects : [];
  let bestSel = null;
  for (const s of selects.filter(x => x && x.visible !== false)) {
    const opts = Array.isArray(s.options) ? s.options : [];
    const allIdx = opts.findIndex(o => /^(全部|全部学期|所有学期)$/.test(compact(o.text)));
    if (allIdx < 0) continue;
    const exactAll = opts.findIndex(o => compact(o.text) === '全部');
    const hasRecent = opts.some(o => /最近|近两|近一/.test(compact(o.text)));
    const label = compact((s.label || '') + ' ' + (s.id || '') + ' ' + (s.name || ''));
    if (!hasRecent && !/学期|term|xnm|xn/i.test(label)) continue;
    const score = (hasRecent ? 10 : 0) + (exactAll >= 0 ? 5 : 0);
    if (!bestSel || score > bestSel.score) {
      bestSel = { kind: 'select', selector: s.selector, value: opts[exactAll >= 0 ? exactAll : allIdx].value, current: s.value, score };
    }
  }

  const tab = snap.termTabs.find(t => /^(全部|全部学期)$/.test(compact(t.text)) && t.siblingRecent && !t.disabled);
  return tab ? { kind: 'tab', ...tab } : bestSel;
}

function choosePageSizeNative(selects) {
  const candidates = (Array.isArray(selects) ? selects : []).filter(s => s && s.visible !== false);
  let best = null;
  for (const s of candidates) {
    const opts = (Array.isArray(s.options) ? s.options : []).map(o => {
      const v = compact(o.value);
      const m = /^(\d+)/.exec(compact(o.text));
      const num = /^\d+$/.test(v) ? Number(v) : (m ? Number(m[1]) : NaN);
      return { ...o, num };
    });
    // 优先 100（新页面），兼容仍只提供 50 的旧页面。
    const hundred = opts.find(o => o.value === '100' || o.num === 100);
    const fifty = opts.find(o => o.value === '50' || o.num === 50);
    const target = hundred || fifty;
    if (!target) continue;
    const numericOpts = opts.filter(o => Number.isInteger(o.num) && o.num >= 1);
    const looksSize = numericOpts.length >= 2 || s.inBottom || s.inPager || /每页|page|size|limit|row/i.test((s.id || '') + ' ' + (s.name || '') + ' ' + (s.label || '') + ' ' + (s.parentText || ''));
    if (!looksSize) continue;
    const score = (s.inPager ? 20 : 0) + (/每页/.test(s.parentText || '') ? 15 : 0) + (s.inBottom ? 10 : 0);
    if (!best || score > best.score) best = { selector: s.selector, value: String(target.value), current: String(s.value), size: target.num, score };
  }
  return best;
}

function findOpenMenuOption(page, sizeTriggerSelector) {
  return page.evaluate(sel => {
    const clean = v => String(v || '').replace(/\s+/g, ' ').trim();
    const trig = document.querySelector(sel);
    const scopeRoot = trig && trig.parentElement ? trig.parentElement : document;
    const isVis = el => {
      if (!el || !el.getClientRects || !el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden';
    };
    const menuContainers = Array.from(document.querySelectorAll('[role="listbox"], [role="menu"], .dropdown-menu, [class*="select-menu" i], [class*="dropdown" i] ul, ul[class*="menu" i]')).filter(isVis);
    for (const c of scopeRoot.querySelectorAll('ul')) if (isVis(c) && !menuContainers.includes(c)) menuContainers.push(c);
    const items = [];
    const seen = new Set();
    for (const c of menuContainers) {
      for (const el of c.querySelectorAll('li, a, [role="option"], [role="menuitem"]')) {
        if (!isVis(el) || el.closest('table')) continue;
        if (Array.from(el.children).some(ch => clean(ch.innerText || ch.textContent) === clean(el.innerText || el.textContent))) continue;
        const txt = clean(el.innerText || el.textContent);
        if (!/^(?:100|50)\s*(?:条|行|门)?\s*(?:\/\s*页)?$/.test(txt)) continue;
        if (seen.has(el)) continue;
        seen.add(el);
        items.push(el);
      }
    }
    if (!items.length) return null;
    const el = items.find(item => /^100/.test(clean(item.innerText || item.textContent))) || items[0];
    // Assign a temporary unique index via CSS path
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 10) {
      let part = cur.tagName.toLowerCase();
      if (cur.parentElement) {
        const sibs = Array.from(cur.parentElement.children).filter(s => s.tagName === cur.tagName);
        if (sibs.length > 1) part += ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')';
      }
      parts.unshift(part);
      const selPath = parts.join(' > ');
      if (document.querySelectorAll(selPath).length === 1) return { selector: selPath, text: clean(el.innerText || el.textContent) };
      cur = cur.parentElement;
    }
    return { selector: parts.join(' > '), text: clean(el.innerText || el.textContent) };
  }, sizeTriggerSelector);
}

async function clickSelector(page, selector) {
  const ok = await page.evaluate(sel => {
    const el = document.querySelector(sel);
    if (!el) return false;
    el.click();
    return true;
  }, selector);
  if (!ok) throw new Error('click target missing');
}

async function applyNativeSelect(page, selector, value) {
  try {
    await page.selectOption(selector, { value: String(value) }, { timeout: 3500 });
  } catch (_) {
    await page.evaluate(([sel, val]) => {
      const el = document.querySelector(sel);
      if (!el) throw new Error('select missing');
      el.value = String(val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, [selector, value]);
  }
}

function clickNext(page, nextSelector) {
  return clickSelector(page, nextSelector);
}

function snapshotGradePage() {
  const isVisible = el => {
    if (!el || !el.getClientRects || !el.getClientRects().length) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  };
  const clean = v => String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim();
  const cssPath = el => {
    if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) return '#' + CSS.escape(el.id);
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 10) {
      let part = cur.tagName.toLowerCase();
      if (cur.parentElement) {
        const sibs = Array.from(cur.parentElement.children).filter(s => s.tagName === cur.tagName);
        if (sibs.length > 1) part += ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')';
      }
      parts.unshift(part);
      const sel = parts.join(' > ');
      if (document.querySelectorAll(sel).length === 1) return sel;
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  };

  const tables = Array.from(document.querySelectorAll('table')).filter(isVisible);
  let bestTable = null;
  let bestScore = -1;
  for (const t of tables) {
    const headRows = Array.from(t.querySelectorAll('thead tr'));
    let headRow = headRows.filter(r => r.querySelectorAll('th, td').length >= 3).pop() || null;
    if (!headRow) headRow = Array.from(t.rows || []).find(r => r.querySelectorAll('th').length >= 3) || null;
    const headers = headRow ? Array.from(headRow.querySelectorAll('th, td')).map(c => clean(c.innerText || c.textContent)) : [];
    const hCompact = headers.map(h => h.replace(/\s+/g, ''));
    const bodyRowsEls = Array.from(t.querySelectorAll('tbody tr'));
    const dataRowEls = bodyRowsEls.length ? bodyRowsEls : Array.from(t.querySelectorAll('tr')).filter(r => r !== headRow && !r.querySelector('th'));
    let score = headers.length >= 3 ? 5 : 0;
    if (hCompact.some(h => h.includes('课程名'))) score += 30;
    if (hCompact.some(h => h === '学分')) score += 25;
    if (hCompact.some(h => h.includes('成绩') || h === '分数')) score += 20;
    if (hCompact.some(h => h.includes('学期'))) score += 10;
    if (t.closest('.ui-jqgrid-hdiv')) score -= 50;
    score += Math.min(dataRowEls.length, 40);
    if (score > bestScore) {
      bestScore = score;
      bestTable = {
        selector: cssPath(t),
        headers,
        rows: dataRowEls.slice(0, 500).map(r => Array.from(r.querySelectorAll('td, th')).map(c => clean(c.innerText || c.textContent))),
        rowCount: dataRowEls.length,
        bottom: t.getBoundingClientRect().bottom,
      };
    }
  }

  const codes = new Set();
  for (const el of document.querySelectorAll('div, span, label, td, th, p, li')) {
    if (!isVisible(el) || el.children.length > 3) continue;
    const txt = clean(el.innerText || '');
    if (!txt || txt.length > 80) continue;
    const re = /学号\s*[:：]?\s*(\d{6,24})(?![0-9*])/g;
    let m;
    while ((m = re.exec(txt))) codes.add(m[1]);
  }
  for (const inp of document.querySelectorAll('input')) {
    const hint = (inp.id || '') + ' ' + (inp.name || '') + ' ' + (inp.placeholder || '');
    const val = String(inp.value || '').trim();
    const fullDigits = /^\d{6,24}$/.test(val);
    if (!fullDigits) continue;
    if ((isVisible(inp) && /XH|xh|学号|studentCode/i.test(hint)) || /^(XH|xh|XHDM|xhDM|studentCode|USERID)$/.test((inp.id || inp.name || '').trim())) codes.add(val);
  }
  const metaParams = (window.pageMeta && window.pageMeta.params) || {};
  const metaStudent = clean(metaParams.XH || metaParams.USERID || window.CURRENT_PYFACX_USERID || window.CURRENT_USERID || '');
  if (/^\d{6,24}$/.test(metaStudent)) codes.add(metaStudent);

  const allSelects = Array.from(document.querySelectorAll('select'));
  const selects = allSelects.map(s => {
    let label = (s.getAttribute('aria-label') || '') + ' ' + (s.title || '');
    if (s.id) {
      const l = Array.from(document.querySelectorAll('label')).find(el => el.htmlFor === s.id);
      if (l) label += ' ' + clean(l.innerText || l.textContent);
    }
    const r = s.getBoundingClientRect();
    const inPager = !!s.closest('.pagination, .pager, .laypage_main, [class*="pag" i], [id*="pag" i], [class*="Pag" i]');
    const inBottom = bestTable ? r.top >= bestTable.bottom - 40 : false;
    return {
      selector: cssPath(s),
      id: s.id || '', name: s.name || '', label,
      parentText: clean(s.parentElement ? s.parentElement.innerText : '').slice(0, 80),
      value: String(s.value ?? ''),
      visible: isVisible(s),
      inPager, inBottom,
      options: Array.from(s.options).map(o => ({ value: String(o.value), text: clean(o.textContent || o.label || ''), selected: o.selected })),
    };
  });

  const termTabs = [];
  for (const el of document.querySelectorAll('a, li, button, [role="tab"], span, div')) {
    if (!isVisible(el) || el.closest('table')) continue;
    const txt = clean(el.innerText || el.textContent || '');
    if (!/^(全部|全部学期|最近两学期|近两学期)$/.test(txt)) continue;
    const sameChild = Array.from(el.children).some(ch => clean(ch.innerText || ch.textContent) === txt);
    if (sameChild) continue;
    const cls = String(el.className || '');
    const pCls = String(el.parentElement && el.parentElement.className || '');
    const active = /(^|\s)(active|current|selected|is-active|on)(\s|$)/i.test(cls) || el.getAttribute('aria-selected') === 'true' || (el.parentElement && el.tagName !== 'LI' && /(^|\s)active(\s|$)/i.test(pCls));
    const parentText = clean(el.parentElement ? el.parentElement.innerText : '');
    const disabled = el.getAttribute('disabled') !== null || el.getAttribute('aria-disabled') === 'true' || /disabled/.test(cls);
    termTabs.push({ selector: cssPath(el), text: txt, active, siblingRecent: /最近两学期|近两学期/.test(parentText), disabled });
  }

  const searchEls = Array.from(document.querySelectorAll('button, a, input[type="button"], input[type="submit"]')).filter(el => {
    if (!isVisible(el) || el.closest('table')) return false;
    if (el.disabled || el.getAttribute('disabled') !== null) return false;
    const txt = clean(el.innerText || el.value || '');
    return txt === '搜索' || txt === '查询';
  });

  const bestRect = bestTable ? bestTable.bottom : 0;
  const pagerRoots = Array.from(document.querySelectorAll('.pagination, .pager, .laypage_main, [class*="pagination" i], [class*="pager" i], [id*="pager" i], [id*="Pagination" i], .ui-pg-table, [class*="page-box" i], [class*="page-footer" i]')).filter(el => isVisible(el));
  let pagerText = clean(pagerRoots.map(r => r.innerText || '').join(' '));
  const jumpInputs = pagerRoots.flatMap(r => Array.from(r.querySelectorAll('input[type="number"], input[type="text"], input:not([type])'))).filter(isVisible);
  const jumpEl = jumpInputs.find(i => /^\d+$/.test(String(i.value || '').trim()));
  if (!pagerText) {
    const near = Array.from(document.querySelectorAll('div, span, td')).find(el => isVisible(el) && /总记录数|总页数/.test(el.innerText || '') && (el.innerText || '').length < 200);
    if (near) pagerText = clean(near.innerText);
  }
  const loadingMasks = Array.from(document.querySelectorAll('.loading-mask, [class*="loading-mask" i], [class*="load-mask" i], .blockUI, [class*="block-ui" i], [aria-busy="true"]')).filter(el => {
    if (!isVisible(el)) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 50 && r.height >= 30;
  });

  // 下一页定位：优先 title/aria 含“下一页”或 next 的控件，再图标类 seek-next / pg-next，再文本“下一页”
  const isDisabled = el => !!(el && (el.disabled || el.getAttribute('disabled') !== null || el.getAttribute('aria-disabled') === 'true' || el.classList.contains('disabled') || (el.parentElement && el.parentElement.classList.contains('disabled'))));
  let nextEl = Array.from(document.querySelectorAll('button, a, [role="button"], [title], [aria-label]')).find(el => isVisible(el) && !el.closest('table') && (/下一页/.test((el.getAttribute('title') || '') + (el.getAttribute('aria-label') || '')) || /^next$/i.test(el.getAttribute('aria-label') || el.getAttribute('title') || '')));
  if (!nextEl) {
    const icon = Array.from(document.querySelectorAll('[class*="seek-next"], [class*="pg-next"], [data-page="next"], [data-action="next"]')).find(el => isVisible(el) && !el.closest('table'));
    if (icon) nextEl = icon.closest('button, a, td, li, [role="button"]') || icon;
  }
  if (!nextEl) {
    nextEl = Array.from(document.querySelectorAll('button, a, [role="button"]')).find(el => isVisible(el) && !el.closest('table') && /^(下一页|下页)$/.test(clean(el.innerText || el.textContent || el.value || '')));
  }

  // 自定义每页下拉触发器（非原生 select）：在分页/每页标签附近显示数字文本的下拉按钮
  const customTriggers = [];
  for (const el of document.querySelectorAll('button, a, div, span')) {
    if (!isVisible(el) || el.closest('table') || el.closest('ul')) continue;
    if (el.querySelector('button, select, input, [role="button"], [role="combobox"]')) continue;
    const txt = clean(el.innerText || el.textContent || '');
    if (!/^\d{1,4}$/.test(txt)) continue;
    const cls = String(el.className || '');
    const role = el.getAttribute('role') || '';
    const tag = el.tagName;
    const looksWidget = tag === 'BUTTON' || role === 'combobox' || /select-btn|dropdown-toggle|trigger/i.test(cls) || el.hasAttribute('aria-expanded');
    if (!looksWidget) continue;
    const pTxt = clean(el.parentElement ? el.parentElement.innerText : '');
    if (!/每页/.test(pTxt) && !(bestRect && el.getBoundingClientRect().top >= bestRect - 40)) continue;
    customTriggers.push({ selector: cssPath(el), currentText: txt });
  }

  const totalCountMatch = /总记录数\s*[:：]?\s*(\d+)/.exec(pagerText) || /共\s*(\d+)\s*(?:条|记录|门|项)/.exec(pagerText);
  const totalPagesMatch = /总页数\s*[:：]?\s*(\d+)/.exec(pagerText) || /共\s*(\d+)\s*页/.exec(pagerText);
  const ratioMatch = /(\d+)\s*\/\s*(\d+)/.exec(pagerText);
  const rangeMatch = /(\d+)\s*[-–~]\s*(\d+)\s*(?:总记录数|条|$)/.exec(pagerText);
  let activePage = null;
  const activeEls = pagerRoots.length ? pagerRoots.flatMap(r => Array.from(r.querySelectorAll('.active, .current, [aria-current="page"]'))) : [];
  const activeEl = activeEls.find(el => /^\d+$/.test(clean(el.innerText || el.textContent)));
  if (activeEl) activePage = Number(clean(activeEl.innerText || activeEl.textContent));
  if (activePage === null && jumpEl) activePage = Number(String(jumpEl.value).trim());
  if (activePage === null) {
    const cn = /第\s*(\d+)\s*页/.exec(pagerText);
    if (cn) activePage = Number(cn[1]);
    else if (ratioMatch) activePage = Number(ratioMatch[1]);
  }
  let totalPages = totalPagesMatch ? Number(totalPagesMatch[1]) : (ratioMatch ? Number(ratioMatch[2]) : null);
  if (totalPages === null && pagerRoots.length) {
    const nums = pagerRoots.flatMap(r => Array.from(r.querySelectorAll('a, button, li, span'))).map(el => /^(\d+)$/.exec(clean(el.innerText || el.textContent || ''))).filter(Boolean).map(m => Number(m[1])).filter(n => n < 10000);
    if (nums.length) totalPages = Math.max(...nums);
  }

  return {
    studentCodes: Array.from(codes),
    table: bestTable,
    selects,
    termTabs,
    searchButton: searchEls.length ? cssPath(searchEls[0]) : null,
    sizeTriggers: customTriggers,
    loading: loadingMasks.length > 0 || (bestTable && bestTable.selector && !!document.querySelector(bestTable.selector + '[aria-busy="true"]')) || false,
    pager: {
      text: pagerText,
      totalCount: totalCountMatch ? Number(totalCountMatch[1]) : null,
      totalPages: Number.isFinite(totalPages) && totalPages > 0 ? totalPages : null,
      activePage: Number.isFinite(activePage) && activePage > 0 ? activePage : null,
      rangeStart: rangeMatch ? Number(rangeMatch[1]) : null,
      rangeEnd: rangeMatch ? Number(rangeMatch[2]) : null,
      nextFound: !!nextEl,
      nextDisabled: isDisabled(nextEl),
      nextSelector: nextEl ? cssPath(nextEl) : null,
    },
  };
}

async function getSnap(page) {
  return page.evaluate(snapshotGradePage);
}

async function waitForIdentity(page, initial, timeoutMs = 3000) {
  let snap = initial;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (snap && Array.isArray(snap.studentCodes) && snap.studentCodes.length) return snap;
    await page.waitForTimeout(120);
    try { snap = await getSnap(page); } catch (_) {}
  }
  return snap;
}

function snapRowSig(snap) {
  if (!snap || !snap.table) return '';
  return snap.table.rows.map(r => r.join(KEY_SEP)).join(PAGE_SEP);
}

async function waitForSettled(page, options = {}) {
  await page.waitForTimeout(220);
  const timeoutMs = options.timeoutMs || 10000;
  const requirePageOne = options.requirePageOne !== false;
  const deadline = Date.now() + timeoutMs;
  let lastSig = null;
  let stableSince = 0;
  let sawDifferent = !options.beforeDataSig;
  while (Date.now() < deadline) {
    let snap = null;
    try { snap = await getSnap(page); } catch (_) {}
    const hasDataRows = !!(snap && snap.table && Array.isArray(snap.table.rows) && snap.table.rows.some(r => Array.isArray(r) && r.filter(c => String(c || '').trim()).length >= 3));
    const isEmptyResult = !!(snap && snap.pager && snap.pager.totalCount === 0);
    const tableOk = !!(snap && snap.table) && (options.requireRows === false || hasDataRows || isEmptyResult);
    if (snap && !snap.loading && tableOk) {
      const sig = snapRowSig(snap) + '|' + (snap.pager ? snap.pager.text : '');
      if (sig !== options.beforeDataSig) sawDifferent = true;
      const pageOk = !requirePageOne || isFirstPage(snap.pager);
      if (pageOk) {
        if (sig === lastSig) {
          if (!stableSince) stableSince = Date.now();
          else {
            const ms = Date.now() - stableSince;
            if (ms >= 420 && sawDifferent) return snap;
            if (ms >= 420 && options.allowSameData) return snap;
            if (ms >= 1400 && options.allowSameDataFallback !== false) return snap;
          }
        } else {
          lastSig = sig;
          stableSince = Date.now();
        }
      }
    }
    await page.waitForTimeout(110);
  }
  return null;
}

function isFirstPage(pager) {
  return (pager.activePage ?? 1) === 1 && (pager.rangeStart ?? 1) === 1;
}

async function resetToFirstPageIfNeeded(page, snap) {
  if (isFirstPage(snap.pager)) return snap;
  const ok = await page.evaluate(() => {
    const pagers = Array.from(document.querySelectorAll('.pagination, .pager, [class*="pag" i], [id*="pag" i], .ui-pg-table')).filter(el => el.getClientRects().length);
    const input = pagers.flatMap(r => Array.from(r.querySelectorAll('input[type="number"], input[type="text"], input:not([type])'))).find(i => i.getClientRects().length && /^\d+$/.test(String(i.value || '').trim()));
    if (input) {
      input.value = '1';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
      return true;
    }
    const firstBtn = document.querySelector('[title*="首页"], [title*="第一页"], [class*="seek-first"], [class*="pg-first"]');
    if (firstBtn) { (firstBtn.closest('button, a, td, [role="button"]') || firstBtn).click(); return true; }
    return false;
  });
  if (!ok) return null;
  return waitForSettled(page, { requirePageOne: true, timeoutMs: 9000 });
}

async function readGradeHistory(page, studentCode) {
  const targetCode = compact(studentCode);
  if (!page || typeof page.evaluate !== 'function' || page.isClosed?.() || !/^\d{6,24}$/.test(targetCode)) {
    return { ok: false, error: '缺少可用的成绩查询页面或完整学号参数' };
  }

  try {
    let proto = '', hostname = '', pathname = '';
    try {
      const u = new URL(String(page.url ? page.url() : ''));
      proto = u.protocol; hostname = u.hostname; pathname = u.pathname;
    } catch (_) {}
    if (proto !== 'https:' || hostname !== 'jw.jnu.edu.cn' || !GRADE_PATH_RE.test(pathname)) {
      return { ok: false, error: '当前页面不是指定的 HTTPS 成绩查询地址' };
    }

    const verifyIdentity = s => {
      const codes = (s && s.studentCodes) || [];
      if (!codes.length) return { ok: false, error: '成绩页面身份信息不明，未能核对本人完整学号' };
      if (!codes.every(c => codeMatches(c, targetCode))) return { ok: false, error: '成绩页面学号与当前档案不一致，已中止读取' };
      return { ok: true };
    };

    // 最近两学期可能无成绩，先等待表格就绪再切全部。
    let snap = await waitForSettled(page, { requirePageOne: false, requireRows: false, allowSameData: true, timeoutMs: 12000 });
    if (!snap) return { ok: false, error: '成绩查询页首屏表格加载未稳定或超时' };
    snap = await waitForIdentity(page, snap, 3000);
    let idCheck = verifyIdentity(snap);
    if (!idCheck.ok) return idCheck;

    const termCtl = chooseTermControl(snap);
    if (!termCtl) return { ok: false, error: '未找到“最近两学期/全部”切换控件，为避免漏读已中止' };

    if (termCtl.kind === 'select') {
      if (String(termCtl.current) !== String(termCtl.value)) {
        await applyNativeSelect(page, termCtl.selector, termCtl.value);
      }
    } else if (!termCtl.active) {
      await clickSelector(page, termCtl.selector);
    }
    // 触发一次“搜索”重查；此处先允许非第 1 页等数据重新加载稳定，随后再显式跳回第 1 页
    const beforeActionSig = snapRowSig(snap) + '|' + (snap.pager ? snap.pager.text : '');
    if (snap.searchButton) {
      await page.waitForTimeout(150);
      await clickSelector(page, snap.searchButton);
    }
    snap = await waitForSettled(page, { requirePageOne: false, requireRows: true, beforeDataSig: beforeActionSig, allowSameDataFallback: true, timeoutMs: 12000 });
    if (!snap) return { ok: false, error: '切换全部学期后成绩列表加载未完成' };
    snap = await waitForIdentity(page, snap, 3000);
    idCheck = verifyIdentity(snap);
    if (!idCheck.ok) return idCheck;

    // 若仍未回到第一页则显式跳回第一页
    snap = await resetToFirstPageIfNeeded(page, snap);
    if (!snap) return { ok: false, error: '未能返回成绩第一页，请核对分页控件' };
    idCheck = verifyIdentity(snap);
    if (!idCheck.ok) return idCheck;

    // 每页 100：优先原生 select，兼容只提供 50 的旧页面；再兼容自定义下拉菜单
    const sizeNative = choosePageSizeNative(snap.selects);
    let desiredPageSizeText = sizeNative ? sizeNative.value : '';
    if (sizeNative) {
      if (sizeNative.current !== sizeNative.value) {
        await applyNativeSelect(page, sizeNative.selector, sizeNative.value);
        snap = await waitForSettled(page, { requirePageOne: false, requireRows: true, allowSameData: true, timeoutMs: 10000 });
        if (!snap) return { ok: false, error: '切换每页 ' + sizeNative.value + ' 行后成绩列表未稳定' };
      }
    } else if (snap.sizeTriggers && snap.sizeTriggers.length) {
      const trig = snap.sizeTriggers[0];
      const current = String(trig.currentText || '');
      if (current !== '100') {
        await clickSelector(page, trig.selector);
        await page.waitForTimeout(180);
        const opt = await findOpenMenuOption(page, trig.selector);
        if (opt) {
          if (String(opt.text).trim() !== current) {
            await clickSelector(page, opt.selector);
            snap = await waitForSettled(page, { requirePageOne: false, requireRows: true, allowSameData: true, timeoutMs: 10000 });
            if (!snap) return { ok: false, error: '选择每页 ' + (String(opt.text).match(/^(\d+)/) || [])[1] + ' 后成绩列表未稳定' };
          }
          const match = /^(\d+)/.exec(String(opt.text));
          desiredPageSizeText = match ? match[1] : current;
        } else if (current === '50' || current === '100') {
          desiredPageSizeText = current;
        } else {
          return { ok: false, error: '每页行数下拉中未找到可用的 100 或 50 选项' };
        }
      } else {
        desiredPageSizeText = '100';
      }
    } else if (snap.pager.nextFound && !snap.pager.nextDisabled) {
      return { ok: false, error: '未找到每页行数选择控件，已中止以防分页不全' };
    }

    // 切完每页后再确保第一页
    snap = await resetToFirstPageIfNeeded(page, snap);
    if (!snap) return { ok: false, error: '调整每页行数后未能返回成绩第一页' };
    const term = chooseTermControl(snap);
    if (!term || (term.kind === 'select' ? term.current !== term.value : !term.active)) {
      return { ok: false, error: '未能确认已切换到全部学期，请检查学期筛选' };
    }
    if (sizeNative || snap.sizeTriggers.length) {
      const size = choosePageSizeNative(snap.selects);
      const expected = size ? size.value : (desiredPageSizeText || snap.sizeTriggers[0]?.currentText);
      const actual = size ? size.current : snap.sizeTriggers[0]?.currentText;
      if (String(actual) !== String(expected)) {
        return { ok: false, error: '未能确认每页 ' + expected + ' 行，请核对页数设置' };
      }
    }
    idCheck = verifyIdentity(snap);
    if (!idCheck.ok) return idCheck;

    const mapped = mapHeaders(snap.table ? snap.table.headers : []);
    if (mapped.error) return { ok: false, error: mapped.error };

    const attempts = [];
    let prevKeys = null;
    const seenPageData = new Set();
    let expectedTotal = null;
    let lastSnap = snap;
    const MAX_PAGES = 500;

    while (true) {
      if (snap.loading) {
        const settled = await waitForSettled(page, { requirePageOne: false, allowSameData: true, timeoutMs: 10000 });
        if (!settled) return { ok: false, error: '读取分页数据时页面仍在加载' };
        snap = settled;
      }
      idCheck = verifyIdentity(snap);
      if (!idCheck.ok) return idCheck;
      if (!snap.table) return { ok: false, error: '成绩查询结果表未就绪，已中止读取' };

      if (snap.pager.totalCount === 0) { lastSnap = snap; break; }
      const pageParsed = parseTableRows(snap.table, mapped.map);
      if (pageParsed.error) return { ok: false, error: pageParsed.error };

      // 校验页码与范围文本与行数大体一致（已知页码不等于当前预期页时不提前收）
      if (prevKeys !== null && pageParsed.keys.length && snap.pager.activePage === 1 && pageParsed.keys.length >= prevKeys.length) {
        // 翻页后页码退回 1 可能是页码未生效或请求回退
        const prevFirstKey = prevKeys[0];
        if (pageParsed.keys[0] === prevFirstKey && pageParsed.keys.length === prevKeys.length) {
          return { ok: false, error: '分页未按预期推进（页码退回第一页），已中止' };
        }
      }

      const pageDataSig = pageParsed.keys.join(PAGE_SEP);
      if (pageParsed.keys.length && seenPageData.has(pageDataSig)) {
        return { ok: false, error: '分页返回了重复页面数据，已中止以防重复或漏读' };
      }

      let overlap = 0;
      if (prevKeys) {
        const maxK = Math.min(prevKeys.length, pageParsed.keys.length);
        for (let k = maxK; k >= 1; k -= 1) {
          let same = true;
          for (let j = 0; j < k; j += 1) {
            if (prevKeys[prevKeys.length - k + j] !== pageParsed.keys[j]) { same = false; break; }
          }
          if (same) { overlap = k; break; }
        }
      }
      attempts.push(...pageParsed.attempts.slice(overlap));

      if (snap.pager.totalCount !== null) {
        if (expectedTotal === null) expectedTotal = snap.pager.totalCount;
        else if (expectedTotal !== snap.pager.totalCount) {
          return { ok: false, error: '翻页过程中总记录数发生变化，已中止以防漏读' };
        }
      }
      seenPageData.add(pageDataSig);
      prevKeys = pageParsed.keys;
      lastSnap = snap;

      const p = snap.pager;
      const atKnownLast = (p.totalPages !== null && p.activePage !== null && p.activePage >= p.totalPages)
        || (p.rangeEnd !== null && p.totalCount !== null && p.rangeEnd >= p.totalCount && p.activePage !== 1);
      if (atKnownLast || !p.nextFound || p.nextDisabled) break;
      if (seenPageData.size >= MAX_PAGES) return { ok: false, error: '分页数量超过安全上限，已中止' };

      const beforeSig = p.text + '|' + snapRowSig(snap) + '|' + p.activePage;
      await clickNext(page, p.nextSelector);
      // 等加载遮罩消失且新页码或表格数据稳定；若迟到响应覆盖旧表也能等稳定后再收
      const nextSnap = await waitForPageAdvance(page, beforeSig);
      if (!nextSnap) return { ok: false, error: '点击下一页后页面未响应或加载超时，已中止' };
      snap = nextSnap;
    }

    if (expectedTotal !== null && attempts.length !== expectedTotal) {
      return { ok: false, error: '读取到的成绩条数与页面总记录数不一致，可能存在漏页或重复页' };
    }
    if (lastSnap.pager.totalPages !== null && lastSnap.pager.activePage !== null && lastSnap.pager.activePage < lastSnap.pager.totalPages) {
      return { ok: false, error: '尚未遍历到最后一页即停止，已中止' };
    }

    return { ok: true, attempts };
  } catch (_) {
    return { ok: false, error: '成绩查询页读取过程发生异常，已中止本次读取' };
  }
}

async function waitForPageAdvance(page, beforeSig) {
  await page.waitForTimeout(120);
  const deadline = Date.now() + 12000;
  let candidate = null;
  let candSince = 0;
  while (Date.now() < deadline) {
    let snap = null;
    try { snap = await getSnap(page); } catch (_) {}
    if (snap && !snap.loading) {
      const sig = (snap.pager ? snap.pager.text : '') + '|' + snapRowSig(snap) + '|' + (snap.pager ? snap.pager.activePage : '');
      const differsFromBefore = sig !== beforeSig;
      if (differsFromBefore) {
        if (candidate === sig) {
          if (Date.now() - candSince >= 260) return snap;
        } else {
          candidate = sig;
          candSince = Date.now();
        }
      }
    }
    await page.waitForTimeout(110);
  }
  return null;
}

module.exports = { readGradeHistory };
