# 研究生选课适配归档

以下片段来自 `3b7bb06`，行号对应该提交。项目暂停研究生适配，本文只供查阅。代码块按原位置摘录，引用的本科共用方法仍在原模块中。恢复前需重新验证入口、档案隔离、登录判断、课程目录和提交结果。

### `src/course-agent.js` L20–26 · PORTALS 入口和旧档案别名

```js
  graduate: {
    id: 'graduate',
    label: '研究生选课系统',
    hostname: 'yjsxk.jnu.edu.cn',
    startUrl: 'https://yjsxk.jnu.edu.cn/yjsxkapp/sys/xsxkapp/index.html',
    legacyProfileId: 'freshman',
  },
```

### `src/course-agent.js` L57–63 · 页面诊断白名单与去重

```js
const SAFE_UI_TEXT = /统一认证|研究生选课|开始选课|进入选课系统|登录|认证|选课|课程|查询|搜索|确认|取消|提交|进入|开始|退出|关闭|返回|下一步|确定/g;
const IDENTIFIER = /^[A-Za-z_$][\w$-]{0,79}$/;
const SENSITIVE_NAME = /password|passwd|cookie|authorization|student(?:id|number)?|user(?:id|number)?|token|ticket|captcha|verifycode/i;

function boundedUnique(values, limit) {
  return [...new Set((Array.isArray(values) ? values : []).map(value => String(value || '').trim()).filter(Boolean))].slice(0, limit);
}
```

### `src/course-agent.js` L94–149 · 页面与请求元数据脱敏、适配错误

```js
function safeUiTextHint(value, limit) {
  const matches = String(value || '').match(SAFE_UI_TEXT) || [];
  return boundedUnique(matches, 12).join(' · ').slice(0, limit);
}

function safeDiagnosticIdentifier(value) {
  const text = String(value || '');
  return IDENTIFIER.test(text) && !SENSITIVE_NAME.test(text) && !/\d{5,}/.test(text);
}

function sanitizeDiagnosticUrl(value) {
  try {
    const url = new URL(String(value || ''));
    const segments = url.pathname.split('/').map(segment =>
      segment.length > 80 || /\d{5,}/.test(segment) || SENSITIVE_NAME.test(segment) ? '[redacted]' : segment,
    );
    return `${url.protocol}//${url.host}${segments.join('/')}`;
  } catch (_) {
    return '';
  }
}

function sanitizeGraduatePageDiagnostic(raw = {}) {
  const sanitizeControl = control => ({
    tag: ['button', 'a'].includes(String(control?.tag || '').toLowerCase()) ? String(control.tag).toLowerCase() : 'unknown',
    id: safeDiagnosticIdentifier(control?.id) ? String(control.id) : '',
    classes: boundedUnique(control?.classes, 12).filter(safeDiagnosticIdentifier),
    textHint: safeUiTextHint(control?.text ?? control?.textHint, 40),
  });
  return {
    timestamp: nowIso(),
    url: sanitizeDiagnosticUrl(raw.url),
    title: safeUiTextHint(scrubDiagnosticText(raw.title, 120), 120),
    frames: boundedUnique((Array.isArray(raw.frames) ? raw.frames : []).map(sanitizeDiagnosticUrl), 20),
    ids: boundedUnique(raw.ids, 120).filter(safeDiagnosticIdentifier),
    classes: boundedUnique(raw.classes, 160).filter(safeDiagnosticIdentifier),
    controls: (Array.isArray(raw.controls) ? raw.controls : []).slice(0, 80).map(sanitizeControl),
    formActions: boundedUnique((Array.isArray(raw.formActions) ? raw.formActions : []).map(sanitizeDiagnosticUrl), 30),
    scriptPaths: boundedUnique((Array.isArray(raw.scriptPaths) ? raw.scriptPaths : []).map(sanitizeDiagnosticUrl), 80),
    functionNames: boundedUnique(raw.functionNames, 80).filter(safeDiagnosticIdentifier),
    network: (Array.isArray(raw.network) ? raw.network : []).slice(-50).map(item => ({
      method: /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i.test(String(item?.method || '')) ? String(item.method).toUpperCase() : 'UNKNOWN',
      pathname: (() => { try { return new URL(sanitizeDiagnosticUrl(new URL(String(item?.url || ''), 'https://yjsxk.jnu.edu.cn').href)).pathname; } catch (_) { return '/'; } })(),
      resourceType: ['xhr', 'fetch'].includes(item?.resourceType) ? item.resourceType : 'unknown',
      status: Number.isInteger(item?.status) ? item.status : null,
    })),
  };
}

