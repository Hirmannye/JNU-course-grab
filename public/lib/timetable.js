/*
 * 周课表纯前端组件（零外部脚本依赖，CSP 安全 DOM：不拼 innerHTML、不写内联 style）。
 * 浏览器：window.Timetable.render(container, courses, week)
 * Node 测试：const Timetable = require('../public/lib/timetable.js')
 * MIT License（与主项目一致）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Timetable = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DAY_LABELS = { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };
  const MIN_DISPLAY_PERIODS = 12;
  const MAX_PERIOD = 16;
  const MAX_WEEK = 25;
  const MAX_MEETING_WEEK = 30;
  const PALETTE_COUNT = 8;

  function toText(value) {
    return value === null || value === undefined ? '' : String(value).trim();
  }

  function parseDay(value) {
    if (typeof value === 'number' && Number.isInteger(value)) return value >= 1 && value <= 7 ? value : 0;
    const s = toText(value);
    if (/^\d+$/.test(s)) {
      const n = Number(s);
      return n >= 1 && n <= 7 ? n : 0;
    }
    const m = /([一二三四五六日天])/.exec(s.replace(/^周|^星期/, ''));
    if (!m) return 0;
    return { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 }[m[1]] || 0;
  }

  function parseIntList(value, min, max, allowRanges) {
    if (Array.isArray(value)) {
      const out = new Set();
      for (const item of value) {
        const n = typeof item === 'number' ? item : (/^\d+$/.test(toText(item)) ? Number(toText(item)) : NaN);
        if (Number.isInteger(n) && n >= min && n <= max) out.add(n);
      }
      return Array.from(out).sort((a, b) => a - b);
    }
    const s = toText(value);
    if (!s) return [];
    const out = new Set();
    const parts = s.replace(/第/g, '').replace(/[节周]/g, '').split(/[,，、;；\s]+/).filter(Boolean);
    for (const rawPart of parts) {
      const part = rawPart.replace(/[()（）]/g, '');
      const rm = /^(\d+)[-~—–至](\d+)$/.exec(part);
      if (rm) {
        let a = Number(rm[1]), b = Number(rm[2]);
        if (a > b) { const t = a; a = b; b = t; }
        for (let n = Math.max(min, a); n <= Math.min(max, b); n++) out.add(n);
      } else if (/^\d+$/.test(part)) {
        const n = Number(part);
        if (n >= min && n <= max) out.add(n);
      } else if (allowRanges) {
        const loose = /(\d+)(?:\D+(\d+))?/.exec(part);
        if (loose) {
          let a = Number(loose[1]), b = loose[2] ? Number(loose[2]) : a;
          if (a > b) { const t = a; a = b; b = t; }
          for (let n = Math.max(min, a); n <= Math.min(max, b); n++) out.add(n);
        }
      }
    }
    return Array.from(out).sort((a, b) => a - b);
  }

  function parseWeeks(value) {
    if (Array.isArray(value)) {
      const arr = parseIntList(value, 1, MAX_MEETING_WEEK, false);
      return arr.length ? arr : defaultWeeks();
    }
    const s = toText(value);
    if (!s) return defaultWeeks();
    const out = new Set();
    const re = /(\d+)\s*(?:[-~—–至]\s*(\d+))?\s*(?:周)?\s*(?:[（(]\s*(单|双)\s*[)）]|(单|双))?/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      const parity = (m[3] || m[4] || '');
      const odd = parity.includes('单'), even = parity.includes('双');
      let a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
      if (a > b) { const t = a; a = b; b = t; }
      for (let w = Math.max(1, a); w <= Math.min(MAX_MEETING_WEEK, b); w++) {
        if (odd && w % 2 === 0) continue;
        if (even && w % 2 === 1) continue;
        out.add(w);
      }
    }
    const arr = Array.from(out).sort((a, b) => a - b);
    return arr.length ? arr : defaultWeeks();
  }

  function defaultWeeks() {
    const out = [];
    for (let w = 1; w <= MAX_WEEK; w++) out.push(w);
    return out;
  }

  function rangeText(values) {
    if (!values || !values.length) return '';
    const nums = Array.from(new Set(values)).sort((a, b) => a - b);
    const parts = [];
    let start = nums[0], prev = nums[0];
    for (let i = 1; i <= nums.length; i++) {
      const cur = nums[i];
      if (cur === prev + 1) { prev = cur; continue; }
      parts.push(start === prev ? String(start) : `${start}-${prev}`);
      start = prev = cur;
    }
    return parts.join(',');
  }

  function formatWeeks(weeks) {
    if (!weeks || !weeks.length) return '';
    return rangeText(weeks) + '周';
  }

  function periodBandOf(period) {
    if (period <= 4) return '上午';
    if (period <= 8) return '下午';
    return '晚上';
  }

  function creditsNumber(value) {
    if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 && Number(number.toFixed(2)) === number ? number : null;
  }

  function paletteIndex(seed) {
    const s = String(seed || '');
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h % PALETTE_COUNT;
  }

  function runsFromPeriods(periods) {
    const sorted = Array.from(new Set(periods)).sort((a, b) => a - b);
    const runs = [];
    for (const p of sorted) {
      const last = runs[runs.length - 1];
      if (last && p === last.endP + 1) last.endP = p;
      else runs.push({ startP: p, endP: p });
    }
    for (const r of runs) {
      r.periods = [];
      for (let p = r.startP; p <= r.endP; p++) r.periods.push(p);
    }
    return runs;
  }

  function setsIntersect(a, b) {
    if (!a || !b) return false;
    for (const v of a) if (b.has(v)) return true;
    return false;
  }

  function analyze(inputCourses, inputWeek) {
    const wn = Number(inputWeek);
    const week = Number.isInteger(wn) && wn >= 1 && wn <= MAX_WEEK ? wn : 0;
    const courses = Array.isArray(inputCourses) ? inputCourses.filter(c => c && typeof c === 'object') : [];

    const prepared = [];
    const creditByCourse = new Map();
    const classesByCourse = new Map();
    const classesByName = new Map();
    const unknownEntries = [];
    let maxActivePeriod = MIN_DISPLAY_PERIODS;

    courses.forEach((raw, index) => {
      const courseNumber = toText(raw.courseNumber);
      const teachingClassId = raw.localClassId ? '' : toText(raw.teachingClassId);
      const testTeachingClassId = toText(raw.testTeachingClassId);
      const courseName = toText(raw.courseName) || '未命名课程';
      const teacherName = toText(raw.teacherName);
      const credits = creditsNumber(raw.credits);
      const teachingPlace = toText(raw.teachingPlace);
      const term = toText(raw.term);
      const batchCode = toText(raw.batchCode);
      const sources = Array.isArray(raw.sources)
        ? Array.from(new Set(raw.sources.map(toText).filter(Boolean)))
        : (toText(raw.sources) ? [toText(raw.sources)] : []);
      const key = courseNumber ? (courseNumber + '|' + (teachingClassId || ('idx' + index))) : ('nonum-' + index + '-' + courseName);
      const classKey = (courseNumber || courseName) + '|' + (teachingClassId || key) + '|' + testTeachingClassId;
      const creditKey = courseNumber || ('nonum:' + courseName + '|' + String(credits));

      if (!raw.fallbackOnly) {
        if (!creditByCourse.has(creditKey)) creditByCourse.set(creditKey, { values: new Set(), selected: false });
        const entry = creditByCourse.get(creditKey);
        if (credits !== null) entry.values.add(credits);
        if (raw.selected) entry.selected = true;
        if (raw.creditConflict) entry.conflict = true;
      }

      const byDayGroup = new Map();
      let invalidParts = 0;
      const rawMeetings = Array.isArray(raw.meetings) ? raw.meetings : [];
      for (const m of rawMeetings) {
        if (!m || typeof m !== 'object') { invalidParts += 1; continue; }
        const day = parseDay(m.day);
        const periods = parseIntList(m.periods, 1, MAX_PERIOD, false);
        if (!day || !periods.length) { invalidParts += 1; continue; }
        const weeks = parseWeeks(m.weeks);
        if (week > 0 && !weeks.includes(week)) continue;
        const room = toText(m.room);
        const weekKey = week > 0 ? 'w' + week : rangeText(weeks);
        const groupKey = day + '|' + weekKey + '|' + room;
        if (!byDayGroup.has(groupKey)) byDayGroup.set(groupKey, { day, room, weeksArr: weeks, periodSet: new Set() });
        const g = byDayGroup.get(groupKey);
        for (const p of periods) g.periodSet.add(p);
      }

      const blocks = [];
      for (const g of byDayGroup.values()) {
        const runs = runsFromPeriods(Array.from(g.periodSet));
        for (const r of runs) {
          const activeWeeks = week > 0 ? new Set([week]) : new Set(g.weeksArr);
          blocks.push({
            id: '',
            key,
            classKey,
            day: g.day,
            startP: r.startP,
            endP: r.endP,
            span: r.endP - r.startP + 1,
            periods: r.periods,
            room: g.room,
            weeksLabel: week > 0 ? `第${week}周（${formatWeeks(g.weeksArr)}）` : formatWeeks(g.weeksArr),
            shortWeeks: week > 0 ? formatWeeks(g.weeksArr) : formatWeeks(g.weeksArr),
            activeWeeks,
            weeksArr: g.weeksArr.slice(),
            conflict: false,
            conflictPeers: [],
            lane: 0,
            lanes: 1,
            palette: paletteIndex(courseNumber || courseName),
          });
        }
      }
      blocks.sort((a, b) => a.day - b.day || a.startP - b.startP);

      const course = {
        key, classKey, courseNumber, teachingClassId, testTeachingClassId, courseName, teacherName,
        credits, teachingPlace, term, batchCode, sources, blocks, rawIndex: index,
      };
      prepared.push(course);
      if (!raw.fallbackOnly && teachingClassId) {
        if (courseNumber) {
          if (!classesByCourse.has(courseNumber)) classesByCourse.set(courseNumber, []);
          classesByCourse.get(courseNumber).push(course);
        }
        if (toText(raw.courseName) && credits > 0) {
          const nameKey = courseName.normalize('NFKC').toLowerCase().replace(/\s+/g, '') + '#' + credits;
          if (!classesByName.has(nameKey)) classesByName.set(nameKey, []);
          classesByName.get(nameKey).push(course);
        }
      }

      if (!blocks.length) {
        const reason = rawMeetings.length
          ? (invalidParts ? '上课时间无法识别或超出 1-16 节范围' : (week > 0 ? `第 ${week} 周无匹配周次` : '无有效上课时段'))
          : '未提供上课时间（meetings 为空）';
        if (week === 0 || invalidParts > 0 || !rawMeetings.length || reason.indexOf('无匹配周次') < 0) {
          unknownEntries.push({
            courseNumber, teachingClassId, courseName, teacherName, credits, teachingPlace,
            sources, reason: week > 0 && rawMeetings.length && !invalidParts ? `第 ${week} 周无排课（其它周次见全部周次视图）` : reason,
            inactiveOnly: Boolean(week > 0 && rawMeetings.length && !invalidParts),
          });
        }
      } else if (invalidParts > 0) {
        unknownEntries.push({
          courseNumber, teachingClassId, courseName, teacherName, credits, teachingPlace, sources,
          reason: `另有 ${invalidParts} 条时间记录无法解析，已单列提醒`,
          inactiveOnly: false,
        });
      }
    });

    const allBlocks = [];
    const blocksByDay = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] };
    for (const course of prepared) {
      for (const b of course.blocks) {
        b.id = 'tt-b-' + allBlocks.length;
        allBlocks.push({ course, block: b });
        blocksByDay[b.day].push({ course, block: b });
        if (b.endP > maxActivePeriod) maxActivePeriod = Math.min(MAX_PERIOD, b.endP);
      }
    }

    const conflictPairs = [];
    const seenPair = new Set();
    for (let d = 1; d <= 7; d++) {
      const list = blocksByDay[d];
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const A = list[i], B = list[j];
          if (A.block.classKey === B.block.classKey) continue;
          if (A.block.startP > B.block.endP || B.block.startP > A.block.endP) continue;
          if (!setsIntersect(A.block.activeWeeks, B.block.activeWeeks)) continue;
          A.block.conflict = true;
          B.block.conflict = true;
          A.block.conflictPeers.push(B.course);
          B.block.conflictPeers.push(A.course);
          const lo = Math.max(A.block.startP, B.block.startP);
          const hi = Math.min(A.block.endP, B.block.endP);
          const sharedWeeks = A.block.activeWeeks.size
            ? Array.from(A.block.activeWeeks).filter(w => B.block.activeWeeks.has(w)).sort((a, b) => a - b)
            : [];
          const pk = [A.course.key, B.course.key].sort().join('~') + '|' + d + '|' + lo + '-' + hi + '|' + rangeText(sharedWeeks);
          if (seenPair.has(pk)) continue;
          seenPair.add(pk);
          conflictPairs.push({
            day: d, dayLabel: DAY_LABELS[d], startP: lo, endP: hi,
            weeksLabel: sharedWeeks.length ? formatWeeks(sharedWeeks) : (week > 0 ? `第${week}周` : '重叠周次'),
            sameCourse: Boolean(A.course.courseNumber && A.course.courseNumber === B.course.courseNumber),
            a: { courseName: A.course.courseName, courseNumber: A.course.courseNumber, teachingClassId: A.course.teachingClassId, teacherName: A.course.teacherName },
            b: { courseName: B.course.courseName, courseNumber: B.course.courseNumber, teachingClassId: B.course.teachingClassId, teacherName: B.course.teacherName },
          });
        }
      }
      // 全部周次中错周同节也需并排，宽度只在连续重叠的时段内共享。
      const sorted = list.slice().sort((a, b) => a.block.startP - b.block.startP || a.block.endP - b.block.endP);
      let first = 0;
      while (first < sorted.length) {
        const laneEnds = [];
        let end = sorted[first].block.endP;
        let next = first;
        while (next < sorted.length && sorted[next].block.startP <= end) {
          const { block } = sorted[next];
          const free = laneEnds.findIndex(last => last < block.startP);
          const lane = free < 0 ? laneEnds.length : free;
          laneEnds[lane] = block.endP;
          block.lane = Math.min(7, lane);
          end = Math.max(end, block.endP);
          next++;
        }
        const lanes = Math.min(8, laneEnds.length);
        for (let i = first; i < next; i++) sorted[i].block.lanes = lanes;
        first = next;
      }
    }

    let periodCount = 0;
    const dayPeriods = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
    const bandPeriods = { 上午: 0, 下午: 0, 晚上: 0 };
    for (const { block } of allBlocks) {
      periodCount += block.periods.length;
      dayPeriods[block.day] += block.periods.length;
      for (const p of block.periods) bandPeriods[periodBandOf(p)] += 1;
    }

    let dedupCredits = 0;
    let unknownCreditsCount = 0;
    let newCredits = 0;
    let unknownNewCount = 0;
    for (const entry of creditByCourse.values()) {
      if (entry.conflict || entry.values.size !== 1) {
        unknownCreditsCount++;
        if (!entry.selected) unknownNewCount++;
        continue;
      }
      const hundredths = Math.round([...entry.values][0] * 100);
      dedupCredits += hundredths;
      if (!entry.selected) newCredits += hundredths;
    }

    const multiClass = [];
    function markDuplicates(group, courseNumber) {
      const classIds = [...new Set(group.map(course => course.teachingClassId))];
      if (classIds.length < 2) return;
      const label = courseNumber ? '重复首选' : '疑似重复';
      const advice = courseNumber ? '请只保留一个首选，其余设为备选或移除' : '同名同学分，请核对课程号与学分合计';
      const message = label + ' · 《' + group[0].courseName + '》班号 ' + classIds.join('、') + '。' + advice + '。';
      multiClass.push({ courseNumber, courseName: group[0].courseName, count: classIds.length, classIds, label, message });
      for (const course of group) {
        if (course.duplicate) continue;
        course.duplicate = label;
        course.duplicateMessage = message;
      }
    }
    for (const [number, group] of classesByCourse) markDuplicates(group, number);
    // 同名同学分也可能是不同课程，仅提示核对，保留各课号的学分。
    for (const group of classesByName.values()) {
      if (group.some(course => !course.courseNumber || course.courseNumber !== group[0].courseNumber)) markDuplicates(group, '');
    }

    const freeDays = [];
    for (let d = 1; d <= 7; d++) if (dayPeriods[d] === 0) freeDays.push(d);
    const freeWeekdays = freeDays.filter(d => d <= 5);

    const displayPeriods = Math.max(MIN_DISPLAY_PERIODS, Math.min(MAX_PERIOD, maxActivePeriod));
    return {
      week, displayPeriods,
      courses: prepared,
      allBlocks: allBlocks.map(x => x.block),
      dayBlocks: blocksByDay,
      unknownEntries,
      stats: {
        dedupCourseCount: creditByCourse.size,
        dedupCredits: dedupCredits / 100,
        newCredits: newCredits / 100,
        unknownNewCount,
        unknownCreditsCount,
        periodCount,
        dayPeriods: Array.from({ length: 7 }, (_, i) => ({ day: i + 1, label: DAY_LABELS[i + 1], periods: dayPeriods[i + 1] })),
        bandPeriods: [
          { label: '上午', range: '1-4节', periods: bandPeriods['上午'] },
          { label: '下午', range: '5-8节', periods: bandPeriods['下午'] },
          { label: '晚上', range: '9节起', periods: bandPeriods['晚上'] },
        ],
        freeDayCount: freeDays.length,
        freeWeekdayCount: freeWeekdays.length,
        freeDaysLabel: freeDays.length ? freeDays.map(d => DAY_LABELS[d]).join('、') : '无（周一至周日均有课）',
      },
      multiClass,
      conflictPairs,
    };
  }

  function el(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function creditBudget(stats, budget) {
    if (!budget?.termCreditLimit) return ['上限未设置', 'unknown'];
    const limit = budget.termCreditLimit;
    const visibleTotal = Math.round(stats.dedupCredits * 100);
    const overlapUnknown = Boolean(budget?.overlapUnknown) && stats.newCredits > 0;
    if (overlapUnknown) {
      const floor = Math.max(visibleTotal, Math.round((Number(budget.termCredits) || 0) * 100));
      return ['至少 ' + floor / 100 + ' / ' + limit + ' · 已选重叠待核对', 'unknown'];
    }
    const estimated = Math.round((budget.termCredits ?? 0) * 100) + Math.round(stats.newCredits * 100);
    const checkSelected = !Number.isFinite(budget.termCredits) || estimated < visibleTotal;
    const incomplete = checkSelected || stats.unknownNewCount > 0;
    const total = Math.max(visibleTotal, estimated);
    const left = Math.round(limit * 100) - total;
    const label = (incomplete ? '至少 ' : '预计 ') + total / 100 + ' / ' + limit + ' · ';
    if (left < 0) return [label + '超出 ' + -left / 100, 'over'];
    if (incomplete) return [label + (checkSelected ? '已选待核对' : '学分待核对'), 'unknown'];
    return left === 0 ? [label + '已达上限', 'reached'] : [label + '剩余 ' + left / 100, 'available'];
  }

  // 同班的学校已选来源会在合并时清除 fallbackOnly。selected 仅按课号去重，不能据此放行同课其它班。
  function primaryOnly(courses) {
    return (Array.isArray(courses) ? courses : []).filter(course => course && typeof course === 'object' && !course.fallbackOnly);
  }

  function render(container, courses, week, budget) {
    if (!container || typeof container.ownerDocument === 'undefined' || !container.ownerDocument) {
      throw new TypeError('Timetable.render 需要有效的 DOM container');
    }
    const doc = container.ownerDocument;
    const model = analyze(courses, week);
    const root = el(doc, 'div', 'tt-root');
    root.setAttribute('data-week', String(model.week));

    const head = el(doc, 'div', 'tt-head');
    head.appendChild(el(doc, 'h3', 'tt-title', model.week > 0 ? `周课表 · 第 ${model.week} 周` : '周课表 · 全部周次'));
    const statsRow = el(doc, 'div', 'tt-stats');
    statsRow.setAttribute('data-role', 'stats');
    const s = model.stats;
    const [summary, level] = creditBudget(s, budget);
    const hasFallbacks = Array.isArray(courses) && courses.some(course => course?.fallbackOnly);
    const creditsLabel = budget?.hasFallbacks || hasFallbacks ? '首选总学分' : '去重学分';
    const unknown = s.unknownCreditsCount ? ' · ' + s.unknownCreditsCount + ' 门待核对' : '';
    const chips = [
      ['credits', creditsLabel + ' ' + s.dedupCredits + ' 分' + unknown, s.dedupCourseCount + ' 门去重课程，未知学分未计入'],
      ['budget', summary, budget?.overlapUnknown && s.newCredits > 0
        ? '缺少本学期已选明细，部分课程可能已包含在已选学分中，请核对重叠情况'
        : '本学期已选学分加上当前来源的新增课程，按课程号去重，不含备选'],
      ['periods', model.week > 0 ? `本周 ${s.periodCount} 节` : `全周次 ${s.periodCount} 节次`, model.week > 0 ? `第 ${model.week} 周上课节数合计` : '全部周次所选范围节次合计（不同周次叠加口径）'],
      ['free-days', `工作日空闲 ${s.freeWeekdayCount} 天`, `工作日无课 ${s.freeWeekdayCount} 天；全周空闲：${s.freeDaysLabel}`],
      ['courses', `在表 ${model.allBlocks.length} 段`, `按课程号去重共 ${s.dedupCourseCount} 门`],
    ];
    for (const [key, mainText, tip] of chips) {
      const chip = el(doc, 'span', 'tt-stat-chip');
      chip.setAttribute('data-stat', key);
      if (key === 'budget') chip.setAttribute('data-level', level);
      chip.setAttribute('title', tip);
      chip.textContent = mainText;
      statsRow.appendChild(chip);
    }
    head.appendChild(statsRow);
    root.appendChild(head);

    const banners = el(doc, 'div', 'tt-banners');
    banners.setAttribute('data-role', 'banners');
    if (model.multiClass.length) {
      const box = el(doc, 'div', 'tt-banner tt-banner-conflict');
      box.setAttribute('data-role', 'multi-class');
      for (const m of model.multiClass) {
        box.appendChild(el(doc, 'div', 'tt-banner-item', m.message));
      }
      banners.appendChild(box);
    }
    if (model.conflictPairs.length) {
      const box = el(doc, 'div', 'tt-banner tt-banner-conflict');
      box.setAttribute('data-role', 'conflict-summary');
      box.textContent = `检测到 ${model.conflictPairs.length} 处周次重叠的冲突时段（已并排标红），明细见课表下方。`;
      banners.appendChild(box);
    }
    if (banners.childNodes.length) root.appendChild(banners);

    const card = el(doc, 'div', 'tt-grid-card');
    card.setAttribute('role', 'grid');
    card.setAttribute('aria-label', model.week > 0 ? `第 ${model.week} 周课表` : '全部周次课表');
    const corner = el(doc, 'div', 'tt-corner tt-head-cell', '节次');
    card.appendChild(corner);
    for (let d = 1; d <= 7; d++) {
      const h = el(doc, 'div', 'tt-day-head tt-head-cell');
      h.appendChild(el(doc, 'strong', '', DAY_LABELS[d]));
      h.appendChild(el(doc, 'small', 'tt-day-sub', `${s.dayPeriods[d - 1].periods} 节`));
      card.appendChild(h);
    }

    const ruler = el(doc, 'div', 'tt-ruler tt-body-cell');
    for (let p = 1; p <= model.displayPeriods; p++) {
      const slot = el(doc, 'div', 'tt-period-slot' + (p === 5 || p === 9 ? ' tt-tod-sep-row' : ''));
      if (p === 1 || p === 5 || p === 9) slot.appendChild(el(doc, 'em', 'tt-tod-tag', periodBandOf(p)));
      slot.appendChild(el(doc, 'span', 'tt-period-num', String(p)));
      ruler.appendChild(slot);
    }
    card.appendChild(ruler);

    for (let d = 1; d <= 7; d++) {
      const canvas = el(doc, 'div', `tt-day-canvas tt-body-cell tt-canvas-p${model.displayPeriods}`);
      canvas.setAttribute('data-day', String(d));
      canvas.appendChild(el(doc, 'div', 'tt-tod-sep tt-sep-5'));
      canvas.appendChild(el(doc, 'div', 'tt-tod-sep tt-sep-9'));

      const items = model.dayBlocks[d];
      for (const entry of items) {
        const course = entry.course;
        const b = entry.block;
        const cls = `tt-block tt-c-${b.palette} tt-top-${b.startP} tt-h-${b.span} tt-lane-${b.lane}-${b.lanes}` + (b.conflict || course.duplicate ? ' is-conflict' : '');
        const blk = el(doc, 'div', cls);
        blk.setAttribute('role', 'button');
        blk.setAttribute('tabindex', '0');
        blk.setAttribute('data-block-id', b.id);
        blk.setAttribute('data-course-key', course.key);
        const creditLabel = course.credits === null ? '学分未知' : `${course.credits} 学分`;
        const issues = [b.conflict && '存在时间冲突', course.duplicate].filter(Boolean);
        blk.setAttribute('aria-label', [course.courseName, `${DAY_LABELS[b.day]}第${b.startP}到${b.endP}节`, creditLabel, ...issues].join('，'));
        if (issues.length) blk.appendChild(el(doc, 'span', 'tt-badge-conflict', course.duplicate || '冲突'));
        const nameNode = el(doc, 'div', 'tt-b-name', course.courseName);
        blk.appendChild(nameNode);
        blk.appendChild(el(doc, 'div', 'tt-b-sub', b.room || course.teachingPlace || '教室待定'));
        blk.appendChild(el(doc, 'div', 'tt-b-meta', `${course.teachingClassId || '—'} · ${b.shortWeeks || ''}`));
        const creditTag = el(doc, 'div', 'tt-b-credit', creditLabel);
        creditTag.setAttribute('data-credits', course.credits === null ? 'unknown' : String(course.credits));
        // 学分固定在课名前、靠右上浮动：单节、窄道、冲突与打印态都不会把它挤出可视区。
        blk.prepend(creditTag);
        const showDetail = () => renderDetail(doc, detailBox, course, b);
        blk.addEventListener('click', showDetail);
        blk.addEventListener('keydown', ev => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            showDetail();
          }
        });
        canvas.appendChild(blk);
      }
      card.appendChild(canvas);
    }
    root.appendChild(card);

    const bandBar = el(doc, 'div', 'tt-bands-bar');
    bandBar.setAttribute('data-role', 'band-distribution');
    for (const band of s.bandPeriods) {
      const item = el(doc, 'div', 'tt-band-item');
      item.setAttribute('data-band', band.label);
      item.appendChild(el(doc, 'strong', '', `${band.label}（${band.range}）`));
      item.appendChild(el(doc, 'span', '', `${band.periods} 节`));
      bandBar.appendChild(item);
    }
    const dayDist = el(doc, 'div', 'tt-day-dist');
    dayDist.setAttribute('data-role', 'day-distribution');
    dayDist.textContent = '每日节次分布：' + s.dayPeriods.map(d => `${d.label} ${d.periods}`).join(' · ');
    bandBar.appendChild(dayDist);
    root.appendChild(bandBar);

    const detailBox = el(doc, 'section', 'tt-detail');
    detailBox.setAttribute('data-role', 'detail');
    detailBox.setAttribute('aria-live', 'polite');
    renderDetailEmpty(doc, detailBox, model.allBlocks.length);
    root.appendChild(detailBox);

    const confBox = el(doc, 'section', 'tt-conflicts');
    confBox.setAttribute('data-role', 'conflicts');
    const issueCount = model.conflictPairs.length + model.multiClass.length;
    confBox.appendChild(el(doc, 'h4', 'tt-sec-title', issueCount ? `冲突明细（${issueCount}）` : '冲突检查'));
    if (!issueCount) {
      confBox.appendChild(el(doc, 'p', 'tt-empty-note', '所选周次范围内未发现不同教学班共用节次的冲突。'));
    } else {
      const ul = el(doc, 'ul', 'tt-list');
      for (const group of model.multiClass) ul.appendChild(el(doc, 'li', 'tt-conflict-item', group.message));
      for (const c of model.conflictPairs) {
        const tag = c.sameCourse ? '（同课多班冲突）' : '（课程冲突）';
        const text = `${c.dayLabel} 第 ${c.startP}-${c.endP} 节 · ${c.weeksLabel}：${c.a.courseName}（班 ${c.a.teachingClassId || '—'}） ↔ ${c.b.courseName}（班 ${c.b.teachingClassId || '—'}）${tag}`;
        ul.appendChild(el(doc, 'li', 'tt-conflict-item', text));
      }
      confBox.appendChild(ul);
    }
    root.appendChild(confBox);

    const unkBox = el(doc, 'section', 'tt-unknown');
    unkBox.setAttribute('data-role', 'unknown');
    unkBox.appendChild(el(doc, 'h4', 'tt-sec-title', `未知/未排入课表时间单列（${model.unknownEntries.length}）`));
    if (!model.unknownEntries.length) {
      unkBox.appendChild(el(doc, 'p', 'tt-empty-note', '所有课程均已排入对应时间格。'));
    } else {
      const ul = el(doc, 'ul', 'tt-list');
      for (const u of model.unknownEntries) {
        const cr = u.credits === null ? '学分未知' : `${u.credits} 学分`;
        const text = `${u.courseName}（${u.courseNumber || '无课程号'} / 班 ${u.teachingClassId || '—'} · ${cr}）：${u.reason}${u.teachingPlace ? `；原时间地点：${u.teachingPlace}` : ''}`;
        ul.appendChild(el(doc, 'li', 'tt-unknown-item', text));
      }
      unkBox.appendChild(ul);
    }
    root.appendChild(unkBox);

    container.classList.add('timetable-view');
    container.replaceChildren(root);
    container.__timetableModel = model;
    return model;
  }

  function renderDetailEmpty(doc, box, blockCount) {
    box.replaceChildren(el(doc, 'p', 'tt-detail-hint', `点击课表中的彩色课块查看课程详情（当前共 ${blockCount} 个显示时段块）。`));
  }

  function renderDetail(doc, box, course, b) {
    const issues = [course.duplicateMessage];
    if (b.conflict) issues.push('时间冲突（与 ' + b.conflictPeers.map(c => c.courseName + '[' + c.teachingClassId + ']').join('、') + '）');
    const rows = [
      ['课程名称', course.courseName],
      ['课程号 / 教学班号', `${course.courseNumber || '—'} / ${course.teachingClassId || '—'}`],
      ...(course.testTeachingClassId ? [['实验班号', course.testTeachingClassId]] : []),
      ['任课教师', course.teacherName || '未知'],
      ['学分', course.credits === null ? '未知' : String(course.credits)],
      ['学期 / 批次', `${course.term || '—'} / ${course.batchCode || '—'}`],
      ['本块时间', `${DAY_LABELS[b.day]} 第 ${b.startP}-${b.endP} 节（${b.weeksLabel}）`],
      ['上课地点', b.room || course.teachingPlace || '未提供'],
      ['时间来源说明', course.teachingPlace || '—'],
      ['来源标记', course.sources.length ? course.sources.join('、') : '未标注'],
      ['冲突状态', issues.filter(Boolean).join(' ') || '无冲突'],
    ];
    const frag = doc.createDocumentFragment();
    frag.appendChild(el(doc, 'h4', 'tt-sec-title', `课程详情 · ${course.courseName}`));
    const grid = el(doc, 'dl', 'tt-detail-grid');
    for (const [k, v] of rows) {
      grid.appendChild(el(doc, 'dt', '', k));
      grid.appendChild(el(doc, 'dd', '', v));
    }
    frag.appendChild(grid);
    box.replaceChildren(frag);
    box.setAttribute('data-selected-course', course.key);
  }

  const PNG_PALETTE = [
    { fill: '#e0f2fe', border: '#0284c7', ink: '#0c4a6e' },
    { fill: '#dcfce7', border: '#16a34a', ink: '#14532d' },
    { fill: '#ede9fe', border: '#7c3aed', ink: '#3b0764' },
    { fill: '#fef3c7', border: '#d97706', ink: '#78350f' },
    { fill: '#ccfbf1', border: '#0d9488', ink: '#134e4a' },
    { fill: '#fce7f3', border: '#db2777', ink: '#500724' },
    { fill: '#e0e7ff', border: '#4f46e5', ink: '#1e1b4b' },
    { fill: '#ffedd5', border: '#ea580c', ink: '#7c2d12' },
  ];

  function approxWidth(text, size) {
    let width = 0;
    for (const ch of String(text || '')) width += ch.charCodeAt(0) > 255 ? size : size * 0.56;
    return width;
  }

  function wrapLines(text, maxWidth, size, maxLines) {
    const chars = Array.from(toText(text));
    const lines = [];
    let line = '';
    for (const ch of chars) {
      if (approxWidth(line + ch, size) > maxWidth && line) {
        lines.push(line);
        line = ch;
        if (lines.length === maxLines) break;
      } else {
        line += ch;
      }
    }
    if (lines.length < maxLines && line) lines.push(line);
    const consumed = lines.join('').length;
    if (consumed < chars.length && lines.length) {
      let last = lines[lines.length - 1];
      while (last.length > 1 && approxWidth(last + '…', size) > maxWidth) last = last.slice(0, -1);
      lines[lines.length - 1] = last + '…';
    }
    return lines;
  }

  function planPngScene(courses, termLabel, week, budget, options) {
    const model = analyze(courses, week);
    const s = model.stats;
    const width = Math.max(960, Math.round(Number(options?.width) || 1360));
    const pad = 28;
    const rulerW = 64;
    const dayW = (width - pad * 2 - rulerW) / 7;
    const step = 46;
    const gridTop = 112;
    const headH = 42;
    const bodyTop = gridTop + headH;
    const bodyH = model.displayPeriods * step;
    const ops = [];
    const texts = [];
    const pushText = (x, y, text, extra = {}) => {
      const str = String(text == null ? '' : text);
      if (!str) return;
      texts.push(str);
      ops.push({ type: 'text', x, y, text: str, color: '#0f172a', size: 13, weight: '', align: 'left', baseline: 'top', ...extra });
    };

    ops.push({ type: 'rect', x: 0, y: 0, w: width, h: 10, fill: '#2f6fed' });
    pushText(pad, 24, '我的课表 · ' + (toText(termLabel) || '未识别学期') + (model.week > 0 ? ' · 第 ' + model.week + ' 周' : ' · 全部周次'), { size: 24, weight: '700' });

    const hasFallbacks = Array.isArray(courses) && courses.some(course => course?.fallbackOnly);
    const [summary, level] = creditBudget(s, budget);
    const chips = [
      (budget?.hasFallbacks || hasFallbacks ? '首选总学分 ' : '去重学分 ') + s.dedupCredits + ' 分' + (s.unknownCreditsCount ? ' · ' + s.unknownCreditsCount + ' 门待核对' : ''),
      summary,
      model.week > 0 ? '本周 ' + s.periodCount + ' 节' : '全周次 ' + s.periodCount + ' 节次',
      '在表 ' + model.allBlocks.length + ' 段',
    ];
    const chipColors = {
      over: ['#fee2e2', '#991b1b'],
      reached: ['#fef3c7', '#854d0e'],
      unknown: ['#fef3c7', '#854d0e'],
      available: ['#ccfbf1', '#115e59'],
      normal: ['#eaf2ff', '#1e40af'],
    };
    let chipX = pad;
    chips.forEach((label, i) => {
      const w = Math.ceil(approxWidth(label, 13)) + 28;
      const [fill, ink] = chipColors[i === 1 ? level : 'normal'] || chipColors.normal;
      ops.push({ type: 'rect', x: chipX, y: 64, w, h: 30, fill, stroke: ink, lineWidth: 1 });
      pushText(chipX + 14, 72, label, { size: 13, weight: '600', color: ink });
      chipX += w + 10;
    });

    ops.push({ type: 'rect', x: pad, y: gridTop, w: rulerW, h: headH, fill: '#f1f5f9', stroke: '#cbd5e1', lineWidth: 1 });
    pushText(pad + rulerW / 2, gridTop + headH / 2, '节次', { size: 14, weight: '700', align: 'center', baseline: 'middle' });
    for (let d = 1; d <= 7; d++) {
      const x = pad + rulerW + (d - 1) * dayW;
      ops.push({ type: 'rect', x, y: gridTop, w: dayW, h: headH, fill: '#f1f5f9', stroke: '#cbd5e1', lineWidth: 1 });
      pushText(x + dayW / 2, gridTop + headH / 2, DAY_LABELS[d] + ' · ' + s.dayPeriods[d - 1].periods + ' 节', { size: 14, weight: '700', align: 'center', baseline: 'middle' });
    }

    for (let p = 1; p <= model.displayPeriods; p++) {
      const y = bodyTop + (p - 1) * step;
      ops.push({ type: 'rect', x: pad, y, w: width - pad * 2, h: step, fill: p % 2 ? '#ffffff' : '#f8fafc' });
      ops.push({ type: 'line', x1: pad, y1: y, x2: width - pad, y2: y, color: '#e2e8f0', lineWidth: 1 });
      pushText(pad + rulerW / 2, y + step / 2, String(p), { size: 13, weight: '600', color: '#334155', align: 'center', baseline: 'middle' });
    }
    for (const [p, tag] of [[1, '上午'], [5, '下午'], [9, '晚上']]) {
      if (p <= model.displayPeriods) pushText(pad + 6, bodyTop + (p - 1) * step + 4, tag, { size: 10, color: '#64748b' });
    }
    for (const sep of [5, 9]) {
      if (sep <= model.displayPeriods) {
        const y = bodyTop + (sep - 1) * step;
        ops.push({ type: 'line', x1: pad, y1: y, x2: width - pad, y2: y, color: '#94a3b8', lineWidth: 1.5, dash: [6, 4] });
      }
    }
    for (let d = 0; d <= 7; d++) {
      const x = pad + rulerW + d * dayW;
      ops.push({ type: 'line', x1: x, y1: gridTop, x2: x, y2: bodyTop + bodyH, color: '#cbd5e1', lineWidth: 1 });
    }
    ops.push({ type: 'rect', x: pad, y: bodyTop + bodyH, w: width - pad * 2, h: 1, fill: '#cbd5e1' });

    for (let d = 1; d <= 7; d++) {
      for (const { course, block: b } of model.dayBlocks[d]) {
        const laneW = dayW / Math.max(1, b.lanes || 1);
        const x = pad + rulerW + (b.day - 1) * dayW + (b.lane || 0) * laneW + 3;
        const w = Math.max(20, laneW - 6);
        const y = bodyTop + (b.startP - 1) * step + 3;
        const h = Math.max(18, b.span * step - 6);
        const pal = (b.conflict || course.duplicate)
          ? { fill: '#fee2e2', border: '#dc2626', ink: '#7f1d1d' }
          : PNG_PALETTE[b.palette % PNG_PALETTE.length];
        ops.push({ type: 'clip', x, y, w, h });
        ops.push({ type: 'rect', x, y, w, h, fill: pal.fill, stroke: pal.border, lineWidth: 1.5 });
        ops.push({ type: 'rect', x, y, w: 4, h, fill: pal.border });
        const creditLabel = course.credits === null ? '学分未知' : course.credits + ' 学分';
        pushText(x + w - 7, y + 6, creditLabel, { size: 11, weight: '700', color: pal.ink });
        const nameTop = y + 23;
        const maxLines = h >= 118 ? 3 : (h >= 74 ? 2 : 1);
        let cursor = nameTop;
        for (const line of wrapLines(course.courseName, w - 14, 14, maxLines)) {
          pushText(x + 8, cursor, line, { size: 14, weight: '700', color: pal.ink, maxWidth: w - 14 });
          cursor += 18;
        }
        if (cursor + 14 <= y + h - 2) {
          pushText(x + 8, cursor, b.room || course.teachingPlace || '教室待定', { size: 12, color: '#334155', maxWidth: w - 14 });
          cursor += 16;
        }
        if (b.shortWeeks && cursor + 12 <= y + h - 2) {
          pushText(x + 8, cursor, b.shortWeeks, { size: 11, color: '#475569', maxWidth: w - 14 });
        }
        ops.push({ type: 'unclip' });
      }
    }

    let footY = bodyTop + bodyH + 18;
    pushText(pad, footY, '节次分布：' + s.bandPeriods.map(band => band.label + ' ' + band.periods + ' 节').join(' · ')
      + '　｜　每日节次：' + s.dayPeriods.map(d => d.label + ' ' + d.periods).join(' · '), { size: 13, color: '#334155' });
    footY += 26;
    if (model.conflictPairs.length || model.multiClass.length) {
      const issues = [
        ...model.multiClass.map(m => m.message),
        ...model.conflictPairs.map(c => `${c.dayLabel} 第${c.startP}-${c.endP}节（${c.weeksLabel}）：${c.a.courseName} ↔ ${c.b.courseName}`),
      ];
      pushText(pad, footY, `冲突提醒（${issues.length}）`, { size: 14, weight: '700', color: '#b91c1c' });
      footY += 22;
      for (const item of issues.slice(0, 8)) {
        pushText(pad + 10, footY, item, { size: 12, color: '#991b1b', maxWidth: width - pad * 2 - 20 });
        footY += 20;
      }
    }
    if (model.unknownEntries.length) {
      pushText(pad, footY, `未排入当前周次时间格（${model.unknownEntries.length}）`, { size: 14, weight: '700', color: '#92400e' });
      footY += 22;
      for (const u of model.unknownEntries.slice(0, 10)) {
        pushText(pad + 10, footY, `${u.courseName}（${u.reason}）`, { size: 12, color: '#92400e', maxWidth: width - pad * 2 - 20 });
        footY += 20;
      }
    }
    const height = Math.ceil(footY + pad);
    return { width, height, ops, texts, blockCount: model.allBlocks.length };
  }

  function toPngDataUrl(courses, termLabel, week, budget, options) {
    const scene = planPngScene(courses, termLabel, week, budget, options);
    const doc = options?.document || (typeof document !== 'undefined' ? document : null);
    if (!doc) throw new Error('当前环境不支持生成课表图片');
    const canvas = doc.createElement('canvas');
    const scale = Number(options?.scale) > 0 ? Number(options.scale) : 2;
    canvas.width = Math.round(scene.width * scale);
    canvas.height = Math.round(scene.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前环境无法创建绘图上下文');
    ctx.scale(scale, scale);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, scene.width, scene.height);
    for (const op of scene.ops) {
      if (op.type === 'rect') {
        ctx.fillStyle = op.fill || '#ffffff';
        ctx.fillRect(op.x, op.y, op.w, op.h);
        if (op.stroke) {
          ctx.strokeStyle = op.stroke;
          ctx.lineWidth = op.lineWidth || 1;
          ctx.strokeRect(op.x, op.y, op.w, op.h);
        }
      } else if (op.type === 'line') {
        ctx.save();
        ctx.strokeStyle = op.color || '#cbd5e1';
        ctx.lineWidth = op.lineWidth || 1;
        if (op.dash && typeof ctx.setLineDash === 'function') ctx.setLineDash(op.dash);
        ctx.beginPath();
        ctx.moveTo(op.x1, op.y1);
        ctx.lineTo(op.x2, op.y2);
        ctx.stroke();
        ctx.restore();
      } else if (op.type === 'text') {
        ctx.save();
        ctx.fillStyle = op.color || '#0f172a';
        ctx.font = (op.weight ? op.weight + ' ' : '') + (op.size || 13) + 'px "Microsoft YaHei", "PingFang SC", system-ui, sans-serif';
        ctx.textAlign = op.align || 'left';
        ctx.textBaseline = op.baseline || 'top';
        if (op.maxWidth) ctx.fillText(op.text, op.x, op.y, op.maxWidth);
        else ctx.fillText(op.text, op.x, op.y);
        ctx.restore();
      } else if (op.type === 'clip') {
        ctx.save();
        ctx.beginPath();
        ctx.rect(op.x, op.y, op.w, op.h);
        ctx.clip();
      } else if (op.type === 'unclip') {
        ctx.restore();
      }
    }
    return { dataUrl: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height, blockCount: scene.blockCount, texts: scene.texts };
  }

  return { render, analyze, primaryOnly, creditBudget, planPngScene, toPngDataUrl };
});
