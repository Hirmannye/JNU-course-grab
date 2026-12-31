'use strict';

const fs = require('node:fs');
const { readXlsx } = require('./xlsx-lite');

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
  // 真站点的成绩表没有「成绩」列：用「绩点」+「重修重考/显示等级成绩」判定是否通过。
  gpa: ['绩点', 'GPA', '平均绩点'],
  retake: ['重修重考', '重修/重考', '补考重修'],
  gradeMode: ['显示等级成绩', '等级成绩'],
  category: ['课程类别', '课程性质'],
  group: ['课程组', '课程群'],
  passedFlag: ['是否及格', '是否通过'],
};

function findColumn(headers, keys, deny) {
  const norm = headers.map(h => compact(h));
  const allowed = index => !deny || !deny.test(norm[index] || '');
  for (const key of keys) {
    const exact = norm.findIndex((h, index) => h === key && allowed(index));
    if (exact >= 0) return exact;
  }
  for (const key of keys) {
    const idx = norm.findIndex((h, index) => h.includes(key) && allowed(index));
    if (idx >= 0) return idx;
  }
  return -1;
}

function mapHeaders(headers) {
  if (!Array.isArray(headers) || headers.length < 3) return { error: '未识别到成绩表表头' };
  const map = {};
  // 「显示等级成绩」里含「成绩」，它是成绩制式（百分制/五级制）不是分数，用 deny 排除。
  const DENY = { score: /等级|显示|绩点|GPA/i };
  for (const [field, keys] of Object.entries(HEADER_ALIASES)) map[field] = findColumn(headers, keys, DENY[field]);
  // 成绩列可能叫「总成绩/总评成绩」或被隐藏；只要及格标记可用就不强求成绩列。
  const hasScore = map.score >= 0;
  const hasPassedFlag = map.passedFlag >= 0;
  const hasGpa = map.gpa >= 0;
  if (map.courseName < 0 || map.credits < 0 || map.term < 0) {
    return { error: '成绩表缺少学期、课程名或学分必要列' };
  }
  if (!hasScore && !hasPassedFlag && !hasGpa) {
    return { error: '成绩表缺少成绩、绩点或是否及格中的任意一列' };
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
    // 有数据但没有课程名属于畸形表格：立刻报错，不静默丢行。
    if (!courseName) return { error: '存在缺少课程名的成绩行，已中止读取' };
    const credits = parseCredits(cell('credits'));
    if (credits === null) return { error: '存在学分缺失或非正数的成绩行，已中止读取' };
    // 没有成绩列时用绩点；绩点 0 视为未通过（真站点用 0 表示不及格）。
    const rawScore = String(cell('score') ?? '').trim();
    const rawGpa = String(cell('gpa') ?? '').trim();
    // 「待修」是计划里还没上的课：没有成绩也没有绩点，不算一次修读记录。
    if (!rawScore && !rawGpa && /待修/.test(String(cell('retake') ?? ''))) continue;
    let passed = parsePassed(cell('passedFlag'), rawScore);
    // 只有「没有成绩列」时才用数值绩点判通过；有成绩列但值是缓考/缺考/- 的保持 null，不写成未通过。
    if (passed === null && map.score < 0 && /^\d+(?:\.\d+)?$/.test(rawGpa)) passed = Number(rawGpa) > 0;
    attempts.push({
      term: normalizeTerm(cell('term')),
      courseName,
      courseCode: String(cell('courseCode') ?? '').trim(),
      credits,
      category: normText(cell('category')),
      group: normText(cell('group')),
      passed,
      score: rawScore,
      gpa: rawGpa,
      retake: String(cell('retake') ?? '').trim(),
    });
    keys.push(cells.join(KEY_SEP));
  }
  return { attempts, keys };
}

// 诊断：把可见控件的短标签带回（截断并抹掉长数字），便于学校改版后定位学期切换器。
async function describeControls(page) {
  try {
    return await page.evaluate(() => {
      const clean = value => String(value || '').replace(/\d{6,}/g, '***').replace(/\s+/g, ' ').trim().slice(0, 16);
      const nodes = [...document.querySelectorAll('button, a, [role="button"], input[type="button"], select, li, label')]
        .filter(node => node.getClientRects().length)
        .filter(node => {
          const cs = getComputedStyle(node);
          return cs.display !== 'none' && cs.visibility !== 'hidden';
        });
      const out = [];
      for (const node of nodes) {
        const text = clean(node.innerText || node.value || node.getAttribute('title') || '');
        if (!text) continue;
        const id = String(node.id || '').slice(0, 24);
        if (!/全部|学期|学年|最近|近两|查询|搜索|每页/.test(text) && !/term|semester|xnm|xnxq|pag|size/i.test(id)) continue;
        out.push({ tag: node.tagName.toLowerCase(), text, id });
        if (out.length >= 20) break;
      }
      return out;
    });
  } catch { return []; }
}


// 无法识别样式时按学期文案定位，避免点击筛选区外的同名按钮。
async function clickAllTermsTab(page) {
  return page.evaluate(() => {
    const clean = value => String(value || '').replace(/\s+/g, '').trim();
    const nodes = [...document.querySelectorAll('li, a, div, span, button, [role="tab"]')];
    const target = nodes.find(el => {
      if (el.closest('table, [disabled], [aria-disabled="true"]') || !el.getClientRects().length) return false;
      const label = clean(el.innerText);
      if (!/^(全部|全部学期|所有学期)$/.test(label)) return false;
      if (Array.from(el.children).some(child => clean(child.innerText) === label)) return false;
      if (label !== '全部') return true;
      const control = el.closest('li, a, button, [role="tab"]') || el;
      const group = control.parentElement;
      return group && group !== document.body && /最近两学期|近两学期/.test(clean(group.innerText));
    });
    if (!target) return false;
    (target.closest('li, a, button, [role="tab"]') || target).click();
    return true;
  }).catch(() => false);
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

  const allTabs = snap.termTabs.filter(t => /^(全部|全部学期)$/.test(compact(t.text)) && !t.disabled);
  const withRecent = allTabs.find(t => t.siblingRecent);
  if (withRecent) return { kind: 'tab', ...withRecent };
  if (bestSel) return bestSel;
  // 真站点可能默认就停在「全部」且没有「最近两学期」兄弟节点：视为已在全部。
  if (allTabs.some(t => t.active)) return { kind: 'already-all' };
  return null;
}