function graduateUnsupportedError(capability) {
  const error = new Error(capability === 'rush'
    ? '研究生系统抢课流程尚未完成真实页面适配'
    : '研究生系统课程搜索尚未完成真实页面适配');
  error.code = 'graduate_unadapted';
  return error;
}
```

### `src/course-agent.js` L324–325 · 诊断文案

```js
  graduate_page_unknown: ['warn', '页面适配', '已进入研究生选课域名，但当前页面尚未适配', '请复制脱敏诊断信息并提交给维护者；当前不会搜索或提交课程。'],
  graduate_unadapted: ['warn', '页面适配', '研究生选课功能尚未完成真实页面适配', '当前不会监控或提交课程；请先提供研究生账号环境下生成的脱敏诊断信息。'],
```

### `src/course-agent.js` L366–368 · 异常分类

```js
  if (error?.code === 'graduate_unadapted' || /研究生系统.*尚未完成真实页面适配/.test(message)) {
    return makeDiagnostic('graduate_unadapted', message);
  }
```

### `src/course-agent.js` L407–407 · 网络观察初始状态

```js
    this.graduateNetwork = [];
```

### `src/course-agent.js` L422–422 · 初始页面诊断

```js
      pageDiagnostic: null,
```

### `src/course-agent.js` L463–483 · portalConfig 和 portalAdapter 的分支

```js
  portalConfig() {
    const portalId = this.store.state.settings.portal === 'freshman' ? 'graduate' : this.store.state.settings.portal;
    return PORTALS[portalId] || PORTALS.standard;
  }

  portalAdapter() {
    if (this.portalConfig().id === 'graduate') {
      return {
        id: 'graduate',
        verified: false,
        capabilities: { detectSelectionPage: true, enterSelection: true, searchCourse: true, watch: true, rush: true, fastEnrollment: true },
        // yjsxk 与 jwxk 使用相似的 xsxkapp 路径，先复用已验证流程做尽力兼容；
        // adapter 仍保持独立，未来拿到真实诊断后可逐项替换，不影响 standard。
        detectSelectionPage: page => this.adoptStandardSelectionPage(page),
        enterSelectionIfNeeded: () => this.enterStandardSelectionIfNeeded(),
        searchCourse: course => this.searchStandardCourse(course),
        attemptEnrollment: (course, result) => this.attemptStandardEnrollment(course, result),
        preheatRush: (course, phase) => this.preheatStandardRushCourse(course, phase),
        attemptFastEnrollment: (course, warmup) => this.attemptStandardFastEnrollment(course, warmup),
      };
    }
```

### `src/course-agent.js` L497–508 · activeProfileDir 的独立目录与旧目录回退

```js
  activeProfileDir() {
    const portal = this.portalConfig();
    const base = this.store.activeProfileId
      ? path.join(this.store.profilesDir, this.store.activeProfileId, 'browser-profile')
      : this.profileDir;
    if (portal.id === 'standard') return base;
    const profileDir = base + '-' + portal.id;
    const legacyProfileDir = portal.legacyProfileId ? base + '-' + portal.legacyProfileId : '';
    return legacyProfileDir && !fs.existsSync(profileDir) && fs.existsSync(legacyProfileDir)
      ? legacyProfileDir
      : profileDir;
  }
```

### `src/course-agent.js` L510–527 · observeGraduateNetwork 事件处理

```js
  observeGraduateNetwork(response) {
    if (this.portalConfig().id !== 'graduate') return;
    try {
      const request = response.request();
      const url = new URL(response.url());
      if (url.hostname !== PORTALS.graduate.hostname || !['xhr', 'fetch'].includes(request.resourceType())) return;
      const item = {
        method: request.method(),
        url: safeUrl(url.href),
        resourceType: request.resourceType(),
        status: response.status(),
      };
      const key = JSON.stringify(item);
      this.graduateNetwork = this.graduateNetwork.filter(value => JSON.stringify(value) !== key);
      this.graduateNetwork.push(item);
      this.graduateNetwork = this.graduateNetwork.slice(-50);
    } catch (_) {}
  }
```

### `src/course-agent.js` L529–539 · graduateDomainPage 页面识别

```js
  async graduateDomainPage() {
    if (this.portalConfig().id !== 'graduate') return null;
    const pages = this.context?.pages() || (this.page ? [this.page] : []);
    for (const candidate of pages.slice().reverse()) {
      if (candidate.isClosed()) continue;
      try {
        if (new URL(candidate.url()).hostname === PORTALS.graduate.hostname) return candidate;
      } catch (_) {}
    }
    return null;
  }
```

### `src/course-agent.js` L541–568 · captureGraduatePageDiagnostic 诊断采集

```js
  async captureGraduatePageDiagnostic(page = this.page) {
    if (!page || page.isClosed()) return sanitizeGraduatePageDiagnostic({ network: this.graduateNetwork });
    const raw = await page.evaluate(() => {
      const list = selector => Array.from(document.querySelectorAll(selector));
      const absolute = value => { try { return new URL(value, location.href).href; } catch (_) { return ''; } };
      const controls = list('button, a').slice(0, 80).map(element => ({
        tag: element.tagName.toLowerCase(),
        id: element.id || '',
        classes: Array.from(element.classList || []),
        text: (element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      }));
      return {
        url: location.href,
        title: document.title,
        frames: list('iframe, frame').map(element => absolute(element.src)),
        ids: list('[id]').map(element => element.id),
        classes: list('[class]').flatMap(element => Array.from(element.classList || [])),
        controls,
        formActions: list('form').map(element => absolute(element.action || location.href)),
        scriptPaths: list('script[src]').map(element => absolute(element.src)),
        functionNames: Object.entries(Object.getOwnPropertyDescriptors(window))
          .filter(([name, descriptor]) => /course|select|elective|volunteer|choose/i.test(name) && typeof descriptor.value === 'function')
          .map(([name]) => name),
      };
    }).catch(() => ({ url: page.url(), network: [] }));
    raw.frames = page.frames().map(frame => frame.url());
    return sanitizeGraduatePageDiagnostic({ ...raw, network: this.graduateNetwork });
  }
```

### `src/course-agent.js` L570–586 · isManualAuthenticationPage 认证页判断

```js
  async isManualAuthenticationPage() {
    const pages = this.context?.pages() || (this.page ? [this.page] : []);
    for (const candidate of pages) {
      if (candidate.isClosed()) continue;
      try {
        const url = new URL(candidate.url());
        if (/(?:^|\.)(?:auth|cas|sso)[^.]*\./i.test(url.hostname) || /\/(?:auth|cas|sso|login)(?:\/|$)/i.test(url.pathname)) return true;
      } catch (_) {}
      for (const frame of candidate.frames()) {
        const hasCredentialControl = await frame.locator(
          'input[type="password"], input[name*="captcha" i], input[id*="captcha" i], input[name*="verify" i]',
        ).count().catch(() => 0);
        if (hasCredentialControl) return true;
      }
    }
    return false;
  }
```

### `src/course-agent.js` L588–609 · reportGraduateUnknown 未适配页处理

```js
  async reportGraduateUnknown(page) {
    if (page && page !== this.page) await this.keepOnlyPage(page, '进入研究生选课域名');
    const pageDiagnostic = await this.captureGraduatePageDiagnostic(page || this.page);
    const diagnostic = makeDiagnostic('graduate_page_unknown', safeUrl((page || this.page)?.url()), JSON.stringify(pageDiagnostic));
    for (const course of this.store.state.courses) {
      if (course.status === 'paused') continue;
      const error = graduateUnsupportedError(course.mode);
      const capabilityDiagnostic = makeDiagnostic('graduate_unadapted', error.message);
      course.status = 'unadapted';
      course.lastError = error.message;
      course.lastResult = { checkedAt: nowIso(), message: capabilityDiagnostic.title, diagnostic: capabilityDiagnostic };
    }
    if (this.store.state.courses.length) this.store.save();
    this.updateRuntime({
      login: 'unknown',
      page: 'graduate-unadapted',
      message: diagnostic.title,
      diagnostic,
      pageDiagnostic,
    });
    return false;
  }
```

### `src/course-agent.js` L771–771 · 启动时重置诊断

```js
    this.updateRuntime({ running: true, ...this.runningModesPatch(), message: dryRun ? '正在启动浏览器（默认演练模式，0 提交）' : '正在启动浏览器（非演练模式）', pageDiagnostic: null, diagnostic: makeDiagnostic('starting') });
```

### `src/course-agent.js` L815–815 · 停止时重置诊断

```js
    this.updateRuntime({ running: false, ...this.runningModesPatch(), browser: 'closed', browserTabs: 0, login: 'unknown', page: 'unknown', message: '已停止', pageDiagnostic: null, diagnostic: makeDiagnostic('idle') });
```

### `src/course-agent.js` L931–931 · 结果查询前缀

```js
    const prefix = this.portalConfig().id === 'graduate' ? '/yjsxkapp/sys/xsxkapp' : '/xsxkapp/sys/xsxkapp';
```

### `src/course-agent.js` L1059–1059 · 目录批次前缀

```js
    const pathPrefix = this.portalConfig().id === 'graduate' ? '/yjsxkapp/sys/xsxkapp' : '/xsxkapp/sys/xsxkapp';
```

### `src/course-agent.js` L1118–1118 · 课程目录前缀

```js
    const pathPrefix = this.portalConfig().id === 'graduate' ? '/yjsxkapp/sys/xsxkapp' : '/xsxkapp/sys/xsxkapp';
```

### `src/course-agent.js` L1409–1409 · 响应监听注册

```js
    this.context.on('response', response => this.observeGraduateNetwork(response));
```

### `src/course-agent.js` L1434–1434 · 关闭浏览器时重置诊断

```js
        pageDiagnostic: null,
```

### `src/course-agent.js` L1542–1545 · recoverLogin 处理未适配页

```js
    if (portal.id === 'graduate' && this.runtime.page === 'graduate-unadapted') {
      const currentGraduatePage = await this.graduateDomainPage();
      if (currentGraduatePage) return this.reportGraduateUnknown(currentGraduatePage);
    }
```

### `src/course-agent.js` L1572–1575 · recoverLogin 区分认证与未适配页

```js
      const graduatePage = await this.graduateDomainPage();
      if (graduatePage) return this.reportGraduateUnknown(graduatePage);
      const manualAuthentication = portal.id === 'standard' || await this.isManualAuthenticationPage();
      if (!announcedManual && manualAuthentication) {
```

### `src/course-agent.js` L2242–2242 · 提交前缀

```js
    const pathPrefix = this.portalConfig().id === 'graduate' ? '/yjsxkapp/sys/xsxkapp' : '/xsxkapp/sys/xsxkapp';
```

### `src/course-agent.js` L3059–3060 · 诊断导出

```js
  sanitizeGraduatePageDiagnostic,
  graduateUnsupportedError,
```

### `src/store.js` L26–28 · normalizePortalId 旧入口别名

```js
function normalizePortalId(portal) {
  return portal === 'freshman' ? 'graduate' : portal;
}
```

### `src/store.js` L37–39 · normalizeSettings 入口读取

```js
  settings.portal = ['standard', 'graduate'].includes(normalizePortalId(source.portal))
    ? normalizePortalId(source.portal)
    : DEFAULT_SETTINGS.portal;
```

### `src/server.js` L126–127 · 换档重置诊断

```js
    agent.runtime.pageDiagnostic = null;
    agent.graduateNetwork = [];
```

### `src/server.js` L490–500 · PATCH /api/settings 校验切换入口

```js
  const requestedPortal = String(request.body.portal || 'standard');
  const portal = requestedPortal === 'freshman' ? 'graduate' : requestedPortal;
  const watchMinSeconds = Number(request.body.watchMinSeconds);
  const watchMaxSeconds = Number(request.body.watchMaxSeconds);
  const rushActionGapMs = Math.max(0, Number(request.body.rushActionGapMs) || 0);
  if (!['standard', 'graduate'].includes(portal)) {
    return response.status(400).json({ error: '请选择有效的选课系统入口' });
  }
  if (agent.runtime.running && portal !== store.state.settings.portal) {
    return response.status(409).json({ error: '请先停止任务，再切换选课系统入口' });
  }
```

### `src/server.js` L567–567 · 切换后清空结果缓存

```js
  if (previousSettings.portal !== portal) agent.knownSelectedRows = [];
```

### `public/app.js` L1343–1345 · openSettingsModal 入口选择器

```js
        const portal = el('select');
        portal.appendChild(option('standard', '原选课系统（jwxk.jnu.edu.cn）', (s.portal || 'standard') === 'standard'));
        portal.appendChild(option('graduate', '研究生选课系统（未实测兼容）', s.portal === 'graduate'));
```

### `public/app.js` L1354–1354 · 设置表单行

```js
          el('div', { className: 'form-field full' }, [el('label', { text: '选课入口 portal' }), portal]),
```

### `public/app.js` L1366–1366 · 提交所选入口

```js
            portal: portal.value,
```

### `test/course-agent.test.js` L20–20 · 测试导入

```js
  sanitizeGraduatePageDiagnostic,
```

### `test/course-agent.test.js` L249–250 · 搜索响应域名测试

```js
  assert.equal(isCourseSearchResponse(response('https://yjsxk.jnu.edu.cn/yjsxkapp/sys/xsxkapp/elective/queryCourse.do'), 'yjsxk.jnu.edu.cn'), true);
  assert.equal(isCourseSearchResponse(response('https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/elective/queryCourse.do'), 'yjsxk.jnu.edu.cn'), false);
```

### `test/course-agent.test.js` L256–276 · 入口与旧档案迁移测试

```js
test('uses separate entry URLs and browser profiles for the two systems', () => {
  const store = { state: { settings: { portal: 'standard' } }, snapshot: () => ({ settings: {}, courses: [], completed: [] }) };
  const agent = new CourseAgent({ store, profileDir: 'C:\\runtime\\browser-profile', emit: () => {} });
  assert.equal(agent.portalConfig().hostname, 'jwxk.jnu.edu.cn');
  assert.equal(agent.activeProfileDir(), 'C:\\runtime\\browser-profile');
  store.state.settings.portal = 'graduate';
  assert.equal(agent.portalConfig().hostname, 'yjsxk.jnu.edu.cn');
  assert.match(agent.portalConfig().startUrl, /\/yjsxkapp\/sys\/xsxkapp\/index\.html$/);
  assert.equal(agent.portalConfig().label, '研究生选课系统');
  assert.equal(agent.activeProfileDir(), 'C:\\runtime\\browser-profile-graduate');
});

test('graduate portal reuses an existing legacy freshman browser profile', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-profile-migration-'));
  fs.mkdirSync(`${root}-freshman`);
  const store = { state: { settings: { portal: 'graduate' } }, snapshot: () => ({ settings: {}, courses: [], completed: [] }) };
  const agent = new CourseAgent({ store, profileDir: root, emit: () => {} });
  assert.equal(agent.activeProfileDir(), `${root}-freshman`);
  fs.rmSync(`${root}-freshman`, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});
```

### `test/course-agent.test.js` L296–404 · 认证、适配、诊断和网络观察测试

```js
test('graduate same-domain unknown page is adaptation warning, not manual authentication', async () => {
  const store = { state: { settings: { portal: 'graduate' }, courses: [], completed: [] }, snapshot: () => ({ settings: {}, courses: [], completed: [] }), save: () => {} };
  const agent = new CourseAgent({ store, profileDir: '', emit: () => {} });
  agent.running = true;
  agent.accessDeniedText = async () => '';
  agent.isSelectionApp = async () => false;
  agent.enterSelectionIfNeeded = async () => false;
  agent.clickFirstVisible = async () => false;
  agent.graduateDomainPage = async () => agent.page;
  agent.captureGraduatePageDiagnostic = async () => ({ url: 'https://yjsxk.jnu.edu.cn/yjsxkapp/stale' });
  agent.page = { isClosed: () => false, url: () => 'https://yjsxk.jnu.edu.cn/yjsxkapp/stale', goto: async () => {} };
  assert.equal(await agent.recoverLogin(), false);
  assert.equal(agent.runtime.login, 'unknown');
  assert.equal(agent.runtime.page, 'graduate-unadapted');
  assert.equal(agent.runtime.diagnostic.code, 'graduate_page_unknown');
});

test('graduate authentication page still reports manual authentication', async () => {
  const store = { state: { settings: { portal: 'graduate' }, courses: [], completed: [] }, snapshot: () => ({ settings: {}, courses: [], completed: [] }), save: () => {} };
  let agent;
  agent = new CourseAgent({ store, profileDir: '', emit: () => {
    if (agent.runtime.diagnostic.code === 'auth_manual') agent.running = false;
  } });
  agent.running = true;
  agent.accessDeniedText = async () => '';
  agent.isSelectionApp = async () => false;
  agent.enterSelectionIfNeeded = async () => false;
  agent.graduateDomainPage = async () => null;
  agent.isManualAuthenticationPage = async () => true;
  agent.clickFirstVisible = async () => false;
  agent.page = {
    url: () => 'https://authserver.jnu.edu.cn/authserver/login',
    goto: async () => {},
  };
  agent.beep = () => {};
  agent.notify = () => {};
  assert.equal(await agent.recoverLogin(), false);
  assert.equal(agent.runtime.diagnostic.code, 'auth_manual');
});

test('recognizes JNU CAS host as a real manual authentication page', async () => {
  const store = { state: { settings: { portal: 'graduate' } }, snapshot: () => ({ settings: {}, courses: [], completed: [] }) };
  const agent = new CourseAgent({ store, profileDir: '', emit: () => {} });
  const page = { isClosed: () => false, url: () => 'https://authserver.jnu.edu.cn/authserver/login', frames: () => [] };
  agent.context = { pages: () => [page] };
  assert.equal(await agent.isManualAuthenticationPage(), true);
});

test('graduate adapter reuses the compatible course flow without changing standard configuration', async () => {
  const course = { id: 'g1', courseNumber: '081200mb16', teachingClassId: '20271Y2139', mode: 'rush' };
  const store = { state: { settings: { portal: 'graduate' }, courses: [course], completed: [] }, snapshot: () => ({ settings: {}, courses: [course], completed: [] }), save: () => {} };
  const agent = new CourseAgent({ store, profileDir: '', emit: () => {} });
  const calls = [];
  agent.searchStandardCourse = async () => { calls.push('search'); return { matches: [] }; };
  agent.preheatStandardRushCourse = async () => { calls.push('preheat'); return true; };
  agent.attemptStandardFastEnrollment = async () => { calls.push('fast'); return { success: false }; };
  assert.equal(agent.portalAdapter().verified, false);
  assert.equal(agent.portalAdapter().capabilities.rush, true);
  await agent.searchCourse(course);
  await agent.preheatRushCourse(course);
  await agent.attemptPreheatedEnrollment(course, {});
  assert.deepEqual(calls, ['search', 'preheat', 'fast']);
});

test('graduate diagnostics remove query, hash and sensitive payload fields', () => {
  assert.equal(safeUrl('https://yjsxk.jnu.edu.cn/path?a=token#ticket'), 'https://yjsxk.jnu.edu.cn/path');
  const diagnostic = sanitizeGraduatePageDiagnostic({
    url: 'https://yjsxk.jnu.edu.cn/path?token=secret#ticket',
    title: '选课系统 2027123456',
    frames: ['https://yjsxk.jnu.edu.cn/frame?code=secret'],
    ids: ['coursePanel', 'student2027123456', 'accessToken'],
    classes: ['course-list', 'userId-2027123456'],
    controls: [{ tag: 'button', id: 'submitCourse', classes: ['primary'], text: '确认选课 2027123456' }],
    formActions: ['https://yjsxk.jnu.edu.cn/submit?ticket=secret'],
    scriptPaths: ['https://yjsxk.jnu.edu.cn/app.js?v=secret'],
    functionNames: ['selectCourse'],
    network: [{ method: 'POST', url: 'https://yjsxk.jnu.edu.cn/api/course?token=secret', resourceType: 'xhr', status: 200, requestBody: 'password=secret', responseBody: 'token=secret', authorization: 'secret', cookie: 'secret' }],
    cookie: 'secret', authorization: 'secret', requestBody: 'password=secret', responseBody: 'token=secret',
  });
  const serialized = JSON.stringify(diagnostic).toLowerCase();
  assert.equal(diagnostic.url, 'https://yjsxk.jnu.edu.cn/path');
  assert.equal(diagnostic.network[0].pathname, '/api/course');
  assert.doesNotMatch(serialized, /secret|cookie|authorization|requestbody|responsebody|2027123456/);
});

test('graduate fixture format can feed the sanitizer without private browser state', () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'graduate-page.example.json'), 'utf8'));
  const diagnostic = sanitizeGraduatePageDiagnostic(fixture);
  assert.equal(diagnostic.url, 'https://yjsxk.jnu.edu.cn/example/path');
  assert.deepEqual(diagnostic.ids, ['exampleCoursePanel']);
  assert.equal(diagnostic.controls[0].textHint, '查询 · 课程');
});

