'use strict';

function createTimetablePanel(workbench, { api, downloadFn } = {}) {
  const page = document.getElementById('timetablePage');
  const dialog = document.getElementById('timetableDialog');
  const host = page || dialog;
  const pageMode = Boolean(page);
  if (!host) return { open() {}, close() {}, refresh() {}, syncPage() {}, reset() {} };
  const view = document.getElementById('timetableView');
  const status = document.getElementById('timetableStatus');
  const printTitle = document.getElementById('timetablePrintTitle');
  const week = document.getElementById('timetableWeek');
  const preset = document.getElementById('timetablePreset');
  const exportButton = document.getElementById('exportTimetableButton');
  const exportImageButton = document.getElementById('exportTimetableImageButton');
  const localButton = document.getElementById('localTimetableButton');
  const readButton = document.getElementById('readSelectionTimetableButton');
  const printButton = document.getElementById('printTimetableButton');
  const primaryOnlyToggle = document.getElementById('timetablePrimaryOnly');
  const unscheduled = document.getElementById('timetableUnscheduled');
  let generation = 0;
  let draft = null;
  let courses = [];
  let visible = [];
  let lastRows = '';
  let viewVersion = 0;
  let exporting = false;
  let exportingImage = false;
  let reading = false;
  let readSeq = 0;
  let active = false;
  let returnPageId = null;
  let returnPane = null;
  let opening = false;
  let unscheduledRows = [];
  let currentTerm = '';
  let fetchedSummaries = [];
  let summariesLoadedFor = null;
  let evidenceTerms = [];
  let unlinkedLocalTerms = [];
  const catalogCache = new Map();

  week.add(new Option('全部周次', '0'));
  for (let n = 1; n <= 25; n++) week.add(new Option('第 ' + n + ' 周', String(n)));

  function workspaceController() {
    return workbench.workspace || workbench.workspaceController;
  }

  function isVisibleNow() {
    return pageMode ? !!(page && page.isConnected && !page.hidden) : !!(dialog && dialog.open);
  }

  function normalizeTerm(value) {
    return (window.CourseRules && window.CourseRules.normalizeTerm(value)) || '';
  }

  function sameTerm(a, b) {
    return Boolean(a && b && window.CourseRules.sameTerm(a, b));
  }

  function clearState() {
    generation++;
    readSeq++;
    reading = false;
    unscheduledRows = [];
    currentTerm = '';
    fetchedSummaries = [];
    summariesLoadedFor = null;
    evidenceTerms = [];
    unlinkedLocalTerms = [];
    catalogCache.clear();
    status.classList.remove('red', 'login-pending');
    view.replaceChildren();
    if (unscheduled) unscheduled.replaceChildren();
    preset.replaceChildren();
    preset.dataset.optionsSig = '';
    status.textContent = '';
    if (printTitle) printTitle.textContent = '';
    draft = null;
    visible = [];
    courses = [];
    updateControls(false);
    lastRows = '';
    viewVersion++;
    active = false;
  }

  function syncPresetOptions(currentDraft = draft) {
    const plans = workbench.state?.presets || [];
    const items = plans.map(p => ({ value: String(p.presetId || ''), label: p.name || '未命名预设' })).filter(item => item.value);
    if (currentDraft) items.unshift({ value: 'draft', label: '编辑中 · ' + (currentDraft.name || '新建选课预设') });
    const sig = JSON.stringify(items);
    if (preset.dataset.optionsSig !== sig) {
      preset.dataset.optionsSig = sig;
      preset.replaceChildren(new Option('选择预设', ''), ...items.map(item => new Option(item.label, item.value)));
    }
    preset.disabled = !items.length;
    if (preset.value && !Array.from(preset.options).some(option => option.value === preset.value)) preset.value = '';
  }

  function prepare(currentDraft) {
    clearState();
    draft = currentDraft || null;
    syncPresetOptions(draft);
    preset.value = draft ? 'draft' : '';
    week.value = '0';
    primaryOnlyToggle.checked = true;
  }

  function close() {
    if (pageMode) {
      const controller = workspaceController();
      const state = controller && typeof controller.getState === 'function' ? controller.getState() : null;
      if (state && state.split && isVisibleNow()) {
        const otherPage = state.pane1PageId === 'timetablePage' ? state.pane2PageId : state.pane1PageId;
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

  function sources() {
    const state = workbench.state || {};
    const plan = preset.value === 'draft' ? draft : state.presets?.find(p => p.presetId === preset.value);
    const list = value => (Array.isArray(value) ? value : []);
    return {
      selected: state.timetableCompleteTerm ? list(state.timetableSelectedCourses)
        : [...list(state.timetableSelectedCourses), ...list(state.selectedCourses), ...list(state.knownSelectedRows)],
      preset: (plan?.targets || []).map(row => ({ ...row, term: row.term || plan.term, batchCode: row.batchCode || plan.batchCode })),
    };
  }

  function open(source, currentDraft) {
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
            const visibleNow = state.pane1PageId === 'timetablePage' || (state.split && state.pane2PageId === 'timetablePage');
            if (!visibleNow) {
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
        prepare(currentDraft);
        active = true;
        const scroller = host.querySelector('.schedule-scroll');
        if (scroller) scroller.scrollTop = 0;
        refresh();
      } finally {
        opening = false;
      }
      return;
    }
    prepare(currentDraft);
    if (dialog && !dialog.open) dialog.showModal();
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
      prepare(null);
      active = true;
    }
    refresh();
  }

  function reset() {
    returnPageId = null;
    returnPane = null;
    if (!pageMode && dialog && dialog.open) dialog.close();
    clearState();
  }

  function budget() {
    const saved = workbench.state?.settings;
    const local = saved && currentTerm && sameTerm(saved.creditTerm, currentTerm) ? saved : null;
    const hasEvidence = currentTerm ? evidenceTerms.some(term => sameTerm(term, currentTerm)) : false;
    const hasUnlinkedLocal = currentTerm ? unlinkedLocalTerms.some(term => sameTerm(term, currentTerm)) : false;
    return {
      hasFallbacks: courses.some(course => course.term === currentTerm && course.fallbackOnly),
      termCreditLimit: local?.termCreditLimit,
      termCredits: local?.termCredits,
      overlapUnknown: Boolean(local && Number(local.termCredits) > 0 && (!hasEvidence || hasUnlinkedLocal)),
    };
  }

  function updateControls(loading) {
    week.disabled = primaryOnlyToggle.disabled = loading;
    printButton.disabled = loading || !visible.length;
    if (exportButton) exportButton.disabled = printButton.disabled || exporting || exportingImage;
    if (exportImageButton) exportImageButton.disabled = printButton.disabled || exportingImage || exporting;
    if (readButton) readButton.disabled = reading;
  }

  function draw() {
    if (week.disabled) return;
    viewVersion++;
    const scope = primaryOnlyToggle.checked ? window.Timetable.primaryOnly(courses) : courses;
    visible = scope.filter(course => course.term === currentTerm);
    if (printTitle) printTitle.textContent = '我的课表 · ' + (currentTerm || '未识别学期');
    window.Timetable.render(view, visible, Number(week.value), budget());
    drawUnscheduled(unscheduledRows.filter(row => row.term === currentTerm));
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

  function toPanelRow(raw, sourceLabel, termFallback = '') {
    return {
      source: sourceLabel,
      term: normalizeTerm(raw?.term) || termFallback || '',
      batchCode: String(raw?.batchCode || '').trim(),
      courseNumber: String(raw?.courseNumber || raw?.courseNo || '').trim(),
      teachingClassId: String(raw?.teachingClassId || raw?.teachingClassID || '').trim(),
      testTeachingClassId: String(raw?.testTeachingClassId || raw?.testTeachingClassID || '').trim(),
      courseName: String(raw?.courseName || raw?.name || '').trim(),
      credits: raw?.credits ?? raw?.credit ?? null,
      teacherName: raw?.teacherName || raw?.teacher || '',
      teachingPlace: raw?.teachingPlace || raw?.place || '',
      localClassId: raw?.localClassId === true,
      fallbackOnly: false,
      scheduleMissing: raw?.scheduleMissing === true,
    };
  }

  function evidenceMatches(ev, course) {
    if (!sameTerm(ev.term, course.term)) return false;
    if (ev.teachingClassId && course.teachingClassId) {
      if (ev.teachingClassId !== course.teachingClassId) return false;
      if (ev.testTeachingClassId && course.testTeachingClassId && ev.testTeachingClassId !== course.testTeachingClassId) return false;
      return true;
    }
    return Boolean(ev.courseNumber && course.courseNumber && ev.courseNumber === course.courseNumber);
  }

  function enrichRowFromCatalog(row, pool) {
    let cands = pool.filter(c => (!row.term || !c.term || sameTerm(row.term, c.term)) &&
      (!row.batchCode || !c.batchCode || row.batchCode === c.batchCode));
    if (row.courseNumber) cands = cands.filter(c => c.courseNumber === row.courseNumber);
    else if (row.courseName) cands = cands.filter(c => c.courseName === row.courseName);
    else return;
    if (row.localClassId) {
      // 网页上的短班序号只用于展示，按同学期、教师和共同上课时段核对目录中的真实班号。
      const meetings = window.CourseRules.parseTeachingPlace(row.teachingPlace).meetings;
      cands = cands.filter(c => sameTerm(row.term, c.term) && c.teachingClassId &&
        (!row.teacherName || c.teacherName === row.teacherName) &&
        window.CourseRules.parseTeachingPlace(c.teachingPlace).meetings.some(m => meetings.some(slot =>
          slot.day === m.day && slot.periods.join() === m.periods.join() && slot.weeks.some(w => m.weeks.includes(w)))));
      const ids = new Set(cands.map(c => [c.courseNumber, c.teachingClassId, c.testTeachingClassId].join('|')));
      if (ids.size !== 1) return;
      const match = cands[0];
      row.teachingClassId = match.teachingClassId;
      row.testTeachingClassId = match.testTeachingClassId;
      row.courseNumber = match.courseNumber;
      row.localClassId = false;
    } else if (row.teachingClassId) {
      cands = cands.filter(c => c.teachingClassId === row.teachingClassId && c.testTeachingClassId === row.testTeachingClassId);
    } else if (row.testTeachingClassId) cands = cands.filter(c => c.testTeachingClassId === row.testTeachingClassId);
    if (!cands.length) return;
    const uniqueValues = key => [...new Set(cands.map(c => c[key]).filter(v => v !== null && v !== undefined && v !== ''))];
    if (!row.teachingClassId) {
      const ids = uniqueValues('teachingClassId');
      if (ids.length === 1) row.teachingClassId = ids[0];
    }
    if (row.credits == null || row.credits === '') {
      const values = uniqueValues('credits');
      if (values.length === 1) row.credits = values[0];
    }
    if (!row.teachingPlace) {
      const places = uniqueValues('teachingPlace');
      if (places.length === 1) row.teachingPlace = places[0];
    }
  }

  function loadCatalogFull(summary) {
    const id = String(summary.catalogId);
    const fetchedAt = summary.fetchedAt || '';
    const hit = catalogCache.get(id);
    if (hit && hit.fetchedAt === fetchedAt) return hit.promise;
    const promise = (async () => {
      if (Array.isArray(summary.rows)) return summary;
      const localFull = Array.isArray(workbench.localCatalogs) ? workbench.localCatalogs.find(c => c.catalogId === summary.catalogId) : null;
      const loaded = workbench.loadedCatalogs?.get(summary.catalogId) || workbench.loadedCatalogs?.get(summary.id);
      if (loaded && Array.isArray(loaded.rows)) return loaded;
      if (localFull && Array.isArray(localFull.rows)) return localFull;
      const inline = Array.isArray(workbench.state?.catalogs) ? workbench.state.catalogs.find(c => (c.catalogId || c.id) === summary.catalogId && Array.isArray(c.rows)) : null;
      if (inline) return inline;
      if (typeof api === 'function') return (await api('/api/catalogs/' + encodeURIComponent(summary.catalogId)))?.catalog || null;
      return null;
    })();
    catalogCache.set(id, { fetchedAt, promise });
    promise.catch(() => { if (catalogCache.get(id)?.promise === promise) catalogCache.delete(id); });
    return promise;
  }

  async function refresh() {
    if (!isVisibleNow()) return;
    const request = ++generation;
    const keepPresetValue = preset.value;
    syncPresetOptions();
    preset.value = keepPresetValue;
    updateControls(true);
    const finishControls = () => { if (request === generation) updateControls(false); };
    const groups = sources();
    const selectedLabel = '本期已选';
    const baseSelected = [];
    const seenBase = new Set();
    for (const raw of groups.selected) {
      if (!raw || typeof raw !== 'object') continue;
      const row = toPanelRow(raw, selectedLabel);
      const key = [row.term, row.batchCode, row.teachingClassId, row.testTeachingClassId, row.courseNumber].join('|');
      if (seenBase.has(key)) continue;
      seenBase.add(key);
      baseSelected.push(row);
    }
    const presetRows = [];
    if (preset.value) {
      const presetLabel = preset.options[preset.selectedIndex]?.textContent?.trim() || '选课预设';
      for (const raw of groups.preset || []) {
        if (!raw || typeof raw !== 'object') continue;
        presetRows.push({
          ...toPanelRow(raw, presetLabel),
          fallbackOnly: !!(raw.fallbackForOrder || raw.fallbackFor),
        });
      }
    }

    const state = workbench.state || {};
    const profileId = state.activeProfileId || null;
    const profileKey = profileId || '__local__';
    const syncedSet = new Set([
      ...(Array.isArray(state.timetableSyncedBatches) ? state.timetableSyncedBatches : []),
      ...(Array.isArray(state.syncedSelectionBatches) ? state.syncedSelectionBatches : []),
    ].map(v => String(v || '').trim()).filter(Boolean));

    if (summariesLoadedFor !== profileKey && (typeof workbench.fetchCatalogSummaries === 'function' || typeof api === 'function')) {
      try {
        if (typeof workbench.fetchCatalogSummaries === 'function') {
          const items = await workbench.fetchCatalogSummaries();
          if (Array.isArray(items)) fetchedSummaries = items;
        } else {
          const res = await api('/api/catalogs');
          const items = res?.items || res?.catalogs || (Array.isArray(res) ? res : []);
          if (Array.isArray(items)) fetchedSummaries = items;
        }
      } catch (_) {}
      if (request !== generation) return;
      if (!isVisibleNow()) { finishControls(); return; }
      summariesLoadedFor = profileKey;
    }

    const mergedSummaries = [];
    const seenSummaryIds = new Set();
    const pushSummary = s => {
      if (!s || typeof s !== 'object') return;
      const id = s.catalogId || s.id || s.fileName;
      if (!id || seenSummaryIds.has(String(id))) return;
      seenSummaryIds.add(String(id));
      mergedSummaries.push({ ...s, catalogId: s.catalogId || id });
    };
    if (typeof workbench.getCatalogSummaries === 'function') for (const s of workbench.getCatalogSummaries()) pushSummary(s);
    for (const s of (Array.isArray(workbench.localCatalogs) ? workbench.localCatalogs : [])) pushSummary(s);
    for (const s of (Array.isArray(state.catalogs) ? state.catalogs : [])) pushSummary(s);
    for (const s of fetchedSummaries) pushSummary(s);

    const termsByBatch = new Map();
    for (const item of [...baseSelected, ...presetRows, ...mergedSummaries]) {
      const t = normalizeTerm(item.term);
      if (!item.batchCode || !t) continue;
      if (!termsByBatch.has(item.batchCode)) termsByBatch.set(item.batchCode, new Set());
      termsByBatch.get(item.batchCode).add(t);
    }
    const fillTerm = row => {
      if (!row.term && row.batchCode && termsByBatch.get(row.batchCode)?.size === 1) row.term = [...termsByBatch.get(row.batchCode)][0];
      return row;
    };
    for (const row of [...baseSelected, ...presetRows]) fillTerm(row);

    const settings = state.settings || {};
    const savedTerm = normalizeTerm(settings.creditTerm);
    const focusTermSet = new Set([...baseSelected.map(r => r.term).filter(Boolean), ...(savedTerm ? [savedTerm] : [])]);
    const sortedSummaryTerms = [...new Set(mergedSummaries.map(s => normalizeTerm(s.term)).filter(Boolean))].sort().reverse();
    if (!focusTermSet.size && sortedSummaryTerms.length) focusTermSet.add(sortedSummaryTerms[0]);

    const needCatalog = row => !row.term || !row.teachingClassId || !row.teachingPlace || row.credits == null || row.credits === '';
    const needEnrichRows = [...baseSelected.filter(needCatalog), ...presetRows.filter(needCatalog)];
    const toLoad = [];
    const loadIds = new Set();
    const addToLoad = cat => {
      if (!cat || loadIds.has(String(cat.catalogId))) return;
      loadIds.add(String(cat.catalogId));
      toLoad.push(cat);
    };
    for (const cat of mergedSummaries) if (focusTermSet.has(normalizeTerm(cat.term))) addToLoad(cat);
    for (const cat of mergedSummaries) {
      if (toLoad.length >= 40) break;
      const catTerm = normalizeTerm(cat.term);
      if (needEnrichRows.some(row => (!row.batchCode || !cat.batchCode || row.batchCode === cat.batchCode)
        && (!row.term || !catTerm || sameTerm(row.term, catTerm)))) addToLoad(cat);
    }

    let catalogs = [];
    let failures = 0;
    if (toLoad.length) {
      const settled = await Promise.all(toLoad.slice(0, 40).map(async summary => {
        try {
          const cat = await loadCatalogFull(summary);
          return cat && Array.isArray(cat.rows) ? { ok: true, cat } : { ok: false };
        } catch (_) {
          return { ok: false };
        }
      }));
      if (request !== generation) return;
      if (!isVisibleNow()) { finishControls(); return; }
      for (const item of settled) {
        if (!item.ok) { failures++; continue; }
        if (!catalogs.some(c => (c.catalogId || c) === (item.cat.catalogId || item.cat))) catalogs.push(item.cat);
      }
    }

    const catalogSelected = [];
    const seenCatSel = new Set();
    for (const cat of catalogs) {
      const catTerm = normalizeTerm(cat.term);
      const catBatch = String(cat.batchCode || '').trim();
      if (state.timetableCompleteTerm || (catBatch && syncedSet.has(catBatch))) continue;
      for (const raw of cat.rows) {
        if (!raw || !(raw.selected === true || raw.alreadySelected === true)) continue;
        const row = toPanelRow(raw, selectedLabel, catTerm);
        if (!row.batchCode) row.batchCode = catBatch;
        fillTerm(row);
        if (row.batchCode && syncedSet.has(row.batchCode)) continue;
        if (!row.term) continue;
        const key = [row.term, row.batchCode, row.teachingClassId, row.testTeachingClassId, row.courseNumber].join('|');
        if (seenCatSel.has(key)) continue;
        seenCatSel.add(key);
        catalogSelected.push(row);
      }
    }

    const catalogPool = [];
    for (const cat of catalogs) {
      const catTerm = normalizeTerm(cat.term);
      const catBatch = String(cat.batchCode || '').trim();
      for (const raw of cat.rows || []) {
        if (!raw || typeof raw !== 'object') continue;
        catalogPool.push({
          term: normalizeTerm(raw.term) || catTerm,
          batchCode: raw.batchCode || catBatch,
          courseNumber: String(raw.courseNumber || '').trim(),
          teachingClassId: String(raw.teachingClassId || '').trim(),
          testTeachingClassId: String(raw.testTeachingClassId || '').trim(),
          courseName: String(raw.courseName || '').trim(),
          teacherName: String(raw.teacherName || raw.teacher || '').trim(),
          credits: raw.credits ?? raw.credit ?? null,
          teachingPlace: String(raw.teachingPlace || '').trim(),
        });
      }
    }

    const evidence = [];
    for (const row of [...baseSelected, ...catalogSelected]) {
      const copy = { ...row };
      enrichRowFromCatalog(copy, catalogPool);
      evidence.push(copy);
    }
    // 真实班号的已选记录也作为补全证据：沿用同学期、教师与共同上课时段唯一匹配规则合并同一教学班。
    const realSelectedPool = evidence.filter(item => !item.localClassId && item.teachingClassId);
    if (realSelectedPool.length) {
      for (const row of evidence) {
        if (row.localClassId) enrichRowFromCatalog(row, [...catalogPool, ...realSelectedPool]);
      }
    }
    for (const row of presetRows) enrichRowFromCatalog(row, catalogPool);
    evidenceTerms = [...new Set(evidence.filter(e => !e.localClassId).map(e => e.term).filter(Boolean))];
    unlinkedLocalTerms = [...new Set(evidence.filter(e => e.localClassId).map(e => e.term).filter(Boolean))];

    const rows = preset.value ? presetRows : evidence;
    const { creditTerm, termCredits, termCreditLimit } = settings;
    const settingsKey = JSON.stringify([creditTerm, termCredits, termCreditLimit]);
    const terms = [...new Set(rows.map(row => row.term))].sort().reverse();
    const presetActive = Boolean(preset.value);
    const presetTerm = normalizeTerm(groups.preset[0]?.term || '');
    let nextTerm = currentTerm;
    if (!terms.length) nextTerm = savedTerm || '';
    else if (presetActive && presetTerm) nextTerm = presetTerm;
    else if (state.timetableCompleteTerm && terms.includes(state.timetableCompleteTerm)) nextTerm = state.timetableCompleteTerm;
    else if (savedTerm && terms.includes(savedTerm)) nextTerm = savedTerm;
    else if (!terms.includes(nextTerm)) nextTerm = terms[0];

    const fingerprint = JSON.stringify([
      rows, evidence.map(e => [e.term, e.courseNumber, e.teachingClassId, e.testTeachingClassId, e.credits]),
      catalogs.map(c => c.catalogId || c.fetchedAt || ''), settingsKey, nextTerm, preset.value,
    ]);
    if (lastRows === fingerprint) { finishControls(); return; }
    lastRows = fingerprint;

    status.classList.remove('red');
    status.textContent = '正在核对本地目录…';
    currentTerm = nextTerm || terms.find(Boolean) || '';
    courses = terms.flatMap(value => window.CourseRules.buildTimetableCourses(rows.filter(row => row.term === value), catalogs));
    for (const course of courses) {
      course.selected = evidence.some(ev => evidenceMatches(ev, course));
    }
    const messages = [];
    if (failures) messages.push(failures + ' 份目录读取失败');
    if (terms.length > 1) messages.push('当前显示 ' + (currentTerm || '未识别学期') + '，共 ' + terms.length + ' 个学期');
    if (!rows.length) messages.push('当前课表暂无课程');
    status.textContent = messages.join(' · ');
    unscheduledRows = rows;
    week.disabled = false;
    draw();
  }

  document.getElementById('closeTimetableButton')?.addEventListener('click', event => {
    event.stopPropagation();
    close();
  });
  if (dialog) dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  week.addEventListener('change', draw);
  primaryOnlyToggle.addEventListener('change', draw);
  preset.addEventListener('change', () => {
    viewVersion++;
    if (preset.value) week.value = '0';
    lastRows = '';
    refresh();
  });
  function showSelectedOnlyView() {
    viewVersion++;
    preset.value = '';
    primaryOnlyToggle.checked = false;
    week.value = '0';
    lastRows = '';
  }
  localButton?.addEventListener('click', async () => {
    if (reading) return;
    showSelectedOnlyView();
    await refresh();
  });
  printButton.addEventListener('click', () => window.print());
  exportButton?.addEventListener('click', async () => {
    if (exporting || exportingImage) return;
    const request = viewVersion;
    const snapshot = visible;
    const snapshotTerm = currentTerm || '未识别学期';
    const presetValue = preset.value;
    const current = () => request === viewVersion && snapshot === visible && preset.value === presetValue;
    exporting = true;
    exportButton.disabled = true;
    if (exportImageButton) exportImageButton.disabled = true;
    try {
      const html = await offlineTimetable(snapshot, snapshotTerm, week.value, budget());
      if (current()) await downloadFn('课表-' + Date.now() + '.html', html, 'text/html;charset=utf-8');
    } catch (error) {
      if (current()) {
        status.classList.add('red');
        status.textContent = '导出失败，请重试。' + (error?.message || '');
      }
    } finally {
      exporting = false;
      updateControls(false);
    }
  });
  exportImageButton?.addEventListener('click', async () => {
    if (exporting || exportingImage) return;
    const request = viewVersion;
    const snapshot = visible;
    const snapshotTerm = currentTerm || '未识别学期';
    const weekValue = week.value;
    const budgetSnapshot = { ...budget() };
    const current = () => request === viewVersion && snapshot === visible && week.value === weekValue;
    exportingImage = true;
    exportImageButton.disabled = true;
    if (exportButton) exportButton.disabled = true;
    try {
      const result = window.Timetable.toPngDataUrl(snapshot, snapshotTerm, Number(weekValue), budgetSnapshot, { scale: 2 });
      if (current()) {
        await downloadFn('课表-' + snapshotTerm + (Number(weekValue) ? '-第' + weekValue + '周' : '') + '.png', result.dataUrl, 'image/png');
      }
    } catch (error) {
      if (current()) {
        status.classList.add('red');
        status.textContent = '导出图片失败，请重试。' + (error?.message || '');
      }
    } finally {
      exportingImage = false;
      updateControls(false);
    }
  });
  readButton?.addEventListener('click', async () => {
    if (reading) return;
    const profileId = workbench.state?.activeProfileId;
    if (!profileId) {
      status.classList.add('red');
      status.textContent = '请先选择或新建个人档案';
      return;
    }
    const token = ++readSeq;
    const live = () => token === readSeq && isVisibleNow() && workbench.state?.activeProfileId === profileId;
    reading = true;
    updateControls(false);
    status.classList.remove('red');
    status.textContent = '正在准备读取当前课表…';
    try {
      if (workbench.state?.runtime?.login !== 'ok' && typeof workbench.waitForSchoolLogin === 'function') {
        const ok = await workbench.waitForSchoolLogin(status, live, 'selection');
        if (!ok || !live()) return;
      }
      if (typeof api !== 'function') throw new Error('当前环境不支持读取');
      status.textContent = '正在跳转并读取当前课表…';
      const callRead = extra => {
        const readRequest = () => api('/api/selection-timetable', 'POST', { profileId, ...extra });
        return typeof workbench.runWithIdentityRetry === 'function'
          ? workbench.runWithIdentityRetry(readRequest, { profileId, anchor: readButton, live })
          : readRequest();
      };
      let res;
      let shrinkToken = '';
      let resolved = false;
      for (let attempt = 0; attempt < 6 && !resolved; attempt += 1) {
        try {
          res = await callRead(shrinkToken ? { shrinkToken } : undefined);
          resolved = true;
        } catch (error) {
          const body = error?.body;
          if (error?.status !== 409 || !body?.needsConfirmShrink || !live()) throw error;
          if (attempt >= 5) throw new Error('课表结果多次变化，未覆盖本地课表，请重新读取');
          const missing = Array.isArray(body.missingCourses) ? body.missingCourses : [];
          const preview = missing.slice(0, 5).join('、') + (missing.length > 5 ? ' 等' : '');
          const detail = (preview ? '比本地少：' + preview + '。' : '') + '可能是页面尚未加载完整，也可能是已退课或调班。';
          const opts = {
            title: '本次读取少了课程，仍要覆盖吗？',
            detail,
            fallbackMessage: detail,
            anchor: readButton,
            confirmText: '确认覆盖',
            cancelText: '保留原课表',
          };
          const go = typeof workbench.confirmAction === 'function'
            ? await workbench.confirmAction(opts.title, opts)
            : Boolean(window.Popconfirm && typeof window.Popconfirm.show === 'function' && await window.Popconfirm.show(opts));
          if (!live()) return;
          if (!go) {
            status.textContent = '已保留本地原课表，未覆盖';
            return;
          }
          status.textContent = '正在按确认覆盖课表…';
          shrinkToken = typeof body.shrinkToken === 'string' ? body.shrinkToken : '';
        }
      }
      if (!resolved) throw new Error('课表结果多次变化，未覆盖本地课表，请重新读取');
      if (!live()) return;
      if (res && Array.isArray(res.timetableSelectedCourses) && res.settings && typeof workbench.renderState === 'function') {
        workbench.renderState(res);
      } else if (res?.state && typeof workbench.renderState === 'function') {
        workbench.renderState(res.state);
      } else if (typeof workbench.renderState === 'function') {
        const fresh = await api('/api/state');
        if (!live()) return;
        workbench.renderState(fresh);
      } else if (res && Array.isArray(res.rows)) {
        workbench.state.timetableSelectedCourses = res.rows;
      }
      if (!live()) return;
      showSelectedOnlyView();
      await refresh();
      if (live()) {
        const count = res?.count ?? (Array.isArray(res?.timetableSelectedCourses) ? res.timetableSelectedCourses.length : null);
        if (count !== null) status.textContent = (status.textContent ? status.textContent + ' · ' : '') + '本次读取 ' + count + ' 门';
      }
    } catch (error) {
      if (live()) {
        status.classList.add('red');
        status.textContent = error?.message || '读取当前课表失败，请重试';
      }
    } finally {
      if (token === readSeq) {
        reading = false;
        updateControls(false);
      }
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
header{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin-bottom:12px}
h1{margin:0 auto 0 0;font-size:18px}select,button{padding:6px 12px;font:inherit}
@media print{body{background:white;margin:0}select,button{display:none}header{margin-bottom:2mm}h1{font-size:12pt}}
${css}
</style></head><body>
<header><h1></h1><select aria-label="课表周次"></select><button type="button" data-action="print">打印课表</button><button type="button" data-action="png">导出图片</button></header>
<main class="timetable-view"></main>
<script>${script}</script>
<script>
const snapshot = JSON.parse(decodeURIComponent("${data}"));
document.querySelector('h1').textContent = '我的课表 · ' + snapshot.term;
const week = document.querySelector('select');
week.add(new Option('全部周次', '0'));
for (let i = 1; i <= 25; i++) week.add(new Option('第 ' + i + ' 周', String(i)));
week.value = snapshot.week;
function draw() { Timetable.render(document.querySelector('main'), snapshot.courses, Number(week.value), snapshot.budget); }
week.addEventListener('change', draw);
document.querySelector('[data-action="print"]').addEventListener('click', () => window.print());
document.querySelector('[data-action="png"]').addEventListener('click', () => {
  const result = Timetable.toPngDataUrl(snapshot.courses, snapshot.term, Number(week.value), snapshot.budget, { scale: 2 });
  const base64 = result.dataUrl.slice(result.dataUrl.indexOf(',') + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = '课表-' + (snapshot.term || '课表') + '.png';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
});
draw();
</script></body></html>`;
}