function termControlConfirmsAll(snap) {
  if (!snap) return false;
  const term = chooseTermControl(snap);
  if (!term) return false;
  if (term.kind === 'select') return String(term.current) === String(term.value);
  return term.kind === 'already-all' || Boolean(term.active && !term.recentActive);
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
  const headerRowOf = t => {
    const headRows = Array.from(t.querySelectorAll('thead tr')).filter(r => r.querySelectorAll('th, td').length >= 3);
    return headRows.pop() || Array.from(t.rows || []).find(r => r.querySelectorAll('th').length >= 3) || null;
  };
  // Identical values can come from a fresh render. Track data row nodes, not pager or filter controls.
  const identities = window.__jnuGradeRowIdentities ??= { nodes: new WeakMap(), next: 0 };
  const rowIdentity = node => {
    if (!identities.nodes.has(node)) identities.nodes.set(node, ++identities.next);
    return identities.nodes.get(node);
  };
  const dataRowsOf = (t, headRow) => {
    const body = Array.from(t.querySelectorAll('tbody tr'));
    const list = body.length ? body : Array.from(t.rows || []).filter(r => r !== headRow && !r.querySelector('th'));
    return list
      .map(node => ({ node, cells: Array.from(node.querySelectorAll('td, th')).map(c => clean(c.innerText || c.textContent)) }))
      .filter(({ cells }) => cells.filter(Boolean).length >= 3);
  };
  const headerScore = headers => {
    const h = headers.map(v => v.replace(/\s+/g, ''));
    let s = headers.length >= 3 ? 5 : 0;
    if (h.some(v => v.includes('课程名'))) s += 40;
    if (h.some(v => v.includes('学分'))) s += 30;
    if (h.some(v => v.includes('学期'))) s += 15;
    if (h.some(v => /成绩|分数|绩点/.test(v))) s += 10;
    return s;
  };
  // jqgrid 这类页面把表头和数据拆成两个 <table>：先在全部表格里找表头，再单独找数据表。
  let bestHeader = null;
  let bestBody = null;
  for (const t of tables) {
    const headRow = headerRowOf(t);
    const headers = headRow ? Array.from(headRow.querySelectorAll('th, td')).map(c => clean(c.innerText || c.textContent)) : [];
    if (headers.length >= 3) {
      const s = headerScore(headers);
      if (!bestHeader || s > bestHeader.score) bestHeader = { table: t, headers, score: s };
    }
    const rows = dataRowsOf(t, headRow);
    // 含「20xx-20xx」学期值的行才是成绩行，避免把筛选表当数据表。
    const termRows = rows.filter(({ cells }) => cells.some(v => /20\d\d\s*-\s*20\d\d/.test(v))).length;
    const s = rows.length ? rows.length + termRows * 3 : -1;
    if (rows.length && (!bestBody || s > bestBody.score)) bestBody = { table: t, rows, score: s };
  }
  let bestTable = null;
  if (bestHeader) {
    const rows = bestBody ? bestBody.rows : [];
    const node = bestBody && bestBody.table !== bestHeader.table ? bestBody.table : bestHeader.table;
    bestTable = {
      selector: cssPath(node),
      headers: bestHeader.headers,
      rows: rows.slice(0, 500).map(row => row.cells),
      rowIds: rows.length ? rows.slice(0, 500).map(row => rowIdentity(row.node))
        : Array.from(node.querySelectorAll('tbody tr')).slice(0, 500).map(rowIdentity),
      rowCount: rows.length,
      bottom: node.getBoundingClientRect().bottom,
    };
  }

  // 兜底：有些页面用 div 栅格而不是 <table>，表头在独立的一行 div 里。
  if (!bestTable || !bestTable.headers || bestTable.headers.length < 3) {
    const rowCandidates = Array.from(document.querySelectorAll('div, ul'))
      .filter(isVisible)
      .map(el => ({ el, cells: Array.from(el.children).filter(isVisible) }))
      .filter(item => item.cells.length >= 5 && item.cells.length <= 40);
    const headerRow = rowCandidates.find(item => {
      const texts = item.cells.map(cell => clean(cell.innerText || ''));
      return texts.some(text => text.includes('课程名')) && texts.some(text => text.includes('学分'));
    });
    if (headerRow) {
      const headers = headerRow.cells.map(cell => clean(cell.innerText || ''));
      const dataRows = rowCandidates
        .filter(item => item !== headerRow && item.cells.length >= Math.max(3, headers.length - 2))
        .slice(0, 500);
      const rows = dataRows.map(item => item.cells.map(cell => clean(cell.innerText || '')));
      bestTable = {
        selector: null,
        headers,
        rows,
        rowIds: dataRows.map(item => rowIdentity(item.el)),
        rowCount: rows.length,
        bottom: headerRow.el.getBoundingClientRect().bottom,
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
  const activeRecentTabs = [];
  for (const el of document.querySelectorAll('a, li, button, [role="tab"], span, div')) {
    if (!isVisible(el) || el.closest('table')) continue;
    const txt = clean(el.innerText || el.textContent || '').replace(/\u00a0/g, ' ').trim();
    if (!/^(全部|全部学期|最近两学期|近两学期)$/.test(txt)) continue;
    const sameChild = Array.from(el.children).some(ch => clean(ch.innerText || ch.textContent || '').trim() === txt);
    if (sameChild) continue;
    const cls = String(el.className || '');
    const pCls = String(el.parentElement && el.parentElement.className || '');
    const active = /(^|\s)(active|current|selected|is-active|on)(\s|$)/i.test(cls) || el.getAttribute('aria-selected') === 'true' || (el.parentElement && el.tagName !== 'LI' && /(^|\s)active(\s|$)/i.test(pCls));
    const group = el.closest('[role="tablist"], ul, ol') || el.parentElement;
    const groupText = clean(group?.innerText || '');
    const disabled = el.getAttribute('disabled') !== null || el.getAttribute('aria-disabled') === 'true' || /disabled/.test(cls);
    if (active && /^(最近两学期|近两学期)$/.test(txt)) activeRecentTabs.push(el);
    termTabs.push({ selector: cssPath(el), group, text: txt, active, siblingRecent: /最近两学期|近两学期/.test(groupText), disabled });
  }
  const termControls = termTabs.map(({ group, ...tab }) => ({
    ...tab, recentActive: activeRecentTabs.some(recent => group?.contains(recent)),
  }));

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
    termTabs: termControls,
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

function gradeRenderSignature(snap) {
  return JSON.stringify([snapRowSig(snap), snap.table?.rowIds]);
}

async function waitForSettled(page, options = {}) {
  await page.waitForTimeout(220);
  const timeoutMs = options.timeoutMs || 10000;
  const requirePageOne = options.requirePageOne !== false;
  const deadline = Date.now() + timeoutMs;
  let lastSig = null;
  let stableSince = 0;
  while (Date.now() < deadline) {
    let snap = null;
    try { snap = await getSnap(page); } catch (_) {}
    const hasDataRows = !!(snap && snap.table && Array.isArray(snap.table.rows) && snap.table.rows.some(r => Array.isArray(r) && r.filter(c => String(c || '').trim()).length >= 3));
    const isEmptyResult = !!(snap && snap.pager && snap.pager.totalCount === 0);
    const tableOk = !!(snap && snap.table) && (options.requireRows === false || hasDataRows || isEmptyResult);
    if (snap && !snap.loading && tableOk) {
      const sig = snapRowSig(snap) + '|' + (snap.pager ? snap.pager.text : '');
      const pageOk = !requirePageOne || isFirstPage(snap.pager);
      const fresh = !options.beforeRefresh || gradeRenderSignature(snap) !== options.beforeRefresh;
      if (pageOk && fresh) {
        const stableSig = options.beforeRefresh ? JSON.stringify([sig, snap.table.rowIds]) : sig;
        if (stableSig === lastSig) {
          if (!stableSince) stableSince = Date.now();
          else {
            const ms = Date.now() - stableSince;
            if (ms >= 420) return snap;
          }
        } else {
          lastSig = stableSig;
          stableSince = Date.now();
        }
        await page.waitForTimeout(110);
        continue;
      }
    }
    lastSig = null;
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

async function readGradeHistoryTable(page, studentCode, options = {}) {
  const allowTermSwitch = options.allowTermSwitch !== false;
  const targetCode = compact(studentCode);
  if (!page || typeof page.evaluate !== 'function' || page.isClosed?.() || !/^\d{6,24}$/.test(targetCode)) {
    return { ok: false, error: '缺少可用的成绩查询页面或完整学号参数' };
  }

  // 表格读不全时，已核验的学期控件只为普通导出提供范围依据，不推断接口范围。
  let exportAllConfirmed = false;
  const tableFailure = error => ({ ok: false, error, exportAllConfirmed });
  const confirmsAll = termControlConfirmsAll;

  try {
    let proto = '', hostname = '', pathname = '';
    try {
      const u = new URL(String(page.url ? page.url() : ''));
      proto = u.protocol; hostname = u.hostname; pathname = u.pathname;
    } catch (_) {}
    if (proto !== 'https:' || hostname !== 'jw.jnu.edu.cn' || !GRADE_PATH_RE.test(pathname)) {
      return { ok: false, error: '当前页面不是指定的 HTTPS 成绩查询地址' };
    }

    // 用户决定（#1642）：历次成绩只核对登入使用的学号与档案（由 readGrades 查询教务会话，在前后各校验一次），
    // 不再用成绩页面上的身份字段拦截读取；页面上若有可见学号，只作为附注返回，不参与放行判定。
    const notePageIdentity = s => {
      const codes = (s && s.studentCodes) || [];
      if (!codes.length) return 'unknown';
      return codes.every(c => codeMatches(c, targetCode)) ? 'matched' : 'mismatched';
    };
    let pageIdentity = 'unknown';
    const recordPageIdentity = s => { const next = notePageIdentity(s); if (next !== 'unknown') pageIdentity = next; return true; };

    // 最近两学期可能无成绩，先等待表格就绪再切全部。
    let snap = await waitForSettled(page, { requirePageOne: false, requireRows: false, timeoutMs: 12000 });
    if (!snap) return { ok: false, error: '成绩查询页首屏表格加载未稳定或超时' };
    snap = await waitForIdentity(page, snap, 3000);
    recordPageIdentity(snap);

    const termCtl = allowTermSwitch ? chooseTermControl(snap) : null;
    let termScope = termCtl ? 'all' : 'current';
    let controls = [];
    const refreshFailure = { ok: false, code: 'GRADE_REFRESH_UNCONFIRMED', error: '切换全部学期后成绩列表加载未完成' };
    const beforeRefresh = gradeRenderSignature(snap);
    const waitForRefresh = () => waitForSettled(page, {
      requirePageOne: false, requireRows: true, beforeRefresh, timeoutMs: 12000,
    });
    if (!termCtl) {
      // 识别不到切换控件时，尝试通过文本定位「全部」。
      if (allowTermSwitch && await clickAllTermsTab(page)) {
        snap = await waitForRefresh();
        if (!snap) return refreshFailure;
        recordPageIdentity(snap);
        termScope = 'all';
      } else {
        controls = await describeControls(page);
      }
    } else if (termCtl.kind !== 'already-all') {
      const changing = termCtl.kind === 'select' ? String(termCtl.current) !== String(termCtl.value)
        : termCtl.kind === 'tab' && !termCtl.active;
      if (changing && termCtl.kind === 'select') await applyNativeSelect(page, termCtl.selector, termCtl.value);
      else if (changing) await clickSelector(page, termCtl.selector);
      if (snap.searchButton) {
        await page.waitForTimeout(150);
        await clickSelector(page, snap.searchButton);
      }
      if (changing || snap.searchButton) {
        snap = await waitForRefresh();
        if (!snap) return refreshFailure;
        if (changing) {
          if (termCtl.kind === 'select') {
            const selected = snap.selects.find(control => control.selector === termCtl.selector);
            if (!selected || String(selected.value) !== String(termCtl.value)) return refreshFailure;
          } else if (snap.termTabs.find(tab => tab.selector === termCtl.selector)?.recentActive) {
            return refreshFailure;
          }
          // 自定义标签无法识别激活样式时，由最终范围核验按当前列表返回。
        }
        snap = await waitForIdentity(page, snap, 3000);
        recordPageIdentity(snap);
      }
    }

    exportAllConfirmed = confirmsAll(snap);
    // 若仍未回到第一页则显式跳回第一页
    snap = await resetToFirstPageIfNeeded(page, snap);
    if (!snap) return tableFailure('未能返回成绩第一页，请核对分页控件');
    recordPageIdentity(snap);

    // 每页 100：优先原生 select，兼容只提供 50 的旧页面；再兼容自定义下拉菜单
    const sizeNative = choosePageSizeNative(snap.selects);
    let desiredPageSizeText = sizeNative ? sizeNative.value : '';
    if (sizeNative) {
      if (sizeNative.current !== sizeNative.value) {
        await applyNativeSelect(page, sizeNative.selector, sizeNative.value);
        snap = await waitForSettled(page, { requirePageOne: false, requireRows: true, timeoutMs: 10000 });
        if (!snap) return tableFailure('切换每页 ' + sizeNative.value + ' 行后成绩列表未稳定');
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
            snap = await waitForSettled(page, { requirePageOne: false, requireRows: true, timeoutMs: 10000 });
            if (!snap) return tableFailure('选择每页 ' + (String(opt.text).match(/^(\d+)/) || [])[1] + ' 后成绩列表未稳定');
          }
          const match = /^(\d+)/.exec(String(opt.text));
          desiredPageSizeText = match ? match[1] : current;
        } else if (current === '50' || current === '100') {
          desiredPageSizeText = current;
        } else {
          return tableFailure('每页行数下拉中未找到可用的 100 或 50 选项');
        }
      } else {
        desiredPageSizeText = '100';
      }
    } else if (snap.pager.nextFound && !snap.pager.nextDisabled) {
      return tableFailure('未找到每页行数选择控件，已中止以防分页不全');
    }

    // 切完每页后再确保第一页
    snap = await resetToFirstPageIfNeeded(page, snap);
    if (!snap) return tableFailure('调整每页行数后未能返回成绩第一页');
    // 切换确认改为容错：真站点可能默认就停在「全部」，或标签样式无法识别。
    // 识别不到时按当前显示范围继续读取，并附带控件摘要，避免整次读取直接失败。
    exportAllConfirmed = confirmsAll(snap);
    if (!exportAllConfirmed) {
      termScope = 'current';
      if (!controls.length) controls = await describeControls(page);
    }
    if (sizeNative || snap.sizeTriggers.length) {
      const size = choosePageSizeNative(snap.selects);
      const expected = size ? size.value : (desiredPageSizeText || snap.sizeTriggers[0]?.currentText);
      const actual = size ? size.current : snap.sizeTriggers[0]?.currentText;
      if (String(actual) !== String(expected)) {
        return tableFailure('未能确认每页 ' + expected + ' 行，请核对页数设置');
      }
    }
    recordPageIdentity(snap);

    let mapped = mapHeaders(snap.table ? snap.table.headers : []);
    // 有些页面没有 thead，表头就是第一行数据：把它当表头再试一次。
    if (mapped.error && snap.table && Array.isArray(snap.table.rows) && snap.table.rows.length) {
      const firstRow = mapHeaders(snap.table.rows[0]);
      if (firstRow.map) {
        mapped = firstRow;
        snap = { ...snap, table: { ...snap.table, headers: snap.table.rows[0], rows: snap.table.rows.slice(1), rowCount: Math.max(0, (snap.table.rowCount || snap.table.rows.length) - 1) } };
      }
    }
    if (mapped.error) {
      const sample = (snap.table && Array.isArray(snap.table.headers) ? snap.table.headers : []).slice(0, 8).join('|');
      return tableFailure(mapped.error + (sample ? '（识别到的表头：' + sample + '）' : '（页面没有可读的表头）'));
    }

    const attempts = [];
    let prevKeys = null;
    const seenPageData = new Set();
    let expectedTotal = null;
    let lastSnap = snap;
    const MAX_PAGES = 500;

    while (true) {
      if (snap.loading) {
        const settled = await waitForSettled(page, { requirePageOne: false, timeoutMs: 10000 });
        if (!settled) return tableFailure('读取分页数据时页面仍在加载');
        snap = settled;
      }
      recordPageIdentity(snap);
      if (exportAllConfirmed && chooseTermControl(snap)) exportAllConfirmed = confirmsAll(snap);
      if (!snap.table) return tableFailure('成绩查询结果表未就绪，已中止读取');

      if (snap.pager.totalCount === 0) { lastSnap = snap; break; }
      const pageParsed = parseTableRows(snap.table, mapped.map);
      if (pageParsed.error) return tableFailure(pageParsed.error);

      // 校验页码与范围文本与行数大体一致（已知页码不等于当前预期页时不提前收）
      if (prevKeys !== null && pageParsed.keys.length && snap.pager.activePage === 1 && pageParsed.keys.length >= prevKeys.length) {
        // 翻页后页码退回 1 可能是页码未生效或请求回退
        const prevFirstKey = prevKeys[0];
        if (pageParsed.keys[0] === prevFirstKey && pageParsed.keys.length === prevKeys.length) {
          return tableFailure('分页未按预期推进（页码退回第一页），已中止');
        }
      }

      const pageDataSig = pageParsed.keys.join(PAGE_SEP);
      if (pageParsed.keys.length && seenPageData.has(pageDataSig)) {
        return tableFailure('分页返回了重复页面数据，已中止以防重复或漏读');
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
          return tableFailure('翻页过程中总记录数发生变化，已中止以防漏读');
        }
      }
      seenPageData.add(pageDataSig);
      prevKeys = pageParsed.keys;
      lastSnap = snap;

      const p = snap.pager;
      const atKnownLast = (p.totalPages !== null && p.activePage !== null && p.activePage >= p.totalPages)
        || (p.rangeEnd !== null && p.totalCount !== null && p.rangeEnd >= p.totalCount && p.activePage !== 1);
      if (atKnownLast || !p.nextFound || p.nextDisabled) break;
      if (seenPageData.size >= MAX_PAGES) return tableFailure('分页数量超过安全上限，已中止');

      const beforeSig = p.text + '|' + snapRowSig(snap) + '|' + p.activePage;
      await clickNext(page, p.nextSelector);
      // 等加载遮罩消失且新页码或表格数据稳定；若迟到响应覆盖旧表也能等稳定后再收
      const nextSnap = await waitForPageAdvance(page, beforeSig);
      if (!nextSnap) return tableFailure('点击下一页后页面未响应或加载超时，已中止');
      snap = nextSnap;
    }

    if (expectedTotal !== null && attempts.length !== expectedTotal) {
      return tableFailure('读取到的成绩条数与页面总记录数不一致，可能存在漏页或重复页');
    }
    if (lastSnap.pager.totalPages !== null && lastSnap.pager.activePage !== null && lastSnap.pager.activePage < lastSnap.pager.totalPages) {
      return tableFailure('尚未遍历到最后一页即停止，已中止');
    }

    // 覆盖学期数仅用于提示，不作为「全部」的证据。
    const termsSeen = new Set(attempts.map(row => row.term).filter(Boolean)).size;
    // 页面上根本没有「全部」控件时，明确标为当前范围，避免误称已读取全部。
    const hasAllControl = snap.termTabs.some(t => /^(全部|全部学期|所有学期)$/.test(compact(t.text))) ||
      (snap.selects || []).some(s => (s.options || []).some(o => /^(全部|全部学期|所有学期)$/.test(compact(o.text))));
    if (!hasAllControl) termScope = 'current';
    const hint = termScope === 'all' ? ''
      : '未识别到学期切换控件，已按当前显示范围读取（覆盖 ' + termsSeen + ' 个学期）；如需全部成绩，请手动切到「全部」后点「重新读取」';
    return { ok: true, attempts, pageIdentity, termScope, termsSeen, ...(hint ? { hint } : {}), ...(controls.length ? { diagnostic: { controls } } : {}) };
  } catch (_) {
    return tableFailure('成绩查询页读取过程发生异常，已中止本次读取');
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


// 收集页面上的导出按钮：真站点可能有「导出1（最近成绩）」和「导出2（全部成绩）」两个同名按钮。
async function collectExportButtons(page) {
  try {
    return await page.evaluate(() => {
      const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
      const nodes = [...document.querySelectorAll('button, a, [role="button"], input[type="button"], [data-action]')]
        .filter(el => el.getClientRects().length);
      const buttons = [];
      nodes.forEach((el, index) => {
        const text = clean(el.innerText || el.value || el.getAttribute('title') || '');
        const action = String(el.getAttribute('data-action') || '');
        if (!/导出/.test(text) && !/导出/.test(action)) return;
        el.setAttribute('data-dsh-export', String(index));
        buttons.push({ action, text, selector: '[data-dsh-export="' + index + '"]' });
      });
      return buttons;
    });
  } catch (_) { return []; }
}

// 选哪个导出：优先 data-action=导出2（全部成绩），其次文字含「全部」，绝不用「最近」。
function pickExportButton(buttons) {
  const list = (Array.isArray(buttons) ? buttons : []).filter(button => button && button.selector);
  // 只按按钮文字判定「最近」：真站点的导出按钮 action=导出1、文字=「导出」，它就是要点的那个；
  // 按 action 排除会把真按钮一起误杀，导致导出永远选不到。
  const isRecent = button => /最近|近两|recent/i.test(String(button.text || ''));
  const scopeOf = button => (/全部/.test(String(button.text || '')) ? 'all' : (isRecent(button) ? 'recent' : 'unknown'));
  const candidates = list.filter(button => !isRecent(button));
  const byAction2 = candidates.find(button => button.action === '导出2');
  if (byAction2) return { ...byAction2, scope: 'all' };
  const byAll = candidates.find(button => scopeOf(button) === 'all');
  if (byAll) return { ...byAll, scope: 'all' };
  const bare = value => String(value || '').replace(/\s+/g, '');
  // 文字匹配忽略空白（真站点按钮可能是「导 出」或带图标文字），只要不是最近成绩就可用。
  const plain = candidates.filter(button => /^(导出|导出成绩|导出表格|下载|下载表格|导出全部|全部导出)$/.test(bare(button.text)));
  if (plain.length) return { ...plain[0], scope: scopeOf(plain[0]) };
  // 只有一个可点按钮时直接用它，scope 记为 unknown（不谎报全部）。
  const usable = candidates.filter(button => /导出/.test(bare(button.text) + bare(button.action)));
  if (usable.length) return { ...usable[0], scope: scopeOf(usable[0]) };
  return null;
}

// 导出「全部成绩查询.xlsx」：点学校自己的导出按钮（不自己拼地址、不复用固定附件 URL）。
async function readExportedTable(page, { confirmedAll = false } = {}) {
  if (!page || typeof page.waitForEvent !== 'function') return { ok: false, error: '当前浏览器不支持下载事件，无法走导出' };
  const buttons = await collectExportButtons(page);
  const picked = pickExportButton(buttons);
  if (!picked) {
    const seen = (buttons || []).map(button => (button.action ? button.action + '/' : '') + button.text).join('、');
    return { ok: false, error: '页面上没有可用的「全部成绩」导出按钮' + (seen ? '（发现：' + seen + '）' : '') };
  }

  // 只接受点击之后产生的下载：点击前先登记，旧下载一律取消。学校导出可能是直接下载、也可能是先弹一个页再下载。
  const records = [];
  const onDownload = download => { records.push({ download, at: Date.now() }); };
  if (typeof page.on === 'function') page.on('download', onDownload);
  const context = typeof page.context === 'function' ? page.context() : null;
  const popups = [];
  const onPage = popup => {
    popups.push(popup);
    try { popup.on('download', onDownload); } catch (_) {}
  };
  if (context && typeof context.on === 'function') context.on('page', onPage);
  // 等下载最长 15 秒：点完没反应就尽快回落到别的路，不让整次读取卡在页面上。
  const downloadPromise = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
  const responsePromise = page.waitForResponse(resp => {
    const type = String(resp.headers()['content-type'] || '').toLowerCase();
    return /getAttachmentFile|export|download/i.test(String(resp.url())) || /spreadsheetml|officedocument|xlsx|octet-stream/.test(type);
  }, { timeout: 15000 }).catch(() => null);
  const clickAt = Date.now();
  let liveAll = false;
  try {
    if (typeof page.evaluate === 'function') liveAll = termControlConfirmsAll(await getSnap(page));
  } catch (_) { liveAll = false; }
  let clicked = false;
  try { await page.click(picked.selector, { timeout: 10000 }); clicked = true; } catch (_) { clicked = false; }
  if (!clicked) {
    try { await page.click(picked.selector, { force: true, timeout: 8000 }); clicked = true; } catch (_) { clicked = false; }
  }
  if (!clicked) {
    if (typeof page.off === 'function') page.off('download', onDownload);
    if (context && typeof context.off === 'function') context.off('page', onPage);
    return { ok: false, error: '「导出」按钮点击失败，未触发下载' };
  }

  let buffer = null;
  const first = await downloadPromise;
  const fresh = records.filter(record => record.at >= clickAt).map(record => record.download);
  const download = fresh[0] || first;
  // 多次下载只取第一份，其余取消，避免重复文件覆盖。
  for (const record of records) {
    if (record.at < clickAt || record.download === download) continue;
    try { await record.download.cancel(); } catch (_) {}
  }
  if (download) {
    try {
      const stream = await download.createReadStream();
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      buffer = Buffer.concat(chunks);
    } catch (_) { buffer = null; }
    if (!buffer && typeof download.path === 'function') {
      try { buffer = fs.readFileSync(await download.path()); } catch (_) { buffer = null; }
    }
  }
  if (!buffer) {
    const response = await responsePromise;
    if (response && response.ok && response.ok()) {
      try { buffer = Buffer.from(await response.body()); } catch (_) { buffer = null; }
    }
  }
  if (typeof page.off === 'function') page.off('download', onDownload);
  if (context && typeof context.off === 'function') context.off('page', onPage);
  if (!buffer || !buffer.length) {
    const seen = records.length ? '（捕获到 ' + records.length + ' 个下载事件）' : '（未捕获下载事件）';
    return { ok: false, error: '导出文件未取到：点了「' + picked.text + '」但浏览器没有返回文件' + seen };
  }
  const parsed = parseExportedBuffer(buffer);
  if (!parsed.ok) return parsed;
  // 普通导出需点击前与取得文件后两次确认页面均在「全部」，避免等待点击/下载期间切回近期被误标为全部。
  let afterAll = false;
  try {
    if (typeof page.evaluate === 'function') afterAll = termControlConfirmsAll(await getSnap(page));
  } catch (_) { afterAll = false; }
  const scopeConfirmed = picked.scope === 'all' || (confirmedAll === true && liveAll && afterAll);
  parsed.termScope = scopeConfirmed ? 'all' : 'unknown';
  parsed.exportScope = picked.scope || (scopeConfirmed ? 'all' : '');
  parsed.buttonLabel = (picked.action ? picked.action + ' ' : '') + picked.text;
  return parsed;
}

// 学校导出有时不是真 xlsx，而是扩展名 .xls 的 HTML 表格（Excel 能打开）。这里统一还原成行数组。
function decodeMarkupCell(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '\"')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseMarkupTableRows(buffer) {
  if (!buffer || !buffer.length) return null;
  const labels = (buffer.length > 1 && buffer[0] === 0xff && buffer[1] === 0xfe) ? ['utf-16le', 'utf-8', 'gbk'] : ['utf-8', 'gbk'];
  let text = '';
  for (const label of labels) {
    try { text = new TextDecoder(label).decode(buffer); } catch (_) { continue; }
    if (/<table/i.test(text)) break;
  }
  if (!/<table/i.test(text)) return null;
  const body = text.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
  const rows = [];
  const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;
  while ((rowMatch = rowRe.exec(body))) {
    const cells = [];
    const cellRe = /<t([dh])[^>]*>([\s\S]*?)<\/t\1>/gi;
    let cellMatch;
    while ((cellMatch = cellRe.exec(rowMatch[1]))) cells.push(decodeMarkupCell(cellMatch[2]));
    if (cells.length) rows.push(cells);
  }
  return rows.length ? rows : null;
}

function parseExportedBuffer(buffer) {
  const candidates = [];
  let xlsxError = null;
  try {
    const workbook = readXlsx(buffer);
    for (const sheet of (workbook && workbook.sheets) || []) {
      if (sheet.rows && sheet.rows.length) candidates.push({ rows: sheet.rows, sheet: sheet.name, source: 'xlsx' });
    }
  } catch (error) { xlsxError = error; }
  if (!candidates.length) {
    const markup = parseMarkupTableRows(buffer);
    if (!markup) {
      return { ok: false, error: '导出文件不是可解析的 xlsx' + (xlsxError ? '：' + (xlsxError.message || '格式不支持') : '') };
    }
    candidates.push({ rows: markup, sheet: 'html', source: 'html' });
  }
  let picked = null;
  // 导出的表格前面常有标题行（例如「全部成绩查询」）或空行，表头不在第一行，向下扫最多 12 行。
  for (const candidate of candidates) {
    const rows = candidate.rows;
    if (rows.length < 2) continue;
    const limit = Math.min(rows.length - 1, 12);
    for (let index = 0; index < limit; index++) {
      const mapped = mapHeaders(rows[index]);
      if (!mapped.map) continue;
      picked = { rows, map: mapped.map, headerIndex: index, sheet: candidate.sheet, source: candidate.source };
      break;
    }
    if (picked) break;
  }
  if (!picked) return { ok: false, error: '导出表格里找不到成绩表头（学年学期/课程名/学分/成绩）' };
  const parsed = parseTableRows({ rows: picked.rows.slice(picked.headerIndex + 1) }, picked.map);
  if (parsed.error) return { ok: false, error: parsed.error };
  return { ok: true, attempts: parsed.attempts, source: picked.source, sheet: picked.sheet, pageIdentity: 'unknown', termScope: 'all' };
}


// 在「用户已过统一认证」的那个浏览器页面里发请求：继承同一会话，不复制 cookie、不复用固定附件地址。
// 用户已确认的接口是 POST /jwapp/sys/cjcx/modules/cjcx/xscjcx.do；参数写法未知，按常见几种逐个试。
const GRADE_API_CANDIDATES = [
  { url: '/jwapp/sys/cjcx/modules/cjcx/xscjcx.do', method: 'POST', body: 'xnm=&xqm=' },
  { url: '/jwapp/sys/cjcx/modules/cjcx/xscjcx.do', method: 'POST', body: 'xnm=-1&xqm=-1' },
  { url: '/jwapp/sys/cjcx/modules/cjcx/xscjcx.do', method: 'POST', body: 'xnm=all&xqm=all' },
  { url: '/jwapp/sys/cjcx/modules/cjcx/xscjcx.do', method: 'POST', body: 'xnm=&xqm=&pageNumber=1&pageSize=2000' },
  { url: '/jwapp/sys/cjcx/modules/cjcx/xscjcx.do?xnm=&xqm=', method: 'GET' },
  { url: '/jwapp/sys/cjcx/modules/cjcx/getList.do', method: 'POST', body: 'xnm=&xqm=' },
];

function toTerm(xnm, xqm) {
  const year = String(xnm || '').trim();
  const term = String(xqm || '').trim();
  if (!/^\d{4}$/.test(year)) return '';
  const code = term === '3' ? '3' : term === '2' ? '2' : term === '1' ? '1' : '1';
  return (year + '-' + (Number(year) + 1) + '-' + code);
}

function pickField(row, keys) {
  for (const key of keys) {
    for (const name of Object.keys(row)) {
      const value = row[name];
      if (name.toLowerCase() === key.toLowerCase() &&
          (typeof value === 'string' || Number.isFinite(value)) && String(value).trim() !== '') return String(value).trim();
    }
  }
  return '';
}

function mapApiRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const courseName = normText(pickField(row, ['KCMC', 'kcmc', '课程名称', '课程名']));
  const year = pickField(row, ['XNM', 'xnm', '学年']);
  const semester = pickField(row, ['XQM', 'xqm', '学期']);
  if (!courseName || !/^\d{4}$/.test(year) || !/^[123]$/.test(semester)) return null;
  const creditText = pickField(row, ['XF', 'xf', '学分']);
  const credits = parseCredits(creditText);
  if (credits === null) return null;
  const score = pickField(row, ['CJ', 'cj', '成绩', 'ZCJ', '总成绩']);
  return {
    term: toTerm(year, semester),
    courseName,
    courseCode: pickField(row, ['KCH', 'kch', '课程号']),
    credits,
    category: normText(pickField(row, ['KCLB_DISPLAY', '课程类别', 'KCLB', 'KCXZ_DISPLAY', 'KCXZ', 'kcxz', '课程性质'])),
    group: normText(pickField(row, ['课程群', '课程组', 'KCQ_DISPLAY'])),
    passed: parsePassed(pickField(row, ['SFJG', 'sfjg', '是否及格']), score),
    score,
  };
}

function scoreRows(value) {
  if (!Array.isArray(value) || !value.length) return -1;
  const sample = value.find(item => item && typeof item === 'object' && !Array.isArray(item));
  if (!sample) return -1;
  const keys = Object.keys(sample).map(key => key.toLowerCase());
  let score = 0;
  if (keys.some(key => ['kcmc', '课程名称', '课程名'].includes(key))) score += 5;
  if (keys.some(key => ['xf', '学分'].includes(key))) score += 3;
  if (keys.some(key => ['cj', 'zcj', '成绩'].includes(key))) score += 3;
  if (keys.some(key => ['xnm', 'xqm', '学年'].includes(key))) score += 2;
  return score >= 6 ? score : -1;
}

// 保留成绩数组所属的各层对象，核对与该数组一起返回的分页元数据。
function extractGradePage(payload) {
  let best = null;
  function walk(value, path, parents) {
    if (!value || typeof value !== 'object' || path.length > 6) return;
    if (Array.isArray(value)) {
      const score = scoreRows(value);
      if (score > 0 && (!best || score > best.score)) {
        best = { score, rows: value, path: JSON.stringify(path), parents };
      }
      return;
    }
    for (const [key, child] of Object.entries(value)) walk(child, [...path, key], [...parents, value]);
  }
  walk(payload, [], []);
  return best;
}

function extractGradeRows(payload) {
  return extractGradePage(payload)?.rows || null;
}

const MAX_API_PAGES = 100;
const API_PAGE_SIZE = 100;
const API_TIMEOUT_MS = 8000;

function parseGradeApiPage(response, pageNumber) {
  if (!response || !Number.isInteger(response.status) || response.status < 200 || response.status >= 300) {
    throw new Error('请求未成功');
  }
  let payload;
  try { payload = JSON.parse(response.text); } catch { throw new Error('JSON 解析失败'); }
  const found = extractGradePage(payload);
  if (!found) throw new Error('未找到成绩数组');
  const { rows, path, parents } = found;
  const metadata = parents.flatMap(node => [node, node.extParams]).filter(Boolean);
  const totals = metadata.flatMap(meta => [meta.total, meta.totalCount, meta.totalRows, meta.totalSize])
    .filter(value => value !== undefined);
  const validCount = value => (typeof value === 'number' || typeof value === 'string') &&
    /^\d+$/.test(String(value).trim()) && Number.isSafeInteger(Number(value));
  const total = Number(totals[0]);
  if (!totals.length || totals.some(value => !validCount(value) || Number(value) !== total) ||
      total < rows.length || total > MAX_API_PAGES * API_PAGE_SIZE) throw new Error('无法核对成绩总数');
  if (metadata.some(meta => meta.ok === false || meta.success === false || meta.error || meta.truncated === true ||
      (meta.pageNumber !== undefined && (!validCount(meta.pageNumber) || Number(meta.pageNumber) !== pageNumber)))) {
    throw new Error('成绩分页状态异常');
  }
  const pageCounts = metadata.map(meta => meta.totalPages).filter(value => value !== undefined);
  const totalPages = pageCounts.length ? Number(pageCounts[0]) : null;
  if (pageCounts.some(value => !validCount(value) || Number(value) !== totalPages) ||
      (totalPages !== null && (totalPages < pageNumber || totalPages > MAX_API_PAGES))) {
    throw new Error('成绩总页数异常');
  }
  const attempts = rows.map(mapApiRow);
  if (attempts.some(row => !row)) throw new Error('存在无法解析的成绩行');
  const hasMore = totalPages > pageNumber || metadata.some(meta => meta.hasMore === true || meta.complete === false);
  const last = totalPages === pageNumber || metadata.some(meta => meta.hasMore === false || meta.complete === true);
  if (hasMore && last) throw new Error('成绩末页标记不一致');
  return { rows, path, total, attempts, hasMore, last };
}

async function readGradesViaApi(page, { confirmedAll = false } = {}) {
  if (!page || typeof page.evaluate !== 'function') return { ok: false, error: '当前浏览器不可用' };
  const deadline = Date.now() + API_TIMEOUT_MS;
  const tried = [];
  async function request(candidate, pageNumber, paged = false) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('成绩接口超时');
    const target = { ...candidate };
    if (paged) {
      const params = new URLSearchParams(target.body || target.url.split('?')[1] || '');
      params.set('pageNumber', String(pageNumber));
      params.set('pageSize', String(API_PAGE_SIZE));
      if (target.method === 'POST') target.body = params.toString();
      else target.url = target.url.split('?')[0] + '?' + params;
    }
    const response = await page.evaluate(async ({ url, method, body, remaining }) => {
      const result = await fetch(url, {
        method, credentials: 'include', mode: 'same-origin', redirect: 'error',
        signal: AbortSignal.timeout(remaining),
        headers: method === 'POST'
          ? { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }
          : { Accept: 'application/json' },
        body: method === 'POST' ? body : undefined,
      });
      return { status: result.status, text: await result.text() };
    }, { ...target, remaining });
    return parseGradeApiPage(response, pageNumber);
  }

  for (const candidate of GRADE_API_CANDIDATES) {
    if (Date.now() >= deadline) break;
    try {
      const initial = await request(candidate, 1);
      let attempts = initial.attempts;
      if (attempts.length < initial.total) {
        if (initial.last) throw new Error('成绩总数与末页标记不符');
        // 从显式首页重新开始，避免混用服务器默认页长和请求页长。
        attempts = [];
        const seen = new Set();
        let firstSize = 0;
        for (let number = 1; number <= MAX_API_PAGES && attempts.length < initial.total; number++) {
          const batch = await request(candidate, number, true);
          const size = batch.rows.length;
          if (number === 1) firstSize = size;
          const count = attempts.length + size;
          const signature = JSON.stringify(batch.rows.map(row => JSON.stringify(row, Object.keys(row).sort())).sort());
          if (batch.path !== initial.path || batch.total !== initial.total || !size || count > batch.total ||
              size > firstSize || (count < batch.total && (size !== firstSize || batch.last)) ||
              (count === batch.total && batch.hasMore) || seen.has(signature)) throw new Error('成绩分页不完整或重复');
          seen.add(signature);
          for (const attempt of batch.attempts) attempts.push(attempt);
        }
      } else if (initial.hasMore) {
        throw new Error('成绩总数与续页标记不符');
      }
      if (attempts.length !== initial.total) throw new Error('未读完所有成绩分页');
      const terms = new Set(attempts.map(row => row.term));
      return { ok: true, attempts, source: 'api', api: candidate.url, pageIdentity: 'unknown', termScope: confirmedAll ? 'all' : 'unknown' };
    } catch (error) {
      tried.push(candidate.url + ' -> ' + String(error.message || error).slice(0, 60));
    }
  }
  return { ok: false, error: '教务接口未返回可识别的成绩表' + (tried.length ? '（' + tried.join('；').slice(0, 200) + '）' : '') };
}

// 页面上是否有「导出」按钮：只是快速探测，用于决定要不要走导出兜底。
async function hasExportButton(page) {
  try {
    return await page.evaluate(() => {
      const clean = value => String(value || '').replace(/\s+/g, '').trim();
      // 与 pickExportButton 同口径：有导出按钮且不是「最近」才走导出，避免白跑一次并刷出无关错误。
      return [...document.querySelectorAll('button, a, [role="button"], input[type="button"], [data-action]')]
        .filter(el => el.getClientRects().length)
        .some(el => {
          const text = clean(el.innerText || el.value || '');
          return /导出/.test(text) && !/最近|近两/.test(text);
        });
    });
  } catch (_) { return false; }
}

// 优先读页面表格；只读不全且页面确实有「导出」时才走导出文件，避免无谓等待。
async function readGradeHistory(page, studentCode) {
  // 先做地址白名单：非指定 https 成绩页一律走原表格校验，绝不读取页面内容。
  let allowed = false;
  try {
    const url = new URL(String(page && page.url ? page.url() : ''));
    allowed = url.protocol === 'https:' && url.hostname === 'jw.jnu.edu.cn' && GRADE_PATH_RE.test(url.pathname);
  } catch (_) { allowed = false; }
  if (!allowed) return readGradeHistoryTable(page, studentCode);

  // 顺序：表格 → 导出 → 接口。表格这条路自己会切「全部」并翻页，先做它才不会卡在「最近两学期」。
  // 1) 首选：直接读页面表格（允许点「全部」）。成功即返回，不再碰导出和接口。
  const timings = {};
  const startedAt = Date.now();
  const mark = (name, from) => { timings[name + 'Ms'] = Date.now() - from; };
  let stageAt = Date.now();
  const table = await readGradeHistoryTable(page, studentCode, { allowTermSwitch: true });
  mark('table', stageAt);
  if (table.code === 'GRADE_REFRESH_UNCONFIRMED') return { ...table, timings };
  if (table.ok && table.attempts && table.attempts.length) {
    timings.totalMs = Date.now() - startedAt;
    return { ...table, timings };
  }
  // 2) 表格读不全时才导出；此时页面已被切到「全部」，导出的范围才正确。下载最长等 15 秒。
  let exportError = '';
  if (await hasExportButton(page)) {
    stageAt = Date.now();
    const exported = await readExportedTable(page, { confirmedAll: table?.termScope === 'all' || table?.exportAllConfirmed === true }).catch(error => ({ ok: false, error: String((error && error.message) || error) }));
    mark('export', stageAt);
    if (exported.ok && exported.attempts && exported.attempts.length) {
      timings.totalMs = Date.now() - startedAt;
      return { ...exported, timings };
    }
    exportError = exported.error || (exported.ok ? '导出的文件里没有成绩行' : '');
  }
  // 3) 最后才试接口，最多等 8 秒，避免整次读取被一次挂住的请求拖死。
  stageAt = Date.now();
  let timer;
  const api = await Promise.race([
    readGradesViaApi(page, { confirmedAll: table?.termScope === 'all' }).catch(error => ({ ok: false, error: String((error && error.message) || error) })),
    new Promise(resolve => { timer = setTimeout(() => resolve({ ok: false, error: '成绩接口 8 秒内无响应，已跳过' }), API_TIMEOUT_MS); }),
  ]).finally(() => clearTimeout(timer));
  mark('api', stageAt);
  if (api.ok && api.attempts && api.attempts.length) {
    timings.totalMs = Date.now() - startedAt;
    return { ...api, timings };
  }
  const notes = [exportError ? '导出也未成功：' + exportError : '', api.error ? '接口也未成功：' + api.error : ''].filter(Boolean);
  timings.totalMs = Date.now() - startedAt;
  if (notes.length) {
    return { ...table, error: table.error + '；' + notes.join('；'), apiError: api.error, exportError, timings };
  }
  return { ...table, apiError: api.error, ...(exportError ? { exportError } : {}), timings };
}

// 存档合并决策：只有「全部学期」才允许整份覆盖；部分学期不得覆盖已有完整存档。
// 返回值只描述该不该写、写什么范围，不碰文件。
function planGradesArchive({ saved = null, incoming = null } = {}) {
  const scope = ['all', 'recent', 'current'].includes(incoming?.termScope) ? incoming.termScope : '';
  const attempts = Array.isArray(incoming?.attempts) ? incoming.attempts : [];
  if (!attempts.length) return { write: false, reason: 'empty', termScope: scope || 'unknown' };
  const savedComplete = Boolean(saved && Array.isArray(saved.attempts) && saved.attempts.length && saved.termScope === 'all');
  if (scope !== 'all' && savedComplete) {
    return {
      write: false, reason: 'partial', termScope: scope || 'unknown', keepSavedAt: saved.savedAt || null,
      note: '本次只读到' + (scope === 'current' ? '当前学期' : scope === 'recent' ? '近期学期' : '范围未确认的成绩') + '，已保留上一次完整存档；需要完整成绩请切到「全部」后再读取',
    };
  }
  return { write: true, reason: 'complete', termScope: scope || 'unknown' };
}

module.exports = { planGradesArchive, readGradeHistory, readGradeHistoryTable, readExportedTable, parseExportedBuffer, collectExportButtons, pickExportButton, readGradesViaApi, extractGradeRows, mapApiRow, toTerm, mapHeaders, parseTableRows };