test('graduate network observer keeps only bounded same-domain metadata', () => {
  const store = { state: { settings: { portal: 'graduate' } }, snapshot: () => ({ settings: {}, courses: [], completed: [] }) };
  const agent = new CourseAgent({ store, profileDir: '', emit: () => {} });
  const response = (url, status = 200) => ({
    url: () => url,
    status: () => status,
    request: () => ({ method: () => 'POST', resourceType: () => 'xhr' }),
  });
  agent.observeGraduateNetwork(response('https://example.com/ignored?token=secret'));
  for (let index = 0; index < 55; index++) {
    agent.observeGraduateNetwork(response(`https://yjsxk.jnu.edu.cn/api/course/${index}?token=secret`, 200 + index % 3));
  }
  assert.equal(agent.graduateNetwork.length, 50);
  assert.equal(agent.graduateNetwork.some(item => item.url.includes('?') || item.url.includes('secret')), false);
  assert.equal(agent.graduateNetwork.some(item => item.url.includes('example.com')), false);
});
```

### `test/course-agent-safety.test.js` L432–433 · 认证测试替身

```js
  agent.graduateDomainPage = async () => null;
  agent.isManualAuthenticationPage = async () => true;
```

### `test/enroll-api.test.js` L466–473 · 提交路径与字段回退测试

```js
    const r2 = await page.evaluate(EnrollApi.submitVolunteerInPage, {
      pathPrefix: '/yjsxkapp/sys/xsxkapp', batchCode: 'B-REAL-2', teachingClassId: 'TC-REAL-2',
      teachingClassType: 'TJKC', campus: '', isMajor: '', timeoutMs: 3000,
    });
    assert.equal(r2.code, '0');
    assert.equal(received[1].path, '/yjsxkapp/sys/xsxkapp/elective/volunteer.do');
    assert.equal(received[1].data.campus, '4', '任务 campus 为空时回退页面 currentCampus');
    assert.equal(received[1].data.isMajor, '1', 'isMajor 为空时回退默认 "1"');
