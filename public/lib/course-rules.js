/*
 * 选班与核验共用的纯规则模块（浏览器 window.CourseRules 与 Node require 共用）。
 * 选课规则统一实现：容量/容量未知、同课互斥、结果精确核验与失败分类。
 * MIT License（本仓库派生部分同样保留原仓库 MIT 许可）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CourseRules = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CANDIDATE_STATUS = ['待修', '待重修'];
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  // v1 tasks and presets store watch/rush, including data read by older clients.
  function storedTaskMode(value) {
    if (typeof value !== 'string') return null;
    const mode = value.trim().toLowerCase();
    if (mode === 'snip' || mode === 'watch') return 'watch';
    if (mode === 'garb' || mode === 'rush') return 'rush';
    return null;
  }

  function taskModeName(value) {
    const mode = storedTaskMode(value);
    if (!mode) return null;
    return mode === 'rush' ? 'garb' : 'snip';
  }

  function sstr(v) { return v == null ? '' : String(v); }
  function truthy(v) { return v === true || v === 1 || v === '1' || v === 'true'; }
  function normalizeName(name) {
    return sstr(name).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  }
  function courseKey(name, credits) { return normalizeName(name) + '#' + Number(credits); }
  function maskAccountId(accountId) {
    const s = sstr(accountId);
    if (!s) return '(未填写)';
    if (s.length <= 3) return '***';
    if (s.length <= 6) return '***' + s.slice(-2);
    return s.slice(0, 2) + '****' + s.slice(-2);
  }
  function isValidCredit(c) { return typeof c === 'number' && Number.isFinite(c) && c > 0; }

  function validateCourseItem(item, label, onlyFive) {
    const errors = [];
    const p = label || '课程';
    if (!isObj(item)) return [p + ' 必须是对象'];
    if (typeof item.name !== 'string' || !item.name.trim()) errors.push(p + ' 课程名必须非空');
    if (!isValidCredit(item.credits)) errors.push(p + ' 学分必须是大于 0 的数字');
    if (typeof item.category !== 'string') errors.push(p + ' 课程类别必须是字符串');
    if (typeof item.group !== 'string') errors.push(p + ' 课程组必须是字符串');
    if (CANDIDATE_STATUS.indexOf(item.status) === -1) errors.push(p + ' 状态须为 待修 或 待重修');
    if (onlyFive) {
      for (const k of Object.keys(item)) {
        if (['name', 'credits', 'category', 'group', 'status'].indexOf(k) === -1) errors.push(p + ' 含非清单字段：' + k);
      }
    }
    return errors;
  }

  function cleanCourse(c) {
    const out = { name: c.name.trim(), credits: c.credits, category: c.category, group: c.group, status: c.status };
    if (typeof c.courseNumber === 'string' && c.courseNumber.trim()) out.courseNumber = c.courseNumber.trim();
    if (typeof c.weight === 'number' && Number.isFinite(c.weight)) out.weight = c.weight;
    return out;
  }

  function validateCourseList(payload) {
    if (!isObj(payload)) return { ok: false, errors: ['清单必须是 JSON 对象'], courses: [] };
    const errors = [];
    if (payload.schemaVersion !== 1) errors.push('清单 schemaVersion 必须为 1');
    if (payload.kind !== 'course-list' && payload.kind !== 'credit-plan') {
      errors.push('清单 kind 必须为 course-list（或 credit-plan）');
    }
    if (!Array.isArray(payload.courses)) return { ok: false, errors: errors.concat('清单 courses 必须是数组'), courses: [] };
    const kind = payload.kind;
    const courses = [];
    const seen = new Map();
    payload.courses.forEach((item, i) => {
      if (kind === 'credit-plan' && isObj(item) && item.status === '已通过') return;
      const errs = validateCourseItem(item, 'courses[' + i + ']', kind === 'course-list');
      errors.push.apply(errors, errs);
      if (errs.length) return;
      const k = courseKey(item.name, item.credits);
      if (seen.has(k)) errors.push('courses[' + i + '] 与 courses[' + seen.get(k) + '] 重复（规范化名称+学分相同）');
      else {
        seen.set(k, i);
        courses.push(kind === 'course-list' ? {
          name: item.name.trim(), credits: item.credits, category: item.category, group: item.group, status: item.status,
        } : cleanCourse(item));
      }
    });
    return { ok: errors.length === 0, errors, courses };
  }

  function previewCourseList(currentCourses, payload) {
    const parsed = validateCourseList(payload);
    if (!parsed.ok) return { ok: false, errors: parsed.errors };
    const oldList = Array.isArray(currentCourses) ? currentCourses : [];
    const oldMap = new Map(oldList.map((c) => [courseKey(c.name, c.credits), c]));
    const newMap = new Map(parsed.courses.map((c) => [courseKey(c.name, c.credits), c]));
    const added = [], removed = [], unchanged = [], changed = [];
    for (const c of parsed.courses) {
      const k = courseKey(c.name, c.credits);
      if (!oldMap.has(k)) added.push(c);
      else {
        const o = oldMap.get(k);
        if (o.category !== c.category || o.group !== c.group || o.status !== c.status) changed.push({ before: o, after: c });
        else unchanged.push(c);
      }
    }
    for (const c of oldList) if (!newMap.has(courseKey(c.name, c.credits))) removed.push(c);
    const removedNames = new Set(removed.map((c) => normalizeName(c.name)));
    return {
      ok: true, errors: [], courses: parsed.courses, added, removed, unchanged, changed,
      removedNames: Array.from(removedNames),
      summary: { added: added.length, removed: removed.length, unchanged: unchanged.length, changed: changed.length },
    };
  }

  // ---------- 排课与冲突（与旧 schedule.js 同规则） ----------
  const DAY_NAMES = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const SEG_RE = /((?:第\s*)?\d+(?:\s*[-~—至]\s*\d+)?\s*(?:单|双)?\s*周(?:\s*[（(][^)）]{0,10}[)）])?(?:\s*[,，、]\s*(?:第\s*)?\d+(?:\s*[-~—至]\s*\d+)?\s*(?:单|双)?\s*周(?:\s*[（(][^)）]{0,10}[)）])?)*)\s*((?:星期|周)[一二三四五六日天])/g;
  const WEEK_RE = /(?:第\s*)?(\d+)(?:\s*[-~—至]\s*(\d+))?\s*(单|双)?\s*周(?:\s*[（(]([^)）]{0,10})[)）])?/g;

  function addRange(set, a, b, min, max) {
    let lo = a, hi = b;
    if (hi < lo) { lo = b; hi = a; }
    for (let i = Math.max(min, lo); i <= Math.min(max, hi); i++) set.add(i);
  }

  function parseWeeks(text) {
    const set = new Set();
    const re = new RegExp(WEEK_RE.source, 'g');
    let m;
    while ((m = re.exec(text)) !== null) {
      const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
      const parity = (m[3] || '') + (m[4] || '');
      const odd = parity.indexOf('单') !== -1, even = parity.indexOf('双') !== -1;
      for (let w = Math.max(1, a); w <= Math.min(30, b); w++) {
        if (odd && w % 2 === 0) continue;
        if (even && w % 2 === 1) continue;
        set.add(w);
      }
    }
    return Array.from(set).sort((x, y) => x - y);
  }

  function parsePeriods(token) {
    const set = new Set();
    if (!token || token.indexOf('节') === -1) return [];
    const re = /第\s*(\d+)\s*节\s*[-~—至]\s*第\s*(\d+)\s*节|第?\s*(\d+)(?:\s*[-~—至]\s*(\d+))?\s*节/g;
    let m;
    while ((m = re.exec(token)) !== null) {
      const a = Number(m[1] || m[3]);
      const b = m[2] ? Number(m[2]) : (m[4] ? Number(m[4]) : a);
      addRange(set, a, b, 1, 16);
    }
    return Array.from(set).sort((x, y) => x - y);
  }

  function parseTeachingPlace(text) {
    const raw = sstr(text).trim();
    if (!raw) return { ok: false, raw, meetings: [], reason: '上课时间文本为空，需人工复核' };
    const cleaned = raw.replace(/###/g, '周,').replace(/\*\*\*/g, '),');
    const re = new RegExp(SEG_RE.source, 'g');
    const segs = [];
    let m;
    while ((m = re.exec(cleaned)) !== null) segs.push({ index: m.index, length: m[0].length, weeksText: m[1], dayText: m[2] });
    const meetings = [];
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const after = seg.index + seg.length;
      const next = i + 1 < segs.length ? segs[i + 1].index : cleaned.length;
      const rest = cleaned.slice(after, next).replace(/^\s+/, '').slice(0, 30);
      const periods = parsePeriods(rest);
      const weeks = parseWeeks(seg.weeksText);
      const dayChar = seg.dayText.slice(-1);
      const day = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 }[dayChar] || 0;
      if (weeks.length && periods.length && day) meetings.push({ day, weeks, periods });
    }
    if (!meetings.length) return { ok: false, raw, meetings: [], reason: '无法解析周次、星期或节次，需人工复核' };
    return { ok: true, raw, meetings, reason: '' };
  }

  function hasOverlap(a, b) {
    for (const x of a || []) if ((b || []).indexOf(x) !== -1) return true;
    return false;
  }

  function findTimeConflict(meetingsA, meetingsB) {
    for (const x of meetingsA || []) {
      for (const y of meetingsB || []) {
        if (x.day !== y.day || !hasOverlap(x.weeks, y.weeks) || !hasOverlap(x.periods, y.periods)) continue;
        const periods = x.periods.filter((p) => y.periods.indexOf(p) !== -1);
        const weeks = x.weeks.filter((w) => y.weeks.indexOf(w) !== -1);
        return {
          day: x.day, periods, weeks,
          desc: DAY_NAMES[x.day] + ' 第' + periods[0] + (periods.length > 1 ? '-' + periods[periods.length - 1] : '') + '节',
        };
      }
    }
    return null;
  }

  function parseBeijingTime(value) {
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : NaN;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'string') return NaN;
    const s = value.trim();
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i.exec(s);
    if (!m) return NaN;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const h = Number(m[4]), mi = Number(m[5]), sec = m[6] ? Number(m[6]) : 0;
    const millis = m[7] ? Number((m[7] + '00').slice(0, 3)) : 0;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h < 0 || h > 23 || mi < 0 || mi > 59 || sec < 0 || sec > 59) return NaN;
    const check = new Date(Date.UTC(y, mo - 1, d));
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return NaN;
    let offsetMinutes = 480;
    if (m[8]) {
      const tz = m[8].toUpperCase();
      if (tz === 'Z') offsetMinutes = 0;
      else {
        const digits = tz.slice(1).replace(':', '');
        const oh = Number(digits.slice(0, 2)), om = Number(digits.slice(2, 4));
        if (oh > 23 || om > 59) return NaN;
        offsetMinutes = (tz[0] === '-' ? -1 : 1) * (oh * 60 + om);
      }
    }
    return Date.UTC(y, mo - 1, d, h, mi, sec, millis) - offsetMinutes * 60000;
  }

  function normalizeTimeString(value) {
    const ms = parseBeijingTime(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
  }

  function normalizeTimeField(value) {
    if (typeof value !== 'string') return '';
    const text = value.trim();
    return text && normalizeTimeString(text) ? text : '';
  }

  function normalizeIsMajor(value, type) {
    const raw = sstr(value).trim();
    if (raw) return raw;
    const t = sstr(type).trim().toUpperCase();
    if (t) return t === 'FXKC' ? '0' : '1';
    return '';
  }

  // ---------- 候选规范化与课程/教学班匹配 ----------
  function normalizeCandidateRow(raw) {
    const id = sstr(raw.teachingClassId || raw.teachingClassID || raw.id);
    const creditRaw = raw.credit ?? raw.credits;
    const creditNum = creditRaw === '' || creditRaw == null ? NaN : Number(creditRaw);
    const place = sstr(raw.teachingPlace || raw.place || raw.classTime);
    const parsed = raw.meetings ? { ok: true, meetings: raw.meetings, reason: '' } : parseTeachingPlace(place);
    let peopleVal;
    for (const v of [raw.numberOfFirstVolunteer, raw.firstVolunteer, raw.numberOfSelected, raw.people, raw.selectedNumber]) {
      if (v !== undefined && v !== null && String(v).trim() !== '') { peopleVal = v; break; }
    }
    const peopleKnown = raw.peopleKnown !== false && peopleVal !== undefined;
    const capacity = sstr(raw.capacity === '' || raw.capacity == null ? raw.classCapacity : raw.capacity).trim();
    const capacityKnown = raw.capacityKnown !== false && capacity !== '';
    const teachingClassType = sstr(raw.teachingClassType || raw.queryType || '');
    const queryType = sstr(raw.queryType || teachingClassType);
    const testClasses = [];
    for (const t of raw.testClasses || []) {
      const tid = sstr(t.testTeachingClassId || t.testTeachingClassID || t.teachingClassId || t.teachingClassID || t.id || t.value);
      if (tid) testClasses.push({ testTeachingClassId: tid, name: sstr(t.name || tid), teacherName: sstr(t.teacherName || t.teacher), teachingPlace: sstr(t.teachingPlace) });
    }
    const singleTest = sstr(raw.testTeachingClassId || raw.testTeachingClassID || raw.testId);
    if (singleTest && !testClasses.some((t) => t.testTeachingClassId === singleTest)) {
      testClasses.push({ testTeachingClassId: singleTest, name: singleTest, teacherName: '', teachingPlace: '' });
    }
    const hasTest = testClasses.length > 0 || truthy(raw.hasTest) || !!singleTest;
    return {
      id,
      teachingClassId: id,
      courseNumber: sstr(raw.courseNumber),
      courseName: sstr(raw.courseName || raw.name),
      teacherName: sstr(raw.teacherName || raw.teacher),
      credit: creditRaw != null ? creditRaw : '',
      creditNum,
      teachingPlace: place,
      meetings: parsed.ok ? parsed.meetings : [],
      timeOk: parsed.ok,
      timeIssue: parsed.ok ? '' : parsed.reason,
      hasTest,
      testTeachingClassId: singleTest,
      testClasses,
      capacity: capacityKnown ? capacity : '',
      capacityKnown,
      capacityText: sstr(raw.capacityText),
      people: peopleKnown ? sstr(peopleVal) : '',
      peopleKnown,
      isFull: truthy(raw.isFull),
      alreadySelected: truthy(raw.alreadySelected) || truthy(raw.selected) || truthy(raw.isChoose),
      isConflict: truthy(raw.isConflict),
      canSelect: raw.canSelect === undefined || raw.canSelect === '' ? true : (raw.canSelect === true || raw.canSelect === '1' || raw.canSelect === 'true'),
      disabled: truthy(raw.disabled),
      batchCode: sstr(raw.batchCode),
      teachingClassType,
      queryType,
      submitType: sstr(raw.submitType || (queryType === 'FLQXKC' ? 'QXKC' : queryType)),
      typeCode: sstr(raw.typeCode),
      campus: sstr(raw.campus).trim(),
      isMajor: normalizeIsMajor(raw.isMajor, teachingClassType || queryType),
      beginTime: normalizeTimeField(raw.beginTime || raw.batchBeginTime),
      endTime: normalizeTimeField(raw.endTime),
      serverTime: normalizeTimeField(raw.serverTime),
      term: sstr(raw.term),
    };
  }

  function expandCatalogRows(row, index) {
    if (!isObj(row) || row.tcList === undefined) return [row];
    if (!Array.isArray(row.tcList)) throw new Error('第 ' + (index + 1) + ' 条 tcList 必须为数组');
    return row.tcList.map(section => {
      if (!isObj(section)) throw new Error('第 ' + (index + 1) + ' 条教学班格式错误');
      const merged = { ...section };
      for (const key of ['courseNumber', 'courseName', 'teacherName', 'credit', 'credits', 'batchCode', 'teachingClassType', 'typeCode', 'campus', 'isMajor', 'beginTime', 'endTime', 'serverTime']) {
        if (merged[key] == null || merged[key] === '') merged[key] = row[key];
      }
      return merged;
    });
  }

  function parseCatalog(data) {
    if (data?.kind !== undefined && (data.kind !== 'course-catalog' || data.schemaVersion !== 1)) {
      throw new Error('请选择 course-catalog v1 教学班目录');
    }
    const source = Array.isArray(data) ? data : data?.rows ?? data?.dataList;
    if (!Array.isArray(source)) throw new Error('需要教学班数组或含 rows、dataList 的对象');
    if (data.complete === false || data.truncated || data.missingPages?.length || data.duplicatePages?.length || data.incompleteReasons?.length) {
      throw new Error('目录不完整，请补齐后再导入');
    }
    const rows = source.flatMap(expandCatalogRows);
    if (!rows.length) throw new Error('目录中没有教学班');
    const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
    const type = data.teachingClassType || data.type;
    return rows.map((row, index) => {
      const error = new Error('第 ' + (index + 1) + ' 条请核对课程名、学分、课程号、班号和实验班');
      if (!isObj(row) || !validId(row.courseNumber) || !validId(row.teachingClassId ?? row.teachingClassID ?? row.id)) throw error;
      if (data.batchCode && row.batchCode && row.batchCode !== data.batchCode) throw new Error('第 ' + (index + 1) + ' 条批次与目录不符');
      if (data.term && row.term && row.term !== data.term) throw new Error('第 ' + (index + 1) + ' 条学期与目录不符');
      const singleTest = row.testTeachingClassId || row.testTeachingClassID || row.testId;
      if (singleTest != null && singleTest !== '' && !validId(singleTest)) throw error;
      const tests = row.testClasses ?? row.testClassList ?? row.testList ?? [];
      if (!Array.isArray(tests) || tests.some(t => !isObj(t) || !validId(t.testTeachingClassId ?? t.testTeachingClassID ?? t.teachingClassId ?? t.teachingClassID ?? t.id ?? t.value))) throw error;
      const candidate = normalizeCandidateRow({
        ...row, meetings: null, testClasses: tests,
        batchCode: row.batchCode || data.batchCode,
        teachingClassType: row.teachingClassType || type,
        typeCode: row.typeCode || data.typeCode,
        term: row.term || data.term,
        campus: row.campus || data.campus,
        isMajor: row.isMajor ?? data.isMajor,
        beginTime: row.beginTime ?? data.beginTime,
        endTime: row.endTime ?? data.endTime,
        serverTime: row.serverTime ?? data.serverTime,
      });
      if (!candidate.courseName.trim() || !isValidCredit(candidate.creditNum)) throw error;
      return candidate;
    });
  }

  function matchCourseToCandidates(courseItem, rawCandidates, meta) {
    const m = meta || {};
    const candidatesAll = (rawCandidates || []).map((r) => r && r.timeOk !== undefined ? r : normalizeCandidateRow(r))
      .filter((r) => (!m.batchCode || !r.batchCode || r.batchCode === m.batchCode) &&
        (!m.teachingClassType || r.teachingClassType === m.teachingClassType));
    const cn = sstr(courseItem.courseNumber).trim();
    let candidates = [];
    let matchBy = '';
    let courseNumberMissed = false;
    if (cn) {
      candidates = candidatesAll.filter((r) => r.courseNumber === cn);
      if (candidates.length) matchBy = 'courseNumber';
      else {
        courseNumberMissed = true;
        candidates = candidatesAll.filter((r) => normalizeName(r.courseName) === normalizeName(courseItem.name) &&
          Number.isFinite(r.creditNum) && r.creditNum === Number(courseItem.credits));
        matchBy = candidates.length ? 'name+credits(fallback)' : 'courseNumber';
      }
    } else {
      candidates = candidatesAll.filter((r) => normalizeName(r.courseName) === normalizeName(courseItem.name) &&
        Number.isFinite(r.creditNum) && r.creditNum === Number(courseItem.credits));
      matchBy = 'name+credits';
    }
    const incomplete = m.catalogComplete === false;
    let status = 'ok';
    if (!candidates.length && incomplete) status = 'incomplete';
    else if (!candidates.length) status = 'missing';
    else if (candidates.length > 1) status = 'multiple';
    return { course: courseItem, status, matchBy, courseNumberMissed, incomplete, candidates, count: candidates.length };
  }

  // ---------- 预检：同课互斥、精确身份、已选/冲突/不可选/时间解析 ----------
  function preflightPlanTargets(targets, opts) {
    const o = opts || {};
    const blockers = [];
    const selected = o.selectedCourses || [];
    const selectedKeys = new Set(selected.map((s) => sstr(s.teachingClassId || s.id)));
    const selectedNumbers = new Set(selected.map((s) => sstr(s.courseNumber)).filter(Boolean));
    const seenCourseNumbers = new Map();
    const prepared = [];
    const limit = o.maxBlockers || Infinity;

    for (const t of targets || []) {
      if (blockers.length >= limit) return { ok: false, blockers: blockers.slice(0, limit) };
      const label = (t.courseName || t.courseNumber || '') + '（班 ' + (t.teachingClassId || '') + '）';
      if (!t.teachingClassId) blockers.push({ code: 'missing_class_id', teachingClassId: '', message: label + ' 缺少教学班号' });
      const cn = sstr(t.courseNumber);
      if (cn) {
        if (seenCourseNumbers.has(cn)) {
          blockers.push({
            code: 'same_course_mutex',
            teachingClassId: t.teachingClassId,
            message: `同课互斥：课程号 ${cn} 同时指向多个班号（${seenCourseNumbers.get(cn)} 与 ${t.teachingClassId}），每次执行只允许一个确认班`,
          });
        } else seenCourseNumbers.set(cn, t.teachingClassId);
        if (selectedNumbers.has(cn) && !o.allowAlreadySelectedCourse) {
          blockers.push({ code: 'course_already_selected', teachingClassId: t.teachingClassId, message: `${label} 课程号已在已选结果中` });
        }
      }
      if (selectedKeys.has(sstr(t.teachingClassId))) {
        blockers.push({ code: 'already_selected', teachingClassId: t.teachingClassId, message: `${label} 已在已选结果中` });
      }
      if (truthy(t.alreadySelected) || truthy(t.selected)) {
        blockers.push({ code: 'already_selected', teachingClassId: t.teachingClassId, message: `${label} 标记为已选，不可加入或重复执行` });
      }
      if (t.isConflict || t.canSelect === false || t.disabled === true) {
        blockers.push({ code: 'not_selectable', teachingClassId: t.teachingClassId, message: `${label} 教务标记不可选或冲突` });
      }
      if (t.hasTest && !t.testTeachingClassId) {
        blockers.push({ code: 'missing_test_class', teachingClassId: t.teachingClassId, message: `${label} 含实验班但未由本人确认具体实验班` });
      }
      const parsed = t.meetings ? { ok: true, meetings: t.meetings } : parseTeachingPlace(t.teachingPlace);
      const meetings = parsed.ok ? parsed.meetings : [];
      if (!parsed.ok) blockers.push({ code: 'time_unparseable', teachingClassId: t.teachingClassId, message: `${label} 上课时间无法解析，需人工复核` });
      for (const s of selected) {
        const sp = s.meetings ? { ok: true, meetings: s.meetings } : (s.teachingPlace ? parseTeachingPlace(s.teachingPlace) : { ok: false });
        if (!sp.ok) continue;
        const c = findTimeConflict(meetings, sp.meetings);
        if (c) blockers.push({ code: 'time_conflict', teachingClassId: t.teachingClassId, message: `${label} 与已选课程「${s.courseName || s.courseNumber || s.teachingClassId}」时间冲突（${c.desc}）` });
      }
      prepared.push({ t, meetings });
    }

    for (let i = 0; i < prepared.length; i++) {
      for (let j = i + 1; j < prepared.length; j++) {
        if (blockers.length >= limit) return { ok: false, blockers: blockers.slice(0, limit) };
        const a = prepared[i], b = prepared[j];
        if (sstr(a.t.teachingClassId) && sstr(a.t.teachingClassId) === sstr(b.t.teachingClassId)) continue;
        const c = findTimeConflict(a.meetings, b.meetings);
        if (c) {
          blockers.push({ code: 'time_conflict', teachingClassId: a.t.teachingClassId, message: `计划内目标时间冲突：${a.t.teachingClassId} 与 ${b.t.teachingClassId}（${c.desc}）` });
        }
      }
    }
    if (o.catalogComplete === false) {
      blockers.push({ code: 'catalog_incomplete', teachingClassId: '', message: '课程目录存在截断/缺页/重复页，未证明完整，先补齐信息再执行' });
    }
    return { ok: blockers.length === 0, blockers };
  }

  // ---------- 提交/核验/退避分类 ----------
  function classifyFailure(code, msg, opts) {
    const c = sstr(code);
    const m = sstr(msg).replace(/\s+/g, ' ');
    const o = opts || {};
    if (o.uncertain || c === 'NETWORK' || c === 'TIMEOUT' || /未在.*确认|请求超时|网络中断|连接中断/i.test(m)) return 'ambiguous';
    if (c === '302' || /登录状态失效|Session 失效|重新登录|未登录|统一认证/i.test(m)) return 'auth';
    if (/学分.{0,16}(上限|限制|超过)|超过.{0,10}学分上限/i.test(m)) return 'credit_limit';
    if (c === '429' || /请求过于频繁|限流|稍后重试/i.test(m)) return 'rate_limit';
    if (/已满|人数已满|容量已满|没有余量|无余量/.test(m)) return 'full';
    if (/未开放|尚未开放|不在选课开放时间|时间未到/.test(m)) return 'not_open';
    if (/不可选|冲突|不符合|无权限|受限|参数错误|非法|不能选|不允许|资格|专业受限/.test(m)) return 'permanent';
    return 'temporary';
  }

  function explicitMaxAttempts(course, settings, defaultValue) {
    const fallbackDefault = Number(defaultValue) || 8;
    const taskRaw = course && course.maxAttempts;
    if (taskRaw !== undefined && taskRaw !== null && taskRaw !== '') {
      const taskLimit = Number(taskRaw);
      if (Number.isInteger(taskLimit) && taskLimit >= 1) return taskLimit;
    }
    const s = settings || {};
    const settingLimit = Number(s.maxAttempts);
    if (Number.isInteger(settingLimit) && settingLimit >= 1) {
      if (s.maxAttemptsExplicit === true) return settingLimit;
      if (s.maxAttemptsExplicit === undefined && settingLimit !== fallbackDefault) return settingLimit;
    }
    return null;
  }

  function computeBackoffMs(attempt, opts) {
    const o = opts || {};
    const base = Math.max(100, Number(o.baseBackoffMs) || 1000);
    const max = Math.max(base, Number(o.maxBackoffMs) || 10_000);
    const exp = Math.min(max, base * Math.pow(2, Math.max(0, (attempt || 1) - 1)));
    const retryAfter = Math.max(0, Number(o.retryAfterMs) || 0);
    return Math.max(exp, retryAfter);
  }

  function isExactResultMatch(row, target) {
    if (!row || !target) return false;
    const rt = sstr(row.testTeachingClassId ?? row.testId ?? '');
    const tt = sstr(target.testTeachingClassId || '');
    const rBatch = sstr(row.batchCode || '');
    const tBatch = sstr(target.batchCode || '');
    if (rBatch && tBatch && rBatch !== tBatch) return false;
    return sstr(row.teachingClassId || row.id) === sstr(target.teachingClassId) && rt === tt;
  }

  function hasAnyPending(pendingList, course) {
    return (pendingList || []).some((p) =>
      sstr(p.batchCode) === sstr(course.batchCode) &&
      sstr(p.teachingClassId) === sstr(course.teachingClassId) &&
      sstr(p.testTeachingClassId || '') === sstr(course.testTeachingClassId || ''));
  }

  return {
    CANDIDATE_STATUS,
    storedTaskMode,
    taskModeName,
    UUID_RE,
    isObj,
    sstr,
    truthy,
    normalizeName,
    courseKey,
    maskAccountId,
    validateCourseList,
    previewCourseList,
    parseTeachingPlace,
    findTimeConflict,
    parseBeijingTime,
    normalizeTimeString,
    normalizeIsMajor,
    normalizeCandidateRow,
    parseCatalog,
    matchCourseToCandidates,
    preflightPlanTargets,
    classifyFailure,
    explicitMaxAttempts,
    computeBackoffMs,
    isExactResultMatch,
    hasAnyPending,
  };
});
