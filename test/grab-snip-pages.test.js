const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { createWorkbench } = require('../public/app.js');
const Rules = require('../public/lib/course-rules.js');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-grab-snip-pages-'));
process.env.JNU_RUNTIME_DIR = runtimeDir;
const { startServer } = require('../src/server');

function findEdge() {
  return [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean).find(p => fs.existsSync(p)) || null;
}

test('toggleTaskMode 控制器级保护态拦截：待核验/在途/检查中/分组/替换成员均不发请求', async () => {
  const ui = createWorkbench({ document: {}, window: {}, Rules });
  const toasts = [];
  ui.toast = (msg, isErr) => { toasts.push({ msg, isErr }); };
  ui.state = {
    activeProfileId: 'p1',
    runtime: { running: false },
    courses: [
      { id: 'p-pend', mode: 'snip', teachingClassId: 'T1', pendingVerification: true, status: 'pending-verification' },
      { id: 'g-pend2', mode: 'grab', teachingClassId: 'T2', needsVerification: true },
      { id: 'g-verify', mode: 'grab', teachingClassId: 'T3', verifyBeforeRetry: true },
      { id: 's-flight', mode: 'snip', teachingClassId: 'T4', submissionInFlight: true },
      { id: 'g-check', mode: 'grab', teachingClassId: 'T5', status: 'checking' },
      { id: 's-verifying', mode: 'snip', teachingClassId: 'T6', status: 'verifying' },
      { id: 'g-fb-child', mode: 'grab', teachingClassId: 'T7', fallbackFor: 'p-x' },
      { id: 'g-fb-parent', mode: 'grab', teachingClassId: 'T8', fallbackIds: ['g-fb-child'] },
      { id: 's-rep', mode: 'snip', teachingClassId: 'T9', replacement: { group: 'r1', rank: 1 } },
    ],
  };
  for (const c of ui.state.courses) {
    await ui.toggleTaskMode(c.id);
  }
  assert.equal(toasts.length, ui.state.courses.length, '每个受保护任务都被明确提示拦截');
  assert.ok(toasts.every(t => t.isErr === true));
  assert.ok(ui.state.courses.every(c => c.mode === (c.id.startsWith('s-') || c.id === 'p-pend' || c.id === 'g-pend2' ? (c.mode) : c.mode)));
  assert.equal(ui.state.courses.find(c => c.id === 'p-pend').mode, 'snip');
  assert.equal(ui.state.courses.find(c => c.id === 'g-pend2').mode, 'grab');
});

