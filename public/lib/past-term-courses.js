/*
 * 过往学期课表数据纯函数模块（零持久化、零网络、CSP 安全，不写入或输出成绩分数/学号）。
 * 浏览器：window.PastTermCourses
 * Node：const PastTermCourses = require('./public/lib/past-term-courses.js')
 * 来源：历次成绩 / 学业已选明细提供学期、课程号、课程名与学分；既有目录快照按学期+课程号唯一匹配补足班号与教学时间，缺信息不猜。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./course-rules.js'));
  else root.PastTermCourses = factory(root.CourseRules);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Rules) {
  'use strict';

  const normalizeTerm = value => Rules.normalizeTerm(value);
  const sameTerm = (left, right) => Rules.sameTerm(left, right);

  function text(value) {
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return '';
  }

  function creditValue(value) {
    if (typeof value === 'string' && value.trim() !== '') value = Number(value.trim());
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  }

  function isObj(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function termOrder(value) {
    const m = /^(\d{4})-(\d{4})-(\d+)$/.exec(normalizeTerm(value));
    return m ? { start: Number(m[1]), term: Number(m[3]) } : null;
  }

  function belongsToArchive(row, profileId, accountId) {
    if (!isObj(row)) return false;
    const rowProfile = text(row.profileId);
    if (profileId && rowProfile && rowProfile !== profileId) return false;
    const rowAccount = text(row.studentCode || row.accountId || row.XH);
    if (accountId && rowAccount && rowAccount !== accountId) return false;
    return true;
  }

  function isPastTerm(termNorm, currentTermNorm, excludeSet) {
    if (!termNorm || excludeSet.has(termNorm)) return false;
    if (!currentTermNorm) return true;
    if (sameTerm(termNorm, currentTermNorm)) return false;
    const a = termOrder(termNorm);
    const b = termOrder(currentTermNorm);
    if (!a || !b) return false;
    return a.start < b.start || (a.start === b.start && a.term < b.term);
  }

  function collectCatalogCandidates(catalogs, termNorm, courseNumber, profileId, wantedCourseName, strictName) {
    const seen = new Set();
    const list = [];
    if (!courseNumber || !Array.isArray(catalogs)) return list;
    for (const cat of catalogs) {
      if (!isObj(cat) || !Array.isArray(cat.rows)) continue;
      if (profileId && text(cat.profileId) && text(cat.profileId) !== profileId) continue;
      for (const row of cat.rows) {
        if (!isObj(row) || text(row.courseNumber) !== courseNumber) continue;
        // 同号异名不得串课：目录里写了课名且与成绩课名不同，直接排除，避免「K1 光学」被补成「K1 电学」的班号。
        // 兼容快照把课名存成 name/kcm 等字段；同名同课号下（strictName）没有课名的行也不能用来补，宁可标未匹配。
        const wantedName = text(wantedCourseName);
        const rowName = text(row.courseName || row.name || row.kcm || row.kcName || row.courseTitle);
        if (wantedName && rowName && rowName !== wantedName) continue;
        if (strictName && !rowName) continue;
        if (!belongsToArchive(row, profileId, '')) continue;
        const rowTerm = text(row.term) || text(cat.term);
        if (!sameTerm(rowTerm, termNorm)) continue;
        const teachingClassId = text(row.teachingClassId);
        if (!teachingClassId) continue;
        const testTeachingClassId = text(row.testTeachingClassId);
        const teachingPlace = text(row.teachingPlace || row.place);
        const batchCode = text(row.batchCode || cat.batchCode);
        const teacherName = text(row.teacherName || row.teacher);
        const credit = creditValue(row.credits ?? row.credit);
        const courseName = text(row.courseName);
        const key = [teachingClassId, testTeachingClassId, teachingPlace, batchCode].join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        list.push({ teachingClassId, testTeachingClassId, teachingPlace, batchCode, teacherName, credit, courseName });
      }
    }
    return list;
  }

  function uniqueNonEmpty(values) {
    const set = new Set(values.map(text).filter(Boolean));
    return set.size === 1 ? [...set][0] : '';
  }

  function build(input = {}) {
    const opts = isObj(input) ? input : {};
    const profileId = text(opts.profileId);
    const accountId = text(opts.accountId);
    const currentTermNorm = normalizeTerm(opts.currentTerm || opts.progress?.currentTerm || '');
    const excludeSet = new Set((Array.isArray(opts.excludeTerms) ? opts.excludeTerms : []).map(normalizeTerm).filter(Boolean));
    const merged = new Map();

    const ingest = (item, courseNumberKeys) => {
      if (!belongsToArchive(item, profileId, accountId)) return;
      const termNorm = normalizeTerm(item.term);
      if (!isPastTerm(termNorm, currentTermNorm, excludeSet)) return;
      const courseNumber = courseNumberKeys.map(k => text(item[k])).find(Boolean) || '';
      const courseName = text(item.courseName || item.name);
      if (!courseNumber && !courseName) return;
      // 同学期同号异名不得串课：先按课号聚合，同号但两侧都有名字且不同才另起一行；
      // 只有一侧给出课名时仍视为同一门（名缺失不拆行）。
      let key = termNorm + '|' + (courseNumber ? courseNumber : ('name:' + courseName));
      const existing = merged.get(key);
      if (existing && courseNumber && courseName && existing.courseName && existing.courseName !== courseName) {
        key = termNorm + '|' + courseNumber + '#' + courseName;
      }
      const prev = merged.get(key) || { term: termNorm, courseNumber, courseName: '', credits: null };
      if (!prev.courseName && courseName) prev.courseName = courseName;
      if (prev.credits === null) prev.credits = creditValue(item.credits ?? item.credit);
      merged.set(key, prev);
    };

    for (const item of (Array.isArray(opts.grades) ? opts.grades : [])) ingest(item, ['courseCode', 'courseNumber']);
    for (const item of (Array.isArray(opts.progressCourses) ? opts.progressCourses : [])) ingest(item, ['courseNumber', 'courseCode']);

    // 同学期同课号出现多个课名 → 之后匹配目录必须按课名严格区分。
    const namesByNumber = new Map();
    for (const item of merged.values()) {
      if (!item.courseNumber || !item.courseName) continue;
      if (!namesByNumber.has(item.courseNumber)) namesByNumber.set(item.courseNumber, new Set());
      namesByNumber.get(item.courseNumber).add(item.courseName);
    }

    const out = [];
    for (const item of merged.values()) {
      // 同一个课号在本学期出现多个课名（同号异名）时，必须按课名严格匹配，缺课名的目录行不参与补全。
      const sameNumberNames = namesByNumber.get(item.courseNumber) || new Set();
      const strictName = Boolean(item.courseName) && sameNumberNames.size > 1;
      const candidates = collectCatalogCandidates(opts.catalogs, item.term, item.courseNumber, profileId, item.courseName, strictName);
      const distinctClasses = new Set(candidates.map(c => c.teachingClassId));
      let teachingClassId = '';
      let testTeachingClassId = '';
      let teachingPlace = '';
      let teacherName = '';
      let batchCode = '';
      let matchStatus = 'not-found';
      let courseName = item.courseName;
      let credits = item.credits;

      if (distinctClasses.size === 1) {
        matchStatus = 'unique';
        teachingClassId = [...distinctClasses][0];
        testTeachingClassId = uniqueNonEmpty(candidates.map(c => c.testTeachingClassId));
        teachingPlace = uniqueNonEmpty(candidates.map(c => c.teachingPlace));
        teacherName = uniqueNonEmpty(candidates.map(c => c.teacherName));
        batchCode = uniqueNonEmpty(candidates.map(c => c.batchCode));
        if (!courseName) courseName = uniqueNonEmpty(candidates.map(c => c.courseName));
        if (credits === null) {
          const vals = new Set(candidates.map(c => c.credit).filter(v => v !== null));
          if (vals.size === 1) credits = [...vals][0];
        }
      } else if (distinctClasses.size > 1) {
        matchStatus = 'ambiguous';
        const vals = new Set(candidates.map(c => c.credit).filter(v => v !== null));
        if (credits === null && vals.size === 1) credits = [...vals][0];
      }

      out.push({
        term: item.term,
        courseNumber: item.courseNumber,
        teachingClassId,
        testTeachingClassId,
        courseName,
        teacherName,
        credits,
        teachingPlace,
        batchCode,
        scheduleMissing: !teachingClassId || !teachingPlace,
        matchStatus,
      });
    }
    out.sort((a, b) => a.term === b.term ? a.courseNumber.localeCompare(b.courseNumber) : a.term.localeCompare(b.term));
    return out;
  }

  function listTerms(rows) {
    const set = new Set((Array.isArray(rows) ? rows : []).map(r => normalizeTerm(r && r.term)).filter(Boolean));
    return [...set].sort((a, b) => b.localeCompare(a));
  }

  function studentIdIn(obj) {
    if (!isObj(obj)) return '';
    return text(obj.accountId || obj.studentCode || obj.XH);
  }

  function shouldReplaceSavedProgress({ saved = null, incoming = null, profileId = '', accountId = '' } = {}) {
    if (!isObj(incoming)) return false;
    const expectedProfile = text(profileId);
    const expectedAccount = text(accountId);
    if (expectedProfile && text(incoming.profileId) && text(incoming.profileId) !== expectedProfile) return false;
    const inAccount = studentIdIn(incoming.progress) || text(incoming.accountId);
    if (expectedAccount && inAccount && inAccount !== expectedAccount) return false;
    if (saved && isObj(saved)) {
      if (expectedProfile && text(saved.profileId) && text(saved.profileId) !== expectedProfile) return false;
      const savedAccount = text(saved.accountId) || studentIdIn(saved.progress);
      if (expectedAccount && savedAccount && savedAccount !== expectedAccount) return false;
    }
    if (!saved || !isObj(saved.progress)) return true;
    const inTime = isObj(incoming.progress) ? text(incoming.progress.calculatedAt) : '';
    const savedTime = text(saved.progress.calculatedAt);
    if (!savedTime) return true;
    const timestamp = value => Date.parse(value.replace(/[./]/g, '-').replace('T', ' '));
    return timestamp(inTime) > timestamp(savedTime);
  }

  return Object.freeze({ build, listTerms, shouldReplaceSavedProgress });
});
