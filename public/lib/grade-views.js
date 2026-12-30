/*
 * 成绩五视图（#1904 / #1905 定稿）：
 *   已通过学分表、历次成绩（默认）、学生最好成绩表（按历次成绩推算）、学期 × 课程群已修学分、培养方案
 * 浏览器全局：window.GradeViews；Node：require('./lib/grade-views.js')
 * 口径来源：任务 114《REPORT-114》《XLSX-114》——已通过按课程去重、首次通过学期计一次、补考/重修去重、
 * 绩点规则校验、未通过只标四格（#FFC7CE/#9C0006）、有方案关联/无方案明确缺项。
 * 学分计划视图按 #1904 延至「未来规划」再做，本模块不含总览或学分计划入口。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GradeViews = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MISSING_TEXT = '缺项（未关联培养方案）';
  const UNLABELED_GROUP = '未标注课程群';
  const UNLABELED_CATEGORY = '未标注类别';
  const STANDARD_CATEGORIES = ['通识教育必修课', '通识教育选修课', '基础必修课', '基础选修课', '专业必修课', '专业选修课'];

  const VIEW_DEFS = Object.freeze([
    { key: 'passed', label: '已通过学分表' },
    { key: 'detail', label: '历次成绩' },
    { key: 'best', label: '学生最好成绩表' },
    { key: 'matrix', label: '学期 × 课程群已修学分' },
    { key: 'program', label: '培养方案' },
  ]);

  function text(value) {
    return value === null || value === undefined ? '' : String(value).replace(/\s+/g, ' ').trim();
  }

  function round2(value) {
    return Math.round((Number(value) || 0) * 100) / 100;
  }

  function displayNum(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function normalizeTerm(value) {
    const raw = typeof value === 'string' ? value.trim() : (typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
    if (!raw || raw === '未识别学期') return '';
    const cn = /^(\d{4})年?\s*-\s*(\d{4})\s*(?:学年|年)\s*第?\s*(一|二|三|[0-9]+)\s*学期$/.exec(raw);
    if (cn) {
      const map = { 一: '1', 二: '2', 三: '3' };
      return cn[1] + '-' + cn[2] + '-' + (map[cn[3]] || String(Number(cn[3])));
    }
    const code = /^(\d{4}-\d{4})-0*([1-9]\d*)$/.exec(raw);
    return code ? code[1] + '-' + code[2] : raw;
  }

  function termSortKey(value) {
    const norm = normalizeTerm(value);
    const m = /^(\d{4})-(\d{4})-(\d+)$/.exec(norm);
    if (m) return { known: true, num: Number(m[1]) * 10000 + Number(m[3]), label: norm };
    return { known: false, num: Number.MAX_SAFE_INTEGER, label: norm || '未标注学期' };
  }

  function compareTerms(a, b) {
    const ka = termSortKey(a), kb = termSortKey(b);
    if (ka.known !== kb.known) return ka.known ? -1 : 1;
    if (ka.known && ka.num !== kb.num) return ka.num - kb.num;
    return ka.label.localeCompare(kb.label, 'zh-CN');
  }

  function courseKeyOf(item) {
    const code = text(item && item.courseCode);
    return code ? 'code:' + code : 'name:' + text(item && item.courseName);
  }

  function numericScoreOf(item) {
    if (!item) return null;
    if (typeof item.score === 'number' && Number.isFinite(item.score)) return item.score;
    if (typeof item.score === 'string' && item.score.trim() !== '' && /^-?\d+(?:\.\d+)?$/.test(item.score.trim())) {
      return Number(item.score.trim());
    }
    return null;
  }

  // 114 规则：绩点 = max(0, 成绩/10 − 5)，成绩 <60 记 0（60→1.0，81→3.1）；有数值成绩时先用规则校验派生绩点。
  function gpaInfoOf(item) {
    const score = numericScoreOf(item);
    const rawGpa = displayNum(item && item.gpa);
    if (score !== null) {
      const value = score < 60 ? 0 : round2(score / 10 - 5);
      return { value, source: 'rule', rawGpa, corrected: rawGpa !== null && Math.abs(rawGpa - value) >= 0.05 };
    }
    if (rawGpa !== null) return { value: round2(rawGpa), source: 'field', rawGpa, corrected: false };
    return { value: null, source: 'missing', rawGpa: null, corrected: false };
  }

  function passStateOf(item) {
    if (item?.passed === null) return null;
    if (item && typeof item.passed === 'boolean') return item.passed;
    const score = numericScoreOf(item);
    if (score !== null) return score >= 60;
    const g = displayNum(item && item.gpa);
    if (g !== null) return g > 0.9;
    return null;
  }

  function passTextOf(item) {
    const state = passStateOf(item);
    return state === null ? '待核对' : (state ? '通过' : '未通过');
  }

  function retakeLabelOf(item) {
    return text(item && item.retake) || '正常';
  }

  function creditsOf(item) {
    const n = displayNum(item && item.credits);
    return n !== null && n > 0 ? n : 0;
  }

  function categoryOf(item) { return text(item && item.category); }
  function groupOf(item) { return text(item && item.group); }
  function termLabelOf(item) { return normalizeTerm(item && item.term) || text(item && item.term) || '未标注学期'; }

  function requirementMatch(item, req) {
    const match = (req && req.match) || {};
    const cats = Array.isArray(match.category) ? match.category.map(text).filter(Boolean) : [];
    const groups = Array.isArray(match.group) ? match.group.map(text).filter(Boolean) : [];
    const codes = Array.isArray(match.courseCode) ? match.courseCode.map(text).filter(Boolean) : [];
    if (!cats.length && !groups.length && !codes.length) return false;
    if (cats.length && !cats.includes(categoryOf(item))) return false;
    if (groups.length && !groups.includes(groupOf(item))) return false;
    if (codes.length && !codes.includes(text(item && item.courseCode))) return false;
    return true;
  }

  function isRealPlanCourse(node) {
    if (!node || typeof node !== 'object') return false;
    const name = text(node.courseName || node.name);
    const note = text(node.note || node.remark || node.说明);
    return Boolean(name) && !/补足/.test(name) && !/补足/.test(note);
  }

  function summarizeRequirementNode(req, passedRows) {
    const subs = Array.isArray(req.subRequirements) ? req.subRequirements : [];
    const required = displayNum(req.minCredits);
    if (!subs.length) {
      const matched = passedRows.filter(row => requirementMatch(row.attempt, req));
      const earned = round2(matched.reduce((sum, row) => sum + creditsOf(row.attempt), 0));
      return {
        id: text(req.id), name: text(req.name) || '未命名要求', dimension: text(req.dimension) || 'category',
        required, earned, remaining: required === null ? null : round2(Math.max(0, required - earned)),
        sufficient: required === null ? null : earned >= required, courses: matched.length, children: [],
      };
    }
    const seen = new Set();
    const matchedKeys = [];
    const childNodes = [];
    for (const sub of subs) {
      const node = summarizeRequirementNode(sub, passedRows);
      for (const row of passedRows.filter(r => requirementMatch(r.attempt, sub))) {
        if (!seen.has(row.key)) { seen.add(row.key); matchedKeys.push(row.key); }
      }
      childNodes.push({ ...node });
    }
    for (const row of passedRows) {
      if (!seen.has(row.key) && requirementMatch(row.attempt, req)) {
        seen.add(row.key);
        matchedKeys.push(row.key);
      }
    }
    const byKey = new Map(passedRows.map(row => [row.key, row]));
    const earned = round2(matchedKeys.reduce((sum, key) => sum + creditsOf(byKey.get(key).attempt), 0));
    return {
      id: text(req.id), name: text(req.name) || '未命名要求', dimension: text(req.dimension) || 'category',
      required, earned, remaining: required === null ? null : round2(Math.max(0, required - earned)),
      sufficient: required === null ? null : earned >= required, courses: matchedKeys.length, children: childNodes,
    };
  }

  function flattenRequirementNodes(requirements, passedRows) {
    const out = [];
    for (const req of requirements || []) {
      const node = summarizeRequirementNode(req, passedRows);
      out.push({ ...node, isSub: false });
      for (const child of node.children || []) out.push({ ...child, isSub: true });
    }
    return out;
  }

  function findSourceRequirement(requirements, id) {
    for (const req of requirements || []) {
      if (text(req.id) === id) return req;
      for (const sub of req.subRequirements || []) {
        if (text(sub.id) === id) return sub;
      }
    }
    return null;
  }

  function moduleGroupNames(program, id) {
    const src = findSourceRequirement(program && program.requirements, id);
    const groups = src && src.match && Array.isArray(src.match.group) ? src.match.group.map(text).filter(Boolean) : [];
    return groups;
  }

  // 学期 × 课程群已修学分：只统计已获得学分，每门通过课在首次通过学期计一次，群缺失单列「未标注课程群」。
  function buildMatrix(passedRowsInput) {
    const passedRows = Array.isArray(passedRowsInput) ? passedRowsInput : [];
    const weights = new Map();
    const termMap = new Map();
    for (const row of passedRows) {
      const g = groupOf(row.attempt) || UNLABELED_GROUP;
      const credits = creditsOf(row.attempt);
      weights.set(g, round2((weights.get(g) || 0) + credits));
      const term = termLabelOf(row.attempt);
      if (!termMap.has(term)) termMap.set(term, new Map());
      const cells = termMap.get(term);
      cells.set(g, round2((cells.get(g) || 0) + credits));
    }
    const columns = [...weights.keys()].sort((a, b) => {
      if (a === UNLABELED_GROUP) return 1;
      if (b === UNLABELED_GROUP) return -1;
      return (weights.get(b) - weights.get(a)) || a.localeCompare(b, 'zh-CN');
    });
    const terms = [...termMap.keys()].sort(compareTerms);
    const rows = terms.map(term => {
      const cellsMap = termMap.get(term);
      const cells = columns.map(col => cellsMap.get(col) || 0);
      return { term, cells, total: round2(cells.reduce((s, v) => s + v, 0)) };
    });
    const columnTotals = columns.map((_, idx) => round2(rows.reduce((sum, row) => sum + row.cells[idx], 0)));
    const grandTotal = round2(columnTotals.reduce((s, v) => s + v, 0));
    return { columns, rows, columnTotals, grandTotal };
  }

  function buildViewModel(options = {}) {
    const records = Array.isArray(options.attempts) ? options.attempts : [];
    const rawAttempts = records.filter(a => a && typeof a === 'object').map(item => {
      // 旧存档会把仅有的绩点再抄进成绩列。
      const gpa = displayNum(item.gpa);
      if (gpa !== null && gpa > 0 && gpa <= 5 && displayNum(item.score) === gpa && item.passed === true) {
        return { ...item, score: '' };
      }
      return item;
    });
    const program = options.program && typeof options.program === 'object' ? options.program : null;
    const hasProgram = Boolean(program && Array.isArray(program.requirements) && program.requirements.length > 0);
    const totalRequired = hasProgram && displayNum(program.totalCredits) !== null ? displayNum(program.totalCredits) : null;

    const byCourse = new Map();
    rawAttempts.forEach((item, index) => {
      const key = courseKeyOf(item);
      if (!byCourse.has(key)) byCourse.set(key, []);
      byCourse.get(key).push({ item, index });
    });

    const passedRows = [];
    const bestRows = [];
    const retakeList = [];
    for (const [key, list] of byCourse.entries()) {
      const passedItems = list.filter(({ item }) => passStateOf(item) === true);
      const status = passedItems.length ? '已通过' : (list.every(({ item }) => passStateOf(item) === false) ? '待重修' : '待核对');
      const bestItem = list.slice().sort((a, b) => {
        const pa = passStateOf(a.item) === true ? 1 : 0, pb = passStateOf(b.item) === true ? 1 : 0;
        if (pa !== pb) return pb - pa;
        const ga = gpaInfoOf(a.item).value, gb = gpaInfoOf(b.item).value;
        const na = ga === null ? -1 : ga, nb = gb === null ? -1 : gb;
        if (na !== nb) return nb - na;
        const sa = numericScoreOf(a.item) ?? -1, sb = numericScoreOf(b.item) ?? -1;
        if (sa !== sb) return sb - sa;
        return a.index - b.index;
      })[0].item;
      const base = {
        key,
        name: text(bestItem.courseName) || '未命名课程',
        courseCode: text(bestItem.courseCode),
        credits: creditsOf(bestItem) || round2(Math.max(...list.map(({ item }) => creditsOf(item)), 0)),
        status,
        attemptCount: list.length,
      };
      bestRows.push({ ...base, attempt: bestItem, gpaInfo: gpaInfoOf(bestItem) });
      if (passedItems.length) {
        // 首次通过学期计一次：按时间升序取最早一次通过的尝试
        const firstPass = passedItems.slice().sort((a, b) => compareTerms(a.item.term, b.item.term) || a.index - b.index)[0].item;
        passedRows.push({
          ...base,
          attempt: firstPass,
          term: termLabelOf(firstPass),
          credits: creditsOf(firstPass) || base.credits,
          group: groupOf(firstPass),
          category: categoryOf(firstPass),
          gpaInfo: gpaInfoOf(firstPass),
        });
      } else if (status === '待重修') {
        retakeList.push(base);
      }
    }
    passedRows.sort((a, b) => compareTerms(a.term, b.term) || a.name.localeCompare(b.name, 'zh-CN'));
    bestRows.sort((a, b) => compareTerms(a.attempt.term, b.attempt.term) || a.name.localeCompare(b.name, 'zh-CN'));
    retakeList.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

    const passedCredits = round2(passedRows.reduce((sum, row) => sum + row.credits, 0));

    const termGroups = new Map();
    for (const row of passedRows) {
      if (!termGroups.has(row.term)) termGroups.set(row.term, { term: row.term, courses: 0, credits: 0 });
      const entry = termGroups.get(row.term);
      entry.courses += 1;
      entry.credits = round2(entry.credits + row.credits);
    }
    const byTermPassed = [...termGroups.values()].sort((a, b) => compareTerms(a.term, b.term));

    const catGroups = new Map();
    for (const row of passedRows) {
      const c = row.category || UNLABELED_CATEGORY;
      if (!catGroups.has(c)) catGroups.set(c, { name: c, courses: 0, credits: 0 });
      const entry = catGroups.get(c);
      entry.courses += 1;
      entry.credits = round2(entry.credits + row.credits);
    }
    const byCategoryPassed = [...catGroups.values()].sort((a, b) => {
      const ia = STANDARD_CATEGORIES.indexOf(a.name), ib = STANDARD_CATEGORIES.indexOf(b.name);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      return b.credits - a.credits || a.name.localeCompare(b.name, 'zh-CN');
    });

    // 培养方案视图：类别/模块要求、知识群要求、方案课程派生状态
    let categoryModules = [];
    let groupModules = [];
    let planCourses = null;
    if (hasProgram) {
      const flat = flattenRequirementNodes(program.requirements, passedRows);
      for (const node of flat) {
        if (moduleGroupNames(program, node.id).length) groupModules.push(node);
        else categoryModules.push(node);
      }
      if (Array.isArray(program.courses) && program.courses.some(isRealPlanCourse)) {
        planCourses = [];
        const seenPlan = new Set();
        for (const pc of program.courses) {
          if (!isRealPlanCourse(pc)) continue;
          const name = text(pc.courseName || pc.name);
          if (seenPlan.has(name)) continue;
          seenPlan.add(name);
          const code = text(pc.courseCode);
          const related = rawAttempts.filter(a =>
            (code && text(a.courseCode) === code) || text(a.courseName) === name);
          let status = '待修';
          if (related.length) {
            const anyPass = related.some(a => passStateOf(a) === true);
            const allFalse = related.every(a => passStateOf(a) === false);
            status = anyPass ? '已通过' : (allFalse ? '待重修' : '待核对');
          }
          planCourses.push({
            name,
            courseCode: code,
            credits: displayNum(pc.credits) !== null ? displayNum(pc.credits) : 0,
            term: text(pc.term) || '',
            category: text(pc.category),
            group: text(pc.group),
            status,
          });
        }
      }
    }

    return {
      attempts: rawAttempts,
      program,
      hasProgram,
      passedRows,
      bestRows,
      retakeList,
      passedCredits,
      byTermPassed,
      byCategoryPassed,
      matrix: buildMatrix(passedRows),
      programInfo: {
        programId: program ? text(program.programId) : '',
        totalRequired,
        earnedCredits: passedCredits,
        graduationGap: totalRequired === null ? null : round2(Math.max(0, totalRequired - passedCredits)),
        categoryModules,
        groupModules,
        planCourses,
      },
    };
  }

  // ---------- DOM 渲染（严格 CSP：仅 textContent / className / createElement，无 innerHTML、无内联样式） ----------
  function el(doc, tag, opts = {}, children = []) {
    const node = doc.createElement(tag);
    if (opts.className) node.className = opts.className;
    if (opts.text !== undefined && opts.text !== null) node.textContent = String(opts.text);
    if (opts.id) node.id = opts.id;
    if (opts.attrs) {
      for (const [k, v] of Object.entries(opts.attrs)) {
        if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(typeof child === 'string' ? doc.createTextNode(child) : child);
    }
    return node;
  }

  function formatCredits(value) {
    if (value === null || value === undefined) return MISSING_TEXT;
    return Number.isInteger(value) ? String(value) : String(round2(value));
  }

  function formatScore(value) {
    return value === undefined || value === null || value === '' ? '—' : String(value);
  }

  function gpaTextOf(gpaInfo) {
    if (!gpaInfo || gpaInfo.value === null) return '—';
    return Number.isInteger(gpaInfo.value) ? String(gpaInfo.value) : String(gpaInfo.value.toFixed(2)).replace(/0$/, '');
  }

  function makeTable(doc, heads, rows, options = {}) {
    const wrap = el(doc, 'div', { className: 'gv-table-wrap' });
    const tableAttrs = { className: 'data-table gv-table' };
    if (options.id) tableAttrs.id = options.id;
    if (options.attrs) Object.assign(tableAttrs.attrs || (tableAttrs.attrs = {}), options.attrs);
    const table = el(doc, 'table', tableAttrs);
    table.appendChild(el(doc, 'thead', {}, [
      el(doc, 'tr', {}, heads.map(h => el(doc, 'th', { text: h.label || h, attrs: { scope: 'col' } }))),
    ]));
    const tbody = el(doc, 'tbody');
    if (!rows.length) {
      tbody.appendChild(el(doc, 'tr', { className: 'gv-empty-row' }, [
        el(doc, 'td', { text: options.emptyText || '暂无记录', attrs: { colspan: String(heads.length) } }),
      ]));
    } else {
      for (const row of rows) tbody.appendChild(row);
    }
    table.appendChild(tbody);
    if (options.foot) table.appendChild(options.foot);
    wrap.appendChild(table);
    return wrap;
  }

  function statChips(doc, items) {
    return el(doc, 'div', { className: 'gv-summary' }, items.map(item =>
      el(doc, 'div', { className: 'gv-stat' + (item.missing ? ' is-missing' : ''), attrs: item.attrs || {} }, [
        el(doc, 'span', { className: 'gv-stat-label', text: item.label }),
        el(doc, 'b', { className: 'gv-stat-value', text: item.value }),
      ])));
  }

  function missingBanner(doc, textContent) {
    return el(doc, 'div', { className: 'grade-view-missing gv-missing', attrs: { role: 'note', 'data-missing-program': 'true' } }, [
      el(doc, 'b', { text: '培养方案缺项：' }),
      el(doc, 'span', { text: textContent }),
    ]);
  }

  function failAwareTd(doc, value, mark) {
    return el(doc, 'td', { className: mark ? 'gv-fail-cell' : '', text: value === null || value === undefined || value === '' ? '—' : String(value) });
  }

  function requirementTable(doc, nodes, id, emptyText) {
    const rows = (nodes || []).map(node => el(doc, 'tr', { className: node.isSub ? 'gv-sub-req' : '' }, [
      el(doc, 'td', { text: (node.isSub ? '↳ ' : '') + node.name }),
      el(doc, 'td', { text: node.required === null ? '缺项' : formatCredits(node.required) }),
      el(doc, 'td', { text: formatCredits(node.earned) }),
      el(doc, 'td', { text: node.remaining === null ? '缺项' : formatCredits(node.remaining) }),
      el(doc, 'td', {
        text: node.sufficient === null ? '待核对' : (node.sufficient ? '已达标' : '缺 ' + formatCredits(node.remaining) + ' 学分'),
        className: node.sufficient ? 'gv-ok-text' : 'gv-warn-text',
      }),
    ]));
    return makeTable(doc, ['要求项', '要求学分', '已通过学分', '缺口学分', '状态'], rows, { id, emptyText });
  }

  function renderPassed(doc, model) {
    const frag = doc.createDocumentFragment();
    frag.appendChild(statChips(doc, [
      { label: '已通过课程（去重）', value: model.passedRows.length + ' 门' },
      { label: '已通过学分（去重）', value: formatCredits(model.passedCredits) + ' 学分' },
      { label: '原始修读记录', value: model.attempts.length + ' 条' },
    ]));
    const heads = ['课程名', '学分', '通过学期', '课程号', '课程类别', '课程群', '成绩', '绩点', '修读标记'];
    const rows = model.passedRows.map(row => el(doc, 'tr', {}, [
      el(doc, 'td', { text: row.name }),
      el(doc, 'td', { text: formatCredits(row.credits) }),
      el(doc, 'td', { text: row.term }),
      el(doc, 'td', { text: text(row.attempt.courseCode) || '—' }),
      el(doc, 'td', { text: row.category || '—', attrs: row.category ? { title: row.category } : {} }),
      el(doc, 'td', { text: row.group || '—', attrs: row.group ? { title: row.group } : {} }),
      el(doc, 'td', { text: formatScore(row.attempt.score) }),
      el(doc, 'td', {
        text: gpaTextOf(row.gpaInfo),
        attrs: row.gpaInfo.corrected ? { title: '原派生绩点 ' + row.gpaInfo.rawGpa + ' 与规则重算不符，已按规则修正', 'data-gpa-corrected': 'true' } : {},
      }),
      el(doc, 'td', { text: retakeLabelOf(row.attempt) }),
    ]));
    frag.appendChild(makeTable(doc, heads, rows, { id: 'gradePassedTable', emptyText: '暂无已通过课程' }));

    const termFoot = el(doc, 'tfoot', {}, [el(doc, 'tr', {}, [
      el(doc, 'th', { text: '合计', attrs: { scope: 'row' } }),
      el(doc, 'td', { text: String(model.passedRows.length) }),
      el(doc, 'td', { text: formatCredits(model.passedCredits) }),
    ])]);
    const catFoot = el(doc, 'tfoot', {}, [el(doc, 'tr', {}, [
      el(doc, 'th', { text: '合计', attrs: { scope: 'row' } }),
      el(doc, 'td', { text: String(model.passedRows.length) }),
      el(doc, 'td', { text: formatCredits(model.passedCredits) }),
    ])]);
    frag.appendChild(el(doc, 'p', { className: 'gv-note', text: '下表为同一批去重已通过课程的两种分组视角，各自合计均等于去重已通过总学分（' + formatCredits(model.passedCredits) + ' 学分），请勿把两张表再次相加。' }));
    frag.appendChild(el(doc, 'div', { className: 'gv-two-col' }, [
      el(doc, 'section', { className: 'gv-subcard' }, [
        el(doc, 'h4', { text: '分学期已通过汇总' }),
        makeTable(doc, ['学期', '已通过门数', '已通过学分'], model.byTermPassed.map(t => el(doc, 'tr', {}, [
          el(doc, 'td', { text: t.term }), el(doc, 'td', { text: String(t.courses) }), el(doc, 'td', { text: formatCredits(t.credits) }),
        ])), { id: 'gradeTermSummaryTable', emptyText: '暂无数据', foot: model.byTermPassed.length ? termFoot : null }),
      ]),
      el(doc, 'section', { className: 'gv-subcard' }, [
        el(doc, 'h4', { text: '课程类别已通过汇总' }),
        makeTable(doc, ['课程类别', '已通过门数', '已通过学分'], model.byCategoryPassed.map(c => el(doc, 'tr', {}, [
          el(doc, 'td', { text: c.name }), el(doc, 'td', { text: String(c.courses) }), el(doc, 'td', { text: formatCredits(c.credits) }),
        ])), { id: 'gradeCategorySummaryTable', emptyText: '暂无数据', foot: model.byCategoryPassed.length ? catFoot : null }),
      ]),
    ]));
    return frag;
  }

  function renderDetail(doc, model) {
    const frag = doc.createDocumentFragment();
    frag.appendChild(el(doc, 'p', { className: 'gv-note', text: '全部原始成绩记录（保留正常考试、补考、重修及未通过记录，逐行展示不去重）。' }));
    const heads = ['学期', '课程号', '课程', '类别', '学分', '成绩', '通过情况'];
    const rows = model.attempts.map(item => {
      const values = [
        normalizeTerm(item.term) || item.term, item.courseCode, item.courseName, item.category,
        item.credits, text(item.score) || (text(item.gpa) ? '绩点 ' + item.gpa : '—'), passTextOf(item),
      ];
      return el(doc, 'tr', { className: 'gv-detail-row' }, values.map(value => el(doc, 'td', { text: value ?? '—' })));
    });
    frag.appendChild(makeTable(doc, heads, rows, { id: 'gradeHistoryTable', emptyText: '暂无成绩记录' }));
    return frag;
  }

  function renderBest(doc, model) {
    const frag = doc.createDocumentFragment();
    const correctedCount = model.bestRows.filter(r => r.gpaInfo.corrected).length;
    frag.appendChild(el(doc, 'div', { className: 'gv-source-banner', attrs: { 'data-source': 'inferred-from-attempts' } }, [
      el(doc, 'b', { text: '按历次成绩推算' }),
      el(doc, 'span', { text: '（本表由历次成绩推算最好成绩，不是学校导出的「学生最好成绩表」原表）' }),
    ]));
    frag.appendChild(el(doc, 'p', {
      className: 'gv-note',
      text: '每门课程取最好一次成绩（已通过优先，再按绩点/成绩高低）；绩点按规则 max(0, 成绩/10−5)（<60 记 0）校验' +
        (correctedCount ? '，已修正 ' + correctedCount + ' 处与规则不符的派生绩点' : '，未发现派生绩点偏差') + '；未通过标红只落在课程名/学分/成绩/绩点四格。',
    }));
    const heads = ['课程名', '学分', '学期', '课程类别', '课程群', '成绩', '绩点', '修读标记', '通过情况'];
    const rows = model.bestRows.map(row => {
      const mark = row.status === '待重修';
      return el(doc, 'tr', { className: 'gv-best-row', attrs: { 'data-course-status': row.status } }, [
        failAwareTd(doc, row.name, mark),
        failAwareTd(doc, formatCredits(row.credits), mark),
        el(doc, 'td', { text: termLabelOf(row.attempt) }),
        el(doc, 'td', { text: categoryOf(row.attempt) || '—' }),
        el(doc, 'td', { text: groupOf(row.attempt) || '—' }),
        failAwareTd(doc, formatScore(row.attempt.score), mark),
        failAwareTd(doc, gpaTextOf(row.gpaInfo), mark),
        el(doc, 'td', { text: retakeLabelOf(row.attempt) }),
        el(doc, 'td', { text: row.status, className: row.status === '已通过' ? 'gv-ok-text' : (mark ? 'gv-bad-text' : '') }),
      ]);
    });
    frag.appendChild(makeTable(doc, heads, rows, { id: 'gradeBestTable', emptyText: '暂无成绩记录' }));
    return frag;
  }

  function renderMatrix(doc, model) {
    const frag = doc.createDocumentFragment();
    const mat = model.matrix;
    frag.appendChild(el(doc, 'p', {
      className: 'gv-note',
      text: '同一课程只在首次通过的学期计入学分。',
    }));

    const heads = [{ label: '学期 ＼ 课程群' }, ...mat.columns.map(c => ({ label: c })), { label: '合计' }];
    const rows = mat.rows.map(row => el(doc, 'tr', { attrs: { 'data-matrix-term': row.term } }, [
      el(doc, 'th', { className: 'gv-row-head', text: row.term, attrs: { scope: 'row' } }),
      ...row.cells.map(v => el(doc, 'td', { className: 'gv-num-cell', text: v ? formatCredits(v) : '·' })),
      el(doc, 'td', { className: 'gv-total-col', text: formatCredits(row.total) }),
    ]));
    const tfoot = el(doc, 'tfoot', {}, [
      el(doc, 'tr', { className: 'gv-total-row' }, [
        el(doc, 'th', { text: '合计', attrs: { scope: 'row' } }),
        ...mat.columnTotals.map(v => el(doc, 'td', { className: 'gv-total-col', text: formatCredits(v) })),
        el(doc, 'td', { className: 'gv-grand-total', text: formatCredits(mat.grandTotal), attrs: { 'data-matrix-grand-total': '1' } }),
      ]),
    ]);
    frag.appendChild(makeTable(doc, heads, rows, {
      id: 'gradeMatrixTable',
      attrs: { 'data-dim': 'group', 'data-basis': 'earned' },
      emptyText: '暂无已获得学分数据',
      foot: mat.rows.length ? tfoot : null,
    }));
    return frag;
  }

  function renderProgram(doc, model) {
    const frag = doc.createDocumentFragment();
    const p = model.programInfo;
    if (!model.hasProgram) {
      frag.appendChild(missingBanner(doc, '当前未提供培养方案：毕业学分要求、各课程类别要求、知识群要求与方案课程全部缺项（不以 0 或推测值冒充）。取得培养方案后本视图自动关联。'));
      frag.appendChild(statChips(doc, [
        { label: '毕业计划总学分', value: MISSING_TEXT, missing: true },
        { label: '课程类别要求', value: MISSING_TEXT, missing: true },
        { label: '知识群要求', value: MISSING_TEXT, missing: true },
        { label: '方案课程', value: MISSING_TEXT, missing: true },
      ]));
      frag.appendChild(makeTable(doc, ['项目', '内容'], [
        ['毕业学分要求', MISSING_TEXT],
        ['各课程类别要求', MISSING_TEXT],
        ['知识群要求', MISSING_TEXT],
        ['方案课程清单', MISSING_TEXT],
      ].map(([k, v]) => el(doc, 'tr', {}, [
        el(doc, 'td', { text: k }), el(doc, 'td', { className: 'gv-missing-cell', text: v }),
      ])), { id: 'gradeProgramSummaryTable' }));
      return frag;
    }

    const planCourses = p.planCourses;
    frag.appendChild(statChips(doc, [
      { label: '毕业计划总学分', value: p.totalRequired !== null ? formatCredits(p.totalRequired) + ' 学分' : MISSING_TEXT, missing: p.totalRequired === null },
      { label: '已通过学分（去重）', value: formatCredits(p.earnedCredits) + ' 学分' },
      { label: '距毕业计划差额', value: p.graduationGap !== null ? formatCredits(p.graduationGap) + ' 学分' : MISSING_TEXT, missing: p.graduationGap === null },
      { label: '方案内课程', value: planCourses ? planCourses.length + ' 门' : '缺项（未附课程清单）', missing: !planCourses },
    ]));
    if (p.programId) frag.appendChild(el(doc, 'p', { className: 'gv-note', text: '当前关联培养方案：' + p.programId }));

    frag.appendChild(el(doc, 'h4', { className: 'gv-section-title', text: '各课程类别要求' }));
    frag.appendChild(requirementTable(doc, p.categoryModules, 'gradeProgramCategoryTable', '方案未单列课程类别要求'));

    frag.appendChild(el(doc, 'h4', { className: 'gv-section-title', text: '知识群要求（与课程类别分开核对）' }));
    frag.appendChild(requirementTable(doc, p.groupModules, 'gradeProgramGroupTable', '方案未单列知识群（课程群）要求'));

    frag.appendChild(el(doc, 'h4', { className: 'gv-section-title', text: '方案课程（修读状态由历次成绩派生：任一尝试通过=已通过；修过未过=待重修；未考过=待修）' }));
    if (planCourses) {
      const courseRows = planCourses.map(item => el(doc, 'tr', { className: 'gv-plan-course', attrs: { 'data-plan-status': item.status } }, [
        el(doc, 'td', { text: item.name }),
        el(doc, 'td', { text: formatCredits(item.credits) }),
        el(doc, 'td', { text: item.term || '—' }),
        el(doc, 'td', { text: item.category || '—' }),
        el(doc, 'td', { text: item.group || '—' }),
        el(doc, 'td', {
          text: item.status,
          className: item.status === '已通过' ? 'gv-ok-text' : (item.status === '待重修' ? 'gv-bad-text' : 'gv-warn-text'),
        }),
      ]));
      frag.appendChild(makeTable(doc, ['课程名称', '学分', '计划学期', '课程类别', '课程群', '修读状态'], courseRows, { id: 'gradeProgramCourseTable', emptyText: '方案无课程记录' }));
    } else {
      frag.appendChild(makeTable(doc, ['课程名称', '学分', '计划学期', '课程类别', '课程群', '修读状态'], [], {
        id: 'gradeProgramCourseTable',
        emptyText: '缺项：当前培养方案数据未附逐门课程清单（仅含模块学分要求），方案课程明细缺项；上方类别与知识群要求及缺口已按成绩关联计算',
      }));
    }
    return frag;
  }

  function render(container, options = {}) {
    if (!container || typeof container.replaceChildren !== 'function') {
      throw new TypeError('GradeViews.render 需要一个有效的 DOM 容器元素');
    }
    if (container.__gradeViewsCleanup) container.__gradeViewsCleanup();

    const doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let model = buildViewModel(options);
    const state = {
      view: VIEW_DEFS.some(v => v.key === options.initialView) ? options.initialView : 'detail',
    };

    const rootEl = el(doc, 'div', { className: 'grade-views', attrs: { 'data-grade-view': state.view } });
    const tabList = el(doc, 'div', { className: 'gv-tabs', attrs: { role: 'tablist', 'aria-label': '成绩视图切换' } });
    const panel = el(doc, 'div', { className: 'gv-panel', attrs: { role: 'tabpanel', id: 'gradeViewPanel' } });
    rootEl.appendChild(tabList);
    rootEl.appendChild(panel);

    const tabButtons = new Map();
    function renderTabs() {
      for (const def of VIEW_DEFS) {
        let btn = tabButtons.get(def.key);
        if (!btn) {
          btn = el(doc, 'button', {
            className: 'gv-tab',
            type: 'button',
            text: def.label,
            attrs: {
              id: 'gradeViewTab-' + def.key,
              role: 'tab',
              'data-grade-view-tab': def.key,
              'aria-controls': 'gradeViewPanel',
            },
          });
          tabButtons.set(def.key, btn);
        }
        const active = state.view === def.key;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
        btn.tabIndex = active ? 0 : -1;
        tabList.appendChild(btn);
      }
    }

    function renderPanel() {
      rootEl.setAttribute('data-grade-view', state.view);
      renderTabs();
      panel.setAttribute('aria-labelledby', 'gradeViewTab-' + state.view);
      let content;
      switch (state.view) {
        case 'passed': content = renderPassed(doc, model); break;
        case 'best': content = renderBest(doc, model); break;
        case 'matrix': content = renderMatrix(doc, model); break;
        case 'program': content = renderProgram(doc, model); break;
        default: content = renderDetail(doc, model); break;
      }
      panel.replaceChildren(content);
    }

    function showView(key, focusTab = false) {
      if (!VIEW_DEFS.some(v => v.key === key)) return;
      state.view = key;
      renderPanel();
      if (focusTab) tabButtons.get(key)?.focus();
    }

    const listenerOpts = controller ? { signal: controller.signal } : undefined;
    tabList.addEventListener('click', ev => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('[data-grade-view-tab]') : null;
      if (btn && tabList.contains(btn)) showView(btn.getAttribute('data-grade-view-tab'));
    }, listenerOpts);

    tabList.addEventListener('keydown', ev => {
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Home' && ev.key !== 'End') return;
      const keys = VIEW_DEFS.map(v => v.key);
      let idx = keys.indexOf(state.view);
      if (ev.key === 'ArrowLeft') idx = (idx - 1 + keys.length) % keys.length;
      else if (ev.key === 'ArrowRight') idx = (idx + 1) % keys.length;
      else if (ev.key === 'Home') idx = 0;
      else if (ev.key === 'End') idx = keys.length - 1;
      ev.preventDefault();
      showView(keys[idx], true);
    }, listenerOpts);

    const api = {
      showView,
      getView: () => state.view,
      getModel: () => model,
      setData(next = {}) {
        model = buildViewModel({
          attempts: next.attempts !== undefined ? next.attempts : model.attempts,
          program: next.program !== undefined ? next.program : model.program,
        });
        renderPanel();
      },
      destroy() {
        if (controller) controller.abort();
        if (container.__gradeViewsCleanup === cleanup) container.__gradeViewsCleanup = null;
        if (rootEl.parentNode === container) container.removeChild(rootEl);
      },
    };
    function cleanup() { api.destroy(); }
    container.__gradeViewsCleanup = cleanup;

    container.replaceChildren(rootEl);
    renderPanel();
    return api;
  }

  return {
    VIEW_DEFS,
    normalizeTerm,
    buildViewModel,
    buildMatrix,
    render,
    _internal: { passStateOf, gpaInfoOf, requirementMatch, courseKeyOf },
  };
});
