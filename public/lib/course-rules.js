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
  const MAX_FALLBACKS = 99;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  // Normalize legacy inputs before storing or exposing a mode.
  function storedTaskMode(value) {
    if (typeof value !== 'string') return null;
    const mode = value.trim().toLowerCase();
    if (mode === 'snip' || mode === 'watch') return 'snip';
    if (mode === 'grab' || mode === 'rush' || mode === 'garb') return 'grab';
    return null;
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

  // 学期统一归一为学校代码 'YYYY-YYYY-N'；只接受字符串/有限数字，布尔/数组/对象不转字符串冒充学期。
  function normalizeTerm(value) {
    const text = typeof value === 'string' ? value.trim() : (typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
    if (!text || text === '未识别学期') return '';
    const summer = /^(\d{4})(?:年?\s*-\s*\d{4})?\s*(?:学年|年)?\s*暑(?:假|期)(?:学期)?$/.exec(text);
    if (summer) return summer[1] + '-' + (Number(summer[1]) + 1) + '-3';
    const cn = /^(\d{4})年?\s*-\s*(\d{4})\s*(?:学年|年)\s*第?\s*(一|二|三|[0-9]+)\s*学期$/.exec(text);
    if (cn) {
      const idx = { 一: '1', 二: '2', 三: '3' }[cn[3]] || String(Number(cn[3]));
      return cn[1] + '-' + cn[2] + '-' + idx;
    }
    const code = /^(\d{4}-\d{4})-0*([1-9]\d*)$/.exec(text);
    return code ? code[1] + '-' + code[2] : text;
  }

  function sameTerm(left, right) {
    const a = normalizeTerm(left);
    const b = normalizeTerm(right);
    return !!a && a === b;
  }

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

  const ROOM_MAX = 40;

  function trimRoom(text) {
    let room = sstr(text).replace(/^[\s,，、;；:：]+/, '').replace(/[\s,，、;；:：]+$/, '');
    for (let guard = 0; guard < 4; guard++) {
      const next = room.replace(/^[（(]\s*([^()（）]*)\s*[)）]$/, '$1').trim();
      if (next === room) break;
      room = next;
    }
    return room.replace(/\s+/g, ' ').trim().slice(0, ROOM_MAX);
  }

  // 教室可能直接紧跟“节”，如“第1、2节A101”。只在节次部分补全省略的“节”。
  function splitPeriodsAndRoom(rest) {
    const end = rest.lastIndexOf('节');
    if (end < 0) return { periods: [], room: '' };
    const expression = rest.slice(0, end + 1).replace(/(\d)\s*[,，、]\s*(?=第?\s*\d)/g, '$1节,');
    return { periods: parsePeriods(expression), room: trimRoom(rest.slice(end + 1)) };
  }

  const DAY_MAP = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };
  const DAY_MARK_RE = /(?:星期|周)\s*([一二三四五六日天])/g;

  // 同一条周次前缀后面可能续多个“星期X 第N节”：
  // 「1-16周 星期一第1-2节、星期三第3-4节」里第二段没有自己的周次，必须沿用前者，
  // 否则会被当成第一段的教室文本，导致冲突判断漏判。
  function splitTrailingDays(rest) {
    const marks = [];
    const re = new RegExp(DAY_MARK_RE.source, 'g');
    let m;
    while ((m = re.exec(rest)) !== null) marks.push({ index: m.index, end: m.index + m[0].length, dayChar: m[1] });
    if (!marks.length) return { head: rest, tail: [] };
    const tail = [];
    for (let i = 0; i < marks.length; i++) {
      const stop = i + 1 < marks.length ? marks[i + 1].index : rest.length;
      tail.push({ dayChar: marks[i].dayChar, text: rest.slice(marks[i].end, stop) });
    }
    return { head: rest.slice(0, marks[0].index), tail };
  }

  function parseTeachingPlace(text) {
    const raw = sstr(text).trim();
    if (!raw) return { ok: false, raw, meetings: [], reason: '上课时间文本为空，需人工复核', partial: false };
    const cleaned = raw.replace(/###/g, '周,').replace(/\*\*\*/g, '),');
    const re = new RegExp(SEG_RE.source, 'g');
    const segs = [];
    let m;
    while ((m = re.exec(cleaned)) !== null) {
      segs.push({ index: m.index, length: m[0].length, weeksText: m[1], dayText: m[2] });
      if (m[0].length === 0) re.lastIndex++;
    }
    const meetings = [];
    let expected = 0;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const after = seg.index + seg.length;
      const next = i + 1 < segs.length ? segs[i + 1].index : cleaned.length;
      const rest = cleaned.slice(after, next).replace(/^\s+/, '');
      const weeks = parseWeeks(seg.weeksText);
      const day = DAY_MAP[seg.dayText.slice(-1)] || 0;
      const parts = splitTrailingDays(rest);
      expected += 1 + parts.tail.length;
      const split = splitPeriodsAndRoom(parts.head);
      if (weeks.length && split.periods.length && day) meetings.push({ day, weeks, periods: split.periods, room: split.room });
      for (const extra of parts.tail) {
        const sub = splitPeriodsAndRoom(extra.text);
        const subDay = DAY_MAP[extra.dayChar] || 0;
        if (weeks.length && sub.periods.length && subDay) meetings.push({ day: subDay, weeks, periods: sub.periods, room: sub.room });
      }
    }
    if (!meetings.length) return { ok: false, raw, meetings: [], reason: '无法解析周次、星期或节次，需人工复核', partial: false };
    // partial=true 表示文本里还有段没能解析出节次，冲突判断必须把它当 unknown，不能当作不冲突。
    return { ok: true, raw, meetings, reason: '', partial: meetings.length < expected };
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

  // 取目标的排课：优先用已解析的 meetings，其次按 teachingPlace/place 文本解析。
  function meetingsOfTarget(target) {
    if (!isObj(target)) return { ok: false, meetings: [], partial: false };
    if (Array.isArray(target.meetings) && target.meetings.length) {
      const meetings = target.meetings.filter((m) => isObj(m)
        && Number(m.day) >= 1 && Number(m.day) <= 7
        && Array.isArray(m.weeks) && m.weeks.length
        && Array.isArray(m.periods) && m.periods.length);
      if (!meetings.length) return { ok: false, meetings: [], partial: false };
      return { ok: true, meetings, partial: target.partial === true || meetings.length < target.meetings.length };
    }
    const text = sstr(target.teachingPlace || target.place || target.classTime || target.time);
    if (!text) return { ok: false, meetings: [], partial: false };
    const parsed = parseTeachingPlace(text);
    if (!parsed.ok) return { ok: false, meetings: [], partial: false };
    return { ok: true, meetings: parsed.meetings, partial: parsed.partial === true };
  }

  // 已知时段相交即可判冲突，只有全部时段可核对时才判无冲突。
  function scheduleRelation(a, b) {
    const left = meetingsOfTarget(a);
    const right = meetingsOfTarget(b);
    if (!left.ok || !right.ok) return 'unknown';
    if (findTimeConflict(left.meetings, right.meetings)) return 'conflict';
    return left.partial || right.partial ? 'unknown' : 'clear';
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
    const parsed = raw.meetings?.length ? meetingsOfTarget(raw) : parseTeachingPlace(place);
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
      partial: parsed.partial,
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
      if (row.term != null && typeof row.term !== 'string') throw new Error('第 ' + (index + 1) + ' 条学期必须是字符串');
      const rowTerm = row.term?.trim();
      if (data.term && rowTerm && rowTerm !== data.term && !sameTerm(rowTerm, data.term)) throw new Error('第 ' + (index + 1) + ' 条学期与目录不符');
      const singleTest = row.testTeachingClassId || row.testTeachingClassID || row.testId;
      if (singleTest != null && singleTest !== '' && !validId(singleTest)) throw error;
      const tests = row.testClasses ?? row.testClassList ?? row.testList ?? [];
      if (!Array.isArray(tests) || tests.some(t => !isObj(t) || !validId(t.testTeachingClassId ?? t.testTeachingClassID ?? t.teachingClassId ?? t.teachingClassID ?? t.id ?? t.value))) throw error;
      const candidate = normalizeCandidateRow({
        ...row, meetings: null, testClasses: tests,
        batchCode: row.batchCode || data.batchCode,
        teachingClassType: row.teachingClassType || type,
        typeCode: row.typeCode || data.typeCode,
        term: normalizeTerm(row.term) || normalizeTerm(data.term),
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

  // 备选紧跟首选，只引用本清单的顺序，不携带档案里的任务 ID。
  function modeSwitchGroup(primary, courses) {
    let members;
    if (primary.mode === 'grab' && !primary.fallbackFor && Array.isArray(primary.fallbackIds)) {
      const children = courses.filter(item => item.fallbackFor === primary.id);
      const byId = new Map(children.map(item => [item.id, item]));
      if (children.length !== primary.fallbackIds.length || new Set(primary.fallbackIds).size !== children.length) return null;
      members = [primary, ...primary.fallbackIds.map(id => byId.get(id))];
      if (members.some((item, rank) => !item || item.replacement || (rank && (item.fallbackIds?.length ||
          (item.fallbackRank != null && item.fallbackRank !== rank))))) return null;
    } else if (primary.mode === 'snip' && primary.replacement?.group && primary.replacement.rank === 1) {
      members = courses.filter(item => item.replacement?.group === primary.replacement.group)
        .sort((a, b) => a.replacement.rank - b.replacement.rank);
      if (members.some((item, rank) => item.replacement.rank !== rank + 1 || item.replacement.original ||
          item.replacement.review || item.replacement.originalWithdrawn || item.fallbackFor || item.fallbackIds?.length)) return null;
    } else return null;
    if (members.length < 2 || members.length > MAX_FALLBACKS + 1 || members.some(item =>
      item.mode !== primary.mode || item.securedWatch || item.securedPlan || item.groupCompleted || item.creditPending ||
      item.pendingVerification || item.needsVerification || item.verifyBeforeRetry || item.submissionInFlight ||
      ['checking', 'verifying', 'pending-verification', 'locked'].includes(item.status))) return null;
    return members;
  }


  // 静态顺序调整（预设表与活动任务表共用）：首选移动整组，备选只在自己组内换顺位；
  // 到边界（首组再上移、末组再下移、首个备选再上移、末个备选再下移）返回 null，调用方按禁用处理。
  function stepGroups(groups, item, delta) {
    if (!Array.isArray(groups) || (delta !== -1 && delta !== 1)) return null;
    const gi = groups.findIndex(group => Array.isArray(group) && group.includes(item));
    if (gi < 0) return null;
    const group = groups[gi];
    const rank = group.indexOf(item);
    const next = groups.slice();
    if (rank === 0) {
      const target = gi + delta;
      if (target < 0 || target >= groups.length) return null;
      next[gi] = groups[target];
      next[target] = group;
      return next;
    }
    const target = rank + delta;
    if (target < 1 || target >= group.length) return null;
    const copy = group.slice();
    const moved = copy.splice(rank, 1)[0];
    copy.splice(target, 0, moved);
    next[gi] = copy;
    return next;
  }
  function fallbackPlanError(targets, mode) {
    if (!targets.some(t => t.fallbackForOrder !== undefined)) return '';
    let primary;
    let primaryOrder;
    const classes = new Set();
    for (const [index, target] of targets.entries()) {
      const order = index + 1;
      if (target.order !== undefined && target.order !== order) return '含备选的目标顺序必须从 1 连续递增';
      const key = JSON.stringify([target.batchCode || '', target.teachingClassId, target.testTeachingClassId || '']);
      if (classes.has(key)) return '含备选的计划不能重复指定同一教学班和实验班';
      classes.add(key);
      if (target.fallbackForOrder === undefined) {
        primary = target;
        primaryOrder = order;
        continue;
      }
      if (!primary || target.fallbackForOrder !== primaryOrder) return '备选必须紧跟所属首选，不能嵌套或跨组';
      if (order - primaryOrder > MAX_FALLBACKS) return '每个首选最多 ' + MAX_FALLBACKS + ' 个备选';
      const groupMode = storedTaskMode(mode || primary.mode);
      if (!groupMode || groupMode !== storedTaskMode(mode || target.mode)) return '首选与备选必须使用同一模式';
      if (groupMode === 'snip') {
        if (primary.batchCode && target.batchCode && primary.batchCode !== target.batchCode) return '替换蹲课组必须使用同一批次';
        if (primary.term && target.term && !sameTerm(primary.term, target.term)) return '替换蹲课组必须使用同一学期';
      }
    }
    return '';
  }

  function targetGroups(targets) {
    const groups = [];
    for (const target of targets) {
      if (target.fallbackForOrder === undefined) groups.push([target]);
      else groups.at(-1).push(target);
    }
    return groups;
  }

  function flattenTargetGroups(groups) {
    const targets = [];
    for (const group of groups) {
      const primaryOrder = targets.length + 1;
      for (const target of group) {
        target.order = targets.length + 1;
        if (target.order === primaryOrder) delete target.fallbackForOrder;
        else target.fallbackForOrder = primaryOrder;
        targets.push(target);
      }
    }
    return targets;
  }

  // ---------- 预检：同课互斥、精确身份、已选/冲突/不可选/时间解析 ----------
  function preflightPlanTargets(targets, opts) {
    const o = opts || {};
    const blockers = [];
    const selected = o.selectedCourses || [];
    const selectedKeys = new Set(selected.map((s) => sstr(s.teachingClassId || s.id)));
    const selectedNumbers = new Set(selected.map((s) => sstr(s.courseNumber)).filter(Boolean));
    const groupError = fallbackPlanError(targets || [], o.mode);
    if (groupError) return { ok: false, blockers: [{ code: 'invalid_fallback', message: groupError }] };
    const prepared = [];
    const limit = o.maxBlockers || Infinity;

    for (const t of targets || []) {
      if (blockers.length >= limit) return { ok: false, blockers: blockers.slice(0, limit) };
      const label = (t.courseName || t.courseNumber || '') + '（班 ' + (t.teachingClassId || '') + '）';
      if (!t.teachingClassId) blockers.push({ code: 'missing_class_id', teachingClassId: '', message: label + ' 缺少教学班号' });
      const cn = sstr(t.courseNumber);
      if (cn) {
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
        const reason = t.isConflict ? '教务标记上课冲突' : '教务标记不可选';
        blockers.push({ code: 'not_selectable', teachingClassId: t.teachingClassId, message: label + ' ' + reason + '，请刷新目录核对' });
      }
      if (t.hasTest && !t.testTeachingClassId) {
        blockers.push({ code: 'missing_test_class', teachingClassId: t.teachingClassId, message: `${label} 含实验班但未由本人确认具体实验班` });
      }
      const parsed = meetingsOfTarget(t);
      const meetings = parsed.ok ? parsed.meetings : [];
      // partial=true：已知部分照常参与冲突判断，未知部分单独提示；不能因为残缺就整段跳过，否则会漏掉已知冲突。
      if (!parsed.ok) blockers.push({ code: 'time_unparseable', teachingClassId: t.teachingClassId, message: `${label} 上课时间无法解析，需人工复核` });
      else if (parsed.partial === true) blockers.push({ code: 'time_unparseable', teachingClassId: t.teachingClassId, message: `${label} 上课时间只解析出一部分，已知时段照常判冲突，未覆盖时段的安排需人工复核` });
      for (const s of selected) {
        if (t.term && s.term && !sameTerm(t.term, s.term)) continue;
        const sp = meetingsOfTarget(s);
        if (!sp.ok) continue;
        const selectedLabel = s.courseName || s.courseNumber || s.teachingClassId;
        const c = findTimeConflict(meetings, sp.meetings);
        if (c) blockers.push({ code: 'time_conflict', teachingClassId: t.teachingClassId, message: `${label} 与已选课程「${selectedLabel}」时间冲突（${c.desc}）` });
        // 已选侧残缺：已知部分已经判过，未覆盖时段提示人工复核，不再静默跳过。
        if (sp.partial === true) blockers.push({ code: 'time_unparseable', teachingClassId: s.teachingClassId, message: `已选课程「${selectedLabel}」的上课时间只解析出一部分，已知时段${c ? '已判为冲突' : '未发现冲突'}，未覆盖时段需人工复核` });
      }
      prepared.push({ t, meetings });
    }

    for (let i = 0; i < prepared.length; i++) {
      for (let j = i + 1; j < prepared.length; j++) {
        if (blockers.length >= limit) return { ok: false, blockers: blockers.slice(0, limit) };
        const a = prepared[i], b = prepared[j];
        // 同组候选互为替代；已选课程和其他组仍参与预检。
        if (b.t.fallbackForOrder === (a.t.fallbackForOrder || i + 1)) continue;
        // 抢课备选与其它抢课目标的互斥由执行时的满员和核验结果决定。
        if ((a.t.fallbackForOrder || b.t.fallbackForOrder) &&
            storedTaskMode(o.mode || a.t.mode) === 'grab' && storedTaskMode(o.mode || b.t.mode) === 'grab') continue;
        if (a.t.term && b.t.term && !sameTerm(a.t.term, b.t.term)) continue;
        const cn = sstr(a.t.courseNumber);
        if (cn && cn === sstr(b.t.courseNumber)) {
          blockers.push({ code: 'same_course_mutex', teachingClassId: b.t.teachingClassId,
            message: '同课互斥：课程号 ' + cn + ' 同时指向多个班号（' + a.t.teachingClassId + ' 与 ' + b.t.teachingClassId + '），请只保留一个首选' });
        }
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

  // 只允许明确的容量回执和已知提示语，混合错误或条件句不能切换备选。
  function isCapacityRejection(message) {
    const text = sstr(message).replace(/\s+/g, '')
      .replace(/^(?:处理|选课)失败[：:,，]/, '')
      .replace(/[。！!]+$/, '')
      .replace(/[,，；;](?:请选择其他课程|无法继续选课|请另选其他教学班)$/, '');
    if (/^(?:该|本|此|所选|您所选的?)?(?:课程|教学班|班级|课堂)?(?:超过|超出)(?:课|课程|教学班|班级|课堂)容量$/.test(text)) return true;
    const reason = text.replace(/^(?:该|本|此|所选|您所选的?)?(?:选课|课程|教学班|班级|课堂|班)/, '');
    if (/^(?:人数|容量|名额|余量|空位|座位)(?:已|已经|都|均)?(?:满员?|满额|用尽|用完|耗尽|达到上限|到达上限)$/.test(reason)) return true;
    if (/^(?:没有|无)(?:剩余)?(?:余量|名额|空位|容量)$|^(?:余量|名额|空位)(?:不足|为0|为零)$/.test(reason)) return true;
    return /^(?:已|已经)(?:满员|满额)$/.test(reason) || (reason !== text && /^(?:已|已经)?满$/.test(reason));
  }

  function isQueueBusyMessage(message) {
    return /上次提交.{0,20}(?:还没有|尚未|没有|未)处理完/.test(sstr(message).replace(/\s+/g, ' '));
  }

  // ---------- 提交/核验/退避分类 ----------
  function classifyFailure(code, msg, opts) {
    const c = sstr(code);
    const m = sstr(msg).replace(/\s+/g, ' ');
    const o = opts || {};
    if (o.uncertain || c === 'NETWORK' || c === 'TIMEOUT' || /未在.*确认|请求超时|网络中断|连接中断/i.test(m)) return 'ambiguous';
    if (c === '302' || /登录状态失效|Session 失效|重新登录|未登录|统一认证/i.test(m)) return 'auth';
    if (/学分.{0,16}(上限|限制|超过)|超过.{0,10}学分上限/i.test(m)) return 'credit_limit';
    if (c === '429' || /请求过于频繁|限流/.test(m)) return 'rate_limit';
    if (isCapacityRejection(m)) return 'full';
    if (/未开放|(?:不|未)在选课(?:开放)?时间|非选课时间|时间未到/.test(m)) return 'not_open';
    if (/不可选|冲突|不符合|无权限|受限|参数错误|非法|不能选|不允许|资格|专业受限/.test(m)) return 'permanent';
    if (/已经?选(?:择|修|中|过)?(?:了)?(?:该|此|本|这)(?:门|个)?(?:课程|课|教学班)|该课程已经存在选课结果中|已经存在选课结果|已选过|课程已选|重复选课|不可重复选择|^(?:您)?已经?选(?:择|修|中)?[！!。]?$/.test(m)) return 'already_selected';
    if (isQueueBusyMessage(m) || /排队中|正在排队|处理中|正在处理|请勿重复提交|等待处理/.test(m)) return 'processing';
    if (o.event === 'status' && c === '0') return 'processing';
    if (/稍后重试/.test(m)) return 'rate_limit';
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

  // ---------- 课表数据解析（P0/P2） ----------
  function pickText(source, keys) {
    if (!isObj(source)) return '';
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
      const value = source[key];
      if (value === null || value === undefined) continue;
      const text = sstr(value).trim();
      if (text) return text;
    }
    return '';
  }

  function pickCredits(source) {
    if (!isObj(source)) return null;
    for (const key of ['credit', 'credits']) {
      if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
      const value = source[key];
      if (value === null || value === undefined || value === '') continue;
      const num = Number(value);
      if (Number.isFinite(num)) return num;
    }
    return null;
  }

  function buildCatalogIndex(catalogs) {
    const byId = new Map();
    const list = Array.isArray(catalogs) ? catalogs : (isObj(catalogs) ? [catalogs] : []);
    for (const catalog of list) {
      if (!isObj(catalog) || !Array.isArray(catalog.rows)) continue;
      const catalogTerm = sstr(catalog.term).trim();
      const catalogBatch = sstr(catalog.batchCode).trim();
      const trustworthy = catalog.complete !== false && catalog.truncated !== true;
      for (const row of catalog.rows) {
        if (!isObj(row)) continue;
        const id = sstr(row.teachingClassId === undefined ? row.teachingClassID : row.teachingClassId).trim();
        if (!id) continue;
        const entry = {
          teachingPlace: sstr(row.teachingPlace).trim(),
          credits: pickCredits(row),
          courseNumber: sstr(row.courseNumber).trim(),
          testTeachingClassId: sstr(row.testTeachingClassId === undefined ? row.testTeachingClassID : row.testTeachingClassId).trim(),
          batchCode: sstr(row.batchCode).trim() || catalogBatch,
          term: sstr(row.term).trim() || catalogTerm,
          trustworthy,
        };
        if (!entry.teachingPlace && entry.credits === null) continue;
        if (!byId.has(id)) byId.set(id, []);
        byId.get(id).push(entry);
      }
    }
    return byId;
  }

  // 只在精确班号、批次、学期、实验班全部对得上、且结论唯一时才补时间；有歧义就保留未知。
  function resolveTeachingPlace(course, index) {
    const candidates = index.get(course.teachingClassId);
    if (!candidates || !candidates.length) return '';
    const scored = [];
    for (const candidate of candidates) {
      if (!candidate.teachingPlace || candidate.testTeachingClassId !== course.testTeachingClassId) continue;
      let score = candidate.trustworthy ? 1 : 0;
      if (course.batchCode) {
        if (candidate.batchCode && candidate.batchCode !== course.batchCode) continue;
        if (candidate.batchCode === course.batchCode) score += 4;
      }
      if (course.term) {
        if (candidate.term && !sameTerm(candidate.term, course.term)) continue;
        if (sameTerm(candidate.term, course.term)) score += 2;
      }
      scored.push({ teachingPlace: candidate.teachingPlace, score });
    }
    if (!scored.length) return '';
    const places = Array.from(new Set(scored.map((item) => item.teachingPlace)));
    if (places.length === 1) return places[0];
    const top = Math.max.apply(null, scored.map((item) => item.score));
    const best = Array.from(new Set(scored.filter((item) => item.score === top).map((item) => item.teachingPlace)));
    return best.length === 1 ? best[0] : '';
  }

  function meetingsOf(teachingPlace) {
    if (!teachingPlace) return [];
    const parsed = parseTeachingPlace(teachingPlace);
    if (!parsed.ok) return [];
    return parsed.meetings.map((m) => ({ day: m.day, weeks: m.weeks.slice(), periods: m.periods.slice(), room: sstr(m.room) }));
  }

  // 同一教学班按星期与节次分桶归并周次：同教室先聚合；仅当已知教室唯一时吸收空教室，多个不同教室时保留空教室记录不猜归属。结果与输入顺序无关。
  function mergeTimetableMeetings(input) {
    const groups = new Map();
    for (const m of Array.isArray(input) ? input : []) {
      if (!m || !m.day || !m.weeks?.length || !m.periods?.length) continue;
      const periods = m.periods.slice().sort((a, b) => a - b);
      const key = m.day + '|' + periods.join(',');
      if (!groups.has(key)) groups.set(key, { day: m.day, periods, items: [] });
      groups.get(key).items.push({ weeks: m.weeks, room: sstr(m.room) });
    }
    const unionWeeks = lists => [...new Set(lists.flat())].sort((a, b) => a - b);
    const out = [];
    for (const group of groups.values()) {
      const knownRooms = [...new Set(group.items.map(item => item.room).filter(Boolean))].sort();
      const built = knownRooms.map(room => ({
        day: group.day,
        weeks: unionWeeks(group.items.filter(item => item.room === room).map(item => item.weeks)),
        periods: group.periods,
        room,
      }));
      const emptyItems = group.items.filter(item => !item.room);
      if (emptyItems.length) {
        const emptyWeeks = unionWeeks(emptyItems.map(item => item.weeks));
        if (built.length === 1) {
          built[0].weeks = [...new Set([...built[0].weeks, ...emptyWeeks])].sort((a, b) => a - b);
        } else {
          built.push({ day: group.day, weeks: emptyWeeks, periods: group.periods, room: '' });
        }
      }
      out.push(...built);
    }
    return out.sort((a, b) => {
      if (a.day !== b.day) return a.day - b.day;
      for (let i = 0; i < Math.min(a.periods.length, b.periods.length); i++) {
        if (a.periods[i] !== b.periods[i]) return a.periods[i] - b.periods[i];
      }
      if (a.periods.length !== b.periods.length) return a.periods.length - b.periods.length;
      return a.room < b.room ? -1 : a.room > b.room ? 1 : 0;
    });
  }

  function timetableKey(course) {
    return [course.teachingClassId, course.testTeachingClassId].join('|');
  }

  // 跨批合并的收紧条件：只有「双方学期都明确且相同 + 课程号不冲突 + 都不是本地编号」才认为是同一门。
  // 目的：同一门课在选课结果里带两个 batchCode 时不重复计学分，但不能因此把跨学期或异号的班串成一门。
  // 学分按课号去重的最终口径在 public/lib/timetable.js 的 analyze 里，这里只决定课表行是否合并。
  function sameTimetableCourse(existing, course, isLocal) {
    if (existing.localClassId || isLocal) return false;
    if (existing.courseNumber && course.courseNumber && existing.courseNumber !== course.courseNumber) return false;
    if (existing.term && course.term) return sameTerm(existing.term, course.term);
    // 有一方没写学期时：批次要么相同、要么有一方没写（未知不算冲突）。
    // 两边都写了不同批次、又没有明确的同学期证据时一律不合并，避免跨批串课。
    const leftBatch = existing.batchCode || '';
    const rightBatch = course.batchCode || '';
    return !leftBatch || !rightBatch || leftBatch === rightBatch;
  }

  function buildTimetableCourses(rows, catalogs) {
    const index = buildCatalogIndex(catalogs);
    const map = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!isObj(row)) continue;
      const course = {
        courseNumber: pickText(row, ['courseNumber', 'courseNo']),
        teachingClassId: pickText(row, ['teachingClassId', 'teachingClassID', 'id']),
        testTeachingClassId: pickText(row, ['testTeachingClassId', 'testTeachingClassID']),
        term: pickText(row, ['term', 'termName', 'yearTerm']),
        batchCode: pickText(row, ['batchCode', 'electiveBatchCode']),
        courseName: pickText(row, ['courseName', 'name']),
        teacherName: pickText(row, ['teacherName', 'teacher']),
        credits: pickCredits(row),
        teachingPlace: pickText(row, ['teachingPlace', 'place', 'time']),
      };
      if (!course.teachingClassId) continue;
      const source = pickText(row, ['source']);
      if (!course.teachingPlace) course.teachingPlace = resolveTeachingPlace(course, index);
      if (course.credits === null && course.term && course.batchCode) {
        const matches = (index.get(course.teachingClassId) || []).filter(row => sameTerm(row.term, course.term) &&
          row.batchCode === course.batchCode && row.testTeachingClassId === course.testTeachingClassId &&
          (!course.courseNumber || row.courseNumber === course.courseNumber) && row.credits !== null);
        const values = new Set(matches.map(row => row.credits));
        if (values.size === 1) course.credits = matches[0].credits;
      }
      const key = timetableKey(course);
      if (!map.has(key)) map.set(key, []);
      const bucket = map.get(key);
      const isLocalRow = row.localClassId === true;
      const existing = bucket.find((item) => sameTimetableCourse(item, course, isLocalRow));
      if (!existing) {
        bucket.push({
          courseNumber: course.courseNumber,
          teachingClassId: course.teachingClassId,
          testTeachingClassId: course.testTeachingClassId,
          term: course.term,
          batchCode: course.batchCode,
          courseName: course.courseName,
          teacherName: course.teacherName,
          credits: course.credits,
          ...(row.fallbackOnly ? { fallbackOnly: true } : {}),
          ...(row.localClassId ? { localClassId: true } : {}),
          teachingPlace: course.teachingPlace,
          meetings: meetingsOf(course.teachingPlace),
          sources: source ? [source] : [],
        });
        continue;
      }
      for (const field of ['courseNumber', 'term', 'batchCode', 'courseName', 'teacherName', 'teachingPlace']) {
        if (!existing[field] && course[field]) existing[field] = course[field];
      }
      if (!row.fallbackOnly) delete existing.fallbackOnly;
      if (course.credits !== null && !existing.creditConflict) {
        if (existing.credits !== null && existing.credits !== course.credits) {
          existing.creditConflict = true;
          existing.credits = null;
        } else existing.credits = course.credits;
      }
      existing.meetings.push(...meetingsOf(course.teachingPlace));
      if (source && existing.sources.indexOf(source) === -1) existing.sources.push(source);
    }
    const list = [];
    for (const bucket of map.values()) for (const item of bucket) {
      item.meetings = mergeTimetableMeetings(item.meetings);
      list.push(item);
    }
    list.sort((a, b) => {
      const left = [a.term, a.courseNumber, a.teachingClassId, a.testTeachingClassId].join('\u0000');
      const right = [b.term, b.courseNumber, b.teachingClassId, b.testTeachingClassId].join('\u0000');
      return left < right ? -1 : (left > right ? 1 : 0);
    });
    return list;
  }

  // ---------- 按培养方案缺口组织候选（参考 full-v10 预选规划页的口径） ----------
  // 还差 = max(0, 要求 − 已修 − 本学期已选 − 属于该分类的已预选学分)；同一门课只计一次，不倒扣。
  function creditOf(item) {
    const value = pickCredits(item);
    return isValidCredit(value) ? value : 0;
  }

  function courseNumberOf(item) {
    return sstr(item && (item.courseNumber !== undefined ? item.courseNumber : item.code)).trim();
  }

  function planningKey(row) {
    const number = courseNumberOf(row);
    if (number) return number;
    const name = pickText(row, ['courseName', 'name']);
    return name ? 'name:' + courseKey(name, creditOf(row)) : '';
  }

  function sumUniqueCredits(rows, seen = new Set()) {
    let total = 0;
    for (const row of rows) {
      const key = planningKey(row);
      const credit = creditOf(row);
      if (!credit || !key || seen.has(key)) continue;
      seen.add(key);
      total += credit;
    }
    return Math.round(total * 100) / 100;
  }

  function matchesCategory(item, match) {
    if (!isObj(item) || !isObj(match)) return false;
    const categories = Array.isArray(match.category) ? match.category : [];
    const groups = Array.isArray(match.group) ? match.group : [];
    if (!categories.length && !groups.length) return false;
    return (!categories.length || categories.includes(sstr(item.category).trim())) &&
      (!groups.length || groups.map(canonicalGroupName).includes(canonicalGroupName(sstr(item.group).trim())));
  }

  function planningCourse(row) {
    return {
      ...row, courseNumber: planningKey(row),
      meetings: Array.isArray(row.meetings) && row.meetings.length ? row.meetings : meetingsOf(row.teachingPlace || row.place || row.classTime),
    };
  }

  function planningCap(picked, maxCredits) {
    const limit = Number(maxCredits);
    const max = Number.isFinite(limit) && limit > 0 ? limit : 0;
    const total = sumUniqueCredits(picked);
    const known = picked.every(row => planningKey(row) && creditOf(row));
    return {
      max,
      picked: total,
      left: max && known ? Math.max(0, Math.round((max - total) * 100) / 100) : null,
      reached: max > 0 && total >= max - 0.001,
    };
  }

  function availableClass(row, selectedCourses, requireTime) {
    if (!isObj(row) || !sstr(row.teachingClassId).trim() || !planningKey(row)) return false;
    if (row.catalogComplete === false && row.catalogConfirmed !== true) return false;
    if (row.testClasses != null && (!Array.isArray(row.testClasses) || !row.testClasses.every(isObj))) return false;
    const candidate = normalizeCandidateRow({ ...planningCourse(row), canSelect: row.canSelect === 1 ? true : row.canSelect });
    if (candidate.isFull || (requireTime && !candidate.meetings.length)) return false;
    if (candidate.hasTest && !candidate.testTeachingClassId.trim()) return false;
    const { blockers } = preflightPlanTargets([candidate], { selectedCourses });
    // 学分看板能计入尚无排课的课程，选班仍需完整时间。
    return blockers.every(blocker => !requireTime && blocker.code === 'time_unparseable');
  }

  function buildGapBoard(options) {
    const opts = isObj(options) ? options : {};
    const requirements = Array.isArray(opts.requirements) ? opts.requirements : [];
    const attempts = Array.isArray(opts.attempts) ? opts.attempts : [];
    const currentTerm = Array.isArray(opts.currentTermSelected) ? opts.currentTermSelected : [];
    const picked = Array.isArray(opts.picked) ? opts.picked : [];
    const candidates = Array.isArray(opts.candidates) ? opts.candidates : [];
    const earnedRows = attempts.filter((row) => row && row.passed === true);
    const selected = [...currentTerm, ...picked].filter(isObj).map(planningCourse);
    const available = candidates.filter(row => availableClass(row, selected, false));
    const board = requirements
      .filter((req) => isObj(req) && req.dimension !== 'free')
      .map((req) => {
        const match = isObj(req.match) ? req.match : {};
        const minimum = Number(req.minCredits);
        const required = sstr(req.minCredits).trim() && Number.isFinite(minimum) && minimum >= 0 ? minimum : null;
        const seen = new Set();
        const credits = rows => sumUniqueCredits(rows.filter(row => matchesCategory(row, match)), seen);
        const earned = credits(earnedRows);
        const current = credits(currentTerm);
        const pickedCredits = credits(picked);
        const remaining = required === null ? null : Math.max(0, Math.round((required - earned - current - pickedCredits) * 100) / 100);
        const pool = available.filter(row => matchesCategory(row, match) && !seen.has(planningKey(row)));
        const numbers = new Set(pool.map(courseNumberOf).filter(Boolean));
        return {
          requirementId: sstr(req.id),
          name: sstr(req.name),
          dimension: sstr(req.dimension) || 'category',
          required,
          earned,
          currentTermSelected: current,
          picked: pickedCredits,
          remaining,
          sufficient: remaining === 0,
          courseCount: new Set(pool.map(planningKey)).size,
          classCount: new Set(pool.map(row => row.teachingClassId)).size,
          candidateCourseNumbers: Array.from(numbers),
        };
      });
    return {
      categories: board,
      creditCap: planningCap(picked, opts.maxCredits),
      totalRemaining: board.some(item => item.remaining === null) ? null :
        Math.round(board.reduce((sum, item) => sum + item.remaining, 0) * 100) / 100,
    };
  }

  // 从一个分类的候选里自动挑课：同课号只选一个班、跳过已满/不可选/时间冲突/已预选，
  // 学分高的先选，受剩余缺口与学分上限约束。
  function quickPickCategory(options) {
    const opts = isObj(options) ? options : {};
    const required = Number(opts.remaining);
    const candidates = Array.isArray(opts.candidates) ? opts.candidates : [];
    const picked = Array.isArray(opts.picked) ? opts.picked : [];
    const currentTerm = Array.isArray(opts.currentTermSelected) ? opts.currentTermSelected : [];
    const selected = [...currentTerm, ...picked].filter(isObj).map(planningCourse);
    const cap = planningCap(picked, opts.maxCredits);
    let left = Number.isFinite(required) && required > 0 ? required : 0;
    const added = [];
    const skipped = [];
    const capSkipped = [];
    const byCourse = new Map();
    for (const row of candidates) {
      if (!isObj(row) || (opts.match && !matchesCategory(row, opts.match))) continue;
      const code = planningKey(row);
      if (!code) continue;
      if (!byCourse.has(code)) byCourse.set(code, []);
      byCourse.get(code).push(row);
    }
    const alreadyPicked = new Set(selected.map(row => row.courseNumber));
    const ordered = Array.from(byCourse.entries())
      .filter(([code]) => !alreadyPicked.has(code))
      .map(([code, classes]) => ({
        code,
        credit: Math.max.apply(null, classes.map(creditOf)),
        classes: classes.slice().sort((a, b) => {
          const left = a && a.teacherName ? sstr(a.teacherName) : '';
          const right = b && b.teacherName ? sstr(b.teacherName) : '';
          return left < right ? -1 : (left > right ? 1 : 0);
        }),
      }))
      .filter((item) => item.credit > 0)
      .sort((a, b) => (b.credit - a.credit) || (a.code < b.code ? -1 : (a.code > b.code ? 1 : 0)));
    let addedCredits = 0;
    for (const item of ordered) {
      if (left <= 0.001) break;
      const available = item.classes.filter(row => creditOf(row) && availableClass(row, selected, true));
      if (!available.length) {
        skipped.push(sstr(item.classes[0].courseName) + '（无可选教学班或时间冲突）');
        continue;
      }
      const chosen = available.find(row => !cap.max ||
        (cap.left !== null && addedCredits + creditOf(row) <= cap.left + 0.001));
      if (!chosen) {
        const reason = cap.left === null ? '预选学分未知，无法核对上限' : '超出 ' + cap.max + ' 学分上限';
        capSkipped.push(sstr(item.classes[0].courseName) + '（' + reason + '）');
        continue;
      }
      added.push(chosen);
      selected.push(planningCourse(chosen));
      addedCredits += creditOf(chosen);
      left = Math.max(0, Math.round((required - addedCredits) * 100) / 100);
    }
    return {
      added,
      addedCredits: Math.round(addedCredits * 100) / 100,
      remaining: left,
      skipped,
      capSkipped,
      capReached: cap.max > 0 && cap.picked + addedCredits >= cap.max - 0.001,
    };
  }

  // 预览按勾选顺序排列。选中任一候选后，仅保留排在它之前的目标。
  function planSnipRotation({ candidates = [], selected = [], anchor = null } = {}) {
    const fields = ['term', 'batchCode', 'testTeachingClassId'];
    const identify = item => ({
      id: sstr(item.teachingClassId || item.id).trim(),
      teachingClassId: sstr(item.teachingClassId || item.id).trim(),
      term: sstr(item.term).trim(),
      batchCode: sstr(item.batchCode).trim(),
      testTeachingClassId: sstr(item.testTeachingClassId).trim(),
    });
    const ordered = [];
    const seen = new Set();
    for (const item of Array.isArray(candidates) ? candidates : []) {
      if (!isObj(item)) continue;
      const target = identify(item);
      const key = JSON.stringify(target);
      if (!target.id || seen.has(key)) continue;
      seen.add(key);
      ordered.push({ ...target, rank: ordered.length, courseNumber: sstr(item.courseNumber), courseName: sstr(item.courseName) });
    }
    const locate = raw => {
      if (!isObj(raw)) return null;
      const current = identify(raw);
      if (!current.id) return null;
      const matches = ordered.filter(item => item.id === current.id &&
        fields.every(field => raw[field] == null || current[field] === item[field]));
      // 缺少批次或实验班时，同班号的多个候选无法区分。
      return matches.length === 1 ? matches[0] : { ...current, rank: -1 };
    };
    let current = locate(anchor);
    for (const row of Array.isArray(selected) ? selected : []) {
      const hit = locate(row);
      if (hit && hit.rank >= 0 && (!current || current.rank < 0 || hit.rank < current.rank)) current = hit;
    }
    const queue = current && current.rank >= 0 ? ordered.slice(0, current.rank) : ordered;
    return {
      ok: true, anchor: current, queue, stop: !queue.length,
      reason: queue.length ? '按优先顺序轮换蹲课' : '没有更优的候选，无需再替换',
    };
  }

  // 与服务端预设校验共用课程号、教学班号和实验班号的判重规则。

  function mergePresetTargets(existing, incoming, options) {
    const opts = isObj(options) ? options : {};
    const base = Array.isArray(existing) ? existing.filter(isObj) : [];
    const extra = Array.isArray(incoming) ? incoming.filter(isObj) : [];
    const keyOf = (item) => [sstr(item.courseNumber), sstr(item.teachingClassId), sstr(item.testTeachingClassId)].join('|');
    const seen = new Set(base.map(keyOf));
    const targets = base.map((item) => ({ ...item }));
    const added = [];
    const duplicates = [];
    if (extra.some(item => item.fallbackForOrder !== undefined) || (opts.replace && base.some(item => item.fallbackForOrder))) {
      const error = fallbackPlanError(extra);
      if (error) return { error };
      if (opts.replace) return { targets: extra.map(item => ({ ...item })), added: extra, duplicates, unchanged: false };
      const groups = targetGroups(targets);
      for (const incomingGroup of targetGroups(extra)) {
        const [primary, ...children] = incomingGroup;
        if (!primary.teachingClassId && !children.length) continue;
        let group = groups.find(([row]) => keyOf(row) === keyOf(primary));
        if (seen.has(keyOf(primary))) {
          duplicates.push(primary);
          if (!children.length) continue;
          if (!group || storedTaskMode(group[0].mode) !== storedTaskMode(primary.mode)) return { error: '该首选已是备选或模式不同，请先调整原预设' };
        } else {
          group = [{ ...primary }];
          groups.push(group);
          seen.add(keyOf(primary));
          added.push(primary);
        }
        for (const child of children) {
          const key = keyOf(child);
          if (group.slice(1).some(row => keyOf(row) === key)) duplicates.push(child);
          else if (seen.has(key)) return { error: '备选已在其它组或已是首选，请先调整原预设' };
          else {
            if (group.length - 1 >= MAX_FALLBACKS) return { error: '合并后同一首选超过 ' + MAX_FALLBACKS + ' 个备选，请先调整原预设' };
            group.push({ ...child });
            seen.add(key);
            added.push(child);
          }
        }
      }
      return { targets: flattenTargetGroups(groups), added, duplicates, unchanged: !added.length };
    }
    for (const item of extra) {
      const key = keyOf(item);
      if (!sstr(item.teachingClassId)) continue;
      if (seen.has(key)) { duplicates.push(item); continue; }
      seen.add(key);
      targets.push({ ...item });
      added.push(item);
    }
    if (opts.replace === true) {
      const allowed = new Set(extra.map(keyOf));
      return { targets: targets.filter((item) => allowed.has(keyOf(item))), added, duplicates, unchanged: false };
    }
    return { targets, added, duplicates, unchanged: added.length === 0 };
  }

  function selectedPresetTargets(targets, selectedOrders) {
    const picked = [];
    const primaryOrders = new Map();
    for (const [index, target] of targets.entries()) {
      if (!selectedOrders.has(index + 1)) continue;
      const copy = { ...target, order: picked.length + 1 };
      if (target.fallbackForOrder === undefined) {
        primaryOrders.set(index + 1, copy.order);
      } else {
        copy.fallbackForOrder = primaryOrders.get(target.fallbackForOrder);
        if (!copy.fallbackForOrder) {
          throw new Error('第 ' + (index + 1) + ' 项备选缺少对应首选，请同时勾选其首选');
        }
      }
      picked.push(copy);
    }
    return picked;
  }

  function hasAnyPending(pendingList, course) {
    return (pendingList || []).some((p) =>
      sstr(p.batchCode) === sstr(course.batchCode) &&
      sstr(p.teachingClassId) === sstr(course.teachingClassId) &&
      sstr(p.testTeachingClassId || '') === sstr(course.testTeachingClassId || ''));
  }

  // 培养方案/知识群首选学分归类：只计非备选首选，按课程号匹配已知课程池，父级对后代按课程号去重并集。
  // courses===null 视为明细失败（池不可核实）；status 仅 '已通过'/'已选' 视为已在已修/本学期已选不重复抵扣，'未通过' 不当在读。
  function buildAcademicPlan(nodes, targets, currentCodes) {
    const DONE_STATUS = new Set(['已通过', '已选']);
    const RETAKE_STATUS = new Set(['不及格', '需重修', '待重修', '未通过', '未及格']);
    const statusText = (s) => (typeof s === 'string' ? s.trim() : '');
    const isDoneStatus = (s) => DONE_STATUS.has(statusText(s));
    const isRetakeStatus = (s) => RETAKE_STATUS.has(statusText(s));
    const progressNum = (v) => {
      if (v === null || v === undefined || (typeof v !== 'number' && typeof v !== 'string')) return null;
      if (typeof v === 'string' && !v.trim()) return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    const positiveCredit = (...vals) => {
      for (const v of vals) {
        if (v === null || v === undefined || v === '' || typeof v === 'boolean') continue;
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) return n;
      }
      return null;
    };
    const linked = Array.isArray(nodes) && nodes.some(n => n?.courses?.some?.(c => c?.courseKey));
    const codeOf = linked ? academicKey : item => typeof item?.courseNumber === 'string' ? item.courseNumber.trim() : '';
    const isFallback = (t) => (t.fallbackForOrder !== undefined && t.fallbackForOrder !== null)
      || (t.fallbackFor !== undefined && t.fallbackFor !== null && t.fallbackFor !== '');
    const cents = (n) => Math.round(n * 100);

    const byId = new Map();
    const nodeOrder = [];
    for (const raw of Array.isArray(nodes) ? nodes : []) {
      if (!isObj(raw)) continue;
      const id = sstr(raw.id).trim();
      if (!id || byId.has(id)) continue;
      const parentId = raw.parentId === null || raw.parentId === undefined ? '' : String(raw.parentId).trim();
      byId.set(id, { raw, parentId, courses: Array.isArray(raw.courses) ? raw.courses.filter(isObj) : null });
      nodeOrder.push(id);
    }

    const poolByCode = new Map();
    const codeToNodes = new Map();
    const doneCodes = new Set(currentCodes);
    const passedCodes = new Set();
    for (const id of nodeOrder) {
      const courses = byId.get(id).courses;
      if (!courses) continue;
      const map = new Map();
      for (const c of courses) {
        const code = codeOf(c);
        if (isDoneStatus(c.status) && code) doneCodes.add(code);
        if (code && statusText(c.status) === '已通过') passedCodes.add(code);
        if (!code || map.has(code)) continue;
        map.set(code, c);
        if (!codeToNodes.has(code)) codeToNodes.set(code, []);
        codeToNodes.get(code).push(id);
      }
      poolByCode.set(id, map);
    }

    const ancOf = new Map();
    for (const id of nodeOrder) {
      const set = new Set();
      const seen = new Set([id]);
      let cur = byId.get(id).parentId;
      while (cur && cur !== '-1' && byId.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        set.add(cur);
        cur = byId.get(cur).parentId;
      }
      ancOf.set(id, set);
    }

    const rawKids = new Map();
    const roots = [];
    for (const id of nodeOrder) {
      const p = byId.get(id).parentId;
      if (p && p !== '-1' && byId.has(p)) {
        if (!rawKids.has(p)) rawKids.set(p, []);
        rawKids.get(p).push(id);
      } else {
        roots.push(id);
      }
    }
    const visited = new Set();
    const treeKids = new Map();
    const orderEntries = [];
    const emit = (startId, startDepth) => {
      const stack = [[startId, startDepth]];
      while (stack.length) {
        const [id, depth] = stack.pop();
        if (visited.has(id)) continue;
        visited.add(id);
        orderEntries.push({ id, depth });
        const kids = (rawKids.get(id) || []).filter(k => !visited.has(k));
        treeKids.set(id, kids);
        for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i], depth + 1]);
      }
    };
    for (const r of roots) emit(r, 0);
    for (const id of nodeOrder) if (!visited.has(id)) emit(id, 0);

    // 去重首选（含独立任务；有首选关联号的备选跳过），按课程号去重，无课程号时按班号兜底。
    const picked = [];
    const seenPrimary = new Set();
    for (let i = 0; i < (Array.isArray(targets) ? targets.length : 0); i++) {
      const t = targets[i];
      if (!isObj(t) || isFallback(t)) continue;
      const code = codeOf(t);
      const tc = typeof t.teachingClassId === 'string' ? t.teachingClassId.trim() : '';
      const testTc = typeof t.testTeachingClassId === 'string' ? t.testTeachingClassId.trim() : '';
      const key = code ? 'cn:' + code : (tc ? 'tc:' + tc + '|' + testTc : 'obj:' + i);
      if (seenPrimary.has(key)) continue;
      seenPrimary.add(key);
      picked.push(t);
    }

    const ownCodes = new Map();
    const assignedCredit = new Map();
    const unmatched = [];
    const pushOwn = (nodeId, code) => {
      if (!ownCodes.has(nodeId)) ownCodes.set(nodeId, new Set());
      ownCodes.get(nodeId).add(code);
    };
    const poolCreditAt = (nodeId, code) => {
      const m = poolByCode.get(nodeId);
      const row = m ? m.get(code) : null;
      return positiveCredit(row && row.credits);
    };

    for (const t of picked) {
      const code = codeOf(t);
      // 指定在读学期已选集合时，预设自带的标记可能属于另一选课学期。
      const targetDone = isDoneStatus(t.status) || (!currentCodes && (t.alreadySelected === true || t.selected === true));
      if (code && (targetDone || doneCodes.has(code))) continue;
      if (!code) { unmatched.push(t); continue; }
      const matched = codeToNodes.get(code) || [];
      const deepest = matched.filter(id => !matched.some(other => other !== id && ancOf.get(other).has(id)));
      if (deepest.length !== 1) { unmatched.push(t); continue; }
      pushOwn(deepest[0], code);
      assignedCredit.set(code, positiveCredit(t.credits, t.credit) ?? poolCreditAt(deepest[0], code));
    }

    const creditForPrimary = (t, preferredNodeId) => {
      const code = codeOf(t);
      if (code && assignedCredit.has(code)) return assignedCredit.get(code);
      const own = positiveCredit(t.credits, t.credit);
      if (own !== null) return own;
      if (preferredNodeId) return poolCreditAt(preferredNodeId, code);
      const found = new Set();
      for (const id of (codeToNodes.get(code) || [])) {
        const c = poolCreditAt(id, code);
        if (c !== null) found.add(c);
      }
      return found.size === 1 ? Array.from(found)[0] : null;
    };
    const sumPickedCredits = (items, preferredNodeId) => {
      let totalCents = 0;
      for (const t of items) {
        const c = creditForPrimary(t, preferredNodeId);
        if (c === null) return null;
        totalCents += cents(c);
      }
      return totalCents / 100;
    };

    const pickedCodes = new Set(picked.map(codeOf).filter(Boolean));
    const rowCodes = new Map();
    const rowById = new Map();
    const rowPoolMaps = new Map();
    const rowRetakeMaps = new Map();
    const rowPassedMaps = new Map();
    const rowEnrolledMaps = new Map();
    const missingPoolMap = new Map();
    for (let i = orderEntries.length - 1; i >= 0; i--) {
      const { id, depth } = orderEntries[i];
      const rec = byId.get(id).raw;
      const kids = treeKids.get(id) || [];
      const courses = byId.get(id).courses;
      const codes = new Set(ownCodes.get(id) || []);
      const detailCodes = new Set();
      const poolMap = new Map();
      const retakeMap = new Map();
      const passedMap = new Map();
      const enrolledMap = new Map();
      // 查询返回 null 表示分页总数未知，旧版直接提供的课程池没有此字段。
      let missingPool = courses === null || rec.coursesComplete === false || rec.coursesComplete === null;
      for (const c of (courses || [])) {
        const code = codeOf(c);
        if (!code) continue;
        detailCodes.add(code);
        if (!doneCodes.has(code) && !pickedCodes.has(code) && !poolMap.has(code)) poolMap.set(code, c);
        if (isRetakeStatus(c.status) && !passedCodes.has(code) && !retakeMap.has(code)) retakeMap.set(code, c);
        if (statusText(c.status) === '已通过' && !passedMap.has(code)) passedMap.set(code, c);
        const enrolledHere = statusText(c.status) === '已选' || currentCodes?.has(code);
        if (enrolledHere && !passedCodes.has(code) && !enrolledMap.has(code)) enrolledMap.set(code, c);
      }
      for (const kid of kids) {
        for (const c of (rowCodes.get(kid) || [])) codes.add(c);
        for (const [code, item] of (rowPoolMaps.get(kid) || new Map())) if (!poolMap.has(code)) poolMap.set(code, item);
        for (const [code, item] of (rowRetakeMaps.get(kid) || new Map())) if (!retakeMap.has(code)) retakeMap.set(code, item);
        for (const [code, item] of (rowPassedMaps.get(kid) || new Map())) if (!passedMap.has(code)) passedMap.set(code, item);
        for (const [code, item] of (rowEnrolledMaps.get(kid) || new Map())) if (!enrolledMap.has(code)) enrolledMap.set(code, item);
        if (missingPoolMap.get(kid)) missingPool = true;
      }
      if (kids.length === 0) {
        const av = rec.availableCount;
        const avNum = typeof av === 'number' ? av : (typeof av === 'string' && av.trim() !== '' ? Number(av) : NaN);
        if (Number.isInteger(avNum) && avNum >= 0 && avNum > detailCodes.size) missingPool = true;
      }
      rowCodes.set(id, codes);
      rowPoolMaps.set(id, poolMap);
      rowRetakeMaps.set(id, retakeMap);
      rowPassedMaps.set(id, passedMap);
      rowEnrolledMaps.set(id, enrolledMap);
      missingPoolMap.set(id, missingPool);
      const pool = Array.from(poolMap.values());
      const retakes = Array.from(retakeMap.values());
      const passed = Array.from(passedMap.values());
      const enrolled = Array.from(enrolledMap.values()).filter(item => !passedMap.has(codeOf(item)));
      // 规划页用全方案候选学分核对必修缺口，含本期未开课。明细或学分未知时用 null，空池为 0。
      let poolCredits = missingPool ? null : 0;
      if (poolCredits !== null) {
        let totalCents = 0;
        for (const item of pool) {
          const c = progressNum(item.credits);
          if (c === null) { poolCredits = null; break; }
          totalCents += cents(c);
        }
        if (poolCredits !== null) poolCredits = totalCents / 100;
      }
      const rowPicked = picked.filter(t => codes.has(codeOf(t)));
      const pickedCredits = sumPickedCredits(rowPicked, id);
      const req = progressNum(rec.requiredCredits);
      const earned = progressNum(rec.earnedCredits);
      const current = progressNum(rec.currentCredits);
      const remaining = req === null || earned === null || current === null || pickedCredits === null
        ? null
        : Math.max(0, cents(req) - cents(earned) - cents(current) - cents(pickedCredits)) / 100;
      rowById.set(id, { ...rec, depth, pickedCredits, remaining, picked: rowPicked, pool, poolCredits, retakes, passed, enrolled });
    }

    const rows = orderEntries.map(({ id }) => rowById.get(id));
    const pickedCredits = sumPickedCredits(picked, null);
    return { picked, pickedCredits, unmatched, rows };
  }

  // 学校可能复用课号及班号，同号异名分开核算。
  function academicKey(item) {
    const raw = item?.courseNumber ?? item?.courseCode;
    const code = typeof raw === 'string' || Number.isFinite(raw) ? String(raw).trim() : '';
    const name = normalizeName(item?.courseName || item?.name);
    return code && name ? JSON.stringify([code, name]) : code;
  }

  // 未通过判定：学校明确 passed:false 或「未通过」类状态即算挂科；
  // 缓考/缺考/未知这类结果不可判定，不推断挂科，留待核对。
  const UNDECIDED_SCORE = /^(缓考|缺考|未考|待考|待定|未知|未出分|免修|免听|申请中|无成绩|-|—)$/;
  function failedAttempt(a) {
    const score = sstr(a.score).trim();
    const zeroGpa = /^0(?:\.0+)?$/.test(sstr(a.gpa).trim());
    // 结果不可判定（缓考/缺考/未知…）：不推断挂科，留给待核对。
    if (UNDECIDED_SCORE.test(score) && !zeroGpa) return false;
    if (a.passed === true) return false;
    // 学校明确给 passed:false 就是未通过，哪怕没有数字分数。
    if (a.passed === false) return true;
    // 没有布尔标志时，只认文字结论或 0 绩点，不靠数字分数自行推断。
    return zeroGpa || ['不及格', '不合格', '未通过', '未及格'].includes(score);
  }

  // 课程身份跨学期复用，班号只描述一次开班。缺号的成绩保留原行，不据此抵扣学校课程。
  function linkAcademicCourses({ progress, attempts = [], program, recommended = [], planned = [], explicitLimits = [], currentTerm = '', currentSelectedCredits = null, selectedCourses = [] }) {
    const nodes = progress?.nodes || [];
    const byId = new Map(nodes.map(n => [n.id, n]));
    const courses = new Map();
    const groupLabel = name => /(?:必修|选修)(?:课程|课)?$/.test(name) && !/^(必修|选修)$/.test(name) ? name : '';
    function include(item) {
      const courseName = sstr(item.courseName || item.name).trim();
      const courseNumber = sstr(item.courseNumber || item.courseCode).trim();
      const key = academicKey(item) || 'plan:' + courseKey(courseName, item.credits);
      if (!courses.has(key)) courses.set(key, {
        courseKey: key, courseName, courseNumber, courseCode: courseNumber, credits: null,
        category: '', group: '', knowledgeGroup: '', kind: '', status: '', nodeIds: [], planTerm: '',
      });
      const c = courses.get(key);
      c.credits ??= item.credits ?? item.credit ?? null;
      c.category ||= item.category || '';
      c.group ||= canonicalGroupName(groupLabel(item.group) || groupLabel(item.category));
      if (item.group && !groupLabel(item.group)) c.knowledgeGroup ||= item.group;
      if (item.status === '已通过' || item.passed === true) c.status = '已通过';
      else if (c.status !== '已通过' && item.status === '已选') c.status = '已选';
      else if (!c.status && (/^(不及格|需重修|待重修|未通过|未及格)$/.test(item.status) || failedAttempt(item))) c.status = '需重修';
      return c;
    }
    for (const node of nodes) {
      const path = [];
      for (let p = node; p && path.length < nodes.length; p = byId.get(p.parentId)) path.push(p);
      for (const item of node.courses || []) {
        const c = include(item);
        c.nodeIds.push(node.id);
        c.kind ||= path.find(p => p.kind)?.kind || '';
        c.group ||= canonicalGroupName(groupLabel(path.find(p => groupLabel(p.name))?.name));
        if (canonicalGroupName(node.name) !== c.group && (node.parentId || node.name?.includes('知识群'))) c.knowledgeGroup ||= node.name;
        c.category ||= c.group || node.name;
      }
    }
    for (const item of Array.isArray(program?.courses) ? program.courses : []) {
      if (!item || item.placeholder || !(item.courseName || item.name) || /补足/.test(item.courseName || item.name)) continue;
      const c = include(item);
      c.planTerm = item.planTerm || item.term || '';
      c.kind ||= item.kind || '';
      c.inProgram = true;
    }
    for (const item of recommended) {
      if (!item.courseNumber || !item.courseName) continue;
      const c = include(item);
      c.offered = true;
      c.planTerm = progress?.selectionTerm || c.planTerm;
      c.category ||= item.courseNatureName || '';
      c.group ||= canonicalGroupName(groupLabel(c.category));
      // 目录「已选」只代表本期选了这门（可能还在选课系统里），不等于学校已计入在读；
      // 两者必须分开：已在读由 status=已选 承接（不再进第六表），目录已选保留行并打标记。
      if (item.selected === true && c.status !== '已通过') c.status = '已选';
      if (item.alreadySelected === true || item.isChoose === true) c.alreadySelected = true;
    }
    const byName = new Map();
    for (const c of courses.values()) {
      const key = courseKey(c.courseName, c.credits);
      byName.set(key, byName.has(key) ? null : c);
    }
    for (const term of planned || []) for (const item of term.courses || []) {
      if (item.placeholder) continue;
      const c = academicKey(item) ? courses.get(academicKey(item)) : byName.get(courseKey(item.courseName, item.credits));
      if (c) c.planTerm ||= term.term;
    }
    for (const item of attempts) {
      if (!academicKey(item)) continue;
      let c = courses.get(academicKey(item));
      const verdict = sstr(item.status).trim();
      const undecided = /^(缓考|缺考|未考|待考|待定|未知|未出分|申请中|无成绩)$/.test(sstr(item.score).trim());
      if (!c && (failedAttempt(item) || item.passed === true || undecided)) {
        // 方案池外的成绩：仍建行以免丢失。有明确必修/选修类别才定性，缺归属证据的标待核对。
        const label = sstr(item.category || item.group || item.kind);
        const failed = failedAttempt(item) || /^(未通过|未及格|不及格|需重修|待重修)$/.test(verdict);
        // 有课程性质（必修/选修）才定性；缺归属证据的标待核对，避免把无关失败课硬列为必修重修。
        const status = failed ? (/必修|选修/.test(label) ? '需重修' : '待核对') : (undecided ? '待核对' : '');
        c = {
          courseKey: academicKey(item), courseName: sstr(item.courseName || item.name).trim(),
          courseNumber: sstr(item.courseNumber || item.courseCode).trim(), courseCode: sstr(item.courseNumber || item.courseCode).trim(),
          credits: item.credits ?? item.credit ?? null, category: label,
          group: canonicalGroupName(groupLabel(item.group) || groupLabel(item.category)), knowledgeGroup: '', kind: '',
          status, nodeIds: [], planTerm: '', inProgram: false, unlinked: true, undecided,
        };
        courses.set(c.courseKey, c);
      }
      if (!c) continue;
      if (undecided) c.undecided = true;
      include(item);
      c.group = canonicalGroupName(groupLabel(item.group) || groupLabel(item.category)) || c.group;
    }
    // 成绩可能新到旧排列：只要出现过通过，就以已通过为准（只对池外行有影响，正常行 include 时已处理）。
    if ([...courses.values()].some(c => c.unlinked)) {
      const passedKeys = new Set();
      for (const item of attempts) if (item && item.passed === true) passedKeys.add(academicKey(item));
      for (const key of passedKeys) {
        const c = courses.get(key);
        if (c && c.status !== '已通过') c.status = '已通过';
      }
    }
    const linked = attempts.map(item => {
      const key = academicKey(item);
      const c = courses.get(key);
      const group = canonicalGroupName(groupLabel(item.group) || groupLabel(item.category)) || c?.group || '';
      const knowledgeGroup = item.knowledgeGroup || (canonicalGroupName(item.group) !== group && item.group) || c?.knowledgeGroup || '';
      return { ...item, courseKey: key, group, knowledgeGroup, category: item.category || c?.category || '' };
    });
    const requirements = nodes.filter(n => n.requiredCredits > 0).map(n => ({
      id: n.id, name: n.name, minCredits: n.requiredCredits, match: { group: [canonicalGroupName(n.name)].filter(Boolean) },
    }));
    const list = [...courses.values()];
    const result = {
      attempts: linked,
      nodes: nodes.map(n => ({ ...n, courses: n.courses?.map(item => {
        const c = courses.get(academicKey(item));
        return c ? { ...item, courseKey: c.courseKey, status: c.status || item.status } : item;
      }) ?? null })),
      program: program || list.length || requirements.length ? {
        programId: '学校学业完成 · 已知课程', totalCredits: progress?.requiredCredits, requirements, ...program, courses: list,
      } : null,
    };
    // #2140：一次算好课程群三列与分学期上限，前端直接读，不再各自按课程重算。
    result.creditSummary = programCreditColumns({ progress, program: result.program, attempts: linked, selectedCourses });
    result.creditLimits = inferTermCreditLimit({ attempts: linked, selectedCourses, currentTerm, termCreditLimits: explicitLimits });
    return result;
  }

  // 第六表：只回答「离毕业还差什么」，行上带足够标记供前端显示，不做任何推断。
  // - 必修缺口：即使已列首选也保留行（含首选已把缺口补齐的情况），用 picked 标注；
  // - 纯选修失败：不进第六表（历史记录仍保留在成绩/学业页）；
  // - 学校已计入在读（selected/已选）与目录已选（alreadySelected）区分；
  // - 缓考等「有明确待出分证据」的课列待核对，不当欠修。
  function futureCourses(data, plan, selected) {
    const pickedKeys = new Set();
    for (const item of plan.picked || []) {
      pickedKeys.add(academicKey(item));
      if (item && item.courseKey) pickedKeys.add(item.courseKey);
    }
    const selectedKeys = new Set();
    for (const item of selected || []) {
      selectedKeys.add(academicKey(item));
      if (item && item.courseKey) selectedKeys.add(item.courseKey);
    }
    const gaps = new Map();
    for (const row of plan.rows) {
      gaps.set(row.id, row.requiredCredits === 0 ? gaps.get(row.parentId) : row.remaining);
    }
    const all = data.program && Array.isArray(data.program.courses) ? data.program.courses : [];
    const labelOf = c => c.kind || c.group || c.category || '';
    const isRequired = c => /必修/.test(labelOf(c));
    const isElective = c => /选修/.test(labelOf(c));
    const knownStatus = c => c.status === '已通过' || c.status === '已选';
    const result = [];
    const priority = ['需重修', '待修必修', '推荐选修', '待核对'];
    for (const c of all) {
      const key = c.courseKey || academicKey(c);
      if (knownStatus(c) || selectedKeys.has(key)) continue;
      const nodes = Array.isArray(c.nodeIds) ? c.nodeIds : [];
      const remainings = nodes.map(id => Number(gaps.get(id)) || 0);
      const remaining = remainings.reduce((sum, n) => sum + Math.max(0, n), 0);
      const short = remainings.some(n => n > 0);
      const picked = pickedKeys.has(key) || pickedKeys.has(academicKey(c));
      let status = c.status;
      // 缓考/缺考等：有明确待出分证据，列待核对，不按欠修处理。
      if (!status && c.undecided === true) status = '待核对';
      if (!status && (nodes.length || c.inProgram) && isRequired(c)) status = '待修必修';
      if (status === '需重修' && isElective(c)) continue;
      if (!status && isElective(c) && !short) continue;
      if (!status && isElective(c) && short) status = '推荐选修';
      // 必修缺口已被首选补齐（remaining 全 0）时仍要保留，交给前端显示「待修必修 · 已列首选」。
      if (!status && remainings.length && !short) continue;
      if (!status && !c.offered && !c.planTerm) continue;
      // 已列首选的推荐/待核对行不再重复列；必修与需重修仍保留。
      if (picked && status !== '待修必修' && status !== '需重修' && status !== '待核对') continue;
      result.push({ ...c, status: status || '待核对', picked, remaining: Math.round(remaining * 100) / 100 });
    }
    return result.sort((a, b) => Number(!!b.offered) - Number(!!a.offered)
      || priority.indexOf(a.status) - priority.indexOf(b.status)
      || Number(!!a.picked) - Number(!!b.picked));
  }
  function round2(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }

  // 学分只在「明确大于 0 的数字」时算已知；缺失或 0 当未知，不按 0 计入汇总。
  // 允许 0 的数值：0 是「确实是 0」，缺失才是未知（null）。
  function knownNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
  }

  function creditNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  function termOf(item) {
    return normalizeTerm(sstr(item && (item.term || item.termCode || item.semester || item.termName)).trim());
  }

  function isSummerTerm(term) {
    return /-3$/.test(sstr(term)) || /暑/.test(sstr(term));
  }

  function factKeyOf(item) {
    const direct = sstr(item && item.courseKey);
    if (direct) return direct;
    const key = academicKey(item);
    if (key) return key;
    const name = sstr(item && (item.courseName || item.name)).trim();
    return name ? courseKey(name, item && item.credits) : '';
  }

  // 学校两套课程群名混用：学业完成/成绩里是「基础必修课、专业选修课、通识教育必修课」，
  // 培养方案里常写成「基础教育必修课、专业教育选修课」。按用户口径统一取成绩那套短名，
  // 「X教育(必修/选修)课」折叠成「X(必修/选修)课」，通识教育保持原样（没有「通识」短名）。
  function canonicalGroupName(value) {
    const name = sstr(value).replace(/\s+/g, '').trim();
    if (!name) return '';
    const folded = /^(基础|专业)教育(必修|选修)课$/.exec(name);
    if (folded) return folded[1] + folded[2] + '课';
    return name;
  }

  function groupNamesOf(item) {
    const names = [];
    for (const raw of [item && item.group, item && item.knowledgeGroup, item && item.category]) {
      const name = canonicalGroupName(raw);
      if (name && !names.includes(name)) names.push(name);
    }
    return names;
  }

  // 每门课的事实：学分/所属群/是否通过/是否选过/修读次数/首次通过学期。
  // 三路来源合并：历次成绩（含通过未过）、方案课程池、本期在读（selectedCourses）。
  // 「已选」只认这四类证据；方案里状态未知的课不算已选（#2148）。
  function collectCourseFacts(input) {
    const source = input && typeof input === 'object' ? input : {};
    const facts = new Map();
    const ensure = (key, seed) => {
      if (!key) return null;
      if (!facts.has(key)) {
        facts.set(key, {
          key, courseCode: '', courseName: '', credits: null, groups: [], terms: [], nodeIds: [],
          passed: false, chosen: false, attempts: 0, firstPassTerm: '', firstPassScore: '',
          inProgram: false, status: '', detailKnown: false,
        });
      }
      const fact = facts.get(key);
      if (seed) {
        if (!fact.courseCode && seed.courseCode) fact.courseCode = seed.courseCode;
        if (!fact.courseName && seed.courseName) fact.courseName = seed.courseName;
        if (fact.credits === null && seed.credits != null) fact.credits = seed.credits;
      }
      return fact;
    };
    const addGroups = (fact, names) => {
      for (const name of names) if (!fact.groups.includes(name)) fact.groups.push(name);
    };
    const codeOf = item => sstr(item && (item.courseCode || item.courseNumber)).trim();
    const nameOf = item => sstr(item && (item.courseName || item.name)).trim();
    for (const item of Array.isArray(source.attempts) ? source.attempts : []) {
      if (!item || typeof item !== 'object') continue;
      const fact = ensure(factKeyOf(item), { courseCode: codeOf(item), courseName: nameOf(item), credits: creditNumber(item.credits != null ? item.credits : item.credit) });
      if (!fact) continue;
      fact.chosen = true;
      fact.attempts += 1;
      fact.detailKnown = true;
      addGroups(fact, groupNamesOf(item));
      const term = termOf(item);
      if (term && !fact.terms.includes(term)) fact.terms.push(term);
      if (item.passed === true) {
        fact.passed = true;
        if (!fact.firstPassTerm || (term && term < fact.firstPassTerm)) {
          fact.firstPassTerm = term || fact.firstPassTerm;
          fact.firstPassScore = sstr(item.score).trim();
        }
      }
    }
    const program = source.program && typeof source.program === 'object' ? source.program : null;
    for (const course of program && Array.isArray(program.courses) ? program.courses : []) {
      if (!course || typeof course !== 'object') continue;
      const fact = ensure(factKeyOf(course), { courseCode: codeOf(course), courseName: nameOf(course), credits: creditNumber(course.credits != null ? course.credits : course.credit) });
      if (!fact) continue;
      fact.inProgram = true;
      fact.detailKnown = true;
      if (Array.isArray(course.nodeIds)) for (const id of course.nodeIds) {
        const value = String(id);
        if (!fact.nodeIds.includes(value)) fact.nodeIds.push(value);
      }
      addGroups(fact, groupNamesOf(course));
      const status = sstr(course.status).trim();
      if (status) fact.status = status;
      // 程序里已通过的课一定算「修过」，所以必须计入累计已选，不能只算已修。
      if (status === '已通过') { fact.passed = true; fact.chosen = true; }
      if (status === '已选' || course.alreadySelected === true) fact.chosen = true;
      const term = sstr(course.planTerm).trim();
      if (term && !fact.terms.includes(normalizeTerm(term))) fact.terms.push(normalizeTerm(term));
    }
    for (const course of Array.isArray(source.selectedCourses) ? source.selectedCourses : []) {
      if (!course || typeof course !== 'object') continue;
      const fact = ensure(factKeyOf(course), { courseCode: codeOf(course), courseName: nameOf(course), credits: creditNumber(course.credits != null ? course.credits : course.credit) });
      if (!fact) continue;
      fact.chosen = true;
      fact.detailKnown = true;
      addGroups(fact, groupNamesOf(course));
    }
    return [...facts.values()];
  }

  // 课程群要求：progress.nodes 优先（学校学业完成），回退 program.requirements 的 match.group。
  // 学校学业完成汇总口径：earnedCredits 是已修，currentCredits 只是「本期已选」。
  // 没有课程明细时，累计已选 = 已修 + 本期在读，避免出现「已选 2 < 已修 4」的矛盾。
  function summaryCreditsOf(entry) {
    const earned = knownNumber(entry && entry.earnedCredits);
    const current = knownNumber(entry && entry.currentCredits);
    if (earned === null && current === null) return { passed: 0, selected: null };
    return {
      passed: earned === null ? 0 : earned,
      selected: round2((earned === null ? 0 : earned) + (current === null ? 0 : current)),
    };
  }

  function requirementIndex(input) {
    const source = input && typeof input === 'object' ? input : {};
    const progress = source.progress && typeof source.progress === 'object' ? source.progress : null;
    const program = source.program && typeof source.program === 'object' ? source.program : null;
    const byName = new Map();
    const parentOf = new Map();
    const put = (name, entry) => {
      const key = canonicalGroupName(name);
      if (!key) return;
      // 统一显示规范名：方案长名（基础教育必修课）折叠成成绩短名（基础必修课），一列只留一行。
      const record = { ...entry, name: key };
      const prev = byName.get(key);
      if (!prev) byName.set(key, record);
      else if (prev.requiredCredits === null && record.requiredCredits !== null) byName.set(key, record);
    };
    for (const node of progress && Array.isArray(progress.nodes) ? progress.nodes : []) {
      if (!node || typeof node !== 'object') continue;
      const id = sstr(node.id).trim();
      if (id && node.parentId != null) parentOf.set(id, sstr(node.parentId).trim());
      put(node.name, {
        id, name: sstr(node.name).trim(),
        requiredCredits: creditNumber(node.requiredCredits != null ? node.requiredCredits : node.minCredits),
        // 学校学业完成已给的群汇总：没有明细时直接用它，有明细时以明细为准，避免重复累加。
        earnedCredits: knownNumber(node.earnedCredits != null ? node.earnedCredits : node.passedCredits),
        currentCredits: knownNumber(node.currentCredits != null ? node.currentCredits : node.selectedCredits),
        kind: sstr(node.kind || node.dimension).trim(),
        isTop: !sstr(node.parentId).trim() || sstr(node.parentId).trim() === '-1',
      });
    }
    for (const req of program && Array.isArray(program.requirements) ? program.requirements : []) {
      if (!req || typeof req !== 'object') continue;
      const groups = req.match && Array.isArray(req.match.group) ? req.match.group : [];
      const names = groups.length ? groups.map(sstr) : [sstr(req.name).trim()];
      for (const name of names) {
        put(name, {
          id: sstr(req.id).trim(), name: sstr(name).trim(),
          requiredCredits: creditNumber(req.minCredits),
          earnedCredits: knownNumber(req.earnedCredits),
          currentCredits: knownNumber(req.currentCredits),
          kind: sstr(req.kind || req.dimension).trim(),
          isTop: !req.subRequirements || sstr(req.dimension).trim() !== 'category',
        });
      }
    }
    return { byName, parentOf };
  }

  // 二维表课程群三列（#2140/#2148）：要求 / 已选 / 已修。
  // - 已选 = 历次成绩实际选过（含已通过、未通过）+ 本期在读，按 courseKey 去重；方案里状态未知的课不算；
  // - 已修 = 已通过（status=已通过 或成绩 passed:true）去重；
  // - 要求取学校学业完成节点，回退方案要求；未知给 null，不猜 0；
  // - 知识群同样给要求，但 totals 默认不计入（避免与所属课程群重复相加）。
  function summarizeMatrixGroupCredits(input) {
    const source = input && typeof input === 'object' ? input : {};
    const columns = Array.isArray(source.columns) ? [...new Set(source.columns.map(name => canonicalGroupName(name)).filter(Boolean))] : [];
    const facts = collectCourseFacts(source);
    const index = requirementIndex(source);
    const names = columns.length ? columns : [...index.byName.keys()];
    const rows = names.map(name => {
      const fact = index.byName.get(name) || { id: '', name, requiredCredits: null, kind: '', isTop: true };
      const inGroup = facts.filter(item => item.groups.includes(name));
      const passedKeys = new Set();
      const chosenKeys = new Set();
      let passed = 0;
      let chosen = 0;
      let unknownSelected = 0;
      let unknownPassed = 0;
      for (const item of inGroup) {
        if (item.chosen) {
          if (!chosenKeys.has(item.key)) {
            chosenKeys.add(item.key);
            if (item.credits === null) unknownSelected += 1;
            else chosen = round2(chosen + item.credits);
          }
        }
        if (item.passed) {
          if (!passedKeys.has(item.key)) {
            passedKeys.add(item.key);
            if (item.credits === null) unknownPassed += 1;
            else passed = round2(passed + item.credits);
          }
        }
      }
      const isKnowledge = /knowledge|知识群/.test(sstr(fact.kind));
      // 有课程明细就以明细为准（避免与学校汇总重复）；没有明细时用学校给的群汇总，仍没有才算未知。
      // 只有「已修或已选」才算有明细证据；池内只有待修/未知候选时不能把学校汇总覆盖成 0。
      const hasDetail = inGroup.some(item => item.passed || item.chosen);
      const summary = summaryCreditsOf(fact);
      const passedCredits = hasDetail ? passed : summary.passed;
      const selectedCredits = hasDetail ? chosen : summary.selected;
      return {
        group: name,
        id: fact.id || '',
        kind: fact.kind || '',
        requiredCredits: fact.requiredCredits !== undefined ? fact.requiredCredits : null,
        selectedCredits,
        passedCredits,
        unknownSelected: hasDetail ? unknownSelected : 0,
        unknownPassed: hasDetail ? unknownPassed : 0,
        courses: inGroup.length,
        hasDetail,
        fromSummary: !hasDetail && summary.selected !== null,
        isKnowledge,
        countsInTotal: !isKnowledge,
      };
    });
    const totalRequiredList = rows.filter(row => row.countsInTotal && row.requiredCredits !== null);
    const totalRequired = totalRequiredList.length ? round2(totalRequiredList.reduce((s, row) => s + row.requiredCredits, 0)) : null;
    const selectedKnown = rows.filter(row => row.countsInTotal && row.selectedCredits !== null);
    const totalSelected = selectedKnown.length ? round2(selectedKnown.reduce((s, row) => s + row.selectedCredits, 0)) : null;
    const totalPassed = round2(rows.filter(row => row.countsInTotal).reduce((s, row) => s + row.passedCredits, 0));
    return { rows, totalRequired, totalSelected, totalPassed };
  }

  // 分学期已选学分（#2148）：只按每学期自己的选课求和，不跨期套值、不取整。
  // 入参：历次成绩（含通过/未过）+ 本期在读 selectedCourses + 手填 termCreditLimits。
  function inferTermCreditLimit(input) {
    const source = input && typeof input === 'object' ? input : {};
    const explicit = new Map();
    for (const item of Array.isArray(source.termCreditLimits) ? source.termCreditLimits : []) {
      if (!item || typeof item !== 'object') continue;
      const term = normalizeTerm(sstr(item.term || item.termCode).trim());
      const value = creditNumber(item.termCreditLimit != null ? item.termCreditLimit : item.limit);
      if (term && value !== null) explicit.set(term, round2(value));
    }
    const buckets = new Map();
    const bucketOf = term => {
      if (!buckets.has(term)) buckets.set(term, { term, keys: new Set(), unknownKeys: new Set(), credits: 0, retakeCredits: 0 });
      return buckets.get(term);
    };
    for (const item of Array.isArray(source.attempts) ? source.attempts : []) {
      if (!item || typeof item !== 'object') continue;
      const term = termOf(item);
      const key = factKeyOf(item);
      if (!term || !key) continue;
      const bucket = bucketOf(term);
      if (bucket.keys.has(key) || bucket.unknownKeys.has(key)) continue;
      const value = creditNumber(item.credits != null ? item.credits : item.credit);
      if (value === null) bucket.unknownKeys.add(key);
      else {
        bucket.keys.add(key);
        bucket.credits = round2(bucket.credits + value);
        if (item.retake === true) bucket.retakeCredits = round2(bucket.retakeCredits + value);
      }
    }
    const currentTerm = normalizeTerm(sstr(source.currentTerm || source.selectionTerm).trim());
    for (const course of Array.isArray(source.selectedCourses) ? source.selectedCourses : []) {
      if (!course || typeof course !== 'object') continue;
      const key = factKeyOf(course);
      if (!key) continue;
      const term = termOf(course) || currentTerm;
      if (!term) continue;
      const bucket = bucketOf(term);
      if (bucket.keys.has(key) || bucket.unknownKeys.has(key)) continue;
      const value = creditNumber(course.credits != null ? course.credits : course.credit);
      if (value === null) bucket.unknownKeys.add(key);
      else {
        bucket.keys.add(key);
        bucket.credits = round2(bucket.credits + value);
      }
    }
    const terms = [...buckets.values()].map(bucket => {
      const explicitLimit = explicit.get(bucket.term);
      const known = bucket.keys.size > 0;
      return {
        term: bucket.term,
        isSummer: isSummerTerm(bucket.term),
        courses: bucket.keys.size + bucket.unknownKeys.size,
        credits: known ? round2(bucket.credits) : null,
        unknownCourses: bucket.unknownKeys.size,
        retakeCredits: round2(bucket.retakeCredits),
        // 每期上限是该期已选总和，先求和再向上取整（不逐课取整）；手填限额优先且保留原值。
        // 明细里的课程/已选/已修学分仍保留小数，只有「学期上限」是整数。
        limit: explicitLimit !== undefined ? explicitLimit : (known ? Math.ceil(round2(bucket.credits)) : null),
        limitSource: explicitLimit !== undefined ? 'explicit' : (known ? 'term-total' : 'none'),
      };
    }).sort((a, b) => a.term.localeCompare(b.term));
    const byTerm = {};
    const byTermCredits = {};
    for (const term of terms) { byTerm[term.term] = term.limit; byTermCredits[term.term] = term.credits; }
    const current = currentTerm ? terms.find(term => term.term === currentTerm) : null;
    return {
      terms,
      byTerm,
      byTermCredits,
      summerTerms: terms.filter(term => term.isSummer),
      currentTerm: currentTerm || '',
      currentLimit: current ? current.limit : null,
      currentLimitSource: current ? current.limitSource : 'none',
      explicit: { used: explicit.size > 0 },
      source: terms.length ? 'history' : 'none',
    };
  }

  function termCreditLimits(attempts, options) {
    const opts = options && typeof options === 'object' ? options : {};
    return inferTermCreditLimit({
      attempts,
      selectedCourses: opts.selectedCourses || (opts.currentSelectedCredits ? [{ courseKey: '__current__', credits: opts.currentSelectedCredits }] : []),
      currentTerm: opts.currentTerm || '',
      termCreditLimits: opts.explicitLimits || opts.termCreditLimits || [],
    });
  }

  function programCreditColumns(input) {
    const source = input && typeof input === 'object' ? input : {};
    const facts = collectCourseFacts(source);
    const index = requirementIndex(source);
    const progress = source.progress && typeof source.progress === 'object' ? source.progress : null;
    const nodes = progress && Array.isArray(progress.nodes) ? progress.nodes : [];
    const requirements = [];
    for (const [name, entry] of index.byName) {
      if (entry.requiredCredits === null) continue;
      requirements.push(entry);
    }
    // 方案外的课也有学校给的课程群（基础必修/基础选修/专业必修/专业选修/通识教育等）：
    // 有归属就归群（要求给 null、标 observed），不要求先入方案池；没有群证据的才留在未标注桶里待核对。
    const seenNames = new Set(requirements.map(entry => entry.name));
    for (const item of facts) for (const name of item.groups) {
      if (seenNames.has(name)) continue;
      seenNames.add(name);
      requirements.push({ id: '', name, requiredCredits: null, earnedCredits: null, currentCredits: null, kind: 'observed', isTop: true, observed: true });
    }
    const groups = requirements.map(entry => {
      const inGroup = facts.filter(item => item.groups.includes(entry.name));
      const sums = tallyFacts(inGroup);
      // 只有「已修或已选」才算有明细证据；池内只有待修/未知候选时不能把学校汇总覆盖成 0。
      const hasDetail = inGroup.some(item => item.passed || item.chosen);
      const summary = summaryCreditsOf(entry);
      const passedCredits = hasDetail ? sums.passedCredits : summary.passed;
      const selectedCredits = hasDetail ? sums.selectedCredits : summary.selected;
      return {
        id: entry.id || '',
        name: entry.name,
        requiredCredits: entry.requiredCredits,
        passedCredits,
        selectedCredits,
        remainingCredits: entry.requiredCredits === null ? null : round2(Math.max(0, entry.requiredCredits - passedCredits)),
        unknownPassed: hasDetail ? sums.unknownPassed : 0,
        unknownSelected: hasDetail ? sums.unknownSelected : 0,
        courses: inGroup.length,
        passedCourses: sums.passedCourses,
        selectedCourses: hasDetail ? sums.selectedCourses : 0,
        passedRows: sums.passedRows,
        hasDetail,
        fromSummary: !hasDetail && summary.selected !== null,
        observed: entry.observed === true,
        isTop: entry.isTop,
      };
    });
    const covered = new Set();
    for (const entry of requirements) for (const item of facts) if (item.groups.includes(entry.name)) covered.add(item.key);
    const orphanFacts = facts.filter(item => !covered.has(item.key));
    const orphan = tallyFacts(orphanFacts);
    const all = tallyFacts(facts);
    const topRequired = groups.filter(g => g.isTop && g.requiredCredits !== null).reduce((s, g) => s + g.requiredCredits, 0);
    const programTotal = creditNumber(source.program && source.program.totalCredits);
    const progressTotal = creditNumber(progress && progress.requiredCredits);
    return {
      groups,
      rows: groups,
      unknown: {
        rows: orphan.passedRows,
        courses: orphanFacts.length,
        passedCredits: orphan.passedCredits,
        selectedCredits: orphan.selectedCredits,
        unknownPassed: orphan.unknownPassed,
        unknownSelected: orphan.unknownSelected,
      },
      totals: (() => {
        // 合计按顶层群相加（父子不重复）；没有顶层群时退回按课程去重的结果。
        // 混合来源：有明细的群按课程 key 去重累加，只有学校汇总的群直接加各自的汇总值，
        // 这样「有汇总的群」不会被「有成绩的群」抹掉，也不会把同一门课算两次。
        const topGroups = groups.filter(group => group.isTop);
        const seenPassed = new Set();
        const seenSelected = new Set();
        let passedSum = 0;
        let selectedSum = 0;
        let selectedKnown = false;
        // 未归属任何课程群的成绩也要计入合计（它们只出现在未标注桶里，不能凭空消失）。
        const coveredKeys = new Set();
        for (const group of groups) for (const item of facts) if (item.groups.includes(group.name)) coveredKeys.add(item.key);
        for (const group of topGroups) {
          if (group.fromSummary) {
            passedSum = round2(passedSum + group.passedCredits);
            if (group.selectedCredits !== null) { selectedSum = round2(selectedSum + group.selectedCredits); selectedKnown = true; }
            continue;
          }
          for (const item of facts) {
            if (!item.groups.includes(group.name)) continue;
            if (item.passed && !seenPassed.has(item.key)) {
              seenPassed.add(item.key);
              if (item.credits !== null) passedSum = round2(passedSum + item.credits);
            }
            if (item.chosen && !seenSelected.has(item.key)) {
              seenSelected.add(item.key);
              if (item.credits !== null) { selectedSum = round2(selectedSum + item.credits); selectedKnown = true; }
            }
          }
        }
        for (const item of facts) {
          if (coveredKeys.has(item.key)) continue;
          if (item.passed && !seenPassed.has(item.key)) {
            seenPassed.add(item.key);
            if (item.credits !== null) passedSum = round2(passedSum + item.credits);
          }
          if (item.chosen && !seenSelected.has(item.key)) {
            seenSelected.add(item.key);
            if (item.credits !== null) { selectedSum = round2(selectedSum + item.credits); selectedKnown = true; }
          }
        }
        return {
          requiredCredits: progressTotal !== null ? progressTotal : (programTotal !== null ? programTotal : (topRequired > 0 ? round2(topRequired) : null)),
          passedCredits: passedSum,
          selectedCredits: selectedKnown ? selectedSum : null,
          unknownPassed: all.unknownPassed,
          unknownSelected: all.unknownSelected,
        };
      })(),
      source: requirements.length ? (index.byName.size ? 'program' : 'observed') : 'none',
      nodeCount: nodes.length,
    };
  }

  function tallyFacts(list) {
    const passed = new Map();
    const chosen = new Map();
    const unknownPassed = new Set();
    const unknownChosen = new Set();
    const detail = new Map();
    for (const item of list) {
      if (item.passed) {
        if (item.credits === null) unknownPassed.add(item.key);
        else passed.set(item.key, item.credits);
        if (!detail.has(item.key)) {
          detail.set(item.key, {
            courseKey: item.key,
            courseCode: item.courseCode,
            courseName: item.courseName,
            credits: item.credits,
            group: item.groups[0] || '',
            term: item.firstPassTerm || '',
            score: item.firstPassScore || '',
            attempts: item.attempts,
          });
        }
      }
      if (item.chosen) {
        if (item.credits === null) unknownChosen.add(item.key);
        else chosen.set(item.key, item.credits);
      }
    }
    const sum = map => round2([...map.values()].reduce((total, value) => total + value, 0));
    return {
      passedCredits: sum(passed),
      selectedCredits: sum(chosen),
      unknownPassed: unknownPassed.size,
      unknownSelected: unknownChosen.size,
      passedCourses: passed.size + unknownPassed.size,
      selectedCourses: chosen.size + unknownChosen.size,
      passedRows: [...detail.values()].sort((a, b) => sstr(a.term).localeCompare(sstr(b.term)) || a.courseName.localeCompare(b.courseName, 'zh-CN')),
    };
  }

  // 已修课程清单：右栏用。按 courseKey 去重，term/成绩取最早通过那次，重修给次数。
  function completedCourses(input) {
    const columns = programCreditColumns(input);
    const groups = columns.groups.map(g => ({
      id: g.id, name: g.name, requiredCredits: g.requiredCredits, credits: g.passedCredits, rows: g.passedRows,
    }));
    if (columns.unknown.rows.length) {
      groups.push({ id: '__unknown__', name: '未标注课程群', requiredCredits: null, credits: columns.unknown.passedCredits, rows: columns.unknown.rows, unknown: true });
    }
    const seen = new Set();
    const rows = [];
    for (const group of groups) for (const row of group.rows) {
      if (!row.courseKey || seen.has(row.courseKey)) continue;
      seen.add(row.courseKey);
      rows.push({ ...row, credits: row.credits === null ? null : Number(row.credits) });
    }
    rows.sort((a, b) => sstr(a.term).localeCompare(sstr(b.term)) || a.courseName.localeCompare(b.courseName, 'zh-CN'));
    return {
      rows,
      groups,
      totalCredits: round2(rows.reduce((total, row) => total + (Number(row.credits) || 0), 0)),
      unknownCredits: rows.filter(row => row.credits === null).length,
    };
  }

  // 未来规划右栏：只回选中群的已修明细（零已修群留空、匹配不到标 missing）。
  function groupPassedCourses(input, groupNames) {
    const columns = programCreditColumns(input);
    const wanted = Array.isArray(groupNames) ? [...new Set(groupNames.map(name => canonicalGroupName(name)).filter(Boolean))] : [];
    const names = wanted.length ? wanted : columns.groups.filter(g => g.isTop).map(g => g.name);
    const groups = names.map(name => {
      const hit = columns.groups.find(g => g.name === name);
      return hit
        ? { name, id: hit.id, requiredCredits: hit.requiredCredits, credits: hit.passedCredits, rows: hit.passedRows, unknown: hit.unknownPassed }
        : { name, id: '', requiredCredits: null, credits: 0, rows: [], unknown: 0, missing: true };
    });
    return { groups, totalCredits: round2(groups.reduce((s, g) => s + (g.credits || 0), 0)) };
  }



  function academicRecordCourses(record) {
    if (!Array.isArray(record)) {
      if (!isObj(record) || record.schemaVersion !== 1 || record.kind !== 'student-academic-record') {
        throw new Error('成绩记录必须是 student-academic-record v1 JSON');
      }
      if (!record.recordId) throw new Error('成绩记录缺少 recordId');
      record = record.attempts;
    }
    if (!Array.isArray(record)) throw new Error('成绩记录 attempts 必须是数组');
    for (const a of record) if (!isObj(a)) throw new Error('成绩记录 attempts 元素必须是对象');

    const readCredits = (v) => {
      if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    const slots = [];
    const byCode = new Map();
    for (const a of record) {
      const rawCode = a.courseCode;
      const code = typeof rawCode === 'string' ? rawCode.trim() : (typeof rawCode === 'number' && Number.isFinite(rawCode) ? String(rawCode) : '');
      const key = academicKey(a);
      let slot = code ? byCode.get(key) : null;
      if (!slot) {
        slot = { row: { courseNumber: code, courseName: '', credits: null, category: '', group: '', status: '' }, passed: false, failed: false };
        if (code) byCode.set(key, slot);
        slots.push(slot);
      }
      const r = slot.row;
      if (!r.courseName) r.courseName = sstr(a.courseName).trim();
      if (r.credits === null) r.credits = readCredits(a.credits);
      if (!r.category) r.category = sstr(a.category).trim();
      if (!r.group) r.group = sstr(a.group).trim();
      if (a.passed === true) slot.passed = true;
      if (failedAttempt(a)) slot.failed = true;
    }
    return slots
      .filter(s => s.passed || s.failed)
      .map(s => ({ ...s.row, status: s.passed ? '已通过' : '未通过' }));
  }

  return {
    CANDIDATE_STATUS,
    MAX_FALLBACKS,
    modeSwitchGroup,
  stepGroups,
    DEFAULT_GRAB_ACTION_GAP_MS: 300,
    TERMINAL_TASK_STATUSES: new Set(['paused', 'manual', 'locked', 'permanent-failed', 'max-attempts', 'deadline']),
    storedTaskMode,
    taskModeName: storedTaskMode,
    sameTerm,
    normalizeTerm,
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
    meetingsOfTarget,
    findTimeConflict,
    parseBeijingTime,
    normalizeTimeString,
    normalizeIsMajor,
    normalizeCandidateRow,
    parseCatalog,
    matchCourseToCandidates,
    preflightPlanTargets,
    fallbackPlanError,
    targetGroups,
    flattenTargetGroups,
    classifyFailure,
    explicitMaxAttempts,
    computeBackoffMs,
    isExactResultMatch,
    hasAnyPending,
    buildTimetableCourses,
    buildGapBoard,
    quickPickCategory,
    mergePresetTargets,
    selectedPresetTargets,
    isCapacityRejection,
    isQueueBusyMessage,
    scheduleRelation,
    planSnipRotation,
    academicKey,
    canonicalGroupName,
    linkAcademicCourses,
    futureCourses,
    programCreditColumns,
    termCreditLimits,
    completedCourses,
    groupPassedCourses,
    inferTermCreditLimit,
    summarizeMatrixGroupCredits,
    buildAcademicPlan,
    academicRecordCourses,
  };
});