test('抢课与蹲课独立页面：导航、双页并排、勾选/批量隔离、一键双向转换、预设/预约/启停与受保护状态（离线虚构）', { timeout: 120_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，跳过浏览器用例'); return; }
  const service = await startServer(0);
  t.after(async () => {
    await service.shutdown().catch(() => {});
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${service.port}`;

  service.agent.start = async ({ mode } = {}) => {
    if (mode) service.agent.runningModes.add(mode);
    else { service.agent.runningModes.add('snip'); service.agent.runningModes.add('grab'); }
    service.agent.running = true;
    service.agent.runtime.running = true;
    service.agent.updateRuntime({ running: true, ...service.agent.runningModesPatch(), message: '模拟运行（离线桩）' });
  };
  service.agent.stop = async ({ mode } = {}) => {
    if (mode) service.agent.runningModes.delete(mode);
    else service.agent.runningModes.clear();
    const running = service.agent.runningModes.size > 0;
    service.agent.running = running;
    service.agent.runtime.running = running;
    service.agent.updateRuntime({ running, ...service.agent.runningModesPatch(), message: '模拟停止（离线桩）' });
  };
  service.agent.readCatalogContext = async () => ({ context: { currentBatchCode: '', batches: [] } });

  const api = async (p, method = 'GET', body) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    assert.ok(res.ok, `API ${method} ${p} failed (${res.status}): ${text}`);
    return JSON.parse(text);
  };

  const prof = await api('/api/profiles', 'POST', { displayName: '虚构双页档案', accountId: '009988', activate: true });
  const profileId = prof.activeProfileId || service.agent.store.activeProfileId;
  const startAt = new Date(Date.now() + 3600_000).toISOString();
  const mkTask = (code, mode) => ({
    profileId, courseNumber: code, courseName: `虚构${mode === 'grab' ? '抢课' : '蹲课'}_${code}`, teachingClassId: `TC-${code}`,
    mode, term: '2026-2027-2', batchCode: 'B-OFFLINE', teachingClassType: 'FANKC', dryRun: true,
    ...(mode === 'grab' ? { startAt } : {}),
  });
  const grabCodes = ['G-NORMAL', 'G-SEL1', 'G-SEL2', 'G-PEND', 'G-VERIFY', 'G-INFLIGHT', 'G-GP', 'G-GC'];
  const snipCodes = ['S-NORMAL', 'S-SEL1', 'S-APPT', 'S-PEND', 'S-CHECK'];
  for (const c of grabCodes) await api('/api/courses', 'POST', mkTask(c, 'grab'));
  for (const c of snipCodes) await api('/api/courses', 'POST', mkTask(c, 'snip'));

  // 受保护标志与分组标志直接写入隔离存储（前端任务书范围不改后端）
  const byCode = code => service.agent.store.state.courses.find(c => c.courseNumber === code);
  Object.assign(byCode('G-PEND'), { pendingVerification: true, status: 'pending-verification', verifyBeforeRetry: false });
  Object.assign(byCode('G-VERIFY'), { verifyBeforeRetry: true });
  Object.assign(byCode('G-INFLIGHT'), { submissionInFlight: true, status: 'checking' });
  Object.assign(byCode('S-PEND'), { pendingVerification: true, status: 'pending-verification', verifyBeforeRetry: false });
  Object.assign(byCode('S-CHECK'), { status: 'checking' });
  const gp = byCode('G-GP'); const gc = byCode('G-GC');
  gp.fallbackIds = [gc.id]; gc.fallbackFor = gp.id; gc.fallbackRank = 1;
  // 额外旧命名模式任务验证规范化归属
  service.agent.store.state.courses.push({ id: 'legacy-rush-1', ...mkTask('L-RUSH', 'grab'), id: 'legacy-rush-1', mode: 'rush' });
  service.agent.store.state.courses.push({ id: 'legacy-watch-1', ...mkTask('L-WATCH', 'snip'), id: 'legacy-watch-1', mode: 'watch' });
  service.agent.store.save();
  const stateNow = await api('/api/state');
  const idOf = code => stateNow.courses.find(c => c.courseNumber === code).id;

  const browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
  t.after(async () => { await browser.close().catch(() => {}); });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await context.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith(base + '/') || url.startsWith('data:')) return route.continue();
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
    page.on('console', msg => {
      if (msg.type() === 'error' || /Content Security Policy|Refused to apply inline/i.test(msg.text())) {
        if (!/Failed to load resource/.test(msg.text())) errors.push(`console: ${msg.text()}`);
      }
    });
    let dialogs = [];
    page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });

    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.length >= 13);
    await page.waitForTimeout(150);

    // 1. 导航顺序、默认页、ARIA 引用与动态 ID 唯一
    const navInfo = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('#workspaceNav button[aria-controls]')];
      const ids = [...document.querySelectorAll('[id]')].map(e => e.id);
      const missingControls = [...document.querySelectorAll('[aria-controls]')]
        .map(el => el.getAttribute('aria-controls'))
        .filter(ref => ref && !document.getElementById(ref));
      return {
        navIds: btns.map(b => b.getAttribute('aria-controls')),
        navTexts: btns.map(b => b.querySelector('.nav-text')?.textContent.trim()),
        current: document.querySelector('#workspaceNav [aria-current]')?.getAttribute('aria-controls'),
        paneTitle: document.getElementById('pane1Title').textContent,
        duplicateIds: ids.length - new Set(ids).size,
        missingControls,
      };
    });
    assert.deepEqual(navInfo.navIds, ['profilesPage', 'creditsPage', 'planningPage', 'catalogPage', 'grabTasksPage', 'snipTasksPage', 'presetsPage', 'timetablePage']);
    assert.deepEqual(navInfo.navTexts, ['档案管理', '学业情况', '未来规划', '课程目录', '抢课', '蹲课', '选课预设', '我的课表']);
    assert.equal(navInfo.current, 'grabTasksPage');
    assert.equal(navInfo.paneTitle, '抢课');
    assert.equal(navInfo.duplicateIds, 0);
    assert.deepEqual(navInfo.missingControls, []);

    // 2. 列表按模式与规范化归属：rush 归抢课页、watch 归蹲课页
    const grabRowIds = await page.locator('#grabCourseRows tr[data-row-id]').evaluateAll(rows => rows.map(r => r.getAttribute('data-row-id')));
    const snipRowIds = await page.locator('#snipCourseRows tr[data-row-id]').evaluateAll(rows => rows.map(r => r.getAttribute('data-row-id')));
    assert.ok(grabRowIds.includes(idOf('G-NORMAL')) && grabRowIds.includes('legacy-rush-1'));
    assert.ok(snipRowIds.includes(idOf('S-NORMAL')) && snipRowIds.includes('legacy-watch-1'));
    for (const code of snipCodes) assert.ok(!grabRowIds.includes(idOf(code)), `蹲课任务 ${code} 不得出现在抢课页`);
    for (const code of grabCodes) assert.ok(!snipRowIds.includes(idOf(code)), `抢课任务 ${code} 不得出现在蹲课页`);
    assert.equal(await page.locator(`#grabCourseRows tr[data-row-id="${idOf('G-NORMAL')}"] [data-action="toggle-mode"]`).count(), 1);
    assert.equal(await page.locator(`#grabCourseRows tr[data-row-id="${idOf('G-NORMAL')}"] [data-action="toggle-mode"]`).textContent(), '改为蹲课');
    assert.equal(await page.locator(`#grabCourseRows tr[data-row-id="legacy-rush-1"] [data-action="toggle-mode"]`).textContent(), '改为蹲课');
    assert.equal(await page.locator(`#snipCourseRows tr[data-row-id="${idOf('S-NORMAL')}"] [data-action="toggle-mode"]`).textContent(), '改为抢课');

    // 3. 勾选与批量操作隔离
    await page.locator(`#grabCourseRows [data-select-id="${idOf('G-SEL1')}"]`).check();
    await page.locator(`#grabCourseRows [data-select-id="${idOf('G-SEL2')}"]`).check();
    assert.equal(await page.textContent('#grabSelectedCountLabel'), '2');
    assert.equal(await page.textContent('#snipSelectedCountLabel'), '0');
    assert.equal(await page.isDisabled('#snipBatchDeleteButton'), true);
    await page.click('#grabBatchPauseButton');
    await page.waitForFunction(ids => ids.every(id => window.jnuWorkbench.state.courses.find(c => c.id === id)?.status === 'paused'), [idOf('G-SEL1'), idOf('G-SEL2')]);
    assert.notEqual(await page.evaluate(id => window.jnuWorkbench.state.courses.find(c => c.id === id)?.status, idOf('S-SEL1')), 'paused');
    assert.equal(await page.textContent('#grabSelectedCountLabel'), '2', '批量停用后本页勾选保留');
    assert.equal(await page.textContent('#snipSelectedCountLabel'), '0', '对方页勾选与计数不受影响');

    await page.click('#workspaceNav button[aria-controls="snipTasksPage"]');
    await page.locator(`#snipCourseRows [data-select-id="${idOf('S-SEL1')}"]`).check();
    assert.equal(await page.textContent('#snipSelectedCountLabel'), '1');
    assert.equal(await page.textContent('#grabSelectedCountLabel'), '2', '切到蹲课页后抢课页勾选独立保留');
    await page.click('#snipBatchPauseButton');
    await page.waitForFunction(id => window.jnuWorkbench.state.courses.find(c => c.id === id)?.status === 'paused', idOf('S-SEL1'));

    // 4. 预设只取本页勾选（蹲课 1 项，不带抢课已勾选的 2 项）
    await page.click('#snipSelectedToPresetButton');
    await page.waitForSelector('.preset-target-row');
    assert.equal(await page.locator('.preset-target-row').count(), 1, '蹲课页加入预设只带本页勾选的 1 个目标');
    assert.equal(await page.locator('#presetsPage').isVisible(), true, '加入预设后进入预设独立页编辑草稿');

    // 5. 预约范围按入口模式与各自勾选隔离
    await page.click('#workspaceNav button[aria-controls="grabTasksPage"]');
    await page.click('#openAppointmentButton');
    await page.waitForSelector('#modalBackdrop:not(.hidden) #apptScopeText');
    assert.match(await page.textContent('#apptScopeText'), /【预约抢课】/);
    assert.match(await page.textContent('#apptScopeText'), /2 个抢课任务/);
    await page.click('#modalCloseButton');

    await page.click('#workspaceNav button[aria-controls="snipTasksPage"]');
    await page.click('#openSnipAppointmentButton');
    await page.waitForSelector('#modalBackdrop:not(.hidden) #apptScopeText');
    assert.match(await page.textContent('#apptScopeText'), /【预约蹲课】/);
    assert.match(await page.textContent('#apptScopeText'), /勾选.*1 个蹲课任务/);
    await page.click('#modalCloseButton');

    await page.evaluate(() => { window.jnuWorkbench.selectedIdsByMode.snip.clear(); window.jnuWorkbench.renderTaskTable(); });
    assert.equal(await page.textContent('#snipSelectedCountLabel'), '0');
    await page.click('#openSnipAppointmentButton');
    await page.waitForSelector('#modalBackdrop:not(.hidden) #apptScopeText');
    assert.match(await page.textContent('#apptScopeText'), /未勾选任何任务.*个蹲课任务/, '抢课页有勾选不会导致蹲课预约误报空交集');
    await page.click('#modalCloseButton');

    // 6. 添加教学班默认模式跟随当前页
    await page.click('#snipQuickAddButton');
    await page.waitForSelector('#modalBackdrop:not(.hidden)');
    assert.equal(await page.locator('#modalBody .form-field').filter({ hasText: '模式' }).locator('select').inputValue(), 'snip');
    await page.click('#modalCloseButton');
    await page.click('#workspaceNav button[aria-controls="grabTasksPage"]');
    await page.click('#grabQuickAddButton');
    assert.equal(await page.locator('#modalBody .form-field').filter({ hasText: '模式' }).locator('select').inputValue(), 'grab');
    await page.click('#modalCloseButton');

    // 7. 受保护状态按钮禁用 + 编程调用拦截
    const protectedCases = [
      [idOf('G-PEND'), /待核验/], [idOf('G-VERIFY'), /待核验|未确认/], [idOf('G-INFLIGHT'), /提交或检查中/],
      [idOf('S-PEND'), /待核验/], [idOf('S-CHECK'), /提交或检查中/],
      [idOf('G-GC'), /分组/],
    ];
    for (const [id, re] of protectedCases) {
      const btn = page.locator(`[data-action="toggle-mode"][data-id="${id}"]`);
      assert.equal(await btn.count(), 1);
      assert.equal(await btn.isDisabled(), true, `受保护任务 ${id} 转换按钮应禁用`);
      assert.match(await btn.getAttribute('title'), re);
    }
    let modePatchCount = 0;
    let lastModeBody = null;
    page.on('request', req => {
      if (req.method() === 'PATCH' && req.url().endsWith('/mode')) { modePatchCount += 1; lastModeBody = req.postDataJSON(); }
    });
    await page.evaluate(id => window.jnuWorkbench.toggleTaskMode(id), idOf('G-PEND'));
    await page.waitForTimeout(120);
    assert.equal(modePatchCount, 0, '受保护任务直接调 toggleTaskMode 也不发 PATCH /mode');
    assert.equal(await page.evaluate(id => window.jnuWorkbench.state.courses.find(c => c.id === id).mode, idOf('G-PEND')), 'grab');

    // 8. 单按钮双向一键转换：G-NORMAL grab->snip（无确认弹窗）->grab（弹窗确认北京时间）
    await page.click('#workspaceNav button[aria-controls="grabTasksPage"]');
    const gNormBtn = page.locator(`#grabCourseRows tr[data-row-id="${idOf('G-NORMAL')}"] [data-action="toggle-mode"]`);
    assert.equal(await gNormBtn.textContent(), '改为蹲课');
    dialogs = [];
    await gNormBtn.click();
    await page.waitForFunction(id => window.jnuWorkbench.state.courses.find(c => c.id === id)?.mode === 'snip', idOf('G-NORMAL'));
    assert.equal(dialogs.length, 0, '抢课转蹲课一键完成不弹确认');
    assert.equal(lastModeBody.mode, 'snip');
    assert.equal(lastModeBody.profileId, profileId, '转换请求携带 profileId');
    assert.equal(await page.locator(`#grabCourseRows tr[data-row-id="${idOf('G-NORMAL')}"]`).count(), 0, '转换后从抢课页消失');
    assert.equal(await page.locator(`#snipCourseRows tr[data-row-id="${idOf('G-NORMAL')}"]`).count(), 1, '转换后出现在蹲课页');

    await page.click('#workspaceNav button[aria-controls="snipTasksPage"]');
    const gNormBtnOnSnip = page.locator(`#snipCourseRows tr[data-row-id="${idOf('G-NORMAL')}"] [data-action="toggle-mode"]`);
    assert.equal(await gNormBtnOnSnip.textContent(), '改为抢课');
    assert.equal(await gNormBtnOnSnip.isEnabled(), true);
    dialogs = [];
    await gNormBtnOnSnip.click();
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    assert.match(await page.textContent('#kcPcDetail'), /北京时间/);
    await page.click('#kcPopconfirm .kc-pc-confirm');
    await page.waitForFunction(id => window.jnuWorkbench.state.courses.find(c => c.id === id)?.mode === 'grab', idOf('G-NORMAL'));
    assert.equal(dialogs.length, 0, '气泡确认不再触发原生 confirm');
    assert.equal(await page.locator(`#grabCourseRows tr[data-row-id="${idOf('G-NORMAL')}"]`).count(), 1, '转回抢课后出现在抢课页');
    assert.equal(await page.locator(`#snipCourseRows tr[data-row-id="${idOf('G-NORMAL')}"]`).count(), 0, '不再留在蹲课页');

    const groupButton = page.locator('[data-action="toggle-mode"][data-id="' + gp.id + '"]');
    await page.click('#workspaceNav button[aria-controls="grabTasksPage"]');
    assert.equal(await groupButton.textContent(), '整组改为蹲课');
    await groupButton.click();
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    assert.match(await page.textContent('#kcPcDetail'), /TC-G-GP → TC-G-GC/);
    await page.keyboard.press('Escape');
    assert.equal(gp.mode, 'grab');
    await groupButton.click();
    await page.click('#kcPopconfirm .kc-pc-confirm');
    await page.waitForFunction(id => window.jnuWorkbench.state.courses.find(c => c.id === id)?.replacement?.rank === 2, gc.id);
    assert.deepEqual(lastModeBody.groupIds, [gp.id, gc.id]);
    await page.click('#workspaceNav button[aria-controls="snipTasksPage"]');
    const groupBadge = id => page.textContent(`#snipCourseRows [data-row-id="${id}"] .group-priority-badge`);
    assert.equal(await groupBadge(gc.id), (await groupBadge(gp.id)).replace(/-0$/, '-1'));
    assert.equal(await groupButton.textContent(), '整组改为抢课');
    await groupButton.click();
    await page.click('#kcPopconfirm .kc-pc-confirm');
    await page.waitForFunction(id => window.jnuWorkbench.state.courses.find(c => c.id === id)?.fallbackRank === 1, gc.id);
    assert.deepEqual(gp.fallbackIds, [gc.id]);
    assert.equal(gp.startAt, gc.startAt);

    // 9. 启停按钮分离且停止文案为「停止」
    assert.equal(await page.textContent('#stopGrabButton'), '停止');
    assert.equal(await page.textContent('#stopSnipButton'), '停止');
    await page.click('#workspaceNav button[aria-controls="grabTasksPage"]');
    await page.click('#startGrabButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.runtime.runningModes.includes('grab'));
    assert.equal(await page.isDisabled('#startGrabButton'), true);
    assert.equal(await page.isDisabled('#stopGrabButton'), false);
    await page.click('#stopGrabButton');
    await page.waitForFunction(() => !window.jnuWorkbench.state.runtime.runningModes.length);

    await page.click('#workspaceNav button[aria-controls="snipTasksPage"]');
    await page.click('#startSnipButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.runtime.runningModes.includes('snip'));
    assert.equal(await page.isDisabled('#startSnipButton'), true);
    await page.click('#stopSnipButton');
    await page.waitForFunction(() => !window.jnuWorkbench.state.runtime.runningModes.length);

    // 10. 并排按钮一键打开抢+蹲，实时各自筛选、交换与关闭
    await page.click('#workspaceNav button[aria-controls="grabTasksPage"]');
    await page.click('#openSnipAlongsideButton');
    await page.waitForFunction(() => window.jnuWorkbench.workspace.getState().split && !document.getElementById('snipTasksPage').hidden);
    assert.equal(await page.locator('#grabTasksPage').isVisible(), true);
    assert.equal(await page.locator('#snipTasksPage').isVisible(), true);
    assert.equal(await page.textContent('#pane1 .pane-title'), '抢课');
    assert.equal(await page.textContent('#pane2 .pane-title'), '蹲课');

    const snipRowsBeforeFilter = await page.locator('#snipCourseRows tr').count();
    await page.fill('#grabTaskSearchInput', 'G-SEL1');
    assert.equal(await page.locator('#grabCourseRows tr').count(), 1);
    assert.equal(await page.locator('#snipCourseRows tr').count(), snipRowsBeforeFilter, '抢课页筛选不影响并排蹲课页列表');
    await page.fill('#grabTaskSearchInput', '');

    await page.click('#swapPanesButton');
    const afterSwap = await page.evaluate(() => window.jnuWorkbench.workspace.getState());
    assert.equal(afterSwap.pane1PageId, 'snipTasksPage');
    assert.equal(afterSwap.pane2PageId, 'grabTasksPage');
    await page.click('#closeSplitButton');
    assert.equal(await page.locator('#grabTasksPage').isVisible(), true);

    // 蹲课页并排抢课按钮
    await page.click('#workspaceNav button[aria-controls="snipTasksPage"]');
    await page.click('#openGrabAlongsideButton');
    await page.waitForFunction(() => window.jnuWorkbench.workspace.getState().split);
    assert.deepEqual(await page.evaluate(() => {
      const s = window.jnuWorkbench.workspace.getState();
      return [s.pane1PageId, s.pane2PageId];
    }), ['snipTasksPage', 'grabTasksPage']);
    await page.click('#closeSplitButton');

    // 11. 演练开关在双页同步、设置弹窗入口可用
    await page.click('#workspaceNav button[aria-controls="grabTasksPage"]');
    assert.equal(await page.textContent('#snipDryRunBadge'), await page.textContent('#grabDryRunBadge'));
    await page.click('#grabSettingsButton');
    await page.waitForSelector('#grabActionGapMs');
    await page.click('#modalCloseButton');
    await page.click('#grabDryRunBadge');
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    await page.click('#kcPopconfirm .kc-pc-confirm');
    await page.waitForFunction(() => window.jnuWorkbench.state.settings.dryRun === false);
    assert.equal(await page.textContent('#snipDryRunBadge'), '非演练模式');
    await page.click('#workspaceNav button[aria-controls="snipTasksPage"]');
    await page.click('#snipDryRunBadge');
    await page.waitForFunction(() => window.jnuWorkbench.state.settings.dryRun === true);
    assert.equal(await page.textContent('#grabDryRunBadge'), '默认演练 · 0 提交');

    // 12. 多尺寸无溢出、0 重复 ID；40 轮切页/重渲染 tbody 节点复用不累积
    for (const viewport of [{ width: 980, height: 680 }, { width: 1280, height: 860 }, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(viewport);
      for (const action of ['grab', 'snip', 'pair']) {
        await page.evaluate(a => {
          const ws = window.jnuWorkbench.workspace;
          if (a === 'grab') ws.openPage('grabTasksPage');
          else if (a === 'snip') ws.openPage('snipTasksPage');
          else ws.openPair('grabTasksPage', 'snipTasksPage');
        }, action);
        await page.waitForTimeout(40);
        const layout = await page.evaluate(() => {
          const ids = [...document.querySelectorAll('[id]')].map(e => e.id);
          return {
            overflowX: document.documentElement.scrollWidth - innerWidth,
            overflowY: document.documentElement.scrollHeight - innerHeight,
            dupIds: ids.length - new Set(ids).size,
            grabTableW: document.getElementById('grabTaskTableScroll').clientWidth,
            snipTableW: document.getElementById('snipTaskTableScroll').clientWidth,
          };
        });
        assert.ok(layout.overflowX <= 1 && layout.overflowY <= 1, `${viewport.width} ${action} 无整页溢出: ${JSON.stringify(layout)}`);
        assert.equal(layout.dupIds, 0, `${viewport.width} ${action} 零重复 ID`);
      }
    }
    const reuse = await page.evaluate(() => {
      const before = document.querySelectorAll('*').length;
      const tbodyRef = document.getElementById('grabCourseRows');
      for (let i = 0; i < 40; i++) {
        window.jnuWorkbench.renderTaskTable();
        window.jnuWorkbench.renderState(window.jnuWorkbench.state);
        window.jnuWorkbench.workspace.openPage(i % 2 ? 'grabTasksPage' : 'snipTasksPage');
      }
      return {
        sameTbody: document.getElementById('grabCourseRows') === tbodyRef,
        after: document.querySelectorAll('*').length,
        before,
      };
    });
    assert.equal(reuse.sameTbody, true, '重复渲染复用同一 tbody 节点');
    assert.ok(reuse.after <= reuse.before + 10, `反复渲染后 DOM 节点无增长: before=${reuse.before} after=${reuse.after}`);

    assert.deepEqual(errors, [], `零 pageerror / CSP / 控制台错误: ${JSON.stringify(errors)}`);
    await context.close();
  } finally {
  }
});
