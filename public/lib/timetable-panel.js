'use strict';

function createTimetablePanel(workbench, { api, downloadFn }) {
  const page = document.getElementById('timetablePage');
  const dialog = document.getElementById('timetableDialog');
  const host = page || dialog;
  const pageMode = Boolean(page);
  if (!host) return { open() {}, close() {}, refresh() {} };
  const view = document.getElementById('timetableView');
  const status = document.getElementById('timetableStatus');
  const term = document.getElementById('timetableTerm');
  const week = document.getElementById('timetableWeek');
  const preset = document.getElementById('timetablePreset');
  const filters = Array.from(host.querySelectorAll('.schedule-filters input[value]'));
  const exportButton = document.getElementById('exportTimetableButton');
  const printButton = document.getElementById('printTimetableButton');
  const schoolButton = document.getElementById('readSchoolTimetable');
  const selectedInput = host.querySelector('input[value="selected"]');
  const primaryOnlyToggle = document.getElementById('timetablePrimaryOnly');
  const unscheduled = document.getElementById('timetableUnscheduled');
  let generation = 0;
  let draft = null;
  let courses = [];
  let visible = [];
  let lastRows = '';
  let exporting = false;
  let active = false;
  let returnPageId = null;
  let returnPane = null;
  let opening = false;
  let pastLoadAttempted = false;
  let schoolRequest = 0;
  let school = null;
  let displayedTerm = null;
  let unscheduledRows = [];
  let forbiddenView = null;

  week.add(new Option('全部周次', '0'));
  for (let n = 1; n <= 30; n++) week.add(new Option('第 ' + n + ' 周', String(n)));

  function workspaceController() {
    return workbench.workspace || workbench.workspaceController;
  }

  function isVisibleNow() {
    return pageMode ? !!(page && page.isConnected && !page.hidden) : !!(dialog && dialog.open);
  }

  function clearState() {
    generation++;
    schoolRequest++;
    school = null;
    displayedTerm = null;
    unscheduledRows = [];
    forbiddenView = null;
    status.classList.remove('red', 'login-pending');
    if (schoolButton) schoolButton.disabled = false;
    view.replaceChildren();
    if (unscheduled) unscheduled.replaceChildren();
    preset.replaceChildren();
    term.replaceChildren();
    status.textContent = '';
    document.getElementById('timetablePrintTitle').textContent = '';
    draft = null;
    visible = [];
    courses = [];
    updateControls(false);
    lastRows = '';
    active = false;
  }

  function prepare(source, currentDraft) {
    clearState();
    draft = currentDraft;
    const plans = workbench.state?.presets || [];
    preset.replaceChildren(...plans.map(p => new Option(p.name, p.presetId)));
    if (draft) {
      preset.add(new Option('编辑中 · ' + draft.name, 'draft'), 0);
      preset.value = 'draft';
    }
    preset.disabled = !preset.options.length;
    if (preset.disabled) preset.add(new Option('暂无预设', ''));
    const groups = sources();
    for (const input of filters) {
      input.disabled = (input.value === 'preset' && preset.disabled) || (input.value === 'past' && !groups.past.length && typeof workbench.loadPastTermCourses !== 'function');
      input.checked = source ? input.value === source : input.value === 'selected';
    }
    week.value = '0';
    primaryOnlyToggle.checked = true;
    term.replaceChildren();
  }

  function close() {
    if (pageMode) {
      const controller = workspaceController();
      const state = controller && typeof controller.getState === 'function' ? controller.getState() : null;
      if (state && state.split && isVisibleNow()) {
        const otherPage = state.pane1PageId === 'timetablePage' ? state.pane2PageId : state.pane1PageId;
        // 只移交焦点时课表仍可见，继续等待当前学期的存档和目录。
        if (!returnPageId || returnPageId === otherPage) {
          if (otherPage) controller.openPage?.(otherPage);
          return;
        }
      }
      clearState();
      if (controller && typeof controller.openPage === 'function') controller.openPage(returnPageId || 'grabTasksPage', { pane: returnPane });
      else if (page) page.hidden = true;
      return;
    }
    if (dialog && dialog.open) dialog.close();
    clearState();
  }

  function sources(timetable = school) {
    const state = workbench.state || {};
    const plan = preset.value === 'draft' ? draft : state.presets?.find(p => p.presetId === preset.value);
    const snapshot = Array.isArray(state.timetableSelectedCourses) ? state.timetableSelectedCourses : (state.selectedCourses || state.knownSelectedRows || []);
    return {
      selected: timetable && timetable.source !== 'empty' ? timetable.courses.map(row => ({ ...row, term: timetable.term })) : snapshot,
      tasks: state.courses || [],
      preset: (plan?.targets || []).map(row => ({ ...row, term: row.term || plan.term, batchCode: row.batchCode || plan.batchCode })),
      past: (Array.isArray(state.pastTermCourses) && state.pastTermCourses.length ? state.pastTermCourses : (Array.isArray(workbench.pastTermCourses) ? workbench.pastTermCourses : (Array.isArray(state.pastTermCourses) ? state.pastTermCourses : []))),
    };
  }

  function open(source, currentDraft) {
    pastLoadAttempted = false;
    if (pageMode) {
      opening = true;
      try {
        const controller = workspaceController();
        if (controller && typeof controller.getState === 'function' && typeof controller.openPage === 'function') {
          const state = controller.getState();
          if (source === 'preset') {
            returnPageId = 'presetsPage';
            returnPane = state.split
              ? (state.pane2PageId === 'presetsPage' ? 2 : (state.pane1PageId === 'presetsPage' ? 1 : state.activePane))
              : 1;
          } else {
            const visible = state.pane1PageId === 'timetablePage' || (state.split && state.pane2PageId === 'timetablePage');
            if (!visible) {
              const previous = state.split ? state.activePageId : state.pane1PageId;
              if (previous && previous !== 'timetablePage') {
                returnPageId = previous;
                returnPane = state.split ? state.activePane : 1;
              }
            } else {
              returnPageId = null;
              returnPane = null;
            }
          }
          controller.openPage('timetablePage');
        } else if (page) {
          page.hidden = false;
        }
        prepare(source, currentDraft);
        active = true;
        const scroller = host.querySelector('.schedule-scroll');
        if (scroller) scroller.scrollTop = 0;
        refresh();
      } finally {
        opening = false;
      }
      return;
    }
    prepare(source, currentDraft);
    if (dialog) dialog.showModal();
    const scroller = host.querySelector('.schedule-scroll');
    if (scroller) scroller.scrollTop = 0;
    active = true;
    refresh();
  }

  function syncPage() {
    if (!pageMode) {
      if (isVisibleNow()) refresh();
      return;
    }
    if (!isVisibleNow()) {
      if (active) clearState();
      return;
    }
    if (opening) return;
    if (!active) {
      returnPageId = null;
      returnPane = null;
      prepare(undefined, null);
      active = true;
    }
    refresh();
  }

  function reset() {
    pastLoadAttempted = false;
    returnPageId = null;
    returnPane = null;
    if (!pageMode && dialog && dialog.open) dialog.close();
    clearState();
  }

  function budget() {
    const saved = workbench.state?.settings;
    const local = window.CourseRules.sameTerm(saved?.creditTerm, term.value) ? saved : null;
    return {
      hasFallbacks: courses.some(course => course.term === term.value && course.fallbackOnly),
      termCreditLimit: local?.termCreditLimit,
      termCredits: local?.termCredits,
    };
  }

  function schoolTerms() {
    const year = new Date().getFullYear();
    const enrolled = Number(String(workbench.state.profile?.accountId || '').slice(0, 4));
    const first = enrolled >= 2000 && enrolled <= year ? enrolled : year - 3;
    const options = new Set(['']);
    for (let start = first; start <= Math.min(first + 3, year); start++) {
      for (const part of [1, 2, 3]) options.add(start + '-' + (start + 1) + '-' + part);
    }
    return options;
  }

  // 自动回退直接同步渲染指定目标学期，避免通用 refresh 在多学期 rows 里另选学期或漏过 drawUnscheduled 的 row.past 放行。
  function renderForbiddenView(view) {
    generation++;
    const { targetTerm, archiveMode, savedAt, statusText, statusRed } = view;
    const catalogs = workbench.loadedCatalogs instanceof Map ? [...workbench.loadedCatalogs.values()] : [];
    const mapped = view.rawRows.map(row => ({
      source: archiveMode ? '本地存档' : '历史课程推算',
      term: targetTerm,
      batchCode: row.batchCode || '',
      courseNumber: row.courseNumber || row.courseCode || '',
      teachingClassId: row.teachingClassId || '',
      testTeachingClassId: row.testTeachingClassId || '',
      courseName: row.courseName || row.name || '',
      credits: row.credits ?? row.credit,
      teacherName: row.teacherName || row.teacher || '',
      teachingPlace: row.teachingPlace || row.place || '',
      localClassId: row.localClassId === true,
      past: false,
      fallbackOnly: false,
      scheduleMissing: row.scheduleMissing === true,
    }));
    courses = window.CourseRules.buildTimetableCourses(mapped, catalogs);
    unscheduledRows = mapped;
    const opts = new Set(schoolTerms());
    opts.add(targetTerm);
    term.replaceChildren(...[...opts].sort().reverse().map(value => new Option(value || '教务当前学期', value)));
    term.value = targetTerm;
    term.disabled = false;
    week.disabled = false;
    primaryOnlyToggle.disabled = false;
    for (const input of filters) input.checked = archiveMode ? input.value === 'selected' : input.value === 'past';
    lastRows = '';
    school = archiveMode ? { source: 'local', term: targetTerm, courses: view.rawRows, savedAt: savedAt || null } : null;
    forbiddenView = view;
    draw();
    status.classList.toggle('red', Boolean(statusRed));
    status.textContent = statusText;
  }

  async function showForbiddenFallback(wanted, error, live, profileId, accountId) {
    const targetTerm = window.CourseRules.normalizeTerm(wanted || term.value || '');
    if (!targetTerm) return false;
    let archive = null;
    try {
      archive = await api('/api/school-timetable', 'POST', { profileId, accountId, term: targetTerm, preferSaved: true });
    } catch (_) { archive = null; }
    if (!live()) return true;
    if (archive && archive.source === 'local' && archive.term === targetTerm && Array.isArray(archive.courses) && archive.courses.length) {
      const savedLabel = archive.savedAt ? new Date(archive.savedAt).toLocaleString('zh-CN') : '时间未知';
      renderForbiddenView({
        targetTerm, rawRows: archive.courses, archiveMode: true, savedAt: archive.savedAt || null,
        statusText: '学校读取失败，正在显示本地存档（非学校最新课表，保存于 ' + savedLabel + '）· ' + error.message,
        statusRed: false, profileId, accountId,
      });
      return true;
    }
    const pastInput = filters.find(input => input.value === 'past');
    if (!pastInput) return false;
    if (typeof workbench.loadPastTermCourses === 'function') {
      pastLoadAttempted = true;
      try { await workbench.loadPastTermCourses(); } catch (_) {}
      if (!live()) return true;
    }
    const statePast = workbench.state && workbench.state.pastTermCourses;
    const pool = Array.isArray(statePast) && statePast.length ? statePast : (Array.isArray(workbench.pastTermCourses) ? workbench.pastTermCourses : []);
    const targetPast = pool.filter(row => row && window.CourseRules.normalizeTerm(row.term) === targetTerm);
    if (!targetPast.length) return false;
    renderForbiddenView({
      targetTerm, rawRows: targetPast, archiveMode: false, savedAt: null,
      statusText: '学校读取失败，依据历史课程推算（仅 ' + targetTerm + '，非学校课表，缺时间地点见下方未排课）· ' + error.message,
      statusRed: false, profileId, accountId,
    });
    return true;
  }

  async function loadSchool(preferSaved, wanted = term.value) {
    const { activeProfileId: profileId, profile, runtime } = workbench.state;
    const accountId = profile?.accountId;
    if (!profileId || !accountId) {
      status.textContent = '请先选择档案并填写学号';
      return;
    }
    const request = ++schoolRequest;
    generation++;
    updateControls(true);
    const live = () => request === schoolRequest && isVisibleNow() &&
      workbench.state.activeProfileId === profileId && workbench.state.profile?.accountId === accountId;
    schoolButton.disabled = true;
    status.classList.remove('red');
    try {
      if (!preferSaved && runtime.login !== 'ok' && !await workbench.waitForSchoolLogin(status, live, 'timetable')) return;
      if (!live()) return;
      status.textContent = preferSaved ? '正在读取课表存档…' : '正在读取教务课表…';
      const result = await api('/api/school-timetable', 'POST', { profileId, accountId, term: wanted, preferSaved });
      if (!live()) return;
      let nextSchool = result;
      if (preferSaved && !wanted) {
        const allowed = schoolTerms();
        const latest = (workbench.state.timetableSelectedCourses || [])
          .map(row => window.CourseRules.normalizeTerm(row.term)).filter(value => allowed.has(value)).sort().pop();
        if (!allowed.has(result.term || '') || latest > (result.term || '')) {
          nextSchool = { source: 'empty', term: latest || '' };
        }
      }
      const leavingFallback = Boolean(forbiddenView);
      forbiddenView = null;
      if (!preferSaved) selectedInput.checked = true;
      if (leavingFallback) for (const input of filters) if (input !== selectedInput) input.checked = false;
      lastRows = '';
      await refresh(null, nextSchool.term || wanted || '', nextSchool);
    } catch (error) {
      if (!live()) return;
      const errBody = error && error.body && typeof error.body === 'object' ? error.body : {};
      if (!preferSaved && errBody.code === 'TIMETABLE_FORBIDDEN') {
        if (await showForbiddenFallback(wanted, error, live, profileId, accountId)) return;
      }
      if (!live()) return;
      if (forbiddenView) {
        forbiddenView.statusText = error.message;
        forbiddenView.statusRed = true;
      }
      if (displayedTerm !== null) {
        term.value = displayedTerm;
      } else if (preferSaved) {
        lastRows = '';
        await refresh(null, wanted, { source: 'empty', term: wanted });
      }
      if (live()) {
        status.classList.add('red');
        status.textContent = error.message;
      }
    } finally {
      if (live()) {
        schoolButton.disabled = false;
        updateControls(false);
      }
    }
  }

  schoolButton?.addEventListener('click', () => loadSchool(false));

  function updateControls(loading) {
    week.disabled = primaryOnlyToggle.disabled = loading;
    printButton.disabled = loading || !visible.length;
    exportButton.disabled = printButton.disabled || exporting;
  }

  function draw() {
    if (week.disabled || !term.selectedOptions.length) return;
    displayedTerm = term.value;
    const scope = primaryOnlyToggle.checked ? window.Timetable.primaryOnly(courses) : courses;
    visible = scope.filter(course => course.term === term.value);
    document.getElementById('timetablePrintTitle').textContent = '我的课表 · ' + term.selectedOptions[0].textContent;
    window.Timetable.render(view, visible, Number(week.value), budget());
    drawUnscheduled(unscheduledRows.filter(row => row.past || row.term === term.value));
    updateControls(false);
  }

  function drawUnscheduled(rows) {
    if (!unscheduled) return;
    const missing = (Array.isArray(rows) ? rows : []).filter(row => !row.teachingClassId || row.scheduleMissing === true || !row.teachingPlace);
    if (!missing.length) { unscheduled.replaceChildren(); return; }
    const title = document.createElement('div');
    title.className = 'timetable-unscheduled-title';
    title.textContent = '未排课（缺班号或上课时间）';
    const list = document.createElement('ul');
    for (const row of missing) {
      const item = document.createElement('li');
      item.textContent = [
        row.courseName || row.courseNumber || '未命名课程',
        row.term || '学期待核对',
        row.teachingClassId && !row.localClassId ? '班号 ' + row.teachingClassId : '班号待核对',
        row.teachingPlace || '上课时间待核对',
      ].join(' · ');
      list.append(item);
    }
    unscheduled.replaceChildren(title, list);
  }

  async function refresh(event, schoolTerm, nextSchool = school) {
    if (!isVisibleNow()) return;
    if (forbiddenView) {
      if (!event) return;
      forbiddenView = null;
      if (event.target === preset) {
        for (const input of filters) input.checked = input.value === 'preset';
      } else if (filters.includes(event.target) && event.target.checked) {
        for (const input of filters) input.checked = input === event.target;
      }
    }
    const showSchool = schoolButton && selectedInput.checked && workbench.state?.profile?.accountId;
    let groups = sources(nextSchool);
    const showPreset = event?.target === preset || (event?.target?.value === 'preset' && event.target.checked);
    const allowed = showSchool ? schoolTerms() : null;
    const requested = showPreset ? window.CourseRules.normalizeTerm(groups.preset[0]?.term) : schoolTerm ?? term.value;
    const preferredTerm = allowed && !allowed.has(requested) ? '' : requested;
    if (schoolButton?.disabled && schoolTerm === undefined) {
      if (!event) return;
      schoolRequest++;
      generation++;
      schoolButton.disabled = false;
      lastRows = '';
    }
    if (showSchool && schoolTerm === undefined) {
      if (!school || (school.term || '') !== preferredTerm) return loadSchool(true, preferredTerm);
    }
    const requestGeneration = generation;
    const pastInput = filters.find(input => input.value === 'past');
    if (pastInput && pastInput.checked && !groups.past.length && !pastLoadAttempted && typeof workbench.loadPastTermCourses === 'function') {
      pastLoadAttempted = true;
      try { await workbench.loadPastTermCourses(); } catch (_) {}
      if (requestGeneration !== generation || !isVisibleNow()) return;
      groups = sources(nextSchool);
      lastRows = '';
    }
    const selected = groups.selected
      .map(row => ({ term: window.CourseRules.normalizeTerm(row.term), batchCode: row.batchCode, courseNumber: row.courseNumber, teachingClassId: row.teachingClassId }));
    const rows = [];
    for (const input of filters) {
      if (!input.checked) continue;
      for (const row of groups[input.value] || []) {
        rows.push({
          source: input.parentElement.textContent.trim(), term: window.CourseRules.normalizeTerm(row.term), batchCode: row.batchCode,
          courseNumber: row.courseNumber, teachingClassId: row.teachingClassId, testTeachingClassId: row.testTeachingClassId,
          courseName: row.courseName, credits: row.credits ?? row.credit, teacherName: row.teacherName || row.teacher,
          teachingPlace: row.teachingPlace || row.place,
          localClassId: row.localClassId === true,
          past: input.value === 'past',
          fallbackOnly: input.value !== 'selected' && !!(row.fallbackForOrder || row.fallbackFor),
          scheduleMissing: row.scheduleMissing === true,
        });
      }
    }
    const missing = rows.filter(row => row.teachingClassId && (!row.teachingPlace || !row.term || row.credits == null || row.credits === ''));
    const summaries = (workbench.state?.catalogs || []).filter(cat => missing.some(row =>
      (!row.batchCode || row.batchCode === cat.batchCode) && (!row.term || window.CourseRules.sameTerm(row.term, cat.term))));
    const { creditTerm, termCredits, termCreditLimit } = workbench.state?.settings || {};
    const settings = JSON.stringify([creditTerm, termCredits, termCreditLimit]);
    const fingerprint = JSON.stringify([rows, selected, summaries.map(cat => cat.catalogId), settings, !!showSchool]);
    if (lastRows === fingerprint) return;
    lastRows = fingerprint;
    const request = ++generation;
    const catalogs = [];
    let failures = 0;
    updateControls(true);
    if (!showSchool) term.disabled = true;
    status.textContent = '正在核对本地目录…';
    for (const summary of summaries) {
      try {
        const id = summary.catalogId;
        const catalog = workbench.loadedCatalogs.get(id) || (await api('/api/catalogs/' + encodeURIComponent(id))).catalog;
        if (request !== generation) return;
        catalogs.push(catalog);
      } catch {
        if (request !== generation) return;
        failures++;
      }
    }
    // 目录补齐后才切换数据源，避免中途换学期时把未显示的课表当成回退目标。
    school = nextSchool;
    // 学校结果可能只给批次。只在批次唯一对应一个学期时补全。
    const termsByBatch = new Map();
    for (const item of [...rows, ...selected, ...(workbench.state?.catalogs || [])]) {
      if (!item.batchCode || !window.CourseRules.normalizeTerm(item.term)) continue;
      if (!termsByBatch.has(item.batchCode)) termsByBatch.set(item.batchCode, new Set());
      termsByBatch.get(item.batchCode).add(window.CourseRules.normalizeTerm(item.term));
    }
    for (const row of [...missing, ...selected]) {
      const matches = termsByBatch.get(row.batchCode);
      if (!row.term && matches?.size === 1) row.term = [...matches][0];
    }
    const terms = [...new Set(rows.map(row => row.term))].sort().reverse();
    const keepTerm = showPreset || schoolTerm || term.options.length > 0;
    const options = allowed || new Set(terms);
    term.replaceChildren(...[...options].sort().reverse().map(value => new Option(value || (showSchool ? '教务当前学期' : '未识别学期'), value)));
    if (!options.size) term.add(new Option('暂无学期', ''));
    term.value = keepTerm && options.has(preferredTerm) ? preferredTerm : terms.find(value => options.has(value)) || '';
    term.disabled = options.size < 2;
    week.disabled = false;
    courses = terms.flatMap(value => window.CourseRules.buildTimetableCourses(rows.filter(row => row.term === value), catalogs));
    for (const course of courses) {
      course.selected = selected.some(row => (row.term === course.term || window.CourseRules.sameTerm(row.term, course.term)) && (row.courseNumber && course.courseNumber
        ? row.courseNumber === course.courseNumber
        : row.batchCode === course.batchCode && row.teachingClassId === course.teachingClassId));
    }
    const messages = [];
    if (failures) messages.push(failures + ' 份目录读取失败');
    if (showSchool && school?.term === term.value && school.source !== 'empty') {
      messages.push('教务课表 ' + school.courses.length + ' 门 · ' + new Date(school.savedAt).toLocaleString('zh-CN'));
    } else if (selectedInput.checked && !selected.some(row => row.term === term.value)) {
      messages.push('请点击“读取课表”');
    }
    if (terms.length > 1) messages.push('共 ' + terms.length + ' 个学期，分开显示');
    if (!courses.length && !selectedInput.checked) messages.push('请勾选有课程的来源');
    status.classList.remove('red');
    status.textContent = messages.join(' · ');
    unscheduledRows = rows;
    draw();
  }

  const pastInput = filters.find(input => input.value === 'past');
  if (pastInput) pastInput.addEventListener('change', () => { if (pastInput.checked) pastLoadAttempted = false; });
  document.getElementById('closeTimetableButton').addEventListener('click', event => {
    event.stopPropagation();
    close();
  });
  if (dialog) dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  for (const input of filters) input.addEventListener('change', refresh);
  term.addEventListener('change', () => {
    status.textContent = '';
    if (forbiddenView) {
      forbiddenView = null;
      school = null;
      selectedInput.checked = true;
      for (const input of filters) if (input !== selectedInput) input.checked = false;
    }
    if (schoolButton && selectedInput.checked && workbench.state.profile?.accountId) {
      if (!term.value) {
        schoolRequest++;
        generation++;
        schoolButton.disabled = false;
        lastRows = '';
        return refresh(null, '', { source: 'empty', term: '', terms: school?.terms });
      }
      return loadSchool(true);
    }
    draw();
  });
  week.addEventListener('change', draw);
  primaryOnlyToggle.addEventListener('change', draw);
  preset.addEventListener('change', event => {
    host.querySelector('input[value="preset"]').checked = true;
    lastRows = '';
    refresh(event);
  });
  printButton.addEventListener('click', () => window.print());
  exportButton.addEventListener('click', async () => {
    const request = generation;
    const snapshot = visible;
    const current = () => request === generation && snapshot === visible;
    exporting = exportButton.disabled = true;
    try {
      const html = await offlineTimetable(snapshot, term.selectedOptions[0].textContent, week.value, budget());
      if (current()) await downloadFn('课表-' + Date.now() + '.html', html, 'text/html;charset=utf-8');
    } catch (error) {
      if (current()) status.textContent = '导出失败，请重试。' + error.message;
    } finally {
      exporting = false;
      exportButton.disabled = printButton.disabled;
    }
  });
  return { open, close, refresh, syncPage, reset };
}

