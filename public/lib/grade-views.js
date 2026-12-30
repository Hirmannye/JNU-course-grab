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

  function categoryOf(item) { return text(item && item.category); }
  function groupOf(item) { return text(item && item.group); }
  function displayGroupOf(item) {
    const g = groupOf(item);
    if (g) return g;
    const c = categoryOf(item);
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
    const groups = Array.isArray(match.group) ? match.group.map(text).filter(Boolean) : [];
    const codes = Array.isArray(match.courseCode) ? match.courseCode.map(text).filter(Boolean) : [];
    if (!cats.length && !groups.length && !codes.length) return false;
    if (cats.length && !cats.includes(categoryOf(item))) return false;
    if (groups.length) {
      const g = groupOf(item);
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

  // 学期 × 真实课程群已修学分：只统计已获得学分，每门通过课在首次通过学期计一次，群缺失回退标准课程群类别后单列「未标注课程群」。
  function buildMatrix(passedRowsInput) {
    const passedRows = Array.isArray(passedRowsInput) ? passedRowsInput : [];
    const weights = new Map();
    const termMap = new Map();
    for (const row of passedRows) {
      const g = groupOf(row.attempt) || row.group || displayGroupOf(row.attempt) || UNLABELED_GROUP;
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
      byGroupPassed,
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

  function renderPassed(doc, model) {
    const frag = doc.createDocumentFragment();
    const hasAttempts = model.attempts.length > 0;
    if (!hasAttempts) {
      frag.appendChild(el(doc, 'p', { className: 'gv-note gv-warn-text', attrs: { 'data-attempts-missing': '1' },
        text: '尚未载入历次成绩明细，已通过门数与学分暂不以 0 冒充；学校学业完成已修总学分请见上方「学业完成情况」汇总，点「历次成绩查询」或「本地学业存档」读取成绩后本表自动更新。' }));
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
    frag.appendChild(makeTable(doc, heads, rows, { id: 'gradePassedTable', emptyText: hasAttempts ? '暂无已通过课程' : '尚未载入历次成绩，读取后显示已通过课程' }));

    const summaryFoot = () => el(doc, 'tfoot', {}, [el(doc, 'tr', {}, [
      el(doc, 'th', { text: '合计', attrs: { scope: 'row' } }),
      el(doc, 'td', { text: String(model.passedRows.length) }),
      el(doc, 'td', { text: formatCredits(model.passedCredits) }),
    ])]);
    if (!hasAttempts) return frag;
    frag.appendChild(el(doc, 'p', { className: 'gv-note', text: '下列三表为同一批去重已通过课程的不同分组视角，各自合计均等于去重已通过总学分（' + formatCredits(model.passedCredits) + ' 学分），请勿把三张表再次相加。' }));
    frag.appendChild(el(doc, 'div', { className: 'gv-summary-grid' }, [
      el(doc, 'section', { className: 'gv-subcard' }, [
        el(doc, 'h4', { text: '分学期已通过汇总' }),
        makeTable(doc, ['学期', '已通过门数', '已通过学分'], model.byTermPassed.map(t => el(doc, 'tr', {}, [
          el(doc, 'td', { text: t.term }), el(doc, 'td', { text: String(t.courses) }), el(doc, 'td', { text: formatCredits(t.credits) }),
        ])), { id: 'gradeTermSummaryTable', emptyText: '暂无数据', foot: model.byTermPassed.length ? summaryFoot() : null }),
      ]),
      el(doc, 'section', { className: 'gv-subcard' }, [
        el(doc, 'h4', { text: '课程群已通过汇总' }),
        makeTable(doc, ['课程群', '已通过门数', '已通过学分'], model.byGroupPassed.map(c => el(doc, 'tr', {}, [
          el(doc, 'td', { text: c.name }), el(doc, 'td', { text: String(c.courses) }), el(doc, 'td', { text: formatCredits(c.credits) }),
        ])), { id: 'gradeGroupSummaryTable', emptyText: '暂无数据', foot: model.byGroupPassed.length ? summaryFoot() : null }),
      ]),
      el(doc, 'section', { className: 'gv-subcard' }, [
        el(doc, 'h4', { text: '课程类别已通过汇总' }),
        makeTable(doc, ['课程类别', '已通过门数', '已通过学分'], model.byCategoryPassed.map(c => el(doc, 'tr', {}, [
          el(doc, 'td', { text: c.name }), el(doc, 'td', { text: String(c.courses) }), el(doc, 'td', { text: formatCredits(c.credits) }),
        ])), { id: 'gradeCategorySummaryTable', emptyText: '暂无数据', foot: model.byCategoryPassed.length ? summaryFoot() : null }),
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
        normalizeTerm(item.term) || item.term, codeOf(item), item.courseName, item.category || displayGroupOf(item),
        item.credits, text(item.score) || (text(item.gpa) ? '绩点 ' + item.gpa : '—'), passTextOf(item),
      ];
      return el(doc, 'tr', { className: 'gv-detail-row' }, values.map(value => el(doc, 'td', { text: value === '' || value === undefined || value === null ? '—' : value })));
    });
    frag.appendChild(makeTable(doc, heads, rows, { id: 'gradeHistoryTable', emptyText: model.attempts.length ? '暂无成绩记录' : '尚未载入历次成绩，点上方「历次成绩查询」或「本地学业存档」读取' }));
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
    frag.appendChild(makeTable(doc, heads, rows, { id: 'gradeBestTable', emptyText: model.attempts.length ? '暂无成绩记录' : '尚未载入历次成绩，读取后按课程身份推算最好成绩' }));
    return frag;
  }

  function renderMatrix(doc, model) {
    const frag = doc.createDocumentFragment();
    const mat = model.matrix;
    frag.appendChild(el(doc, 'p', {
      className: 'gv-note',
      text: '同一课程身份只在首次通过的学期计入学分；列按真实课程群（如基础必修课、基础选修课）统计。',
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
      emptyText: model.attempts.length ? '暂无已获得学分数据' : '尚未载入历次成绩，读取后统计各学期与课程群已修学分',
      foot: mat.rows.length ? tfoot : null,
    }));
    return frag;
  }

  function renderProgram(doc, model) {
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
      frag.appendChild(makeTable(doc, courseHeads, courseRows, { id: 'gradeProgramCourseTable', emptyText: '方案无课程记录' }));
    } else {
      frag.appendChild(makeTable(doc, courseHeads, [], {
        id: 'gradeProgramCourseTable',
        emptyText: '缺项：当前培养方案数据未附逐门课程清单，无法展示方案课程历史修读明细；逐课程群要求请在未来规划查看',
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
