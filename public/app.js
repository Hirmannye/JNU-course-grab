/* JNU 选课工作台前端（原生 JS、CSP 兼容：不使用内联样式或内联脚本） */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.JnuWorkbench = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // 正式桌面版（Electron）不提供虚构演练数据；网页开发模式保留，便于离线自测与回归测试。
  const DEMO_DATA_ENABLED = !(typeof window !== 'undefined' && window.jnuDesktop && window.jnuDesktop.isDesktop === true);

  const STATUS_LABELS = {
    queued: '等待检查', scheduled: '等待开抢', checking: '检查中', verifying: '核验中',
    'dry-run-ok': '演练通过', 'pending-verification': '待核验', 'retry-wait': '退避重试',
    full: '已满', available: '发现余量', preheated: '预热完成', 'not-found': '未找到',
    error: '异常', manual: '需人工/已暂停', paused: '已暂停', selected: '已选',
    'permanent-failed': '终态拒绝', 'max-attempts': '达尝试上限', deadline: '批次截止',
  };

  function formatTime(value) {
    if (!value) return '—';
    const ms = parseSchoolTimeMs(value);
    return !Number.isFinite(ms) ? String(value) : new Date(ms).toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  }

  function formatDateTime(value) {
    if (!value) return '—';
    const ms = parseSchoolTimeMs(value);
    return !Number.isFinite(ms) ? String(value) : new Date(ms).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  }

  function defaultStartTime() {
    const beijingOffset = 8 * 60 * 60_000;
    return new Date(Date.now() + beijingOffset + 5 * 60_000).toISOString().slice(0, 16);
  }

  // 北京时间（UTC+8）墙上时间输入与标准 ISO 互转，避免本地时区偏移 8 小时。
  function isoToBeijingInput(value, precise = false) {
    if (!value) return '';
    const ms = typeof value === 'number' ? value : new Date(value).getTime();
    if (!Number.isFinite(ms)) return '';
    return new Date(ms + 8 * 60 * 60_000).toISOString().slice(0, precise ? 23 : 16);
  }

  function beijingInputToIso(text) {
    if (!text || !String(text).trim()) return null;
    const s = String(text).trim();
    const ms = parseSchoolTimeMs(s);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  function formatBeijingFull(value) {
    const ms = value instanceof Date ? value.getTime() : (typeof value === 'number' ? value : parseSchoolTimeMs(value));
    if (!Number.isFinite(ms)) return '时间无效';
    return new Date(ms + 8 * 60 * 60_000).toISOString().slice(0, 19).replace('T', ' ') + '（北京时间）';
  }

  function formatCountdownText(ms) {
    if (!Number.isFinite(ms)) return '—';
    const abs = Math.max(0, Math.floor(Math.abs(ms) / 1000));
    const h = Math.floor(abs / 3600), m = Math.floor((abs % 3600) / 60), s = abs % 60;
    const p = n => String(n).padStart(2, '0');
    return `${h > 0 ? h + ' 小时 ' : ''}${m} 分 ${p(s)} 秒`;
  }

  function parseSchoolTimeMs(value) {
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : NaN;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'string') return NaN;
    const s = value.trim();
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i.exec(s);
    if (!m) return NaN;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), h = Number(m[4]), mi = Number(m[5]);
    const sec = m[6] ? Number(m[6]) : 0, millis = m[7] ? Number((m[7] + '00').slice(0, 3)) : 0;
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

  function normalizeSchoolTime(value) {
    if (typeof value !== 'string') return '';
    const text = value.trim();
    return text && Number.isFinite(parseSchoolTimeMs(text)) ? text : '';
  }

  function normalizeIsMajorText(value, type) {
    const raw = value === null || value === undefined ? '' : String(value).trim();
    if (raw) return raw;
    const t = type === null || type === undefined ? '' : String(type).trim().toUpperCase();
    if (t) return t === 'FXKC' ? '0' : '1';
    return '';
  }

  function selectionContext(row) {
    const { teachingClassType, queryType, submitType, typeCode } = row;
    const out = {
      teachingClassType, queryType, submitType, typeCode,
      hasTest: Boolean(row.hasTest || row.testTeachingClassId),
      ...(row.dryRun === true ? { dryRun: true } : {}),
    };
    const campus = row.campus === null || row.campus === undefined ? '' : String(row.campus).trim();
    if (campus) out.campus = campus;
    const isMajor = normalizeIsMajorText(row.isMajor, teachingClassType || queryType || submitType);
    if (isMajor) out.isMajor = isMajor;
    for (const key of ['beginTime', 'endTime', 'serverTime']) {
      const t = normalizeSchoolTime(row[key]);
      if (t) out[key] = t;
    }
    return out;
  }

  function buildDemoCatalogSnapshots() {
    return [
      {
        schemaVersion: 1, kind: 'course-catalog', catalogId: 'local-demo-catalog-a',
        fetchedAt: new Date().toISOString(), term: '2026-2027-2', batchCode: 'BATCH-A-SIM', batchName: '虚构预选批次 A',
        teachingClassType: 'TJKC', typeName: '推荐班/专业课（虚构）', campus: '2', campusName: '番禺校区（虚构）',
        isMajor: '1', beginTime: '2026-12-29 10:00:00', endTime: '2026-12-29T12:00:00+08:00', serverTime: '2026-12-24T19:00:00+08:00',
        complete: true, truncated: false, incompleteReasons: [], total: 3,
        rows: [
          { courseNumber: 'SIM1001', courseName: '示例课程', teachingClassId: 'SIM-A-101', testTeachingClassId: '', batchCode: 'BATCH-A-SIM', teachingClassType: 'TJKC', teacherName: '虚构教师甲', credit: 2, teachingPlace: '1-16周 星期一 第1节-第2节 A101', capacity: 60, capacityKnown: true, people: 12, peopleKnown: true, selected: false, isConflict: false, canSelect: true, isFull: false, testClasses: [] },
          { courseNumber: 'SIM2002', courseName: '虚拟统计基础', teachingClassId: 'SIM-A-201', testTeachingClassId: '', batchCode: 'BATCH-A-SIM', teachingClassType: 'TJKC', teacherName: '虚构教师乙', credit: 3, teachingPlace: '1-16周 星期二 第3节-第4节 B202', capacity: 40, capacityKnown: true, people: 0, peopleKnown: true, selected: false, isConflict: false, canSelect: true, isFull: false, testClasses: [{ testTeachingClassId: 'SIM-EX-A1', name: '统计实验甲班' }, { testTeachingClassId: 'SIM-EX-A2', name: '统计实验乙班' }] },
          { courseNumber: 'SIM1001', courseName: '示例课程', teachingClassId: 'SIM-A-102', testTeachingClassId: '', batchCode: 'BATCH-A-SIM', teachingClassType: 'TJKC', teacherName: '虚构教师丙', credit: 2, teachingPlace: '1-16周 星期三 第5节-第6节 C303', capacity: 50, capacityKnown: true, people: 10, peopleKnown: true, selected: false, isConflict: false, canSelect: true, isFull: false, testClasses: [] },
        ],
      },
      {
        schemaVersion: 1, kind: 'course-catalog', catalogId: 'local-demo-catalog-b',
        fetchedAt: new Date().toISOString(), term: '2026-2027-2', batchCode: 'BATCH-B-SIM', batchName: '虚构通识批次 B',
        teachingClassType: 'XGXK', typeName: '通识选修（虚构）', campus: '2', campusName: '番禺校区（虚构）',
        isMajor: '1', beginTime: '2026-12-30 12:00:00', endTime: '2026-12-30T14:00:00+08:00', serverTime: '2026-12-24T19:00:00+08:00',
        complete: false, truncated: false, incompleteReasons: ['模拟第 2 页超时缺页（仅供快照浏览原因展示）'], total: 2,
        rows: [
          { courseNumber: 'SIM3003', courseName: '满额通识示例', teachingClassId: 'SIM-B-301', testTeachingClassId: '', batchCode: 'BATCH-B-SIM', teachingClassType: 'XGXK', teacherName: '虚构教师丁', credit: 2, teachingPlace: '1-16周 星期四 第7节-第8节 D101', capacity: 30, capacityKnown: true, people: 30, peopleKnown: true, selected: false, isConflict: false, canSelect: false, isFull: true, testClasses: [] },
          { courseNumber: 'SIM4004', courseName: '通识写作示例', teachingClassId: 'SIM-B-401', testTeachingClassId: '', batchCode: 'BATCH-B-SIM', teachingClassType: 'XGXK', teacherName: '虚构教师戊', credit: 2, teachingPlace: '1-16周 星期五 第9节-第10节 E201', capacity: 45, capacityKnown: true, people: 20, peopleKnown: true, selected: false, isConflict: false, canSelect: true, isFull: false, testClasses: [] },
        ],
      },
    ];
  }

  function arrLen(value) {
    if (Array.isArray(value)) return value.length;
    return typeof value === 'number' ? value : 0;
  }

  // 完全虚构的演练候选目录：只包含合成数据，供“清单预览→匹配选班”离线体验。
  function buildFictionalCatalog() {
    return [
      { teachingClassId: 'SIM-TC-101', courseNumber: 'SIM1001', courseName: '示例课程', teacherName: '虚构教师甲', credit: 2, place: '1-16周 星期一 第1节-第2节 番禺A101（虚构）', capacity: '60', numberOfFirstVolunteer: 12, batchCode: '', teachingClassType: 'TJKC' },
      { teachingClassId: 'SIM-TC-102', courseNumber: 'SIM1001', courseName: '示例课程', teacherName: '虚构教师乙', credit: 2, place: '1-16周 星期三 第3节-第4节 番禺B202（虚构）', capacity: '50', numberOfFirstVolunteer: 48, batchCode: '', teachingClassType: 'TJKC' },
      { teachingClassId: 'SIM-TC-201', courseNumber: 'SIM2002', courseName: '虚拟统计基础', teacherName: '虚构教师丙', credit: 3, place: '1-12周 星期二 第5节-第6节 番禺C303（虚构）', capacity: '40', numberOfFirstVolunteer: 9, hasTest: true, teachingClassType: 'TJKC',
        testClasses: [
          { testTeachingClassId: 'SIM-EX-A', name: '统计实验A', teacherName: '虚构教师丁', teachingPlace: '3-11周(单) 星期四 第7节 实验楼D101' },
          { testTeachingClassId: 'SIM-EX-B', name: '统计实验B', teacherName: '虚构教师丁', teachingPlace: '3-11周(双) 星期四 第7节 实验楼D102' },
        ] },
      { teachingClassId: 'SIM-TC-202', courseNumber: 'SIM2002', courseName: '虚拟统计基础', teacherName: '虚构教师戊', credit: 2.5, place: '1-10周 星期五 第1节-第2节 番禺C305（虚构）', capacity: '35', numberOfFirstVolunteer: 30, teachingClassType: 'TJKC' },
      { teachingClassId: 'SIM-TC-301', courseNumber: 'SIM3003', courseName: '满额虚构选修', teacherName: '虚构教师己', credit: 2, place: '1-16周 星期一 第3节-第4节 番禺D101（虚构）', capacity: '30', numberOfFirstVolunteer: 30, isFull: true, teachingClassType: 'XGXK' },
      { teachingClassId: 'SIM-TC-401', courseNumber: 'SIM4004', courseName: '时间待定虚构课', teacherName: '虚构教师庚', credit: 1.5, place: '时间待定（无法解析周次节次）', capacity: '40', teachingClassType: 'XGXK' },
    ];
  }

  function createWorkbench(env = {}) {
    const doc = env.document || document;
    const win = env.window || window;
    const Rules = env.Rules || win.CourseRules;
    const normalizeTerm = term => Rules.normalizeTerm(term);
    function batchLabel(name, code) {
      if (name && name !== code) return String(name).replace(/\d{4}年?\s*-\s*\d{4}\s*(?:学年|年)\s*第?\s*(?:一|二|\d+)\s*学期/g, normalizeTerm);
      if (!code) return '默认批次';
      return code.length > 16 ? `批次 ${code.slice(0, 4)}…${code.slice(-4)}` : code;
    }

    function catalogCourseKey(cand, term, local) {
      const name = Rules.normalizeName(cand.courseName);
      const teacher = Rules.normalizeName(cand.teacherName);
      const place = Rules.normalizeName(cand.teachingPlace);
      const complete = term && name && teacher && place && Number.isFinite(cand.creditNum);
      return JSON.stringify([normalizeTerm(term), local, cand.campus, cand.isMajor, name, teacher, place,
        cand.creditNum, cand.hasTest, cand.testTeachingClassId, cand.testClasses.map(t => t.testTeachingClassId).sort(),
        complete ? null : [cand.courseNumber, cand.id, cand.batchCode]]);
    }

    function termMismatch(targets, term) {
      let expected = normalizeTerm(term);
      for (const target of (Array.isArray(targets) ? targets : [])) {
        const actual = normalizeTerm(target && target.term);
        if (actual && expected && !Rules.sameTerm(actual, expected)) return true;
        if (actual) expected = actual;
      }
      return false;
    }
    const fetchImpl = env.fetchImpl || ((url, options) => win.fetch(url, options));
    const eventSourceFactory = env.eventSourceFactory || (url => new EventSource(url));
    const lifecycle = new AbortController();
    let profileGeneration = 0;
    const confirmFn = env.confirmFn || (msg => win.confirm(msg));
    const downloadFn = env.downloadFn || (async (filename, text, mime) => {
      const content = String(text == null ? '' : text);
      if (win.jnuDesktop && typeof win.jnuDesktop.saveTextFile === 'function') {
        try {
          return await win.jnuDesktop.saveTextFile({ title: '导出 ' + filename, defaultName: filename, mime: mime || 'application/json', text: content });
        } catch (error) {
          try { if (typeof win.alert === 'function') win.alert('导出失败：' + (error && error.message || error)); } catch (_) {}
        }
      }
      const blob = new Blob([content], { type: mime || 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = doc.createElement('a');
      a.href = url;
      a.download = filename;
      doc.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    const $ = id => doc.getElementById(id);

    // Electron 桌面端：所有文件选择都走原生对话框，默认打开 %APPDATA%\\JNU-course\\（web 模式不注入 jnuDesktop，沿用原 input）。
    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('click', async ev => {
        const target = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('input[type="file"]') : null;
        if (!target || !win.jnuDesktop || typeof win.jnuDesktop.openTextFile !== 'function') return;
        ev.preventDefault();
        ev.stopPropagation();
        try {
          const generation = profileGeneration;
          const res = await win.jnuDesktop.openTextFile({
            title: target.getAttribute('aria-label') || '选择文件',
            plannerPreview: ['auditFile', 'planFile', 'programFile', 'recordFile', 'academicRecord'].includes(target.id),
          });
          if (!res || res.canceled || generation !== profileGeneration || !target.isConnected || lifecycle.signal.aborted) return;
          if (res.tooLarge) throw new Error('预览文件不能超过 2 MiB');
          const file = new File([res.text], res.name || 'import.json', { type: 'application/json' });
          const dt = new DataTransfer();
          dt.items.add(file);
          target.files = dt.files;
          target.dispatchEvent(new Event('change', { bubbles: true }));
        } catch (error) {
          try { if (typeof win.alert === 'function') win.alert('选择文件失败：' + (error && error.message || error)); } catch (_) {}
        }
      }, { capture: true, signal: lifecycle.signal });
    }

    function el(tag, opts = {}, children = []) {
      const node = doc.createElement(tag);
      if (opts.id) node.id = opts.id;
      if (opts.className) node.className = opts.className;
      if (opts.text !== undefined) node.textContent = String(opts.text);
      if (opts.value !== undefined) node.value = opts.value;
      if (opts.checked !== undefined) node.checked = !!opts.checked;
      if (opts.disabled !== undefined) node.disabled = !!opts.disabled;
      if (opts.type) node.type = opts.type;
      if (opts.title) node.title = opts.title;
      if (opts.placeholder) node.placeholder = opts.placeholder;
      for (const [k, v] of Object.entries(opts.attrs || {})) node.setAttribute(k, v);
      for (const child of children) if (child) node.appendChild(child);
      return node;
    }

    function courseDetailCells(item) {
      const r = item.result || {};
      const teacher = r.teacher || r.teacherName || item.teacher || item.teacherName || '—';
      const place = r.teachingPlace || r.place || item.teachingPlace || item.place || '—';
      const credit = r.credit ?? r.credits ?? item.credit ?? item.credits;
      return [
        el('td', { className: 'task-teacher', text: teacher, title: teacher }),
        el('td', { className: 'task-place', text: place, title: place }),
        el('td', { className: 'task-credit', text: credit === '' ? '—' : credit ?? '—' }),
      ];
    }

    function option(value, label, selected) {
      const o = el('option', { value, text: label });
      if (selected) o.selected = true;
      return o;
    }

    function overviewTable(title, columns, rows) {
      const header = el('tr', {}, columns.map(text => el('th', { text, attrs: { scope: 'col' } })));
      const body = rows.map(values => el('tr', {}, values.map(value => el('td', { text: value ?? '—' }))));
      return el('table', { className: 'data-table', attrs: { 'aria-label': title } }, [
        el('thead', {}, [header]), el('tbody', {}, body),
      ]);
    }

    function renderPlannerPreview(host, data) {
      const audit = data.kind === 'credit-audit';
      const totals = audit ? data.totals : data.summary;
      const metrics = [
        ['培养方案学分', totals.planCredits],
        audit ? ['已选学分', totals.selectedCredits] : ['计划学分', totals.plannedCredits],
        ['已修学分', totals.earnedCredits], ['尚需学分', totals.remainingCredits],
      ];
      const content = doc.createDocumentFragment();
      const meta = [data.programId, data.generatedAt, data.algorithmVersion, data.status].filter(Boolean);
      content.append(el('p', { className: 'preview-note', text: meta.join(' · ') + ' · 本地文件，未核对档案身份' }));
      content.append(el('div', { className: 'stat-row' }, metrics.map(([label, value]) =>
        el('div', { className: 'stat-box' }, [el('b', { text: value ?? '—' }), el('small', { text: label })]))));
      for (const warning of [data.note, ...data.warnings]) {
        if (warning) content.append(el('p', { className: 'preview-warning', text: warning }));
      }
      if (audit) {
        const requirements = [];
        for (const req of data.requirements) {
          requirements.push([req.name, req.required, req.selected, req.earned, req.remaining]);
          for (const sub of req.subRequirements || []) {
            const label = '↳ ' + sub.name + (sub.mandatory === false ? '（可选）' : '');
            requirements.push([label, sub.required, sub.selected, sub.earned, sub.remaining]);
          }
        }
        if (requirements.length) content.append(overviewTable('分类与知识群', ['分类与知识群', '要求', '已选', '已修', '尚需'], requirements));
        if (data.unclassified.length) content.append(el('p', { className: 'preview-warning', text: '未归类的已修课程 · ' + data.unclassified.join('、') }));
        if (data.termTotals.length) content.append(overviewTable('学期汇总', ['学期', '已选学分', '已修学分', '已选门数', '已修门数'],
          data.termTotals.map(t => [normalizeTerm(t.term), t.selectedCredits, t.earnedCredits, t.selectedCourses, t.earnedCourses])));
      } else {
        for (const term of data.terms) {
          content.append(el('h3', { text: normalizeTerm(term.term) + ' · 目标 ' + term.targetCredits + ' 学分' }));
          if (term.notes) content.append(el('p', { className: 'preview-note', text: term.notes }));
          if (term.courses.length) content.append(overviewTable(normalizeTerm(term.term), ['课程', '学分', '类别', '课程组', '对应要求'],
            term.courses.map(c => [(c.placeholder ? '【占位】' : '') + c.courseName, c.credits, c.category, c.group, c.fulfills?.join('、')])));
        }
        if (data.unmetRequirements.length) content.append(overviewTable('未满足的要求', ['未满足的要求', '尚需学分'],
          data.unmetRequirements.map(item => [item.requirementId, item.remainingCredits])));
      }
      host.replaceChildren(content);
    }

    function orderedCourses(courses) {
      const list = Array.isArray(courses) ? courses : [];
      const byId = new Map(list.map(task => [task.id, task]));
      const roots = [];
      const used = new Set();
      for (const task of list) {
        if (used.has(task.id) || byId.get(task.fallbackFor)?.fallbackIds?.includes(task.id)) continue;
        roots.push(task);
        used.add(task.id);
        for (const id of task.fallbackIds || []) used.add(id);
      }
      const orderOf = t => (Number.isInteger(t.order) && t.order > 0 ? t.order : null);
      roots.sort((a, b) => {
        const ao = orderOf(a), bo = orderOf(b);
        if (ao !== null && bo !== null && ao !== bo) return ao - bo;
        if ((ao !== null) !== (bo !== null)) return ao !== null ? -1 : 1;
        return list.indexOf(a) - list.indexOf(b);
      });
      const out = [];
      const emitted = new Set();
      for (const root of roots) {
        if (!emitted.has(root.id)) { emitted.add(root.id); out.push(root); }
        for (const id of root.fallbackIds || []) {
          if (byId.has(id) && !emitted.has(id)) { emitted.add(id); out.push(byId.get(id)); }
        }
      }
      for (const task of list) if (!emitted.has(task.id)) out.push(task);
      return out;
    }

    function commonGrabStart(courses) {
      const grab = courses.filter(course => Rules.taskModeName(course.mode) === 'grab');
      return grab.length && grab.every(course => course.startAt === grab[0].startAt) ? grab[0].startAt : null;
    }

    // 仅本次手动新增的草稿行可填写。标记随排序、合并保留，保存和导出时自动丢弃。
    const manualPresetRow = Symbol('manualPresetRow');

    function updatePresetBatch(row, value) {
      const batchCode = value.trim();
      if (batchCode === row.batchCode) return;
      row.batchCode = batchCode;
      for (const key of ['campus', 'isMajor', 'beginTime', 'endTime', 'serverTime']) delete row[key];
    }

    function taskTargets(courses) {
      const orders = new Map(courses.map((course, i) => [course.id, i + 1]));
      return courses.map(course => {
        const target = taskToPresetTarget(course);
        if (course.fallbackFor) target.fallbackForOrder = orders.get(course.fallbackFor) || 0;
        return target;
      });
    }

    function taskToPresetTarget(course) {
      return {
        courseNumber: String(course.courseNumber || ''), courseName: course.courseName || String(course.courseNumber || ''),
        credits: Number(course.credit) > 0 ? Number(course.credit) : null,
        teachingClassId: String(course.teachingClassId || ''), testTeachingClassId: course.testTeachingClassId || '',
        mode: Rules.taskModeName(course.mode || 'snip'), term: course.term || '', batchCode: course.batchCode || '',
        ...selectionContext(course), teacherName: course.teacherName || course.teacher || '', teachingPlace: course.teachingPlace || course.place || '',
        catalogComplete: course.catalogComplete, catalogConfirmed: course.catalogConfirmed,
        canSelect: course.canSelect, isConflict: course.isConflict, alreadySelected: course.alreadySelected,
      };
    }

    function planEditor(items, render) {
      const groups = Rules.targetGroups(items);
      const groupOf = new Map();
      groups.forEach(group => group.forEach(item => groupOf.set(item, group)));
      const grab = item => Rules.taskModeName(item.mode) === 'grab';
      const refresh = () => {
        items.splice(0, items.length, ...Rules.flattenTargetGroups(groups));
        render();
      };
      const move = (list, from, to) => {
        list.splice(to, 0, list.splice(from, 1)[0]);
        refresh();
      };
      let dragged;
      return (row, item, up, down, remove) => {
        const group = groupOf.get(item);
        const rank = group.indexOf(item);
        const groupIndex = groups.indexOf(group);
        const list = rank ? group : groups;
        const index = rank || groupIndex;
        up.disabled = index === (rank ? 1 : 0);
        down.disabled = index === list.length - 1;
        up.onclick = () => move(list, index, index - 1);
        down.onclick = () => move(list, index, index + 1);
        remove.onclick = () => {
          if (!rank && group.length > 1 && !confirmFn('移除首选和它的 ' + (group.length - 1) + ' 个备选？')) return;
          list.splice(index, 1);
          refresh();
        };
        row.draggable = true;
        row.addEventListener('dragstart', ev => {
          dragged = item;
          ev.dataTransfer.effectAllowed = 'move';
          ev.dataTransfer.setData('text/plain', String(items.indexOf(item)));
        });
        row.addEventListener('dragend', () => { dragged = null; });
        const canDrop = () => dragged && dragged !== item && (rank
          ? dragged.fallbackForOrder === item.fallbackForOrder : !dragged.fallbackForOrder);
        row.addEventListener('dragover', ev => {
          if (!canDrop()) return;
          ev.preventDefault();
          row.classList.add('drag-over');
        });
        row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
        row.addEventListener('drop', ev => {
          ev.preventDefault();
          row.classList.remove('drag-over');
          if (canDrop()) move(list, list.indexOf(rank ? dragged : groupOf.get(dragged)), index);
        });
        const grouped = group.length > 1;
        if (rank) row.classList.add('plan-fallback');
        const role = el('span', { className: 'plan-role' });
        if (grab(item) && items.length > 1) {
          if (!rank && grouped) role.textContent = '首选 · ' + (group.length - 1) + ' 个备选';
          else {
            const select = el('select', { attrs: { 'aria-label': (item.courseName || item.courseNumber) + ' 班 ' + item.teachingClassId + ' 的首选或备选归属' } });
            select.append(option('', rank ? '改为独立首选' : '首选 · 改为备选…', !rank));
            groups.forEach((candidate, i) => {
              const parent = candidate[0];
              const current = rank && candidate === group;
              if (parent === item || !grab(parent) || (!current && candidate.length >= 4)) return;
              const label = (current ? '备选 ' + rank + ' → ' : '备选 → ') + (parent.courseName || parent.courseNumber) + ' · ' + parent.teachingClassId + (parent.testTeachingClassId ? ' / ' + parent.testTeachingClassId : '');
              select.append(option(String(i), label, current));
            });
            select.onchange = () => {
              const parent = select.value === '' ? null : groups[Number(select.value)];
              list.splice(index, 1);
              if (parent) parent.push(item);
              else groups.splice(groupIndex + 1, 0, [item]);
              refresh();
            };
            if (select.options.length > 1) role.append(select);
          }
        }
        return { role, grouped, group };
      };
    }

    async function api(path, method = 'GET', body) {
      const response = await fetchImpl(path, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await response.text();
      let parsed = {};
      try { parsed = text ? JSON.parse(text) : {}; } catch (_) { parsed = { error: text || `HTTP ${response.status}` }; }
      if (!response.ok) {
        const err = new Error(parsed.error || `请求失败（HTTP ${response.status}）`);
        err.status = response.status;
        err.body = parsed;
        throw err;
      }
      return parsed;
    }

    const confirmLive = () => confirmFn('关闭演练后，启动任务会真实提交选课。请核对账号和目标，确认关闭演练？');
    let returnToModal = null;
    const controller = {
      state: null,
      logs: [],
      selectedIds: new Set(),
      collapsedFallbackIds: new Set(),
      catalogCandidates: [],
      candidateChoices: new Map(),
      lastCourseListPayload: null,
      localCatalogs: [],
      catalogsCache: null,
      loadedCatalogs: new Map(),
      selectedCatalogIds: null,
      catalogCheckedKeys: new Set(),
      _catKnownRows: new Map(),
      activePresetDraft: null,
      presetDrafts: new Map(),
      presetsCache: null,

      init() {
        win.addEventListener?.('pagehide', event => {
          if (!event.persisted) this.destroy();
        }, { signal: lifecycle.signal });
        this.bindEvents();
        this.bindFeatureEvents();
        this.boot();
        return this;
      },

      destroy() {
        lifecycle.abort();
        this.clearPlannerPreviews();
        clearInterval(this._clockTimer);
        clearTimeout(this._toastTimer);
        this.eventSource?.close();
        this._catalogPageToken = null;
        this.loadedCatalogs.clear();
        this._catKnownRows.clear();
      },

      toast(message, isError = false) {
        const node = $('toast');
        if (!node) return;
        node.textContent = message || '';
        node.className = 'toast show' + (isError ? ' error' : '');
        clearTimeout(this._toastTimer);
        this._toastTimer = setTimeout(() => { node.className = 'toast'; }, 3200);
      },

      async boot() {
        try {
          const initial = await api('/api/state');
          if (lifecycle.signal.aborted) return;
          this.logs = Array.isArray(initial.logs) ? initial.logs.slice(0, 100).reverse() : [];
          this.renderState(initial);
          this.renderLogs();
        } catch (error) {
          if (lifecycle.signal.aborted) return;
          this.toast(`无法连接本地服务：${error.message}`, true);
        }
        try {
          const es = eventSourceFactory('/api/events');
          this.eventSource = es;
          const onState = ev => { try { this._sseStateSeq = (this._sseStateSeq || 0) + 1; this.renderState(JSON.parse(ev.data)); } catch (_) {} };
          const onLog = ev => { try { this.pushLog(JSON.parse(ev.data)); } catch (_) {} };
          if (typeof es.addEventListener === 'function') {
            es.addEventListener('state', onState);
            es.addEventListener('log', onLog);
          } else {
            es.onmessage = onState;
          }
        } catch (_) {}
        this._clockTimer = setInterval(() => this.refreshCountdowns(), 1000);
      },

      async applyActionState(next, sseSeqBefore) {
        if ((this._sseStateSeq || 0) === (sseSeqBefore || 0)) {
          this.renderState(next);
          return;
        }
        // 请求在途期间 SSE 已推入更新的后端状态，避免用序列化较早的 HTTP 响应覆盖回旧登录/运行态
        try { this.renderState(await api('/api/state')); }
        catch (_) { this.renderState(next); }
      },

      bindWorkspace() {
        this.workspace = win.bindWorkspacePanes(() => {
          if ($('planningPage').hidden) {
            $('planningCourses').replaceChildren();
            $('candidateCount').textContent = '';
          }
          if ($('profilesPage').hidden) $('profileOverview').replaceChildren();
          if ($('creditsPage').hidden) $('creditBudget').textContent = '';
          if ($('catalogPage').hidden) this.clearCatalogPage();
          this.renderWorkspace();
          this.refreshCountdowns();
        });
        $('planningImportButton').addEventListener('click', () => this.openCourseListModal());
        $('planningMatchButton').addEventListener('click', () => this.openCatalogPage(true));
        for (const [key, kind] of [['audit', 'credit-audit'], ['plan', 'ideal-study-plan']]) {
          const clear = $(key + 'Clear');
          const host = $(key + 'Preview');
          const hint = $('auditHint');
          const initialHint = hint.textContent;
          let program;
          let currentRead;
          if (key === 'audit') {
            $('gradeHistoryButton').addEventListener('click', () => this.openGradeHistory(program, data => {
              currentRead = null;
              renderPlannerPreview(host, data);
              resetProgram();
              hint.textContent = '按学校历次成绩核算，切换档案后清除';
              clear.hidden = false;
            }));
          }
          const resetProgram = () => {
            if (key !== 'audit') return;
            program = null;
            $('recordOpen').hidden = true;
            hint.textContent = initialHint;
          };
          clear.addEventListener('click', () => {
            currentRead = null;
            resetProgram();
            host.replaceChildren();
            clear.hidden = true;
          });
          const readPreview = async ({ target: input }) => {
            const file = input.files[0];
            if (!file) return;
            input.value = '';
            currentRead = file;
            try {
              if (file.size > 2 * 1024 * 1024) throw new Error('预览文件不能超过 2 MiB');
              const raw = await file.text();
              if (currentRead !== file) return;
              const source = JSON.parse(raw);
              if (input.id === 'programFile') {
                if (source?.kind !== 'curriculum-plan' || source.schemaVersion !== 1 ||
                    typeof source.programId !== 'string' || !source.programId.trim() || source.programId.length > 100) {
                  throw new Error('请选择含方案编号的 curriculum-plan v1 文件');
                }
                program = source;
                host.replaceChildren();
                hint.textContent = '已选方案 ' + program.programId + '，请查询学校历次成绩或选择同一方案的成绩文件';
                $('recordOpen').hidden = false;
                clear.hidden = false;
                return;
              }
              const calculate = input.id === 'recordFile';
              const data = win.PlannerPreview.parsePreview(calculate ? win.CreditEngine.evaluateCreditAudit(program, source) : source);
              if (data.kind !== kind) throw new Error('此处需要 ' + kind + ' 文件');
              renderPlannerPreview(host, data);
              resetProgram();
              if (calculate) hint.textContent = '按历次成绩核算，切换档案后清除';
              clear.hidden = false;
            } catch (error) {
              if (currentRead === file) this.toast(error instanceof SyntaxError ? '预览文件的 JSON 格式无效' : error.message, true);
            } finally {
              if (currentRead === file) currentRead = null;
            }
          };
          for (const source of key === 'audit' ? ['audit', 'program', 'record'] : ['plan']) {
            const input = $(source + 'File');
            $(source + 'Open').addEventListener('click', () => input.click());
            input.addEventListener('change', readPreview);
          }
        }
      },

      clearPlannerPreviews() {
        $('auditClear').click();
        $('planClear').click();
      },

      renderWorkspace() {
        if (!this.state) return;
        this.renderCatalogPresets();
        if (!$('catalogPage').hidden && !$('catalogRowsBody')) this.renderCatalogPage();
        if (!$('presetsPage').hidden && !$('presetsPage').firstChild) this.renderPresetsPage();
        this.timetable?.syncPage();
        const { settings, profile, profiles, activeProfileId } = this.state;
        if (!$('settingsPage').hidden) this.renderPreferences();
        if (!$('creditsPage').hidden) {
          $('creditBudget').textContent = settings?.creditTerm
            ? normalizeTerm(settings.creditTerm) + ' · 已选 ' + settings.termCredits + ' 学分 · 上限 ' + settings.termCreditLimit + ' 学分'
            : '尚未设置学分上限';
          const limits = settings?.termCreditLimits || [];
          const history = $('creditLimitHistory');
          history.hidden = !limits.length;
          const summary = limits.map(item => item.term + ' · ' + item.termCreditLimit + ' 学分').join('，');
          if (history.lastElementChild.textContent !== summary) {
            history.lastElementChild.textContent = summary;
          }
        }
        if (!$('planningPage').hidden) {
          const courses = profile?.courses || [];
          $('candidateCount').textContent = profile ? courses.length + ' 门' : '请先选择个人档案';
          $('planningMatchButton').disabled = !courses.length;
          const host = $('planningCourses');
          host.replaceChildren();
          if (courses.length) host.append(overviewTable('候选清单', ['课程', '学分', '类别', '课程组', '状态'],
            courses.map(c => [c.name, c.credits, c.category, c.group, c.status])));
        }
        if (!$('profilesPage').hidden) {
          const rows = (profiles || []).map(p => [p.displayName, p.school, p.courseCount, p.planCount,
            p.profileId === activeProfileId ? '当前使用' : '—']);
          const table = overviewTable('个人档案', ['名称', '学校', '候选课程', '计划', '状态'], rows);
          Array.from(table.tBodies[0].rows).forEach((row, index) => {
            const profile = profiles[index];
            const time = key => profile.queryTimeError ? '读取失败' : profile.queryTimes?.[key] ? formatBeijingFull(profile.queryTimes[key]) : '暂无记录';
            const details = ['学号　' + (profile.maskedAccountId || '未填写'), '历次成绩最后查询　' + time('grades'), '学业完成最后查询　' + time('academic')];
            row.after(el('tr', {}, [el('td', { attrs: { colspan: '5' } }, details.map(text => el('div', { text })))]));
          });
          $('profileOverview').replaceChildren(rows.length
            ? table
            : el('p', { className: 'preview-note', text: '暂无个人档案，可新建或导入已有档案。' }));
        }
      },

      bindEvents() {
        this.bindWorkspace();
        $('startButton').addEventListener('click', async () => {
          try {
            const sseSeqBefore = this._sseStateSeq || 0;
            const next = await api('/api/login', 'POST', {});
            await this.applyActionState(next, sseSeqBefore);
            this.toast('请在打开的选课或教务页面完成学校统一认证');
          } catch (e) { this.toast(e.message, true); }
        });
        $('stopButton').addEventListener('click', async () => {
          try {
            const sseSeqBefore = this._sseStateSeq || 0;
            const next = await api('/api/stop', 'POST', { logout: true });
            await this.applyActionState(next, sseSeqBefore);
            this.toast('已停止任务并关闭受控浏览器，迟到结果保留在原档案待核验');
          } catch (e) { this.toast(e.message, true); }
        });
        const bindModeButton = (id, path, mode, message) => {
          const button = $(id);
          if (!button) return;
          button.addEventListener('click', async () => {
            try {
              const sseSeqBefore = this._sseStateSeq || 0;
              const next = await api(path, 'POST', { mode });
              await this.applyActionState(next, sseSeqBefore);
              this.toast(message);
            } catch (e) { this.toast(e.message, true); }
          });
        };
        bindModeButton('startSnipButton', '/api/start', 'snip', '已开始蹲课任务');
        bindModeButton('startGrabButton', '/api/start', 'grab', '已开始定时抢课任务');
        bindModeButton('stopSnipButton', '/api/stop', 'snip', '已停止蹲课任务；抢课任务不受影响');
        bindModeButton('stopGrabButton', '/api/stop', 'grab', '已停止抢课任务；蹲课任务不受影响');

        const setDrawer = collapsed => {
          $('sideDrawer').classList.toggle('collapsed', collapsed);
          $('toggleDrawerButton').textContent = collapsed ? '展开日志/诊断' : '收起日志/诊断';
          $('toggleDrawerButton').setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        };
        $('toggleDrawerButton').addEventListener('click', () => setDrawer(!$('sideDrawer').classList.contains('collapsed')));
        $('collapseDrawerInnerButton').addEventListener('click', () => setDrawer(true));

        $('dryRunCheckbox').addEventListener('change', async ev => {
          const wantDryRun = ev.target.checked;
          if (!wantDryRun && !confirmLive()) {
            ev.target.checked = true;
            return;
          }
          await this.patchSettings({ dryRun: wantDryRun, ...(!wantDryRun ? { realSubmissionConfirmed: true } : {}) });
        });

        $('dryRunBadge').addEventListener('click', () => $('dryRunCheckbox').click());

        $('profileSelect').addEventListener('change', async ev => {
          const val = ev.target.value;
          try {
            const path = val === 'default' ? '/api/profiles/default/activate' : `/api/profiles/${encodeURIComponent(val)}/activate`;
            const next = await api(path, 'POST', {});
            this.selectedIds.clear();
            this.renderState(next);
            this.toast(val === 'default' ? '已切回默认工作区' : '已切换个人档案，各人任务与历史相互隔离');
          } catch (e) {
            this.renderProfileControls();
            this.toast(e.message, true);
          }
        });

        $('newProfileButton').addEventListener('click', () => this.openNewProfileModal());
        $('editAccountButton').addEventListener('click', () => this.openAccountModal());
        $('importProfileButton').addEventListener('click', () => { $('profileFileInput').value = ''; $('profileFileInput').click(); });
        $('profileFileInput').addEventListener('change', async ev => {
          const file = ev.target.files && ev.target.files[0];
          if (file) await this.handleProfileFile(file);
        });
        $('exportProfileButton').addEventListener('click', () => this.exportProfile());
        $('exportShareProfileButton').addEventListener('click', () => this.exportShareProfile());

        $('importCourseListButton').addEventListener('click', () => this.openCourseListModal());
        $('courseListFileInput').addEventListener('change', async ev => {
          const file = ev.target.files && ev.target.files[0];
          const profileId = this.state.activeProfileId;
          if (file) await this.readFileJson(file, obj => {
            if (profileId === this.state.activeProfileId) this.openCourseListModal(obj);
          });
        });

        $('batchDeleteButton').addEventListener('click', () => this.batchAction('delete'));
        $('batchPauseButton').addEventListener('click', () => this.batchAction('pause'));
        $('batchResumeButton').addEventListener('click', () => this.batchAction('resume'));

        $('selectAllCheckbox').addEventListener('change', ev => {
          const ids = this.visibleCourses().map(c => c.id);
          if (ev.target.checked) ids.forEach(id => this.selectedIds.add(id));
          else ids.forEach(id => this.selectedIds.delete(id));
          this.renderTaskTable();
        });
        $('collapseAllFallbacksButton')?.addEventListener('click', () => this.setAllFallbacksCollapsed(true));
        $('expandAllFallbacksButton')?.addEventListener('click', () => this.setAllFallbacksCollapsed(false));

        $('taskSearchInput').addEventListener('input', () => this.renderTaskTable());
        $('taskStatusFilter').addEventListener('change', () => this.renderTaskTable());
        $('completedSearchInput').addEventListener('input', () => this.renderCompletedTable());

        for (const button of [$('toggleTasksButton'), $('toggleHistoryButton')]) {
          button.addEventListener('click', () => {
            const collapsed = button.closest('.panel').classList.toggle('collapsed');
            button.setAttribute('aria-expanded', String(!collapsed));
          });
        }

        $('exportCompletedButton').addEventListener('click', () => {
          const items = this.filteredCompleted();
          downloadFn(`completed-history-${Date.now()}.json`, JSON.stringify(items, null, 2) + '\n');
          this.toast(`已导出 ${items.length} 条已完成记录（保存在本机）`);
        });
        $('clearCompletedButton').addEventListener('click', async () => {
          if (!confirmFn('确定清空当前工作区的已完成历史记录吗？（不影响活动任务和学校已选结果）')) return;
          try {
            const next = await api('/api/completed', 'DELETE');
            this.renderState(next);
            this.toast('已清空当前工作区的已完成历史');
          } catch (e) { this.toast(e.message, true); }
        });

        $('clearLogsButton').addEventListener('click', () => { this.logs = []; this.renderLogs(); });
        $('copyDiagnosticButton').addEventListener('click', async () => {
          const text = this.diagnosticText || '{}';
          try {
            if (win.navigator && win.navigator.clipboard) await win.navigator.clipboard.writeText(text);
            else downloadFn('diagnostic-sanitized.json', text);
            this.toast('脱敏诊断信息已复制');
          } catch (_) {
            downloadFn('diagnostic-sanitized.json', text);
            this.toast('已下载脱敏诊断文件');
          }
        });

        $('settingsButton').addEventListener('click', () => this.openSettingsModal());
        this.bindPreferences();
        $('openCreditsButton').addEventListener('click', () => this.openCreditModal());
        $('quickAddButton').addEventListener('click', () => this.openQuickAddModal());
        $('modalCloseButton').addEventListener('click', () => this.dismissModal());
        const wideCatalog = win.matchMedia('(min-width: 1450px)');
        const applyCatalogPosition = (value, manual = false) => {
          if (!manual && this._catalogPositionUserPicked) return;
          if (manual) this._catalogPositionUserPicked = true;
          this._catalogPositionMode = value;
          $('catalogPage').dataset.catalogPosition = value;
          const btn = $('catalogPositionToggle');
          if (btn) {
            btn.textContent = value === 'top' ? '移到左侧' : '移到上方';
            btn.title = value === 'top' ? '当前批次清单在上方，点击移到左侧（不折叠清单）' : '当前批次清单在左侧，点击移到上方（不折叠清单）';
          }
        };
        this._applyCatalogPosition = applyCatalogPosition;
        applyCatalogPosition(wideCatalog.matches ? 'left' : 'top');
        wideCatalog.addEventListener('change', ev => applyCatalogPosition(ev.matches ? 'left' : 'top'), { signal: lifecycle.signal });
        $('catalogMaximize').addEventListener('click', ev => {
          const workspace = $('catalogPage').querySelector('.catalog-workspace');
          ev.currentTarget.textContent = workspace.classList.toggle('maximized') ? '还原' : '最大化';
        });
        $('modalBackdrop').addEventListener('click', ev => {
          if (ev.target === $('modalBackdrop')) this.dismissModal();
        });

        $('courseRows').addEventListener('change', ev => {
          const cb = ev.target.closest('[data-select-id]');
          if (cb) {
            const id = cb.getAttribute('data-select-id');
            if (cb.checked) this.selectedIds.add(id); else this.selectedIds.delete(id);
            cb.closest('tr').classList.toggle('row-selected', cb.checked);
            this.updateSelectionUi();
          }
        });
        $('courseRows').addEventListener('click', async ev => {
          const btn = ev.target.closest('[data-action]');
          if (!btn) {
            if (ev.target.closest('button, input, select, label, a, [draggable="true"]') || !win.getSelection().isCollapsed) return;
            ev.target.closest('tr[data-row-id]')?.querySelector('[data-select-id]').click();
            return;
          }
          const id = btn.getAttribute('data-id');
          const action = btn.getAttribute('data-action');
          if (action === 'toggle-fallbacks') {
            const keepFocus = doc.activeElement === btn;
            this.toggleFallbackGroup(id);
            if (keepFocus) {
              const nextBtn = Array.from($('courseRows').querySelectorAll('[data-action="toggle-fallbacks"]')).find(b => b.getAttribute('data-id') === id);
              nextBtn?.focus();
            }
            return;
          }
          try {
            if (action === 'delete') {
              this.renderState(await api(`/api/courses/${encodeURIComponent(id)}`, 'DELETE'));
            } else if (action === 'pause' || action === 'resume') {
              this.renderState(await api(`/api/courses/${encodeURIComponent(id)}`, 'PATCH', { paused: action === 'pause' }));
            } else if (action === 'verify') {
              this.renderState(await api(`/api/courses/${encodeURIComponent(id)}/verify`, 'POST', {}));
              this.toast('已执行一次只读结果核验（未发送选课提交）');
            } else if (action === 'clear-pending') {
              if (!confirmFn('请确认你已到官网核对过该目标未选上。清除待核验标记后任务将恢复排队执行。是否继续？')) return;
              this.renderState(await api(`/api/courses/${encodeURIComponent(id)}/clear-pending`, 'POST', {}));
            } else if (action === 'fallback') {
              this.openFallbackModal(id);
            } else if (action === 'toggle-mode') {
              await this.toggleTaskMode(id);
            }
          } catch (e) { this.toast(e.message, true); }
        });
      },

      async patchSettings(extra) {
        const generation = profileGeneration;
        const s = (this.state && this.state.settings) || {};
        const body = {
          portal: s.portal || 'standard',
          snipMinSeconds: Number(s.snipMinSeconds) || 20,
          snipMaxSeconds: Number(s.snipMaxSeconds) || 30,
          autoConfirm: extra.autoConfirm !== undefined ? extra.autoConfirm : s.autoConfirm !== false,
          autoPickExperiment: s.autoPickExperiment === true,
          ...extra,
        };
        try {
          const next = await api('/api/settings', 'PATCH', body);
          if (generation !== profileGeneration) return null;
          this.renderState(next);
          this.toast(body.dryRun === false ? '已关闭演练（请谨慎启动）' : '设置已保存');
          return next;
        } catch (e) {
          if (generation !== profileGeneration) return null;
          if (this.state) this.renderState(this.state);
          this.toast(e.message, true);
          return null;
        }
      },

      async toggleTaskMode(id) {
        const course = ((this.state && Array.isArray(this.state.courses)) ? this.state.courses : []).find(item => item.id === id);
        if (!course) { this.toast('任务不存在或已被移除', true); return; }
        const nextMode = Rules.taskModeName(course.mode) === 'grab' ? 'snip' : 'grab';
        const body = { mode: nextMode };
        if (nextMode === 'grab') {
          if (!course.teachingClassId) { this.toast('请先选定具体教学班', true); return; }
          const now = Date.now();
          const startMs = [course.startAt, course.beginTime].map(parseSchoolTimeMs).find(ms => ms > now);
          body.startAt = new Date(startMs ?? now + 5 * 60_000).toISOString();
          if (!confirmFn(`将教学班 ${course.teachingClassId} 改为定时抢课？开抢时间为北京时间 ${formatDateTime(body.startAt)}。`)) return;
        }
        const next = await api(`/api/courses/${encodeURIComponent(id)}/mode`, 'PATCH', body);
        this.renderState(next);
        this.toast(nextMode === 'grab' ? '已切换为定时抢课，开抢时间为 ' + formatDateTime(body.startAt) : '已切换为蹲课');
      },

      renderState(next) {
        if (!next) return;
        if (this.state?.activeProfileId !== next.activeProfileId || this.state?.profile?.accountId !== next.profile?.accountId) {
          this.pastTermGrades = [];
          this.pastTermCourses = [];
        }
        if (this.state && this.state.activeProfileId !== next.activeProfileId) {
          profileGeneration++;
          this.timetable?.reset();
          $('presetsPage').replaceChildren();
          this.presetDrafts.clear();
          $('creditLimitHistory').open = false;
          $('creditLimitHistory').lastElementChild.textContent = '';
          this.closeModal();
          this.clearPlannerPreviews();
          this.selectedIds.clear();
          this.collapsedFallbackIds.clear();
          this.lastCourseListPayload = null;
          this.catalogCandidates = [];
          this.candidateChoices.clear();
          this.logs = [];
          this.renderLogs();
          $('taskSearchInput').value = '';
          $('completedSearchInput').value = '';
          $('taskStatusFilter').value = 'all';
          $('courseListFileInput').value = '';
          $('profileFileInput').value = '';
          this.localCatalogs = [];
          this.catalogsCache = null;
          this.loadedCatalogs.clear();
          this.selectedCatalogIds = null;
          this.catalogCheckedKeys.clear();
          this._catKnownRows.clear();
          this.catalogPresetId = null;
          this.liveCatalogContext = null;
          this.clearCatalogPage();
          this._catalogRuntimeSig = '';
          this.activePresetDraft = null;
          this.presetsCache = null;
        }
        const taskScroll = $('taskTableScroll').scrollTop;
        const histScroll = $('historyTableScroll').scrollTop;
        this.state = next;
        if (Array.isArray(next.presets)) this.presetsCache = next.presets;
        const runtime = next.runtime || {};
        const settings = next.settings || {};

        const runningModes = Array.isArray(runtime.runningModes) ? runtime.runningModes : (runtime.running ? ['snip', 'grab'] : []);
        const snipRunning = runtime.snipRunning ?? (runtime.modes?.snip?.running === true || runningModes.includes('snip'));
        const grabRunning = runtime.grabRunning ?? (runtime.modes?.grab?.running === true || runningModes.includes('grab'));
        const idleStatus = runtime.loginOnly ? (runtime.login === 'ok' ? '待命' : '等待登录') : '已停止';
        $('runtimeStatus').textContent = snipRunning && grabRunning ? '运行中（蹲课+抢课）' : (snipRunning ? '蹲课运行中' : (grabRunning ? '抢课运行中' : idleStatus));
        $('loginStatus').textContent = ({ ok: '正常', manual: '需人工', recovering: '恢复中', denied: '未授权', unknown: '未知' })[runtime.login] || runtime.login || '未知';
        $('runtimeStatus').parentElement.classList.toggle('status-ok', snipRunning || grabRunning);
        $('loginStatus').parentElement.classList.toggle('status-ok', runtime.login === 'ok');
        this._handleCatalogAutoRefresh(runtime);
        $('startButton').disabled = !!(runtime.running || runtime.loginOnly);
        $('stopButton').disabled = !runtime.running && !runtime.loginOnly && runtime.browser !== 'open';
        const setModeButtonDisabled = (id, disabled) => { const button = $(id); if (button) button.disabled = disabled; };
        setModeButtonDisabled('startSnipButton', snipRunning);
        setModeButtonDisabled('stopSnipButton', !snipRunning);
        setModeButtonDisabled('startGrabButton', grabRunning);
        setModeButtonDisabled('stopGrabButton', !grabRunning);

        const chip = $('termCreditChip');
        const reached = settings.creditTerm && settings.termCredits >= settings.termCreditLimit;
        chip.classList.toggle('hidden', !settings.creditTerm);
        chip.classList.toggle('reached', !!reached);
        chip.title = normalizeTerm(settings.creditTerm);
        chip.textContent = settings.creditTerm ? '学分 ' + settings.termCredits + ' / ' + settings.termCreditLimit + (reached ? ' · 已达限' : '') : '';
        const dry = settings.dryRun !== false;
        $('dryRunCheckbox').checked = dry;
        const dryBadge = $('dryRunBadge');
        dryBadge.setAttribute('aria-pressed', String(dry));
        dryBadge.textContent = dry ? '默认演练 · 0 提交' : '非演练模式';
        dryBadge.className = dry ? 'chip dry-chip' : 'chip dry-chip live-mode';
        dryBadge.title = dry ? '点击关闭演练，启动后会真实提交选课' : '点击开启演练，只查询和核对';

        this.renderProfileControls();
        this.renderWorkspace();
        this.renderDiagnostic(runtime, next.courses || []);
        this.renderTaskTable();
        this.renderCompletedTable();
        this.renderAppointmentBadge();

        $('taskTableScroll').scrollTop = taskScroll;
        $('historyTableScroll').scrollTop = histScroll;
      },

      renderProfileControls() {
        const st = this.state || {};
        const profiles = Array.isArray(st.profiles) ? st.profiles : [];
        const activeId = st.activeProfileId || 'default';
        const select = $('profileSelect');
        const prevFocus = doc.activeElement === select;
        const opts = [];
        if (!st.hideDefaultWorkspace) opts.push(option('default', '默认工作区（未绑定个人档案）', activeId === 'default'));
        else if (activeId === 'default') {
          const placeholder = option('default', '请选择个人档案', true);
          placeholder.disabled = true;
          placeholder.hidden = true;
          opts.push(placeholder);
        }
        for (const p of profiles) {
          opts.push(option(p.profileId, `${p.displayName}（${p.maskedAccountId || Rules.maskAccountId(p.accountId)}）`, p.profileId === activeId));
        }
        select.replaceChildren(...opts);
        if (!prevFocus) select.value = activeId;

        const profile = st.profile;
        $('profileLabel').textContent = profile
          ? `当前档案：${profile.displayName}（${profile.maskedAccountId || Rules.maskAccountId(profile.accountId)}）`
          : '未启用个人档案（默认工作区）';
        $('exportProfileButton').disabled = !profile && activeId === 'default';
        $('exportShareProfileButton').disabled = !profile || activeId === 'default';
        $('editAccountButton').disabled = !profile || activeId === 'default';
      },

      taskNeedsVerification(c) {
        return !!(c.pendingVerification || c.status === 'pending-verification' || c.needsVerification ||
          (c.verifyBeforeRetry && !this.state.runtime?.running));
      },

      visibleCourses() {
        const courses = (this.state && Array.isArray(this.state.courses)) ? this.state.courses : [];
        const q = String(($('taskSearchInput') || {}).value || '').trim().toLowerCase();
        const filter = ($('taskStatusFilter') || {}).value || 'all';
        const filtered = orderedCourses(courses).filter(c => {
          const pending = this.taskNeedsVerification(c);
          if (filter === 'pending' && !pending) return false;
          if (filter === 'running' && (pending || ['manual', 'paused', 'permanent-failed', 'max-attempts', 'deadline'].includes(c.status))) return false;
          if (filter === 'full' && !['full', 'not-found'].includes(c.status)) return false;
          if (filter === 'stopped' && !['manual', 'paused', 'permanent-failed', 'max-attempts', 'deadline'].includes(c.status)) return false;
          if (q) {
            const hay = `${c.courseNumber || ''} ${c.teachingClassId || ''} ${c.testTeachingClassId || ''} ${c.courseName || ''} ${c.teacher || ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
        if (!this.collapsedFallbackIds.size) return filtered;
        const passed = new Set(filtered.map(c => c.id));
        return filtered.filter(c => !this.collapsedFallbackIds.has(c.fallbackFor) || !passed.has(c.fallbackFor));
      },

      toggleFallbackGroup(id) {
        if (this.collapsedFallbackIds.has(id)) {
          this.collapsedFallbackIds.delete(id);
        } else {
          this.collapsedFallbackIds.add(id);
        }
        this.renderTaskTable();
      },

      setAllFallbacksCollapsed(collapsed) {
        this.collapsedFallbackIds.clear();
        if (collapsed) {
          for (const task of this.state?.courses || []) {
            if (task.fallbackIds?.length) this.collapsedFallbackIds.add(task.id);
          }
        }
        this.renderTaskTable();
      },

      renderTaskTable() {
        const all = (this.state && Array.isArray(this.state.courses)) ? this.state.courses : [];
        const byId = new Map(all.map(course => [course.id, course]));
        for (const id of this.collapsedFallbackIds) {
          if (!byId.get(id)?.fallbackIds?.some(fid => byId.has(fid))) this.collapsedFallbackIds.delete(id);
        }
        const visible = this.visibleCourses();
        const visibleIds = new Set(visible.map(c => c.id));
        for (const id of this.selectedIds) {
          const task = byId.get(id);
          if (!task || (this.collapsedFallbackIds.has(task.fallbackFor) && !visibleIds.has(id))) this.selectedIds.delete(id);
        }
        const tbody = $('courseRows');
        const rows = visible.map((c, rowIndex) => {
          const pending = this.taskNeedsVerification(c);
          const childFallbacks = (c.fallbackIds || []).map(fid => byId.get(fid)).filter(Boolean);
          const hasFallbacks = childFallbacks.length > 0;
          const grouped = !!(c.fallbackFor || hasFallbacks);
          const isCollapsed = this.collapsedFallbackIds.has(c.id);
          const status = pending && (c.status === 'paused' || c.status === 'queued') ? 'pending-verification' : c.status;
          const label = pending && status !== 'pending-verification' ? '待核验' : (STATUS_LABELS[status] || status);
          const pillClass = pending ? 'pending-verification' : (['dry-run-ok', 'available'].includes(status) ? 'ok' : (['full', 'error', 'permanent-failed', 'max-attempts', 'deadline'].includes(status) ? 'bad' : (['retry-wait', 'preheated', 'manual', 'checking'].includes(status) ? 'warn' : '')));
          const tr = el('tr', {
            className: this.selectedIds.has(c.id) ? 'row-selected' : '',
            attrs: { 'data-row-id': c.id },
          });
          if (c.fallbackFor) {
            tr.classList.add('fallback-row');
            tr.setAttribute('data-fallback-for', c.fallbackFor);
          }

          const checkTd = el('td');
          checkTd.appendChild(el('input', { type: 'checkbox', checked: this.selectedIds.has(c.id), attrs: { 'data-select-id': c.id, 'aria-label': `选择 ${c.courseNumber}` } }));
          tr.appendChild(checkTd);

          const orderTd = el('td', { className: 'order-cell' });
          const stepFlags = this.taskOrderStepFlags(c.id);
          const orderValue = Number.isInteger(c.order) && c.order > 0 ? c.order : (rowIndex + 1);
          const orderInput = el('input', {
            type: 'number', className: 'order-input', value: String(orderValue),
            attrs: { 'data-order-input': c.id, min: '1', max: '100000', step: '1', 'aria-label': `${c.courseNumber || c.teachingClassId} 顺序号`, title: '顺序号 1–100000，回车或失焦保存' },
          });
          orderInput.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); orderInput.blur(); } });
          orderInput.addEventListener('change', () => { this.saveSingleTaskOrder(c.id, orderInput.value).catch(e => this.toast(e.message || '保存序号失败', true)); });
          const dragHandle = el('span', {
            className: 'drag-handle task-drag-handle', text: '⋮⋮',
            attrs: { draggable: 'true', 'data-order-drag': c.id, title: '按住拖拽调整顺序（首选带动备选整组移动）' },
          });
          dragHandle.addEventListener('dragstart', ev => {
            this._draggedTaskId = c.id;
            if (ev.dataTransfer) { ev.dataTransfer.effectAllowed = 'move'; try { ev.dataTransfer.setData('text/plain', c.id); } catch (_) {} }
          });
          dragHandle.addEventListener('dragend', () => { this._draggedTaskId = null; tbody.querySelectorAll('.drag-over').forEach(n => n.classList.remove('drag-over')); });
          const upBtn = el('button', { className: 'btn tiny order-step-btn', type: 'button', text: '↑', disabled: stepFlags.up, attrs: { 'data-order-up': c.id, 'aria-label': `上移 ${c.courseNumber || c.teachingClassId}`, title: '上移（首选带动备选整组移动）' } });
          const downBtn = el('button', { className: 'btn tiny order-step-btn', type: 'button', text: '↓', disabled: stepFlags.down, attrs: { 'data-order-down': c.id, 'aria-label': `下移 ${c.courseNumber || c.teachingClassId}`, title: '下移（首选带动备选整组移动）' } });
          upBtn.addEventListener('click', () => { this.moveTaskOrderStep(c.id, -1).catch(e => this.toast(e.message || '调整顺序失败', true)); });
          downBtn.addEventListener('click', () => { this.moveTaskOrderStep(c.id, 1).catch(e => this.toast(e.message || '调整顺序失败', true)); });
          orderTd.appendChild(
            el('div', { className: 'order-cell-box' }, [dragHandle, orderInput, el('div', { className: 'order-step-pair' }, [upBtn, downBtn])]),
          );
          tr.appendChild(orderTd);
          tr.addEventListener('dragover', ev => {
            if (!this._draggedTaskId || this._draggedTaskId === c.id) return;
            ev.preventDefault();
            tr.classList.add('drag-over');
          });
          tr.addEventListener('dragleave', () => tr.classList.remove('drag-over'));
          tr.addEventListener('drop', ev => {
            ev.preventDefault();
            const from = this._draggedTaskId || (ev.dataTransfer ? ev.dataTransfer.getData('text/plain') : '');
            this._draggedTaskId = null;
            tr.classList.remove('drag-over');
            if (from && from !== c.id) this.dropReorderTasks(from, c.id).catch(e => this.toast(e.message || '拖拽排序失败', true));
          });

          const courseTd = el('td');
          if (hasFallbacks) {
            courseTd.appendChild(el('div', {}, [el('button', {
              className: 'fallback-group-toggle',
              type: 'button',
              text: `${isCollapsed ? '▸' : '▾'} 备选 ${childFallbacks.length}`,
              title: isCollapsed ? '展开该首选的备选任务' : '折叠该首选的备选任务',
              attrs: {
                'data-action': 'toggle-fallbacks',
                'data-id': c.id,
                'aria-expanded': String(!isCollapsed),
                'aria-label': `${isCollapsed ? '展开' : '收起'} ${c.courseNumber || c.teachingClassId} 的 ${childFallbacks.length} 个备选`,
              },
            })]));
          }
          if (c.fallbackFor) {
            courseTd.appendChild(el('span', { className: 'fallback-branch', text: '└─', attrs: { 'aria-hidden': 'true' } }));
            courseTd.appendChild(el('span', { className: 'fallback-rank', text: '顺位 ' + (c.fallbackRank || '') }));
          } else if (grouped) {
            courseTd.appendChild(el('span', { className: 'cell-sub', text: '首选' }));
          }
          courseTd.appendChild(el('span', { className: 'cell-main', text: c.courseName || '—', title: c.courseName }));
          const catIssue = this._catalogIssues instanceof Map ? this._catalogIssues.get(c.id) : null;
          if (catIssue) {
            if (catIssue.mismatches && catIssue.mismatches.length) {
              const diffText = catIssue.mismatches.map(m => (m.field === 'courseNumber' ? '课程号' : '课程名') + ` ${m.task}→${m.catalog}`).join('；');
              courseTd.appendChild(el('span', { className: 'catalog-issue-tag mismatch', text: '目录差异', attrs: { title: '与最新目录不一致：' + diffText } }));
            } else if (catIssue.missingInCatalog) {
              courseTd.appendChild(el('span', { className: 'catalog-issue-tag missing', text: '目录未匹配', attrs: { title: '该班未在本机已保存的目录快照中匹配到（若未导入对应批次快照可忽略）' } }));
            }
          }

          const classTd = el('td');
          classTd.appendChild(el('span', { className: 'cell-main', text: c.teachingClassId || '未指定班号' }));
          if (c.testTeachingClassId) classTd.appendChild(el('span', { className: 'cell-sub', text: '实验班：' + c.testTeachingClassId }));

          const modeTd = el('td');
          const modeName = c.replacement ? '替换 · 第' + c.replacement.rank + '顺位' : c.mode === 'grab' ? '定时抢课' : '蹲课';
          modeTd.appendChild(el('span', { className: 'cell-main', text: modeName + (c.dryRun || c.confirmed === false ? ' · 仅演练' : '') }));
          const term = normalizeTerm(c.term);
          const batch = batchLabel(c.batchName, c.batchCode);
          const batchTd = el('td', { className: 'task-batch', text: term || batch, title: [term, batch, c.batchCode].filter(Boolean).join(' · ') });
          if (term && (c.batchCode || c.batchName) && batch !== term) batchTd.appendChild(el('span', { className: 'cell-sub', text: batch }));
          if (c.startAt) batchTd.appendChild(el('span', { className: 'cell-sub', text: formatDateTime(c.startAt) }));
          modeTd.appendChild(el('button', {
            className: 'btn tiny', type: 'button', text: c.mode === 'grab' ? '改为蹲课' : '改为抢课',
            disabled: grouped || !!c.replacement || c.verifyBeforeRetry || c.submissionInFlight || ['checking', 'verifying'].includes(c.status),
            title: '切换到定时抢课前确认开抢时间',
            attrs: { 'data-action': 'toggle-mode', 'data-id': c.id },
          }));

          const stTd = el('td');
          stTd.appendChild(el('span', { className: 'pill ' + pillClass, text: label }));
          const attemptsTd = el('td', { text: Number(c.attempts) || 0 });

          const resTd = el('td', { className: 'task-result' });
          const msg = (c.lastResult && c.lastResult.message) || c.lastError || (pending ? '待核验：只查结果不重发' : '等待首次检查');
          resTd.appendChild(el('span', { className: 'cell-main', text: msg }));
          const timing = c.lastResult && c.lastResult.timing;
          const durParts = [];
          if (timing && timing.submitMs != null) durParts.push(`提交/响应 ${timing.submitMs}ms`);
          if (timing && (timing.preheatSearchMs != null || timing.searchMs != null)) durParts.push(`搜索 ${timing.preheatSearchMs ?? timing.searchMs}ms`);
          resTd.appendChild(el('span', { className: 'cell-sub', text: (timing && durParts.length ? durParts.join(' · ') : (c.lastResult && c.lastResult.checkedAt ? `检查于 ${formatTime(c.lastResult.checkedAt)}` : '')) }));
          resTd.title = [msg, ...durParts].join(' · ');

          const nextTd = el('td', { className: 'countdown-cell' });
          nextTd.textContent = this.nextCheckText(c);

          const actTd = el('td');
          const actions = el('div', { className: 'row-actions' });
          if (pending) {
            actions.appendChild(el('button', { className: 'btn tiny', type: 'button', text: '核验', title: '只读查询学校选课结果，不重新提交', attrs: { 'data-action': 'verify', 'data-id': c.id } }));
            actions.appendChild(el('button', { className: 'btn tiny warning', type: 'button', text: '清标记', title: '人工到官网确认未选上后清除待核验标记', attrs: { 'data-action': 'clear-pending', 'data-id': c.id } }));
          } else {
            const isPaused = c.status === 'paused' || c.status === 'manual';
            actions.appendChild(el('button', { className: isPaused ? 'btn tiny success' : 'btn tiny warning', type: 'button', text: isPaused ? '恢复' : '停用', title: isPaused ? '恢复此任务的排队和检查' : '暂停此任务，保留设置', attrs: { 'data-action': isPaused ? 'resume' : 'pause', 'data-id': c.id } }));
          }
          if (c.mode === 'grab' && !c.fallbackFor) {
            actions.appendChild(el('button', { className: 'btn tiny', type: 'button', text: '备选', title: '设置首选满员后依次尝试的备选班级', disabled: this.state.runtime?.running || pending, attrs: { 'data-action': 'fallback', 'data-id': c.id } }));
          }
          actions.appendChild(el('button', { className: 'btn tiny danger-soft', type: 'button', text: '删除', disabled: grouped, title: grouped ? '请先解除备选分组' : '仅从本地任务表删除', attrs: { 'data-action': 'delete', 'data-id': c.id } }));
          actTd.appendChild(actions);
          tr.append(actTd, courseTd, ...courseDetailCells(c), modeTd, batchTd, stTd, attemptsTd, resTd, nextTd,
            el('td', { className: 'task-course-number', text: c.courseNumber || '—', title: c.courseNumber }), classTd);
          return tr;
        });
        tbody.replaceChildren(...rows);
        $('emptyState').classList.toggle('hidden', all.length > 0);
        $('activeCountBadge').textContent = `${visible.length}/${all.length}`;
        this.updateSelectionUi();
        this.paintCatalogAlert();
        this.scheduleCatalogCheckRefresh();
      },

      updateSelectionUi() {
        const n = this.selectedIds.size;
        $('selectedCountLabel').textContent = String(n);
        $('batchDeleteButton').disabled = n === 0;
        $('batchPauseButton').disabled = n === 0;
        $('batchResumeButton').disabled = n === 0;
        $('selectedToPresetButton').disabled = n === 0;
        $('snipPreviewButton').disabled = n === 0;
        const hasGroups = this.state?.courses?.some(c => c.fallbackIds?.length);
        $('expandAllFallbacksButton').disabled = !hasGroups;
        $('collapseAllFallbacksButton').disabled = !hasGroups;
        const vis = this.visibleCourses();
        const checkedCount = vis.filter(c => this.selectedIds.has(c.id)).length;
        const allBox = $('selectAllCheckbox');
        allBox.checked = vis.length > 0 && checkedCount === vis.length;
        allBox.indeterminate = checkedCount > 0 && checkedCount < vis.length;
      },

      taskOrderBlocks() {
        const flat = orderedCourses(this.state?.courses || []);
        const blocks = [];
        for (const t of flat) {
          const key = t.fallbackFor || t.id;
          const last = blocks[blocks.length - 1];
          if (last && last.key === key) last.ids.push(t.id);
          else blocks.push({ key, ids: [t.id] });
        }
        return blocks;
      },

      taskVisibleBlockMap() {
        const fullBlocks = this.taskOrderBlocks();
        const idToBlockIdx = new Map();
        fullBlocks.forEach((b, idx) => b.ids.forEach(id => idToBlockIdx.set(id, idx)));
        const visSlots = [];
        for (const t of this.visibleCourses()) {
          const bi = idToBlockIdx.get(t.id);
          if (bi !== undefined && !visSlots.includes(bi)) visSlots.push(bi);
        }
        return { fullBlocks, visSlots };
      },

      taskOrderStepFlags(taskId) {
        const { fullBlocks, visSlots } = this.taskVisibleBlockMap();
        const bi = fullBlocks.findIndex(b => b.ids.includes(taskId));
        if (bi < 0) return { up: true, down: true };
        const ii = fullBlocks[bi].ids.indexOf(taskId);
        if (ii === 0) {
          const vp = visSlots.indexOf(bi);
          if (vp < 0) return { up: bi === 0, down: bi === fullBlocks.length - 1 };
          return { up: vp === 0, down: vp === visSlots.length - 1 };
        }
        return { up: ii <= 1, down: ii >= fullBlocks[bi].ids.length - 1 };
      },

      async reorderTasksToIds(ids) {
        const all = this.state?.courses || [];
        const profileId = this.state?.activeProfileId || null;
        if (ids.length !== all.length || new Set(ids).size !== ids.length || ids.some(id => !all.some(t => t.id === id))) {
          throw new Error('任务列表已变化，请刷新后重试排序');
        }
        if (!ids.length) return;
        const next = await api('/api/courses/reorder', 'POST', { profileId, ids });
        this.renderState(next);
        this.toast('已更新任务顺序');
      },

      async moveTaskOrderStep(taskId, delta) {
        const { fullBlocks, visSlots } = this.taskVisibleBlockMap();
        const blocks = fullBlocks.map(b => b.ids.slice());
        const bi = blocks.findIndex(ids => ids.includes(taskId));
        if (bi < 0 || !delta) return;
        const ii = blocks[bi].indexOf(taskId);
        if (ii === 0) {
          const vp = visSlots.indexOf(bi);
          if (vp < 0) return;
          const targetVp = vp + delta;
          if (targetVp < 0 || targetVp >= visSlots.length) return;
          const slotA = visSlots[vp], slotB = visSlots[targetVp];
          const tmp = blocks[slotA];
          blocks[slotA] = blocks[slotB];
          blocks[slotB] = tmp;
        } else {
          const nextIdx = ii + delta;
          if (nextIdx < 1 || nextIdx >= blocks[bi].length) return;
          const item = blocks[bi].splice(ii, 1)[0];
          blocks[bi].splice(nextIdx, 0, item);
        }
        await this.reorderTasksToIds(blocks.flat());
      },

      async dropReorderTasks(draggedId, targetId) {
        if (!draggedId || draggedId === targetId) return;
        const all = this.state?.courses || [];
        const dt = all.find(t => t.id === draggedId);
        const tt = all.find(t => t.id === targetId);
        if (!dt || !tt) return;
        const isFallback = t => !!t.fallbackFor;
        if (isFallback(dt) !== isFallback(tt) || (isFallback(dt) && dt.fallbackFor !== tt.fallbackFor)) {
          this.toast('首选请拖至其它首选位置，备选只能在同组内调整顺序', true);
          return;
        }
        if (isFallback(dt)) {
          const blocks = this.taskOrderBlocks().map(b => b.ids.slice());
          const block = blocks.find(ids => ids.includes(draggedId));
          if (!block) return;
          const from = block.indexOf(draggedId);
          const to = block.indexOf(targetId);
          block.splice(to, 0, block.splice(from, 1)[0]);
          await this.reorderTasksToIds(blocks.flat());
          return;
        }
        const { fullBlocks, visSlots } = this.taskVisibleBlockMap();
        const fromB = fullBlocks.findIndex(b => b.ids.includes(draggedId));
        const toB = fullBlocks.findIndex(b => b.ids.includes(targetId));
        const fromV = visSlots.indexOf(fromB), toV = visSlots.indexOf(toB);
        if (fromV < 0 || toV < 0 || fromV === toV) return;
        const visBlocks = visSlots.map(i => fullBlocks[i].ids.slice());
        visBlocks.splice(toV, 0, visBlocks.splice(fromV, 1)[0]);
        const nextBlocks = fullBlocks.map(b => b.ids.slice());
        visSlots.forEach((slotIdx, i) => { nextBlocks[slotIdx] = visBlocks[i]; });
        await this.reorderTasksToIds(nextBlocks.flat());
      },

      async saveSingleTaskOrder(taskId, value) {
        const n = Number(String(value || '').trim());
        const task = (this.state?.courses || []).find(t => t.id === taskId);
        if (!task) return;
        if (!Number.isInteger(n) || n < 1 || n > 100000) {
          this.toast('顺序号必须是 1–100000 的整数', true);
          this.renderTaskTable();
          return;
        }
        if (task.order === n) return;
        const profileId = this.state?.activeProfileId || null;
        const next = await api('/api/courses/' + encodeURIComponent(taskId), 'PATCH', { profileId, order: n });
        this.renderState(next);
        this.toast('已保存任务顺序号');
      },

      scheduleCatalogCheckRefresh() {
        try {
          if (!$('taskCatalogAlert') || this._catalogCheckTimer || this._catalogCheckInflight) return;
          const delay = Math.max(80, 5000 - (Date.now() - (this._catalogCheckAt || 0)));
          this._catalogCheckTimer = setTimeout(() => {
            this._catalogCheckTimer = null;
            if (!lifecycle.signal.aborted) this.refreshCatalogCheck(false).catch(() => {});
          }, delay);
        } catch (_) {}
      },

      async refreshCatalogCheck(force = false) {
        const profileId = this.state?.activeProfileId || null;
        if (!profileId) {
          this._catalogIssues = new Map();
          this._catalogCheckCounts = { staleCount: 0, missingCount: 0 };
          this._catalogCheckKnown = false;
          this.paintCatalogAlert();
          return;
        }
        if (this._catalogCheckInflight) return;
        this._catalogCheckInflight = true;
        try {
          const res = await api('/api/courses/catalog-check');
          if (this.state?.activeProfileId !== profileId) return;
          this._catalogIssues = new Map((Array.isArray(res.items) ? res.items : []).map(item => [item.id, item]));
          this._catalogCheckCounts = { staleCount: Number(res.staleCount) || 0, missingCount: Number(res.missingCount) || 0 };
          this._catalogCheckKnown = true;
          this._catalogCheckAt = Date.now();
          this.renderTaskTable();
        } catch (_) {
          this._catalogCheckAt = Date.now();
        } finally {
          this._catalogCheckInflight = false;
        }
      },

      paintCatalogAlert() {
        let box = null;
        try { box = $('taskCatalogAlert'); } catch (_) { return; }
        if (!box) return;
        const counts = this._catalogCheckCounts || { staleCount: 0, missingCount: 0 };
        if (!this._catalogCheckKnown || (counts.staleCount <= 0 && counts.missingCount <= 0)) {
          box.hidden = true;
          box.replaceChildren();
          return;
        }
        box.hidden = false;
        const parts = [];
        if (counts.staleCount > 0) parts.push(`${counts.staleCount} 项课程号/课名与最新目录不一致`);
        if (counts.missingCount > 0) parts.push(`${counts.missingCount} 项未在本机目录快照中匹配到`);
        const banner = el('div', { className: 'banner-note warn' }, [
          el('div', { text: '目录核对：' + parts.join('，') + '。不一致项提交时可能搜不到班（依据本机已保存的目录快照；未导入对应批次快照时未匹配提示可忽略）。' }),
        ]);
        const details = [];
        for (const item of (this._catalogIssues instanceof Map ? this._catalogIssues.values() : [])) {
          if (item.mismatches && item.mismatches.length) {
            const d = item.mismatches.map(m => (m.field === 'courseNumber' ? '课号 ' : '课名 ') + `${m.task}→${m.catalog}`).join('，');
            details.push(`${item.courseName || item.teachingClassId}：${d}`);
          }
          if (details.length >= 5) break;
        }
        for (const line of details) banner.appendChild(el('div', { className: 'cell-sub', text: line }));
        const btn = el('button', { className: 'btn tiny', type: 'button', text: '重新核对', attrs: { id: 'recheckCatalogIssuesButton' } });
        btn.addEventListener('click', () => { this.refreshCatalogCheck(true).catch(e => this.toast(e.message || '目录核对失败', true)); });
        banner.appendChild(el('div', { className: 'btn-bar' }, [btn]));
        box.replaceChildren(banner);
      },

      nextCheckText(c) {
        if (c.status === 'paused') return '已暂停';
        if (c.capacityRejected) return '已满员';
        if (c.fallbackConflict) return '冲突跳过';
        if (c.status === 'manual') return '待核对';
        if (!c.nextCheckAt) return '即将';
        const ms = Number(c.nextCheckAt) - Date.now();
        if (ms <= 0) return c.status === 'pending-verification' ? '待查结果' : '即将';
        const s = Math.ceil(ms / 1000);
        return s >= 3600 ? `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m` : (s >= 60 ? `${Math.floor(s / 60)}m${s % 60}s` : `${s}s`);
      },

      refreshCountdowns() {
        if (!this.state) return;
        this.renderAppointmentBadge();
        const apptCd = $('apptCountdownText');
        if (apptCd) apptCd.textContent = this.appointmentCountdownText();
        if ($('tasksPage').hidden) return;
        const cells = $('courseRows').querySelectorAll('tr[data-row-id]');
        if (doc.activeElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(doc.activeElement.tagName) && doc.activeElement.closest('.toolbar, .panel-head, .modal-backdrop')) return;
        const rowById = new Map(Array.from(cells).map(row => [row.getAttribute('data-row-id'), row]));
        for (const c of this.visibleCourses()) {
          const td = rowById.get(c.id)?.querySelector('.countdown-cell');
          if (td) td.textContent = this.nextCheckText(c);
        }
      },

      filteredCompleted() {
        const all = (this.state && Array.isArray(this.state.completed)) ? this.state.completed : [];
        const q = String(($('completedSearchInput') || {}).value || '').trim().toLowerCase();
        if (!q) return all;
        return all.filter(item => {
          const r = item.result || {};
          return `${item.courseNumber || ''} ${item.teachingClassId || ''} ${r.courseName || item.courseName || ''} ${r.teacher || item.teacher || ''} ${r.teachingPlace || item.teachingPlace || item.place || ''}`.toLowerCase().includes(q);
        });
      },

      renderCompletedTable() {
        const all = (this.state && Array.isArray(this.state.completed)) ? this.state.completed : [];
        const list = this.filteredCompleted();
        const tbody = $('completedRows');
        tbody.replaceChildren(...list.map(item => {
          const r = item.result || {};
          const tr = el('tr');
          tr.appendChild(el('td', { text: item.courseNumber || '—' }));
          const tc = el('td');
          tc.appendChild(el('span', { className: 'cell-main', text: r.teachingClassId || item.teachingClassId || '—' }));
          tc.appendChild(el('span', { className: 'cell-sub', text: r.testTeachingClassId ? `实验 ${r.testTeachingClassId}` : (item.testTeachingClassId ? `实验 ${item.testTeachingClassId}` : '') }));
          tr.appendChild(tc);
          const courseInfoTd = el('td');
          courseInfoTd.appendChild(el('span', { className: 'cell-main', text: r.courseName || item.courseName || '—' }));
          tr.append(courseInfoTd, ...courseDetailCells(item));
          tr.appendChild(el('td', {}, [el('span', { className: 'pill ok', text: r.alreadySelected ? '已在已选' : '核验成功' })]));
          tr.appendChild(el('td', { text: formatDateTime(item.selectedAt || item.completedAt || item.createdAt) }));
          return tr;
        }));
        $('completedCountBadge').textContent = String(all.length);
      },

      renderDiagnostic(runtime, courses) {
        const d = runtime.diagnostic || { level: 'info', source: '本机程序', title: '等待登录', detail: '', action: '点击右上角“登录”，在浏览器中完成学校统一认证。' };
        $('diagnosticPanel').setAttribute('data-level', d.level || 'info');
        $('diagnosticSource').textContent = d.source || '运行诊断';
        $('diagnosticTitle').textContent = d.title || runtime.message || '状态未知';
        $('diagnosticDetail').textContent = d.detail || runtime.message || '';
        $('diagnosticAction').textContent = d.action || '';
        this.diagnosticText = JSON.stringify({
          runtime: {
            running: runtime.running, browser: runtime.browser, browserName: runtime.browserName,
            login: runtime.login, page: runtime.page, lastCheckAt: runtime.lastCheckAt, message: runtime.message,
          },
          diagnostic: d,
          courses: courses.map(c => ({ courseNumber: c.courseNumber, teachingClassId: c.teachingClassId, testTeachingClassId: c.testTeachingClassId || '', mode: c.mode, status: c.status, attempts: c.attempts || 0, pendingVerification: c.pendingVerification || null })),
        }, null, 2);
        const setCell = (id, level, text) => {
          const cell = $(id);
          cell.className = 'health-cell' + (level ? ' ' + level : '');
          cell.querySelector('b').textContent = text;
        };
        const opening = runtime.running || runtime.loginOnly;
        setCell('healthBrowser', runtime.browser === 'open' ? 'ok' : (opening ? 'warn' : ''), runtime.browser === 'open' ? '已连接' : (opening ? '启动中' : '关闭'));
        setCell('healthLogin', runtime.login === 'ok' ? 'ok' : (runtime.login === 'denied' ? 'error' : (['manual', 'recovering'].includes(runtime.login) ? 'warn' : '')), ({ ok: '有效', manual: '需人工', recovering: '恢复中', denied: '未授权' })[runtime.login] || '未知');
        setCell('healthPage', ['all-courses', 'selection'].includes(runtime.page) ? 'ok' : (runtime.login === 'ok' ? 'warn' : ''), ['all-courses', 'selection'].includes(runtime.page) ? '已就绪' : '未进入');
        const firstDiag = courses.find(c => c.lastResult && c.lastResult.diagnostic);
        setCell('healthCourse', firstDiag ? (firstDiag.lastResult.diagnostic.level || '') : '', firstDiag ? firstDiag.lastResult.diagnostic.title : '未检查');
      },

      pushLog(entry) {
        if (entry.data?.identityWarning) this.toast(entry.message);
        this.logs.unshift(entry);
        if (this.logs.length > 100) this.logs.length = 100;
        this.renderLogs();
      },

      renderLogs() {
        const box = $('logs');
        box.replaceChildren(...this.logs.slice(0, 60).map(entry =>
          el('div', { className: `log-line ${entry.level || ''}` }, [
            el('small', { text: formatTime(entry.at) }),
            el('span', { text: entry.message || '' }),
          ])));
      },

      // ---------- 模态框基础 ----------
      openModal(title, bodyNodes, footNodes, onDismiss = null) {
        returnToModal = onDismiss;
        $('modalTitle').textContent = title;
        $('modalBody').replaceChildren(...bodyNodes);
        $('modalFoot').replaceChildren(...(footNodes || []));
        $('modalBackdrop').classList.remove('hidden');
      },

      dismissModal() {
        const back = returnToModal;
        this.closeModal();
        if (back) back();
      },

      closeModal() {
        returnToModal = null;
        $('modalBackdrop').classList.add('hidden');
        $('modalBody').replaceChildren();
        $('modalFoot').replaceChildren();
      },

      async readFileJson(file, cb) {
        try {
          const text = await file.text();
          cb(JSON.parse(text));
        } catch (e) {
          this.toast(`文件读取失败：${e.message}`, true);
        }
      },

      // ---------- 个人档案 ----------
      openAccountModal() {
        const profile = this.state?.profile;
        const activeId = this.state?.activeProfileId || null;
        if (!profile || !activeId || activeId === 'default' || profile.profileId === 'default') {
          this.toast('默认工作区未绑定个人档案，请先新建或导入个人档案后再修改学号', true);
          return;
        }
        const targetProfileId = profile.profileId;
        const previousAccountId = String(profile.accountId || '');
        const nameInput = el('input', { id: 'editProfileName', value: String(profile.displayName || ''), attrs: { required: '', maxlength: '60', 'aria-label': '显示名称（昵称）' } });
        const schoolInput = el('input', { id: 'editProfileSchool', value: String(profile.school || 'JNU'), attrs: { required: '', maxlength: '40', 'aria-label': '学校' } });
        const input = el('input', {
          id: 'editAccountId', value: previousAccountId,
          attrs: { required: '', inputmode: 'numeric', pattern: '[0-9]{1,20}', maxlength: '20', autocomplete: 'off', 'aria-label': '修改本人学号' },
        });
        const cancel = el('button', { type: 'button', className: 'btn', text: '取消', attrs: { id: 'cancelAccountEditButton' } });
        const save = el('button', { type: 'button', className: 'btn primary', text: '保存档案信息', attrs: { id: 'saveAccountEditButton' } });
        const stillOnTarget = () => save.isConnected && this.state?.activeProfileId === targetProfileId && this.state?.profile?.profileId === targetProfileId;
        cancel.addEventListener('click', () => this.closeModal());
        save.addEventListener('click', async () => {
          const displayName = nameInput.value.trim();
          const school = schoolInput.value.trim();
          const accountId = input.value.trim();
          if (!displayName) { this.toast('显示名称（昵称）不能为空', true); nameInput.focus(); return; }
          if (!school) { this.toast('学校 不能为空', true); schoolInput.focus(); return; }
          if (!/^[0-9]{1,20}$/.test(accountId)) {
            this.toast('学号必须是 1–20 位纯数字，请填写本人学号', true);
            input.focus();
            return;
          }
          if (save.disabled) return;
          save.disabled = true;
          try {
            const next = await api('/api/profiles/' + encodeURIComponent(targetProfileId) + '/info', 'PATCH', {
              displayName, school, accountId,
              previousDisplayName: String(profile.displayName ?? ''),
              previousSchool: String(profile.school ?? ''),
              previousAccountId,
            });
            if (!stillOnTarget() || next.activeProfileId !== targetProfileId) return;
            this.renderState(next);
            this.closeModal();
            this.toast('已保存当前档案学号与档案信息');
          } catch (error) {
            if (stillOnTarget()) this.toast(error.message || '修改档案信息失败', true);
          } finally {
            if (save.isConnected) save.disabled = false;
          }
        });
        input.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); save.click(); } });
        this.openModal('编辑档案信息', [
          el('p', { text: `当前档案：${profile.displayName}。可自定义昵称、学校与本机学号；实际选课仍使用学校网页当前登录的学号。` }),
          el('div', { className: 'banner-note warn', text: '若学号与学校网页登录学号不一致，选课前和提交后会弹出提示，但仅提示、不拦截发送。' }),
          el('div', { className: 'form-grid' }, [
            el('div', { className: 'form-field' }, [el('label', { text: '显示名称（昵称）', attrs: { for: nameInput.id } }), nameInput]),
            el('div', { className: 'form-field' }, [el('label', { text: '学校', attrs: { for: schoolInput.id } }), schoolInput]),
            el('div', { className: 'form-field full' }, [el('label', { text: '本人学号（1–20 位数字，保留前导零）', attrs: { for: input.id } }), input]),
          ]),
          el('p', { className: 'muted', text: '要更新课程，请从「导入清单」导入新文件。' }),
        ], [cancel, save]);
        input.select();
      },

      openNewProfileModal(onCreated) {
        const nameInput = el('input', { id: 'npName', placeholder: '例如：样例甲（可用昵称）' });
        const accountInput = el('input', { id: 'npAccount', placeholder: '必填：1–20 位数字学号（保留前导零）', attrs: { required: '', inputmode: 'numeric', maxlength: '20', pattern: '[0-9]{1,20}', 'aria-label': '学号' } });
        const schoolInput = el('input', { id: 'npSchool', value: 'JNU' });
        const body = [
          el('div', { className: 'banner-note warn', text: '请填写本人学号，用于核对学校登录学号。学号不符时仅提示，仍会提交。' }),
          el('div', { className: 'banner-note', text: '每个档案单独保存本机任务和历史记录。' }),
          el('div', { className: 'form-grid' }, [
            el('div', { className: 'form-field' }, [el('label', { text: '显示名称（昵称）' }), nameInput]),
            el('div', { className: 'form-field' }, [el('label', { text: '学号（必填）' }), accountInput]),
            el('div', { className: 'form-field' }, [el('label', { text: '学校' }), schoolInput]),
          ]),
        ];
        const createBtn = el('button', { className: 'btn primary', type: 'button', text: '创建并激活' });
        createBtn.addEventListener('click', async () => {
          const displayName = nameInput.value.trim();
          const accountId = accountInput.value.trim();
          if (!accountId) { this.toast('请填写本人学号', true); accountInput.focus(); return; }
          if (!/^\d{1,20}$/.test(accountId)) { this.toast('学号必须是 1–20 位纯数字，请填写本人学号', true); accountInput.focus(); return; }
          try {
            const next = await api('/api/profiles', 'POST', { displayName: displayName || '未命名档案', accountId, school: schoolInput.value.trim() || 'JNU', activate: true });
            this.selectedIds.clear();
            this.renderState(next);
            this.closeModal();
            this.toast('已创建并激活个人档案');
            if (onCreated) onCreated(next.profile || next);
          } catch (e) { this.toast(e.message, true); }
        });
        this.openModal('新建个人档案', body, [el('button', { className: 'btn', type: 'button', text: '取消', attrs: {} }), createBtn], onCreated);
        $('modalFoot').firstChild.addEventListener('click', () => this.dismissModal());
      },

      makeProfileUuid() {
        const c = (typeof win !== 'undefined' && win.crypto) || (typeof crypto !== 'undefined' ? crypto : null);
        if (c && typeof c.randomUUID === 'function') return c.randomUUID();
        const hex = n => Math.floor(Math.random() * 16 ** n).toString(16).padStart(n, '0');
        return `${hex(8)}-${hex(4)}-4${hex(3)}-${(8 + Math.floor(Math.random() * 4)).toString(16)}${hex(3)}-${hex(12)}`;
      },

      async handleProfileFile(file) {
        let raw = null;
        try { raw = JSON.parse(await file.text()); } catch (e) { this.toast(`档案 JSON 解析失败：${e.message}`, true); return; }
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { this.toast('档案导入预览失败：档案文件必须是 JSON 对象', true); return; }
        await this.previewProfileImportDraft(raw, {});
      },

      async previewProfileImportDraft(candidate, shareState) {
        const seq = (this._importPreviewSeq = (this._importPreviewSeq || 0) + 1);
        try {
          const preview = await api('/api/profiles/import/preview', 'POST', { profile: candidate });
          if (seq === this._importPreviewSeq) this.openProfileImportModal(preview, candidate, shareState);
        } catch (e) {
          if (seq === this._importPreviewSeq) this.openProfileImportModal({ ok: false, status: e.status || 400, errors: (e.body && e.body.errors) || [e.message] }, candidate, shareState);
        }
      },

      openProfileImportModal(preview, raw, shareState = {}) {
        const origProfileId = shareState.origProfileId || (raw && raw.profileId) || '';
        const asNewInitial = shareState.asNew !== undefined ? !!shareState.asNew : !!(preview && preview.ok === false);
        const newId = shareState.newId || this.makeProfileUuid();
        const previewOk = !!(preview && preview.ok !== false && !preview.errors);
        const box = el('div', {});

        const nameInput = el('input', { id: 'impProfileName', value: String(raw.displayName ?? ''), attrs: { maxlength: '60', 'aria-label': '导入显示名称' } });
        const schoolInput = el('input', { id: 'impProfileSchool', value: String(raw.school || 'JNU'), attrs: { maxlength: '40', 'aria-label': '导入学校' } });
        const accountInput = el('input', { id: 'impProfileAccount', value: String(raw.accountId ?? ''), attrs: { inputmode: 'numeric', maxlength: '20', 'aria-label': '导入学号', placeholder: '请填写接收方本人学号（1–20 位数字）' } });
        const asNewCb = el('input', { type: 'checkbox', id: 'importAsNewProfileCheckbox', checked: asNewInitial });
        const effectivePid = asNewInitial ? newId : origProfileId;
        const rePreviewBtn = el('button', { className: 'btn small', type: 'button', text: '更新预览', attrs: { id: 'rePreviewImportButton' } });

        const buildCandidate = () => {
          const cand = JSON.parse(JSON.stringify(raw));
          cand.schemaVersion = cand.schemaVersion || 1;
          cand.displayName = nameInput.value.trim();
          cand.school = schoolInput.value.trim();
          cand.accountId = accountInput.value.trim();
          cand.profileId = asNewCb.checked ? newId : origProfileId;
          if (asNewCb.checked) delete cand.pendingVerifications;
          return cand;
        };
        const nextShare = () => ({ origProfileId, asNew: asNewCb.checked, newId });
        rePreviewBtn.addEventListener('click', () => {
          rePreviewBtn.disabled = true;
          this.previewProfileImportDraft(buildCandidate(), nextShare()).finally(() => {});
        });
        asNewCb.addEventListener('change', () => { this.previewProfileImportDraft(buildCandidate(), nextShare()); });

        box.appendChild(el('div', { className: 'banner-note', text: '导入前请核对昵称、学校和学号。作为新档案导入时会清除文件中的待核验记录。' }));
        if (!previewOk) {
          box.appendChild(el('div', { className: 'banner-note bad', id: 'importPreviewErrors' }, [
            el('strong', { text: '预览暂未通过：' }),
            el('div', { text: (preview && preview.errors ? preview.errors.join('；') : '请检查档案字段') }),
            el('div', { text: '请修改档案信息，或勾选「作为新档案导入」，再点「更新预览」。' }),
          ]));
        } else {
          box.appendChild(el('div', { className: 'banner-note', text: preview.action === 'update' ? `将更新已有档案，保留本机待核验记录。` : `将导入为新个人档案并激活` }));
        }

        const formGrid = el('div', { className: 'form-grid' }, [
          el('div', { className: 'form-field' }, [el('label', { text: '显示名称（昵称）', attrs: { for: nameInput.id } }), nameInput]),
          el('div', { className: 'form-field' }, [el('label', { text: '学校', attrs: { for: schoolInput.id } }), schoolInput]),
          el('div', { className: 'form-field full' }, [el('label', { text: '学号（1–20 位数字，保留前导零）', attrs: { for: accountInput.id } }), accountInput]),
        ]);
        box.appendChild(formGrid);
        box.appendChild(el('div', { className: 'btn-bar' }, [rePreviewBtn]));
        box.appendChild(el('p', { className: 'muted cell-sub', id: 'importEffectivePid', text: `导入使用的 profileId：${effectivePid}` }));
        box.appendChild(el('label', { className: 'check-label' }, [asNewCb, el('span', { text: ' 作为新档案导入（生成新 profileId、不带原文件待核验记录，不覆盖任何已有档案）' })]));

        if (previewOk) {
          const changes = preview.changes || {};
          const cc = changes.courses || preview.coursesChanges || {};
          if (changes.courses || Array.isArray(preview.added) || Array.isArray(cc.added)) {
            const added = arrLen(cc.added !== undefined ? cc.added : preview.added);
            const removed = arrLen(cc.removed !== undefined ? cc.removed : preview.removed);
            const unchanged = arrLen(cc.unchanged !== undefined ? cc.unchanged : preview.unchanged);
            const changed = arrLen(cc.changed !== undefined ? cc.changed : preview.changed);
            box.appendChild(el('div', { className: 'stat-row' }, [
              el('div', { className: 'stat-box' }, [el('b', { text: added }), el('small', { text: '新增课程' })]),
              el('div', { className: 'stat-box' }, [el('b', { text: removed }), el('small', { text: '移除课程' })]),
              el('div', { className: 'stat-box' }, [el('b', { text: unchanged }), el('small', { text: '不变课程' })]),
              el('div', { className: 'stat-box' }, [el('b', { text: changed }), el('small', { text: '变更课程' })]),
            ]));
          } else {
            const p = preview.profile || {};
            box.appendChild(el('p', { className: 'muted', text: `课程数：${Array.isArray(p.courses) ? p.courses.length : (Array.isArray(raw.courses) ? raw.courses.length : 0)}，计划数：${Array.isArray(p.plans) ? p.plans.length : (Array.isArray(raw.plans) ? raw.plans.length : 0)}` }));
          }
          if (preview.pending && !asNewInitial) {
            box.appendChild(el('p', { className: 'muted', text: `待核验记录合并：现有 ${preview.pending.existing ?? preview.pending.existingCount ?? 0}，导入含 ${preview.pending.incoming ?? preview.pending.incomingCount ?? 0}（不会覆盖本地待核验）` }));
          }
        }

        const confirmLabel = el('label', { className: 'check-label' });
        const cb = el('input', { type: 'checkbox', id: 'importConfirmCheckbox' });
        confirmLabel.appendChild(cb);
        confirmLabel.appendChild(el('span', { text: `我确认这是本人（或指定所有者）的档案，且同意${asNewInitial ? '作为新档案导入并切换' : (previewOk && preview.action === 'update' ? '更新已有档案' : '导入并切换至该档案')}（旧任务会先停止）` }));
        box.appendChild(el('div', { className: 'banner-note warn' }, [confirmLabel]));

        const okBtn = el('button', { className: 'btn primary', type: 'button', text: '确认导入档案', disabled: true, attrs: { id: 'importConfirmOkButton' } });
        cb.addEventListener('change', () => { okBtn.disabled = !cb.checked; });
        okBtn.addEventListener('click', async () => {
          const cand = buildCandidate();
          if (!cand.displayName) { this.toast('导入档案显示名称不能为空', true); nameInput.focus(); return; }
          if (!cand.school) { this.toast('导入档案学校不能为空', true); schoolInput.focus(); return; }
          if (!cand.accountId) { this.toast('请填写接收方本人学号后再确认导入', true); accountInput.focus(); return; }
          if (!/^[0-9]{1,20}$/.test(cand.accountId)) { this.toast('学号必须是 1–20 位纯数字，请填写本人学号', true); accountInput.focus(); return; }
          okBtn.disabled = true;
          cb.disabled = true;
          try {
            const freshPv = await api('/api/profiles/import/preview', 'POST', { profile: cand });
            if (!okBtn.isConnected) return;
            if ((preview.baseFingerprint ?? null) !== freshPv.baseFingerprint) {
              throw new Error('当前档案已变化，请点击「更新预览」重新预览并确认');
            }
            const next = await api('/api/profiles/import', 'POST', {
              profile: cand,
              baseFingerprint: preview.baseFingerprint ?? null,
              confirm: true,
              activate: true,
            });
            this.selectedIds.clear();
            this.renderState(next);
            this.closeModal();
            this.toast('档案已导入并切换');
          } catch (e) {
            this.toast(`导入失败：${e.message}`, true);
            cb.disabled = false;
            okBtn.disabled = !cb.checked;
          }
        });
        const cancelBtn = el('button', { className: 'btn', type: 'button', text: '取消' });
        cancelBtn.addEventListener('click', () => this.closeModal());
        this.openModal('导入档案预览与确认', [box], [cancelBtn, okBtn]);
      },

      async exportProfile() {
        const pid = this.state && this.state.activeProfileId;
        if (!pid) { this.toast('请先新建或选择一个个人档案再导出', true); return; }
        try {
          const res = await api(`/api/profiles/${encodeURIComponent(pid)}/export`);
          downloadFn(res.fileName || `${pid}.json`, JSON.stringify(res.profile, null, 2) + '\n');
          this.toast(`已导出档案 ${res.fileName || pid + '.json'}（请存到个人目录，勿上传仓库）`);
        } catch (e) { this.toast(e.message, true); }
      },

      async exportShareProfile() {
        const pid = this.state && this.state.activeProfileId;
        if (!pid || pid === 'default' || !this.state?.profile) { this.toast('请先新建或选择一个个人档案再导出分享副本', true); return; }
        try {
          const res = await api(`/api/profiles/${encodeURIComponent(pid)}/export`);
          const p = res.profile || {};
          const shareCopy = {
            schemaVersion: 1,
            profileId: this.makeProfileUuid(),
            displayName: '共享课程档案',
            school: String(p.school || 'JNU'),
            accountId: '',
            courses: Array.isArray(p.courses) ? p.courses : [],
            plans: Array.isArray(p.plans) ? p.plans : [],
          };
          const fileName = '课程档案-分享副本.json';
          downloadFn(fileName, JSON.stringify(shareCopy, null, 2) + '\n');
          this.toast('已导出分享副本（新档案标识、不含原学号与待核验记录），接收方导入时填写本人资料');
        } catch (e) { this.toast(e.message, true); }
      },

      // ---------- 课程清单导入预览 + 候选选班 ----------
      openCourseListModal(initialPayload) {
        this.catalogCandidates = [];
        if (initialPayload !== undefined) this.lastCourseListPayload = initialPayload;
        const body = [];
        const st = this.state || {};
        const profile = st.profile;
        body.push(el('div', {
          className: profile ? 'banner-note' : 'banner-note warn',
          text: profile
            ? `当前档案：${profile.displayName}（${profile.maskedAccountId || Rules.maskAccountId(profile.accountId)}）。清单导入仅改候选课程，保留档案身份与旧计划并标出受影响目标。`
            : '当前处于默认工作区，尚未绑定个人档案。导入课程清单需要先生成/选择一个个人档案；你也可以先预览 JSON 内容。',
        }));

        const quickBar = el('div', { className: 'btn-bar' });
        const pickFileBtn = el('button', { className: 'btn small', type: 'button', text: '选择课程清单文件' });
        pickFileBtn.addEventListener('click', () => { $('courseListFileInput').value = ''; $('courseListFileInput').click(); });
        quickBar.appendChild(pickFileBtn);

        const textarea = el('textarea', { attrs: { rows: '4', id: 'courseListTextarea', 'aria-label': '课程清单 JSON' } });
        textarea.className = 'full-textarea';
        textarea.addEventListener('input', () => {
          this.lastCourseListPayload = null;
          $('courseListPreviewBox').replaceChildren();
        });
        textarea.placeholder = '也可在此粘贴 planner 输出的 {"schemaVersion":1,"kind":"course-list","courses":[...]} JSON';
        if (this.lastCourseListPayload) textarea.value = JSON.stringify(this.lastCourseListPayload, null, 2);

        const previewBtn = el('button', { className: 'btn small primary-soft', type: 'button', text: '预览差异' });
        previewBtn.addEventListener('click', () => {
          try {
            const parsed = JSON.parse(textarea.value || 'null');
            this.lastCourseListPayload = parsed;
            this.previewCourseList(parsed);
          } catch (e) { this.toast('JSON 格式错误：' + e.message, true); }
        });

        body.push(quickBar);
        body.push(el('div', { className: 'form-field full' }, [textarea]));
        body.push(el('div', { className: 'btn-bar' }, [previewBtn]));

        const previewBox = el('div', { id: 'courseListPreviewBox' });
        previewBox.className = 'preview-area';
        body.push(previewBox);

        this.openModal('导入课程清单', body, [
          (() => { const b = el('button', { className: 'btn', type: 'button', text: '关闭' }); b.addEventListener('click', () => this.closeModal()); return b; })(),
        ]);
        if (this.lastCourseListPayload) this.previewCourseList(this.lastCourseListPayload);
      },

      async previewCourseList(payload) {
        const box = $('courseListPreviewBox');
        if (!box) return;
        this.catalogCandidates = [];
        box.replaceChildren();
        const st = this.state || {};
        if (!st.activeProfileId) {
          const createBtn = el('button', { className: 'btn small primary', type: 'button', text: '新建个人档案后继续' });
          createBtn.addEventListener('click', () => this.openNewProfileModal(() => {
            this.openCourseListModal(payload);
          }));
          box.replaceChildren(
            el('p', { className: 'red', text: '导入或应用清单到个人档案前，请先新建或导入一个个人档案（默认工作区不绑定档案）。' }),
            createBtn,
          );
          // 无档案时仍可用本地规则做纯格式与条数预检展示
          const local = Rules.validateCourseList(payload);
          if (local.ok) box.appendChild(el('p', { className: 'muted', text: `本地预检通过：共 ${local.courses.length} 门待修/待重修候选课程。` }));
          return;
        }

        let preview;
        try {
          preview = await api(`/api/profiles/${encodeURIComponent(st.activeProfileId)}/course-list/preview`, 'POST', { payload });
        } catch (e) {
          box.replaceChildren(el('div', { className: 'banner-note bad', text: '清单校验未通过：' + e.message }));
          return;
        }
        if (!box.isConnected || this.lastCourseListPayload !== payload) return;
        if (!preview.ok) {
          box.replaceChildren(el('div', { className: 'banner-note bad', text: (preview.errors || ['预览失败']).join('；') }));
          return;
        }

        const nodes = [];
        nodes.push(el('div', { className: 'stat-row' }, [
          el('div', { className: 'stat-box' }, [el('b', { text: arrLen(preview.added) }), el('small', { text: '新增' })]),
          el('div', { className: 'stat-box' }, [el('b', { text: arrLen(preview.removed) }), el('small', { text: '移出候选' })]),
          el('div', { className: 'stat-box' }, [el('b', { text: arrLen(preview.unchanged) }), el('small', { text: '不变' })]),
          el('div', { className: 'stat-box' }, [el('b', { text: arrLen(preview.changed) }), el('small', { text: '字段变更' })]),
        ]));
        if (Array.isArray(preview.affectedTargets) && preview.affectedTargets.length) {
          nodes.push(el('div', { className: 'banner-note warn', text: `${preview.affectedTargets.length} 个旧计划目标受本次清单变化影响，导入后会标记待重新核对（不会静默继续旧计划）。` }));
        }
        const label = el('label', { className: 'check-label' });
        const cb = el('input', { type: 'checkbox', id: 'listConfirmCheckbox' });
        label.appendChild(cb);
        label.appendChild(el('span', { text: `我确认当前档案是本人（${preview.displayName || st.profile?.displayName || ''} / ${preview.maskedAccountId || st.profile?.maskedAccountId || ''}）的档案，并同意按预览更新候选课程` }));
        nodes.push(label);

        const applyBtn = el('button', { className: 'btn small success', type: 'button', text: '更新清单并选班', disabled: true });
        cb.addEventListener('change', () => { applyBtn.disabled = !cb.checked; });
        applyBtn.addEventListener('click', async () => {
          try {
            const next = await api(`/api/profiles/${encodeURIComponent(st.activeProfileId)}/course-list/apply`, 'POST', {
              payload,
              baseFingerprint: preview.baseFingerprint,
              confirm: true,
            });
            if (!applyBtn.isConnected || next.activeProfileId !== st.activeProfileId) return;
            this.renderState(next);
            applyBtn.disabled = true;
            cb.disabled = true;
            this.toast('候选课程清单已更新，下面请选择具体教学班与实验班');
            this.renderCandidateSelector(preview.courses || (next.profile && next.profile.courses) || []);
          } catch (e) { this.toast(`导入失败：${e.message}`, true); }
        });
        const bar = el('div', { className: 'btn-bar' }, [applyBtn]);
        nodes.push(bar);

        const candidateArea = el('div', { id: 'candidateMatchArea' });
        nodes.push(candidateArea);
        box.replaceChildren(...nodes);
      },

      renderCandidateSelector(courses, demo = false) {
        const area = $('candidateMatchArea');
        if (!area) return;
        const profileId = this.state.activeProfileId;
        this.candidateChoices = new Map();
        const nodes = [];
        nodes.push(el('h4', { text: '第二步：匹配候选并确认具体教学班与实验班（不会自动取首个班）' }));
        const loadFictionalBtn = el('button', { className: 'btn small', type: 'button', text: '载入虚构候选目录（演练）' });
        loadFictionalBtn.addEventListener('click', () => {
          this.catalogCandidates = buildFictionalCatalog();
          this.renderCandidateSelector(courses, true);
        });
        const catalogInput = el('input', { type: 'file', id: 'catalogFile', attrs: { accept: '.json,application/json', 'aria-label': '教学班目录 JSON' } });
        catalogInput.addEventListener('change', async () => {
          const file = catalogInput.files[0];
          if (!file) return;
          try {
            const rows = Rules.parseCatalog(JSON.parse(await file.text()));
            if (!catalogInput.isConnected) return;
            this.catalogCandidates = rows;
            this.renderCandidateSelector(courses);
          } catch (error) {
            this.toast('教学班目录导入失败：' + error.message, true);
          }
        });
        const modeSelect = el('select');
        modeSelect.appendChild(option('snip', '蹲课（低频轮询）', true));
        modeSelect.appendChild(option('grab', '定时抢课（需设定开抢时间）', false));
        const startInput = el('input', { type: 'datetime-local' });
        startInput.value = defaultStartTime();
        const termInput = el('input', { type: 'text', placeholder: '学期（如 2026-2027-2）' });
        const batchInput = el('input', { type: 'text', placeholder: '批次代码（可空）' });
        const settingsRow = el('div', { className: 'form-grid' }, [
          el('div', { className: 'form-field' }, [el('label', { text: '任务模式' }), modeSelect]),
          el('div', { className: 'form-field' }, [el('label', { text: '开抢时间（北京时间）' }), startInput]),
          el('div', { className: 'form-field' }, [el('label', { text: '学期' }), termInput]),
          el('div', { className: 'form-field' }, [el('label', { text: '批次代码' }), batchInput]),
        ]);
        const catalogBar = [el('label', { text: '教学班目录 JSON', attrs: { for: 'catalogFile' } }), catalogInput];
        if (DEMO_DATA_ENABLED) catalogBar.push(loadFictionalBtn);
        nodes.push(el('div', { className: 'btn-bar' }, catalogBar));
        if (demo) nodes.push(el('p', { className: 'banner-note warn', text: '虚构目录中的班级仅用于演练。' }));
        nodes.push(settingsRow);

        const listBox = el('div');
        if (!courses.length) {
          listBox.appendChild(el('p', { className: 'muted', text: '当前档案候选课程为空。' }));
        } else if (!this.catalogCandidates.length) {
          const browse = el('button', { className: 'btn primary-soft', type: 'button', text: '在课程目录中匹配清单' });
          browse.addEventListener('click', () => this.openCatalogPage(true));
          listBox.appendChild(browse);
        } else {
          courses.forEach((course, idx) => {
            const m = Rules.matchCourseToCandidates(course, this.catalogCandidates, {});
            const card = el('div', { className: 'candidate-course' });
            const head = el('div', { className: 'candidate-head' });
            head.appendChild(el('strong', { text: `${idx + 1}. ${course.name}（${course.credits} 学分${course.courseNumber ? ' · 课程号 ' + course.courseNumber : ''}）` }));
            const statusText = { ok: '候选可确认', multiple: `${m.count} 个多班候选 · 请本人选定`, missing: '无匹配（跳过）', incomplete: '目录不完整 · 未确认' }[m.status] || m.status;
            head.appendChild(el('span', { className: 'pill ' + (m.status === 'missing' ? 'bad' : m.status === 'multiple' ? 'warn' : 'ok'), text: statusText }));
            card.appendChild(head);

            m.candidates.forEach(cand => {
              const row = el('div', { className: 'candidate-row' });
              const label = el('label');
              const radio = el('input', { type: 'radio', attrs: { name: `course-pick-${idx}`, value: cand.id } });
              radio.addEventListener('change', () => {
                const sel = row.querySelector('.test-select');
                this.candidateChoices.set(idx, { course, cand, testTeachingClassId: sel ? sel.value : '' });
                const parent = card;
                parent.querySelectorAll('.candidate-row').forEach(r => r.classList.remove('selected'));
                row.classList.add('selected');
              });
              label.appendChild(radio);
              label.appendChild(el('span', { text: `课程号 ${cand.courseNumber} · 班号 ${cand.id} · ${cand.teacherName || '教师未知'} · ${cand.credit} 学分` }));
              row.appendChild(label);
              const peopleText = cand.peopleKnown ? cand.people : '人数待核实';
              row.appendChild(el('span', { className: 'candidate-meta', text: `${peopleText}/${cand.capacity || '-'}${cand.isFull ? ' · 已满' : ''}${cand.isConflict ? ' · 冲突' : ''}${!cand.timeOk ? ' · 时间需复核' : ''}` }));
              row.appendChild(el('span', { className: 'candidate-meta', text: cand.teachingPlace || '无时间地点' }));
              if (cand.hasTest) {
                const testSel = el('select', { className: 'test-select' });
                testSel.appendChild(option('', '请选择具体实验班（必选）'));
                for (const tc of cand.testClasses) testSel.appendChild(option(tc.testTeachingClassId, `${tc.name || tc.testTeachingClassId}（${tc.testTeachingClassId}）`));
                if (cand.testTeachingClassId && !cand.testClasses.some(t => t.testTeachingClassId === cand.testTeachingClassId)) {
                  testSel.appendChild(option(cand.testTeachingClassId, cand.testTeachingClassId));
                }
                testSel.addEventListener('change', () => {
                  if (radio.checked) this.candidateChoices.set(idx, { course, cand, testTeachingClassId: testSel.value });
                });
                row.appendChild(testSel);
              }
              card.appendChild(row);
            });
            listBox.appendChild(card);
          });
        }

        const blockersBox = el('div');
        const addBtn = el('button', { className: 'btn success', type: 'button', text: '将所选班级加入任务表', title: '加入本地任务表，实际选课需启动任务' });
        addBtn.addEventListener('click', async () => {
          blockersBox.replaceChildren();
          const chosen = Array.from(this.candidateChoices.values()).filter(Boolean);
          if (!chosen.length) { this.toast('请至少在一门课的候选列表中选定一个教学班', true); return; }
          const mode = modeSelect.value;
          const startAtVal = new Date(Rules.parseBeijingTime(startInput.value));
          if (mode === 'grab' && (!startAtVal || Number.isNaN(startAtVal.getTime()))) {
            this.toast('定时抢课模式需要填写有效的开抢时间', true);
            return;
          }
          const term = termInput.value.trim();
          const batchCode = batchInput.value.trim();
          const targets = chosen.map(({ course, cand, testTeachingClassId }) => ({
            courseNumber: cand.courseNumber || course.courseNumber || '',
            teachingClassId: cand.id,
            testTeachingClassId: testTeachingClassId || '',
            courseName: cand.courseName || course.name,
            teacher: cand.teacherName || '',
            place: cand.teachingPlace || '',
            teachingPlace: cand.teachingPlace || '',
            ...selectionContext(cand),
            credit: cand.creditNum || course.credits,
            canSelect: cand.canSelect && !cand.disabled && !cand.alreadySelected,
            isConflict: cand.isConflict,
            timeOk: cand.timeOk,
            mode,
            startAt: mode === 'grab' ? startAtVal.toISOString() : null,
            term: normalizeTerm(cand.term) || term,
            batchCode: batchCode || cand.batchCode,
            confirmed: true,
          }));
          if (termMismatch(targets, term)) {
            this.toast('教学班学期不一致，请核对学期后分开添加', true);
            return;
          }
          if (chosen.some(({ cand }) => cand.batchCode && batchCode && cand.batchCode !== batchCode)) {
            this.toast('所选教学班与填写的批次不一致', true);
            return;
          }
          const preflight = Rules.preflightPlanTargets(targets, { selectedCourses: this.getSelectedCoursesFor(targets) });
          if (!preflight.ok) {
            blockersBox.appendChild(el('div', { className: 'banner-note bad' }, [
              el('strong', { text: '预检未通过（存在冲突或未满足条件，未加入任务）：' }),
              ...preflight.blockers.map(b => el('div', { text: '• ' + b.message })),
            ]));
            return;
          }
          addBtn.disabled = true;
          try {
            const tasks = targets.map(target => ({ ...target, dryRun: demo, timeUnparseable: !target.timeOk }));
            const next = await api('/api/courses/batch-add', 'POST', { profileId, tasks });
            if (!addBtn.isConnected) return;
            this.renderState(next);
            this.closeModal();
            this.toast('已加入 ' + targets.length + ' 个目标' + (demo ? '（仅演练）' : ''));
          } catch (e) {
            addBtn.disabled = false;
            this.toast('任务添加失败：' + e.message, true);
          }
        });
        listBox.appendChild(addBtn);
        listBox.appendChild(blockersBox);
        area.replaceChildren(...nodes, listBox);
      },

      openFallbackModal(id) {
        const { courses, activeProfileId: profileId } = this.state;
        const primary = courses.find(c => c.id === id);
        if (!primary) return;
        const available = courses.filter(c => c.id !== id && normalizeTerm(c.term) === normalizeTerm(primary.term) && c.mode === 'grab' &&
          !c.fallbackIds?.length && (!c.fallbackFor || c.fallbackFor === id));
        const grid = el('div', { className: 'fallback-config-box' });
        const slots = [1, 2, 3].map(rank => {
          const select = el('select', { id: 'fallback' + rank });
          select.appendChild(option('', '无'));
          for (const c of available) {
            const name = [c.courseNumber, c.courseName, c.teachingClassId, c.testTeachingClassId, c.batchCode, formatDateTime(c.startAt)].filter(Boolean).join(' / ');
            select.appendChild(option(c.id, name, primary.fallbackIds?.[rank - 1] === c.id));
          }
          grid.appendChild(el('label', { className: 'fallback-slot' }, [el('span', { text: '备选 ' + rank }), select]));
          return select;
        });
        const note = el('p', { className: 'muted', text: '从同学期抢课任务中按优先顺序选择。学校明确回复满员才启用备选，冲突时首选优先。全部选“无”可解除分组，移出的备选将暂停。' });
        const save = el('button', { id: 'saveFallbacks', type: 'button', className: 'btn success', text: '保存备选' });
        save.addEventListener('click', async () => {
          const fallbackIds = slots.map(slot => slot.value).filter(Boolean);
          if (new Set(fallbackIds).size !== fallbackIds.length) return this.toast('请勿重复选择同一任务', true);
          save.disabled = true;
          try {
            const next = await api('/api/courses/' + encodeURIComponent(id), 'PATCH', { profileId, fallbackIds });
            if (!await this.applyBackendResult(next, profileId)) return;
            this.closeModal();
            this.toast(fallbackIds.length ? '已保存备选顺序' : '已解除备选分组');
          } catch (e) { this.toast(e.message, true); }
          finally { save.disabled = false; }
        });
        this.openModal('首选 ' + primary.courseNumber + ' / ' + primary.teachingClassId, [note, grid], [save]);
      },

      // ---------- 手动选班与时间间隔设置 ----------
      openQuickAddModal() {
        const fields = {
          courseNumber: el('input', { placeholder: '课程号（保留前导零）' }),
          teachingClassId: el('input', { placeholder: '教学班号（必填）' }),
          testTeachingClassId: el('input', { placeholder: '实验班号（无则留空）' }),
          place: el('input', { placeholder: '可选：上课时间地点，如 1-8周 周一 第1-2节' }),
          credit: el('input', { type: 'number', attrs: { min: '0.01', step: '0.01', 'aria-label': '课程学分' } }),
          mode: el('select'),
          startAt: el('input', { type: 'datetime-local' }),
          term: el('input', { placeholder: '学期（可选）' }),
          batchCode: el('input', { placeholder: '批次代码（可选）' }),
        };
        fields.mode.appendChild(option('snip', '蹲课', true));
        fields.mode.appendChild(option('grab', '定时抢课', false));
        fields.startAt.value = defaultStartTime();
        const labelText = { courseNumber: '课程号', teachingClassId: '教学班号（非课程号）', testTeachingClassId: '所需实验班号（本人指定）', place: '上课时间地点（可选）', credit: '课程学分（启用学分上限时必填）', mode: '模式', startAt: '开抢时间（北京时间）', term: '学期', batchCode: '批次代码' };
        const grid = el('div', { className: 'form-grid' });
        for (const [k, input] of Object.entries(fields)) grid.appendChild(el('div', { className: 'form-field' }, [el('label', { text: labelText[k] }), input]));
        const banner = el('div', { className: 'banner-note', text: '请填写具体班号。有实验班时还需填写实验班号。' });
        const okBtn = el('button', { className: 'btn success', type: 'button', text: '核对并加入任务' });
        okBtn.addEventListener('click', async () => {
          if (!fields.courseNumber.value.trim()) { this.toast('请填写课程号', true); return; }
          const tc = fields.teachingClassId.value.trim();
          if (!tc) { this.toast('请填写具体教学班号', true); return; }
          const body = {
            profileId: this.state.activeProfileId,
            courseNumber: fields.courseNumber.value.trim(),
            teachingClassId: tc,
            testTeachingClassId: fields.testTeachingClassId.value.trim(),
            place: fields.place.value.trim(),
            mode: fields.mode.value,
            confirmed: true,
          };
          if (!fields.credit.reportValidity()) return;
          if (fields.credit.value) body.credit = fields.credit.valueAsNumber;
          for (const k of ['term', 'batchCode']) if (fields[k].value.trim()) body[k] = fields[k].value.trim();
          if (body.mode === 'grab') {
            const dt = new Date(Rules.parseBeijingTime(fields.startAt.value));
            if (Number.isNaN(dt.getTime())) { this.toast('请设置有效开抢时间', true); return; }
            body.startAt = dt.toISOString();
          }
          try {
            const next = await api('/api/courses', 'POST', body);
            this.renderState(next);
            this.closeModal();
            this.toast('任务已加入本地计划（未向学校提交）');
          } catch (e) { this.toast(e.message, true); }
        });
        this.openModal('手动添加任务', [banner, grid], [okBtn]);
      },

      async readTermCredits(profileId) {
        if (!profileId) throw new Error('请先选择档案并登录选课系统');
        const result = await api('/api/term-credits', 'POST', { profileId });
        if (this.state.activeProfileId !== profileId) throw new Error('档案已切换，请重新读取');
        const notes = [];
        if (result.limits.length > 1) notes.push('官网同名上限为 ' + result.limits.join('、'));
        if (result.termCreditLimit === null) notes.push('上限待核对');
        if (result.termCredits === null) notes.push('已选学分待核对');
        return { ...result, note: notes.join('，') };
      },

      bindPreferences() {
        const options = [
          ['hideDefaultWorkspace', '隐藏默认工作区档案', '从本机档案下拉菜单中隐藏默认工作区，保留已有数据'],
          ['keepAlive', '每分钟检查登录状态', '待命或等待任务时只读检查教务或选课登录状态'],
          ['ignoreBatchOpenTime', '跳过批次和开抢时间等待', '开启后任务可立即尝试提交，仍遵守批次截止时间和重试间隔'],
          ['disableIdentityWarning', '关闭档案学号与当前登录学号核验', '关闭普通选课前后的学号核验提示。学业查询、已选同步和替换退课仍须核对本人身份'],
        ];
        const list = el('fieldset', { attrs: { 'aria-label': '设置' } });
        for (const [key, label, hint] of options) {
          const input = el('input', {
            type: 'checkbox', id: key,
            attrs: { role: 'switch', 'aria-labelledby': key + 'Label', 'aria-describedby': key + 'Hint' },
          });
          list.appendChild(el('label', {}, [
            el('span', {}, [
              el('strong', { id: key + 'Label', text: label }),
              el('small', { id: key + 'Hint', text: hint }),
            ]),
            input,
          ]));
        }
        list.onchange = async ({ target }) => {
          const focused = doc.activeElement === target;
          list.disabled = true;
          try {
            await this.patchSettings({ profileId: this.state.activeProfileId, [target.id]: target.checked });
          } finally {
            list.disabled = false;
            this.renderPreferences();
            if (focused && doc.activeElement === doc.body) target.focus({ preventScroll: true });
          }
        };
        $('settingsPage').appendChild(list);
      },

      renderPreferences() {
        const list = $('settingsPage').firstElementChild;
        if (list.disabled) return;
        for (const input of list.elements) {
          const source = input.id === 'hideDefaultWorkspace' ? this.state : this.state.settings;
          input.checked = source[input.id] === true;
        }
      },

      openSettingsModal() {
        const s = (this.state && this.state.settings) || {};
        const minS = el('input', { type: 'number', value: s.snipMinSeconds || 20 });
        const maxS = el('input', { type: 'number', value: s.snipMaxSeconds || 30 });
        const gap = el('input', {
          type: 'number', id: 'grabActionGapMs', value: s.grabActionGapMs ?? Rules.DEFAULT_GRAB_ACTION_GAP_MS,
          attrs: { min: 0, step: 'any', required: '' },
        });
        const autoConfirm = el('input', { type: 'checkbox', checked: s.autoConfirm !== false });
        const dryRun = el('input', { type: 'checkbox', checked: s.dryRun !== false });
        const note = el('div', { className: 'banner-note warn', text: '演练只查询。关闭演练后，启动任务会真实提交选课。' });
        const grid = el('div', { className: 'form-grid' }, [
          el('div', { className: 'form-field' }, [el('label', { text: '蹲课最短间隔（秒）' }), minS]),
          el('div', { className: 'form-field' }, [el('label', { text: '蹲课最长间隔（秒）' }), maxS]),
          el('div', { className: 'form-field' }, [
            el('label', { text: `抢课动作间隔（ms，默认 ${Rules.DEFAULT_GRAB_ACTION_GAP_MS}）`, attrs: { for: gap.id } }), gap,
          ]),
          el('div', { className: 'form-field' }, [el('label', { className: 'check-label' }, [dryRun, el('span', { text: ' 默认演练（0 提交）' })]), el('label', { className: 'check-label' }, [autoConfirm, el('span', { text: ' 自动点击确认弹窗' })])]),
        ]);
        const saveBtn = el('button', { className: 'btn success', type: 'button', text: '保存设置' });
        saveBtn.addEventListener('click', async () => {
          if (!gap.reportValidity()) return;
          const wantDry = dryRun.checked;
          if (!wantDry && !confirmLive()) return;
          const next = await this.patchSettings({
            snipMinSeconds: Number(minS.value),
            snipMaxSeconds: Number(maxS.value),
            grabActionGapMs: Number(gap.value),
            autoConfirm: autoConfirm.checked,
            dryRun: wantDry,
            ...(!wantDry ? { realSubmissionConfirmed: true } : {}),
          });
          if (next) this.closeModal();
        });
        this.openModal('时间间隔设置', [note, grid], [saveBtn]);
      },

      openCreditModal() {
        const s = { ...((this.state && this.state.settings) || {}) };
        const profileId = this.state?.activeProfileId ?? null;
        const running = !!this.state?.runtime?.running;
        const term = el('input', { id: 'creditTerm', value: normalizeTerm(s.creditTerm), disabled: running, placeholder: '如 2026-2027-2', attrs: { 'aria-label': '学期（与任务一致）' } });
        const credits = el('input', { type: 'number', id: 'termCredits', value: s.termCredits ?? '', disabled: running, attrs: { min: '0', step: '0.01', 'aria-label': '本学期已选学分' } });
        const limit = el('input', { type: 'number', id: 'termCreditLimit', value: s.termCreditLimit ?? '', disabled: running, attrs: { min: '0.01', step: '0.01', 'aria-label': '本学期学分上限' } });
        const readBtn = el('button', { type: 'button', id: 'readTermCredits', className: 'btn small', text: '重新读取', disabled: running });
        const status = el('span', { id: 'termCreditReadStatus', className: 'muted', attrs: { role: 'status' } });
        const runRead = async () => {
          if (this.state?.runtime?.running) { status.textContent = '任务运行中，请先停止任务后再读取或修改学分'; return; }
          const fields = () => [term.value, credits.value, limit.value].join('|');
          const before = fields();
          readBtn.disabled = true;
          status.textContent = '正在读取…';
          try {
            const result = await this.readTermCredits(profileId);
            if (!status.isConnected) return;
            if (before !== fields()) {
              status.textContent = '已保留刚编辑的学分，请重新读取';
              return;
            }
            const same = Rules.sameTerm(term.value, result.creditTerm);
            term.value = normalizeTerm(result.creditTerm);
            credits.value = result.termCredits ?? (same ? credits.value : '');
            limit.value = result.termCreditLimit ?? (same ? limit.value : '');
            status.textContent = (result.note || '已读取') + '，请核对后保存';
          } catch (error) {
            if (!status.isConnected) return;
            status.textContent = error.message;
            this.toast(error.message, true);
          } finally {
            if (readBtn.isConnected) readBtn.disabled = !!this.state?.runtime?.running;
          }
        };
        readBtn.addEventListener('click', runRead);

        const note = el('div', {
          className: 'banner-note ' + (running ? 'warn' : ''),
          text: running
            ? '任务运行中，请先停止任务后再读取、编辑或保存学分。'
            : '请核对或补填学分。选课核验成功后自动累计，达到上限停止抢课。清空三项并保存可关闭上限。',
        });
        const grid = el('div', { className: 'form-grid credit-form-grid' }, [
          el('div', { className: 'form-field full' }, [el('label', { text: '学期（与任务一致）', attrs: { for: term.id } }), term]),
          el('div', { className: 'form-field' }, [el('label', { text: '本学期已选学分', attrs: { for: credits.id } }), credits]),
          el('div', { className: 'form-field' }, [el('label', { text: '本学期学分上限', attrs: { for: limit.id } }), limit]),
          el('div', { className: 'btn-bar form-field full' }, [readBtn, status]),
        ]);
        const saveBtn = el('button', { className: 'btn success', id: 'saveCreditsButton', type: 'button', text: '保存学分', disabled: running });
        const cancelBtn = el('button', { className: 'btn', type: 'button', text: '取消' });
        cancelBtn.addEventListener('click', () => this.closeModal());
        saveBtn.addEventListener('click', async () => {
          if (!credits.reportValidity() || !limit.reportValidity()) return;
          if (this.state?.runtime?.running) return this.toast('任务运行中，请先停止任务再保存学分', true);
          if (profileId !== (this.state?.activeProfileId ?? null)) return this.toast('档案已切换，请重新打开学分设置', true);
          const values = {
            creditTerm: term.value.trim(),
            termCredits: credits.value ? credits.valueAsNumber : null,
            termCreditLimit: limit.value ? limit.valueAsNumber : null,
          };
          const filled = Object.values(values).filter(value => value !== null && value !== '').length;
          if (filled && filled !== 3) return this.toast('请同时填写学期、已选学分和上限，或同时清空', true);
          const current = this.state?.settings || {};
          if (['creditTerm', 'termCredits', 'termCreditLimit'].some(key => current[key] !== s[key])) {
            return this.toast('学分已被其他操作更新，请重新打开核对后再保存', true);
          }
          saveBtn.disabled = true;
          const next = await this.patchSettings({ profileId, ...values });
          if (next && saveBtn.isConnected) this.closeModal();
          else if (saveBtn.isConnected) saveBtn.disabled = false;
        });
        this.openModal('学分核对与编辑', [note, grid], [cancelBtn, saveBtn]);
        if (running) status.textContent = '任务运行中，请先停止任务后再读取或修改学分';
        else if (profileId) runRead();
        else status.textContent = '未启用个人档案，可手动填写或清空后保存';
      },

      // ================= 目录 / 预设 / 预约（t9i1ji） =================
      bindFeatureEvents() {
        this.timetable = win.createTimetablePanel(this, { api, downloadFn });
        $('academicProgressButton').addEventListener('click', () => this.openAcademicDetails());
        $('academicArchiveButton')?.addEventListener('click', () => this.openAcademicDetails({ mode: 'local' }));
        $('selectedToPresetButton').addEventListener('click', () => this.addSelectedTasksToPreset());
        $('snipPreviewButton').addEventListener('click', () => this.configureReplacement());
        $('catalogPresetSelect').onchange = event => this.selectCatalogPreset(event.target.value);
        $('openAppointmentButton').addEventListener('click', () => this.openAppointmentModal({ mode: 'grab' }));
        $('openSnipAppointmentButton').addEventListener('click', () => this.openAppointmentModal({ mode: 'snip' }));
        $('appointmentBadge').addEventListener('click', () => this.openAppointmentModal());
      },

      async applyBackendResult(res, profileId, arrayKind) {
        if (this.state?.activeProfileId !== profileId) return false;
        if (res && res.settings && Array.isArray(res.courses)) {
          if (res.activeProfileId !== profileId) return false;
          this.renderState(res);
          return true;
        }
        if (res && this.state) {
          if (arrayKind === 'presets' && Array.isArray(res.items)) {
            this.state.presets = res.items;
            this.presetsCache = res.items;
          }
          if (arrayKind === 'catalogs' && Array.isArray(res.items)) {
            this.state.catalogs = res.items;
            this.catalogsCache = res.items;
          }
          if (res.appointment !== undefined) this.state.appointment = res.appointment;
          if (arrayKind === 'presets' && res.preset) {
            const list = this.getPresetsList();
            const i = list.findIndex(p => p.presetId === res.preset.presetId);
            if (i >= 0) list[i] = res.preset; else list.push(res.preset);
            this.state.presets = list;
            this.presetsCache = list;
          }
        }
        try {
          const fresh = await api('/api/state');
          if (this.state?.activeProfileId !== profileId || fresh.activeProfileId !== profileId) return false;
          this.renderState(fresh);
        } catch (_) {
          if (this.state?.activeProfileId !== profileId) return false;
          if (this.state) this.renderState(this.state);
        }
        return true;
      },

      getPresetsList() {
        return this.presetsCache || (this.state && Array.isArray(this.state.presets) ? this.state.presets : []) || [];
      },

      async fetchPresetsList() {
        const profileId = this.state?.activeProfileId;
        try {
          const r = await api('/api/presets');
          if (this.state?.activeProfileId !== profileId) return this.getPresetsList();
          const items = r.items || r.presets || (Array.isArray(r) ? r : null);
          if (Array.isArray(items)) {
            this.presetsCache = items;
            return items;
          }
        } catch (_) {}
        return this.getPresetsList();
      },

      async fetchCatalogSummaries() {
        const profileId = this.state?.activeProfileId;
        const previous = this.catalogsCache;
        if (!profileId) return this.getCatalogSummaries();
        try {
          const r = await api('/api/catalogs');
          if (this.state?.activeProfileId !== profileId || previous !== this.catalogsCache) return this.getCatalogSummaries();
          const items = r.items || r.catalogs || (Array.isArray(r) ? r : null);
          if (Array.isArray(items)) this.catalogsCache = items;
        } catch (_) {
          this.catalogsCache = (this.state && Array.isArray(this.state.catalogs) && this.state.catalogs) || this.catalogsCache || [];
        }
        return this.getCatalogSummaries();
      },

      getCatalogSummaries() {
        const list = [];
        const seen = new Set();
        const pushSummary = (id, s, local) => {
          if (!id || seen.has(id)) return;
          seen.add(id);
          list.push({ ...s, id: String(id), catalogId: s.catalogId || id, _local: !!local });
        };
        for (const c of this.localCatalogs) {
          pushSummary(c.catalogId, {
            catalogId: c.catalogId, fileName: '本地演练-' + (c.batchCode || '') + '.json',
            fetchedAt: c.fetchedAt, term: c.term, batchCode: c.batchCode, batchName: c.batchName,
            teachingClassType: c.teachingClassType, typeName: c.typeName,
            campus: c.campus, campusName: c.campusName, isMajor: c.isMajor,
            beginTime: c.beginTime, endTime: c.endTime, serverTime: c.serverTime,
            complete: c.complete !== false, truncated: !!c.truncated, total: c.total ?? (c.rows || []).length,
            rowCount: (c.rows || []).length, incompleteReasons: c.incompleteReasons || [],
          }, true);
        }
        const serverItems = this.catalogsCache || (this.state && Array.isArray(this.state.catalogs) ? this.state.catalogs : []) || [];
        for (const s of serverItems) {
          const id = s.catalogId || s.fileName || s.id;
          pushSummary(id, {
            ...s,
            total: s.total !== undefined ? s.total : s.rowCount,
            rowCount: s.rowCount !== undefined ? s.rowCount : s.total,
          }, false);
        }
        return list;
      },

      // ---------- 课程目录快照浏览、跨目录勾选与投入预设 ----------
      clearCatalogPage() {
        this._catalogPageToken = null;
        const presetSelect = this._catalogPresetSelectNode || $('catalogPresetSelect');
        const catalogTools = $('catalogPage').querySelector('.catalog-tools');
        if (presetSelect && catalogTools && presetSelect.parentElement !== catalogTools) catalogTools.prepend(presetSelect);
        $('catalogPage').querySelector('.catalog-workspace')?.remove();
        $('catalogGaps')?.remove();
        for (const [key, meta] of this._catKnownRows) {
          if (!meta.testId && !this.catalogCheckedKeys.has(key)) this._catKnownRows.delete(key);
        }
      },

      openCatalogPage(plannedOnly, academic) {
        this.closeModal();
        this.clearCatalogPage();
        if (academic && academic.presetId !== this.catalogPresetId) this.selectCatalogPreset(academic.presetId);
        this.renderCatalogPage(plannedOnly, academic);
        $('openCatalogsButton').click();
      },

      renderCatalogPage(plannedOnly = false, academic = null) {
        const positionToggle = el('button', { className: 'btn tiny catalog-position-toggle', type: 'button', text: '移到上方', attrs: { id: 'catalogPositionToggle', title: '切换批次清单显示在左侧或上方' } });
        positionToggle.addEventListener('click', ev => {
          ev.preventDefault();
          ev.stopPropagation();
          this._applyCatalogPosition?.(this._catalogPositionMode === 'top' ? 'left' : 'top', true);
        });
        const summaryEl = el('summary', { className: 'catalog-sources-summary', title: '点击文字展开或收起目录快照；右侧按钮切换左/上方位置' }, [el('span', { text: '批次清单' }), positionToggle]);
        const sources = el('details', { className: 'catalog-sources' }, [summaryEl]);
        this._applyCatalogPosition?.(this._catalogPositionMode || (win.matchMedia('(min-width: 1450px)').matches ? 'left' : 'top'));
        sources.open = true;
        const sourceToolbar = el('div', { className: 'btn-bar' });
        const importBtn = el('button', { className: 'btn small primary-soft', type: 'button', text: '导入快照' });
        const fileInput = el('input', { type: 'file', attrs: { accept: '.json,application/json', 'aria-label': '目录快照 JSON 文件' } });
        fileInput.classList.add('hidden');
        fileInput.addEventListener('change', async () => {
          const file = fileInput.files && fileInput.files[0];
          if (!file) return;
          try {
            const raw = JSON.parse(await file.text());
            if (fileInput.isConnected) this.handleCatalogSnapshotImport(raw, planned.checked);
          }
          catch (e) { this.toast('目录 JSON 解析失败：' + e.message, true); }
        });
        importBtn.addEventListener('click', () => fileInput.click());
        const demoBtn = el('button', { className: 'btn small', type: 'button', text: '载入虚构目录示例' });
        demoBtn.addEventListener('click', () => {
          for (const snap of buildDemoCatalogSnapshots()) {
            if (!this.localCatalogs.some(c => c.catalogId === snap.catalogId)) this.localCatalogs.push(snap);
          }
          this.selectedCatalogIds = this.getCatalogSummaries().map(s => s.id);
          this.renderCatalogSourceList();
          this.renderCatalogRows();
          this.toast('已加入两份本地虚构演练快照（仅在页面内存，不落盘）');
        });
        const all = el('input', { type: 'checkbox', id: 'selectAllCatalogs', attrs: { 'aria-label': '全选快照' } });
        const removeAll = el('button', { type: 'button', id: 'deleteAllCatalogs', className: 'btn small danger-soft', text: '删除全部快照' });
        sourceToolbar.append(el('label', { className: 'check-label' }, [all, el('span', { text: '全选' })]), importBtn, removeAll);
        if (DEMO_DATA_ENABLED) sourceToolbar.appendChild(demoBtn);
        sourceToolbar.appendChild(fileInput);
        sources.append(sourceToolbar, el('div', { id: 'catalogSourceList' }));

        const liveBar = el('div', { className: 'filter-inline', attrs: { id: 'liveCatalogBar' } });
        const liveBatch = el('select', { id: 'liveCatalogBatchSelect', attrs: { 'aria-label': '选课批次' } });
        liveBatch.appendChild(el('option', { value: '', text: '批次（未加载，点刷新批次）' }));
        const liveType = el('select', { id: 'liveCatalogTypeSelect', attrs: { 'aria-label': '课程类别' } });
        for (const [code, label] of [['TJKC', '推荐班课程'], ['XGXK', '通识选修课'], ['FANKC', '方案内课程'], ['QXKC', '全校课程']]) {
          liveType.appendChild(el('option', { value: code, text: label }));
        }
        liveType.value = 'XGXK';
        liveType.addEventListener('change', () => { liveType.dataset.userChosen = '1'; });
        const refreshBatchBtn = el('button', { className: 'btn small', type: 'button', text: '刷新批次', attrs: { id: 'refreshCatalogBatchButton', title: '重新读取批次列表，保留有效的批次和课型选择' } });
        refreshBatchBtn.addEventListener('click', () => this.loadCatalogLiveContext({ reason: 'manual', preserveSelection: true }));
        const liveCampusInfo = el('span', { id: 'liveCatalogCampusInfo', className: 'live-campus-info', text: '校区待查询' });
        const liveBtn = el('button', { className: 'btn primary', type: 'button', text: '从选课系统读取并保存', attrs: { id: 'readLiveCatalogButton' } });
        liveBtn.addEventListener('click', () => this.readCatalogFromSchool());
        const liveStatus = el('span', { className: 'muted', id: 'liveCatalogStatus', text: '正在检查选课系统状态…' });
        liveBar.append(liveCampusInfo, liveStatus, refreshBatchBtn, liveBatch, liveType);
        const syncButton = el('button', { className: 'btn', type: 'button', text: '查询本批次已选课', id: 'syncSelectedButton', title: '从学校只读查询已选课程与学分，更新课表、已选标记和冲突核对' });
        syncButton.addEventListener('click', async () => {
          const profileId = this.state?.activeProfileId;
          const batchCode = liveBatch.value;
          if (!profileId || !batchCode) return this.toast('请先登录并选择批次', true);
          syncButton.disabled = true;
          try {
            const summary = await api('/api/selected-courses/sync', 'POST', { profileId, batchCode });
            if (!liveStatus.isConnected || this.state?.activeProfileId !== profileId || batchCode !== liveBatch.value) return;
            const text = '本批次已选 ' + summary.count + ' 门，已知 ' + summary.credits + ' 学分'
              + (summary.unknown ? '，另有 ' + summary.unknown + ' 门学分未知' : '');
            this._setCatalogNotice({ source: 'selected', label: '已选课：', text, kind: 'ok' });
            this.renderCatalogRows(true);
          } catch (error) {
            if (liveStatus.isConnected && this.state?.activeProfileId === profileId && batchCode === liveBatch.value) {
              this.toast(error.message, true);
            }
          } finally { syncButton.disabled = false; }
        });
        liveBar.append(syncButton, liveBtn);
        liveBatch.addEventListener('change', () => {
          liveBatch.dataset.userChosen = '1';
          this.updateCatalogCampus(liveBatch.value);
          if (liveNotice.dataset.source === 'selected') liveNotice.replaceChildren();
        });

        const kwInput = el('input', { id: 'catKeywordInput', type: 'search', placeholder: '筛选课程号 / 班号 / 课程名 / 教师', attrs: { 'aria-label': '目录关键字筛选' } });
        const hideSel = el('input', { type: 'checkbox', id: 'catHideSelected' });
        const hideCon = el('input', { type: 'checkbox', id: 'catHideConflict' });
        const hideFull = el('input', { type: 'checkbox', id: 'catHideFull' });
        const planned = el('input', { type: 'checkbox', id: 'catPlannedOnly', checked: plannedOnly });
        const group = el('select', { id: 'catAcademicGroup', disabled: true, attrs: { 'aria-label': '培养方案分类与课程群' } }, [option('', '全部课程群')]);
        const available = el('input', { type: 'checkbox', id: 'catAvailableOnly', checked: !!academic });
        const addCheckedBtn = el('button', { className: 'btn small primary', type: 'button', text: '投入预设', title: '将勾选的教学班保存到所选预设，沿用预设学期和开抢时间', attrs: { id: 'addCheckedCatalogRowsButton' } });
        const sizeSelect = el('select', { attrs: { 'aria-label': '每页行数' } }, [
          option('10', '10 行/页'), option('20', '20 行/页'), option('50', '50 行/页'), option('100', '100 行/页'),
          option('all', '显示全部'), option('custom', '自定义行数'),
        ]);
        sizeSelect.value = '20';
        const customSizeInput = el('input', { id: 'catCustomPageSize', type: 'number', placeholder: '自定义', attrs: { min: '1', max: '100000', step: '1', 'aria-label': '自定义每页行数', title: '输入正整数自定义每页行数' } });
        const prevPageBtn = el('button', { className: 'btn small', type: 'button', text: '上一页', attrs: { 'data-page-prev': '1' } });
        const pageRange = el('span', { className: 'muted catalog-page-range' });
        const nextPageBtn = el('button', { className: 'btn small', type: 'button', text: '下一页', attrs: { 'data-page-next': '1' } });
        const pagerEl = el('div', { id: 'catalogPager', className: 'catalog-pager' }, [sizeSelect, customSizeInput, prevPageBtn, pageRange, nextPageBtn]);
        sizeSelect.addEventListener('change', () => {
          if (sizeSelect.value !== 'custom') customSizeInput.value = '';
          else customSizeInput.focus();
          pagerEl._applyPage?.(0);
        });
        customSizeInput.addEventListener('input', () => {
          const raw = customSizeInput.value.trim();
          const n = Number(raw);
          if (raw && Number.isInteger(n) && n >= 1) {
            sizeSelect.value = 'custom';
            pagerEl._applyPage?.(0);
          } else if (!raw && sizeSelect.value === 'custom') {
            sizeSelect.value = '20';
            pagerEl._applyPage?.(0);
          }
        });
        customSizeInput.addEventListener('change', () => {
          const n = Math.floor(Number(customSizeInput.value));
          if (customSizeInput.value.trim() && Number.isFinite(n) && n >= 1) {
            const limit = Math.min(n, 100000);
            customSizeInput.value = String(limit);
            sizeSelect.value = 'custom';
          } else {
            customSizeInput.value = '';
            if (sizeSelect.value === 'custom') sizeSelect.value = '20';
          }
          pagerEl._applyPage?.(0);
        });
        prevPageBtn.addEventListener('click', () => pagerEl._applyPage?.(Number(pagerEl.dataset.page || 0) - 1));
        nextPageBtn.addEventListener('click', () => pagerEl._applyPage?.(Number(pagerEl.dataset.page || 0) + 1));
        const presetSelectNode = this._catalogPresetSelectNode || (this._catalogPresetSelectNode = $('catalogPresetSelect'));
        const filterLeft = el('div', { className: 'cat-filter-left' }, [
          group,
          el('label', { className: 'check-label', title: '排除已修、已选、已满、不可选、已知时间冲突及超过剩余学分的班次，按目录快照判断' }, [available, el('span', { text: '只看可选' })]),
          this.state?.profile?.courses?.length && el('label', { className: 'check-label' }, [planned, el('span', { text: '只看清单课程' })]),
          el('label', { className: 'check-label' }, [hideSel, el('span', { text: '隐藏已选' })]),
          el('label', { className: 'check-label' }, [hideCon, el('span', { text: '隐藏冲突' })]),
          el('label', { className: 'check-label' }, [hideFull, el('span', { text: '隐藏已满' })]),
          kwInput, pagerEl, el('span', { id: 'catalogRowCount', className: 'muted' }),
        ]);
        const filterRight = el('div', { className: 'cat-filter-right' }, [presetSelectNode, addCheckedBtn]);
        const filterBar = el('div', { className: 'filter-inline catalog-filter-row' }, [filterLeft, filterRight]);
        kwInput.addEventListener('input', () => this.renderCatalogRows());
        for (const input of [group, available, planned, hideSel, hideCon, hideFull]) {
          input.addEventListener('change', () => this.renderCatalogRows());
        }

        const tableWrap = el('div', { className: 'catalog-table-wrap' });
        const table = el('table', { className: 'data-table catalog-table' });
        const selectAll = el('input', { id: 'catalogCheckAll', type: 'checkbox', disabled: true, title: '全选当前筛选结果（含其他页）', attrs: { 'aria-label': '全选当前筛选结果' } });
        const thead = el('thead', {}, [el('tr', {}, [
          el('th', { className: 'col-check' }, [selectAll]),
          el('th', { text: '课程 / 教师' }), el('th', { text: '课号 / 班号' }), el('th', { text: '学分' }),
          el('th', { text: '时间地点' }), el('th', { text: '人数/容量' }), el('th', { text: '批次/类别' }), el('th', { text: '状态' }),
        ])]);
        table.appendChild(thead);
        table.appendChild(el('tbody', { id: 'catalogRowsBody' }));
        tableWrap.appendChild(table);
        const gapGrid = el('div', { className: 'gap-grid' });
        const budget = el('span');
        const gaps = el('details', { id: 'catalogGaps', className: 'workspace-block', attrs: { hidden: '' } }, [
          el('summary', {}, [el('strong', { text: '按培养方案缺口选课' }), budget]), gapGrid,
        ]);
        $('academicProgressButton').closest('.workspace-block').after(gaps);
        const clearGroup = el('button', { type: 'button', className: 'btn small', text: '取消分类筛选' });
        const scope = el('div', { id: 'catalogScope', attrs: { hidden: '' } }, [el('strong'), clearGroup]);
        clearGroup.onclick = () => {
          group.value = '';
          group.focus();
          this.renderCatalogRows();
        };
        const results = el('div', { className: 'catalog-results' }, [
          el('div', { className: 'catalog-info' }, [
            el('div', { id: 'catalogIncompleteBanner' }),
          ]),
          filterBar, scope, tableWrap,
        ]);
        const liveNotice = el('div', { className: 'catalog-inline-notice', id: 'liveCatalogNotice', attrs: { role: 'status', 'aria-live': 'polite' } });
        liveBar.appendChild(liveNotice);
        const workspace = el('div', { className: 'catalog-workspace' }, [
          liveBar, sources, results,
        ]);
        $('catalogPage').append(workspace);
        const profileId = this.state?.activeProfileId;
        const setGroups = progress => {
          if (!group.isConnected || profileId !== this.state.activeProfileId) return;
          if (!progress?.nodes?.length || !normalizeTerm(progress.selectionTerm)) {
            group.title = '先查询学业完成情况，取得选课学期和课程群';
            return;
          }
          group.progress = progress;
          group.dataset.term = progress.selectionTerm;
          group.historical = academic?.historical || [];
          const current = this.getSelectedCoursesFor().filter(c => Rules.sameTerm(c.term, progress.currentTerm));
          const { rows } = Rules.buildAcademicPlan(progress.nodes, group.picked, new Set(current.map(c => c.courseNumber)));
          const all = option('*', '全部方案课程');
          all.codes = new Set(rows.flatMap(r => r.pool.map(c => c.courseNumber)));
          group.append(all);
          let column;
          for (const row of rows) {
            const item = option(row.id, '　'.repeat(row.depth) + row.name, row.id === academic?.groupId);
            item.codes = new Set(row.pool.map(c => c.courseNumber));
            group.append(item);
            if (!row.depth) {
              column = el('section');
              gapGrid.append(column);
            }
            const button = el('button', { type: 'button', className: row.depth > 1 ? 'gap-sub' : '', title: '只看这一类的可选教学班' }, [
              el('strong', { text: row.name }), el('b'), el('span'), el('small'),
            ]);
            button.onclick = () => {
              group.value = item.value;
              available.checked = true;
              this.renderCatalogRows();
            };
            column.append(button);
            item.button = button;
          }
          group.disabled = false;
          gaps.hidden = !rows.length;
          if (!academic) this.renderCatalogRows();
        };
        if (academic) {
          setGroups(academic.progress);
          this.selectedCatalogIds = academic.catalogId ? [academic.catalogId] : null;
        } else if (profileId) {
          api('/api/academic-progress?profileId=' + encodeURIComponent(profileId))
            .then(result => setGroups(result.progress)).catch(() => { group.title = '读取本档案的课程群失败'; });
        }
        $('catalogMaximize').textContent = '最大化';
        this.renderCatalogSourceList();
        this.renderCatalogRows();
        this.fetchCatalogSummaries().then(() => {
          if (workspace.isConnected) {
            this.renderCatalogSourceList();
            this.renderCatalogRows();
          }
        });
        this._catalogPageToken = {};
        this._catalogRuntimeSig = [this.state?.runtime?.running ? 1 : 0, this.state?.runtime?.login || '', this.state?.runtime?.page || ''].join('|');
        this.loadCatalogLiveContext({ reason: 'open', preserveSelection: false });
      },

      _fmtAcademicCredit(value) {
        if (typeof value === 'number' && Number.isFinite(value)) return String(Math.round(value * 100) / 100);
        return '未知';
      },

      academicTerms(progress) {
        return '在读学期 ' + (normalizeTerm(progress.currentTerm) || '未知') + ' · 选课学期 ' + (normalizeTerm(progress.selectionTerm) || '未知') +
          '　未考试课程可能计入学校已选。预计缺口按本学期已选全部通过计算。';
      },

      academicNodes(nodes, record) {
        if (!record) return nodes;
        // 114 仅按课号补充明细。汇总学分始终取学校值，未通过只提示本人核对重修。
        const passed = new Set(record.filter(c => c.courseNumber && c.status === '已通过').map(c => c.courseNumber));
        return nodes.map(node => ({ ...node, courses: node.courses?.map(c =>
          passed.has(c.courseNumber) ? { ...c, status: '已通过' } : c) ?? null }));
      },

      renderAcademicCategory(detail, passed, row, { plan, byId, candidates, selected, maxCredits, newPicks, describe, failedCodes, unmatchedPassed }) {
        const fmt = this._fmtAcademicCredit;
        const name = row.name || '未命名分类';
        let goal = row;
        // 无独立学分要求的知识群沿父链找最近的约束，异常循环最多走节点总数次。
        for (let i = 0; i < byId.size && goal.requiredCredits === 0 && byId.has(goal.parentId); i++) {
          goal = byId.get(goal.parentId);
        }
        detail.replaceChildren(el('h4', { text: [name, row.kind].filter(Boolean).join(' · ') }));
        detail.scrollTop = 0;
        const note = (text, className = 'muted') => detail.append(el('p', { className, text }));
        if (goal !== row) note('按上级「' + goal.name + '」要求，预计还差 ' + fmt(goal.remaining) + ' 分', 'ap-warn');
        else if (row.requiredCredits > 0 && row.earnedCredits >= row.requiredCredits) note('已修达到 ' + fmt(row.requiredCredits) + ' 分要求', 'ap-met');
        else if (goal.remaining === 0) note('预计达标，待成绩与选课结果确认', 'ap-met');
        else note('预计还差 ' + fmt(goal.remaining) + ' 分', 'ap-warn');
        const children = plan.rows.filter(child => child.parentId === row.id && child.depth === row.depth + 1);
        if (row.kind === '必修' && goal.remaining > 0 && row.poolCredits != null && goal === row) {
          const delta = Math.round((row.poolCredits - goal.remaining) * 100) / 100;
          const check = delta === 0 ? '刚好补齐' : delta < 0 ? '仍差 ' + (-delta) + ' 分' : '多出 ' + delta + ' 分，请核对必修范围';
          note('选课学期剩余必修候选 ' + fmt(row.poolCredits) + ' 分，' + check, delta === 0 ? 'ap-met' : 'ap-warn');
        }
        const list = (label, items, render = describe, target = detail) => {
          if (!items.length) return;
          target.append(el('strong', { text: label + ' · ' + items.length + ' 门' }),
            el('ul', {}, items.map(c => el('li', { text: render(c), title: [c.courseNumber, c.status && '学校状态 ' + c.status].filter(Boolean).join(' · ') }))));
        };
        passed.scrollTop = 0;
        passed.replaceChildren(el('h4', { text: '已修课程 · ' + name }),
          el('p', { className: 'ap-met', text: '学校已修 ' + fmt(row.earnedCredits) + ' 分 · 已核对 ' + row.passed.length + ' 门' }));
        if (!row.passed.length) passed.append(el('p', { className: 'muted', text: '暂无明确通过的课程明细，可用「核对 114 成绩」按课程号补充。' }));
        if (goal.remaining > 0 && candidates.length) {
          const codes = new Set(row.pool.map(c => c.courseNumber));
          const limited = maxCredits !== null;
          const { added } = Rules.quickPickCategory({ remaining: goal.remaining, picked: newPicks, currentTermSelected: selected, maxCredits,
            candidates: limited && maxCredits <= 0 ? [] : candidates.filter(c => codes.has(c.courseNumber)) });
          list('目录推荐', added, c => describe(c) + ' · ' + c.teachingClassId + ' ' + (c.teacherName || '') + ' ' + (c.teachingPlace || ''));
          if (!added.length) note('此目录未匹配到可推荐的班次');
          else note('按目录快照、首选和已知时间筛选。' + (limited ? '已核对本地上限。' : '选课学期上限尚未设置。'));
        }
        if (row.poolCredits == null) note('课程明细完整性或学分尚未确认，可选总分待核对', 'ap-warn');
        // 父节点的合计包含子树，分段时仅将直属课程留在父级。
        const sections = children.slice();
        if (children.length) {
          const own = { name: '本级课程' };
          for (const field of ['pool', 'picked', 'passed', 'enrolled', 'retakes']) {
            const childCodes = new Set(children.flatMap(child => child[field].map(c => c.courseNumber)));
            own[field] = row[field].filter(c => !childCodes.has(c.courseNumber));
          }
          if (own.pool.length || own.picked.length || own.passed.length || own.enrolled.length || own.retakes.length) sections.push(own);
        } else sections.push(row);
        for (const section of sections) {
          if (children.length) {
            const gap = section.requiredCredits > 0 ? ' · 预计还差 ' + fmt(section.remaining) + ' 分' : '';
            detail.append(el('h5', { text: section.name + gap }));
            if (!section.pool.length && !section.enrolled.length && !section.picked.length && !section.retakes.length) {
              note(section.passed.length ? '已修 ' + section.passed.length + ' 门，暂无其他候选' : '暂无课程明细');
            }
          }
          list('需重修', section.retakes);
          list('114 未通过，核对重修', [...section.pool, ...section.picked].filter(c => failedCodes.has(c.courseNumber)));
          list('在读已选', section.enrolled);
          list('预设首选', section.picked);
          list('培养方案候选（含下级）', section.pool);
          list(children.length ? section.name : '明确通过', section.passed, describe, passed);
        }
        list('114 已通过 · 分类待核对', unmatchedPassed, c => [c.category, c.group, describe(c)].filter(Boolean).join(' · '), passed);
        if (!row.courses?.length && !row.pool.length && !row.passed.length && !row.enrolled.length) note('此分类未返回课程清单');
        note('悬停课程查看课号与学校状态。开班和余量以实时目录为准。');
      },

      async loadPastTermCourses() {
        const profileId = this.state.activeProfileId;
        if (!profileId) return;
        const grades = this.pastTermGrades;
        const accountId = this.state.profile?.accountId;
        try {
          const { progress } = await api('/api/academic-progress?profileId=' + encodeURIComponent(profileId));
          if (grades !== this.pastTermGrades) return;
          const progressCourses = (progress?.nodes || []).flatMap(node => node.courses || []).filter(row => row.term && row.selected === true);
          const input = { grades, progressCourses, progress, profileId, accountId, excludeTerms: [progress?.selectionTerm] };
          const terms = new Set(win.PastTermCourses.build(input).map(item => item.term));
          const catalogs = [];
          for (const summary of this.state.catalogs || []) {
            if (!terms.has(normalizeTerm(summary.term))) continue;
            const id = summary.catalogId;
            const catalog = this.loadedCatalogs.get(id) || (await api('/api/catalogs/' + encodeURIComponent(id))).catalog;
            if (grades !== this.pastTermGrades) return;
            catalogs.push(catalog);
          }
          this.pastTermCourses = win.PastTermCourses.build({ ...input, catalogs });
          if (!this.pastTermCourses.length) this.toast('请先在学业情况查询历次成绩，或核对是否有过往学期课程');
        } catch (error) {
          if (grades === this.pastTermGrades) this.toast('读取过往课表失败：' + error.message, true);
        }
      },

      async openGradeHistory(program, showAudit) {
        const profileId = this.state?.activeProfileId;
        if (!profileId) return this.toast('请先新建或选择个人档案', true);
        const accountId = this.state.profile?.accountId;
        const status = el('p', { attrs: { role: 'status' }, text: '正在读取全部学期的成绩…' });
        const refresh = el('button', { className: 'btn', type: 'button', text: '重新读取', disabled: true });
        refresh.onclick = () => this.openGradeHistory(program, showAudit);
        this.openModal('历次成绩', [status], [refresh]);
        try {
          const { attempts } = await api('/api/grade-history', 'POST', { profileId });
          if (!status.isConnected || this.state.activeProfileId !== profileId || this.state.profile?.accountId !== accountId) return;
          this.pastTermCourses = [];
          this.pastTermGrades = attempts.map(({ term, courseCode, courseName, credits }) => ({ term, courseCode, courseName, credits }));
          status.textContent = '全部学期 · 共 ' + attempts.length + ' 条成绩';
          if (!attempts.length) return;
          const heads = ['学期', '课程号', '课程', '类别', '学分', '成绩', '通过情况'];
          const rows = attempts.map(item => {
            const values = [normalizeTerm(item.term) || item.term, item.courseCode, item.courseName, item.category,
              item.credits, item.score, item.passed == null ? '待核对' : item.passed ? '通过' : '未通过'];
            return el('tr', {}, values.map(value => el('td', { text: value ?? '—' })));
          });
          status.after(el('table', { className: 'data-table', id: 'gradeHistoryTable' }, [
            el('thead', {}, [el('tr', {}, heads.map(text => el('th', { text, attrs: { scope: 'col' } })))]),
            el('tbody', {}, rows),
          ]));
          if (!program) {
            status.textContent += '。如需核算，先在学分页选择培养方案再查询。';
            return;
          }
          if (attempts.some(item => typeof item.passed !== 'boolean' || !(item.credits > 0))) {
            status.textContent += '。部分成绩的通过情况或学分待核对，请核对后使用成绩文件核算。';
            return;
          }
          const calculate = el('button', { type: 'button', className: 'btn primary', text: '按方案 ' + program.programId + ' 核算' });
          calculate.onclick = () => {
            try {
              const record = { kind: 'student-academic-record', schemaVersion: 1, programId: program.programId, attempts };
              showAudit(win.PlannerPreview.parsePreview(win.CreditEngine.evaluateCreditAudit(program, record)));
              this.closeModal();
            } catch (error) { this.toast(error.message, true); }
          };
          refresh.after(calculate);
        } catch (error) {
          if (status.isConnected) status.textContent = error.message;
        } finally { refresh.disabled = false; }
      },

      async openAcademicDetails(options = {}) {
        const profileId = this.state?.activeProfileId;
        if (!profileId) return this.toast('请先新建或选择个人档案', true);
        const mode = typeof options === 'string' ? options : (options && options.mode) || 'auto';
        const archiveOnly = mode === 'local';
        const forceSchool = mode === 'school' || options === true;
        const initialText = archiveOnly ? '正在读取本机学业存档…' : (forceSchool ? '正在向学校查询最新学业数据…' : '正在读取学业数据（优先本机存档）…');
        const status = el('span', { id: 'academicProgressStatus', attrs: { role: 'status' }, text: initialText });
        const refresh = el('button', { id: 'academicRefreshButton', type: 'button', className: 'btn small', text: '重新读取', disabled: true, title: '主动查询学校最新学业数据；学校上次计算时间更新时才替换本地存档' });
        refresh.addEventListener('click', () => this.openAcademicDetails({ mode: 'school' }));
        const panel = el('section', { className: 'ap-plan' });
        this.openModal('学业完成与修读建议', [el('div', { className: 'ap-options' }, [refresh, status]), panel]);
        const live = () => panel.isConnected && this.state.activeProfileId === profileId;
        try {
          let result;
          let failure;
          if (archiveOnly) {
            result = await api('/api/academic-progress?profileId=' + encodeURIComponent(profileId));
          } else {
            try {
              const body = forceSchool ? { profileId, includeDetails: true } : { profileId, preferSaved: true, includeDetails: true };
              result = await api('/api/academic-progress', 'POST', body);
              if (!result.progress || result.ok === false) throw new Error(result.error || '未返回学业数据');
            } catch (error) {
              if (!live()) return;
              failure = error.message;
              status.className = 'ap-warn';
              result = await api('/api/academic-progress?profileId=' + encodeURIComponent(profileId));
            }
          }
          if (!live()) return;
          const { progress, savedAt, saveError } = result;
          const sourceLabel = archiveOnly || result.source === 'local'
            ? '本地存档（未重新查询学校）'
            : (failure ? '查询失败 · ' + failure + ' · 回退本地存档' : '已更新');
          status.textContent = [sourceLabel, saveError,
            savedAt && (archiveOnly || result.source === 'local' || failure ? '本地保存于 ' : '已保存到当前档案 ') + formatBeijingFull(savedAt),
            progress?.calculatedAt && '学校上次计算时间 ' + progress.calculatedAt].filter(Boolean).join('　');
          if (!progress) {
            panel.replaceChildren(el('p', { className: 'muted', text: archiveOnly ? '当前档案在本机还没有已保存的学业存档，可点「学业完成查询」或「重新读取」从学校获取。' : '未读取到学业存档数据。' }));
            return;
          }
          const fmt = this._fmtAcademicCredit;
          const remaining = Number.isFinite(progress.requiredCredits) && Number.isFinite(progress.earnedCredits)
            ? Math.max(0, Math.round((progress.requiredCredits - progress.earnedCredits) * 100) / 100) : null;
          const totals = [['总要求', progress.requiredCredits], ['已修', progress.earnedCredits], ['本学期已选', progress.currentCredits], ['待修（含在读）', remaining]];
          const summary = el('div', { className: 'ap-totals' }, totals.map(([label, value]) =>
            el('span', { text: label + ' ' }, [el('strong', { text: fmt(value) })])));
          if (!progress.nodes?.length) {
            panel.append(el('div', { className: 'ap-plan-info' }, [summary]));
            for (const c of progress.categories || []) panel.append(el('div', { text: c.name + '　要求 ' + fmt(c.requiredCredits) + '　已修 ' + fmt(c.earnedCredits) + '　已选 ' + fmt(c.currentCredits) }));
            panel.append(el('div', { text: '学校未返回分类明细，请核对学业查询详情页' }));
            return;
          }
          const matches = term => Rules.sameTerm(term, progress.selectionTerm);
          const presets = this.getPresetsList().filter(p => matches(p.term));
          const preset = el('select', { id: 'academicPreset', attrs: { 'aria-label': '选课学期预设' } }, [
            option('', presets.length ? '仅看学校进度' : '选课学期暂无匹配预设'),
            ...presets.map(p => option(p.presetId, p.name)),
          ]);
          if (presets.some(p => p.presetId === this.catalogPresetId)) preset.value = this.catalogPresetId;
          else if (presets.length === 1) preset.value = presets[0].presetId;
          const catalog = el('select', { id: 'academicCatalog', attrs: { 'aria-label': '推荐教学班的目录' } }, [option('', '仅看培养方案')]);
          const complete = c => c?.complete === true && !c.truncated && !c.incompleteReasons?.length && matches(c.term);
          for (const c of (this.state.catalogs || []).filter(complete)) {
            catalog.append(option(c.catalogId, [batchLabel(c.batchName, c.batchCode), c.typeName || c.teachingClassType, c.fetchedAt?.slice(0, 10)].filter(Boolean).join(' · ')));
          }
          const filter = el('select', { id: 'academicFilter', attrs: { 'aria-label': '筛选分类' } }, [
            option('', '全部分类'), option('必修', '必修'), option('知识群', '知识群'), option('已达标', '已达标'), option('缺口', '还有缺口'),
          ]);
          const file = el('input', { type: 'file', id: 'academicRecord', attrs: { accept: '.json', hidden: '' } });
          const read = el('button', { type: 'button', className: 'btn small', text: '核对 114 成绩', title: '选择本人的 student-academic-record v1，仅本次查看' });
          const browse = el('button', { type: 'button', id: 'academicBrowseButton', className: 'btn primary', text: '去目录选班' });
          const info = el('div', { className: 'ap-plan-info' });
          const table = el('div', { className: 'ap-scroll' });
          const detail = el('div', { className: 'ap-detail' });
          const passed = el('div', { className: 'ap-passed' });
          const notice = el('span', { className: 'muted', attrs: { role: 'status' } });
          panel.replaceChildren(info, el('div', { className: 'muted', text: this.academicTerms(progress) }),
            el('div', { className: 'ap-options' }, [filter, el('label', { text: '预设 ' }, [preset]), el('label', { text: '推荐班次 ' }, [catalog]), read, file, browse, notice]),
            el('div', { className: 'ap-columns' }, [table, detail, passed]));
          let candidates = [];
          let record = null;
          let activeId;
          const describe = c => (c.courseName || c.courseNumber) + '（' + fmt(c.credits ?? c.credit) + ' 分）';
          const redraw = () => {
            const activePreset = presets.find(p => p.presetId === preset.value);
            const targets = activePreset?.targets || [];
            const failedCodes = new Set((record || []).filter(c => c.courseNumber && c.status === '未通过').map(c => c.courseNumber));
            const known = this.getSelectedCoursesFor();
            // 目录和预设已按选课学期筛选。完整同步后即使结果为空，也优先采用同步清单。
            const synced = new Set(this.state.syncedSelectionBatches || []);
            const catalogBatch = this.state.catalogs?.find(c => c.catalogId === catalog.value)?.batchCode;
            const isSelected = c => c.selected === true || c.alreadySelected === true;
            const historical = targets.filter(t => isSelected(t) && !synced.has(t.batchCode || activePreset.batchCode));
            const availableRows = candidates.map(c => isSelected(c) && synced.has(c.batchCode || catalogBatch)
              ? { ...c, selected: false, alreadySelected: false } : c);
            const selected = known.filter(c => matches(c.term)).concat(historical, availableRows.filter(isSelected));
            const selectedCodes = new Set(selected.map(c => c.courseNumber).filter(Boolean));
            const settings = this.state.settings;
            const maxCredits = matches(settings.creditTerm) ? settings.termCreditLimit - settings.termCredits : null;
            // 学校汇总已含在读课程。下学期已选只免扣选课额度，仍可作为预设首选抵扣缺口。
            const sameSemester = matches(progress.currentTerm);
            const currentCodes = sameSemester ? selectedCodes : new Set(known
              .filter(c => Rules.sameTerm(c.term, progress.currentTerm)).map(c => c.courseNumber).filter(Boolean));
            const nodes = this.academicNodes(progress.nodes, record);
            const plan = Rules.buildAcademicPlan(nodes, targets, currentCodes);
            if (sameSemester) {
              for (const row of plan.rows) {
                for (const c of row.enrolled) selectedCodes.add(c.courseNumber);
              }
            }
            const newPicks = plan.picked.filter(t => !selectedCodes.has(t.courseNumber));
            const picked = el('details', {}, [el('summary', { text: '预选首选 ' + plan.picked.length + ' 门 · ' + fmt(plan.pickedCredits) + ' 分（去重，不含备选）' }),
              el('div', { text: plan.picked.map(describe).join('、') || '未选择预设' })]);
            info.replaceChildren(summary, picked);
            if (!normalizeTerm(progress.currentTerm) || !normalizeTerm(progress.selectionTerm) || known.some(c => !c.term || !c.courseNumber)) {
              info.append(el('div', { className: 'ap-warn', text: '学期或已选课号不完整，已选明细与预估学分待核对' }));
            }
            if (maxCredits !== null && preset.value) {
              const left = Math.round((maxCredits - newPicks.reduce((sum, t) => sum + t.credits, 0)) * 100) / 100;
              const amount = left < 0 ? '超出 ' + -left : '剩余 ' + left;
              info.append(el('span', { className: left < 0 ? 'ap-warn' : '', text: '选课学期 ' + amount + ' 分' }));
            }
            if (record) {
              const items = record.map(c => [c.category, c.group, describe(c), c.status === '未通过' ? '未通过，核对重修' : c.status, c.courseNumber || '缺课号'].filter(Boolean).join(' · '));
              info.append(el('details', {}, [el('summary', { text: '114 成绩参考 · ' + items.length + ' 条（仅本次）' }),
                el('ul', {}, items.map(text => el('li', { text }))) ]));
            }
            if (plan.unmatched.length) info.append(el('div', { className: 'ap-warn', text: '归类待核对，暂未抵扣分类缺口 · ' + plan.unmatched.map(describe).join('、') }));
            const head = ['分类与知识群', '要求', '已修', '已选', '首选', '预计还差'];
            const body = el('tbody');
            table.replaceChildren(el('table', {}, [el('thead', {}, [el('tr', {}, head.map(text => el('th', { text })))]), body]));
            const byId = new Map(plan.rows.map(r => [r.id, r]));
            const matched = new Set(plan.rows.flatMap(r => r.passed.map(c => c.courseNumber)));
            const unmatchedPassed = (record || []).filter(c => c.status === '已通过' && !matched.has(c.courseNumber));
            const rows = plan.rows.filter(r => {
              if (filter.value === '已达标') return r.requiredCredits > 0 && r.earnedCredits >= r.requiredCredits;
              if (filter.value === '缺口') return r.remaining > 0;
              if (filter.value === '知识群') return r.name?.includes('知识群');
              return !filter.value || r.kind === filter.value;
            });
            const initial = rows.find(r => r.id === activeId) || rows.find(r => r.kind === '必修' && r.remaining > 0) || rows[0];
            browse.disabled = !initial || !normalizeTerm(progress.selectionTerm);
            browse.title = browse.disabled ? '请核对选课学期和分类' : '在目录筛选当前分类和下级课程';
            browse.onclick = () => this.openCatalogPage(false, {
              progress: { ...progress, nodes }, groupId: activeId, catalogId: catalog.value, presetId: preset.value,
              historical: historical.map(t => ({ ...t, term: progress.selectionTerm, batchCode: t.batchCode || activePreset.batchCode })),
            });
            if (!initial) {
              detail.textContent = '此筛选下没有分类';
              passed.replaceChildren();
            }
            const levels = [];
            for (const row of plan.rows) {
              levels.length = row.depth + 1;
              levels[row.depth] = (levels[row.depth] || 0) + 1;
              row.sectionNumber = levels.join('.');
            }
            for (const row of rows) {
              const name = row.name || '未命名分类';
              const button = el('button', { type: 'button', text: name, attrs: { 'aria-pressed': 'false' } });
              button.prepend(el('span', { className: 'ap-level', text: row.sectionNumber, attrs: { 'aria-hidden': 'true' } }));
              const met = row.requiredCredits > 0 && row.earnedCredits >= row.requiredCredits;
              const gap = row.requiredCredits === 0 ? '按上级' : met ? '已达标' : fmt(row.remaining);
              const tr = el('tr', { className: row.depth === 0 ? 'ap-root' : row.depth === 1 ? 'ap-branch' : '' }, [el('td', {}, [button]),
                ...[row.requiredCredits, row.earnedCredits, row.currentCredits, row.pickedCredits].map(value => el('td', { text: fmt(value) })),
                el('td', { className: met ? 'ap-met' : row.remaining > 0 ? 'ap-warn' : '', text: gap })]);
              body.append(tr);
              tr.addEventListener('click', () => {
                activeId = row.id;
                browse.textContent = '去目录选班 · ' + row.pool.length + ' 门候选';
                table.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
                button.setAttribute('aria-pressed', 'true');
                this.renderAcademicCategory(detail, passed, row, { plan, byId, candidates: availableRows, selected, maxCredits, newPicks, describe, failedCodes, unmatchedPassed });
              });
              if (row === initial) button.click();
            }
          };
          filter.addEventListener('change', redraw);
          read.addEventListener('click', () => {
            if (!record) return file.click();
            record = null;
            read.textContent = '核对 114 成绩';
            redraw();
          });
          file.addEventListener('change', async () => {
            const source = file.files[0];
            file.value = '';
            if (!source) return;
            read.disabled = true;
            await this.readFileJson(source, data => {
              if (!live()) return;
              record = Rules.academicRecordCourses(data);
              read.textContent = '移除成绩参考';
              redraw();
            });
            read.disabled = false;
          });
          preset.addEventListener('change', redraw);
          catalog.addEventListener('change', async () => {
            const id = catalog.value;
            candidates = [];
            notice.textContent = id ? '读取目录…' : '';
            redraw();
            if (!id) return;
            try {
              const source = this.loadedCatalogs.get(id) || (await api('/api/catalogs/' + encodeURIComponent(id))).catalog;
              if (!live() || id !== catalog.value) return;
              if (!complete(source)) throw new Error('目录不完整或学期不符');
              candidates = source.rows;
              notice.textContent = '快照 ' + (source.fetchedAt || '').slice(0, 10);
              redraw();
            } catch (error) {
              if (live() && id === catalog.value) notice.textContent = error.message;
            }
          });
          redraw();
        } catch (error) {
          if (live()) status.textContent = '学业明细读取失败 · ' + error.message;
        } finally {
          if (live()) refresh.disabled = false;
        }
      },

      _setCatalogNotice({ source, label, text, kind = 'info', title = '' }) {
        const box = $('liveCatalogNotice');
        if (!box) return;
        box.classList.remove('is-error', 'is-ok', 'is-info');
        box.classList.add(kind === 'error' ? 'is-error' : (kind === 'ok' ? 'is-ok' : 'is-info'));
        box.dataset.source = source || '';
        box.setAttribute('role', kind === 'error' ? 'alert' : 'status');
        box.title = title || '';
        box.replaceChildren(el('strong', { text: label }), el('span', { text: String(text || '') }));
      },

      _catalogPageIsLive(statusEl, batchEl, pageToken, profileId) {
        return Boolean(
          statusEl && statusEl.isConnected && batchEl && batchEl.isConnected &&
          pageToken && pageToken === this._catalogPageToken &&
          (this.state?.activeProfileId || null) === profileId
        );
      },

      _handleCatalogAutoRefresh(runtime) {
        const batchSel = $('liveCatalogBatchSelect');
        const status = $('liveCatalogStatus');
        const rt = runtime || {};
        const sig = [rt.running ? 1 : 0, rt.login || '', rt.page || ''].join('|');
        const loginNowOk = rt.login === 'ok';
        const prevLoginOk = this._catalogPrevLoginOk === true;
        if (!batchSel || !batchSel.isConnected || !status || !status.isConnected) {
          this._catalogRuntimeSig = sig;
          this._catalogPrevLoginOk = loginNowOk;
          return;
        }
        const prevSig = this._catalogRuntimeSig || '';
        this._catalogRuntimeSig = sig;
        this._catalogPrevLoginOk = loginNowOk;
        if (sig === prevSig && prevLoginOk === loginNowOk) return;
        const loadedBatches = (this.liveCatalogContext && Array.isArray(this.liveCatalogContext.batches)) ? this.liveCatalogContext.batches.length : 0;
        const needsContext = batchSel.dataset.contextOk !== '1' || loadedBatches === 0;
        const loginJustReady = loginNowOk && !prevLoginOk;
        if (!(rt.running || loginNowOk) || (!needsContext && !loginJustReady)) return;
        this.loadCatalogLiveContext({ reason: 'auto-login', preserveSelection: true });
      },

      updateCatalogBatches(select, ctx, preserveSelection) {
        const batches = ctx.batches;
        const previous = select.value;
        const options = batches.map(b => {
          const state = b.typeCode === '01' ? '预选' : (b.typeCode === '02' ? '正选' : b.typeCode);
          const label = batchLabel(b.name, b.code) + (state ? ' [' + state + ']' : '')
            + (b.beginTime ? ' · ' + formatDateTime(b.beginTime) : '');
          return option(b.code, label);
        });
        const changed = options.length !== select.length || options.some((item, i) =>
          item.value !== select.options[i].value || item.textContent !== select.options[i].textContent);
        if (changed) select.replaceChildren(...options);
        const keep = preserveSelection || select.dataset.userChosen === '1';
        if (keep && batches.some(b => b.code === previous)) {
          if (changed) select.value = previous;
        } else {
          select.value = batches.some(b => b.code === ctx.currentBatchCode) ? ctx.currentBatchCode : batches[0].code;
        }
        this.updateCatalogCampus(select.value);
      },

      updateCatalogCampus(batchCode) {
        const campusInfo = $('liveCatalogCampusInfo');
        const ctx = this.liveCatalogContext || {};
        const batch = ctx.batches?.find(b => b.code === batchCode);
        const code = batch?.campus || ctx.campus || '';
        const name = batch?.campusName || (code === ctx.campus ? ctx.campusName : '') || '';
        campusInfo.textContent = name || (code ? '校区 ' + code : '校区待查询');
        campusInfo.title = code ? '校区代码 ' + code : campusInfo.textContent;
      },

      loadCatalogLiveContext(options = {}) {
        const opts = { ...options };
        opts._pageToken = this._catalogPageToken;
        opts._profileId = this.state?.activeProfileId || null;
        opts._statusEl = $('liveCatalogStatus');
        opts._batchEl = $('liveCatalogBatchSelect');
        opts._typeEl = $('liveCatalogTypeSelect');
        opts._refreshBtn = $('refreshCatalogBatchButton');
        const prevChain = this._catalogCtxChain || Promise.resolve();
        const run = prevChain.catch(() => {}).then(() => this._fetchCatalogLiveContext(opts));
        this._catalogCtxChain = run.catch(() => null);
        return run;
      },

      async _fetchCatalogLiveContext(opts) {
        const { _statusEl: status, _batchEl: batchSel, _typeEl: typeSel, _refreshBtn: refreshBtn } = opts;
        const pageToken = opts._pageToken;
        const profileId = opts._profileId;
        if (!status || !batchSel || !batchSel.isConnected) return { ok: false, skipped: true };
        if (!profileId) {
          if (status.isConnected && pageToken === this._catalogPageToken) {
            status.classList.add('red');
            status.textContent = '请先选择档案';
            this._setCatalogNotice({ source: 'profile', label: '档案：', text: '请先新建或选择个人档案', kind: 'error', title: '本地档案状态检查：未选择个人档案' });
          }
          return { ok: false, error: '缺少个人档案' };
        }
        if (!this._catalogPageIsLive(status, batchSel, pageToken, profileId)) return { ok: false, skipped: true };

        const isStale = () => !this._catalogPageIsLive(status, batchSel, pageToken, profileId);
        status.classList.remove('red');
        status.textContent = '正在读取批次…';
        this._setCatalogNotice({ source: 'context', label: '批次：', text: '正在读取批次列表（不保存目录）…', kind: 'info', title: 'POST /api/catalogs/context（只读批次上下文，不保存快照）' });
        if (refreshBtn && refreshBtn.isConnected) refreshBtn.disabled = true;
        try {
          const res = await api('/api/catalogs/context', 'POST', { profileId });
          if (isStale()) return { ok: false, skipped: true };
          const ctx = (res && res.context) || {};
          this.liveCatalogContext = ctx;
          if (Number.isFinite(ctx.clockOffsetMs) && Math.abs(ctx.clockOffsetMs) >= 5000) {
            this.toast('本机与学校时间相差约 ' + Math.round(Math.abs(ctx.clockOffsetMs) / 1000) + ' 秒，请核对预约时间', true);
          }
          const batches = Array.isArray(ctx.batches) ? ctx.batches : [];
          const prevType = typeSel ? typeSel.value : '';
          batchSel.dataset.contextOk = batches.length ? '1' : '0';
          if (!batches.length) {
            batchSel.replaceChildren(option('', '未读到批次（点刷新重试）'));
            status.classList.add('red');
            status.textContent = '未读到批次';
            this._setCatalogNotice({
              source: 'context', label: '批次：', text: '未读到可用批次，可点刷新批次重试',
              kind: 'error', title: 'POST /api/catalogs/context：接口成功但批次列表为 0 项',
            });
            this.toast('未读到可用批次，请点「刷新批次」重试', true);
            return { ok: false, batches, context: ctx };
          }
          this.updateCatalogBatches(batchSel, ctx, opts.preserveSelection);

          if (typeSel) {
            const prevTypeValid = prevType && Array.from(typeSel.options).some(o => o.value === prevType);
            const hintValid = ctx.hintType && Array.from(typeSel.options).some(o => o.value === ctx.hintType);
            if (opts.preserveSelection && prevTypeValid) typeSel.value = prevType;
            else if (typeSel.dataset.userChosen === '1' && prevTypeValid) typeSel.value = prevType;
            else if (hintValid) typeSel.value = ctx.hintType;
            else if (prevTypeValid) typeSel.value = prevType;
          }

          status.classList.remove('red');
          status.textContent = '已加载 ' + batches.length + ' 个批次';
          const notice = $('liveCatalogNotice');
          if (notice.dataset.source === 'context') notice.replaceChildren();
          return { ok: true, batches, context: ctx };
        } catch (e) {
          if (isStale()) return { ok: false, skipped: true };
          batchSel.dataset.contextOk = '0';
          const msg = (e && e.message) || String(e || '未知错误');
          const isNetwork = !e || !e.status;
          status.classList.add('red');
          status.textContent = '批次读取失败';
          if (isNetwork) {
            this._setCatalogNotice({
              source: 'local-service', label: '本地服务：',
              text: '本机服务未响应，请检查工作台服务',
              kind: 'error', title: `POST /api/catalogs/context · 无 HTTP 状态（本地网络异常）：${msg}`,
            });
            this.toast('批次列表读取失败：本机服务未响应', true);
          } else {
            const loginOkHint = this.state?.runtime?.login === 'ok' ? '（当前登录正常）' : '';
            this._setCatalogNotice({
              source: 'context', label: '批次：',
              text: `批次读取失败${loginOkHint}：${msg}`,
              kind: 'error', title: `POST /api/catalogs/context · HTTP ${e.status} · ${msg}（可点刷新批次重试）`,
            });
            this.toast(`批次列表读取失败：${msg}`, true);
          }
          return { ok: false, error: msg, status: e?.status || 0 };
        } finally {
          if (refreshBtn && refreshBtn.isConnected) refreshBtn.disabled = false;
        }
      },

      async readCatalogFromSchool() {
        const btn = $('readLiveCatalogButton');
        const status = $('liveCatalogStatus');
        const batchSel = $('liveCatalogBatchSelect');
        const typeSel = $('liveCatalogTypeSelect');
        if (this._catalogReadInFlight) {
          this.toast('正在读取目录，请等待当前批次完成', true);
          return { ok: false, busy: true };
        }
        if (!btn || !status || !batchSel) return { ok: false };
        const profileId = this.state?.activeProfileId || null;
        const pageToken = this._catalogPageToken;
        const aliveNow = () => this._catalogPageIsLive(status, batchSel, pageToken, profileId);
        this._catalogReadInFlight = true;
        btn.disabled = true;
        try {
          if (!profileId) {
            if (aliveNow()) {
              this._setCatalogNotice({ source: 'profile', label: '档案：', text: '请先选择个人档案', kind: 'error', title: '本地档案检查：未发起目录读取' });
              status.classList.add('red');
              status.textContent = '请先选择档案';
              this.toast('读取目录失败：请先选择个人档案', true);
            }
            return { ok: false, error: '缺少个人档案' };
          }

          let batchCode = (batchSel.value || '').trim();
          if (!batchCode || batchSel.dataset.contextOk !== '1') {
            status.textContent = '正在准备批次…';
            const pre = await this.loadCatalogLiveContext({ reason: 'before-read', preserveSelection: true });
            if (!aliveNow()) return { ok: false, skipped: true };
            if (pre && (pre.skipped || !pre.ok)) return { ok: false, error: pre?.error, fromContext: true, skipped: Boolean(pre?.skipped) };
            batchCode = (batchSel.value || '').trim();
          }

          if (!batchCode || batchSel.dataset.contextOk !== '1') {
            if (aliveNow()) {
              this._setCatalogNotice({
                source: 'batch-check', label: '批次：', text: '未获取到选课批次，未发起读取（请点刷新批次）',
                kind: 'error', title: '请刷新批次并选择要导入的批次',
              });
              status.classList.add('red');
              status.textContent = '未获取到批次';
              this.toast('未获取到选课批次，已取消读取（请点刷新批次）', true);
            }
            return { ok: false, noBatch: true };
          }

          const ctx = this.liveCatalogContext || {};
          const batch = (Array.isArray(ctx.batches) ? ctx.batches : []).find(b => b && b.code === batchCode);
          const typeCode = (typeSel && typeSel.value) || '';
          const body = {
            profileId, batchCode, batchName: batch?.name || '', teachingClassType: typeCode,
            campus: (batch && batch.campus) || ctx.campus || '',
          };
          status.classList.remove('red');
          this._setCatalogNotice({ source: 'read', label: '目录：', text: `正在读取批次 ${batchCode}（${typeCode}）…`, kind: 'info', title: `POST /api/catalogs/read · batchCode=${batchCode} · teachingClassType=${typeCode}` });

          const res = await api('/api/catalogs/read', 'POST', body);
          if (!aliveNow()) return { ok: false, skipped: true };
          if (Array.isArray(res.items)) this.catalogsCache = res.items;
          const catalog = res.catalog;
          if (catalog && res.catalogId) this.loadedCatalogs.set(res.catalogId, catalog);
          if (res.catalogId) this.selectedCatalogIds = [res.catalogId];
          if (!await this.applyBackendResult(res, profileId, 'catalogs')) return { ok: false, skipped: true };

          const count = catalog && Array.isArray(catalog.rows) ? catalog.rows.length : 0;
          const incomplete = catalog && catalog.complete === false;
          const savedCode = (catalog && catalog.batchCode) || batchCode;
          if (aliveNow()) {
            if ($('catalogSourceList')) {
              this.renderCatalogSourceList();
              this.renderCatalogRows();
            }
            status.classList.remove('red');
            this._setCatalogNotice({
              source: 'read', label: '目录：', text: `已保存批次 ${savedCode}：${count} 个教学班 · ${incomplete ? '不完整' : '完整'}（可继续换批导入）`,
              kind: 'ok', title: `POST /api/catalogs/read · 已保存快照 ${res.fileName || ''} · ${incomplete ? '快照不完整' : '完整快照'}`,
            });
            this.toast(`已保存批次 ${savedCode} 的 ${count} 个教学班`);
            // 目录查询已取得批次。手动刷新或换批后，迟到的目录响应不能覆盖新选择。
            if (this.liveCatalogContext === ctx && batchSel.dataset.contextOk === '1' &&
                Array.isArray(res.batches) && res.batches.some(b => b.code === batchSel.value)) {
              this.liveCatalogContext = { ...ctx, batches: res.batches };
              this.updateCatalogBatches(batchSel, this.liveCatalogContext, true);
              status.textContent = '已加载 ' + res.batches.length + ' 个批次';
            }
          }
          return { ok: true, catalog, res };
        } catch (e) {
          const msg = (e && e.message) || String(e || '未知错误');
          if (aliveNow()) {
            status.classList.add('red');
            status.textContent = '目录读取失败';
            this._setCatalogNotice({
              source: !e || !e.status ? 'local-service' : 'read', label: '目录：', text: `目录读取失败：${msg}`,
              kind: 'error', title: `POST /api/catalogs/read · ${e && e.status ? 'HTTP ' + e.status : '本地网络异常'} · 未保存快照：${msg}`,
            });
            this.toast(`目录读取失败：${msg}`, true);
          }
          return { ok: false, error: msg };
        } finally {
          this._catalogReadInFlight = false;
          if (btn && btn.isConnected) btn.disabled = false;
        }
      },

      handleCatalogSnapshotImport(raw, plannedOnly) {
        // 先用共享校验器解析完整目录（用于严格导入），不完整快照走快照预览与原因展示
        let localError = '';
        let summaryText = '';
        try {
          const parsed = Rules.parseCatalog(raw);
          summaryText = `完整目录校验通过：可识别 ${parsed.length} 个教学班（含类别/批次/实验班字段）。`;
        } catch (e) {
          localError = e.message || String(e);
          summaryText = '目录校验失败：' + localError + '。可点「临时查看」核对内容。';
        }
        const body = [];
        body.push(el('div', { className: localError ? 'banner-note warn' : 'banner-note', text: summaryText }));
        if (raw && raw.kind === 'course-catalog') {
          body.push(el('p', { text: `学期 ${normalizeTerm(raw.term) || '—'} ｜ 批次 ${raw.batchCode || '—'} ｜ 类别 ${raw.teachingClassType || '—'} ｜ ${raw.complete === true ? '完整' : '完整性待核对'}` }));
          if (Array.isArray(raw.incompleteReasons) && raw.incompleteReasons.length) {
            body.push(el('p', { className: 'red', text: '不完整原因：' + raw.incompleteReasons.join('；') }));
          }
        }

        const tempBtn = el('button', { className: 'btn', type: 'button', text: '临时查看', title: '只在本次会话中浏览，不保存到档案' });
        tempBtn.addEventListener('click', () => {
          const snap = (raw && Array.isArray(raw.rows)) ? raw : { schemaVersion: 1, kind: 'course-catalog', fetchedAt: new Date().toISOString(), term: raw?.term || '', batchCode: raw?.batchCode || 'IMPORTED', teachingClassType: raw?.teachingClassType || raw?.type || '', complete: !localError, incompleteReasons: localError ? [localError] : [], rows: Array.isArray(raw) ? raw : (raw?.rows || raw?.dataList || []) };
          const temp = JSON.parse(JSON.stringify(snap));
          temp.catalogId = 'local-import-' + Date.now().toString(36);
          this.localCatalogs.push(temp);
          (this.selectedCatalogIds ??= []).push(temp.catalogId);
          this.openCatalogPage(plannedOnly);
        });
        body.push(el('div', { className: 'btn-bar' }, [tempBtn]));

        const confirmLabel = el('label', { className: 'check-label' });
        const cb = el('input', { type: 'checkbox' });
        confirmLabel.appendChild(cb);
        confirmLabel.appendChild(el('span', { text: '我已核对快照内容和完整性' }));
        const saveBtn = el('button', { className: 'btn primary', type: 'button', text: '保存到当前档案', disabled: true });
        cb.addEventListener('change', () => { saveBtn.disabled = !cb.checked; });
        saveBtn.addEventListener('click', async () => {
          const profileId = this.state?.activeProfileId || null;
          if (!profileId) { this.toast('请先新建或选择一个个人档案再保存目录快照', true); return; }
          saveBtn.disabled = true;
          try {
            try { await api('/api/catalogs/import/preview', 'POST', { payload: raw, profileId }); } catch (e) { if (e.status !== 404 && e.status !== 405) throw e; }
            const res = await api('/api/catalogs/import', 'POST', { payload: raw, confirm: true, profileId });
            if (!await this.applyBackendResult(res, profileId, 'catalogs')) return;
            (this.selectedCatalogIds ??= []).push(res.catalogId);
            this.toast('目录快照已保存');
            this.openCatalogPage(plannedOnly);
          } catch (e) {
            saveBtn.disabled = false;
            this.toast(`目录快照保存失败：${e.message}`, true);
          }
        });
        body.push(confirmLabel);

        const backBtn = el('button', { className: 'btn', type: 'button', text: '返回目录' });
        backBtn.addEventListener('click', () => this.closeModal());
        this.openModal('目录快照导入预览', body, [backBtn, saveBtn]);
      },

      async exportCatalog(summary) {
        const profileId = this.state.activeProfileId;
        const path = '/api/catalogs/' + encodeURIComponent(summary.id);
        try {
          const { fileName, catalog } = await api(path + '/export');
          if (this.state.activeProfileId === profileId) downloadFn(fileName, JSON.stringify(catalog, null, 2) + '\n');
        } catch (error) { this.toast(error.message, true); }
      },

      async deleteCatalogs(summaries, button) {
        const profileId = this.state.activeProfileId;
        const scope = button.id === 'deleteAllCatalogs' ? '全部 ' + summaries.length + ' 份目录快照（含未勾选项）' : '目录快照 ' + summaries[0].fileName;
        if (!confirmFn('确定删除当前档案中的' + scope + '？')) return;
        button.disabled = true;
        const ids = new Set(summaries.map(s => s.id));
        const catalogIds = summaries.filter(s => !s._local).map(s => s.id);
        try {
          if (catalogIds.length) {
            const result = await api('/api/catalogs/batch-delete', 'POST', { profileId, catalogIds, confirm: true });
            if (this.state.activeProfileId !== profileId) return;
            this.catalogsCache = result.items;
            this.state.catalogs = result.items;
          }
          this.localCatalogs = this.localCatalogs.filter(cat => !ids.has(cat.catalogId));
        } catch (error) {
          await this.fetchCatalogSummaries();
          if (this.state.activeProfileId !== profileId) return;
          for (const source of this.getCatalogSummaries()) ids.delete(source.id);
          this.toast(error.message, true);
        }
        for (const id of ids) this.loadedCatalogs.delete(id);
        for (const [key, meta] of this._catKnownRows) {
          if (!ids.has(meta.source.id)) continue;
          this.catalogCheckedKeys.delete(key);
          this._catKnownRows.delete(key);
        }
        this.renderCatalogSourceList();
        await this.renderCatalogRows();
      },

      renderCatalogSourceList() {
        const box = $('catalogSourceList');
        if (!box) return;
        const summaries = this.getCatalogSummaries();
        const ids = summaries.map(s => s.id);
        if (this.selectedCatalogIds) this.selectedCatalogIds = this.selectedCatalogIds.filter(id => ids.includes(id));
        else if (ids.length) this.selectedCatalogIds = ids.slice();
        const all = $('selectAllCatalogs');
        const removeAll = $('deleteAllCatalogs');
        removeAll.disabled = all.disabled = !ids.length;
        removeAll.onclick = () => this.deleteCatalogs(summaries, removeAll);
        all.onchange = () => {
          this.selectedCatalogIds = all.checked ? ids.slice() : [];
          this.renderCatalogSourceList();
          this.renderCatalogRows();
        };
        const count = el('div', { className: 'muted' });
        const updateCount = () => {
          const n = this.selectedCatalogIds?.length || 0;
          count.textContent = `已选 ${n}/${ids.length} 份快照`;
          all.checked = n > 0 && n === ids.length;
          all.indeterminate = n > 0 && n < ids.length;
        };
        updateCount();
        const nodes = [count];
        for (const s of summaries) {
          const item = el('div', { className: 'catalog-source-item' });
          const cb = el('input', { type: 'checkbox', checked: this.selectedCatalogIds.includes(s.id), attrs: { 'data-catalog-source': s.id } });
          cb.addEventListener('change', () => {
            if (cb.checked) { if (!this.selectedCatalogIds.includes(s.id)) this.selectedCatalogIds.push(s.id); }
            else this.selectedCatalogIds = this.selectedCatalogIds.filter(x => x !== s.id);
            updateCount();
            this.renderCatalogRows();
          });
          const label = el('label', { title: s.batchCode }, [cb, el('span', { text: `${s._local ? '[本地演练] ' : ''}${batchLabel(s.batchName, s.batchCode)} · ${s.typeName || s.teachingClassType || ''} · ${normalizeTerm(s.term)}（${s.rowCount ?? s.total ?? '?'} 行）` })]);
          item.appendChild(label);
          if (s.complete && !s.truncated && !s.incompleteReasons?.length) {
            item.appendChild(el('span', { className: 'pill ok', text: '完整' }));
          } else {
            const reason = (s.incompleteReasons || []).join('；') || (s.truncated ? '目录截断' : '完整性未确认');
            item.appendChild(el('details', {}, [el('summary', { className: 'pill warn', text: '不完整 · 查看原因' }), el('div', { text: reason })]));
          }
          if (!s._local) {
            const save = el('button', { className: 'btn tiny', type: 'button', text: '导出', title: s.fileName });
            const remove = el('button', { className: 'btn tiny danger-soft', type: 'button', text: '删除', title: s.fileName });
            save.onclick = () => this.exportCatalog(s);
            remove.onclick = () => this.deleteCatalogs([s], remove);
            item.append(save, remove);
          }
          nodes.push(item);
        }
        box.replaceChildren(...nodes);
      },

      updateCatalogSelection(rows) {
        const selectable = rows.filter(({ cand }) => cand && !cand.alreadySelected);
        const checked = selectable.reduce((n, row) => n + Number(this.catalogCheckedKeys.has(row.key)), 0);
        const all = $('catalogCheckAll');
        all.disabled = !selectable.length;
        all.checked = selectable.length > 0 && checked === selectable.length;
        all.indeterminate = checked > 0 && checked < selectable.length;
        const hidden = this.catalogCheckedKeys.size - checked;
        $('catalogRowCount').textContent = `${rows.length} 行 · 已勾选 ${this.catalogCheckedKeys.size}${hidden ? '（筛选外 ' + hidden + '）' : ''}`;
        const hasAddableChecked = Array.from(this.catalogCheckedKeys).some((key) => {
          const meta = this._catKnownRows && this._catKnownRows.get(key);
          return meta && meta.cand && !meta.cand.alreadySelected;
        });
        const addButton = $('addCheckedCatalogRowsButton');
        addButton.disabled = !hasAddableChecked || !!addButton.dataset.saving;
      },

      renderCatalogGaps(group, plan, classes, left) {
        const fmt = this._fmtAcademicCredit;
        const limit = this.state.settings.termCreditLimit;
        const budget = $('catalogGaps').querySelector('summary span');
        budget.textContent = '预选 ' + fmt(plan.pickedCredits) + ' 分';
        if (Number.isFinite(left)) {
          const allowance = left < 0 ? '超出 ' + fmt(-left) : '还可选 ' + fmt(left);
          budget.textContent += ' · ' + allowance + ' 分 / 上限 ' + limit;
        } else if (left !== null) budget.textContent += ' · 剩余额度待核对';
        const scope = $('catalogScope');
        scope.hidden = !group.value;
        scope.firstChild.textContent = '全部方案课程';
        for (const [index, row] of plan.rows.entries()) {
          const item = group.options[index + 2];
          const button = item.button;
          const active = item.selected;
          const changed = button.getAttribute('aria-pressed') !== String(active);
          button.setAttribute('aria-pressed', active);
          const gap = row.remaining === null ? '缺口待核对' : row.remaining === 0 ? '预计达标' : '还差 ' + row.remaining + ' 分';
          const [name, remaining, progress, count] = button.children;
          remaining.textContent = gap;
          remaining.classList.toggle('met', row.remaining === 0);
          progress.textContent = '要求 ' + fmt(row.requiredCredits) + ' · 已修 ' + fmt(row.earnedCredits) + ' · 已选 ' + fmt(row.currentCredits) + ' · 预选 ' + fmt(row.pickedCredits);
          const sections = new Set();
          let courses = 0;
          for (const code of item.codes) {
            if (!classes.has(code)) continue;
            courses++;
            for (const key of classes.get(code)) sections.add(key);
          }
          count.textContent = '可选 ' + courses + ' 门 / ' + sections.size + ' 班';
          if (active) {
            scope.firstChild.textContent = name.textContent + ' · ' + gap + ' · ' + count.textContent;
            if (changed && $('catalogGaps').open) button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          }
        }
      },

      async renderCatalogRows(keepPosition = false) {
        const tbody = $('catalogRowsBody');
        if (!tbody) return;
        const seq = (this._catRenderSeq = (this._catRenderSeq || 0) + 1);
        const summaries = this.getCatalogSummaries().filter(s => this.selectedCatalogIds?.includes(s.id));
        const metaList = [];
        for (const s of summaries) {
          let cat = null;
          if (s._local) cat = this.localCatalogs.find(c => c.catalogId === s.catalogId) || null;
          else if (this.loadedCatalogs.has(s.id)) cat = this.loadedCatalogs.get(s.id);
          else {
            try {
              const res = await api(`/api/catalogs/${encodeURIComponent(s.id)}`);
              if (seq !== this._catRenderSeq || !tbody.isConnected) return;
              cat = res.catalog || res;
              if (cat && cat.rows) this.loadedCatalogs.set(s.id, cat);
            } catch (e) {
              cat = null;
              metaList.push({ error: `快照 ${batchLabel(s.batchName, s.id)} 读取失败：${e.message}` });
            }
          }
          if (cat && Array.isArray(cat.rows)) {
            metaList.push({ cat, source: s });
          }
        }
        if (seq !== this._catRenderSeq || !tbody.isConnected) return;

        const bannerBox = $('catalogIncompleteBanner');
        const incompleteNotes = [];
        const errorNotes = [];
        for (const m of metaList) {
          if (m.error) { errorNotes.push(m.error); continue; }
          const { cat, source } = m;
          if (cat.complete === false || cat.truncated || (cat.incompleteReasons && cat.incompleteReasons.length)) {
            const reasons = (cat.incompleteReasons || []).filter(Boolean).join('；') || (cat.truncated ? '目录截断' : '完整性未确认');
            incompleteNotes.push(`${batchLabel(cat.batchName || source.batchName, cat.batchCode)}：${reasons}`);
          }
        }
        const bannerNodes = [];
        if (incompleteNotes.length) bannerNodes.push(el('details', { className: 'banner-note warn' }, [
          el('summary', { text: `${incompleteNotes.length} 份快照不完整，可能缺少教学班。展开查看原因` }),
          ...incompleteNotes.map(text => el('div', { text })),
        ]));
        if (errorNotes.length) bannerNodes.push(el('div', { className: 'banner-note bad', text: errorNotes.join(' ｜ ') }));
        if (bannerBox) bannerBox.replaceChildren(...bannerNodes);

        const kw = String($('catKeywordInput')?.value || '').trim().toLowerCase();
        const hideSel = !!$('catHideSelected')?.checked;
        const hideCon = !!$('catHideConflict')?.checked;
        const hideFull = !!$('catHideFull')?.checked;
        const academic = $('catAcademicGroup');
        const codes = academic.selectedOptions[0]?.codes;
        const availableOnly = $('catAvailableOnly').checked;
        const progress = academic.progress;
        const synced = new Set(this.state.syncedSelectionBatches || []);
        const selected = this.getSelectedCoursesFor();
        if (progress) selected.push(...academic.historical.filter(t => !synced.has(t.batchCode)));
        const preset = this.getPresetsList().find(p => p.presetId === this.catalogPresetId);
        const targets = preset ? preset.targets.filter(c => !c.fallbackForOrder).map(c => ({ ...c, term: c.term || preset.term })) : [];
        const currentCodes = new Set(selected.filter(c => Rules.sameTerm(c.term, progress?.currentTerm)).map(c => c.courseNumber));
        const plan = progress && Rules.buildAcademicPlan(progress.nodes,
          targets.filter(c => Rules.sameTerm(c.term || progress.selectionTerm, progress.selectionTerm)), currentCodes);
        const done = new Set(plan?.rows.flatMap(r => [...r.passed, ...r.enrolled].map(c => c.courseNumber)));
        const classes = new Map();
        const settings = this.state.settings;
        const plannedCredits = new Map();
        if (settings.creditTerm) {
          for (const c of targets) {
            if (!Rules.sameTerm(c.term || academic.dataset.term, settings.creditTerm)) continue;
            if (selected.some(s => s.courseNumber === c.courseNumber && Rules.sameTerm(s.term, settings.creditTerm))) continue;
            const credits = Number(c.credits ?? c.credit);
            plannedCredits.set(c.courseNumber || c.teachingClassId, credits > 0 ? credits : NaN);
          }
        }
        const left = settings.termCreditLimit > 0 && Number.isFinite(settings.termCredits)
          ? settings.termCreditLimit - settings.termCredits - [...plannedCredits.values()].reduce((sum, value) => sum + value, 0) : NaN;
        // 同一轮筛选只解析一次已选与预设首选时间。
        const occupied = [...selected, ...targets].map(c => ({
          term: normalizeTerm(c.term),
          courseNumber: c.courseNumber, meetings: Rules.meetingsOfTarget(c).meetings,
        }));
        const unavailable = (cand, term, inTerm) => {
          if (cand.alreadySelected) return '已选';
          if (inTerm && done.has(cand.courseNumber)) return '已修或已选';
          if (cand.isFull) return '已满';
          if (cand.isConflict) return '冲突';
          if (cand.hasTest && !cand.testClasses.length) return '缺实验班';
          if (!cand.canSelect || cand.disabled) return '不可选';
          if (Rules.sameTerm(term, settings.creditTerm) && (left <= 0 || cand.creditNum > left + 0.001)) return '超学分';
          const semester = normalizeTerm(term);
          for (const c of occupied) {
            if (!semester || c.term !== semester) continue;
            if (c.courseNumber && c.courseNumber === cand.courseNumber) return '同课';
            if (Rules.findTimeConflict(cand.meetings, c.meetings)) return '时间冲突';
          }
          return '';
        };

        const plannedKeys = $('catPlannedOnly')?.checked
          ? new Set(this.state.profile.courses.map(c => Rules.courseKey(c.name, c.credits)))
          : null;
        const groups = new Map();
        const eligibleKeys = codes || availableOnly ? new Set() : null;
        for (const m of metaList) {
          if (!m.cat) continue;
          const { cat, source } = m;
          // 同一快照内的各个平行班仍可独立勾选，跨快照按对应特征合并展示。
          const occurrences = new Map();
          for (const r of cat.rows) {
            const cand = Rules.normalizeCandidateRow({
              ...r, canSelect: r.canSelect === 1 ? true : r.canSelect ?? undefined,
              teachingClassType: r.teachingClassType || r.queryType || cat.teachingClassType,
              typeCode: r.typeCode || cat.typeCode,
              campus: r.campus || cat.campus || source.campus || '',
              isMajor: r.isMajor !== undefined && r.isMajor !== null && r.isMajor !== '' ? r.isMajor : (cat.isMajor ?? source.isMajor),
              beginTime: r.beginTime || cat.beginTime || cat.batchBeginTime || source.beginTime || '',
              endTime: r.endTime || cat.endTime || source.endTime || '',
              serverTime: r.serverTime || cat.serverTime || source.serverTime || '',
            });
            if (!cand.batchCode) cand.batchCode = r.batchCode || cat.batchCode || '';
            const ctxTerm = r.term || cat.term || source.term || '';
            if (cand.capacityKnown && cand.peopleKnown && Number(cand.people) >= Number(cand.capacity)) cand.isFull = true;
            if (synced.has(cand.batchCode)) {
              cand.alreadySelected = selected.some(c => c.batchCode === cand.batchCode && c.teachingClassId === cand.id &&
                (!normalizeTerm(c.term) || Rules.sameTerm(c.term, ctxTerm)));
            }
            const key = `${ctxTerm}|${cand.batchCode}|${cand.id}|${source.id}|${cand.testTeachingClassId}`;
            const testId = this._catKnownRows.get(key)?.testId || '';
            const signature = catalogCourseKey(cand, ctxTerm, source._local);
            const index = occurrences.get(signature) || 0;
            occurrences.set(signature, index + 1);
            const group = signature + index;
            const meta = {
              cand, cat, source, testId, group,
              catalogComplete: !(cat.complete === false || cat.truncated || (Array.isArray(cat.incompleteReasons) && cat.incompleteReasons.length)),
            };
            this._catKnownRows.set(key, meta);
            if (cand.alreadySelected) this.catalogCheckedKeys.delete(key);
            const inTerm = Rules.sameTerm(ctxTerm, academic.dataset.term);
            const reason = unavailable(cand, ctxTerm, inTerm);
            if (plan && inTerm && !reason) {
              if (!classes.has(cand.courseNumber)) classes.set(cand.courseNumber, new Set());
              classes.get(cand.courseNumber).add(group);
            }
            if (codes && (!inTerm || !codes.has(cand.courseNumber))) continue;
            if (availableOnly && reason) continue;
            eligibleKeys?.add(key);
            if (plannedKeys && !plannedKeys.has(Rules.courseKey(cand.courseName, cand.creditNum))) continue;
            if (hideSel && cand.alreadySelected) continue;
            if (hideCon && (cand.isConflict || reason === '时间冲突')) continue;
            if (hideFull && cand.isFull) continue;
            if (kw && !(`${cand.courseNumber} ${cand.id} ${cand.courseName} ${cand.teacherName}`.toLowerCase().includes(kw))) continue;
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push({ key, cand, cat, group, reason });
          }
        }
        if (plan) this.renderCatalogGaps(academic, plan, classes, Rules.sameTerm(progress.selectionTerm, settings.creditTerm) ? left : null);

        // 搜索或切换快照后，同一课程仍只能勾选一个来源。
        const checkedByGroup = new Map();
        for (const key of this.catalogCheckedKeys) {
          if (eligibleKeys && !eligibleKeys.has(key)) this.catalogCheckedKeys.delete(key);
          else checkedByGroup.set(this._catKnownRows.get(key)?.group, key);
        }
        const checkRow = ({ group, key, cand }, checked) => {
          const previous = checkedByGroup.get(group);
          if (checked && !cand.alreadySelected) {
            if (previous !== key) this.catalogCheckedKeys.delete(previous);
            this.catalogCheckedKeys.add(key);
            checkedByGroup.set(group, key);
          } else if (previous === key) {
            this.catalogCheckedKeys.delete(key);
            checkedByGroup.delete(group);
          }
        };
        const rowsToRender = [];
        for (const [group, choices] of groups) {
          const current = choices.find(row => row.key === checkedByGroup.get(group)) || choices.reduce((best, row) =>
            Date.parse(row.cat.fetchedAt) > Date.parse(best.cat.fetchedAt) ? row : best);
          rowsToRender.push({ ...current, choices });
        }

        const selectAll = $('catalogCheckAll');
        const setChecked = checked => {
          for (const row of rowsToRender) checkRow(row, checked);
          for (const cb of tbody.querySelectorAll('[data-cat-row]')) {
            cb.checked = checked && !cb.disabled;
            cb.closest('tr').classList.toggle('row-selected', cb.checked);
          }
          this.updateCatalogSelection(rowsToRender);
        };
        selectAll.onchange = () => setChecked(selectAll.checked);
        $('addCheckedCatalogRowsButton').onclick = () => this.addCheckedCatalogRowsToPreset();
        this.updateCatalogSelection(rowsToRender);
        const renderRow = row => {
          const { key, cand, cat, choices } = row;
          const tr = el('tr', { className: this.catalogCheckedKeys.has(key) ? 'row-selected' : '' });
          const cbTd = el('td');
          const cb = el('input', {
            type: 'checkbox', checked: !cand.alreadySelected && this.catalogCheckedKeys.has(key),
            disabled: !!cand.alreadySelected,
            title: cand.alreadySelected ? '已选课程不可投入预设' : '',
            attrs: { 'data-cat-row': key, 'aria-label': `选择 ${cand.courseName} ${cand.id} ${cand.testTeachingClassId}` },
          });
          cb.addEventListener('change', () => {
            checkRow(row, cb.checked);
            tr.classList.toggle('row-selected', cb.checked);
            this.updateCatalogSelection(rowsToRender);
          });
          cbTd.appendChild(cb);
          tr.appendChild(cbTd);
          tr.appendChild(el('td', {}, [el('strong', { text: cand.courseName }), el('div', { className: 'muted', text: cand.teacherName })]));
          tr.appendChild(el('td', { className: 'mono' }, [
            el('div', { text: cand.courseNumber }), el('div', { className: 'muted', text: cand.id }),
          ]));
          tr.appendChild(el('td', { text: cand.credit === '' ? '—' : String(cand.credit) }));
          const timeTd = el('td');
          timeTd.appendChild(el('div', { text: cand.teachingPlace || '—' }));
          if (!cand.timeOk && cand.teachingPlace) timeTd.appendChild(el('div', { className: 'red', text: '时间需人工复核' }));
          tr.appendChild(timeTd);
          const peopleText = cand.peopleKnown ? cand.people : '人数待核实';
          const capText = cand.capacityKnown === false ? '-' : (cand.capacity || cand.capacityText || '-');
          tr.appendChild(el('td', { text: `${peopleText}/${capText}` }));
          const batch = batchLabel(cat.batchName, cand.batchCode);
          const batchCell = el('td', { title: cand.batchCode, text: batch });
          batchCell.appendChild(el('div', { className: 'muted', text: cat.typeName || cand.teachingClassType }));
          if (choices.some(({ cand: c }) => c.id !== cand.id || c.batchCode !== cand.batchCode || c.courseNumber !== cand.courseNumber || c.teachingClassType !== cand.teachingClassType)) {
            const source = el('select', { attrs: { 'aria-label': '选择目录来源 ' + cand.courseName } });
            for (const choice of choices) {
              const c = choice.cand;
              const label = [c.courseNumber, c.id, c.batchCode, choice.cat.typeName || c.teachingClassType, String(choice.cat.fetchedAt || '').slice(0, 16)].join(' · ');
              source.appendChild(option(choice.key, label, choice.key === key));
            }
            source.onchange = () => {
              const chosen = choices.find(choice => choice.key === source.value);
              if (cb.checked) {
                checkRow(row, false);
                checkRow(chosen, true);
              }
              Object.assign(row, chosen);
              const replacement = renderRow(row);
              tr.replaceWith(replacement);
              replacement.querySelector('select').focus();
              this.updateCatalogSelection(rowsToRender);
            };
            batchCell.appendChild(source);
          }
          tr.appendChild(batchCell);
          const stTd = el('td');
          const status = row.reason === '已满' ? 'warn' : row.reason ? 'bad' : 'ok';
          stTd.appendChild(el('span', { className: 'pill ' + status, text: row.reason || '可选' }));
          if (cand.hasTest) {
            const sel = el('select', { className: 'test-select', title: '选择具体实验班后再勾选' });
            sel.appendChild(option('', '选实验班'));
            for (const tc of cand.testClasses) sel.appendChild(option(tc.testTeachingClassId, tc.testTeachingClassId));
            if (cand.testTeachingClassId && !cand.testClasses.some(t => t.testTeachingClassId === cand.testTeachingClassId)) {
              sel.appendChild(option(cand.testTeachingClassId, cand.testTeachingClassId));
            }
            const meta = this._catKnownRows.get(key);
            sel.value = meta.testId;
            sel.addEventListener('change', () => { meta.testId = sel.value; });
            stTd.appendChild(document.createTextNode(' '));
            stTd.appendChild(sel);
          }
          tr.appendChild(stTd);
          // 整行可点：点课程任意位置（或课程号/名称区域）就切换勾选，不必只点左侧小方框。
          // 实验班下拉、按钮、链接等交互元素仍走自己的点击，不抢。
          const toggleRow = (event) => {
            if (cb.disabled) return;
            const target = event.target;
            if (target && target.closest && target.closest('input, select, button, a, textarea, label')) return;
            cb.click();
          };
          tr.addEventListener('click', toggleRow);
          tr.classList.add('catalog-row-clickable');
          tr.tabIndex = 0;
          tr.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            if (event.target !== tr) return;
            event.preventDefault();
            toggleRow({ target: tr });
          });
          return tr;
        };
        const pager = $('catalogPager');
        const wrap = tbody.closest('.catalog-table-wrap');
        const scrollTop = keepPosition ? wrap.scrollTop : 0;
        let page = keepPosition ? Number(pager.dataset.page || 0) : 0;
        const size = pager.querySelector('select');
        const customInput = pager.querySelector('#catCustomPageSize');
        const prev = pager.querySelector('[data-page-prev]');
        const next = pager.querySelector('[data-page-next]');
        const range = pager.querySelector('.catalog-page-range');
        const getLimit = () => {
          if (size.value === 'all') return Math.max(1, rowsToRender.length);
          if (size.value === 'custom') {
            const n = Math.floor(Number(customInput.value));
            return Number.isFinite(n) && n >= 1 ? Math.min(n, 100000) : 20;
          }
          const n = Number(size.value);
          return Number.isFinite(n) && n >= 1 ? n : 20;
        };
        const showPage = index => {
          const limit = getLimit();
          page = Math.max(0, Math.min(index, Math.max(0, Math.ceil(rowsToRender.length / limit) - 1)));
          pager.dataset.page = String(page);
          const start = page * limit;
          const rows = rowsToRender.slice(start, start + limit);
          tbody.replaceChildren(...rows.map(renderRow));
          wrap.scrollTop = 0;
          range.textContent = rowsToRender.length ? `${start + 1}–${start + rows.length} / ${rowsToRender.length}` : '0–0 / 0';
          prev.disabled = page === 0;
          next.disabled = start + limit >= rowsToRender.length;
        };
        pager._applyPage = showPage;
        pager.hidden = false;
        showPage(page);
        wrap.scrollTop = scrollTop;
        if (!rowsToRender.length) {
          const text = availableOnly && !kw && codes
            ? '当前筛选下没有可选班。取消「只看可选」可查看各班状态，也可以切换目录快照。'
            : '没有匹配的目录行（可调整上方来源勾选或筛选条件）。';
          const tr = el('tr', {}, [el('td', { className: 'muted', text })]);
          tr.firstChild.setAttribute('colspan', '8');
          tbody.appendChild(tr);
        }
      },

      renderCatalogPresets() {
        const select = $('catalogPresetSelect');
        const items = this.getPresetsList();
        const selected = this.catalogPresetId ?? this.state.catalogPresetId ?? '';
        const labels = items.map(p => p.name + ' · ' + normalizeTerm(p.term) + '（' + p.targets.length + '）');
        if (select.options.length !== items.length + 1 || items.some((p, i) =>
          select.options[i + 1].value !== p.presetId || select.options[i + 1].text !== labels[i])) {
          select.replaceChildren(option('', '请选择预设'), ...items.map((p, i) => option(p.presetId, labels[i])));
        }
        select.value = items.some(p => p.presetId === selected) ? selected : '';
        this.catalogPresetId = select.value;
      },

      selectCatalogPreset(presetId) {
        const profileId = this.state.activeProfileId;
        const generation = profileGeneration;
        this.catalogPresetId = presetId;
        const selected = this.getPresetsList().find(p => p.presetId === presetId);
        if (selected && $('presetEditorBox') && this.activePresetDraft?.presetId !== presetId) this.editPreset(selected);
        this.renderCatalogPresets();
        this.renderCatalogRows(true);
        if (!profileId) return;
        // 快速连续选择时，按用户操作顺序保存，避免旧请求最后写入。
        this.presetSelectionSave = Promise.resolve(this.presetSelectionSave).then(() => {
          if (generation === profileGeneration && this.catalogPresetId === presetId) {
            return api('/api/presets/selection/current', 'PUT', { profileId, presetId });
          }
        }).catch(error => {
          if (generation === profileGeneration && this.catalogPresetId === presetId) {
            this.toast('上次选择保存失败：' + error.message, true);
          }
        });
      },

      checkedCatalogTargets() {
        const targets = [];
        const skipped = [];
        const keys = [];
        for (const key of this.catalogCheckedKeys) {
          const meta = this._catKnownRows.get(key);
          if (!meta || !meta.cand) continue;
          const { cand, cat, testId, source } = meta;
          if (cand.alreadySelected) {
            skipped.push(`已选课程不可加入：${cand.courseNumber || ''} ${cand.courseName || ''}（班 ${cand.id}）`);
            continue;
          }
          if (cand.hasTest && !testId) {
            skipped.push(`班号 ${cand.id} 含实验班但未选定具体实验班`);
            continue;
          }
          const batchCode = cand.batchCode || cat.batchCode || '';
          const catalogComplete = !(cat.complete === false || cat.truncated || (Array.isArray(cat.incompleteReasons) && cat.incompleteReasons.length));
          const campus = String(cand.campus || (source && source.campus) || cat.campus || '').trim();
          const isMajor = cand.isMajor || normalizeIsMajorText('', cand.teachingClassType || cat.teachingClassType) || String(cat.isMajor || '').trim();
          const beginTime = normalizeSchoolTime(cand.beginTime || cat.beginTime || cat.batchBeginTime || (source && source.beginTime) || '');
          const endTime = normalizeSchoolTime(cand.endTime || cat.endTime || (source && source.endTime) || '');
          const serverTime = normalizeSchoolTime(cand.serverTime || cat.serverTime || (source && source.serverTime) || '');
          const item = {
            mode: 'grab',
            courseNumber: cand.courseNumber,
            courseName: cand.courseName,
            credits: Number.isFinite(cand.creditNum) && cand.creditNum > 0 ? cand.creditNum : undefined,
            teachingClassId: cand.id,
            testTeachingClassId: testId || '',
            teacherName: cand.teacherName,
            teachingPlace: cand.teachingPlace,
            batchName: cat.batchName,
            batchCode,
            term: normalizeTerm(cat.term) || normalizeTerm(cand.term),
            campus,
            isMajor,
            beginTime,
            endTime,
            serverTime,
            catalogComplete,
            ...selectionContext({ ...cand, campus, isMajor, beginTime, endTime, serverTime }),
            dryRun: !!source?._local || cand.dryRun === true,
            canSelect: cand.canSelect,
            isConflict: !!cand.isConflict,
            timeOk: cand.timeOk !== false,
          };
          targets.push(item);
          keys.push(key);
        }
        return { targets, skipped, keys };
      },

      async addCheckedCatalogRowsToPreset(create = false) {
        const profileId = this.state?.activeProfileId;
        if (!profileId) return this.openPresetsPage(null, true);
        const select = $('catalogPresetSelect');
        const preset = create ? null : this.getPresetsList().find(p => p.presetId === select.value);
        if (!create && !preset) {
          const choose = el('button', { type: 'button', className: 'btn', text: '返回选择' });
          choose.onclick = () => { this.closeModal(); select.focus(); };
          const start = el('button', { type: 'button', className: 'btn primary', id: 'catalogNewPresetButton', text: '用勾选课程新建预设' });
          start.onclick = () => { this.closeModal(); this.addCheckedCatalogRowsToPreset(true); };
          this.openModal('请选择预设', [el('p', { text: '请在目录上方选择目标预设，或用勾选的课程新建预设。' })], [choose, start]);
          return;
        }
        const { targets, skipped, keys } = this.checkedCatalogTargets();
        if (!targets.length) return this.toast(skipped[0] || '请先勾选教学班', true);
        if (termMismatch(targets, preset?.term)) return this.toast('学期不一致，请选择同一学期的课程和预设', true);
        const merged = Rules.mergePresetTargets(preset?.targets || [], targets);
        if (merged.error) return this.toast(merged.error, true);
        if (!merged.added.length) return this.toast('所选教学班已在预设中，已跳过重复项' + (skipped.length ? '。' + skipped[0] : ''));
        const incomplete = merged.targets.slice(-merged.added.length).filter(t => t.catalogComplete === false);
        if (incomplete.length) {
          if (!confirmFn('有 ' + incomplete.length + ' 个教学班来自不完整目录，可能缺页或截断。已核对原因并确认投入预设？')) return;
          for (const target of incomplete) target.catalogConfirmed = true;
        }
        if (create) {
          const draft = this.newPresetDraftObject(merged.targets);
          draft.batchCode = targets[0].batchCode;
          draft._catalogKeys = keys;
          this.openPresetsPage(draft, true);
          if (skipped.length) this.showPresetMsg(skipped.join('；'), true);
          return;
        }
        const payload = { ...preset, targets: merged.targets };
        payload.targets.forEach((target, i) => { target.order = i + 1; });
        const invalid = this.validatePresetForBackend(payload);
        if (invalid) return this.toast(invalid, true);
        const button = $('addCheckedCatalogRowsButton');
        if (button.dataset.saving) return;
        button.dataset.saving = '1';
        button.disabled = true;
        const generation = profileGeneration;
        try {
          const res = await api('/api/presets/' + encodeURIComponent(preset.presetId), 'PUT', {
            profileId, preset: payload, expectedUpdatedAt: preset.updatedAt,
          });
          if (generation !== profileGeneration || !await this.applyBackendResult(res, profileId, 'presets')) return;
          for (const key of keys) this.catalogCheckedKeys.delete(key);
          const draft = this.presetDrafts.get(preset.presetId);
          if (draft && draft.updatedAt === preset.updatedAt) {
            // 只合入本次新增行，保留编辑中的字段、排序和勾选。
            const incoming = res.preset.targets.slice(preset.targets.length);
            draft.targets.push(...Rules.mergePresetTargets(draft.targets, incoming).added);
            draft.updatedAt = res.preset.updatedAt;
            this.reindexPresetTargets(draft);
          }
          if (button.isConnected && this.catalogPresetId === preset.presetId) {
            this.editPreset(res.preset);
            this.openPresetsPage(null, true);
          } else {
            this.renderPresetSidebar();
          }
          await this.renderCatalogRows(true);
          const notes = skipped.slice();
          if (merged.duplicates.length) notes.push('跳过 ' + merged.duplicates.length + ' 个重复项');
          this.toast(['已投入预设「' + preset.name + '」' + merged.added.length + ' 个教学班', ...notes].join('；'));
        } catch (error) {
          if (generation === profileGeneration) this.toast('投入预设失败：' + error.message, true);
        } finally {
          delete button.dataset.saving;
          if (button.isConnected) button.disabled = !this.catalogCheckedKeys.size;
        }
      },

      getSelectedCoursesFor(targets = []) {
        const out = [];
        const seen = new Set();
        const add = (raw) => {
          if (!raw || typeof raw !== 'object') return;
          const teachingClassId = String(raw.teachingClassId || raw.id || '').trim();
          if (!teachingClassId) return;
          const term = normalizeTerm(raw.term);
          const key = [term, teachingClassId, String(raw.testTeachingClassId || '')].join('|');
          if (seen.has(key)) return;
          seen.add(key);
          out.push({ ...raw, teachingClassId, term });
        };
        const st = this.state || {};
        const arrays = [
          st.selectedCourses, st.knownSelectedRows,
          st.runtime && st.runtime.selectedCourses, st.runtime && st.runtime.knownSelectedRows,
          st.profile && st.profile.selectedCourses,
        ];
        for (const arr of arrays) if (Array.isArray(arr)) arr.forEach(add);
        // 完整同步可能返回空清单。旧快照和完成历史只补尚未同步的批次。
        const synced = new Set(st.syncedSelectionBatches || []);
        const addHistorical = (row, catalog) => {
          const batchCode = row.batchCode || catalog?.batchCode || '';
          if (!synced.has(batchCode)) add({ ...row, batchCode, term: row.term || catalog?.term });
        };
        for (const c of (Array.isArray(st.completed) ? st.completed : [])) {
          if (!c || typeof c !== 'object') continue;
          if (!(c.status === 'selected' || c.status === 'alreadySelected' || c.selectedAt || c.alreadySelected === true || (c.result && c.result.alreadySelected === true))) continue;
          addHistorical({
            ...c, ...(c.result || {}),
            teachingClassId: c.teachingClassId || (c.result && c.result.teachingClassId) || '',
            courseNumber: c.courseNumber || '',
            courseName: c.courseName || (c.result && c.result.courseName) || '',
            teachingPlace: c.teachingPlace || c.place || (c.result && c.result.teachingPlace) || '',
          });
        }
        const catalogs = [];
        if (this.loadedCatalogs && typeof this.loadedCatalogs.values === 'function') catalogs.push(...this.loadedCatalogs.values());
        if (Array.isArray(this.localCatalogs)) catalogs.push(...this.localCatalogs);
        for (const cat of catalogs) {
          for (const row of (cat && Array.isArray(cat.rows) ? cat.rows : [])) {
            if (row && (row.selected || row.alreadySelected)) addHistorical(row, cat);
          }
        }
        if (this._catKnownRows && typeof this._catKnownRows.values === 'function') {
          for (const m of this._catKnownRows.values()) {
            if (m?.cand?.alreadySelected) addHistorical(m.cand, m.cat);
          }
        }
        for (const row of (Array.isArray(this.catalogCandidates) ? this.catalogCandidates : [])) {
          if (row?.alreadySelected) addHistorical(row);
        }
        for (const row of (Array.isArray(st.catalogCandidates) ? st.catalogCandidates : [])) {
          if (row?.alreadySelected) addHistorical(row);
        }
        for (const t of (Array.isArray(targets) ? targets : [])) {
          if (t && (t.alreadySelected === true || t.selected === true)) addHistorical(t);
        }
        const targetTerms = new Set((Array.isArray(targets) ? targets : []).map(t => normalizeTerm(t && t.term)).filter(Boolean));
        return out.filter(row => {
          const term = normalizeTerm(row.term);
          return !targetTerms.size || !term || targetTerms.has(term);
        });
      },


      // ---------- 选课预设编辑、排序、导入导出与应用 ----------
      newPresetDraftObject(targets = []) {
        return {
          schemaVersion: targets.some(t => t.fallbackForOrder) ? 2 : 1, kind: 'selection-preset',
          name: '新建选课预设', term: '', batchCode: '', startAt: null,
          targets: (targets || []).map((t, i) => ({ ...t, order: i + 1, mode: Rules.taskModeName(t.mode || 'snip'), testTeachingClassId: t.testTeachingClassId || '' })),
        };
      },

      reindexPresetTargets(draft) {
        draft.targets.forEach((t, i) => { t.order = i + 1; });
      },

      editPreset(preset) {
        const id = preset.presetId || '';
        if (!this.presetDrafts.has(id)) this.presetDrafts.set(id, structuredClone(preset));
        this.activePresetDraft = this.presetDrafts.get(id);
        this.renderPresetEditor();
        this.renderPresetSidebar();
      },

      openPresetsPage(seedDraft = null, alongsideCatalog = false) {

        if (seedDraft) {
          const previous = this.presetDrafts.get('');
          if (!seedDraft.presetId && previous && previous !== seedDraft &&
              (previous.targets.length || previous.name !== '新建选课预设' || previous.startAt || previous.term) &&
              !confirmFn('当前有未保存的新预设，确认用这次新建的内容替换草稿？')) return;
          this.presetDrafts.set(seedDraft.presetId || '', seedDraft);
          this.editPreset(seedDraft);
        }
        if (!alongsideCatalog) this.closeModal();
        if (alongsideCatalog) this.workspace.openPair('catalogPage', 'presetsPage');
        else this.workspace.openPage('presetsPage');
      },

      renderPresetsPage() {
        const page = $('presetsPage');
        if (!this.state.activeProfileId) {
          const createBtn = el('button', { className: 'btn primary', type: 'button', text: '新建个人档案' });
          createBtn.onclick = () => this.openNewProfileModal();
          page.replaceChildren(el('p', { className: 'banner-note warn', text: '请先新建或导入个人档案。' }), createBtn);
          return;
        }
        const layout = el('div', { className: 'preset-layout' });
        const side = el('div', { className: 'preset-sidebar' });
        const editor = el('div', { className: 'preset-editor', id: 'presetEditorBox' });
        side.appendChild(el('div', { className: 'btn-bar' }, [
          (() => { const b = el('button', { className: 'btn small primary', type: 'button', text: '新建', attrs: { id: 'presetNewButton' } }); b.addEventListener('click', () => this.openPresetsPage(this.newPresetDraftObject())); return b; })(),
          (() => { const b = el('button', { className: 'btn small', type: 'button', text: '导入', attrs: { id: 'presetImportButton' } }); b.addEventListener('click', () => { fileIn.value = ''; fileIn.click(); }); return b; })(),
        ]));
        const fileIn = el('input', { type: 'file', attrs: { accept: '.json,application/json', 'aria-label': '预设 JSON 文件' } });
        fileIn.className = 'hidden';
        fileIn.addEventListener('change', async () => {
          const f = fileIn.files && fileIn.files[0];
          if (!f) return;
          try {
            const payload = JSON.parse(await f.text());
            if (fileIn.isConnected) await this.handlePresetImportPreview(payload);
          }
          catch (e) { this.toast('预设 JSON 解析失败：' + e.message, true); }
        });
        side.appendChild(fileIn);
        side.appendChild(el('div', { id: 'presetListBox' }));
        layout.appendChild(side);
        layout.appendChild(editor);
        page.replaceChildren(layout);
        const items = this.getPresetsList();
        const selected = items.find(p => p.presetId === this.catalogPresetId) || items[0];
        if (!this.activePresetDraft && selected) this.editPreset(selected);
        else {
          this.renderPresetEditor();
          this.renderPresetSidebar();
        }
      },

      renderPresetSidebar() {
        const box = $('presetListBox');
        if (!box) return;
        const items = this.getPresetsList();
        const activeId = this.activePresetDraft?.presetId || null;
        const nodes = items.map(p => {
          const b = el('button', { type: 'button', className: 'preset-item' + (p.presetId === activeId ? ' active' : ''), attrs: { 'data-preset-item': p.presetId } });
          const label = el('span', { className: 'preset-name', text: p.name || '未命名预设' });
          b.appendChild(label);
          const metaParts = [`${(p.targets || []).length} 项`];
          if (p.term) metaParts.push(p.term);
          if (p.batchCode) metaParts.push(String(p.batchCode).slice(0, 8) + '…');
          b.appendChild(el('small', { className: 'muted preset-meta', text: metaParts.join(' · ') }));
          b.addEventListener('click', () => {
            this.selectCatalogPreset(p.presetId);
          });
          return b;
        });
        const draft = this.presetDrafts.get('');
        if (draft) {
          const resume = el('button', { type: 'button', className: 'preset-item' + (activeId ? '' : ' active'), text: '未保存草稿' });
          resume.onclick = () => this.editPreset(draft);
          nodes.unshift(resume);
        }
        box.replaceChildren(...(nodes.length ? nodes : [el('p', { className: 'muted', text: '暂无已保存预设，可点上方“新建”创建。' })]));
      },

      configureReplacement() {
        const profileId = this.state.activeProfileId;
        const tasks = new Map(this.state.courses.map(task => [task.id, task]));
        let candidates = Array.from(this.selectedIds, id => tasks.get(id));
        if (!profileId || !candidates.length || candidates.some(item => item?.mode !== 'snip' || !item.teachingClassId || !item.batchCode || !item.term) ||
            termMismatch(candidates) || candidates.some(item => item.batchCode !== candidates[0].batchCode)) {
          return this.toast('请在个人档案按优先顺序勾选同学期、同批次、已指定教学班的蹲课任务', true);
        }
        const group = candidates[0].replacement?.group;
        if (candidates.some(item => item.replacement?.group !== group)) return this.toast('请单独选择一个替换组', true);
        if (group) candidates = this.state.courses.filter(item => item.replacement?.group === group).sort((a, b) => a.replacement.rank - b.replacement.rank);
        const { batchCode, term, replacement } = candidates[0];
        const selected = group ? [replacement.original].filter(Boolean) : (this.state.selectedCourses || []).filter(item =>
          item.batchCode === batchCode && normalizeTerm(item.term) === normalizeTerm(term) && item.courseNumber && item.teachingClassId);
        const label = item => [item.courseName, item.courseNumber, item.teachingClassId, item.testTeachingClassId].filter(Boolean).join(' / ');
        const original = el('select', { id: 'snipOriginal', disabled: !!group, attrs: { 'aria-label': '本期已选原课' } });
        original.append(option('', '无原课'), ...selected.map((item, index) => option(String(index), label(item))));
        if (replacement?.original) original.value = '0';
        const list = el('ol', { id: 'snipPriority' }, candidates.map(item => el('li', { text: label(item) })));
        const submit = el('button', { id: 'saveReplacement', className: 'btn primary', type: 'button', text: group ? '解除整组替换' : '保存替换顺序' });
        submit.onclick = async () => {
          const anchor = selected[original.value] || null;
          if (!group && !anchor && candidates.length < 2) return this.toast('请先同步并选择原课，或勾选至少两个候选', true);
          const prompt = group ? '解除整组替换，余下任务将独立运行，确认？' :
            '确认正式蹲课时，选上更高顺位后自动退掉' + (anchor ? '原课「' + label(anchor) + '」及' : '') + '本组已选中的低顺位课程？';
          if (!confirmFn(prompt)) return;
          submit.disabled = true;
          try {
            const next = await api('/api/courses/replacement', 'POST', {
              profileId, ids: candidates.map(item => item.id), original: anchor, confirm: true, remove: !!group,
            });
            if (this.state.activeProfileId !== profileId) return;
            this.renderState(next);
            if (submit.isConnected) this.closeModal();
            this.toast(group ? '已解除整组替换' : '已保存替换顺序，启动蹲课后生效');
          } catch (error) { this.toast(error.message, true); }
          finally { submit.disabled = false; }
        };
        this.openModal('替换型蹲课', [
          el('p', { className: 'banner-note warn', text: '按勾选顺序优先。正式运行时先选新课，核验成功再退原课，之后只等更高顺位。退选失败可能同时保留两门课，请到学校核对。演练只读。' }),
          el('label', { text: term + ' · ' + batchCode + ' 已选原课（在课程目录同步）', attrs: { for: 'snipOriginal' } }), original, list,
        ], [submit]);
        (group ? submit : original).focus();
      },

      addSelectedTasksToPreset() {
        const groupIds = new Set(this.state.courses.filter(c => this.selectedIds.has(c.id)).map(c => c.fallbackFor || c.id));
        const courses = orderedCourses(this.state.courses).filter(c => groupIds.has(c.fallbackFor || c.id));
        if (courses.length > this.selectedIds.size && !confirmFn('勾选中包含部分备选组，将连同首选及组内备选一起加入预设，继续？')) return;
        if (!courses.length) return this.toast('请先勾选活动任务', true);
        if (termMismatch(courses)) return this.toast('请勾选同一学期的任务', true);
        if (courses.some(course => !course.teachingClassId)) return this.toast('勾选的任务缺少教学班号，请先指定教学班', true);
        const { targets, error } = Rules.mergePresetTargets([], taskTargets(courses));
        if (error) return this.toast(error, true);
        const draft = this.newPresetDraftObject(targets);
        draft.term = normalizeTerm(targets.find(t => normalizeTerm(t.term))?.term);
        draft.batchCode = targets.find(t => t.batchCode)?.batchCode || '';
        draft.startAt = commonGrabStart(courses);
        return this.openPresetMergeModal(targets, draft);
      },

      // 合并结果只写进编辑器草稿，需本人核对后点“保存”才算落盘。
      async openPresetMergeModal(targets, newDraft) {
        const profileId = this.state?.activeProfileId;
        if (!profileId) { this.toast('请先激活个人档案再操作预设', true); return; }
        const items = await this.fetchPresetsList();
        if (this.state?.activeProfileId !== profileId) return;
        if (!$('modalBackdrop').classList.contains('hidden')) return;
        if (!items.length) return this.openPresetsPage(newDraft);
        const select = el('select', { id: 'mergePresetSelect', attrs: { 'aria-label': '选择投入的预设' } });
        select.append(option('', '新建选课预设'));
        for (const preset of items) {
          select.append(option(preset.presetId, (preset.name || '未命名预设') + '（' + normalizeTerm(preset.term) + '，' + preset.targets.length + ' 项）'));
        }
        const hint = el('p', { className: 'muted', text: '选择“新建选课预设”按当前目标新建预设，或选择已有预设并入；已有预设沿用自身开抢时间与学期，目标学期必须一致，重复目标自动跳过。核对后点“保存”。' });
        const okBtn = el('button', { className: 'btn primary', type: 'button', text: '核对预设', attrs: { id: 'mergePresetConfirmButton' } });
        okBtn.addEventListener('click', () => {
          if (this.state?.activeProfileId !== profileId) return;
          if (!select.value) return this.openPresetsPage(newDraft);
          const preset = items.find(p => p.presetId === select.value);
          if (!preset) { this.toast('请选择预设', true); return; }
          if (termMismatch(targets, preset.term)) { this.toast('目标与预设学期不一致，请选择同学期预设', true); return; }
          const draft = this.presetDrafts.get(preset.presetId) || preset;
          const merged = Rules.mergePresetTargets(draft.targets, targets);
          if (merged.error) return this.toast(merged.error, true);
          this.closeModal();
          if (!merged.added.length) {
            this.toast('所选的 ' + targets.length + ' 个教学班都已在「' + (preset.name || '') + '」中，无需并入');
            return;
          }
          this.openPresetsPage({ ...draft, targets: merged.targets });
          this.toast('已并入 ' + merged.added.length + ' 个目标到「' + (preset.name || '') + '」，核对后点“保存”');
        });
        const cancelBtn = el('button', { className: 'btn', type: 'button', text: '取消' });
        cancelBtn.addEventListener('click', () => this.closeModal());
        this.openModal('加入预设', [el('div', { className: 'form-field' }, [el('label', { text: '目标预设' }), select]), hint], [okBtn, cancelBtn]);
      },

      renderPresetEditor() {
        const box = $('presetEditorBox');
        if (!box) return;
        const draft = this.activePresetDraft;
        if (!draft) {
          box.replaceChildren(el('div', { className: 'banner-note', text: '从左侧选择一个预设进行编辑，或点击“新建”创建新的选课预设。' }));
          return;
        }
        box.replaceChildren();
        const nameInput = el('input', { id: 'presetNameInput', type: 'text', value: draft.name || '' });
        nameInput.addEventListener('input', () => { draft.name = nameInput.value; });
        const termInput = el('input', { id: 'presetTermInput', type: 'text', value: normalizeTerm(draft.term) });
        termInput.addEventListener('input', () => { if (!termInput.readOnly) draft.term = termInput.value; });
        const batchInput = el('input', { id: 'presetBatchInput', type: 'text', value: draft.batchCode || '', placeholder: '默认批次（目标可单独覆盖）' });
        batchInput.addEventListener('input', () => { if (!batchInput.readOnly) updatePresetBatch(draft, batchInput.value); });
        draft._startLocal = draft._startLocal !== undefined ? draft._startLocal : isoToBeijingInput(draft.startAt, true);
        const startInput = el('input', { id: 'presetStartInput', type: 'datetime-local', value: draft._startLocal, attrs: { step: '0.001' } });
        startInput.addEventListener('input', () => { draft.startAt = startInput.value ? beijingInputToIso(startInput.value) : null; draft._startLocal = startInput.value; });

        const grid = el('div', { className: 'form-grid' }, [
          el('div', { className: 'form-field full' }, [el('label', { text: '预设名称', attrs: { for: 'presetNameInput' } }), nameInput]),
          el('div', { className: 'form-field' }, [el('label', { text: '学期', attrs: { for: 'presetTermInput' } }), termInput]),
          el('div', { className: 'form-field' }, [el('label', { text: '默认批次', attrs: { for: 'presetBatchInput' } }), batchInput]),
          el('div', { className: 'form-field full' }, [
            el('label', { text: '开抢时间（北京时间，留空则按各批次开始时间执行）', attrs: { for: 'presetStartInput' } }),
            startInput,
          ]),
        ]);
        box.appendChild(grid);
        const actionBar = el('div', { className: 'preset-action-bar', attrs: { id: 'presetActionBar' } });
        box.appendChild(actionBar);
        box.appendChild(el('div', { id: 'presetMsgBox', className: 'preset-msg-box' }));
        box.appendChild(el('p', { className: 'muted', text: '拖动或上下移动首选可调整整组顺序，备选在组内排序。首选明确满员后才按顺位尝试备选。' }));

        const fromTasksBtn = el('button', { className: 'btn tiny', type: 'button', text: '从当前任务导入目标' });
        fromTasksBtn.addEventListener('click', () => {
          const courses = orderedCourses(this.state?.courses || []);
          const merged = Rules.mergePresetTargets(draft.targets, taskTargets(courses));
          if (merged.error) return this.toast(merged.error, true);
          if (!draft.targets.length && !startInput.value) {
            draft.startAt = commonGrabStart(courses);
            draft._startLocal = isoToBeijingInput(draft.startAt, true);
            startInput.value = draft._startLocal;
          }
          draft.targets = merged.targets;
          this.renderPresetTargetsTable();
          this.toast(merged.added.length ? '已从当前任务表补充 ' + merged.added.length + ' 个目标' : '当前任务表没有可补充的新目标');
        });
        const addRowBtn = el('button', { className: 'btn tiny', type: 'button', text: '手动加一行' });
        addRowBtn.addEventListener('click', () => {
          draft.targets.push({ [manualPresetRow]: true, courseNumber: '', courseName: '', credits: 2, teachingClassId: '', testTeachingClassId: '', mode: 'snip', batchCode: '', teachingClassType: '' });
          this.reindexPresetTargets(draft);
          this.renderPresetTargetsTable();
        });
        const testColumnBtn = el('button', { id: 'presetTestColumnToggle', className: 'btn tiny', type: 'button', attrs: { 'data-manual-show': '0' } });
        testColumnBtn.addEventListener('click', () => {
          const currentDraft = this.activePresetDraft;
          if (!currentDraft || this.presetTestColumnHasData(currentDraft)) return;
          testColumnBtn.dataset.manualShow = testColumnBtn.dataset.manualShow === '1' ? '0' : '1';
          this.syncPresetTestColumnUi();
        });
        box.appendChild(el('div', { className: 'btn-bar' }, [fromTasksBtn, addRowBtn, testColumnBtn]));

        const table = el('table', { className: 'data-table preset-table' });
        const selectAllBox = el('input', { id: 'presetSelectAll', type: 'checkbox', checked: true, title: '全选 / 取消全选预设目标', attrs: { 'aria-label': '全选预设目标' } });
        selectAllBox.addEventListener('change', () => {
          const currentDraft = this.activePresetDraft;
          if (!currentDraft || !Array.isArray(currentDraft.targets)) return;
          const unchecked = this.presetUncheckedSet(currentDraft);
          for (const t of currentDraft.targets) {
            if (selectAllBox.checked) unchecked.delete(t); else unchecked.add(t);
          }
          this.updatePresetSelectionUi();
        });
        const thead = el('thead', {}, [el('tr', {}, [
          el('th', { className: 'preset-select-cell', title: '勾选要加入活动任务的目标' }, [selectAllBox]),
          el('th', { text: '序' }), el('th', { text: '拖' }), el('th', { text: '课程名称 / 时间 / 教师 / 学分' }),
          el('th', { className: 'preset-id-header', text: '课程号 / 班号', title: '用于快速搜索、临时录入与机器提交的编号' }),
          el('th', { text: '模式' }), el('th', { text: '批次 / 课型' }),
          el('th', { id: 'presetTestColumnHeader', className: 'preset-test-cell', text: '实验班' }),
          el('th', { text: '操作' }),
        ])]);
        table.appendChild(thead);
        const tbody = el('tbody', { id: 'presetTargetsBody' });
        table.appendChild(tbody);
        box.appendChild(el('div', { className: 'preset-table-scroll' }, [table]));
        this.renderPresetTargetsTable();
        const saveBtn = el('button', { className: 'btn primary small', type: 'button', text: '保存', attrs: { id: 'presetSaveButton' } });
        saveBtn.addEventListener('click', () => this.savePresetDraft(false));
        const copyBtn = el('button', { className: 'btn small', type: 'button', text: '另存为' });
        copyBtn.addEventListener('click', () => this.savePresetDraft(true));
        const delBtn = el('button', { className: 'btn small danger preset-delete-btn', type: 'button', text: '删除' });
        delBtn.addEventListener('click', () => this.deleteCurrentPreset());
        const expBtn = el('button', { className: 'btn small', type: 'button', text: '导出' });
        expBtn.addEventListener('click', () => this.exportCurrentPreset());
        const applyBtn = el('button', { className: 'btn small success', type: 'button', text: '加入活动任务', attrs: { id: 'presetApplyButton' } });
        applyBtn.addEventListener('click', () => {
          Promise.resolve(this.applyPresetToTasks()).catch(err => {
            this.showPresetMsg('应用预设失败：' + (err && err.message ? err.message : String(err)), true);
          });
        });
        const apptBtn = el('button', { className: 'btn small', type: 'button', text: '按此预设预约', title: '预约任务表中与此预设匹配的任务，请先将课程加入任务表' });
        apptBtn.addEventListener('click', () => {
          this.collectPresetDraftFromDom();
          const d = this.activePresetDraft;
          const presetObj = this.buildPresetPayload(d);
          this.openAppointmentModal({ presetId: presetObj.presetId || null, presetStartLocal: draft._startLocal || isoToBeijingInput(d.startAt), presetDraft: presetObj });
        });
        const preview = el('button', { id: 'presetTimetableButton', className: 'btn small', type: 'button', text: '查看课表' });
        preview.addEventListener('click', () => this.timetable.open('preset', this.collectPresetDraftFromDom()));
        actionBar.replaceChildren(saveBtn, copyBtn, expBtn, preview, applyBtn, apptBtn, delBtn);
        this.updatePresetSelectionUi();
      },

      presetTestColumnHasData(draft) {
        return ((draft && draft.targets) || []).some(t => t && (
          t.hasTest === true
          || String(t.testTeachingClassId || '').trim() !== ''
          || (Array.isArray(t.testClasses) && t.testClasses.length > 0)
        ));
      },

      presetTargetTimeInfo(target) {
        const t = target || {};
        const rawText = [t.teachingPlace, t.place, t.classTime, t.time]
          .map(v => (v === undefined || v === null ? '' : String(v).trim()))
          .find(Boolean) || '';
        if (!rawText) return { text: '时间待核对', missing: true, unverified: true };
        const unverified = t.timeOk === false || !Rules.parseTeachingPlace(rawText).ok;
        return { text: rawText, missing: false, unverified };
      },

      syncPresetTestColumnUi() {
        const draft = this.activePresetDraft;
        if (!draft) return false;
        const testToggle = $('presetTestColumnToggle');
        const canFill = draft.targets.some(t => t[manualPresetRow]);
        const manualShow = canFill && testToggle?.dataset.manualShow === '1';
        const testColumnHasData = this.presetTestColumnHasData(draft);
        const showTestColumn = testColumnHasData || manualShow;
        const testHeader = $('presetTestColumnHeader');
        if (testHeader) testHeader.classList.toggle('hidden', !showTestColumn);
        if (testToggle) {
          testToggle.hidden = !canFill;
          testToggle.textContent = testColumnHasData ? '实验班列（有数据）' : (showTestColumn ? '收起实验班列' : '填写实验班');
          testToggle.disabled = testColumnHasData;
          testToggle.title = testColumnHasData
            ? '存在实验班号或需实验班目标，实验班列保持显示'
            : (showTestColumn ? '收起空白实验班列（已有数据会自动保留并展开）' : '展开实验班列以手动填写实验班号');
          testToggle.setAttribute('aria-expanded', showTestColumn ? 'true' : 'false');
        }
        const tbody = $('presetTargetsBody');
        if (tbody) {
          for (const cell of tbody.querySelectorAll('td.preset-test-cell')) cell.classList.toggle('hidden', !showTestColumn);
        }
        return showTestColumn;
      },

      renderPresetTargetsTable() {
        const tbody = $('presetTargetsBody');
        if (!tbody || !this.activePresetDraft) return;
        const draft = this.activePresetDraft;
        const unchecked = this.presetUncheckedSet(draft);
        this.reindexPresetTargets(draft);
        const fixed = draft.presetId || draft.targets.some(t => !t[manualPresetRow]);
        for (const [field, input] of [['term', $('presetTermInput')], ['batchCode', $('presetBatchInput')]]) {
          if (field === 'term' && draft._catalogKeys) continue;
          if (fixed && !draft[field]) {
            draft[field] = draft.targets.find(t => !t[manualPresetRow] && t[field])?.[field] || '';
            input.value = draft[field];
          }
          input.readOnly = Boolean(fixed && draft[field]);
        }
        const edit = planEditor(draft.targets, () => this.renderPresetTargetsTable());
        const rows = draft.targets.map((t, idx) => {
          const tr = el('tr', { className: 'preset-target-row', attrs: { 'data-preset-index': String(idx) } });
          const selectBox = el('input', {
            type: 'checkbox', checked: !unchecked.has(t),
            attrs: { 'data-preset-select': String(idx + 1), 'aria-label': `选择目标 ${idx + 1} ${t.courseName || t.teachingClassId || ''}`.trim(), title: t.fallbackForOrder !== undefined ? '勾选备选会同时勾选所属首选' : '勾选加入活动任务' },
          });
          selectBox.addEventListener('change', () => this.handlePresetTargetCheck(idx, selectBox.checked));
          tr.appendChild(el('td', { className: 'preset-select-cell' }, [selectBox]));
          const bindField = (input, onInput) => {
            if (t[manualPresetRow]) input.addEventListener('input', onInput);
            else input.readOnly = true;
          };

          const orderTd = el('td', {}, [el('span', { className: 'order-badge', text: String(idx + 1) })]);
          tr.appendChild(orderTd);
          tr.appendChild(el('td', { className: 'drag-handle', text: '⋮⋮', title: '按住拖拽调整顺序' }));
          const userTd = el('td', { className: 'preset-main-cell preset-user-cell' });
          const nameInputCell = el('input', { type: 'text', value: t.courseName || '', placeholder: '课程名称' });
          nameInputCell.className = 'preset-name-mini';
          bindField(nameInputCell, () => { t.courseName = nameInputCell.value; });
          userTd.appendChild(nameInputCell);
          const timeInfo = this.presetTargetTimeInfo(t);
          const timeBox = el('div', {
            className: 'preset-time' + (timeInfo.missing ? ' preset-time-missing' : (timeInfo.unverified ? ' preset-time-warn' : '')),
            title: timeInfo.missing ? '未保存教学时间原文，请到课程目录核对后补充' : '教学时间原文（随预设保存与重开显示）',
            attrs: { 'data-missing': timeInfo.missing ? 'true' : 'false' },
          }, [el('span', { className: 'preset-time-text', text: timeInfo.text })]);
          if (!timeInfo.missing && timeInfo.unverified) timeBox.appendChild(el('span', { className: 'preset-time-flag', text: '待核对' }));
          userTd.appendChild(timeBox);

          const rawTeacher = String(t.teacherName || t.teacher || '').trim();
          const teacherBox = el('div', {
            className: 'preset-teacher' + (rawTeacher ? '' : ' preset-teacher-missing'),
            title: rawTeacher ? '授课教师' : '未保存教师信息，请从课程目录导入或核对',
            attrs: { 'data-missing': rawTeacher ? 'false' : 'true' },
          }, [
            el('span', { className: 'preset-teacher-label', text: '教师' }),
            el('span', { className: 'preset-teacher-text', text: rawTeacher || '教师待核对' }),
          ]);
          const rawCredit = t.credits === '' || t.credits === null || t.credits === undefined ? NaN : Number(t.credits);
          const showCredit = Number.isFinite(rawCredit) && rawCredit > 0;
          const crInput = el('input', {
            className: 'credit-input', type: 'number',
            value: showCredit ? String(t.credits) : '',
            attrs: { min: '0.01', step: '0.01' }, placeholder: '学分未知',
            title: showCredit ? '课程学分' : '学分未知，请核对课程来源',
          });
          bindField(crInput, () => { t.credits = crInput.value.trim() === '' ? null : Number(crInput.value); });
          const creditLabel = el('label', { className: 'preset-credit-group' }, [el('span', { text: '学分' }), crInput]);
          userTd.appendChild(el('div', { className: 'preset-user-meta' }, [teacherBox, creditLabel]));
          tr.appendChild(userTd);

          const idTd = el('td', { className: 'preset-id-cell' });
          const cnInput = el('input', { className: 'batch-input cn-id-input', type: 'text', value: t.courseNumber || '', placeholder: '课程号', title: '课程号（搜索/临时录入/提交用）', attrs: { 'aria-label': '课程号' } });
          bindField(cnInput, () => { t.courseNumber = cnInput.value.trim(); });
          const tcInput = el('input', { className: 'batch-input tc-id-input', type: 'text', value: t.teachingClassId || '', placeholder: '班号', title: '教学班号（精确匹配与提交用）', attrs: { 'aria-label': '教学班号' } });
          bindField(tcInput, () => { t.teachingClassId = tcInput.value.trim(); });
          idTd.appendChild(cnInput);
          idTd.appendChild(tcInput);
          tr.appendChild(idTd);

          // 蹲课/抢课用单击按钮切换（不再用下拉），点一下就在两种模式间翻转。
          const initialMode = Rules.taskModeName(t.mode) || 'snip';
          const modeBtn = el('button', {
            className: 'btn tiny mode-toggle ' + initialMode,
            type: 'button',
            text: initialMode === 'grab' ? '定时抢课' : '蹲课',
            title: '单击切换：蹲课 ↔ 定时抢课',
            attrs: { 'data-preset-mode': String(idx), 'aria-pressed': initialMode === 'grab' ? 'true' : 'false' },
          });
          modeBtn.addEventListener('click', () => {
            const next = initialMode === 'snip' ? 'grab' : 'snip';
            t.mode = next;
            this.renderPresetTargetsTable();
            this.toast('第 ' + (idx + 1) + ' 个目标已切换为' + (next === 'grab' ? '定时抢课（需设定开抢时间）' : '蹲课'));
          });
          tr.appendChild(el('td', {}, [modeBtn]));

          const bInput = el('input', { className: 'batch-input', type: 'text', value: t.batchCode || '', placeholder: draft.batchCode || '默认' });
          bindField(bInput, () => updatePresetBatch(t, bInput.value));
          const typeInput = el('input', { className: 'batch-input', type: 'text', value: t.teachingClassType || '', placeholder: '课型代码', attrs: { 'aria-label': '课型代码' } });
          bindField(typeInput, () => {
            t.teachingClassType = typeInput.value.trim().toUpperCase();
            delete t.queryType;
            delete t.submitType;
          });
          tr.appendChild(el('td', { className: 'preset-batch-cell' }, [bInput, typeInput]));

          const testInput = el('input', { className: 'test-input', type: 'text', value: t.testTeachingClassId || '', placeholder: '空则无' });
          bindField(testInput, () => {
            const currentDraft = this.activePresetDraft;
            if (!currentDraft || currentDraft !== draft || !Array.isArray(currentDraft.targets) || !currentDraft.targets.includes(t)) return;
            t.testTeachingClassId = testInput.value;
            this.syncPresetTestColumnUi();
          });
          tr.appendChild(el('td', { className: 'preset-test-cell' }, [testInput]));

          const actTd = el('td');
          const wrap = el('div', { className: 'row-actions' });
          const up = el('button', { className: 'btn tiny', type: 'button', text: '上移', attrs: { 'data-preset-up': String(idx) } });
          const down = el('button', { className: 'btn tiny', type: 'button', text: '下移', attrs: { 'data-preset-down': String(idx) } });
          const rm = el('button', { className: 'btn tiny danger-soft', type: 'button', text: '移出预设', attrs: { 'data-preset-remove': String(idx) } });
          const { role, grouped } = edit(tr, t, up, down, rm);
          if (role.childNodes.length) userTd.append(role);
          modeBtn.disabled = grouped;
          if (grouped) modeBtn.title = '先把备选改为独立首选，再切换模式';
          wrap.appendChild(up); wrap.appendChild(down); wrap.appendChild(rm);
          actTd.appendChild(wrap);
          tr.appendChild(actTd);
          return tr;
        });
        tbody.replaceChildren(...rows);
        this.syncPresetTestColumnUi();
        this.updatePresetSelectionUi();
      },

      presetUncheckedSet(draft) {
        if (!this._presetUncheckedByDraft) this._presetUncheckedByDraft = new WeakMap();
        let set = this._presetUncheckedByDraft.get(draft);
        if (!set) { set = new Set(); this._presetUncheckedByDraft.set(draft, set); }
        return set;
      },

      updatePresetSelectionUi() {
        const draft = this.activePresetDraft;
        if (!draft || !Array.isArray(draft.targets)) return;
        const unchecked = this.presetUncheckedSet(draft);
        let total = 0;
        let selected = 0;
        const tbody = typeof doc.getElementById === 'function' ? $('presetTargetsBody') : null;
        if (tbody) {
          for (const row of tbody.querySelectorAll('tr.preset-target-row')) {
            const pos = Number(row.getAttribute('data-preset-index'));
            if (!Number.isInteger(pos) || !draft.targets[pos]) continue;
            const cb = row.querySelector('input[data-preset-select]');
            const on = !unchecked.has(draft.targets[pos]);
            if (cb) cb.checked = on;
            row.classList.toggle('preset-row-unselected', !on);
            total += 1;
            if (on) selected += 1;
          }
        } else {
          total = draft.targets.length;
          selected = draft.targets.filter(t => !unchecked.has(t)).length;
        }
        const allBox = typeof doc.getElementById === 'function' ? $('presetSelectAll') : null;
        if (allBox) {
          allBox.checked = total > 0 && selected === total;
          allBox.indeterminate = selected > 0 && selected < total;
          allBox.disabled = total === 0;
        }
        const applyBtn = typeof doc.getElementById === 'function' ? $('presetApplyButton') : null;
        if (applyBtn) {
          applyBtn.disabled = selected === 0;
          applyBtn.textContent = `加入活动任务（${selected}）`;
          applyBtn.title = selected > 0 ? `将勾选的 ${selected} 个目标加入活动任务表` : '请先勾选要加入活动任务的课程';
        }
      },

      handlePresetTargetCheck(idx, checked) {
        const draft = this.activePresetDraft;
        if (!draft || !Array.isArray(draft.targets)) return;
        const target = draft.targets[idx];
        if (!target) return;
        const unchecked = this.presetUncheckedSet(draft);
        if (checked) unchecked.delete(target); else unchecked.add(target);
        const group = Rules.targetGroups(draft.targets).find(g => g.includes(target));
        if (group) {
          if (!checked && target.fallbackForOrder === undefined) {
            for (const child of group.slice(1)) unchecked.add(child);
          } else if (checked && target.fallbackForOrder !== undefined && group[0] !== target) {
            unchecked.delete(group[0]);
          }
        }
        this.updatePresetSelectionUi();
      },

      selectedPresetOrders() {
        const draft = this.activePresetDraft;
        if (!draft || !Array.isArray(draft.targets)) return undefined;
        const unchecked = this.presetUncheckedSet(draft);
        const orders = new Set();
        draft.targets.forEach((t, idx) => { if (!unchecked.has(t)) orders.add(idx + 1); });
        return orders;
      },

      collectPresetDraftFromDom() {
        const d = this.activePresetDraft;
        if (!d) return null;
        if ($('presetNameInput')) d.name = $('presetNameInput').value.trim() || '未命名预设';
        if ($('presetStartInput')) {
          d._startLocal = $('presetStartInput').value;
          d.startAt = d._startLocal ? beijingInputToIso(d._startLocal) : null;
        }
        return d;
      },

      buildPresetPayload(d) {
        const termFallback = normalizeTerm(d.term) || (d.targets || []).map(t => normalizeTerm(t && t.term)).find(Boolean) || '';
        const batchFallback = d.batchCode || (d.targets || []).map(t => t.batchCode).find(Boolean) || '';
        const clean = {
          schemaVersion: d.targets?.some(t => t.fallbackForOrder) ? 2 : 1, kind: 'selection-preset',
          name: d.name || '未命名预设', term: termFallback, batchCode: batchFallback,
          startAt: d._startLocal !== undefined ? (d._startLocal ? beijingInputToIso(d._startLocal) : null) : (d.startAt || null),
          targets: (d.targets || []).map((t, i) => {
            const out = {
              order: i + 1, mode: Rules.taskModeName(t.mode || 'snip'), fallbackForOrder: t.fallbackForOrder,
              courseNumber: String(t.courseNumber || ''), courseName: t.courseName || String(t.courseNumber || ''),
              teachingClassId: String(t.teachingClassId || ''), testTeachingClassId: t.testTeachingClassId || '',
              ...selectionContext(t),
            };
            for (const k of ['batchCode', 'teacherName', 'teachingPlace']) {
              if (t[k] !== undefined && t[k] !== null && String(t[k]) !== '') out[k] = String(t[k]);
            }
            if (!out.teachingPlace) {
              const fallbackPlace = String(t.place || t.classTime || '').trim();
              if (fallbackPlace) out.teachingPlace = fallbackPlace;
            }
            if (!out.teacherName) {
              const fallbackTeacher = String(t.teacher || '').trim();
              if (fallbackTeacher) out.teacherName = fallbackTeacher;
            }
            const tTerm = normalizeTerm(t.term);
            if (tTerm) out.term = tTerm;
            const cr = Number(t.credits);
            out.credits = Number.isFinite(cr) && cr > 0 ? cr : null;
            const campus = t.campus === undefined || t.campus === null ? '' : String(t.campus).trim();
            out.campus = campus;
            const isMajor = normalizeIsMajorText(t.isMajor, t.teachingClassType || t.queryType || t.submitType);
            out.isMajor = isMajor;
            for (const k of ['beginTime', 'endTime', 'serverTime']) {
              out[k] = normalizeSchoolTime(t[k]);
            }
            for (const k of ['canSelect', 'isConflict', 'catalogComplete', 'catalogConfirmed', 'alreadySelected']) {
              if (typeof t[k] === 'boolean') out[k] = t[k];
            }
            return out;
          }),
        };
        const defaultTargets = clean.targets.filter(t => !t.batchCode || t.batchCode === batchFallback);
        const firstTarget = defaultTargets[0] || {};
        const firstType = firstTarget.teachingClassType || firstTarget.queryType || firstTarget.submitType || '';
        const topCampus = String(d.campus !== undefined && d.campus !== null && d.campus !== '' ? d.campus : (firstTarget.campus || '')).trim();
        clean.campus = topCampus;
        const topIsMajor = normalizeIsMajorText(d.isMajor !== undefined && d.isMajor !== null && d.isMajor !== '' ? d.isMajor : firstTarget.isMajor, firstType);
        clean.isMajor = topIsMajor;
        for (const k of ['beginTime', 'endTime', 'serverTime']) {
          const value = d[k] || defaultTargets.find(t => t[k])?.[k] || '';
          clean[k] = normalizeSchoolTime(value);
        }
        if (d.presetId) clean.presetId = d.presetId;
        return clean;
      },

      validatePresetForBackend(payload) {
        if (!payload.name || !payload.name.trim()) return '请填写预设名称 name';
        if (!payload.term || !payload.term.trim()) return '请填写学期（或目标中至少含一个学期）';
        if (!payload.batchCode || !payload.batchCode.trim()) return '请填写默认批次代码（或目标中至少含一个批次号）';
        if (!payload.targets || !payload.targets.length) return '请先从当前任务导入目标，或在课程目录勾选教学班后点「投入预设」。';
        if (termMismatch(payload.targets, payload.term)) return '目标学期与预设不一致，请按学期分开保存';
        for (let i = 0; i < payload.targets.length; i++) {
          const t = payload.targets[i];
          if (!t.courseNumber || !t.teachingClassId) return `第 ${i + 1} 个目标缺少课程号或教学班号`;
          if (!t.courseName) return `第 ${i + 1} 个目标缺少课程名`;
          if (!t.teachingClassType) return `第 ${i + 1} 个目标缺少课型代码，请核对课程目录后重新添加`;
          if (!(Number(t.credits) > 0)) return `第 ${i + 1} 个目标学分必须为正数，请核对课程来源后重新添加或移除该行`;
          if (t.hasTest && !t.testTeachingClassId) return `第 ${i + 1} 个目标含实验班但未填写具体实验班号`;
        }
        return null;
      },

      async savePresetDraft(saveAsCopy) {
        const d = this.collectPresetDraftFromDom();
        if (!d) return;
        const profileId = this.state?.activeProfileId;
        if (!profileId) { this.toast('请先激活个人档案再保存预设', true); return; }
        if (d._catalogKeys && !normalizeTerm(d.term)) return this.showPresetMsg('请填写预设学期', true);
        const payload = this.buildPresetPayload(d);
        if (saveAsCopy || !d.presetId || !this.getPresetsList().some(p => p.presetId === d.presetId)) {
          delete payload.presetId;
          if (saveAsCopy) payload.name = (payload.name || '预设') + '（副本）';
        }
        const invalid = this.validatePresetForBackend(payload);
        if (invalid) { this.showPresetMsg(invalid, true); this.toast(invalid, true); return; }
        const existing = d.presetId && !saveAsCopy && this.getPresetsList().some(p => p.presetId === d.presetId);
        try {
          const res = existing
            ? await api(`/api/presets/${encodeURIComponent(d.presetId)}`, 'PUT', { preset: payload, profileId, expectedUpdatedAt: d.updatedAt })
            : await api('/api/presets', 'POST', { preset: payload, profileId });
          if (!await this.applyBackendResult(res, profileId, 'presets')) return;
          if (res.preset) {
            for (const key of d._catalogKeys || []) this.catalogCheckedKeys.delete(key);
            if (!d.presetId) this.presetDrafts.delete('');
            this.presetDrafts.delete(res.preset.presetId);
            if (this.activePresetDraft === d) {
              this.activePresetDraft = structuredClone(res.preset);
              this.presetDrafts.set(res.preset.presetId, this.activePresetDraft);
              this.selectCatalogPreset(res.preset.presetId);
            }
          }
          this.renderPresetSidebar();
          this.renderPresetEditor();
          this.toast(existing ? '预设已保存（演练设置与待核验记录不变）' : (saveAsCopy ? '已另存为新预设' : '预设已新建并保存'));
        } catch (e) {
          this.showPresetMsg('保存预设失败：' + e.message, true);
          this.toast('保存预设失败：' + e.message, true);
        }
      },

      async deleteCurrentPreset() {
        const d = this.collectPresetDraftFromDom();
        if (!d) return;
        const exists = d.presetId && this.getPresetsList().some(p => p.presetId === d.presetId);
        if (!exists) { this.presetDrafts.delete(''); this.activePresetDraft = null; this.renderPresetEditor(); this.renderPresetSidebar(); return; }
        if (!confirmFn(`删除预设「${d.name}」？（不影响已加入任务表的任务和学校选课）`)) return;
        const profileId = this.state?.activeProfileId || null;
        try {
          const res = await api(`/api/presets/${encodeURIComponent(d.presetId)}`, 'DELETE', { profileId });
          if (!await this.applyBackendResult(res, profileId, 'presets')) return;
          this.presetsCache = null;
          await this.fetchPresetsList();
          if (this.state?.activeProfileId !== profileId) return;
          this.presetDrafts.delete(d.presetId);
          if (this.activePresetDraft === d) this.activePresetDraft = null;
          this.renderCatalogRows(true);
          this.renderPresetSidebar();
          this.renderPresetEditor();
          this.toast('预设已删除');
        } catch (e) { this.toast('删除失败：' + e.message, true); }
      },

      async exportCurrentPreset() {
        const d = this.collectPresetDraftFromDom();
        if (!d) return;
        const profileId = this.state?.activeProfileId || null;
        let fileName = `selection-preset-${d.name || d.presetId || 'export'}.json`;
        let payload = this.buildPresetPayload(d);
        if (d.presetId) {
          try {
            const r = await api(`/api/presets/${encodeURIComponent(d.presetId)}/export`);
            if (r.preset) { payload = r.preset; fileName = r.fileName || fileName; }
          } catch (_) {}
        }
        downloadFn(fileName.replace(/[\\/:*?"<>|]/g, '_'), JSON.stringify(payload, null, 2) + '\n');
        this.toast('预设 JSON 已导出到本地下载');
      },

      async handlePresetImportPreview(payload) {
        const editor = $('presetEditorBox');
        const profileId = this.state?.activeProfileId || null;
        let preview = null;
        try {
          preview = await api('/api/presets/import/preview', 'POST', { payload, profileId });
        } catch (e) {
          if (e.status && e.status !== 404 && e.status !== 405) { this.toast('预设校验未通过：' + e.message, true); return; }
          if (!payload || payload.kind !== 'selection-preset' || !Array.isArray(payload.targets)) {
            this.toast('文件不是合法的选课预设', true);
            return;
          }
          preview = { preset: payload, summary: { name: payload.name, targetCount: payload.targets.length, term: payload.term, batchCode: payload.batchCode } };
        }
        if (this.state?.activeProfileId !== profileId) return;
        if (!editor?.isConnected) return;
        const p = preview.preset || payload;
        const box = el('div');
        box.appendChild(el('div', { className: 'banner-note', text: `预设「${p.name || ''}」｜目标数 ${p.targets?.length ?? 0}｜学期 ${normalizeTerm(p.term) || '—'}｜默认批次 ${p.batchCode || '—'}` }));
        box.appendChild(el('div', { className: 'banner-note warn', text: '只导入预设，保留当前演练设置和待核验记录。' }));
        const list = el('div', { className: 'preset-preview-list' });
        (p.targets || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0)).forEach((t, i) => {
          list.appendChild(el('div', { className: 'preset-preview-item', text: `${i + 1}. ${t.fallbackForOrder ? "首选 #" + t.fallbackForOrder + " 的备选 " + (i + 1 - t.fallbackForOrder) + " · " : ""}${t.courseName || ''} 课程号 ${t.courseNumber} 班号 ${t.teachingClassId}${t.testTeachingClassId ? ' 实验 ' + t.testTeachingClassId : ''} 批次 ${t.batchCode || p.batchCode || '默认'}` }));
        });
        box.appendChild(list);
        const confirmLabel = el('label', { className: 'check-label' });
        const cb = el('input', { type: 'checkbox', id: 'presetImportConfirmCheckbox' });
        confirmLabel.appendChild(cb);
        confirmLabel.appendChild(el('span', { text: '本人确认导入该预设到当前档案' }));
        const okBtn = el('button', { className: 'btn primary', type: 'button', text: '确认导入', disabled: true, attrs: { id: 'presetImportConfirmButton' } });
        cb.addEventListener('change', () => { okBtn.disabled = !cb.checked; });
        okBtn.addEventListener('click', async () => {
          if (this.state?.activeProfileId !== profileId) return;
          try {
            const res = await api('/api/presets/import', 'POST', { payload: p, confirm: true, profileId });
            if (!await this.applyBackendResult(res, profileId, 'presets')) return;
            this.presetsCache = null;
            const items = await this.fetchPresetsList();
            if (this.state?.activeProfileId !== profileId) return;
            const found = (res.preset && res.preset.presetId && items.find(x => x.presetId === res.preset.presetId)) || items[items.length - 1] || null;
            if (!okBtn.isConnected) return;
            this.closeModal();
            if (!this.activePresetDraft && found) this.selectCatalogPreset(found.presetId);
            this.renderPresetSidebar();
            this.toast('预设已导入（当前演练设置未改变）');
          } catch (e) { this.toast('导入预设失败：' + e.message, true); }
        });
        const back = el('button', { className: 'btn', type: 'button', text: '返回预设' });
        back.onclick = () => this.dismissModal();
        this.openModal('导入选课预设', [box, confirmLabel], [back, okBtn]);
      },

      presetBatchContexts(preset) {
        const map = new Map();
        const scan = (cat, campus) => {
          if (!cat?.batchCode || termMismatch([cat], preset.term)) return;
          const context = map.get(cat.batchCode) || {};
          for (const key of ['beginTime', 'endTime', 'serverTime']) {
            const time = normalizeSchoolTime(cat[key] || (key === 'beginTime' && cat.batchBeginTime));
            if (time) context[key] = time;
          }
          if (campus) context.campus = campus;
          map.set(cat.batchCode, context);
        };
        for (const c of this.loadedCatalogs.values()) scan(c);
        for (const c of this.localCatalogs) scan(c);
        for (const c of (this.catalogsCache || [])) scan(c);
        for (const c of ((this.state && this.state.catalogs) || [])) scan(c);
        const ctx = this.liveCatalogContext || {};
        for (const b of (Array.isArray(ctx.batches) ? ctx.batches : [])) {
          scan({ ...b, term: b.term || ctx.term, batchCode: b.code }, b.campus);
        }
        for (const t of preset.targets || []) scan(t);
        scan(preset, preset.campus);
        return map;
      },

      resolvePresetTargetStartIso(preset, t, contexts = this.presetBatchContexts(preset)) {
        const batch = contexts.get(t.batchCode || preset.batchCode);
        const ms = [t.startAt, preset.startAt, t.beginTime, t.batchBeginTime, batch?.beginTime]
          .map(Rules.parseBeijingTime).find(Number.isFinite);
        return ms == null ? null : new Date(ms).toISOString();
      },

      async applyPresetToTasks() {
        const d = this.collectPresetDraftFromDom();
        if (!d || !d.targets.length) { this.toast('当前预设没有目标可应用', true); return; }
        const profileId = this.state?.activeProfileId || null;
        const orders = this.selectedPresetOrders();
        const targets = orders === undefined ? d.targets : Rules.selectedPresetTargets(d.targets, orders);
        if (!targets.length) {
          this.showPresetMsg('请先勾选要加入活动任务的课程', true);
          return;
        }
        const preset = this.buildPresetPayload({ ...d, targets });
        if (termMismatch(preset.targets, preset.term)) {
          this.showPresetMsg('目标学期与预设不一致，请按学期分开应用', true);
          return;
        }
        const ordered = preset.targets;
        const unconfirmedIncomplete = ordered.filter(t => t.catalogComplete === false && t.catalogConfirmed !== true);
        if (unconfirmedIncomplete.length) {
          this.showPresetMsg('应用前预检未通过：以下目标来自不完整目录（截断/缺页/重复页）且未记录人工确认，请核对目录，移除对应目标后从目录重新投入并确认：\n' +
            unconfirmedIncomplete.map(t => `- ${t.courseName || t.courseNumber}（班号 ${t.teachingClassId}）`).join('\n'), true);
          return;
        }
        const tasks = [];
        const missingTime = [];
        const contexts = this.presetBatchContexts(preset);
        ordered.forEach((t, i) => {
          const startIso = this.resolvePresetTargetStartIso(preset, t, contexts);
          if (t.mode === 'grab' && !startIso) {
            missingTime.push(`${i + 1}. ${t.courseName || t.courseNumber}（班号 ${t.teachingClassId}）`);
          }
          const batchCode = t.batchCode || preset.batchCode;
          const merged = { ...t };
          for (const [key, value] of Object.entries(contexts.get(batchCode) || {})) {
            if (!merged[key]) merged[key] = value;
          }
          if (!merged.isMajor && batchCode === preset.batchCode) merged.isMajor = preset.isMajor;
          const selection = selectionContext(merged);
          const task = {
            ...selection, credit: t.credits || undefined, fallbackForOrder: t.fallbackForOrder,
            presetId: preset.presetId,
            courseNumber: String(t.courseNumber), courseName: t.courseName || '',
            teachingClassId: String(t.teachingClassId), testTeachingClassId: t.testTeachingClassId || '',
            teacher: t.teacherName || '', place: t.teachingPlace || '', teachingPlace: t.teachingPlace || '',
            mode: Rules.taskModeName(t.mode || 'snip'), order: i + 1, confirmed: true,
            term: t.term || preset.term || '', batchCode,
          };
          task.campus = selection.campus !== undefined ? selection.campus : String(merged.campus === undefined || merged.campus === null ? '' : merged.campus).trim();
          task.isMajor = selection.isMajor !== undefined ? selection.isMajor : normalizeIsMajorText(merged.isMajor, merged.teachingClassType || merged.queryType || merged.submitType);
          task.beginTime = selection.beginTime !== undefined ? selection.beginTime : normalizeSchoolTime(merged.beginTime);
          task.endTime = selection.endTime !== undefined ? selection.endTime : normalizeSchoolTime(merged.endTime);
          task.serverTime = selection.serverTime !== undefined ? selection.serverTime : normalizeSchoolTime(merged.serverTime);
          for (const flag of ['canSelect', 'isConflict', 'catalogComplete', 'catalogConfirmed', 'alreadySelected']) {
            if (typeof t[flag] === 'boolean') task[flag] = t[flag];
          }
          // 完整同步后按最新已选清单预检，旧预设可能仍标记退选前的班级。
          if (this.state?.syncedSelectionBatches?.includes(batchCode)) delete task.alreadySelected;
          if (t.mode === 'grab' && startIso) task.startAt = startIso;
          tasks.push(task);
        });
        if (missingTime.length) {
          this.showPresetMsg('以下目标缺少开抢时间，请填写预设级开始时间（北京时间）或刷新对应批次后再应用。\n' + missingTime.join('\n'), true);
          return;
        }
        const hasPlaceMap = new Map(tasks.map(t => [t.teachingClassId, String(t.place || '').trim()]));
        const pf = Rules.preflightPlanTargets(tasks, {
          selectedCourses: this.getSelectedCoursesFor(tasks),
        });
        const blockers = pf.blockers.filter(b => b.code !== 'time_unparseable' || (hasPlaceMap.get(b.teachingClassId) || '').length > 0);
        if (blockers.length) {
          this.showPresetMsg('应用前预检未通过（未加入任务）：\n' + blockers.map(b => b.message).join('\n'), true);
          return;
        }
        try {
          const res = await api('/api/courses/batch-add', 'POST', { profileId, tasks });
          if (!await this.applyBackendResult(res, profileId)) return;
          const incompleteNote = tasks.some(t => t.catalogComplete === false)
            ? '提示：该预设含不完整目录来源（截断/缺页/重复页），请核对后再执行。\n'
            : '';
          const fallbackCount = tasks.filter(t => t.fallbackForOrder).length;
          const primaryCount = tasks.length - fallbackCount;
          const summary = `${primaryCount} 门首选（含独立）、${fallbackCount} 个备选，共 ${tasks.length} 个任务`;
          this.showPresetMsg(incompleteNote + `已按 order 1..${tasks.length} 一次校验并加入任务表：${summary}（引擎按到达执行时间与 order 调度）。`, false);
          this.toast(`已按 order 加入：${summary}`);
        } catch (e) {
          this.showPresetMsg('应用预设失败：' + e.message, true);
        }
      },

      showPresetMsg(text, isError) {
        const box = $('presetMsgBox');
        if (!box) { this.toast(text, isError); return; }
        box.replaceChildren(el('div', { className: 'banner-note ' + (isError ? 'bad' : ''), text }));
        const modalBody = $('modalBody');
        if (modalBody) modalBody.scrollTop = 0;
        if (isError) this.toast(text, true);
      },

      // ---------- 应用内单次预约（对接 src/server.js appointment 契约） ----------
      getAppointment() {
        return (this.state && (this.state.appointment || this.state.runtime?.appointment)) || null;
      },

      appointmentTaskIds(options = {}) {
        const courses = this.state?.courses || [];
        const targets = options.presetDraft?.targets;
        if (!options.presetDraft) {
          const wantMode = Rules.storedTaskMode(options.mode);
          return courses.filter(course => wantMode && Rules.storedTaskMode(course.mode || 'snip') === wantMode &&
            (options.rebuild ? this.selectedIds.has(course.id) : (!this.selectedIds.size || this.selectedIds.has(course.id)))).map(course => course.id);
        }
        if (!Array.isArray(targets) || !targets.length || termMismatch(targets, options.presetDraft.term)) return [];
        const matches = targets.map(target => courses.filter(course =>
          course.courseNumber === target.courseNumber &&
          course.teachingClassId === target.teachingClassId &&
          (course.testTeachingClassId || '') === (target.testTeachingClassId || '') &&
          normalizeTerm(course.term) === (normalizeTerm(target.term) || normalizeTerm(options.presetDraft.term)) &&
          course.batchCode === (target.batchCode || options.presetDraft.batchCode) &&
          (!target.dryRun || course.dryRun === true)
        ));
        if (matches.some(items => items.length !== 1)) return [];
        const ids = matches.map(items => items[0].id);
        const requested = new Set(ids);
        if (courses.some(c => requested.has(c.fallbackFor) && !requested.has(c.id))) return [];
        for (const [index, target] of targets.entries()) {
          const parent = target.fallbackForOrder;
          const course = matches[index][0];
          if ((course.fallbackFor || null) !== (parent ? ids[parent - 1] : null)) return [];
          if (parent && course.fallbackRank !== index + 1 - parent) return [];
        }
        return ids;
      },

      apptStartIso(a) { return a ? (a.startAt || a.scheduledAt || '') : ''; },
      appointmentModeLabel(mode) {
        return { grab: '抢课', snip: '蹲课' }[Rules.storedTaskMode(mode)] || '';
      },
      isApptPending(a) { return !!a && ['expired-pending-confirm', 'pending-confirm'].includes(a.status); },

      appointmentCountdownText() {
        const a = this.getAppointment();
        const startIso = this.apptStartIso(a);
        if (!a || !startIso) return '—';
        const ms = new Date(startIso).getTime() - Date.now();
        if (this.isApptPending(a) || ms <= 0) return `已过期 ${formatCountdownText(ms)}（待本人确认）`;
        return `剩余 ${formatCountdownText(ms)}`;
      },

      paintAppointmentBadge() {
        const b = $('appointmentBadge');
        if (!b) return;
        const a = this.getAppointment();
        const startIso = this.apptStartIso(a);
        b.className = 'chip appt-chip';
        const label = '预约' + this.appointmentModeLabel(a?.mode);
        if (a && a.status === 'scheduled' && startIso) {
          const ms = new Date(startIso).getTime() - Date.now();
          const short = isoToBeijingInput(startIso).slice(5, 16).replace('T', ' ') || '';
          b.textContent = `${label} ${short} · ${ms > 0 ? formatCountdownText(ms) : '即将'}`;
          b.className = 'chip appt-chip scheduled';
        } else if (this.isApptPending(a)) {
          b.textContent = label + '待本人确认';
          b.className = 'chip appt-chip expired';
        } else if (a && a.status === 'fired') {
          b.textContent = label + '已触发';
        } else if (a && a.status === 'failed') {
          b.textContent = label + '触发失败';
          b.className = 'chip appt-chip expired';
        } else {
          b.textContent = '无预约';
        }
        if (a && a.status !== 'fired' && a.status !== 'cancelled' && this._appointmentProblemsPid === this.state?.activeProfileId && Array.isArray(this._appointmentProblems) && this._appointmentProblems.length) {
          b.classList.add('invalid');
          b.textContent += ' · 预约失效';
          b.title = '预约存在问题，到点不会执行，点击查看详情并重新预约';
        }
      },

      renderAppointmentBadge() {
        this.paintAppointmentBadge();
        try {
          if (!$('appointmentBadge') || this._apptProbTimer || this._apptProbInflight) return;
          const delay = Math.max(60, 4000 - (Date.now() - (this._apptProbFetchAt || 0)));
          this._apptProbTimer = setTimeout(() => {
            this._apptProbTimer = null;
            if (!lifecycle.signal.aborted) this.refreshAppointmentProblems().catch(() => {});
          }, delay);
        } catch (_) {}
      },

      async refreshAppointmentProblems() {
        const profileId = this.state?.activeProfileId || null;
        if (!profileId) {
          this._appointmentProblems = [];
          this._appointmentProblemsPid = null;
          this.paintAppointmentBadge();
          return;
        }
        if (this._apptProbInflight) return;
        this._apptProbInflight = true;
        try {
          const res = await api('/api/appointment');
          this._apptProbFetchAt = Date.now();
          if (this.state?.activeProfileId !== profileId) return;
          this._appointmentProblems = Array.isArray(res.problems) ? res.problems : [];
          this._appointmentProblemsPid = profileId;
          this.paintAppointmentBadge();
        } catch (_) {
          this._apptProbFetchAt = Date.now();
        } finally {
          this._apptProbInflight = false;
        }
      },

      async openAppointmentModal(options = {}) {
        const fromPreset = options.fromPreset || !!$('presetEditorBox');
        const source = $('modalBody').firstElementChild;
        const st = this.state || {};
        const profileId = st.activeProfileId || null;
        if (!profileId) {
          const createBtn = el('button', { className: 'btn primary', type: 'button', text: '新建个人档案后继续' });
          createBtn.addEventListener('click', () => this.openNewProfileModal(() => this.openAppointmentModal(options)));
          const closeBtn = el('button', { className: 'btn', type: 'button', text: '关闭' });
          closeBtn.addEventListener('click', () => this.closeModal());
          this.openModal('应用内单次预约', [
            el('div', { className: 'banner-note warn', text: '应用内预约绑定个人档案下的当前任务列表，请先新建或选择一个个人档案。' }),
          ], [createBtn, closeBtn]);
          return;
        }

        // 拉一次最新 state 确保看到持久化恢复后的预约（过期/条件变更 → pending-confirm），同时取预约自检 problems
        let apptCheck = null;
        try {
          const [fresh, ap] = await Promise.all([api('/api/state'), api('/api/appointment').catch(() => null)]);
          apptCheck = ap;
          if (this.state?.activeProfileId !== profileId || fresh.activeProfileId !== profileId) return;
          this.renderState(fresh);
        } catch (_) {}

        if (this.state?.activeProfileId !== profileId || $('modalBody').firstElementChild !== source) return;
        const cur = this.state || {};
        const a = this.getAppointment();
        const startIso = this.apptStartIso(a);
        const pending = !options.rebuild && this.isApptPending(a);
        if (apptCheck && Array.isArray(apptCheck.problems) && cur.activeProfileId === profileId) {
          this._appointmentProblems = apptCheck.problems;
          this._appointmentProblemsPid = profileId;
          this.paintAppointmentBadge();
        }
        const body = [];

        const card = el('div', { className: 'appt-card' });
        const validAppt = a && a.status !== 'cancelled' && !!startIso;
        card.appendChild(el('strong', { text: validAppt ? '当前预约信息' : '当前无有效预约' }));
        if (validAppt) {
          const ownerProfile = (cur.profiles || []).find(p => p.profileId === a.profileId);
          const ownerLabel = ownerProfile ? `${ownerProfile.displayName}（${ownerProfile.maskedAccountId || ''}）` : (a.profileId === profileId && cur.profile ? cur.profile.displayName : (a.profileId || '未知'));
          card.appendChild(el('p', { text: `所属档案：${ownerLabel}${a.profileId !== profileId ? '（注意：预约属于另一档案，切回该档案后处理）' : ''}` }));
          card.appendChild(el('p', { text: `预约日期与时间：${formatBeijingFull(startIso)}` }));
          card.appendChild(el('div', { className: pending ? 'appt-countdown-big expired' : 'appt-countdown-big', id: 'apptCountdownText', text: this.appointmentCountdownText() }));
          const statusText = {
            scheduled: '已预约：到点自动触发一次',
            'expired-pending-confirm': '待本人确认：预约已过期或任务/演练设置已变化，按规则不自动补跑',
            fired: '已触发执行（防重发已先落盘）',
            failed: '触发失败：请检查任务与页面状态',
          }[a.status] || a.status;
          card.appendChild(el('p', { className: 'muted', text: `状态：${statusText}` }));
          card.appendChild(el('p', { className: 'muted', text: `预约模式：${this.appointmentModeLabel(a.mode) || '按绑定任务执行'} ｜ 绑定任务数：${Array.isArray(a.taskIds) ? a.taskIds.length : '—'} ｜ 预约设定时演练状态：${a.dryRun === false ? '非演练' : '默认演练 0 提交'}` }));
        }
        card.appendChild(el('p', { className: 'muted', text: `预约只触发一次，重启后恢复预约信息；过期或条件变化均交回本人确认。执行遵守当前演练开关（当前：${cur.settings?.dryRun !== false ? '默认演练 0 提交' : '非演练模式'}）与待核验保护。` }));
        const apptProblems = (this._appointmentProblemsPid === profileId && Array.isArray(this._appointmentProblems)) ? this._appointmentProblems : [];
        if (!options.rebuild && a && a.status !== 'fired' && a.status !== 'cancelled' && apptProblems.length) {
          const banner = el('div', { className: 'banner-note bad', id: 'apptProblemsBanner' }, [
            el('strong', { text: '预约已失效，到点不会执行，请重新预约' }),
            ...apptProblems.map(p => el('div', { text: `• ${p.message || p.code}` })),
          ]);
          const rebuildBtn = el('button', { className: 'btn small warning', type: 'button', text: '重建预约', attrs: { id: 'apptRebuildButton' } });
          rebuildBtn.addEventListener('click', () => {
            const origIds = Array.isArray(a.taskIds) ? a.taskIds : [];
            const curCourses = this.state?.courses || [];
            const survivingAll = origIds.filter(id => curCourses.some(t => t.id === id));
            const wantMode = Rules.storedTaskMode(a.mode) || Rules.storedTaskMode(curCourses.find(t => t.id === survivingAll[0])?.mode) || 'grab';
            this.selectedIds = new Set(survivingAll.filter(id => Rules.storedTaskMode(curCourses.find(t => t.id === id)?.mode || 'snip') === wantMode));
            this.renderTaskTable();
            this.openAppointmentModal({ fromPreset, mode: wantMode, rebuild: true, rebuildOrigIds: origIds }).catch(e => this.toast(e.message || '打开重建预约失败', true));
          });
          banner.appendChild(el('div', { className: 'btn-bar' }, [rebuildBtn]));
          body.push(banner);
        }
        body.push(card);

        // 徽标只管理原绑定。过期时从任一入口打开都必须保留原范围。
        const entryMode = Rules.storedTaskMode(options.mode);
        const manage = options.rebuild ? false : (pending || (!entryMode && !options.presetDraft));
        const mode = manage ? Rules.storedTaskMode(a?.mode) : entryMode;
        const modeLabel = this.appointmentModeLabel(mode);
        const boundIds = pending || a?.status === 'scheduled' ? a.taskIds || [] : [];
        const requested = manage ? boundIds : this.appointmentTaskIds(options);
        const groupIds = new Set(requested);
        if (!manage) {
          for (const task of cur.courses || []) {
            if (task.fallbackFor && groupIds.has(task.id)) groupIds.add(task.fallbackFor);
          }
          for (const task of cur.courses || []) {
            if (groupIds.has(task.fallbackFor)) groupIds.add(task.id);
          }
        }
        let taskIds = Array.from(groupIds);
        let currentCount = taskIds.length;
        const running = !!cur.runtime?.running;
        if (pending) {
          body.push(el('div', { className: 'banner-note warn', text: `当前预约处于待确认状态：${a.note || (new Date(startIso).getTime() <= Date.now() ? '预约时间已过未执行' : '任务列表或演练/入口设置已发生变化')}。请选择立即执行、改约或取消。` }));
          const runNowBtn = el('button', { className: 'btn small warning', type: 'button', text: '立即启动原预约任务', disabled: running || !currentCount, attrs: { id: 'apptRunNowButton' } });
          runNowBtn.addEventListener('click', async () => {
            try {
              const res = await api('/api/appointment/reconfirm', 'POST', { profileId, appointmentId: a.id, confirm: true, runNow: true });
              if (!await this.applyBackendResult(res, profileId)) return;
              this.closeModal();
              this.toast('已启动原预约绑定的任务');
            } catch (e) { this.toast('立即执行失败：' + e.message, true); }
          });
          body.push(el('div', { className: 'btn-bar' }, [runNowBtn]));
        }

        const dtInput = el('input', { type: 'datetime-local', id: 'apptTimeInput', attrs: { step: '0.001' } });
        dtInput.value = options.presetStartLocal || isoToBeijingInput(validAppt && a.status === 'scheduled' ? startIso : '', true) || new Date(Date.now() + 8 * 3600_000 + 10 * 60_000).toISOString().slice(0, 16);
        body.push(el('div', { className: 'form-grid' }, [
          el('div', { className: 'form-field full' }, [el('label', { text: '预约日期与北京时间' }), dtInput]),
        ]));
        let scopeText;
        if (manage) {
          scopeText = currentCount ? `改约保留原预约范围：仍绑定原预约的 ${currentCount} 个任务（模式：${modeLabel || '原任务绑定'}，不随勾选变化）。`
            : '请从活动任务栏选择「预约抢课」或「预约蹲课」。';
        } else if (options.presetDraft) {
          scopeText = `【按预设预约】按预设范围绑定 ${currentCount} 个匹配任务，不受主页勾选影响。`;
        } else if (!currentCount) {
          scopeText = this.selectedIds.size ? `【预约${modeLabel}】已勾选的任务中没有${modeLabel}任务，请重新勾选。` : `【预约${modeLabel}】请先添加${modeLabel}任务。`;
        } else {
          const prefix = `【预约${modeLabel}】`;
          if (currentCount > requested.length) scopeText = `${prefix}已选 ${requested.length} 个${modeLabel}任务，整组预约首选和备选共 ${currentCount} 个任务。`;
          else if (this.selectedIds.size) scopeText = `${prefix}本次预约只绑定勾选的 ${currentCount} 个${modeLabel}任务。`;
          else scopeText = `${prefix}未勾选任何任务：本次预约将绑定全部 ${currentCount} 个${modeLabel}任务。`;
        }
        if (currentCount && a?.status === 'scheduled') scopeText += '每个档案只保留一份预约，保存后将替换当前预约。';
        if (options.rebuild) scopeText = `【重建预约】本次绑定 ${currentCount} 个任务（请核对下方勾选并确认保存）。`;
        const scopeEl = el('p', { className: currentCount ? 'muted' : 'red', text: scopeText, attrs: { id: 'apptScopeText' } });
        body.push(scopeEl);
        if (cur.settings?.dryRun !== false) {
          body.push(el('div', { className: 'banner-note warn', text: '默认演练已开启，到点仅演练，0 次选课提交。正式抢课请先关闭演练并确认，再设置预约。', attrs: { id: 'apptDryRunNotice' } }));
        }
        if (cur.settings?.autoConfirm === false) {
          body.push(el('div', { className: 'banner-note warn', text: '自动确认已关闭，抢课直选将转人工处理。请先在时间间隔设置中开启自动确认，再预约。', attrs: { id: 'apptAutoConfirmNotice' } }));
        }
        body.push(el('p', { className: 'muted', text: '请提前点「登录」，使用当前档案的账号，确保工作台保持运行、引擎空闲。晚于预约时间的任务按各自任务开抢时间执行。', attrs: { id: 'apptPreconditionsNotice' } }));
        if (!currentCount && options.presetDraft && !manage) body.push(el('p', { className: 'red', text: '没有匹配的任务，请先将预设应用到任务表。' }));
        if (running) body.push(el('p', { className: 'red', text: '请先停止运行中的任务再设置预约。' }));

        const foot = [];
        const setBtn = el('button', { className: 'btn warning', type: 'button', title: '到点后自动启动所选任务，请核对档案、时间和演练设置', text: a && a.status === 'scheduled' ? '替换为新预约时间' : (pending ? '改约到该时间' : '创建预约'), attrs: { id: 'apptSaveButton' } });
        setBtn.addEventListener('click', async () => {
          const iso = beijingInputToIso(dtInput.value);
          if (!iso) { this.toast('请填写有效的预约日期与北京时间', true); return; }
          if (new Date(iso).getTime() <= Date.now()) { this.toast('预约时间必须晚于当前北京时间', true); return; }
          try {
            if (!taskIds.length) { this.toast('预约目标已变化，请先将预设目标应用到任务表或重新选择任务', true); return; }
            if (options.rebuild && !taskIds.length) { this.toast('请先勾选至少一个任务再保存预约', true); return; }
            const route = pending ? '/api/appointment/reconfirm' : '/api/appointment';
            const body = { profileId, appointmentId: a?.id, scheduledAt: iso, confirm: true, taskIds };
            if (!pending && mode) body.mode = mode;
            const res = await api(route, 'POST', body);
            if (!await this.applyBackendResult(res, profileId)) return;
            this.toast(`预约已保存（绑定 ${taskIds.length} 个目标；重启恢复，过期不补跑）`);
            if (setBtn.isConnected) this.openAppointmentModal({ fromPreset });
          } catch (e) { this.toast('设置预约失败：' + e.message, true); }
        });
        setBtn.disabled = !currentCount || running;
        if (options.rebuild) {
          const origIds = Array.isArray(options.rebuildOrigIds) ? options.rebuildOrigIds : (Array.isArray(a?.taskIds) ? a.taskIds : []);
          const curCourses = this.state?.courses || [];
          const missingCount = origIds.filter(id => !curCourses.some(t => t.id === id)).length;
          const rebuildNotice = el('div', { className: 'banner-note warn', id: 'apptRebuildNotice' });
          const listBox = el('div', { id: 'apptRebuildTaskList', className: 'appt-rebuild-list' });
          const candidates = curCourses.filter(t => Rules.storedTaskMode(t.mode || 'snip') === mode);
          const syncRebuild = () => {
            const selected = Array.from(this.selectedIds);
            const req = candidates.filter(t => selected.includes(t.id)).map(t => t.id);
            const idsSet = new Set(req);
            for (const t of curCourses) if (t.fallbackFor && idsSet.has(t.id)) idsSet.add(t.fallbackFor);
            for (const t of curCourses) if (idsSet.has(t.fallbackFor)) idsSet.add(t.id);
            taskIds = Array.from(idsSet);
            currentCount = taskIds.length;
            this.selectedIds = new Set(taskIds);
            listBox.querySelectorAll('input[type="checkbox"]').forEach(cb => { cb.checked = idsSet.has(cb.getAttribute('data-appt-rebuild-id')); });
            scopeEl.textContent = `【重建预约】本次绑定 ${currentCount} 个任务（原绑定 ${origIds.length} 个，缺失 ${missingCount} 个）。`;
            scopeEl.className = currentCount ? 'muted' : 'red';
            setBtn.disabled = !currentCount || running;
            rebuildNotice.replaceChildren(
              el('div', { text: `重建预约：原绑定 ${origIds.length} 个任务，缺失 ${missingCount} 个（已不在任务表）；当前勾选/绑定 ${currentCount} 个。请核对勾选后确认保存。` }),
              currentCount ? null : el('div', { text: '当前未选中任何任务，请在下方重新勾选任务后再保存。' }),
            );
          };
          for (const t of candidates) {
            const cb = el('input', { type: 'checkbox', checked: this.selectedIds.has(t.id), attrs: { 'data-appt-rebuild-id': t.id, 'aria-label': `选择重建任务 ${t.courseName || t.courseNumber} ${t.teachingClassId}` } });
            cb.addEventListener('change', () => {
              if (cb.checked) this.selectedIds.add(t.id); else this.selectedIds.delete(t.id);
              syncRebuild();
            });
            listBox.appendChild(el('label', { className: 'check-label rebuild-item' }, [
              cb, el('span', { text: `${t.courseName || t.courseNumber}（${t.courseNumber} / 班号 ${t.teachingClassId}${t.fallbackFor ? ' · 备选' : ''}）` }),
            ]));
          }
          body.splice(body.indexOf(scopeEl) + 1, 0, rebuildNotice, listBox);
          syncRebuild();
          setBtn.textContent = '确认保存新预约';
        }

        const cancelBtn = el('button', { className: 'btn danger', type: 'button', text: '取消预约', disabled: !(validAppt && (a.status === 'scheduled' || pending)), attrs: { id: 'apptCancelButton' } });
        cancelBtn.addEventListener('click', async () => {
          try {
            const res = await api('/api/appointment', 'DELETE', { profileId, appointmentId: a.id });
            if (!await this.applyBackendResult(res, profileId)) return;
            this.toast('已取消预约');
            if (setBtn.isConnected) this.openAppointmentModal({ fromPreset });
          } catch (e) { this.toast('取消预约失败：' + e.message, true); }
        });
        foot.push(setBtn, cancelBtn);

        const closeB = el('button', { className: 'btn', type: 'button', text: fromPreset ? '返回预设' : '关闭' });
        closeB.addEventListener('click', () => this.dismissModal());
        foot.push(closeB);
        this.openModal(manage ? '管理预约' : (options.presetDraft ? '按预设预约' : '预约' + modeLabel), body, foot,
          fromPreset ? () => this.openPresetsPage() : null);
      },

      batchAction(action) {
        return this._batchActionImpl(action);
      },
      async _batchActionImpl(action) {
        let ids = Array.from(this.selectedIds);
        if (!ids.length) { this.toast('请先勾选至少一个任务', true); return; }
        if (action === 'delete') {
          const all = this.state?.courses || [];
          const byId = new Map(all.map(c => [c.id, c]));
          const selectedSet = new Set(ids);
          const extraFallbackIds = [];
          for (const id of ids) {
            const task = byId.get(id);
            if (!task || task.fallbackFor || !this.collapsedFallbackIds.has(task.id)) continue;
            for (const fid of task.fallbackIds || []) {
              if (!selectedSet.has(fid) && byId.has(fid)) extraFallbackIds.push(fid);
            }
          }
          if (extraFallbackIds.length) {
            const extraTasks = extraFallbackIds.map(fid => byId.get(fid));
            if (extraTasks.some(item => item.submissionInFlight || this.taskNeedsVerification(item))) {
              this.toast('折叠组内还有待核验或提交中的备选任务，请展开核验后再删除', true);
              return;
            }
            const names = extraTasks.map(item => item.courseName || item.courseNumber || item.teachingClassId).slice(0, 5).join('、');
            const msg = `勾选的折叠分组还有 ${extraFallbackIds.length} 个被折叠隐藏的备选任务将一并删除（${names}${extraFallbackIds.length > 5 ? ' 等' : ''}）。\n` +
              `本次共删除 ${ids.length + extraFallbackIds.length} 个本地任务（不代表退选学校课程），是否连同这些备选一起删除？`;
            if (!confirmFn(msg)) { this.toast('已取消批量删除，未删除任何任务'); return; }
            ids = ids.concat(extraFallbackIds);
          } else if (!confirmFn(`批量删除 ${ids.length} 个本地任务（不代表退选学校课程）？`)) {
            return;
          }
        }
        try {
          const path = action === 'delete' ? '/api/courses/batch-delete' : '/api/courses/batch-status';
          const body = action === 'delete' ? { ids } : { ids, action };
          this.renderState(await api(path, 'POST', body));
          if (action === 'delete') this.selectedIds.clear();
          this.renderTaskTable();
          this.toast(action === 'delete' ? `已批量删除 ${ids.length} 个本地任务` : '批量状态已更新');
        } catch (e) {
          this.toast(`批量操作失败：${e.message}`, true);
          try { this.renderState(await api('/api/state')); } catch (_) {}
        }
      },
    };

    return controller;
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.JnuWorkbench = { createWorkbench };
    window.addEventListener('DOMContentLoaded', () => {
      window.jnuWorkbench = createWorkbench().init();
    });
  }
  return {
    createWorkbench, STATUS_LABELS, buildFictionalCatalog, buildDemoCatalogSnapshots,
    isoToBeijingInput, beijingInputToIso, formatBeijingFull, formatCountdownText,
  };
});