async function offlineTimetable(courses, term, week, budget) {
  const [css, script] = await Promise.all(['/timetable.css', '/lib/timetable.js'].map(async path => {
    const response = await fetch(path);
    if (!response.ok) throw new Error('课表组件加载失败');
    return response.text();
  }));
  // JSON 中的课程名与教室可能包含 HTML 结束标签。
  const data = encodeURIComponent(JSON.stringify({ courses, term, week, budget }));
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>我的课表</title><style>
body{font:14px system-ui,sans-serif;background:#f4f7fb;color:#172c46;margin:16px}
header{display:flex;align-items:center;gap:12px;margin-bottom:12px}
h1{margin:0 auto 0 0;font-size:18px}select,button{padding:6px 12px;font:inherit}
@media print{body{background:white;margin:0}select,button{display:none}header{margin-bottom:2mm}h1{font-size:12pt}}
${css}
</style></head><body>
<header><h1></h1><select aria-label="课表周次"></select><button type="button">打印课表</button></header>
<main class="timetable-view"></main>
<script>${script}</script>
<script>
const snapshot = JSON.parse(decodeURIComponent("${data}"));
document.querySelector('h1').textContent = '我的课表 · ' + snapshot.term;
const week = document.querySelector('select');
week.add(new Option('全部周次', '0'));
for (let i = 1; i <= 30; i++) week.add(new Option('第 ' + i + ' 周', String(i)));
week.value = snapshot.week;
function draw() { Timetable.render(document.querySelector('main'), snapshot.courses, Number(week.value), snapshot.budget); }
week.addEventListener('change', draw);
document.querySelector('button').addEventListener('click', () => window.print());
draw();
</script></body></html>`;
}
