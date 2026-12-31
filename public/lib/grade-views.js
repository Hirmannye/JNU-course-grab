/*
 * 学业历史五视图（#1904 / #1905 五表切换，#2039 历史与规划分离、真实课程群口径）：
 *   已通过学分表、历次成绩（默认）、学生最好成绩表（按历次成绩推算）、学期 × 课程群已修学分、培养方案（历史修读对照）
 * 浏览器全局：window.GradeViews；Node：require('./lib/grade-views.js')
 * 口径：
 * - 课程身份：优先 item.courseKey（同一课程重修共用），缺失时按 课程号+课程名；选课系统复用课号/班号但课名或 courseKey 不同的课程绝不合并。
 * - 课程群：item.group 为真实课程群（如基础必修课、基础选修课），二维表与已通过课程群汇总均按此分列。
 * - 已通过按课程去重、首次通过学期计一次、补考/重修去重、绩点按 max(0,成绩/10−5) 校验、未通过只标四格（#FFC7CE/#9C0006）。
 * - 第五表只展示培养方案内课程的历史修读结果；逐课程群学分要求与选课缺口转交「未来规划」，数据与纯函数经 summarizeProgramRequirements 提供。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./course-rules.js'));
  else root.GradeViews = factory(root.CourseRules);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (CourseRules) {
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

  function codeOf(item) {
    if (!item) return '';
    return text(item.courseCode) || text(item.courseNumber);
  }

  function courseKeyOf(item) {
    const explicit = text(item && item.courseKey);
    if (explicit) return 'key:' + explicit;
    const code = codeOf(item);
    const name = text(item && item.courseName);
    if (code) return 'cc:' + code + '|n:' + name;
    return 'name:' + name;
  }

  function sameCourseIdentity(a, b) {
    const ka = text(a && a.courseKey);
    const kb = text(b && b.courseKey);
    if (ka && kb) return ka === kb;
    const na = text(a && a.courseName);
    const nb = text(b && b.courseName);
    if (!na || na !== nb) return false;
    const ca = codeOf(a), cb = codeOf(b);
    if (ca && cb) return ca === cb;
    return true;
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

  function canonGroup(value) {
    const raw = text(value);
    if (!raw) return '';
    return CourseRules && typeof CourseRules.canonicalGroupName === 'function' ? CourseRules.canonicalGroupName(raw) : raw;
  }
  function categoryOf(item) { return text(item && item.category); }
  function groupOf(item) { return text(item && item.group); }
  function displayGroupOf(item) {
    const g = canonGroup(groupOf(item));
    if (g) return g;
    const c = canonGroup(categoryOf(item));
    return STANDARD_CATEGORIES.includes(c) ? c : '';
  }
  function termLabelOf(item) { return normalizeTerm(item && item.term) || text(item && item.term) || '未标注学期'; }

  function normalizeCourse(item) {
    const src = item && typeof item === 'object' ? item : {};
    return {
      courseKey: courseKeyOf(src),
      courseCode: codeOf(src),
      courseName: text(src.courseName) || '未命名课程',
      credits: displayNum(src.credits) ?? 0,
      group: groupOf(src),
      knowledgeGroup: text(src.knowledgeGroup),
      category: categoryOf(src),
      term: normalizeTerm(src.term) || text(src.term),
      teachingClassId: text(src.teachingClassId),
      teacherName: text(src.teacherName || src.teacher),
      teachingPlace: text(src.teachingPlace || src.place),
      score: src.score === undefined || src.score === null ? '' : src.score,
      gpa: displayNum(src.gpa),
      passed: passStateOf(src),
      retake: retakeLabelOf(src),
    };
  }

  function requirementMatch(item, req) {
    const match = (req && req.match) || {};
    const cats = Array.isArray(match.category) ? match.category.map(text).filter(Boolean) : [];
    const groups = Array.isArray(match.group) ? match.group.map(canonGroup).filter(Boolean) : [];
    const codes = Array.isArray(match.courseCode) ? match.courseCode.map(text).filter(Boolean) : [];
    if (!cats.length && !groups.length && !codes.length) return false;
    if (cats.length && !cats.includes(categoryOf(item))) return false;
    if (groups.length) {
      const g = canonGroup(groupOf(item));
      const kg = text(item && item.knowledgeGroup);
      if (!groups.includes(g) && !(kg && groups.includes(kg))) return false;
    }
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

  function isCourseGroupName(name) {
    const n = text(name);
    return Boolean(n) && /(?:必修|选修)(?:课程|课)?$/.test(n) && !/^(必修|选修)$/.test(n) && !/知识群/.test(n);
  }

  function extraMatrixGroupNames(progress, program, creditSummary) {
    const out = [];
    const add = name => {
      const key = canonGroup(name);
      if (isCourseGroupName(key) && !out.includes(key)) out.push(key);
    };
    for (const node of (progress && Array.isArray(progress.nodes)) ? progress.nodes : []) add(node && node.name);
    for (const g of (creditSummary && Array.isArray(creditSummary.groups)) ? creditSummary.groups : []) {
      if (g && g.requiredCredits !== null && g.requiredCredits !== undefined && g.isKnowledge !== true) add(g.name);
    }
    const walk = reqs => {
      for (const req of Array.isArray(reqs) ? reqs : []) {
        if (!req) continue;
        for (const g of (req.match && Array.isArray(req.match.group)) ? req.match.group : []) add(g);
        walk(req.subRequirements);
      }
    };
    walk(program && program.requirements);
    return out;
  }

  // 学期 × 真实课程群已修学分：只统计已获得学分，每门通过课在首次通过学期计一次，群缺失回退标准课程群类别后单列「未标注课程群」。
  // extraColumns：有学分要求但尚无已通过课程的课程群也保留为列（#2140 含无历史群）。
  function buildMatrix(passedRowsInput, extraColumns = []) {
    const passedRows = Array.isArray(passedRowsInput) ? passedRowsInput : [];
    const weights = new Map();
    const termMap = new Map();
    for (const row of passedRows) {
      const g = displayGroupOf(row.attempt) || canonGroup(row.group) || UNLABELED_GROUP;
      const credits = creditsOf(row.attempt);
      weights.set(g, round2((weights.get(g) || 0) + credits));
      const term = termLabelOf(row.attempt);
      if (!termMap.has(term)) termMap.set(term, new Map());
      const cells = termMap.get(term);
      cells.set(g, round2((cells.get(g) || 0) + credits));
    }
    const extras = Array.isArray(extraColumns) ? extraColumns.map(canonGroup).filter(Boolean) : [];
    const columns = [...new Set([...weights.keys(), ...extras])].sort((a, b) => {
      if (a === UNLABELED_GROUP) return 1;
      if (b === UNLABELED_GROUP) return -1;
      const wa = weights.get(a) || 0, wb = weights.get(b) || 0;
      if (wa !== wb) return wb - wa;
      const ia = STANDARD_CATEGORIES.indexOf(a), ib = STANDARD_CATEGORIES.indexOf(b);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      return a.localeCompare(b, 'zh-CN');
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

  function knownNumOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? round2(n) : null;
  }

  function localGroupSummary(columns, progress, program, attempts, selectedCourses) {
    const isKnown = col => !/知识群/.test(col);
    const reqOf = col => {
      for (const node of (progress && Array.isArray(progress.nodes)) ? progress.nodes : []) {
        if (node && canonGroup(node.name) === col) {
          const v = knownNumOrNull(node.requiredCredits !== undefined ? node.requiredCredits : node.minCredits);
          if (v !== null) return v;
        }
      }
      let found = null;
      const walk = reqs => {
        for (const req of Array.isArray(reqs) ? reqs : []) {
          if (!req || found !== null) continue;
          const groups = req.match && Array.isArray(req.match.group) ? req.match.group.map(canonGroup) : [];
          if (groups.includes(col) || (!groups.length && canonGroup(req.name) === col)) found = knownNumOrNull(req.minCredits);
          walk(req.subRequirements);
        }
      };
      walk(program && program.requirements);
      return found;
    };
    const inCol = (item, col) => canonGroup(groupOf(item)) === col || canonGroup(categoryOf(item)) === col || text(item && item.knowledgeGroup) === col;
    const rows = columns.map(col => {
      const keysSel = new Set(), keysPass = new Set();
      let sel = 0, pass = 0;
      const scan = item => {
        if (!inCol(item, col)) return;
        const key = courseKeyOf(item);
        const c = displayNum(item.credits);
        if (passStateOf(item) === true || item.status === '已通过') {
          if (!keysPass.has(key)) { keysPass.add(key); pass += c || 0; }
        }
        if (keysSel.has(key)) return;
        keysSel.add(key);
        sel += c || 0;
      };
      for (const item of attempts) scan(item);
      for (const item of selectedCourses) {
        if (!inCol(item, col)) continue;
        const key = courseKeyOf(item);
        if (!keysSel.has(key)) { keysSel.add(key); sel += displayNum(item.credits) || 0; }
      }
      const required = reqOf(col);
      return {
        group: col, requiredCredits: required,
        selectedCredits: keysSel.size ? round2(sel) : null,
        passedCredits: round2(pass),
        countsInTotal: isKnown(col), isKnowledge: !isKnown(col),
      };
    });
    const reqVals = rows.filter(r => r.countsInTotal && r.requiredCredits !== null);
    const selVals = rows.filter(r => r.countsInTotal && r.selectedCredits !== null);
    return {
      rows,
      totalRequired: reqVals.length ? round2(reqVals.reduce((s, r) => s + r.requiredCredits, 0)) : null,
      totalSelected: selVals.length ? round2(selVals.reduce((s, r) => s + r.selectedCredits, 0)) : null,
      totalPassed: round2(rows.filter(r => r.countsInTotal).reduce((s, r) => s + r.passedCredits, 0)),
    };
  }

  function localTermLimits(attempts, selectedCourses, currentTerm, termCreditLimits) {
    const explicit = new Map();
    for (const item of Array.isArray(termCreditLimits) ? termCreditLimits : []) {
      const t = normalizeTerm(item && item.term);
      const v = knownNumOrNull(item && item.termCreditLimit);
      if (t && v !== null && v > 0) explicit.set(t, v);
    }
    const buckets = new Map();
    const bucket = t => {
      if (!buckets.has(t)) buckets.set(t, { term: t, keys: new Set(), credits: 0, unknown: 0 });
      return buckets.get(t);
    };
    for (const a of attempts) {
      const t = normalizeTerm(a && a.term) || text(a && a.term);
      if (!t || t === '未标注学期') continue;
      const b = bucket(t), key = courseKeyOf(a);
      if (b.keys.has(key)) continue;
      b.keys.add(key);
      const c = displayNum(a && a.credits);
      if (c === null) b.unknown += 1; else b.credits = round2(b.credits + c);
    }
    const cur = normalizeTerm(currentTerm);
    for (const c of selectedCourses) {
      const t = normalizeTerm(c && c.term) || cur;
      if (!t) continue;
      const b = bucket(t), key = courseKeyOf(c);
      if (b.keys.has(key)) continue;
      b.keys.add(key);
      const v = displayNum(c && (c.credits !== undefined ? c.credits : c.credit));
      if (v === null) b.unknown += 1; else b.credits = round2(b.credits + v);
    }
    const terms = [...buckets.values()].map(b => {
      const ex = explicit.get(b.term);
      const isSummer = /-3$/.test(b.term) || /暑/.test(b.term);
      return {
        term: b.term, isSummer, courses: b.keys.size, credits: b.keys.size ? b.credits : null,
        unknownCourses: b.unknown,
        limit: ex !== undefined ? ex : (b.keys.size ? Math.ceil(b.credits) : null),
        limitSource: ex !== undefined ? 'explicit' : (b.keys.size ? 'term-total' : 'none'),
      };
    }).sort((a, b) => a.term.localeCompare(b.term));
    const current = cur ? terms.find(t => t.term === cur) : null;
    return {
      terms, summerTerms: terms.filter(t => t.isSummer), currentTerm: cur || '',
      currentLimit: current ? current.limit : null, currentLimitSource: current ? current.limitSource : 'none',
      source: terms.length ? 'history' : 'none',
    };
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
    const hasProgram = Boolean(program && (Array.isArray(program.requirements) && program.requirements.length ||
      Array.isArray(program.courses) && program.courses.some(isRealPlanCourse)));
    const totalRequired = hasProgram && displayNum(program.totalCredits) !== null ? displayNum(program.totalCredits) : null;

    const byCourse = new Map();
    rawAttempts.forEach((item, index) => {
      const key = courseKeyOf(item);
      if (!byCourse.has(key)) byCourse.set(key, []);
      byCourse.get(key).push({ item, index });
    });

    const compareBest = (a, b) => {
      const pa = passStateOf(a.item) === true ? 1 : 0, pb = passStateOf(b.item) === true ? 1 : 0;
      if (pa !== pb) return pb - pa;
      const ga = gpaInfoOf(a.item).value, gb = gpaInfoOf(b.item).value;
      const na = ga === null ? -1 : ga, nb = gb === null ? -1 : gb;
      if (na !== nb) return nb - na;
      const sa = numericScoreOf(a.item) ?? -1, sb = numericScoreOf(b.item) ?? -1;
      if (sa !== sb) return sb - sa;
      return a.index - b.index;
    };

    const passedRows = [];
    const bestRows = [];
    const retakeList = [];
    for (const [key, list] of byCourse.entries()) {
      const passedItems = list.filter(({ item }) => passStateOf(item) === true);
      const status = passedItems.length ? '已通过' : (list.every(({ item }) => passStateOf(item) === false) ? '待重修' : '待核对');
      const bestItem = list.slice().sort(compareBest)[0].item;
      const base = {
        key,
        name: text(bestItem.courseName) || '未命名课程',
        courseCode: codeOf(bestItem),
        credits: creditsOf(bestItem) || round2(Math.max(...list.map(({ item }) => creditsOf(item)), 0)),
        status,
        attemptCount: list.length,
      };
      bestRows.push({
        ...base, attempt: bestItem, course: normalizeCourse(bestItem),
        group: displayGroupOf(bestItem), category: categoryOf(bestItem), gpaInfo: gpaInfoOf(bestItem),
      });
      if (passedItems.length) {
        // 首次通过学期计一次：按时间升序取最早一次通过的尝试
        const firstPass = passedItems.slice().sort((a, b) => compareTerms(a.item.term, b.item.term) || a.index - b.index)[0].item;
        passedRows.push({
          ...base,
          attempt: firstPass,
          course: normalizeCourse(firstPass),
          term: termLabelOf(firstPass),
          credits: creditsOf(firstPass) || base.credits,
          group: displayGroupOf(firstPass),
          category: categoryOf(firstPass),
          gpaInfo: gpaInfoOf(firstPass),
        });
      } else if (status === '待重修') {
        retakeList.push({ ...base, course: normalizeCourse(bestItem) });
      }
    }
    passedRows.sort((a, b) => compareTerms(a.term, b.term) || a.name.localeCompare(b.name, 'zh-CN') || a.key.localeCompare(b.key));
    bestRows.sort((a, b) => compareTerms(a.attempt.term, b.attempt.term) || a.name.localeCompare(b.name, 'zh-CN') || a.key.localeCompare(b.key));
    retakeList.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.key.localeCompare(b.key));

    const passedCredits = round2(passedRows.reduce((sum, row) => sum + row.credits, 0));

    const termGroups = new Map();
    for (const row of passedRows) {
      if (!termGroups.has(row.term)) termGroups.set(row.term, { term: row.term, courses: 0, credits: 0 });
      const entry = termGroups.get(row.term);
      entry.courses += 1;
      entry.credits = round2(entry.credits + row.credits);
    }
    const byTermPassed = [...termGroups.values()].sort((a, b) => compareTerms(a.term, b.term));

    const groupSummary = (nameOf) => {
      const map = new Map();
      for (const row of passedRows) {
        const name = nameOf(row);
        if (!map.has(name)) map.set(name, { name, courses: 0, credits: 0 });
        const entry = map.get(name);
        entry.courses += 1;
        entry.credits = round2(entry.credits + row.credits);
      }
      return [...map.values()].sort((a, b) => {
        const ia = STANDARD_CATEGORIES.indexOf(a.name), ib = STANDARD_CATEGORIES.indexOf(b.name);
        if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        return b.credits - a.credits || a.name.localeCompare(b.name, 'zh-CN');
      });
    };
    const byCategoryPassed = groupSummary(row => row.category || UNLABELED_CATEGORY);
    const byGroupPassed = groupSummary(row => row.group || UNLABELED_GROUP);

    // 培养方案数据：类别/课程群要求汇总供未来规划复用；本组件第五表只展示方案课程的历史修读结果。
    let categoryModules = [];
    let groupModules = [];
    let planCourses = null;
    if (hasProgram) {
      const flat = flattenRequirementNodes(Array.isArray(program.requirements) ? program.requirements.filter(Boolean) : [], passedRows);
      for (const node of flat) {
        if (moduleGroupNames(program, node.id).length) groupModules.push(node);
        else categoryModules.push(node);
      }
      if (Array.isArray(program.courses) && program.courses.some(isRealPlanCourse)) {
        planCourses = [];
        const seenRefs = [];
        for (const pc of program.courses) {
          if (!isRealPlanCourse(pc)) continue;
          const name = text(pc.courseName || pc.name);
          const code = text(pc.courseCode) || text(pc.courseNumber);
          const ref = { courseKey: text(pc.courseKey), courseCode: code, courseName: name };
          if (seenRefs.some(prev => sameCourseIdentity(prev, ref))) continue;
          seenRefs.push(ref);
          const schoolStatus = text(pc.status);
          const related = rawAttempts
            .map((item, index) => ({ item, index }))
            .filter(({ item }) => sameCourseIdentity(ref, item));
          let derivedStatus = '待修';
          if (related.length) {
            const anyPass = related.some(({ item }) => passStateOf(item) === true);
            const allFalse = related.every(({ item }) => passStateOf(item) === false);
            derivedStatus = anyPass ? '已通过' : (allFalse ? '待重修' : '待核对');
          }
          // 学校学业记录给出的 status（已通过/已选/需重修等）优先；成绩缺失时不把已通过或已选误写成待修。
          const status = schoolStatus || derivedStatus;
          const passedAttempts = related.filter(({ item }) => passStateOf(item) === true)
            .sort((a, b) => compareTerms(a.item.term, b.item.term) || a.index - b.index);
          const firstPassItem = passedAttempts.length ? passedAttempts[0].item : null;
          const bestRel = related.length ? related.slice().sort(compareBest)[0].item : null;
          const scoreText = bestRel ? text(bestRel.score) : '';
          const gpaVal = bestRel ? gpaInfoOf(bestRel).value : null;
          const passTerm = firstPassItem ? termLabelOf(firstPassItem) : '';
          let historySummary = '';
          if (status === '已通过') {
            historySummary = firstPassItem
              ? ('首次通过 ' + passTerm
                + (scoreText ? ' · 成绩 ' + scoreText : (gpaVal !== null ? ' · 绩点 ' + gpaVal : ''))
                + (related.length > 1 ? ' · 共修读 ' + related.length + ' 次' : ''))
              : (schoolStatus ? '学校学业记录已通过（历次成绩未匹配到明细）' : '已通过');
          } else if (status === '已选') {
            historySummary = schoolStatus && !related.length ? '学校学业记录已选（历次成绩尚无成绩）' : (related.length ? '当前已选/在读 · 修读记录 ' + related.length + ' 次' : '当前已选');
          } else if (status === '需重修' || status === '待重修') {
            historySummary = related.length ? '修读 ' + related.length + ' 次均未通过' : '学校学业记录需重修（历次成绩未匹配到明细）';
          } else if (status === '待核对') {
            historySummary = '修读 ' + related.length + ' 次，通过情况待核对';
          } else {
            historySummary = schoolStatus ? '学校学业记录待修' : '暂无修读记录';
          }
          planCourses.push({
            key: courseKeyOf(ref),
            courseKey: text(pc.courseKey),
            name,
            courseName: name,
            courseCode: code,
            credits: displayNum(pc.credits) !== null ? displayNum(pc.credits) : (firstPassItem ? creditsOf(firstPassItem) : 0),
            term: text(pc.term) || '',
            category: text(pc.category) || (firstPassItem ? categoryOf(firstPassItem) : ''),
            group: text(pc.group) || (firstPassItem ? displayGroupOf(firstPassItem) : ''),
            knowledgeGroup: text(pc.knowledgeGroup),
            status,
            schoolStatus: Boolean(schoolStatus),
            attemptCount: related.length,
            passTerm,
            historySummary,
          });
        }
      }
    }

    const progress = options.progress && typeof options.progress === 'object' ? options.progress : null;
    const selectedCourses = Array.isArray(options.selectedCourses) ? options.selectedCourses : [];
    const termCreditLimits = Array.isArray(options.termCreditLimits) ? options.termCreditLimits : [];
    const creditSummary = options.creditSummary && typeof options.creditSummary === 'object' ? options.creditSummary : null;
    // 二维表列除已通过群与要求群外，也纳入所有成绩（含方案外未过）的标准化课程群，避免仅未过群丢列、漏已选。
    const matrixGroupOf = item => displayGroupOf(item) || UNLABELED_GROUP;
    const matrix = buildMatrix(passedRows, [...extraMatrixGroupNames(progress, program, creditSummary), ...rawAttempts.map(matrixGroupOf)]);
    // 传给 summarizeMatrixGroupCredits 的事实统一按二维表真实归群（含未标注列，未过课也计已选），避免 category/knowledgeGroup 串列或漏列。
    const normGroupItem = item => ({ ...item, group: matrixGroupOf(item), category: '', knowledgeGroup: '' });
    const normAttempts = rawAttempts.map(item => ({
      ...normGroupItem(item),
      passed: passStateOf(item) === true,
      status: passStateOf(item) === true ? '已通过' : (item.status || ''),
    }));
    const normSelected = selectedCourses.filter(c => c && typeof c === 'object').map(normGroupItem);
    const factsCourses = (program && Array.isArray(program.courses) ? program.courses : []).filter(c => c && typeof c === 'object').map(c => ({
      ...normGroupItem(c),
      status: c.status === '已通过' || c.passed === true || passStateOf(c) === true ? '已通过' : (c.status || ''),
    }));
    for (const node of (progress && Array.isArray(progress.nodes)) ? progress.nodes : []) {
      if (!node || !Array.isArray(node.courses)) continue;
      for (const nc of node.courses) {
        if (!nc || typeof nc !== 'object') continue;
        const nodeGroup = canonGroup(groupOf(nc)) || (isCourseGroupName(node.name) ? canonGroup(node.name) : '') || displayGroupOf(nc) || UNLABELED_GROUP;
        const hit = factsCourses.find(c => sameCourseIdentity(c, nc));
        const ncPassed = nc.status === '已通过' || nc.passed === true || passStateOf(nc) === true;
        if (hit) {
          if (hit.group === UNLABELED_GROUP && nodeGroup !== UNLABELED_GROUP) hit.group = nodeGroup;
          if (ncPassed) hit.status = '已通过';
        } else {
          factsCourses.push({ ...normGroupItem(nc), group: nodeGroup, status: ncPassed ? '已通过' : (nc.status || '') });
        }
      }
    }
    const factsProgram = { ...(program || {}), courses: factsCourses };
    const matrixSummary = CourseRules && typeof CourseRules.summarizeMatrixGroupCredits === 'function'
      ? CourseRules.summarizeMatrixGroupCredits({ progress, program: factsProgram, attempts: normAttempts, selectedCourses: normSelected, columns: matrix.columns })
      : localGroupSummary(matrix.columns, progress, program, rawAttempts, selectedCourses);
    const creditLimits = options.creditLimits && typeof options.creditLimits === 'object'
      ? options.creditLimits
      : (CourseRules && typeof CourseRules.inferTermCreditLimit === 'function'
        ? CourseRules.inferTermCreditLimit({ attempts: rawAttempts, selectedCourses, currentTerm: options.currentTerm || progress?.currentTerm || progress?.selectionTerm || '', termCreditLimits })
        : localTermLimits(rawAttempts, selectedCourses, options.currentTerm || progress?.currentTerm || '', termCreditLimits));

    return {
      attempts: rawAttempts,
      program,
      progress,
      selectedCourses,
      creditSummary,
      termCreditLimits,
      creditLimits,
      matrixSummary,
      hasProgram,
      passedRows,
      bestRows,
      retakeList,
      passedCredits,
      byTermPassed,
      byCategoryPassed,
      byGroupPassed,
      matrix,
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

  // 供「未来规划」逐课程群要求与未来选课缺口复用：与五表共享同一已通过去重口径。
  function summarizeProgramRequirements(program, attempts) {
    const model = buildViewModel({ program, attempts });
    return {
      hasProgram: model.hasProgram,
      totalRequired: model.programInfo.totalRequired,
      earnedCredits: model.programInfo.earnedCredits,
      graduationGap: model.programInfo.graduationGap,
      categoryModules: model.programInfo.categoryModules,
      groupModules: model.programInfo.groupModules,
      planCourses: model.programInfo.planCourses,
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

  function makeFilterIcon(doc) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '12');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'gv-filter-svg');
    const path = doc.createElementNS(ns, 'path');
    path.setAttribute('d', 'M4 5h16l-6.2 7.2v4.6l-3.6 1.8v-6.4L4 5z');
    path.setAttribute('fill', 'currentColor');
    svg.appendChild(path);
    return svg;
  }

  function makeTable(doc, heads, rows, options = {}) {
    const wrap = el(doc, 'div', { className: 'gv-table-wrap' });
    const tableAttrs = { className: 'data-table gv-table' };
    if (options.id) tableAttrs.id = options.id;
    if (options.attrs) Object.assign(tableAttrs.attrs || (tableAttrs.attrs = {}), options.attrs);
    const table = el(doc, 'table', tableAttrs);
    const labels = heads.map(h => h.label || h);
    const filter = options.filter || null;
    const allRows = Array.isArray(rows) ? rows : [];
    const cellText = (tr, i) => (tr && tr.cells && tr.cells[i]) ? tr.cells[i].textContent : '';
    const active = (filter && filter.active) || {};
    const activeCols = Object.keys(active).map(Number).filter(ci => active[ci] && typeof active[ci].has === 'function');
    const shownRows = activeCols.length
      ? allRows.filter(tr => activeCols.every(ci => active[ci].has(cellText(tr, ci))))
      : allRows;
    table.setAttribute('data-total-rows', String(allRows.length));
    table.setAttribute('data-shown-rows', String(shownRows.length));

    const headCells = labels.map((label, i) => {
      if (!filter) return el(doc, 'th', { text: label, attrs: { scope: 'col' } });
      const isFiltered = activeCols.includes(i);
      const btn = el(doc, 'button', {
        className: 'gv-filter-btn' + (isFiltered ? ' is-active' : ''),
        attrs: {
          type: 'button', 'data-filter-col': String(i), 'data-filter-table': options.id || filter.viewKey,
          'aria-label': '筛选 ' + label, 'aria-expanded': 'false', 'aria-haspopup': 'dialog',
          'data-filtered': isFiltered ? 'true' : 'false', title: '筛选：' + label,
        },
      }, [makeFilterIcon(doc)]);
      btn.disabled = !allRows.length;
      btn.addEventListener('click', ev => {
        ev.stopPropagation();
        if (typeof filter.onOpen === 'function') {
          filter.onOpen({ viewKey: filter.viewKey, colIndex: i, label, rows: allRows, anchor: btn });
        }
      });
      return el(doc, 'th', { attrs: { scope: 'col' } }, [
        el(doc, 'span', { className: 'gv-th-label', text: label }), btn,
      ]);
    });
    table.appendChild(el(doc, 'thead', {}, [el(doc, 'tr', {}, headCells)]));
    const tbody = el(doc, 'tbody');
    if (!shownRows.length) {
      const emptyText = allRows.length
        ? '筛选后无匹配记录（原 ' + allRows.length + ' 条），可点上方「清除全部筛选」'
        : (options.emptyText || '暂无记录');
      tbody.appendChild(el(doc, 'tr', { className: 'gv-empty-row' }, [
        el(doc, 'td', { text: emptyText, attrs: { colspan: String(heads.length) } }),
      ]));
    } else {
      for (const row of shownRows) tbody.appendChild(row);
    }
    table.appendChild(tbody);
    if (options.foot) table.appendChild(options.foot);
    wrap.appendChild(table);
    if (filter && typeof filter.onStats === 'function') filter.onStats(allRows.length, shownRows.length);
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

  function filterOpt(ctx, viewKey) {
    return {
      viewKey,
      active: ctx.filtersFor(viewKey),
      onOpen: ctx.openFilter,
      onStats: ctx.reportStats,
    };
  }

  function renderPassed(doc, model, ctx) {
    const frag = doc.createDocumentFragment();
    const hasAttempts = model.attempts.length > 0;
    if (!hasAttempts) {
      frag.appendChild(el(doc, 'p', { className: 'gv-note gv-warn-text', attrs: { 'data-attempts-missing': '1' },
        text: '尚未载入历次成绩明细，已通过门数与学分暂不以 0 冒充；打开本页会自动载入本地存档，也可点上方「查询历次成绩」向学校读取或导入学校成绩 XLSX，读取后本表自动更新。' }));
    }
    frag.appendChild(statChips(doc, [
      { label: '已通过课程（去重）', value: hasAttempts ? model.passedRows.length + ' 门' : '待读成绩' },
      { label: '已通过学分（去重）', value: hasAttempts ? formatCredits(model.passedCredits) + ' 学分' : '待读成绩' },
      { label: '原始修读记录', value: hasAttempts ? model.attempts.length + ' 条' : '未载入' },
    ]));
    const heads = ['课程名', '学分', '通过学期', '课程号', '课程类别', '课程群', '成绩', '绩点', '修读标记'];
    const rows = model.passedRows.map(row => el(doc, 'tr', {}, [
      el(doc, 'td', { text: row.name }),
      el(doc, 'td', { text: formatCredits(row.credits) }),
      el(doc, 'td', { text: row.term }),
      el(doc, 'td', { text: row.courseCode || '—' }),
      el(doc, 'td', { text: row.category || '—', attrs: row.category ? { title: row.category } : {} }),
      el(doc, 'td', { text: row.group || '—', attrs: row.group ? { title: row.group } : {} }),
      el(doc, 'td', { text: formatScore(row.attempt.score) }),
      el(doc, 'td', {
        text: gpaTextOf(row.gpaInfo),
        attrs: row.gpaInfo.corrected ? { title: '原派生绩点 ' + row.gpaInfo.rawGpa + ' 与规则重算不符，已按规则修正', 'data-gpa-corrected': 'true' } : {},
      }),
      el(doc, 'td', { text: retakeLabelOf(row.attempt) }),
    ]));
    frag.appendChild(makeTable(doc, heads, rows, {
      id: 'gradePassedTable',
      emptyText: hasAttempts ? '暂无已通过课程' : '尚未载入历次成绩，读取后显示已通过课程',
      filter: filterOpt(ctx, 'passed'),
    }));
    return frag;
  }

  function renderDetail(doc, model, ctx) {
    const frag = doc.createDocumentFragment();
    frag.appendChild(el(doc, 'p', { className: 'gv-note', text: '全部原始成绩记录（保留正常考试、补考、重修及未通过记录，逐行展示不去重）。点表头漏斗按钮可按列筛选。' }));
    const heads = ['学期', '课程号', '课程', '类别', '学分', '成绩', '通过情况'];
    const rows = model.attempts.map(item => {
      const values = [
        normalizeTerm(item.term) || item.term, codeOf(item), item.courseName, item.category || displayGroupOf(item),
        item.credits, text(item.score) || (text(item.gpa) ? '绩点 ' + item.gpa : '—'), passTextOf(item),
      ];
      return el(doc, 'tr', { className: 'gv-detail-row' }, values.map(value => el(doc, 'td', { text: value === '' || value === undefined || value === null ? '—' : value })));
    });
    frag.appendChild(makeTable(doc, heads, rows, {
      id: 'gradeHistoryTable',
      emptyText: model.attempts.length ? '暂无成绩记录' : '尚未载入历次成绩，点上方「查询历次成绩」或导入学校成绩 XLSX',
      filter: filterOpt(ctx, 'detail'),
    }));
    return frag;
  }

  function renderBest(doc, model, ctx) {
    const frag = doc.createDocumentFragment();
    const correctedCount = model.bestRows.filter(r => r.gpaInfo.corrected).length;
    frag.appendChild(el(doc, 'div', { className: 'gv-source-banner', attrs: { 'data-source': 'inferred-from-attempts' } }, [
      el(doc, 'b', { text: '按历次成绩推算' }),
      el(doc, 'span', { text: '（本表由历次成绩推算最好成绩，不是学校导出的「学生最好成绩表」原表）' }),
    ]));
    frag.appendChild(el(doc, 'p', {
      className: 'gv-note',
      text: '每门课程（按课程身份区分，复用课号的不同课程不合并）取最好一次成绩（已通过优先，再按绩点/成绩高低）；绩点按规则 max(0, 成绩/10−5)（<60 记 0）校验' +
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
        el(doc, 'td', { text: displayGroupOf(row.attempt) || '—' }),
        failAwareTd(doc, formatScore(row.attempt.score), mark),
        failAwareTd(doc, gpaTextOf(row.gpaInfo), mark),
        el(doc, 'td', { text: retakeLabelOf(row.attempt) }),
        el(doc, 'td', { text: row.status, className: row.status === '已通过' ? 'gv-ok-text' : (mark ? 'gv-bad-text' : '') }),
      ]);
    });
    frag.appendChild(makeTable(doc, heads, rows, {
      id: 'gradeBestTable',
      emptyText: model.attempts.length ? '暂无成绩记录' : '尚未载入历次成绩，读取后按课程身份推算最好成绩',
      filter: filterOpt(ctx, 'best'),
    }));
    return frag;
  }

  function fmtNullableCredit(value) {
    const n = displayNum(value);
    return n === null ? '—' : formatCredits(round2(n));
  }

  function termLimitEstimateText(model) {
    const lim = model.creditLimits;
    const terms = lim && Array.isArray(lim.terms) ? lim.terms : [];
    const regular = terms.filter(t => !t.isSummer && t.limit !== null && t.limit !== undefined);
    const summer = terms.filter(t => t.isSummer && t.limit !== null && t.limit !== undefined);
    const labelOf = t => t.term + ' ' + (t.limitSource === 'explicit' ? '手填上限 ' : '估算上限 ') + formatCredits(t.limit) + ' 学分';
    const parts = regular.map(labelOf);
    let textOut = parts.length
      ? '分学期上限参考（手填明确上限优先，其余按该期已选合计向上取整估算，只展示不改写抢课设置）：' + parts.join('；')
      : '分学期上限参考：暂无各学期选课数据，暂无法估算；可在课程目录点「读取当期学分」查询并核对保存。';
    if (summer.length) {
      textOut += '；暑期单列（不计常规上限）：' + summer.map(labelOf).join('、');
    }
    return textOut;
  }

  function renderMatrix(doc, model, ctx) {
    const frag = doc.createDocumentFragment();
    const mat = model.matrix;
    ctx.reportStats(mat.rows.length, mat.rows.length);
    const ms = model.matrixSummary || { rows: [], totalRequired: null, totalSelected: null };
    const msRow = (col, idx) => {
      if (Array.isArray(ms.rows)) {
        if (ms.rows[idx] && ms.rows[idx].group === col) return ms.rows[idx];
        const hit = ms.rows.find(r => r && r.group === col);
        if (hit) return hit;
      }
      return { requiredCredits: null, selectedCredits: null, passedCredits: mat.columnTotals[idx] };
    };
    frag.appendChild(el(doc, 'p', {
      className: 'gv-note',
      text: '同一课程身份只在首次通过的学期计入已修；列按真实课程群统计（含尚无已通过记录但有要求的课程群）。底部三行从上到下为已修、已选、要求：已修=已通过去重（无课程明细时取学校群已修汇总），已选=历史选过（含未通过与在读）跨学期去重，要求=学业/方案学分要求（未知显示 —，不猜 0）。',
    }));

    const heads = [{ label: '学期 ＼ 课程群' }, ...mat.columns.map(c => ({ label: c })), { label: '合计' }];
    const rows = mat.rows.map(row => el(doc, 'tr', { attrs: { 'data-matrix-term': row.term } }, [
      el(doc, 'th', { className: 'gv-row-head', text: row.term, attrs: { scope: 'row' } }),
      ...row.cells.map(v => el(doc, 'td', { className: 'gv-num-cell', text: v ? formatCredits(v) : '·' })),
      el(doc, 'td', { className: 'gv-total-col', text: formatCredits(row.total) }),
    ]));
    const summaryTr = (kind, label, valueOf, totalValue, extraClass) => el(doc, 'tr', {
      className: extraClass || 'gv-summary-row', attrs: { 'data-matrix-summary': kind },
    }, [
      el(doc, 'th', { text: label, attrs: { scope: 'row' } }),
      ...mat.columns.map((col, i) => {
        const row = msRow(col, i);
        const td = el(doc, 'td', { className: 'gv-total-col', text: valueOf(row, i) });
        if (row.unknownSelected > 0 && kind === 'selected') td.title = row.unknownSelected + ' 门课程学分待核对';
        if (row.unknownPassed > 0 && kind === 'passed') td.title = row.unknownPassed + ' 门已通过课程学分待核对';
        return td;
      }),
      el(doc, 'td', {
        className: kind === 'passed' ? 'gv-grand-total' : 'gv-total-col',
        text: totalValue,
        attrs: kind === 'passed' ? { 'data-matrix-grand-total': '1' } : {},
      }),
    ]);
    const passedCells = mat.columns.map((col, i) => {
      const row = msRow(col, i);
      if (row && (row.hasDetail === true || row.fromSummary === true)) {
        const v = displayNum(row.passedCredits);
        if (v !== null) return round2(v);
      }
      return round2(mat.columnTotals[i] || 0);
    });
    const passedTotal = round2(passedCells.reduce((s, v) => s + v, 0));
    const tfoot = el(doc, 'tfoot', {}, [
      summaryTr('passed', '已修学分', (_, i) => formatCredits(passedCells[i]), formatCredits(passedTotal), 'gv-total-row'),
      summaryTr('selected', '已选学分', row => fmtNullableCredit(row.selectedCredits), fmtNullableCredit(ms.totalSelected)),
      summaryTr('required', '要求学分', row => fmtNullableCredit(row.requiredCredits), fmtNullableCredit(ms.totalRequired)),
    ]);
    frag.appendChild(makeTable(doc, heads, rows, {
      id: 'gradeMatrixTable',
      attrs: { 'data-dim': 'group', 'data-basis': 'earned' },
      emptyText: model.attempts.length ? '暂无已获得学分数据' : '尚未载入历次成绩，读取后统计各学期与课程群已修学分',
      foot: tfoot,
    }));
    frag.appendChild(el(doc, 'p', {
      className: 'gv-note gv-limit-estimate',
      text: termLimitEstimateText(model),
      attrs: { 'data-term-credit-estimate': '1' },
    }));
    return frag;
  }

  function renderProgram(doc, model, ctx) {
    const frag = doc.createDocumentFragment();
    const p = model.programInfo;
    if (!model.hasProgram) {
      frag.appendChild(missingBanner(doc, '当前未关联培养方案：方案课程历史修读对照缺项（不以 0 或推测值冒充）。取得培养方案后本表自动关联；各课程群学分要求与选课缺口在「未来规划」页核对。'));
      frag.appendChild(statChips(doc, [
        { label: '方案内课程', value: MISSING_TEXT, missing: true },
        { label: '已通过', value: MISSING_TEXT, missing: true },
        { label: '待重修', value: MISSING_TEXT, missing: true },
        { label: '待修', value: MISSING_TEXT, missing: true },
      ]));
      frag.appendChild(makeTable(doc, ['项目', '内容'], [
        ['方案课程历史修读对照', MISSING_TEXT],
        ['逐课程群学分要求与选课缺口', '已移至「未来规划」页核对'],
      ].map(([k, v]) => el(doc, 'tr', {}, [
        el(doc, 'td', { text: k }), el(doc, 'td', { className: 'gv-missing-cell', text: v }),
      ])), { id: 'gradeProgramSummaryTable' }));
      return frag;
    }

    const planCourses = p.planCourses;
    const countStatus = status => planCourses ? planCourses.filter(c => c.status === status).length : null;
    const statusClass = s => s === '已通过' ? 'gv-ok-text'
      : (s === '需重修' || s === '待重修' ? 'gv-bad-text' : (s === '已选' ? 'gv-info-text' : 'gv-warn-text'));
    const chips = [
      { label: '方案内课程', value: planCourses ? planCourses.length + ' 门' : '缺项（未附课程清单）', missing: !planCourses },
      { label: '已通过', value: planCourses ? countStatus('已通过') + ' 门' : MISSING_TEXT, missing: !planCourses },
      { label: '已选', value: planCourses ? countStatus('已选') + ' 门' : MISSING_TEXT, missing: !planCourses },
      { label: '需重修', value: planCourses ? (countStatus('需重修') + countStatus('待重修')) + ' 门' : MISSING_TEXT, missing: !planCourses },
      { label: '待修', value: planCourses ? countStatus('待修') + ' 门' : MISSING_TEXT, missing: !planCourses },
    ];
    if (planCourses && countStatus('待核对') > 0) chips.push({ label: '待核对', value: countStatus('待核对') + ' 门' });
    frag.appendChild(statChips(doc, chips));
    if (p.programId) frag.appendChild(el(doc, 'p', { className: 'gv-note', text: '当前关联培养方案：' + p.programId }));
    frag.appendChild(el(doc, 'p', {
      className: 'gv-note',
      attrs: { 'data-history-scope': 'program-courses' },
      text: '本表仅展示培养方案内课程的修读状态与历史结果（优先采用学校学业记录的已通过/已选/需重修状态，缺失时按历次成绩派生）。逐课程群学分要求与未来选课缺口在「未来规划」页核对。',
    }));

    frag.appendChild(el(doc, 'h4', { className: 'gv-section-title', text: '方案课程修读状态与历史结果' }));
    const courseHeads = ['课程名称', '课程号', '学分', '计划学期', '课程群', '修读状态', '历史修读情况'];
    if (planCourses) {
      const courseRows = planCourses.map(item => el(doc, 'tr', { className: 'gv-plan-course', attrs: { 'data-plan-status': item.status } }, [
        el(doc, 'td', { text: item.name }),
        el(doc, 'td', { text: item.courseCode || '—' }),
        el(doc, 'td', { text: formatCredits(item.credits) }),
        el(doc, 'td', { text: item.term || '—' }),
        el(doc, 'td', { text: item.group || '—' }),
        el(doc, 'td', { text: item.status, className: statusClass(item.status) }),
        el(doc, 'td', { text: item.historySummary }),
      ]));
      frag.appendChild(makeTable(doc, courseHeads, courseRows, { id: 'gradeProgramCourseTable', emptyText: '方案无课程记录', filter: filterOpt(ctx, 'program') }));
    } else {
      frag.appendChild(makeTable(doc, courseHeads, [], {
        id: 'gradeProgramCourseTable',
        emptyText: '缺项：当前培养方案数据未附逐门课程清单，无法展示方案课程历史修读明细；逐课程群要求请在未来规划查看',
        filter: filterOpt(ctx, 'program'),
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
    const winRef = (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : null);
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let model = buildViewModel(options);
    let destroyed = false;
    const state = {
      view: VIEW_DEFS.some(v => v.key === options.initialView) ? options.initialView : 'detail',
      filters: { passed: {}, detail: {}, best: {}, program: {} },
    };
    let panelStats = { all: 0, shown: 0 };
    let pop = null;

    const rootEl = el(doc, 'div', { className: 'grade-views', attrs: { 'data-grade-view': state.view, 'data-filter-count': '0' } });
    const tabList = el(doc, 'div', { className: 'gv-tabs', attrs: { role: 'tablist', 'aria-label': '成绩视图切换' } });
    const filterSummaryEl = el(doc, 'span', { className: 'gv-filter-summary', attrs: { 'data-filter-summary': '1' } });
    const clearFiltersBtn = el(doc, 'button', {
      className: 'gv-clear-filters', text: '清除全部筛选', attrs: { type: 'button', 'data-clear-filters': '1' },
    });
    clearFiltersBtn.hidden = true;
    const filterBar = el(doc, 'div', { className: 'gv-filter-bar' }, [filterSummaryEl, clearFiltersBtn]);
    const panel = el(doc, 'div', { className: 'gv-panel', attrs: { role: 'tabpanel', id: 'gradeViewPanel' } });
    rootEl.append(tabList, filterBar, panel);

    function activeFilterCount(viewKey) {
      return Object.keys(state.filters[viewKey] || {}).length;
    }

    function filtersFor(viewKey) {
      return state.filters[viewKey] || {};
    }

    function closeFilter(restoreFocus = false) {
      if (!pop) return;
      const current = pop;
      pop = null;
      try { current.ac.abort(); } catch (_) {}
      if (current.el.parentNode) current.el.parentNode.removeChild(current.el);
      if (current.anchor && current.anchor.isConnected) current.anchor.setAttribute('aria-expanded', 'false');
      if (restoreFocus && current.anchor && current.anchor.isConnected) {
        try { current.anchor.focus({ preventScroll: true }); } catch (_) {}
      }
    }

    function positionFilter() {
      if (!pop) return;
      if (!pop.anchor.isConnected) { closeFilter(false); return; }
      const rect = pop.anchor.getBoundingClientRect();
      const box = pop.el.getBoundingClientRect();
      const vw = (winRef && winRef.innerWidth) || doc.documentElement.clientWidth || 1024;
      const vh = (winRef && winRef.innerHeight) || doc.documentElement.clientHeight || 768;
      const width = box.width || 280, height = box.height || 300;
      const x = Math.min(Math.max(8, rect.left), Math.max(8, vw - width - 8));
      let y = rect.bottom + 6;
      const bottomFits = y + height <= vh - 8;
      if (!bottomFits && rect.top - height - 6 >= 8) y = rect.top - height - 6;
      else y = Math.min(Math.max(8, y), Math.max(8, vh - height - 8));
      pop.el.setAttribute('data-placement', y >= rect.bottom ? 'bottom' : 'top');
      // CSS 自定义属性经 CSSOM 写入（与 Popconfirm 同一 CSP 安全模式），不触碰内联样式属性文本。
      pop.el.style.setProperty('--gv-fx', Math.round(x) + 'px');
      pop.el.style.setProperty('--gv-fy', Math.round(y) + 'px');
    }

    function focusFilterButton(colIndex) {
      const btn = panel.querySelector('.gv-filter-btn[data-filter-col="' + String(colIndex) + '"]');
      if (btn) { try { btn.focus({ preventScroll: true }); } catch (_) {} }
    }

    function openFilterPopover({ viewKey, colIndex, label, rows, anchor }) {
      if (!anchor || !anchor.isConnected) return;
      if (pop && pop.viewKey === viewKey && pop.colIndex === colIndex) {
        closeFilter(true);
        return;
      }
      closeFilter(false);
      const cellText = (tr, i) => (tr && tr.cells && tr.cells[i]) ? tr.cells[i].textContent : '';
      const values = [...new Set(rows.map(tr => cellText(tr, colIndex)))]
        .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
      const existing = state.filters[viewKey] && state.filters[viewKey][colIndex];
      const draft = new Set(existing ? [...existing].filter(v => values.includes(v)) : values);

      const searchInput = el(doc, 'input', {
        className: 'gv-filter-search',
        attrs: { type: 'search', placeholder: '搜索值', 'aria-label': '搜索筛选值', autocomplete: 'off' },
      });
      const listEl = el(doc, 'div', { className: 'gv-filter-options', attrs: { role: 'group', 'aria-label': '候选值列表' } });
      const countEl = el(doc, 'span', { className: 'gv-filter-selected-count' });
      const ac = new AbortController();

      const box = el(doc, 'div', {
        className: 'gv-filter-pop', attrs: { role: 'dialog', 'aria-modal': 'false', 'aria-label': '列筛选：' + label },
      }, [
        el(doc, 'div', { className: 'gv-filter-pop-head' }, [el(doc, 'strong', { text: '筛选：' + label })]),
        searchInput,
        el(doc, 'div', { className: 'gv-filter-tools' }, [
          el(doc, 'button', { className: 'gv-filter-tool-btn', text: '全选', attrs: { type: 'button', 'data-filter-act': 'all' } }),
          el(doc, 'button', { className: 'gv-filter-tool-btn', text: '清空', attrs: { type: 'button', 'data-filter-act': 'none' } }),
          countEl,
        ]),
        listEl,
        el(doc, 'div', { className: 'gv-filter-foot' }, [
          el(doc, 'button', { className: 'gv-filter-reset', text: '重置本列', attrs: { type: 'button', 'data-filter-act': 'reset' } }),
          el(doc, 'button', { className: 'gv-filter-ok', text: '确定', attrs: { type: 'button', 'data-filter-act': 'ok' } }),
        ]),
      ]);

      const visibleValues = () => {
        const q = searchInput.value.trim().toLowerCase();
        return q ? values.filter(v => (v || '（空白）').toLowerCase().includes(q)) : values;
      };
      const updateCount = () => { countEl.textContent = '已选 ' + draft.size + ' / ' + values.length; };
      const renderOptions = () => {
        const items = visibleValues().map(v => {
          const cb = el(doc, 'input', { className: 'gv-filter-check', attrs: { type: 'checkbox' } });
          cb.value = v;
          cb.checked = draft.has(v);
          cb.addEventListener('change', () => {
            if (cb.checked) draft.add(v); else draft.delete(v);
            updateCount();
          }, { signal: ac.signal });
          return el(doc, 'label', { className: 'gv-filter-opt' }, [
            cb, el(doc, 'span', { className: 'gv-filter-opt-text', text: v || '（空白）', attrs: { title: v || '空白' } }),
          ]);
        });
        if (items.length) listEl.replaceChildren(...items);
        else listEl.replaceChildren(el(doc, 'p', { className: 'gv-filter-no-match', text: '无匹配候选值' }));
        updateCount();
      };

      box.querySelector('[data-filter-act="all"]').addEventListener('click', () => {
        for (const v of visibleValues()) draft.add(v);
        renderOptions();
      }, { signal: ac.signal });
      box.querySelector('[data-filter-act="none"]').addEventListener('click', () => {
        for (const v of visibleValues()) draft.delete(v);
        renderOptions();
      }, { signal: ac.signal });
      box.querySelector('[data-filter-act="reset"]').addEventListener('click', () => {
        if (state.filters[viewKey]) delete state.filters[viewKey][colIndex];
        closeFilter(false);
        renderPanel();
        focusFilterButton(colIndex);
      }, { signal: ac.signal });
      box.querySelector('[data-filter-act="ok"]').addEventListener('click', () => {
        if (!state.filters[viewKey]) state.filters[viewKey] = {};
        if (draft.size === values.length) delete state.filters[viewKey][colIndex];
        else state.filters[viewKey][colIndex] = new Set(draft);
        closeFilter(false);
        renderPanel();
        focusFilterButton(colIndex);
      }, { signal: ac.signal });
      searchInput.addEventListener('input', () => renderOptions(), { signal: ac.signal });

      pop = { viewKey, colIndex, anchor, el: box, ac };
      anchor.setAttribute('aria-expanded', 'true');
      (doc.body || rootEl).appendChild(box);
      renderOptions();
      positionFilter();
      try { searchInput.focus({ preventScroll: true }); } catch (_) {}

      doc.addEventListener('pointerdown', ev => {
        if (!pop || pop.el !== box) return;
        if (box.contains(ev.target) || (anchor.isConnected && anchor.contains(ev.target))) return;
        closeFilter(false);
      }, { capture: true, signal: ac.signal });
      (winRef || doc).addEventListener('keydown', ev => {
        if (!pop || pop.el !== box || ev.key !== 'Escape') return;
        ev.preventDefault();
        ev.stopPropagation();
        closeFilter(true);
      }, { capture: true, signal: ac.signal });
      if (winRef) winRef.addEventListener('resize', positionFilter, { signal: ac.signal });
      doc.addEventListener('scroll', positionFilter, { capture: true, signal: ac.signal });
    }

    const ctx = {
      filtersFor,
      openFilter: openFilterPopover,
      reportStats: (all, shown) => { panelStats = { all, shown }; },
    };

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
      closeFilter(false);
      rootEl.setAttribute('data-grade-view', state.view);
      renderTabs();
      panel.setAttribute('aria-labelledby', 'gradeViewTab-' + state.view);
      panelStats = { all: 0, shown: 0 };
      let content;
      switch (state.view) {
        case 'passed': content = renderPassed(doc, model, ctx); break;
        case 'best': content = renderBest(doc, model, ctx); break;
        case 'matrix': content = renderMatrix(doc, model, ctx); break;
        case 'program': content = renderProgram(doc, model, ctx); break;
        default: content = renderDetail(doc, model, ctx); break;
      }
      panel.replaceChildren(content);
      const count = activeFilterCount(state.view);
      rootEl.setAttribute('data-filter-count', String(count));
      filterSummaryEl.textContent = count
        ? '已筛选：显示 ' + panelStats.shown + ' / 共 ' + panelStats.all + ' 行'
        : '共 ' + panelStats.all + ' 行';
      clearFiltersBtn.hidden = count === 0;
    }

    function showView(key, focusTab = false) {
      if (!VIEW_DEFS.some(v => v.key === key)) return;
      state.view = key;
      closeFilter(false);
      renderPanel();
      if (focusTab) tabButtons.get(key)?.focus();
    }

    const listenerOpts = controller ? { signal: controller.signal } : undefined;
    clearFiltersBtn.addEventListener('click', () => {
      state.filters[state.view] = {};
      closeFilter(false);
      renderPanel();
    }, listenerOpts);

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
          progress: next.progress !== undefined ? next.progress : model.progress,
          creditSummary: next.creditSummary !== undefined ? next.creditSummary : model.creditSummary,
          selectedCourses: next.selectedCourses !== undefined ? next.selectedCourses : model.selectedCourses,
          termCreditLimits: next.termCreditLimits !== undefined ? next.termCreditLimits : model.termCreditLimits,
          creditLimits: next.creditLimits !== undefined ? next.creditLimits : null,
        });
        closeFilter(false);
        renderPanel();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        closeFilter(false);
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
    normalizeCourse,
    courseKeyOf,
    sameCourseIdentity,
    buildViewModel,
    buildMatrix,
    summarizeProgramRequirements,
    render,
    _internal: { passStateOf, gpaInfoOf, requirementMatch, courseKeyOf, sameCourseIdentity, normalizeCourse, displayGroupOf },
  };
});
