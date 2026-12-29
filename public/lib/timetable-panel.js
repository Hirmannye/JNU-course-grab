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
  const readButton = document.getElementById('readTimetableCredits');
  const primaryOnlyToggle = document.getElementById('timetablePrimaryOnly');
  const unscheduled = document.getElementById('timetableUnscheduled');
  let schoolCredits = null;
  let savedCredits = '';
  let generation = 0;
  let draft = null;
  let courses = [];
  let visible = [];
  let lastRows = '';
  let exporting = false;
  let active = false;
  let returnPageId = 'tasksPage';
  let returnPane = 1;
  let opening = false;
  let pastLoadAttempted = false;

  week.add(new Option('全部周次', '0'));
  for (let n = 1; n <= 30; n++) week.add(new Option('第 ' + n + ' 周', String(n)));

  function workspaceController() {
    return workbench.workspace || workbench.workspaceController;
  }

  function isVisibleNow() {
    return pageMode ? !!(page && page.isConnected && !page.hidden) : !!(dialog && dialog.open);
  }

  function clearState() {
    view.replaceChildren();
    if (unscheduled) unscheduled.replaceChildren();
    preset.replaceChildren();
    term.replaceChildren();
    status.textContent = '';
    document.getElementById('timetablePrintTitle').textContent = '';
    draft = null;
    schoolCredits = null;
    visible = [];
    courses = [];
    lastRows = '';
    active = false;
  }

  function prepare(source, currentDraft) {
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
    const hasRows = groups.selected.length || groups.tasks.length;
    for (const input of filters) {
      input.disabled = (input.value === 'preset' && preset.disabled) || (input.value === 'past' && !groups.past.length && typeof workbench.loadPastTermCourses !== 'function');
      input.checked = source ? input.value === source : input.value === 'selected';
    }
    week.value = '0';
    primaryOnlyToggle.checked = true;
    term.replaceChildren();
  }

  function close() {
    generation++;
    if (pageMode) {
      const controller = workspaceController();
      const state = controller && typeof controller.getState === 'function' ? controller.getState() : null;
      if (state && state.split && isVisibleNow()) {
        // 从预设等页面预览进入时，关闭必须把原页面恢复到原 pane；否则只交焦点，保留独立课表。
        if (returnPageId && returnPageId !== 'timetablePage' && returnPane && controller && typeof controller.openPage === 'function') {
          active = false;
          clearState();
          controller.openPage(returnPageId, { pane: returnPane });
          return;
        }
        const otherPage = state.pane1PageId === 'timetablePage' ? state.pane2PageId : state.pane1PageId;
        const otherPane = state.pane1PageId === 'timetablePage' ? 2 : 1;
        if (otherPage && otherPage !== 'timetablePage' && controller && typeof controller.openPage === 'function') {
          controller.openPage(otherPage, { pane: otherPane });
        }
        return;
      }
      const target = returnPageId && returnPageId !== 'timetablePage' ? returnPageId : 'tasksPage';
      const hasReturnPage = target !== 'timetablePage';
      if (hasReturnPage && returnPane && controller && typeof controller.openPage === 'function') {
        active = false;
        clearState();
        controller.openPage(target, { pane: returnPane });
        return;
      }
      active = false;
      clearState();
      if (controller && typeof controller.openPage === 'function') controller.openPage(target);
      else if (page) page.hidden = true;
      return;
    }
    if (dialog && dialog.open) dialog.close();
    clearState();
  }

  function sources() {
    const state = workbench.state || {};
    const plan = preset.value === 'draft' ? draft : state.presets?.find(p => p.presetId === preset.value);
    return {
      selected: Array.isArray(state.timetableSelectedCourses) ? state.timetableSelectedCourses : (state.selectedCourses || state.knownSelectedRows || []),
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
      if (active) {
        generation++;
        clearState();
      }
      return;
    }
    if (opening) return;
    if (!active) {
      prepare(undefined, null);
      active = true;
    }
    refresh();
  }

  function reset() {
    generation++;
    active = false;
    pastLoadAttempted = false;
    returnPageId = 'tasksPage';
    returnPane = 1;
    if (!pageMode && dialog && dialog.open) dialog.close();
    clearState();
  }

  function budget() {
    const saved = workbench.state?.settings;
    const local = window.CourseRules.sameTerm(saved?.creditTerm, term.value) ? saved : null;
    const school = window.CourseRules.sameTerm(schoolCredits?.creditTerm, term.value) ? schoolCredits : null;
    return {
      hasFallbacks: courses.some(course => course.term === term.value && course.fallbackOnly),
      termCreditLimit: school?.termCreditLimit ?? local?.termCreditLimit,
      termCredits: school?.termCredits ?? local?.termCredits,
    };
  }

  readButton.addEventListener('click', async () => {
    const request = generation;
    const selectedTerm = term.value;
    readButton.disabled = true;
    status.textContent = '正在读取学分…';
    try {
      const result = await workbench.readTermCredits(workbench.state.activeProfileId);
      if (request !== generation || selectedTerm !== term.value) return;
      if (!window.CourseRules.sameTerm(result.creditTerm, selectedTerm)) {
        status.textContent = '官网学期为 ' + result.creditTerm + '，请核对课表学期';
        return;
      }
      schoolCredits = result;
      status.textContent = result.note || '已读取，仅用于本次预览';
      draw();
    } catch (error) {
      if (request === generation) status.textContent = error.message;
    } finally {
      readButton.disabled = false;
    }
  });

  function draw() {
    const scope = primaryOnlyToggle.checked ? window.Timetable.primaryOnly(courses) : courses;
    visible = scope.filter(course => course.term === term.value);
    document.getElementById('timetablePrintTitle').textContent = '我的课表 · ' + term.selectedOptions[0].textContent;
    window.Timetable.render(view, visible, Number(week.value), budget());
    printButton.disabled = !visible.length;
    exportButton.disabled = !visible.length || exporting;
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
        row.teachingClassId ? '班号 ' + row.teachingClassId : '班号待核对',
        row.teachingPlace || '上课时间待核对',
      ].join(' · ');
      list.append(item);
    }
    unscheduled.replaceChildren(title, list);
  }

  async function refresh(event) {
    if (!isVisibleNow()) return;
    const requestGeneration = generation;
    let groups = sources();
    const pastInput = filters.find(input => input.value === 'past');
    if (pastInput && pastInput.checked && !groups.past.length && !pastLoadAttempted && typeof workbench.loadPastTermCourses === 'function') {
      pastLoadAttempted = true;
      try { await workbench.loadPastTermCourses(); } catch (_) {}
      if (requestGeneration !== generation || !isVisibleNow()) return;
      groups = sources();
      lastRows = '';
    }
    const showPreset = event?.target === preset || (event?.target?.value === 'preset' && event.target.checked);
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
    if (settings !== savedCredits) schoolCredits = null;
    savedCredits = settings;
    const fingerprint = JSON.stringify([rows, selected, summaries.map(cat => cat.catalogId), settings]);
    if (lastRows === fingerprint) return;
    lastRows = fingerprint;
    const request = ++generation;
    const catalogs = [];
    let failures = 0;
    visible = [];
    courses = [];
    printButton.disabled = exportButton.disabled = week.disabled = term.disabled = true;
    view.replaceChildren();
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
    const preferredTerm = showPreset ? window.CourseRules.normalizeTerm(groups.preset[0]?.term) : term.value;
    const keepTerm = showPreset || term.options.length > 0;
    term.replaceChildren(...terms.map(value => new Option(value || '未识别学期', value)));
    if (!terms.length) term.add(new Option('暂无学期', ''));
    if (keepTerm && terms.includes(preferredTerm)) term.value = preferredTerm;
    term.disabled = terms.length < 2;
    week.disabled = false;
    courses = terms.flatMap(value => window.CourseRules.buildTimetableCourses(rows.filter(row => row.term === value), catalogs));
    for (const course of courses) {
      course.selected = selected.some(row => (row.term === course.term || window.CourseRules.sameTerm(row.term, course.term)) && (row.courseNumber && course.courseNumber
        ? row.courseNumber === course.courseNumber
        : row.batchCode === course.batchCode && row.teachingClassId === course.teachingClassId));
    }
    const messages = [];
    if (failures) messages.push(failures + ' 份目录读取失败');
    if (filters[0].checked && !groups.selected.length) messages.push('可在目录中点击“查询本批次已选课”');
    if (terms.length > 1) messages.push('共 ' + terms.length + ' 个学期，分开显示');
    if (!courses.length) messages.push('请勾选有课程的来源');
    status.textContent = messages.join(' · ');
    draw();
    drawUnscheduled(rows);
  }

  const pastInput = filters.find(input => input.value === 'past');
  if (pastInput) pastInput.addEventListener('change', () => { if (pastInput.checked) pastLoadAttempted = false; });
  document.getElementById('closeTimetableButton').addEventListener('click', close);
  if (dialog) dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  for (const input of filters) input.addEventListener('change', refresh);
  term.addEventListener('change', () => {
    status.textContent = '';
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
    exporting = exportButton.disabled = true;
    try {
      const html = await offlineTimetable(visible, term.selectedOptions[0].textContent, week.value, budget());
      if (request === generation) await downloadFn('课表-' + Date.now() + '.html', html, 'text/html;charset=utf-8');
    } catch (error) {
      if (request === generation) status.textContent = '导出失败，请重试。' + error.message;
    } finally {
      exporting = false;
      exportButton.disabled = !visible.length;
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