```

### `test/server.test.js` L69–90 · 切换入口接口测试

```js
    const graduateSettings = await fetch(`http://127.0.0.1:${service.port}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ portal: 'graduate', watchMinSeconds: 20, watchMaxSeconds: 30, rushActionGapMs: 0 }),
    });
    assert.equal(graduateSettings.status, 200);
    assert.equal((await graduateSettings.json()).settings.portal, 'graduate');

    service.agent.runtime.running = true;
    const portalChangeWhileRunning = await fetch(`http://127.0.0.1:${service.port}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify({ portal: 'standard', watchMinSeconds: 20, watchMaxSeconds: 30, rushActionGapMs: 0 }),
    });
    assert.equal(portalChangeWhileRunning.status, 409);
    assert.match((await portalChangeWhileRunning.json()).error, /先停止任务/);
    service.agent.runtime.running = false;

    const stateAfterRejectedPortalChange = await fetch(`http://127.0.0.1:${service.port}/api/state`, {
      headers: { Connection: 'close' },
    });
    assert.equal((await stateAfterRejectedPortalChange.json()).settings.portal, 'graduate');
```

### `test/store.test.js` L86–105 · 入口持久化与迁移测试

```js
test('persists the selected course system portal', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-store-portal-'));
  const filePath = path.join(directory, 'state.json');
  const store = new Store(filePath);
  store.state.settings.portal = 'graduate';
  store.save();
  assert.equal(new Store(filePath).state.settings.portal, 'graduate');
  fs.rmSync(directory, { recursive: true, force: true });
});

