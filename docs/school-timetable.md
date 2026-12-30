# 教务课表读取与过往学期归档

用户在教务课表页仍遇到 403，进入页面后程序也未能读出目标学期。学校导出要求先显示该学期的课表。按 #2271 暂停教务课表读取与过往学期展示。

已移除 `src/school-timetable.js`、`public/lib/past-term-courses.js`、专用路由、历史学期控件和对应的离线测试。学业存档更新判断 `shouldReplaceSavedProgress` 已迁至 `src/academic-progress.js`。

原实现和离线测试可从提交 `ddc47f1` 恢复。下方按原文件和行号摘录主要代码，完整文件可用 `git show ddc47f1:src/school-timetable.js` 等命令查阅。

## 数据和调用关系

- 原界面从「读取课表」调用 `POST /api/school-timetable`。服务核对档案、学号和请求顺序后，读取选定学期的本机记录或调用教务页面，结果按学期保存到档案内的 `school-timetable.json`。旧文件留在原处。
- 读取器从教务首页进入课表，处理切换学期、身份核对、明细分页与排课解析。遇到 403 时，界面先查同一学期的存档，再用过往课程和同学期目录补排课信息。班次无法唯一确定时单列课程。
- 当前「我的课表」由「本地本期课表」显示本机快照，「读取本期课表」通过 `POST /api/selection-timetable` 从选课系统的 `curriculum.do` 更新本期快照。操作见[我的课表](../README.md#我的课表)。

## 旧版验证入口

提交 `ddc47f1` 中的 `test/school-timetable-reader.test.js` 和 `test/timetable-entry-403.test.js` 模拟门户、分页和切换学期。`test/school-timetable.test.js`、`test/timetable-403-fallback.test.js` 及 `test/past-term-courses.test.js` 覆盖存档隔离、回退和过往课程匹配。恢复前需重新验证学校入口、学期切换和导出条件。

## 实现摘录

### `public/index.html` L392–393 · 学期和读取入口

```html
                  <select id="timetableTerm" aria-label="课表学期"></select>
                  <button class="btn primary-soft" id="readSchoolTimetable" type="button" title="从教务系统重新读取所选学期，更新当前档案的课表">读取课表</button>
```

### `public/index.html` L405–405 · 历史来源

```html
                  <label><input type="checkbox" value="past">过往学期</label>
```

### `public/app.js` L4059–4083 · 读取过往课程

```js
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
```

### `public/lib/timetable-panel.js` L261–295 · 按目标学期查找本机数据

```js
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
```

### `public/lib/timetable-panel.js` L297–361 · 读取和过期响应处理

```js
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
```

### `public/lib/past-term-courses.js` L95–184 · 按学期整理历史课程

```js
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
```

### `src/server.js` L1218–1264 · 请求校验、存档和错误响应

```js
app.post('/api/school-timetable', async (request, response, next) => {
  try {
    const { profileId, accountId, term, preferSaved } = request.body || {};
    requireValue(preferSaved === undefined || typeof preferSaved === 'boolean', '请核对读取方式', 400);
    requireValue(profileId && profileId === store.activeProfileId, '请核对当前档案', 409);
    const currentAccount = store.profile?.accountId || '';
    requireValue(currentAccount, '请先填写当前档案学号', 409);
    requireValue(!accountId || accountId === currentAccount, '学号与当前档案不一致，请重新核对', 409);
    const rawTerm = term === undefined || term === null || term === '' ? '' : term;
    const wanted = normalizeTimetableTerm(rawTerm);
    requireValue(rawTerm === '' || wanted, '学期格式应为 2025-2026-1', 400);
    const saved = readSchoolTimetableFile(profileId, currentAccount);
    const terms = savedTimetableTerms(saved && saved.terms);
    if (preferSaved === true) {
      const pick = wanted || terms[0] || '';
      const entry = pick && saved ? saved.terms[pick] : null;
      if (!entry) return response.set('Cache-Control', 'no-store').json({ ok: true, source: 'empty', term: pick || null, courses: [], terms });
      return response.set('Cache-Control', 'no-store').json({ ok: true, source: 'local', term: pick, courses: Array.isArray(entry.courses) ? entry.courses : [], savedAt: entry.savedAt || null, terms });
    }
    const seq = ++timetableQuerySeq;
    const result = await agent.readSchoolTimetable(wanted || undefined, { allowLogin: true });
    requireValue(profileId === store.activeProfileId && currentAccount === (store.profile?.accountId || ''), '档案或学号已变化，请重新查询', 409);
    requireValue(seq === timetableQuerySeq, '已有更新的课表查询，请读取最新结果', 409);
    if (!result || !result.ok) {
      const body = { ok: false, error: (result && result.error) || '课表读取失败，请稍后重试' };
      if (result && result.code === 'TIMETABLE_FORBIDDEN') {
        body.code = 'TIMETABLE_FORBIDDEN';
        body.stage = String(result.stage || '');
        body.fallback = String(result.fallback || 'timetable-archive');
      }
      return response.status(409).set('Cache-Control', 'no-store').json(body);
    }
    const readTerm = normalizeTimetableTerm(result.term);
    requireValue(readTerm && (!wanted || wanted === readTerm), '学校返回的学期与请求不符，请重新查询', 409);
    const courses = result.courses;
    requireValue(validTimetableCourses(courses, readTerm), '课表读取不完整，请重新查询', 409);
    const savedAt = new Date().toISOString();
    const latest = readSchoolTimetableFile(profileId, currentAccount) || { terms: {} };
    latest.terms[readTerm] = { savedAt, courses };
    try {
      store._writeAtomic(schoolTimetableFile(profileId), JSON.stringify({ accountId: currentAccount, profileId, updatedAt: savedAt, terms: latest.terms }) + '\n');
    } catch (_) {
      return response.status(500).json({ ok: false, error: '已读取课表，但保存到本地失败，未覆盖上次存档' });
    }
    response.set('Cache-Control', 'no-store').json({ ok: true, source: 'school', term: readTerm, courses, savedAt, terms: savedTimetableTerms(latest.terms) });
  } catch (error) { next(error); }
});
```

### `src/course-agent.js` L1662–1665 · 认证后续读

```js
  async readSchoolTimetable(term, options = {}) {
    const read = () => this.readAcademicRecord((context, accountId) => readSchoolTimetable(context, accountId, term));
    return this.retryAfterLogin(read, await read(), options);
  }
```

### `src/school-timetable.js` L1074–1150 · 读取与身份核对

```js
async function readSchoolTimetable(context, accountId, term, options = {}) {
  try {
    const expectedAccount = String(accountId === undefined || accountId === null ? '' : accountId).trim();
    if (!expectedAccount) return fail('ACCOUNT_REQUIRED', '请先填写当前档案学号');
    if (!context || typeof context.pages !== 'function' || typeof context.newPage !== 'function') {
      return fail('CONTEXT_MISSING', '受控浏览器不可用，请先启动浏览器并登录');
    }
    const rawTerm = term === undefined || term === null ? '' : String(term).trim();
    const wantedTerm = rawTerm ? toTermCode(rawTerm) : '';
    if (rawTerm && (!wantedTerm || !TIMETABLE_TERM_RE.test(wantedTerm))) {
      return fail('INVALID_TERM', '学期格式无效，请使用如 2025-2026-1 的学期');
    }

    const pageRef = { page: await openTimetablePage(context, { ...options, wantedTerm }) };
    academicPages.add(pageRef.page);
    const ready = await waitReady(pageRef, options);
    if (!ready) return fail('TIMETABLE_UNLOADED', '课表页面未加载完成，请确认已进入我的课表后重试');
    // 门户可能把课表开在新标签：waitReady 会把接管后的引用写回 pageRef，这里统一取最新的那一页。
    const page = pageRef.page;
    if (isAcademicLogin(page.url())) return needLoginResult();

    const beforeIdentity = await verifyPageIdentity(context, page, expectedAccount, options);
    if (!beforeIdentity.ok) return beforeIdentity;

    const displayed = await readDisplayedTermCode(page);
    const targetTerm = wantedTerm || displayed;
    if (!targetTerm || !TIMETABLE_TERM_RE.test(targetTerm)) {
      return fail('TERM_UNVERIFIED', '未能确认课表当前学期，请指定学期后重试');
    }

    if (displayed !== targetTerm) {
      const switched = await switchAndWaitTerm(page, targetTerm, options);
      if (!switched.ok) return switched;
    }

    const beforeExtractIdentity = await verifyPageIdentity(context, page, expectedAccount, { ...options, identityTimeoutMs: 500 });
    if (!beforeExtractIdentity.ok) return beforeExtractIdentity;
    const preExtractTerm = await readDisplayedTermCode(page);
    if (preExtractTerm !== targetTerm) {
      return fail('TERM_MISMATCH', '读取前课表学期与目标学期不一致，未读取课程');
    }

    const extracted = await readTimetablePages(page, targetTerm, expectedAccount, options);
    if (extracted.ok === false) return extracted;

    // 读后复核：学号与学期都必须仍与读取目标一致
    if (page.isClosed()) return fail(null, '课表标签已关闭');
    if (isAcademicLogin(page.url())) return needLoginResult();
    const postTerm = await readDisplayedTermCode(page);
    if (postTerm !== targetTerm) {
      return fail('TERM_MISMATCH', '读取后课表学期发生变化，结果未采用');
    }
    const postIdentity = await verifyPageIdentity(context, page, expectedAccount, { ...options, identityTimeoutMs: 500 });
    if (!postIdentity.ok) return postIdentity;

    if (extracted.blocks.length === 0) {
      if (extracted.explicitEmpty) {
        return { ok: true, term: targetTerm, courses: [] };
      }
      return fail('TIMETABLE_UNLOADED', '课表尚未渲染且页面未明确显示无课，未接受空课表');
    }

    const courses = buildCoursesFromBlocks(extracted.blocks, targetTerm);
    if (!courses.length) {
      return fail('TIMETABLE_PARSE_FAILED', '课表区域有内容但未解析出有效课程，未返回空课表');
    }
    return { ok: true, term: targetTerm, courses };
  } catch (error) {
    if ((error && error.code === 'NEED_LOGIN') || (context && isAcademicLogin(safePageUrl(context)))) return needLoginResult();
    // 入口被学校拒绝（403）属于可识别状态，保留自己的错误码，便于界面给出「从菜单进入」的指引。
    if (error && error.code === 'TIMETABLE_FORBIDDEN') {
      const stage = /切换学期阶段/.test(error.message) ? 'switch-term' : 'entry';
      return fail('TIMETABLE_FORBIDDEN', error.message, { stage, fallback: 'timetable-archive' });
    }
    return fail('TIMETABLE_READ_FAILED', '课表读取失败' + (cleanReason(error) ? '：' + cleanReason(error) : ''));
  }
}
```

### `test/timetable-entry-403.test.js` L113–127 · 离线模拟入口拒绝

```js
test('门户无菜单且裸深链 403：TIMETABLE_FORBIDDEN，不带课程与地址', async t => {
  const browser = await withBrowser(t);
  if (!browser) return;
  const { context } = await setup(browser, { menu: 'none', bare403: true });
  t.after(() => context.close());
  const res = await readSchoolTimetable(context, ACCOUNT, SUMMER, { ...fast, menuTimeoutMs: 800, menuNavTimeoutMs: 1500 });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'TIMETABLE_FORBIDDEN');
  assert.equal(res.stage, 'entry', '入口阶段可机读');
  assert.equal(res.fallback, 'timetable-archive', '提示界面可降级到历史存档');
  assert.match(res.error, /403/);
  assert.match(res.error, /菜单/);
  assert.equal('courses' in res, false);
  assert.equal(/https?:|t_s=|gid_=/.test(res.error), false);
});
```