test('migrates the legacy freshman portal to graduate', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-store-legacy-portal-'));
  const filePath = path.join(directory, 'state.json');
  fs.writeFileSync(filePath, JSON.stringify({ settings: { portal: 'freshman' } }), 'utf8');
  const store = new Store(filePath);
  assert.equal(store.state.settings.portal, 'graduate');
  store.save();
  assert.equal(JSON.parse(fs.readFileSync(filePath, 'utf8')).settings.portal, 'graduate');
  fs.rmSync(directory, { recursive: true, force: true });
});
```

### `test/profiles-api.test.js` L102–102 · 旧工作区设置

```js
    settings: { portal: 'graduate', watchMinSeconds: 20, watchMaxSeconds: 30, rushActionGapMs: 0 },
```

### `test/profiles-api.test.js` L122–122 · 恢复入口断言

```js
  assert.equal(initial.body.settings.portal, 'graduate');
```

### `test/profiles-api.test.js` L131–170 · 旧入口下的设置校验测试

```js
  const unconfirmedRealSubmission = await request('/api/settings', {
    method: 'PATCH',
    body: { portal: 'graduate', watchMinSeconds: 20, watchMaxSeconds: 30, rushActionGapMs: 0, dryRun: false },
  });
  assert.equal(unconfirmedRealSubmission.status, 409);
  const patched = await request('/api/settings', {
    method: 'PATCH',
    body: { portal: 'graduate', watchMinSeconds: 20, watchMaxSeconds: 30, rushActionGapMs: 0, dryRun: false, realSubmissionConfirmed: true },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.settings.dryRun, false);  const patchedAgain = await request('/api/settings', {
    method: 'PATCH',
    body: { portal: 'graduate', watchMinSeconds: 20, watchMaxSeconds: 30, rushActionGapMs: 0 },
  });
  assert.equal(patchedAgain.status, 200);
  assert.equal(patchedAgain.body.settings.dryRun, false);
  const backToDryRun = await request('/api/settings', {
    method: 'PATCH',
    body: { portal: 'graduate', watchMinSeconds: 20, watchMaxSeconds: 30, rushActionGapMs: 0, dryRun: true },
  });
  assert.equal(backToDryRun.body.settings.dryRun, true);
  const extended = await request('/api/settings', {
    method: 'PATCH',
    body: { portal: 'graduate', watchMinSeconds: 20, watchMaxSeconds: 30, rushActionGapMs: 0, maxAttempts: 5, baseBackoffMs: 250, batchDeadlineAt: '2026-12-31T00:00:00.000Z' },
  });
  assert.equal(extended.status, 200);
  assert.equal(extended.body.settings.maxAttempts, 5);
  assert.equal(extended.body.settings.baseBackoffMs, 250);
  assert.equal(extended.body.settings.batchDeadlineAt, '2026-12-31T00:00:00.000Z');
  const clearedDeadline = await request('/api/settings', {
    method: 'PATCH',
    body: { portal: 'graduate', watchMinSeconds: 20, watchMaxSeconds: 30, rushActionGapMs: 0, batchDeadlineAt: null },
  });
  assert.equal(clearedDeadline.body.settings.batchDeadlineAt, null);
  for (const bad of [{ dryRun: 'yes' }, { maxAttempts: 0 }, { baseBackoffMs: -1 }, { batchDeadlineAt: 'not-a-date' }]) {
    const rejected = await request('/api/settings', {
      method: 'PATCH',
      body: { portal: 'graduate', watchMinSeconds: 20, watchMaxSeconds: 30, rushActionGapMs: 0, ...bad },
    });
    assert.equal(rejected.status, 400, JSON.stringify(bad));
```

### `test/profile-store.test.js` L47–47 · 旧档案设置

```js
    settings: { portal: 'graduate', watchMinSeconds: 25, watchMaxSeconds: 35, rushActionGapMs: 0 },
```

### `test/profile-store.test.js` L54–54 · 档案入口断言

```js
    assert.equal(store.state.settings.portal, 'graduate');
```

### `test/fixtures/README.md` L1–7 · 诊断样本说明

```markdown
# 研究生页面诊断 fixtures

这里仅存放由应用“复制诊断信息”生成并再次人工检查过的脱敏 JSON。

允许保留页面路径、有限的 id/class token、通用按钮文字、脚本路径、疑似选课函数名，以及同域 XHR/fetch 的 method/path/status/resourceType。不得保存完整 HTML、Cookie、storage 值、学号、姓名、密码、token/ticket/code 参数、请求或响应头、请求或响应正文。

当前研究生 adapter 会按相似框架尝试复用原选课系统流程。未来获得研究生账号环境的诊断后，应先添加 fixture 测试，再用真实证据替换存在差异的 selector、字段或提交步骤。
```

### `test/fixtures/graduate-page.example.json` L1–20 · 虚构页面样本

```json
{
  "timestamp": "2000-01-01T00:00:00.000Z",
  "url": "https://yjsxk.jnu.edu.cn/example/path",
  "title": "示例研究生选课页面",
  "frames": [],
  "ids": ["exampleCoursePanel"],
  "classes": ["example-course-list"],
  "controls": [
    {
      "tag": "button",
      "id": "exampleSearchButton",
      "classes": ["example-primary"],
      "textHint": "查询课程"
    }
  ],
  "formActions": [],
  "scriptPaths": ["https://yjsxk.jnu.edu.cn/example/app.js"],
  "functionNames": [],
  "network": []
}
```
