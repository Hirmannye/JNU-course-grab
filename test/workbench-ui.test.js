const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-ui-test-'));
process.env.JNU_RUNTIME_DIR = runtimeDir;
const { startServer } = require('../src/server');

function findEdgeExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || null;
}

async function api(base, p, method = 'GET', body) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`API ${method} ${p} failed (${res.status}): ${text}`);
  return JSON.parse(text);
}

async function launchBrowser(t) {
  const exe = findEdgeExecutable();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，可执行浏览器检查跳过'); return null; }
  return chromium.launch({
    executablePath: exe,
    headless: true,
    chromiumSandbox: true,
    args: ['--no-proxy-server'],
  });
}

test('工作台 1280×860 首屏无大图无整页滚动：任务/启动停止/批量/已完成历史/档案切换均首屏可见，表内滚动，诊断日志可收起，0 控制台错误', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  // 桩掉真实浏览器启动/停止，仅模拟引擎运行标志，确保测试完全离线且不打开学校页面
  const origStart = service.agent.start.bind(service.agent);
  const origStop = service.agent.stop.bind(service.agent);
  service.agent.start = async ({ mode } = {}) => {
    if (mode) service.agent.runningModes.add(mode);
    else { service.agent.runningModes.add('snip'); service.agent.runningModes.add('grab'); }
    service.agent.running = true;
    service.agent.runtime.running = true;
    service.agent.updateRuntime({ running: true, ...service.agent.runningModesPatch(), message: '模拟运行中（测试桩，未开浏览器）' });
  };
  service.agent.stop = async ({ mode } = {}) => {
    if (mode) {
      service.agent.runningModes.delete(mode);
      if (service.agent.runningModes.size) {
        service.agent.updateRuntime({ running: true, ...service.agent.runningModesPatch(), message: '模拟另一模式继续运行（测试桩）' });
        return;
      }
    } else {
      service.agent.runningModes.clear();
    }
    service.agent.running = false;
    service.agent.runtime.running = false;
    service.agent.updateRuntime({ running: false, ...service.agent.runningModesPatch(), message: '已停止（测试桩）' });
  };

  const browser = await launchBrowser(t);
  if (!browser) { service.agent.start = origStart; service.agent.stop = origStop; await service.shutdown(); return; }
  const errors = [];
  try {
    // 预置 28 个任务和 3 条已完成历史（纯虚构数据，直接通过本地 API/存储）
    for (let i = 0; i < 28; i++) {
      await api(base, '/api/courses', 'POST', {
        courseNumber: `CN10${String(i).padStart(3, '0')}`,
        teachingClassId: `TC-${100 + i}`,
        mode: 'snip',
      });
    }
    service.agent.store.state.completed = [
      { id: 'done-1', courseNumber: 'CN10001', teachingClassId: 'TC-A', mode: 'snip', status: 'selected', selectedAt: new Date().toISOString(), result: { courseName: '已完成课一', teacher: '教师甲', alreadySelected: false } },
      { id: 'done-2', courseNumber: 'CN10002', teachingClassId: 'TC-B', mode: 'grab', status: 'selected', selectedAt: new Date().toISOString(), result: { courseName: '已完成课二', teacher: '教师乙', alreadySelected: true } },
      { id: 'done-3', courseNumber: 'CN10003', teachingClassId: 'TC-C', mode: 'snip', status: 'selected', selectedAt: new Date().toISOString(), result: { courseName: '已完成课三', teacher: '教师丙', alreadySelected: false } },
    ];
    service.agent.store.save();

    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`); });
    page.on('dialog', d => d.accept());

    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state && window.jnuWorkbench.state.courses.length === 28);
    await page.click('[aria-controls="snipTasksPage"]');

    assert.equal(await page.textContent('#snipSettingsButton'), '时间间隔设置');
    await page.click('#snipSettingsButton');
    assert.equal(await page.textContent('#modalTitle'), '时间间隔设置');
    const gap = page.locator('#grabActionGapMs');
    assert.equal(await gap.inputValue(), '300');
    assert.equal(await gap.getAttribute('min'), '0');
    await gap.fill('0');
    await page.getByRole('button', { name: '保存设置' }).click();
    await gap.waitFor({ state: 'hidden' });
    await page.click('#snipSettingsButton');
    assert.equal(await gap.inputValue(), '0');
    await page.click('#modalCloseButton');

    const layout = await page.evaluate(() => {
      const rect = sel => {
        const r = document.querySelector(sel).getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, height: r.height, width: r.width };
      };
      const scrollBox = document.getElementById('snipTaskTableScroll');
      return {
        innerHeight: window.innerHeight,
        docScrollHeight: document.documentElement.scrollHeight,
        bodyScrollHeight: document.body.scrollHeight,
        hasHero: !!document.querySelector('.hero, .hero-card, .automation-banner, img:not(.brand-mark)'),
        brandMark: rect('.brand-mark'),
        bgColor: getComputedStyle(document.body).backgroundColor,
        startBtn: rect('#startButton'),
        stopBtn: rect('#stopButton'),
        activePanel: rect('#snipTasksPage .task-panel'),
        historyPanel: rect('#snipTasksPage .history-panel'),
        profileGroup: rect('.profile-group'),
        listBtn: rect('#snipImportCourseListButton'),
        scrollClient: scrollBox.clientHeight,
        scrollHeight: scrollBox.scrollHeight,
        overflowY: getComputedStyle(scrollBox).overflowY,
        completedRows: document.getElementById('snipCompletedRows').children.length,
      };
    });

    assert.equal(layout.hasHero, false, '不得再有顶部大图/宣传横幅');
    assert.ok(layout.brandMark.width <= 36 && layout.brandMark.height <= 36, '品牌图标仅为 32px 小标识');
    assert.equal(layout.docScrollHeight <= layout.innerHeight + 1, true, `文档高度 ${layout.docScrollHeight} 不应超过视口 ${layout.innerHeight}`);
    assert.equal(layout.bodyScrollHeight <= layout.innerHeight + 1, true);
    for (const key of ['startBtn', 'stopBtn', 'activePanel', 'historyPanel', 'profileGroup', 'listBtn']) {
      assert.ok(layout[key].height > 10 && layout[key].top >= 0 && layout[key].bottom <= 860,
        `${key} 必须完整位于 1280×860 首屏内：${JSON.stringify(layout[key])}`);
    }
    assert.ok(layout.scrollHeight > layout.scrollClient, '任务多时应为表格内部滚动');
    assert.ok(['auto', 'scroll'].includes(layout.overflowY));
    assert.equal(layout.completedRows, 2, '蹲课页只显示蹲课已完成历史（3 条中 2 条为蹲课）');
    assert.equal(await page.evaluate(() => document.getElementById('grabCompletedRows').children.length), 1, '另一条抢课已完成历史归抢课页');
    assert.equal(layout.bgColor, 'rgb(249, 250, 251)', 'DSH 浅灰外壳背景 #f9fafb');

    for (const [button, table, other] of [
      ['#snipToggleTasksButton', '#snipTaskTableScroll', '#snipHistoryTableScroll'],
      ['#snipToggleHistoryButton', '#snipHistoryTableScroll', '#snipTaskTableScroll'],
    ]) {
      const before = await page.locator(other).boundingBox();
      await page.click(button);
      assert.equal(await page.getAttribute(button, 'aria-expanded'), 'false');
      assert.equal(await page.locator(table).isHidden(), true);
      assert.ok((await page.locator(other).boundingBox()).height > before.height);
      await page.click(button);
      assert.equal(await page.getAttribute(button, 'aria-expanded'), 'true');
      assert.equal(await page.locator(table).isVisible(), true);
    }

    // 默认折叠日志，展开后仍可从面板内收起
    assert.equal(await page.locator('#sideDrawer').evaluate(el => getComputedStyle(el).display), 'none');
    await page.click('#toggleDrawerButton');
    assert.notEqual(await page.locator('#sideDrawer').evaluate(el => getComputedStyle(el).display), 'none');
    assert.equal(await page.locator('#diagnosticTechnical').count(), 0);
    assert.doesNotMatch(await page.innerText('#sideDrawer'), /技术详情/);
    assert.ok(await page.isVisible('#copyDiagnosticButton'));
    await page.click('#collapseDrawerInnerButton');

    const toolbar = await page.locator('#snipTaskToolbar').boundingBox();
    const search = await page.locator('#snipTaskSearchInput').boundingBox();
    assert.ok(search.x - toolbar.x < 24);
    const status = await page.locator('#snipTaskStatusFilter').boundingBox();
    assert.ok(status.x < toolbar.x + toolbar.width / 2 && Math.abs(status.y - search.y) < 16);
    assert.ok(await page.isVisible('#snipTaskTableScroll thead th:first-child #snipSelectAllCheckbox'));
    assert.equal(await page.locator('#openPresetsButton, #openTimetableButton, #editBudgetButton, #academicLoginButton').count(), 0, '按 #1241 移除四个旧入口按钮');
    assert.equal(await page.locator('#snipTaskToolbar #snipSettingsButton').count(), 1);
    assert.equal(await page.locator('#snipTaskToolbar #snipDryRunBadge').count(), 1);
    assert.equal(await page.locator('#snipTaskToolbar #snipDryRunCheckbox:visible').count(), 0, '原复选框由按钮切换替代');
    assert.equal(await page.locator('.top-actions #snipDryRunBadge, .top-actions #openCreditsButton, .top-actions #snipSettingsButton').count(), 0);
    assert.deepEqual(await page.locator('#snipTaskTableScroll th:not(:first-child)').allTextContents(),
      ['顺序', '操作', '课程', '教师', '时间', '学分', '模式', '批次', '状态', '尝试', '最近结果', '下次时间', '课程号', '班号']);
    await page.click('#toggleSidebarButton');
    assert.equal(await page.getAttribute('#toggleSidebarButton', 'aria-expanded'), 'false');
    assert.equal(await page.locator('#workspaceNav .nav-text:visible').count(), 0);
    assert.equal(await page.locator('#workspaceNav button[aria-label]:visible').count(), 8);
    assert.deepEqual(await page.locator('#workspaceNav .nav-text').allTextContents(), ['档案管理', '学业情况', '未来规划', '课程目录', '抢课', '蹲课', '选课预设', '我的课表']);
    await page.fill('#snipTaskSearchInput', 'CN10001');
    await page.click('#splitViewButton');
    assert.ok(await page.isHidden('#splitViewButton'));
    await page.click('#pane2 .pane-title');
    await page.click('#openCatalogsButton');
    assert.ok(await page.isVisible('#pane1 #snipTasksPage'));
    assert.ok(await page.isVisible('#pane2 #catalogPage'));
    assert.ok(await page.isHidden('#modalBackdrop'));
    await page.fill('#catKeywordInput', '保留此筛选');
    await page.focus('#snipTaskSearchInput');
    await page.click('[aria-controls="planningPage"]');
    assert.ok(await page.isVisible('#pane1 #planningPage'));
    assert.equal(await page.inputValue('#pane2 #catKeywordInput'), '保留此筛选');
    await page.click('#openCatalogsButton');
    assert.ok(await page.isVisible('#pane2.is-active #catalogPage'));
    await page.click('#pane1 .pane-title');
    await page.click('[aria-controls="snipTasksPage"]');
    await page.click('#closeSplitButton');
    assert.ok(await page.isHidden('#pane2'));
    assert.ok(await page.isVisible('#pane1 #snipTasksPage'));
    assert.equal(await page.inputValue('#snipTaskSearchInput'), 'CN10001');
    await page.click('#splitViewButton');
    await page.focus('#pane2 .pane-title');
    await page.keyboard.press('Enter');
    await page.click('#closeSplitButton');
    assert.ok(await page.isVisible('#pane1 #creditsPage'));
    await page.click('[aria-controls="snipTasksPage"]');
    await page.fill('#snipTaskSearchInput', '');
    await page.click('#toggleSidebarButton');

    await page.click('#openCatalogsButton');
    await page.getByRole('button', { name: /载入虚构目录示例/ }).click();
    assert.equal(await page.textContent('#addCheckedCatalogRowsButton'), '加入预设');
    assert.ok(await page.isVisible('#catalogPresetSelect'));
    assert.equal(await page.locator('#catalogManagePresetsButton').count(), 0, '目录不再渲染管理预设按钮，预设管理改由七页导航进入');
    assert.deepEqual(await page.evaluate(() => Array.from(document.querySelector('.catalog-filter-row .cat-filter-right').children).map(el => el.id)), ['catalogPresetSelect', 'addCheckedCatalogRowsButton']);
    assert.equal(await page.evaluate(() => document.querySelectorAll('#catalogPage #catalogBasketBox').length), 0, '目录内不再渲染目标篮节点');
    assert.equal(await page.evaluate(() => !!document.querySelector('#catalogPage #catalogGaps')), false);
    assert.equal(await page.evaluate(() => !!document.querySelector('#planningPage #catalogGaps')), true, '缺口面板归入 planningPage');
    assert.equal(await page.evaluate(() => document.querySelector('#planningPage #catalogGaps').open), false, '缺口默认折叠');

    await page.fill('#catKeywordInput', 'SIM-A-101');
    await page.check('#catalogCheckAll');
    await page.fill('#catKeywordInput', '');
    assert.equal(await page.locator('[data-cat-row]:checked').count(), 1);

    for (const [width, height] of [[1280, 860], [2821, 1486], [980, 680]]) {
      await page.setViewportSize({ width, height });
      const sizes = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        return {
          width: rect('#catalogPage').width, pane: rect('#pane1').width, tableHeight: rect('.catalog-table-wrap').height,
          bottom: rect('#addCheckedCatalogRowsButton').bottom, right: rect('#addCheckedCatalogRowsButton').right,
          filterRight: rect('.catalog-filter-row').right, pageRight: rect('#catalogPage').right,
        };
      });
      assert.ok(sizes.width > sizes.pane * 0.95 && sizes.tableHeight > height * 0.3, JSON.stringify(sizes));
      assert.ok(sizes.bottom < height && sizes.right < width, JSON.stringify(sizes));
      assert.ok(sizes.filterRight <= sizes.pageRight + 1, JSON.stringify(sizes));
    }
    const setCatPos = async target => {
      if (await page.getAttribute('#catalogPage', 'data-catalog-position') !== target) await page.click('#catalogPositionToggle');
      assert.equal(await page.getAttribute('#catalogPage', 'data-catalog-position'), target);
    };
    assert.equal(await page.locator('.catalog-position, [name="catalogPosition"]').count(), 0, '批次位置双 radio 已由单按钮替代');
    assert.equal(await page.locator('.catalog-sources > summary #catalogPositionToggle').count(), 1);
    const openBeforePos = await page.locator('.catalog-sources').evaluate(el => el.open);
    const posBefore = await page.getAttribute('#catalogPage', 'data-catalog-position');
    await page.click('#catalogPositionToggle');
    assert.equal(await page.locator('.catalog-sources').evaluate(el => el.open), openBeforePos, '切换批次位置不折叠/展开清单');
    assert.notEqual(await page.getAttribute('#catalogPage', 'data-catalog-position'), posBefore);
    await setCatPos(posBefore);
    for (const targetPos of ['top', 'left']) {
      await setCatPos(targetPos);
      assert.ok(await page.locator('.catalog-table-wrap').evaluate(el => el.scrollWidth <= el.clientWidth));
    }

    await page.setViewportSize({ width: 1280, height: 860 });
    await page.fill('#catKeywordInput', '');
    const labRowLoc = page.locator('#catalogRowsBody tr', { has: page.locator('.test-select') }).first();
    await labRowLoc.locator('.test-select').selectOption('SIM-EX-A2');
    await labRowLoc.locator('input[data-cat-row]').check();
    assert.equal(await labRowLoc.locator('.test-select').inputValue(), 'SIM-EX-A2');
    await page.fill('#catKeywordInput', '');
    await page.evaluate(async () => {
      const ui = window.jnuWorkbench;
      ui.catalogCheckedKeys.clear();
      ui.localCatalogs.forEach((source, i) => {
        const sample = source.rows[0];
        source.rows = Array.from({ length: i ? 1000 : 89 }, (_, j) => ({
          ...sample, teachingClassId: `SECTION-${i}-${j}`,
          teachingPlace: '1-17周 星期三 第6节-第7节 虚构校区教学楼211室',
        }));
      });
      ui.renderCatalogSourceList();
      await ui.renderCatalogRows();
    });
    const visible = page.locator('[data-cat-row]');
    assert.equal(await page.inputValue('#catalogPager select'), '20', '每页行数默认 20');
    assert.equal(await visible.count(), 20, '默认每页 20 行');
    await page.selectOption('#catalogPager select', '100');
    assert.equal(await visible.count(), 100);
    await page.setViewportSize({ width: 2821, height: 1486 });
    await page.click('#catalogMaximize');
    assert.equal((await page.locator('#catalogPage').boundingBox()).width, 2821);
    const tableWidth = (await page.locator('.catalog-table-wrap').boundingBox()).width;
    await page.click('.catalog-sources > summary > span:first-child');
    assert.ok((await page.locator('.catalog-table-wrap').boundingBox()).width > tableWidth + 200);
    await setCatPos('top');
    const collapsed = await page.locator('.catalog-table-wrap').boundingBox();
    await page.click('.catalog-sources > summary > span:first-child');
    const expanded = await page.locator('.catalog-table-wrap').boundingBox();
    assert.ok(expanded.y > collapsed.y && expanded.width === collapsed.width);
    assert.equal(await page.locator('#addCheckedCatalogRowsButton').isVisible(), true);
    await page.click('.catalog-sources > summary > span:first-child');
    await setCatPos('left');
    assert.equal(await page.locator('.catalog-sources').evaluate(el => el.open), false);
    await page.click('#catalogMaximize');

    await page.check('#catalogCheckAll');
    assert.match(await page.textContent('#catalogRowCount'), /已勾选 1089/);
    await page.getByRole('button', { name: '下一页' }).click();
    assert.equal(await page.locator('[data-cat-row]:checked').count(), 100);
    await page.fill('#catKeywordInput', 'SECTION-1-');
    await page.uncheck('#catalogCheckAll');
    assert.match(await page.textContent('#catalogRowCount'), /已勾选 89（筛选外 89）/);
    await page.selectOption('#catalogPager select', 'all');
    assert.equal(await visible.count(), 1000);
    await page.selectOption('#catalogPager select', '10');
    assert.equal(await visible.count(), 10, '每页 10 行生效');
    await page.fill('#catCustomPageSize', '7');
    assert.equal(await page.inputValue('#catalogPager select'), 'custom');
    assert.equal(await visible.count(), 7, '自定义正整数 7 行/页生效');
    await page.fill('#catCustomPageSize', '');
    assert.equal(await page.inputValue('#catalogPager select'), '20');
    assert.equal(await visible.count(), 20, '清空自定义行数回到默认 20');
    assert.deepEqual(await page.evaluate(() => Array.from(document.querySelector('#liveCatalogBar').children).slice(0, 7).map(el => el.id)),
      ['liveCatalogCampusInfo', 'liveCatalogStatus', 'refreshCatalogBatchButton', 'liveCatalogBatchSelect', 'liveCatalogTypeSelect', 'syncSelectedButton', 'readLiveCatalogButton']);
    assert.equal(await page.locator('#catalogPager').count(), 1);
    const filterRowGeo = await page.evaluate(() => {
      const r = sel => document.querySelector(sel).getBoundingClientRect();
      const group = r('#catAcademicGroup'), avail = r('#catAvailableOnly'), hideFull = r('#catHideFull'), kw = r('#catKeywordInput'), right = r('.cat-filter-right'), add = r('#addCheckedCatalogRowsButton');
      return { groupX: group.left, groupY: group.top, availY: avail.top, hideFullY: hideFull.top, kwX: kw.left, kwY: kw.top, kwW: kw.width, rightX: right.left, rightY: right.top, addX: add.left, addY: add.top };
    });
    assert.ok(filterRowGeo.groupX < filterRowGeo.kwX && filterRowGeo.kwX < filterRowGeo.rightX && filterRowGeo.rightX < filterRowGeo.addX, JSON.stringify(filterRowGeo));
    assert.ok(filterRowGeo.kwW <= 200, `搜索框应收窄，实际 ${filterRowGeo.kwW}`);
    for (const y of [filterRowGeo.groupY, filterRowGeo.availY, filterRowGeo.hideFullY, filterRowGeo.rightY, filterRowGeo.addY]) {
      assert.ok(Math.abs(y - filterRowGeo.kwY) < 10, `宽屏下筛选、搜索、分页与加入按钮应在同一行：${JSON.stringify(filterRowGeo)}`);
    }
    await page.click('.catalog-sources > summary > span:first-child');
    for (const [width, height, minRows] of [[2821, 1486, 20], [1280, 860, 6], [980, 680, 3]]) {
      await page.setViewportSize({ width, height });
      await setCatPos(width >= 1450 ? 'left' : 'top');
      const metrics = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const table = rect('.catalog-table-wrap');
        const rows = [...document.querySelectorAll('#catalogRowsBody tr')];
        return {
          visible: rows.filter(row => row.getBoundingClientRect().bottom <= table.bottom).length,
          bottom: rect('#addCheckedCatalogRowsButton').bottom,
          overflow: document.getElementById('catalogPage').scrollHeight - document.getElementById('catalogPage').clientHeight,
        };
      });
      assert.ok(metrics.visible >= minRows, JSON.stringify({ width, metrics }));
      assert.ok(metrics.bottom < height && metrics.overflow <= 1, JSON.stringify({ width, metrics }));
    }
    assert.match(await page.textContent('#catalogRowCount'), /已勾选/);

    await page.click('[aria-controls="snipTasksPage"]');

    // 最小窗口 980×680 下也不出现整页纵向滚动
    await page.setViewportSize({ width: 980, height: 680 });
    await page.waitForTimeout(120);
    const minScroll = await page.evaluate(() => ({ doc: document.documentElement.scrollHeight, h: window.innerHeight }));
    assert.ok(minScroll.doc <= minScroll.h + 2, `最小窗口也不应整页滚动：${minScroll.doc} > ${minScroll.h}`);
    await context.close();
    assert.deepEqual(errors, [], '不得有浏览器脚本或 CSP 报错');
  } finally {
    await browser.close();
    service.agent.start = origStart;
    service.agent.stop = origStop;
    await service.shutdown();
  }
});

test('工作台批量多选/全选/批量删除/停用恢复、档案新建与脱敏、清单预览确认与本人指定教学班/实验班', { timeout: 90_000 }, async t => {
  // 清掉前一个文件内 state 影响（本进程独立模块缓存）：重启另一个端口前使用全新 runtime
  // server.js 为模块单例，因此这里直接清理现有工作区 courses/completed
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  service.agent.store.state.courses = [];
  service.agent.store.state.completed = [];
  service.agent.store.save();
  t.mock.method(service.agent, 'ensureBrowser', async () => {
    service.agent.page = { evaluate: async () => ({ ok: true, context: { batches: [{ code: 'B1' }] } }) };
  });
  t.mock.method(service.agent, 'recoverLogin', async () => {
    service.agent.updateRuntime({ login: 'ok', browser: 'open' });
    return true;
  });
  t.mock.method(service.agent, 'checkCourse', async course => { course.nextCheckAt = Date.now() + 5000; });

  const browser = await launchBrowser(t);
  if (!browser) { await service.shutdown(); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('dialog', d => d.accept());
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state);

    // 1) 批量管理：加 4 个任务 -> 全选 -> 批量停用 -> 批量恢复 -> 勾选 2 个批量删除
    for (let i = 0; i < 4; i++) await api(base, '/api/courses', 'POST', { courseNumber: `B1000${i}`, teachingClassId: `BT-${i}`, mode: 'snip' });
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 4);
    await page.click('[aria-controls="snipTasksPage"]');
    await page.check('#snipSelectAllCheckbox');
    assert.equal(await page.textContent('#snipSelectedCountLabel'), '4');
    await page.click('#snipBatchPauseButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.every(c => c.status === 'paused'));
    await page.check('#snipSelectAllCheckbox');
    await page.click('#snipBatchResumeButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.every(c => c.status === 'queued'));

    const boxes = page.locator('#snipCourseRows input[data-select-id]');
    await boxes.nth(1).uncheck();
    await boxes.nth(3).uncheck();
    assert.equal(await page.textContent('#snipSelectedCountLabel'), '2', '取消勾选第 2、4 个后应剩 2 个已选');
    await page.click('#snipBatchDeleteButton');
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    await page.click('#kcPopconfirm .kc-pc-confirm');
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 2);

    // 2) 新建个人档案（保留前导零、界面脱敏）
    await page.click('[aria-controls="profilesPage"]');
    await page.click('#newProfileButton');
    await page.fill('#npName', '界面测试档案');
    await page.fill('#npAccount', '0099001');
    await page.getByRole('button', { name: '创建并激活' }).click();
    await page.waitForFunction(() => window.jnuWorkbench.state.activeProfileId && window.jnuWorkbench.state.profile?.accountId === '0099001');
    assert.match(await page.textContent('#profileLabel'), /界面测试档案/);
    assert.doesNotMatch(await page.textContent('#profileLabel'), /0099001/, '档案条展示脱敏账号');
    assert.match(await page.textContent('#profileOverview'), /界面测试档案/);
    assert.deepEqual(await page.locator('#profileOverview td[colspan] div').allTextContents().then(lines => lines.slice(0, 3).map(line => line.split('　')[0])),
      ['学号', '历次成绩最后查询', '学业完成最后查询']);
    assert.doesNotMatch(await page.textContent('#profileOverview'), /0099001/);
    await page.click('[aria-controls="snipTasksPage"]');

    // 3) 导入清单预览 + 身份确认勾选 + 候选选定具体班与实验班
    const listPayload = {
      schemaVersion: 1, kind: 'course-list',
      courses: [
        { name: '示例课程', credits: 2, category: '选修', group: '', status: '待修' },
        { name: '虚拟统计基础', credits: 3, category: '基础', group: '', status: '待修' },
        { name: '满额通识示例', credits: 3, category: '选修', group: '', status: '待修' },
      ],
    };
    await page.click('#snipImportCourseListButton');
    await page.fill('#courseListTextarea', JSON.stringify(listPayload));
    await page.getByRole('button', { name: '预览差异', exact: true }).click();
    await page.waitForSelector('#listConfirmCheckbox');
    const applySelector = '#courseListPreviewBox .btn.success';
    assert.equal(await page.locator(applySelector).isDisabled(), true, '未确认身份前不能应用清单');
    await page.check('#listConfirmCheckbox');
    assert.equal(await page.locator(applySelector).isDisabled(), false);
    await page.click(applySelector);
    await page.waitForSelector('#candidateMatchArea button');

    await page.getByRole('button', { name: '载入虚构候选目录（演练）' }).click();
    await page.waitForSelector('input[name="course-pick-0"][value="SIM-TC-102"]');

    // 选第一门课的第二个班 SIM-TC-102（证明不取首班）和第二门课的带实验班班 SIM-TC-201
    await page.check('input[name="course-pick-0"][value="SIM-TC-102"]');
    await page.check('input[name="course-pick-1"][value="SIM-TC-201"]');
    // 不选实验班直接提交 -> 预检应拦截，不加入任务（新档案隔离工作区为 0 任务）
    await page.getByRole('button', { name: '将所选班级加入任务表' }).click();
    await page.waitForTimeout(200);
    assert.match(await page.locator('#candidateMatchArea').textContent(), /预检未通过/, '应显示预检拦截原因');
    assert.equal(await page.locator('#snipCourseRows tr').count(), 0, '预检未通过时不得向新档案加入任何目标');
    assert.equal(await page.evaluate(() => window.jnuWorkbench.state.courses.length), 0);

    // 补上具体实验班后再次提交
    const testSelect = page.locator('select.test-select').first();
    await testSelect.selectOption('SIM-EX-B');
    await page.getByRole('button', { name: '将所选班级加入任务表' }).click();
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 2);
    const st = await page.evaluate(() => window.jnuWorkbench.state);
    const added1 = st.courses.find(c => c.teachingClassId === 'SIM-TC-102');
    const added2 = st.courses.find(c => c.teachingClassId === 'SIM-TC-201');
    assert.ok(added1 && added2);
    assert.equal(added2.testTeachingClassId, 'SIM-EX-B');
    assert.ok(st.courses.every(task => task.dryRun === true));
    assert.equal(st.settings.dryRun, true, '新加入目标后仍为默认演练');

    await page.click('#snipImportCourseListButton');
    await page.check('#listConfirmCheckbox');
    await page.click(applySelector);
    await page.getByRole('button', { name: '在课程目录中匹配清单' }).click();
    assert.ok(await page.isChecked('#catPlannedOnly'));
    const rowsForImport = [
      { courseNumber: '101', courseName: '示例课程', credit: 2, teachingClassId: '101-A' },
      { courseNumber: '102', courseName: '清单外示例', credit: 2, teachingClassId: '102-A' },
    ];
    await page.setInputFiles('[aria-label="目录快照 JSON 文件"]', {
      name: 'catalog.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(rowsForImport)),
    });
    await page.getByRole('button', { name: '临时查看' }).click();
    await page.waitForSelector('[data-cat-row*="|101-A|"]');
    assert.equal(await page.locator('[data-cat-row]').count(), 1, '导入快照后继续按清单筛选');

    await page.reload();
    await page.waitForFunction(() => window.jnuWorkbench.state?.profile?.courses.length === 3);
    await page.click('[aria-controls="planningPage"]');
    assert.equal(await page.locator('#planningCourses tbody tr').count(), 3);
    await page.click('#planningMatchButton');
    assert.ok(await page.isChecked('#catPlannedOnly'));
    await page.click('[aria-controls="snipTasksPage"]');
    await page.click('#openCatalogsButton');
    await page.getByRole('button', { name: /载入虚构目录示例/ }).click();
    const planned = page.getByRole('checkbox', { name: '只看清单课程' });
    assert.ok(await planned.isVisible(), '重新打开后可直接按档案清单筛选目录');
    await planned.check();
    assert.equal(await page.locator('[data-cat-row]').count(), 3, '保留清单同一门课的两个教学班及统计课');
    assert.equal(await page.locator('[data-cat-row*="|SIM-B-301|"]').count(), 0, '同名不同学分的课程不匹配');
    await page.fill('#catKeywordInput', 'SIM-A-201');
    assert.equal(await page.locator('[data-cat-row]').count(), 1);
    await page.fill('#catKeywordInput', '');
    await planned.uncheck();
    assert.equal(await page.locator('[data-cat-row]').count(), 5);
    await page.click('[aria-controls="snipTasksPage"]');

    // 登入使用真实本地 HTTP 和调度循环，仅学校交互使用桩。
    assert.equal(await page.textContent('#startButton'), '登录');
    const statusColor = id => page.locator(id).evaluate(el => getComputedStyle(el.parentElement).backgroundColor);
    assert.equal(await statusColor('#runtimeStatus'), 'rgb(255, 242, 186)');
    await page.click('#startButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.runtime.login === 'ok');
    assert.equal(await statusColor('#loginStatus'), 'rgb(217, 248, 229)');
    assert.equal(await statusColor('#runtimeStatus'), 'rgb(255, 242, 186)');
    assert.equal(await page.textContent('#runtimeStatus'), '待命');
    assert.deepEqual(service.agent.publicState().runtime.runningModes, []);
    assert.equal(service.agent.checkCourse.mock.callCount(), 0);
    assert.equal(await page.isDisabled('#startButton'), true);
    assert.equal(await page.isDisabled('#stopButton'), false);
    const grabControls = await page.locator('#grabTasksPage .mode-run-bar button').allTextContents();
    assert.deepEqual(grabControls.slice(0, 3), ['预约抢课', '开始抢课', '停止']);
    const snipControls = await page.locator('#snipTasksPage .mode-run-bar button').allTextContents();
    assert.deepEqual(snipControls.slice(0, 3), ['预约蹲课', '开始蹲课', '停止']);

    await page.click('[aria-controls="snipTasksPage"]');
    assert.equal(await page.isDisabled('#startSnipButton'), false);
    await page.click('#startSnipButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.runtime.snipRunning === true && window.jnuWorkbench.state.runtime.grabRunning === false);
    assert.equal(await page.locator('#stopSnipButton').isDisabled(), false);

    await page.click('[aria-controls="grabTasksPage"]');
    assert.equal(await page.isDisabled('#startGrabButton'), false);
    assert.equal(await page.locator('#stopGrabButton').isDisabled(), true);
    await page.click('#startGrabButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.runtime.snipRunning && window.jnuWorkbench.state.runtime.grabRunning);
    assert.equal(await page.locator('#startGrabButton').isDisabled(), true);

    await page.click('[aria-controls="snipTasksPage"]');
    await page.click('#stopSnipButton');
    await page.waitForFunction(() => !window.jnuWorkbench.state.runtime.snipRunning && window.jnuWorkbench.state.runtime.grabRunning);
    assert.equal(await page.locator('#stopSnipButton').isDisabled(), true);

    await page.click('[aria-controls="grabTasksPage"]');
    assert.equal(await page.locator('#stopGrabButton').isDisabled(), false);
    await page.click('#stopGrabButton');
    await page.waitForFunction(() => !window.jnuWorkbench.state.runtime.running);
    assert.equal(await page.textContent('#runtimeStatus'), '待命');
    await page.click('#stopButton');
    await page.waitForFunction(() => !window.jnuWorkbench.state.runtime.loginOnly);
    assert.equal(await page.isDisabled('#startButton'), false);

    const beforeSwitch = await page.evaluate(() => {
      const c = window.jnuWorkbench.state.courses[0];
      return { id: c.id, courseNumber: c.courseNumber, teachingClassId: c.teachingClassId, batchCode: c.batchCode };
    });
    const switchButton = page.locator(`[data-action="toggle-mode"][data-id="${beforeSwitch.id}"]`);
    page.removeAllListeners('dialog');
    await page.click('[aria-controls="snipTasksPage"]');
    await switchButton.click();
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    const question = await page.textContent('#kcPcDetail');
    assert.match(question, /北京时间/);
    assert.ok(question.includes(beforeSwitch.teachingClassId));
    await page.click('#kcPopconfirm .kc-pc-cancel');
    await page.waitForSelector('#kcPopconfirm[hidden]', { state: 'attached' });
    assert.equal(service.store.state.courses.find(c => c.id === beforeSwitch.id).mode, 'snip');
    await switchButton.click();
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    const switchRequest = page.waitForRequest(req => req.url().endsWith('/mode') && req.method() === 'PATCH');
    await page.click('#kcPopconfirm .kc-pc-confirm');
    assert.equal((await switchRequest).postDataJSON().mode, 'grab');
    await page.waitForFunction(id => {
      const c = window.jnuWorkbench.state.courses.find(x => x.id === id);
      return c && c.mode === 'grab' && !!c.startAt;
    }, beforeSwitch.id);
    const switched = await page.evaluate(id => {
      const c = window.jnuWorkbench.state.courses.find(x => x.id === id);
      return { mode: c.mode, startAt: c.startAt, courseNumber: c.courseNumber, teachingClassId: c.teachingClassId, batchCode: c.batchCode };
    }, beforeSwitch.id);
    assert.equal(switched.mode, 'grab');
    assert.ok(Number.isFinite(Date.parse(switched.startAt)));
    assert.equal(switched.courseNumber, beforeSwitch.courseNumber);
    assert.equal(switched.teachingClassId, beforeSwitch.teachingClassId);
    assert.equal(switched.batchCode, beforeSwitch.batchCode);
    await page.click('[aria-controls="grabTasksPage"]');
    await page.click(`[data-action="toggle-mode"][data-id="${beforeSwitch.id}"]`);
    await page.waitForFunction(id => {
      const c = window.jnuWorkbench.state.courses.find(x => x.id === id);
      return c && c.mode === 'snip' && !c.startAt;
    }, beforeSwitch.id);

    const firstDir = service.agent.activeProfileDir();
    assert.equal(service.agent.activeProfileInfo().profileId, st.activeProfileId);
    assert.equal(firstDir, path.join(runtimeDir, 'profiles', st.activeProfileId, 'browser-profile'));
    service.agent.log('info', '虚构档案甲的日志');
    await page.click('[aria-controls="snipTasksPage"]');
    await page.fill('#snipTaskSearchInput', 'SIM');
    await page.click('[aria-controls="profilesPage"]');
    await page.click('#newProfileButton');
    await page.fill('#npName', '虚构档案乙');
    await page.fill('#npAccount', '002002');
    await page.getByRole('button', { name: '创建并激活' }).click();
    await page.waitForFunction(() => window.jnuWorkbench.state.profile?.displayName === '虚构档案乙');
    assert.notEqual(service.agent.activeProfileDir(), firstDir);
    assert.equal((await api(base, '/api/state')).logs.length, 0);
    await page.click('[aria-controls="planningPage"]');
    assert.equal(await page.locator('#planningCourses tbody tr').count(), 0);
    assert.ok(await page.isDisabled('#planningMatchButton'));
    await page.click('[aria-controls="snipTasksPage"]');
    assert.equal(await page.locator('#snipTaskSearchInput').inputValue(), '');
    assert.equal(await page.locator('#snipCourseRows tr').count(), 0);
    await page.click('#openCatalogsButton');
    assert.equal(await planned.isVisible(), false, '新档案没有上一份清单');
    await page.click('[aria-controls="snipTasksPage"]');
    await page.click('#snipImportCourseListButton');
    assert.equal(await page.locator('#courseListTextarea').inputValue(), '');
    await page.setInputFiles('#snipCourseListFileInput', {
      name: 'list.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(listPayload)),
    });
    await page.check('#listConfirmCheckbox');
    await page.click(applySelector);
    const common = { courseName: '示例课程', courseNumber: '0005', credit: 2, place: '1-8周 星期二 第1-2节' };
    const rows = [
      { ...common, teachingClassID: '001', testClasses: [{ testTeachingClassId: 'LAB1' }] },
      { ...common, teachingClassId: '002' },
    ];
    await page.setInputFiles('#catalogFile', {
      name: 'classes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ rows, term: '2031-2032-2' })),
    });
    await page.check('input[value="001"]');
    await page.selectOption('.test-select', 'LAB1');
    await page.check('input[value="002"]');
    await page.locator('#candidateMatchArea select').first().selectOption('grab');
    await page.fill('#candidateMatchArea input[type="datetime-local"]', '2032-01-05T09:15');
    await page.getByRole('button', { name: /将所选班级加入任务表/ }).click();
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 1);
    const saved = service.store.state.courses[0];
    assert.equal(saved.teachingClassId, '002');
    assert.equal(saved.courseNumber, '0005');
    assert.equal(saved.term, '2031-2032-2');
    assert.equal(saved.testTeachingClassId, '');
    assert.equal(saved.startAt, '2032-01-05T01:15:00.000Z');
    const { Store } = require('../src/store');
    const reopened = new Store(path.join(runtimeDir, 'state.json'));
    assert.equal(reopened.activeProfileId, service.store.activeProfileId);
    assert.equal(reopened.state.courses[0].id, saved.id);
    await assert.rejects(api(base, '/api/courses/batch-add', 'POST', {
      profileId: reopened.activeProfileId, tasks: [saved, { ...saved, courseNumber: '' }],
    }), /400/);
    assert.equal(service.store.state.courses.length, 1);
    await assert.rejects(api(base, '/api/courses/batch-add', 'POST', {
      profileId: st.activeProfileId, tasks: [saved],
    }), /409/);
    await page.selectOption('#profileSelect', st.activeProfileId);
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 2);
    assert.equal(service.agent.activeProfileDir(), firstDir);

    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await service.shutdown();
  }
});

test('待核验任务在工作台显示核验与清标记入口，点击核验按精确结果转入已完成历史（真实 CourseAgent.verifyTaskNow + HTTP/SSE）', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  await api(base, '/api/profiles', 'POST', { displayName: '核验测试人', accountId: '009902' });
  const originalStudentCode = service.agent.getSessionStudentCode;
  service.agent.getSessionStudentCode = async () => '009902';
  service.agent.store.state.courses = [];
  service.agent.store.state.completed = [];
  service.agent.store.save();

  const task = {
    id: 'pending-ui-1', courseNumber: 'PEND01', teachingClassId: 'TC-PEND-1', testTeachingClassId: '',
    mode: 'grab', startAt: new Date(Date.now() - 60_000).toISOString(), status: 'pending-verification',
    createdAt: new Date().toISOString(), nextCheckAt: Date.now() + 60_000,
    pendingVerification: { reason: '超时未确认', updatedAt: new Date().toISOString(), teachingClassId: 'TC-PEND-1', testTeachingClassId: '' },
    attempts: 1, lastResult: { message: '待核验：未查到精确选课结果' },
  };
  service.agent.store.state.courses.push(task);
  service.agent.store.save();
  let submits = 0;
  const origAttempt = service.agent.attemptPreheatedEnrollment;
  service.agent.attemptPreheatedEnrollment = async () => { submits += 1; return { success: true }; };
  service.agent.courseResultProvider = async () => ({ ok: true, rows: [] });

  const browser = await launchBrowser(t);
  if (!browser) { await service.shutdown(); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(15000);
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForSelector('[data-action="verify"][data-id="pending-ui-1"]');
    assert.equal(await page.evaluate(() => window.jnuWorkbench.state.pendingVerifications.length), 1);

    // 第一次核验未查到 -> 保持待核验且未调用 submit
    await page.click('[data-action="verify"][data-id="pending-ui-1"]');
    await page.waitForTimeout(300);
    assert.equal(submits, 0);
    assert.equal(await page.evaluate(() => window.jnuWorkbench.state.pendingVerifications.length), 1);

    // 学校结果后出现精确匹配 -> 点击核验 -> 自动移入已完成历史
    service.agent.courseResultProvider = async () => ({
      ok: true, rows: [{ teachingClassId: 'TC-PEND-1', testTeachingClassId: '', batchCode: '' }],
    });
    await page.click('[data-action="verify"][data-id="pending-ui-1"]');
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 0 && window.jnuWorkbench.state.completed.length === 1);
    assert.equal(submits, 0, '整个待核验处理过程选课提交次数必须为 0');
    assert.match(await page.textContent('#grabCompletedRows'), /PEND01/);

    await page.close();
  } finally {
    await browser.close().catch(() => {});
    service.agent.attemptPreheatedEnrollment = origAttempt;
    service.agent.getSessionStudentCode = originalStudentCode;
    service.agent.courseResultProvider = null;
    await service.shutdown();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('首选备选内联展开折叠：默认展开、单组与全部切换、键盘、隐藏选择、搜索/倒计时/SSE/切档兼容且无「另需」', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  t.after(async () => {
    await service.shutdown();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${service.port}`;
  await api(base, '/api/profiles', 'POST', { displayName: '备选折叠测试', accountId: '009910', activate: true });
  const profileId = service.agent.store.activeProfileId;
  assert.ok(profileId);
  const term = '2026-2027学年 第1学期';
  const startAt = new Date(Date.now() + 3600_000).toISOString();
  const mk = (courseNumber, teachingClassId, mode = 'grab') => api(base, '/api/courses', 'POST', {
    courseNumber, teachingClassId, mode, term, startAt, dryRun: true,
  }).then(s => s.courses.find(c => c.teachingClassId === teachingClassId));
  const p1 = await mk('FBA001', 'T101');
  const f1a = await mk('FBA002', 'T102');
  const f1b = await mk('FBA003', 'T103');
  const p2 = await mk('FBA004', 'T104');
  const f2a = await mk('FBA005', 'T105');
  const u1 = await mk('U1001', 'U1', 'grab');
  await api(base, `/api/courses/${p1.id}`, 'PATCH', { profileId, fallbackIds: [f1a.id, f1b.id] });
  await api(base, `/api/courses/${p2.id}`, 'PATCH', { profileId, fallbackIds: [f2a.id] });

  const browser = await launchBrowser(t);
  if (!browser) return;
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(15000);
    page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`); });
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.courses.length === 6);

    const rowCount = () => page.locator('#grabCourseRows tr').count();
    const toggle = id => page.locator(`[data-action="toggle-fallbacks"][data-id="${id}"]`);
    const rowIds = () => page.locator('#grabCourseRows tr[data-row-id]').evaluateAll(rows => rows.map(r => r.getAttribute('data-row-id')));

    // 1) 默认展开，首选显示备选数量箭头，备选显示缩进连线与顺位，无「另需」，保留「备选」设置入口
    assert.equal(await rowCount(), 6);
    assert.equal(await toggle(p1.id).getAttribute('aria-expanded'), 'true');
    assert.match(await toggle(p1.id).textContent(), /备选\s*2/);
    assert.match(await toggle(p2.id).textContent(), /备选\s*1/);
    assert.match(await page.locator(`#grabCourseRows tr[data-row-id="${f1b.id}"]`).textContent(), /└─\s*顺位\s*2/);
    assert.equal(await page.locator(`#grabCourseRows tr[data-fallback-for="${p1.id}"]`).count(), 2);
    assert.doesNotMatch(await page.textContent('#grabCourseRows'), /另需/);
    assert.equal(await page.locator(`[data-action="fallback"][data-id="${p1.id}"]`).isEnabled(), true);

    // 2) 单组展开/收起 + 键盘 Enter/Space 操作与焦点保持
    await toggle(p1.id).click();
    assert.equal(await toggle(p1.id).getAttribute('aria-expanded'), 'false');
    assert.deepEqual(await rowIds(), [p1.id, p2.id, f2a.id, u1.id]);
    await toggle(p1.id).focus();
    await page.keyboard.press('Enter');
    assert.equal(await toggle(p1.id).getAttribute('aria-expanded'), 'true');
    assert.equal(await rowCount(), 6);
    assert.equal(await page.evaluate(id => document.activeElement?.getAttribute('data-id') === id, p1.id), true, '键盘切换后焦点留在该组按钮');
    await page.keyboard.press('Space');
    assert.equal(await toggle(p1.id).getAttribute('aria-expanded'), 'false');
    await page.keyboard.press('Enter');
    assert.equal(await rowCount(), 6);

    // 3) 隐藏备选的选择行为：折叠时清除组内备选勾选，全选只选可见行
    await page.check(`[data-select-id="${f1a.id}"]`);
    await page.check(`[data-select-id="${p1.id}"]`);
    assert.equal(await page.textContent('#grabSelectedCountLabel'), '2');
    await toggle(p1.id).click();
    assert.equal(await page.textContent('#grabSelectedCountLabel'), '1', '折叠后隐藏的备选不再计入已选');
    await page.check('#grabSelectAllCheckbox');
    const selectedSet = await page.evaluate(() => Array.from(window.jnuWorkbench.selectedIdsByMode.grab));
    assert.ok(selectedSet.includes(p1.id) && selectedSet.includes(u1.id));
    assert.ok(!selectedSet.includes(f1a.id) && !selectedSet.includes(f1b.id), '全选不包含折叠隐藏的备选');
    assert.equal(await page.isChecked('#grabSelectAllCheckbox'), true);
    await page.uncheck('#grabSelectAllCheckbox');

    // 4) 全部折叠 / 全部展开按钮
    await page.click('#grabCollapseAllFallbacksButton');
    assert.deepEqual(await rowIds(), [p1.id, p2.id, u1.id]);
    assert.equal(await toggle(p2.id).getAttribute('aria-expanded'), 'false');
    await page.click('#grabExpandAllFallbacksButton');
    assert.equal(await rowCount(), 6);
    assert.equal(await toggle(p1.id).getAttribute('aria-expanded'), 'true');
    assert.equal(await toggle(p2.id).getAttribute('aria-expanded'), 'true');

    // 5) 搜索命中已折叠组内的备选时仍显示，清除搜索后恢复折叠
    await toggle(p1.id).click();
    await page.fill('#grabTaskSearchInput', 'FBA003');
    assert.deepEqual(await rowIds(), [f1b.id]);
    assert.equal(await toggle(p1.id).count(), 0);
    await page.check(`[data-select-id="${f1b.id}"]`);
    await page.fill('#grabTaskSearchInput', '');
    assert.equal(await page.textContent('#grabSelectedCountLabel'), '0');
    assert.deepEqual(await rowIds(), [p1.id, p2.id, f2a.id, u1.id]);
    await page.fill('#grabTaskSearchInput', 'FBA00');
    assert.deepEqual(await rowIds(), [p1.id, p2.id, f2a.id]);
    assert.equal(await toggle(p1.id).getAttribute('aria-expanded'), 'false');
    await toggle(p1.id).click();
    assert.equal(await toggle(p1.id).getAttribute('aria-expanded'), 'true');
    assert.deepEqual(await rowIds(), [p1.id, f1a.id, f1b.id, p2.id, f2a.id]);
    await page.fill('#grabTaskSearchInput', '');
    await page.click('#grabExpandAllFallbacksButton');

    // 6) 倒计时刷新按 data-row-id 定位，折叠/展开后均不串行
    await page.evaluate(({ fid, future }) => {
      window.jnuWorkbench.state.courses.find(c => c.id === fid).nextCheckAt = future;
      window.jnuWorkbench.renderTaskTable();
    }, { fid: f2a.id, future: Date.now() + 600_000 });
    await toggle(p2.id).click();
    await page.evaluate(() => window.jnuWorkbench.refreshCountdowns());
    assert.equal(await page.locator(`tr[data-row-id="${f2a.id}"] .countdown-cell`).count(), 0);
    await toggle(p2.id).click();
    await page.evaluate(() => window.jnuWorkbench.refreshCountdowns());
    assert.match(await page.locator(`tr[data-row-id="${f2a.id}"] .countdown-cell`).textContent(), /^10m0s$|^9m59s$/);

    // 7) SSE 刷新（后端 PATCH 广播 state）保留该组折叠状态
    await page.click('#grabCollapseAllFallbacksButton');
    await api(base, `/api/courses/${p1.id}`, 'PATCH', { paused: true });
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.find(c => c.teachingClassId === 'T101')?.status === 'paused');
    assert.equal(await rowCount(), 3);
    assert.equal(await toggle(p1.id).getAttribute('aria-expanded'), 'false');
    await page.click('#grabExpandAllFallbacksButton');

    // 8) 切档重置折叠集合并禁用无分组时的全部按钮
    await page.click('#grabCollapseAllFallbacksButton');
    assert.equal(await page.evaluate(() => window.jnuWorkbench.collapsedFallbackIds.size), 2);
    await api(base, '/api/profiles', 'POST', { displayName: '空档案', accountId: '009911', activate: true });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.courses.length === 0);
    assert.equal(await page.evaluate(() => window.jnuWorkbench.collapsedFallbackIds.size), 0);
    assert.equal(await page.locator('#grabCollapseAllFallbacksButton').isDisabled(), true);
    assert.equal(await page.locator('#grabExpandAllFallbacksButton').isDisabled(), true);

    assert.deepEqual(errors, [], '不得有浏览器脚本或 CSP 报错');
    await page.close();
  } finally {
    await browser.close().catch(() => {});
  }
});

test('整组删除：全选含首选与 3 个备选可批量删除，部分组原子拦截，折叠时仅选可见项不暗删备选', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  t.after(async () => {
    await service.shutdown();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${service.port}`;
  await api(base, '/api/profiles', 'POST', { displayName: '整组删除测试', accountId: '009920', activate: true });
  const profileId = service.agent.store.activeProfileId;
  const term = '2026-2027学年 第1学期';
  const startAt = new Date(Date.now() + 3600_000).toISOString();
  const mk = (courseNumber, teachingClassId, mode = 'grab') => api(base, '/api/courses', 'POST', {
    courseNumber, teachingClassId, mode, term, startAt, dryRun: true,
  }).then(s => s.courses.find(c => c.teachingClassId === teachingClassId));
  const p1 = await mk('GRP001', 'G101');
  const f1 = await mk('GRP002', 'G102');
  const f2 = await mk('GRP003', 'G103');
  const f3 = await mk('GRP004', 'G104');
  const plain = await mk('PLN001', 'P101', 'grab');
  const p2 = await mk('GRP005', 'G105');
  const f4 = await mk('GRP006', 'G106');
  const plain2 = await mk('PLN002', 'P102', 'grab');
  await api(base, `/api/courses/${p1.id}`, 'PATCH', { profileId, fallbackIds: [f1.id, f2.id, f3.id] });
  await api(base, `/api/courses/${p2.id}`, 'PATCH', { profileId, fallbackIds: [f4.id] });

  const browser = await launchBrowser(t);
  if (!browser) return;
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(15000);
    page.on('dialog', d => d.accept());
    page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`); });
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.courses.length === 8);

    const count = () => page.evaluate(() => window.jnuWorkbench.state.courses.length);
    const ids = () => page.evaluate(() => window.jnuWorkbench.state.courses.map(c => c.id).sort());
    const toggle = id => page.locator(`[data-action="toggle-fallbacks"][data-id="${id}"]`);
    const confirmBatchDelete = async () => {
      await page.click('#grabBatchDeleteButton');
      await page.waitForSelector('#kcPopconfirm:not([hidden])');
      await page.click('#kcPopconfirm .kc-pc-confirm');
    };
    const deleteAndWaitError = async () => {
      await page.evaluate(() => { document.getElementById('toast').textContent = ''; });
      await confirmBatchDelete();
      await page.waitForFunction(() => document.getElementById('toast').textContent.includes('请展开并勾选'));
      return page.textContent('#toast');
    };

    // 1) 部分组：只勾首选，删除被原子拦截，8 条全部保留
    await page.check(`[data-select-id="${p1.id}"]`);
    assert.match(await deleteAndWaitError(), /请展开并勾选/);
    assert.equal(await count(), 8, '仅选首选时不得删除任何任务');
    await page.uncheck(`[data-select-id="${p1.id}"]`);

    // 2) 折叠后全选：只勾可见行；删除折叠隐藏的备选需明确确认，取消确认则一个也不删
    await toggle(p1.id).click();
    await page.check('#grabSelectAllCheckbox');
    const visibleSelection = await page.evaluate(() => Array.from(window.jnuWorkbench.selectedIdsByMode.grab).sort());
    assert.deepEqual(visibleSelection, [p1.id, p2.id, f4.id, plain.id, plain2.id].sort(), '全选只覆盖可见行');
    await page.evaluate(() => {
      window.__nativeConfirmCalls = 0;
      const orig = window.confirm;
      window.confirm = (...args) => { window.__nativeConfirmCalls++; return orig.apply(window, args); };
    });
    await page.click('#grabBatchDeleteButton');
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    assert.match(await page.textContent('#kcPcDetail'), /3\s*个[^。]*备选/, '气泡确认明确写出将带上的 3 个备选');
    await page.click('#kcPopconfirm .kc-pc-cancel');
    await page.waitForSelector('#kcPopconfirm[hidden]', { state: 'attached' });
    assert.equal(await count(), 8, '取消确认时折叠隐藏的备选不得被删');
    assert.equal(await page.evaluate(() => window.__nativeConfirmCalls), 0, '不得调用原生 window.confirm');
    await toggle(p1.id).click();
    assert.equal(await page.locator(`#grabCourseRows tr[data-fallback-for="${p1.id}"]`).count(), 3, '取消确认后隐藏备选仍保留');
    // 表头全选框此时可能处于半选，逐个取消勾选更可靠
    for (const id of [p1.id, p2.id, f4.id, plain.id, plain2.id]) await page.uncheck(`[data-select-id="${id}"]`);
    assert.equal(await page.textContent('#grabSelectedCountLabel'), '0');

    // 3) 整组 + 普通任务一起勾选：批量删除成功，其它组不受影响
    for (const id of [p1.id, f1.id, f2.id, f3.id, plain.id]) await page.check(`[data-select-id="${id}"]`);
    assert.equal(await page.textContent('#grabSelectedCountLabel'), '5');
    await confirmBatchDelete();
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 3);
    assert.deepEqual(await ids(), [p2.id, f4.id, plain2.id].sort(), '整组与普通任务一起删除');

    // 4) 全选剩余单备选组和普通任务，整组删除
    await page.check('#grabSelectAllCheckbox');
    await confirmBatchDelete();
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 0);
    // 前两步的拦截是预期内的 409，浏览器会记一条资源加载消息，这里只放行它
    const unexpected = errors.filter(line => !/Failed to load resource.*409/.test(line));
    assert.deepEqual(unexpected, [], '不得有预期外的浏览器脚本或 CSP 报错');
    await page.close();
  } finally {
    await browser.close().catch(() => {});
  }
});

test('P7 折叠组删除确认：确认连带隐藏备选、取消不删、待核验与筛选部分分组仍拦截', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const profile = await api(base, '/api/profiles', 'POST', { displayName: 'P7虚构档案', accountId: '009930', activate: true });
  const profileId = profile.profile?.profileId || profile.activeProfileId;
  service.agent.store.state.courses = [];
  service.agent.store.save();
  const term = '2026-2027-1';
  const startAt = new Date(Date.now() + 3600_000).toISOString();
  const mk = (courseNumber, teachingClassId, name, mode = 'grab') => api(base, '/api/courses', 'POST', {
    courseNumber, courseName: name, teachingClassId, mode, term, startAt, dryRun: true,
  }).then(s => s.courses.find(c => c.teachingClassId === teachingClassId));
  const pA = await mk('PA001', 'PA101', '甲组首选虚构');
  const fa1 = await mk('PA002', 'PA102', '甲组备选一虚构');
  const fa2 = await mk('PA003', 'PA103', '甲组备选二虚构');
  const pB = await mk('PB001', 'PB101', '乙组首选虚构');
  const fb1 = await mk('PB002', 'PB102', '乙组备选唯一虚构');
  const ind = await mk('IND01', 'IN101', '独立蹲课虚构', 'snip');
  await api(base, `/api/courses/${pA.id}`, 'PATCH', { profileId, fallbackIds: [fa1.id, fa2.id] });
  await api(base, `/api/courses/${pB.id}`, 'PATCH', { profileId, fallbackIds: [fb1.id] });

  const browser = await launchBrowser(t);
  if (!browser) { await service.shutdown(); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(12000);
    page.on('dialog', d => d.accept());
    const count = () => page.evaluate(() => window.jnuWorkbench.state.courses.length);
    const clickDeleteAndRead = async (answer, expectFn) => {
      await page.evaluate(() => { document.getElementById('toast').textContent = ''; });
      await page.click('#grabBatchDeleteButton');
      if (answer) {
        await page.waitForSelector('#kcPopconfirm:not([hidden])');
        await page.click('#kcPopconfirm .kc-pc-confirm');
      }
      await page.waitForFunction(expectFn, null, { timeout: 8000 });
      return page.textContent('#toast');
    };

    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.length === 6);

    // 1) 只勾折叠后的甲首选：确认框列出 2 个隐藏备选；取消后 6 条全留
    await page.click(`[data-action="toggle-fallbacks"][data-id="${pA.id}"]`);
    await page.check(`[data-select-id="${pA.id}"]`);
    await page.evaluate(() => { document.getElementById('toast').textContent = ''; });
    await page.click('#grabBatchDeleteButton');
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    const confirmMsg = await page.textContent('#kcPcDetail');
    await page.click('#kcPopconfirm .kc-pc-cancel');
    await page.waitForFunction(() => (document.getElementById('toast').textContent || '').includes('未删除'));
    assert.match(confirmMsg, /2\s*个[^。]*备选/);
    assert.match(confirmMsg, /共删除\s*3\s*个|共\s*3\s*个/);
    assert.equal(await count(), 6, '取消确认零删除');

    // 2) 确认后只把甲组首选+2 隐藏备选整组删除，其余组与独立任务不动
    assert.equal(await clickDeleteAndRead(true, () => window.jnuWorkbench.state.courses.length === 3 && (document.getElementById('toast').textContent || '').includes('已批量删除 3 个本地任务')), '已批量删除 3 个本地任务');
    assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.state.courses.map(c => c.id).sort()), [pB.id, fb1.id, ind.id].sort());

    // 3) 乙组折叠但备选待核验：确认也不能删待核验备选，整组保留
    service.agent.store.state.courses.find(c => c.id === fb1.id).pendingVerification = true;
    service.agent.store.save();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.some(c => c.pendingVerification));
    await page.click(`[data-action="toggle-fallbacks"][data-id="${pB.id}"]`);
    await page.check(`[data-select-id="${pB.id}"]`);
    const pendingToast = await clickDeleteAndRead(false, () => (document.getElementById('toast').textContent || '').includes('核验'));
    assert.match(pendingToast, /核验/);
    assert.equal(await count(), 3, '含待核验备选的折叠组不得删除');

    // 4) 筛选隐藏备选（非折叠）只勾首选：严禁静默扩大删除，仍按部分分组拦截
    service.agent.store.state.courses.find(c => c.id === fb1.id).pendingVerification = false;
    service.agent.store.save();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.length === 3 && !window.jnuWorkbench.state.courses.some(c => c.pendingVerification));
    await page.fill('#grabTaskSearchInput', '乙组首选虚构');
    await page.evaluate(() => window.jnuWorkbench.renderTaskTable());
    await page.check(`[data-select-id="${pB.id}"]`);
    await page.evaluate(() => { document.getElementById('toast').textContent = ''; });
    await page.click('#grabBatchDeleteButton');
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    await page.click('#kcPopconfirm .kc-pc-confirm');
    await page.waitForFunction(() => (document.getElementById('toast').textContent || '').includes('请展开并勾选'));
    assert.equal(await count(), 3, '筛选导致的部分组选择不得自动带上隐藏备选');
    assert.equal(await page.evaluate(fid => window.jnuWorkbench.state.courses.some(c => c.id === fid), fb1.id), true);

    await page.close();
  } finally {
    await browser.close().catch(() => {});
    service.agent.store.state.courses = [];
    service.agent.store.save();
    await service.shutdown().catch(() => {});
  }
});

test('活动与已完成表显示教师/学分/上课时间，新建档案学号必填校验', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  t.after(async () => { await service.shutdown().catch(() => {}); });
  const base = `http://127.0.0.1:${service.port}`;
  const created = await api(base, '/api/profiles', 'POST', { displayName: '显示测试档案', accountId: '0099880011', activate: true });
  const profileId = service.agent.store.activeProfileId || created.profileId;
  const added = await api(base, '/api/courses/batch-add', 'POST', {
    profileId,
    tasks: [{ courseNumber: 'SHOW01', courseName: '虚构教师学分课', teachingClassId: 'SH101', term: '2026-2027学年 第二学期', mode: 'snip', dryRun: true, teacher: '测试教师甲', credit: 2.5, place: '1-8周 星期一 第3节-第4节 测试楼201' }],
  });
  assert.ok(added.courses.length >= 1);
  const st = service.agent.store.state;
  const target = st.courses.find(c => c.teachingClassId === 'SH101');
  assert.ok(target);
  st.completed = [{
    id: 'done-fake-1', courseNumber: 'DONE01', teachingClassId: 'DN101', courseName: '已完成虚构课',
    teacher: '完成教师乙', teachingPlace: '3-6周 周五 第5节-第6节 完成楼302', credit: 3,
    status: 'selected', selectedAt: new Date().toISOString(), result: { courseName: '已完成虚构课' },
  }];
  service.agent.store.save();

  const browser = await launchBrowser(t);
  if (!browser) return;
  let browserOpen = false;
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(10000);
    let dialogs = 0;
    page.on('dialog', d => { dialogs++; d.dismiss(); });
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.some(c => c.teachingClassId === 'SH101'));
    await page.click('[aria-controls="snipTasksPage"]');

    const activeRow = page.locator('#snipCourseRows tr', { has: page.locator('[data-select-id]') }).first();
    assert.equal(await activeRow.locator('td').count(), 15);
    assert.equal(await activeRow.locator('.task-teacher').textContent(), '测试教师甲');
    assert.equal(await activeRow.locator('.task-credit').textContent(), '2.5');
    assert.match(await activeRow.locator('.task-batch').textContent(), /2026-2027-2/);
    assert.equal(await activeRow.locator('td').nth(13).textContent(), 'SHOW01');
    assert.equal(await activeRow.locator('td').nth(14).textContent(), 'SH101');
    assert.match(await activeRow.locator('.task-place').textContent(), /1-8周 星期一 第3节-第4节 测试楼201/);
    // tu2abv（#1261）：顺序列宽加大、左大拖手柄→数字输入→右竖排上下箭头，课程收窄、教师与时间加宽且完整换行显示
    const colLayout = await page.evaluate(() => {
      const table = document.querySelector('#snipTasksPage table[aria-label="活动任务表"]');
      const ths = [...table.querySelectorAll('thead th')].map(th => th.getBoundingClientRect().width);
      const cell = document.querySelector('#snipCourseRows tr .order-cell');
      const handle = cell.querySelector('[data-order-drag]').getBoundingClientRect();
      const input = cell.querySelector('[data-order-input]').getBoundingClientRect();
      const up = cell.querySelector('[data-order-up]').getBoundingClientRect();
      const down = cell.querySelector('[data-order-down]').getBoundingClientRect();
      const tc = document.querySelector('#snipCourseRows tr .task-teacher');
      const pl = document.querySelector('#snipCourseRows tr .task-place');
      const ws = el => { const cs = getComputedStyle(el); return { ws: cs.whiteSpace, te: cs.textOverflow, ov: cs.overflow, fitsW: el.scrollWidth <= el.clientWidth + 2 }; };
      return {
        th2: ths[1], th4: ths[3], th5: ths[4], th6: ths[5],
        handleW: handle.width, handleH: handle.height,
        handleBeforeInput: handle.right <= input.left + 1,
        inputBeforeArrows: input.right <= up.left + 1,
        arrowsVertical: up.bottom <= down.top + 1 && Math.abs(up.left - down.left) < 2,
        teacherStyle: ws(tc), placeStyle: ws(pl),
      };
    });
    assert.ok(colLayout.th2 >= 106, `顺序列加宽至 112px：${JSON.stringify(colLayout)}`);
    assert.ok(colLayout.th4 <= 185 && colLayout.th4 < colLayout.th6, `课程列固定收窄且小于时间列：${JSON.stringify(colLayout)}`);
    assert.ok(colLayout.th5 >= 145 && colLayout.th6 >= 225, `教师与时间（含教室）列加宽：${JSON.stringify(colLayout)}`);
    assert.ok(colLayout.handleW >= 26 && colLayout.handleH >= 30, `拖动手柄加大易点：${colLayout.handleW}x${colLayout.handleH}`);
    assert.equal(colLayout.handleBeforeInput, true, '手柄在数字输入前');
    assert.equal(colLayout.inputBeforeArrows, true, '数字输入在上下箭头前');
    assert.equal(colLayout.arrowsVertical, true, '上下按钮竖排对齐');
    assert.notEqual(colLayout.teacherStyle.ws, 'nowrap');
    assert.notEqual(colLayout.teacherStyle.te, 'ellipsis');
    assert.equal(colLayout.teacherStyle.ov, 'visible');
    assert.equal(colLayout.teacherStyle.fitsW, true);
    assert.equal(colLayout.placeStyle.fitsW, true);
    assert.equal(dialogs, 0, '活动表渲染不得弹拦截弹窗');
    assert.equal((await page.locator('#snipCourseRows').textContent()).includes('已停止自动任务'), false);

    const histRow = page.locator('#snipCompletedRows tr').first();
    const histText = await histRow.textContent();
    assert.match(histText, /已完成虚构课/);
    assert.match(histText, /完成教师乙/);
    assert.equal(await histRow.locator('.task-credit').textContent(), '3');
    assert.match(histText, /3-6周 周五 第5节-第6节 完成楼302/);

    const check = activeRow.locator('[data-select-id]');
    await activeRow.locator('.task-teacher').click();
    assert.ok(await check.isChecked());
    await activeRow.locator('[data-order-input]').click();
    assert.ok(await check.isChecked());
    await activeRow.locator('.task-credit').click();
    assert.equal(await check.isChecked(), false);
    await activeRow.locator('[data-action="delete"]').click();
    await activeRow.waitFor({ state: 'detached' });
    assert.equal(dialogs, 0, '单个活动任务直接删除');
    assert.match(await histRow.textContent(), /已完成虚构课/);

    await page.click('[aria-controls="profilesPage"]');
    await page.click('#newProfileButton');
    await page.waitForSelector('#npAccount');
    assert.match(await page.locator('#modalBody').textContent(), /请填写本人学号，用于核对学校登录学号。学号不符时会弹出确认，可选择取消或关闭核验后继续/);
    const profilesCountBefore = service.agent.store.listProfiles().length;
    await page.getByRole('button', { name: '创建并激活', exact: true }).click();
    await page.waitForFunction(() => (document.getElementById('toast').textContent || '').includes('请填写本人学号'));
    assert.equal(await page.locator('#npAccount').count(), 1, '空学号时弹窗不关闭');

    await page.fill('#npAccount', '12ab34');
    await page.getByRole('button', { name: '创建并激活', exact: true }).click();
    await page.waitForFunction(() => (document.getElementById('toast').textContent || '').includes('1–20 位纯数字'));
    assert.equal(await page.locator('#npAccount').count(), 1, '非纯数字学号时弹窗不关闭');

    await page.fill('#npAccount', '0099887766');
    await page.getByRole('button', { name: '创建并激活', exact: true }).click();
    await page.waitForFunction(() => window.jnuWorkbench.state.profile?.accountId === '0099887766' && document.getElementById('modalBackdrop').classList.contains('hidden'));
    assert.equal(service.agent.store.listProfiles().length, profilesCountBefore + 1);
    await page.close();
  } finally {
    await browser.close().catch(() => {});
    service.agent.store.state.courses = [];
    service.agent.store.state.completed = [];
    service.agent.store.save();
  }
});


test('预约失效 problems 红色徽标与弹窗横幅，重建预约剔除已删任务并恢复有效', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  await api(base, '/api/profiles', 'POST', { displayName: '预约失效测试', accountId: '0099770011', activate: true });
  const profileId = service.agent.store.activeProfileId;
  const startAt = new Date(Date.now() + 2 * 3600_000).toISOString();
  const added = await api(base, '/api/courses/batch-add', 'POST', {
    profileId,
    tasks: ['AP001', 'AP002', 'AP003'].map((cn, i) => ({
      courseNumber: cn, courseName: '预约课' + (i + 1), teachingClassId: 'AP10' + i, mode: 'grab', startAt, dryRun: true, teachingClassType: 'FANKC',
    })),
  });
  const ids = added.courses.map(c => c.id);
  const futureIso = new Date(Date.now() + 3 * 3600_000).toISOString();
  await api(base, '/api/appointment', 'POST', { profileId, scheduledAt: futureIso, confirm: true, taskIds: ids, mode: 'grab' });
  assert.deepEqual((await (await fetch(base + '/api/appointment')).json()).problems, []);

  await api(base, '/api/courses/batch-delete', 'POST', { ids: [ids[2]] });
  const extraAdd = await api(base, '/api/courses/batch-add', 'POST', {
    profileId,
    tasks: [{ courseNumber: 'AP004', courseName: '预约课额外', teachingClassId: 'AP109', mode: 'grab', startAt, dryRun: true, teachingClassType: 'FANKC' }],
  });
  const extraId = extraAdd.courses.find(c => c.teachingClassId === 'AP109').id;
  const apBefore = await (await fetch(base + '/api/appointment')).json();
  assert.equal(apBefore.problems.some(p => p.code === 'missing_tasks'), true);

  const browser = await launchBrowser(t);
  if (!browser) { await service.shutdown(); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(12000);
    page.on('dialog', d => d.accept());
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#appointmentBadge.invalid');
    await page.setViewportSize({ width: 1281, height: 860 });
    const badgeFits = await page.evaluate(() => {
      const chip = document.getElementById('termCreditChip');
      chip.classList.remove('hidden');
      chip.textContent = '学分 24 / 25';
      const badge = document.getElementById('appointmentBadge');
      return badge.getBoundingClientRect().right <= badge.parentElement.getBoundingClientRect().right + 1;
    });
    assert.ok(badgeFits, '学分与预约状态同时显示时，预约失效提示应完整可见');
    await page.click('#appointmentBadge');
    await page.waitForSelector('#apptProblemsBanner');
    const bannerText = await page.textContent('#apptProblemsBanner');
    assert.match(bannerText, /预约已失效/);
    assert.match(bannerText, /已不在任务表/);
    assert.equal(await page.locator('#apptRebuildButton').count(), 1);

    await page.click('#apptRebuildButton');
    await page.waitForSelector('#apptRebuildNotice');
    assert.match(await page.textContent('#apptRebuildNotice'), /原绑定 3 个任务，缺失 1 个/);
    assert.match(await page.textContent('#apptRebuildNotice'), /当前勾选\/绑定 2 个/);
    assert.equal(await page.locator('#apptRebuildTaskList input[type="checkbox"]:checked').count(), 2, '仅预勾仍存在的 2 个原绑定任务');
    assert.equal(await page.locator('#apptSaveButton').isDisabled(), false);
    const futureLocal = new Date(Date.now() + 8 * 3600_000 + 3600_000).toISOString().slice(0, 16);
    await page.fill('#apptTimeInput', futureLocal);
    await page.click('#apptSaveButton');
    await page.waitForFunction(() => document.getElementById('toast')?.textContent.includes('预约已保存'));
    await page.waitForFunction(() => document.getElementById('apptScopeText') && !document.getElementById('apptProblemsBanner'));
    const apAfter = await (await fetch(base + '/api/appointment')).json();
    assert.deepEqual(apAfter.problems, [], '重建后 problems 清空');
    assert.equal(apAfter.appointment.status, 'scheduled');
    assert.deepEqual(apAfter.appointment.taskIds.slice().sort(), ids.slice(0, 2).sort(), '重建只绑定仍存在的 2 个原任务');
    assert.equal(await page.locator('#appointmentBadge.invalid').count(), 0, '徽标恢复非失效状态');
    await page.click('#modalCloseButton');

    // 交集为空：所有原绑定任务被删后，重建不自动全选模式任务，弹窗内由用户重选
    await api(base, '/api/courses/batch-delete', 'POST', { ids: ids.slice(0, 2) });
    await page.waitForSelector('#appointmentBadge.invalid');
    await page.click('#appointmentBadge');
    await page.waitForSelector('#apptRebuildButton');
    await page.click('#apptRebuildButton');
    await page.waitForSelector('#apptRebuildNotice');
    assert.match(await page.textContent('#apptRebuildNotice'), /缺失 2 个/);
    assert.equal(await page.locator('#apptRebuildTaskList input[type="checkbox"]:checked').count(), 0);
    assert.equal(await page.locator('#apptSaveButton').isDisabled(), true, '交集为空时保存按钮禁用而非默认全选');
    await page.check(`[data-appt-rebuild-id="${extraId}"]`);
    await page.waitForFunction(() => !document.getElementById('apptSaveButton').disabled);
    assert.match(await page.textContent('#apptRebuildNotice'), /当前勾选\/绑定 1 个/);
    await page.fill('#apptTimeInput', futureLocal);
    await page.click('#apptSaveButton');
    await page.waitForFunction(() => document.getElementById('toast')?.textContent.includes('预约已保存'));
    const apRebuilt = await (await fetch(base + '/api/appointment')).json();
    assert.deepEqual(apRebuilt.appointment.taskIds, [extraId], '用户重选后只绑定所选任务');
    await page.click('#modalCloseButton');

    // 已触发历史预约：即使有缺失问题也按历史展示，不标红失效
    service.agent.store.state.appointment.status = 'fired';
    service.agent.store.state.appointment.taskIds.push('gone-history-id');
    service.agent.store.save();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('appointmentBadge')?.textContent.includes('已触发'));
    await page.evaluate(() => window.jnuWorkbench.refreshAppointmentProblems());
    await page.waitForTimeout(200);
    assert.match(await page.textContent('#appointmentBadge'), /已触发/);
    assert.equal(await page.locator('#appointmentBadge.invalid').count(), 0, '已触发历史预约不标失效');
    await page.click('#appointmentBadge');
    await page.waitForSelector('#apptTimeInput');
    assert.equal(await page.locator('#apptProblemsBanner').count(), 0, '历史预约弹窗不挂失效重建横幅');
    assert.match(await page.textContent('#modalBody'), /已触发执行/);
    await page.click('#modalCloseButton');
    await page.close();
  } finally {
    await browser.close().catch(() => {});
    service.agent.store.state.courses = [];
    service.agent.store.save();
    await service.shutdown().catch(() => {});
  }
});

test('目录差异提示、活动任务排序（上下移/单条序号/拖拽）与预设排序保存闭环', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  t.after(async () => { await service.shutdown().catch(() => {}); });
  const base = `http://127.0.0.1:${service.port}`;
  await api(base, '/api/profiles', 'POST', { displayName: '目录差异与排序测试', accountId: '0099770022', activate: true });
  const profileId = service.agent.store.activeProfileId;
  const added = await api(base, '/api/courses/batch-add', 'POST', {
    profileId,
    tasks: [
      { courseNumber: 'OLD001', courseName: '旧课名', teachingClassId: 'TC100', mode: 'snip', dryRun: true, batchCode: 'B-CAT1', teachingClassType: 'FANKC', term: '2026-2027-2', credit: 2 },
      { courseNumber: 'C200', courseName: '排序课B', teachingClassId: 'TC200', mode: 'snip', dryRun: true, batchCode: 'B-CAT1', teachingClassType: 'FANKC', term: '2026-2027-2', credit: 2 },
      { courseNumber: 'C300', courseName: '排序课C', teachingClassId: 'TC300', mode: 'snip', dryRun: true, batchCode: 'B-CAT1', teachingClassType: 'FANKC', term: '2026-2027-2', credit: 2 },
    ],
  });
  const [t1, t2] = added.courses.map(c => c.id);
  // 先建任务后落新目录快照：模拟任务保存后学校改了课号/课名的真实时序（避免 batch-add 自动回填）
  const catDir = path.join(service.store.profilesDir, profileId, 'catalogs');
  fs.mkdirSync(catDir, { recursive: true });
  fs.writeFileSync(path.join(catDir, 'snap-fake.json'), JSON.stringify({
    kind: 'course-catalog', batchCode: 'B-CAT1', teachingClassType: 'FANKC', fetchedAt: new Date().toISOString(),
    rows: [
      { courseNumber: 'NEW001', courseName: '目录新课名', teachingClassId: 'TC100', testTeachingClassId: '' },
      { courseNumber: 'C300', courseName: '排序课C', teachingClassId: 'TC300', testTeachingClassId: '' },
    ],
  }), 'utf8');

  const browser = await launchBrowser(t);
  if (!browser) return;
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(12000);
    page.on('dialog', d => d.accept());
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.click('[aria-controls="snipTasksPage"]');
    await page.waitForFunction(() => document.getElementById('snipTaskCatalogAlert') && !document.getElementById('snipTaskCatalogAlert').hidden);
    assert.match(await page.textContent('#snipTaskCatalogAlert'), /1 项课程号\/课名与最新目录不一致/);
    assert.match(await page.textContent('#snipTaskCatalogAlert'), /1 项未在本机目录快照中匹配到/);
    assert.match(await page.textContent('#snipTaskCatalogAlert'), /OLD001→NEW001/);
    const t1Row = page.locator(`#snipCourseRows tr[data-row-id="${t1}"]`);
    const t2Row = page.locator(`#snipCourseRows tr[data-row-id="${t2}"]`);
    assert.equal(await t1Row.locator('.catalog-issue-tag.mismatch').isVisible(), true);
    assert.equal(await t2Row.locator('.catalog-issue-tag.missing').isVisible(), true);
    await page.setViewportSize({ width: 980, height: 680 });
    const visibleRows = await page.locator('#snipTaskTableScroll').evaluate(table => {
      const top = table.querySelector('thead').getBoundingClientRect().bottom;
      const bottom = Math.min(table.getBoundingClientRect().top + table.clientHeight, innerHeight);
      return [...table.querySelectorAll('tbody tr')].filter(row => {
        const rect = row.getBoundingClientRect();
        return rect.top >= top - 1 && rect.bottom <= bottom + 1;
      }).length;
    });
    assert.ok(visibleRows >= 2, '最小窗口出现目录警告时仍需完整显示两行任务，实际 ' + visibleRows);
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.click('#snipRecheckCatalogIssuesButton');
    assert.equal(await page.locator('#snipTaskCatalogAlert:not([hidden])').count(), 1);

    const domCourseNumbers = () => page.evaluate(() => Array.from(document.querySelectorAll('#snipCourseRows tr')).map(tr => tr.querySelector('.task-course-number')?.textContent));

    await page.click(`[data-order-down="${t1}"]`);
    await page.waitForFunction(() => window.jnuWorkbench.visibleCourses().map(c => c.courseNumber).join(',') === 'C200,OLD001,C300');
    const ordersAfterMove = await page.evaluate(() => window.jnuWorkbench.state.courses.map(c => [c.courseNumber, c.order]));
    assert.deepEqual(Object.fromEntries(ordersAfterMove), { OLD001: 2, C200: 1, C300: 3 }, 'reorder 按新顺序写入 order 1..N');
    assert.deepEqual(await domCourseNumbers(), ['C200', 'OLD001', 'C300'], 'DOM 行显示按 order 排序');

    const input1 = page.locator(`[data-order-input="${t1}"]`);
    await input1.fill('30');
    await input1.press('Enter');
    await page.waitForFunction(() => window.jnuWorkbench.visibleCourses().map(c => c.courseNumber).join(',') === 'C200,C300,OLD001');
    assert.equal(service.agent.store.state.courses.find(c => c.id === t1).order, 30);

    await page.evaluate(([dragId, targetRowId]) => {
      const handle = document.querySelector(`[data-order-drag="${dragId}"]`);
      const targetRow = document.querySelector(`tr[data-row-id="${targetRowId}"]`);
      const dt = new DataTransfer();
      handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
      targetRow.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      targetRow.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      handle.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    }, [t1, t2]);
    await page.waitForFunction(() => window.jnuWorkbench.visibleCourses().map(c => c.courseNumber).join(',') === 'OLD001,C200,C300');

    await page.click('#openPresetsNavButton');
    assert.ok(await page.isVisible('#presetsPage'));
    await page.click('#presetNewButton');
    await page.fill('#presetNameInput', '排序持久化预设');
    await page.fill('#presetTermInput', '2026-2027-2');
    await page.fill('#presetBatchInput', 'B-CAT1');
    await page.getByRole('button', { name: '从当前任务导入目标', exact: true }).click();
    await page.waitForSelector('[data-preset-up="1"]');
    await page.click('[data-preset-up="1"]');
    await page.click('#presetSaveButton');
    await page.waitForFunction(() => (document.getElementById('toast')?.textContent || '').includes('预设已新建并保存'));
    const listRes = await api(base, '/api/presets');
    const saved = listRes.items.find(p => p.name === '排序持久化预设');
    assert.ok(saved, '预设已落库');
    assert.deepEqual(saved.targets.map(t => t.courseNumber), ['C200', 'OLD001', 'C300'], '预设第 2 项上移后排在首位');
    assert.deepEqual(saved.targets.map(t => t.order), [1, 2, 3], '预设保存时 order 按新顺序 1..N');
    await page.selectOption('#presetListBox', saved.presetId);
    await page.waitForFunction(expected => {
      const vals = Array.from(document.querySelectorAll('.preset-target-row .cn-id-input')).map(i => i.value);
      return vals.join(',') === expected.join(',');
    }, ['C200', 'OLD001', 'C300']);
    await page.close();
  } finally {
    await browser.close().catch(() => {});
    service.agent.store.state.courses = [];
    service.agent.store.save();
  }
});

test('预设部分加入活动任务仅预检所选行，并保留原预设和已有任务', async t => {
  const browser = await launchBrowser(t);
  if (!browser) return;
  t.after(() => browser.close());
  const service = await startServer(0);
  t.after(() => service.shutdown());
  const base = 'http://127.0.0.1:' + service.port;
  const { activeProfileId: profileId } = await api(base, '/api/profiles', 'POST', {
    displayName: '预设部分加入', accountId: '00997704', activate: true,
  });
  const target = id => ({
    courseNumber: 'C' + id, courseName: '虚构课程' + id, teachingClassId: 'TC' + id,
    teachingClassType: 'FANKC', mode: 'grab', credits: 2, dryRun: true,
  });
  const existing = await api(base, '/api/courses/batch-add', 'POST', {
    profileId, tasks: [{ ...target(0), mode: 'snip' }],
  });
  const { preset } = await api(base, '/api/presets', 'POST', { profileId, preset: {
    kind: 'selection-preset', schemaVersion: 2, term: '2026-2027-2', batchCode: 'B1',
    name: '只加入第二和第四行', startAt: new Date(Date.now() + 3600000).toISOString(),
    targets: [
      { ...target(1), catalogComplete: false }, target(2),
      { ...target(3), fallbackForOrder: 2, canSelect: false },
      { ...target(4), fallbackForOrder: 2 },
    ],
  } });
  const page = await browser.newPage({ viewport: { width: 980, height: 680 } });
  page.setDefaultTimeout(6000);
  await page.goto(base);
  await page.click('#openPresetsNavButton');
  assert.ok(await page.isVisible('#presetsPage'));
  await page.selectOption('#presetListBox', preset.presetId);
  await page.uncheck('#presetSelectAll');
  assert.ok(await page.isDisabled('#presetApplyButton'));
  const choices = page.locator('#presetTargetsBody input[data-preset-select]');
  await choices.nth(3).check();
  assert.deepEqual(await choices.evaluateAll(boxes => boxes.map(box => box.checked)), [false, true, false, true]);
  const added = page.waitForResponse(base + '/api/courses/batch-add');
  await page.click('#presetApplyButton');
  const response = await added;
  assert.equal(response.status(), 200);
  const { courses } = await response.json();
  assert.deepEqual(courses.map(c => c.teachingClassId), ['TC0', 'TC2', 'TC4']);
  assert.equal(courses[0].id, existing.courses[0].id);
  assert.deepEqual(courses[1].fallbackIds, [courses[2].id]);
  assert.equal(courses[2].fallbackFor, courses[1].id);
  assert.deepEqual(courses.slice(1).map(c => c.order), [1, 2]);
  assert.deepEqual((await api(base, '/api/presets')).items, [preset]);
});

test('筛选隐藏部分组时整组排序映射回全量槽位，隐藏组相对位置不动', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  await api(base, '/api/profiles', 'POST', { displayName: '筛选排序测试', accountId: '0099770033', activate: true });
  const profileId = service.agent.store.activeProfileId;
  const startAt = new Date(Date.now() + 3600_000).toISOString();
  const mk = (cn, name, tc) => api(base, '/api/courses/batch-add', 'POST', {
    profileId,
    tasks: [{ courseNumber: cn, courseName: name, teachingClassId: tc, mode: 'grab', startAt, dryRun: true, teachingClassType: 'FANKC', term: '2026-2027-2' }],
  }).then(s => s.courses.find(c => c.teachingClassId === tc));
  const pa = await mk('PA01', '普通课甲', 'PA101');
  const fa = await mk('FA01', '备选甲', 'FA101');
  const pb = await mk('PB01', '特殊课乙', 'PB101');
  const fb = await mk('FB01', '备选乙', 'FB101');
  const pc = await mk('PC01', '普通课丙', 'PC101');
  const fc = await mk('FC01', '备选丙', 'FC101');
  await api(base, `/api/courses/${pa.id}`, 'PATCH', { profileId, fallbackIds: [fa.id] });
  await api(base, `/api/courses/${pb.id}`, 'PATCH', { profileId, fallbackIds: [fb.id] });
  await api(base, `/api/courses/${pc.id}`, 'PATCH', { profileId, fallbackIds: [fc.id] });
  // 初始顺序按 A B C 三组规范化
  await api(base, '/api/courses/reorder', 'POST', { profileId, ids: [pa.id, fa.id, pb.id, fb.id, pc.id, fc.id] });

  const browser = await launchBrowser(t);
  if (!browser) { await service.shutdown(); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(12000);
    page.on('dialog', d => d.accept());
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.length === 6);
    await page.fill('#grabTaskSearchInput', '普通课');
    await page.evaluate(() => window.jnuWorkbench.renderTaskTable());
    const visBefore = await page.evaluate(() => window.jnuWorkbench.visibleCourses().map(c => c.id));
    assert.deepEqual(visBefore, [pa.id, pc.id], '搜索只显示 A、C 两组首选（备选名称不含关键字不显示）');

    await page.click(`[data-order-up="${pc.id}"]`);
    await page.waitForFunction(() => window.jnuWorkbench.visibleCourses().map(c => c.courseName).join(',') === '普通课丙,普通课甲');
    const expectedFullIds = [pc.id, fc.id, pb.id, fb.id, pa.id, fa.id];
    const actualOrders = await page.evaluate(() => {
      return window.jnuWorkbench.state.courses.slice().sort((a, b) => (a.order || 0) - (b.order || 0)).map(c => c.id);
    });
    assert.deepEqual(actualOrders, expectedFullIds, '可见 C 与 A 交换槽位，隐藏 B 组留在中间原位且组内顺序不变');
    await page.close();
  } finally {
    await browser.close().catch(() => {});
    service.agent.store.state.courses = [];
    service.agent.store.save();
    await service.shutdown().catch(() => {});
  }
});

test('编辑档案信息弹窗、SSE 身份提示非阻塞 toast、默认工作区/取消/重载/切档旧响应与 980 宽', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const postApi = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then(r => r.json());
  await postApi('/api/profiles/default/activate', {});
  service.agent.store.state.courses = [];
  service.agent.store.save();

  const browser = await launchBrowser(t);
  if (!browser) { await service.shutdown(); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 980, height: 680 } });
    page.setDefaultTimeout(12000);
    let blockingDialogs = 0;
    page.on('dialog', d => { blockingDialogs++; d.dismiss(); });
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state);
    await page.click('[aria-controls="profilesPage"]');

    // 1) 默认工作区：修改按钮禁用，强制调弹窗也不打开
    await page.waitForFunction(() => document.getElementById('profileLabel')?.textContent.includes('默认工作区'));
    assert.equal(await page.locator('#editAccountButton').isDisabled(), true, '默认工作区修改学号按钮禁用');
    await page.evaluate(() => window.jnuWorkbench.openAccountModal());
    assert.equal(await page.locator('#editAccountId').count(), 0, '默认工作区不弹学号编辑窗');
    assert.match(await page.textContent('#toast'), /默认工作区/);

    // 2) 新建带前导零学号的档案 A
    await page.click('#newProfileButton');
    await page.fill('#npName', '学号甲');
    await page.fill('#npAccount', '00112233');
    await page.getByRole('button', { name: '创建并激活', exact: true }).click();
    await page.waitForFunction(() => window.jnuWorkbench?.state?.profile?.accountId === '00112233' && document.getElementById('modalBackdrop').classList.contains('hidden'));
    const pidA = service.agent.store.activeProfileId;
    assert.equal(await page.locator('#editAccountButton').isDisabled(), false);

    // 3) SSE 身份提示弹非阻塞 toast；普通日志不误弹
    await page.evaluate(() => { const n = document.getElementById('toast'); n.className = 'toast'; n.textContent = ''; });
    service.agent.log('warn', '普通运行警告（无身份标记，不应弹身份提示）', {});
    await page.waitForTimeout(300);
    assert.equal(await page.textContent('#toast'), '', '无 identityWarning 标记的普通日志不触发 toast');
    service.agent.log('warn', '身份核对提示：本机档案学号与当前登录账号不一致，仅提示不拦截发送', { identityWarning: true });
    await page.waitForFunction(() => document.getElementById('toast')?.classList.contains('show') && document.getElementById('toast').textContent.includes('仅提示不拦截发送'));
    assert.equal(await page.locator('#modalBackdrop:not(.hidden)').count(), 0, 'SSE 身份提示不打开模态弹窗');
    assert.equal(blockingDialogs, 0, 'SSE 身份提示不弹原生 confirm/alert');

    // 4) 弹窗取消与非法学号：不落盘
    await page.click('#editAccountButton');
    await page.waitForSelector('#editAccountId');
    assert.equal(await page.inputValue('#editAccountId'), '00112233', '前导零初值保留');
    const fit = await page.evaluate(() => {
      const box = document.querySelector('.modal-box').getBoundingClientRect();
      const save = document.getElementById('saveAccountEditButton').getBoundingClientRect();
      return { bottom: Math.max(box.bottom, save.bottom), right: Math.max(box.right, save.right), w: window.innerWidth, h: window.innerHeight };
    });
    assert.ok(fit.bottom <= fit.h && fit.right <= fit.w, '980×680 下弹窗与保存按钮首屏可见: ' + JSON.stringify(fit));
    await page.fill('#editAccountId', '00999999');
    await page.click('#cancelAccountEditButton');
    await page.waitForSelector('#modalBackdrop.hidden', { state: 'attached' });
    assert.equal(service.agent.store.profile.accountId, '00112233', '取消保存后学号不变');

    await page.click('#editAccountButton');
    await page.fill('#editAccountId', '12ab');
    await page.click('#saveAccountEditButton');
    await page.waitForFunction(() => (document.getElementById('toast').textContent || '').includes('1–20 位纯数字'));
    assert.equal(await page.locator('#editAccountId').count(), 1, '非法学号拦截不关弹窗');
    assert.equal(service.agent.store.profile.accountId, '00112233');

    // 5) 切档旧响应保护：请求在途时切到档案 B，迟到的 A 修改响应不得覆盖 B
    const pb = await postApi('/api/profiles', { displayName: '档案乙B', accountId: '00556677', activate: false });
    const pidB = service.agent.store.listProfiles().find(p => p.displayName === '档案乙B')?.profileId;
    assert.ok(pidB && pidB !== pidA);
    assert.equal(service.agent.store.activeProfileId, pidA, 'activate:false 不切换当前激活档案');
    let releaseGate, markStarted;
    const gate = new Promise(r => { releaseGate = r; });
    const started = new Promise(r => { markStarted = r; });
    await page.route('**/api/profiles/*/info', async route => {
      markStarted();
      await gate;
      await route.continue().catch(() => {});
    });
    await page.evaluate(() => { document.getElementById('toast').textContent = ''; });
    await page.fill('#editAccountId', '00999999');
    await page.click('#saveAccountEditButton');
    await started;
    await postApi(`/api/profiles/${pidB}/activate`);
    await page.waitForFunction(id => window.jnuWorkbench.state?.activeProfileId === id, pidB);
    releaseGate();
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.jnuWorkbench.state.activeProfileId), pidB, '切档后旧响应不得改回档案 A');
    assert.match(await page.textContent('#profileLabel'), /档案乙B/);
    assert.equal((await page.textContent('#toast')).includes('已保存当前档案学号'), false, '切档后不弹旧保存成功提示');
    assert.equal(service.agent.store.listProfiles().find(p => p.profileId === pidA)?.accountId || JSON.parse(fs.readFileSync(path.join(service.store.profilesDir, pidA, 'profile.json'), 'utf8')).accountId, '00112233', 'A 学号未被过期请求改写');
    await page.unroute('**/api/profiles/*/info');

    // 6) 切回 A 正常修改保存并保留前导零，重载后持久化
    await postApi(`/api/profiles/${pidA}/activate`);
    await page.waitForFunction(id => window.jnuWorkbench.state?.activeProfileId === id, pidA);
    await page.click('#editAccountButton');
    await page.fill('#editAccountId', '0077889900');
    await page.click('#saveAccountEditButton');
    await page.waitForFunction(() => window.jnuWorkbench.state?.profile?.accountId === '0077889900' && document.getElementById('modalBackdrop').classList.contains('hidden'));
    assert.doesNotMatch(await page.textContent('#profileLabel'), /0077889900/, '顶栏仍只显示脱敏学号');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.profile?.accountId === '0077889900');
    await page.click('[aria-controls="profilesPage"]');
    await page.click('#editAccountButton');
    assert.equal(await page.inputValue('#editAccountId'), '0077889900', '重载后重开学号编辑框为新学号');
    await page.click('#cancelAccountEditButton');
    assert.equal(blockingDialogs, 0);
    await page.close();
  } finally {
    await browser.close().catch(() => {});
    service.agent.store.state.courses = [];
    service.agent.store.save();
    await service.shutdown().catch(() => {});
  }
});

test('切档后到达的成功响应不覆盖当前档案 B（A 激活时服务端已 200 完成，切档后才交付响应）', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  t.after(async () => { await service.shutdown().catch(() => {}); });
  const base = `http://127.0.0.1:${service.port}`;
  const postApi = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then(r => r.json());
  await postApi('/api/profiles/default/activate', {});
  await postApi('/api/profiles', { displayName: '响应甲A', accountId: '00111111', activate: true });
  const pidA = service.agent.store.activeProfileId;
  await postApi('/api/profiles', { displayName: '响应乙B', accountId: '00222222', activate: false });
  const pidB = service.agent.store.listProfiles().find(p => p.displayName === '响应乙B')?.profileId;
  assert.ok(pidA && pidB && pidA !== pidB);

  const browser = await launchBrowser(t);
  if (!browser) return;
  t.after(async () => { await browser.close().catch(() => {}); });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(15000);
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(id => window.jnuWorkbench?.state?.activeProfileId === id, pidA);
  await page.click('[aria-controls="profilesPage"]');
  await page.click('#editAccountButton');
  await page.waitForSelector('#editAccountId');
  await page.fill('#editAccountId', '00333333');

  await page.evaluate(() => {
    const origFetch = window.fetch.bind(window);
    window.__infoSettled = false;
    window.fetch = (...args) => origFetch(...args).then(res => {
      const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
      if (url.includes('/api/profiles/') && url.endsWith('/info')) {
        const origText = res.text.bind(res);
        res.text = (...args2) => origText(...args2).then(value => {
          setTimeout(() => { window.__infoSettled = true; }, 60);
          return value;
        });
      }
      return res;
    });
  });

  let releaseDelivery;
  let markFetched;
  const deliveryGate = new Promise(r => { releaseDelivery = r; });
  const fetched = new Promise(r => { markFetched = r; });
  await page.route('**/api/profiles/*/info', async route => {
    const response = await route.fetch();
    markFetched(response.status());
    await deliveryGate;
    await route.fulfill({ response }).catch(() => {});
  });

  await page.click('#saveAccountEditButton');
  assert.equal(await fetched, 200, '档案 A 激活时请求已在服务端完成并返回 200 成功响应');
  const accountOnDisk = pid => JSON.parse(fs.readFileSync(path.join(service.store.profilesDir, pid, 'profile.json'), 'utf8')).accountId;
  assert.equal(accountOnDisk(pidA), '00333333', '服务端已在 A 激活时写入新学号');

  await postApi(`/api/profiles/${pidB}/activate`);
  await page.waitForFunction(id => window.jnuWorkbench?.state?.activeProfileId === id && (document.getElementById('profileLabel')?.textContent || '').includes('响应乙B'), pidB);
  releaseDelivery();
  await page.waitForFunction(() => window.__infoSettled === true);

  assert.equal(await page.evaluate(() => window.jnuWorkbench.state.activeProfileId), pidB, '成功响应在切档后交付仍不得改回 A');
  assert.match(await page.textContent('#profileLabel'), /响应乙B/);
  assert.equal((await page.textContent('#toast')).includes('已保存当前档案学号'), false, '切档后不弹旧保存成功提示');
  assert.equal(accountOnDisk(pidA), '00333333');
  assert.equal(accountOnDisk(pidB), '00222222', 'B 学号不受 A 的响应影响');
  await page.unroute('**/api/profiles/*/info');
});

test('档案信息自定义编辑、完整备份与分享副本分离、导入改资料与新 UUID 防跨人覆盖', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const postApi = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then(r => r.json());
  const created = await postApi('/api/profiles', { displayName: '原创档昵称', accountId: '00112233', activate: true });
  assert.ok(created);
  const pidA = service.agent.store.activeProfileId;
  service.agent.store.state.courses = [];
  service.agent.store.save();
  const tmpFiles = [];

  let cur = service.agent.store.profile;
  cur = service.agent.store._writeProfile({
    ...cur,
    courses: [{ name: '分享清单课', credits: 2, category: '公选', group: '', status: '待修' }],
    plans: [{ term: '2026-2027-2', batchCode: 'B1', targets: [{ courseNumber: 'C1', teachingClassId: 'TC-S1' }] }],
    pendingVerifications: [{ term: '2026-2027-2', batchCode: 'B1', teachingClassId: 'TC-P1', testTeachingClassId: '', courseNumber: 'C1', courseName: '待核验课', reason: '待核验', updatedAt: new Date().toISOString(), lastMessage: '' }],
  });
  service.agent.store.profile = cur;

  const browser = await launchBrowser(t);
  if (!browser) { await service.shutdown(); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 980, height: 860 } });
    page.setDefaultTimeout(12000);
    page.on('dialog', d => d.accept());
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(id => window.jnuWorkbench?.state?.activeProfileId === id, pidA);
    await page.click('[aria-controls="profilesPage"]');

    // 1) 编辑档案信息：昵称、学校、学号一起改并持久保留 profileId 与清单/待核验
    await page.click('#editAccountButton');
    await page.fill('#editProfileName', '自定义甲');
    await page.fill('#editProfileSchool', 'JNU');
    await page.fill('#editAccountId', '00445566');
    await page.click('#saveAccountEditButton');
    await page.waitForFunction(() => window.jnuWorkbench?.state?.profile?.accountId === '00445566' && window.jnuWorkbench?.state?.profile?.displayName === '自定义甲');
    let diskA = service.agent.store.getProfile(pidA);
    assert.equal(diskA.school, 'JNU');
    assert.equal(diskA.profileId, pidA);
    assert.equal(diskA.courses.length, 1);
    assert.equal(diskA.pendingVerifications.length, 1);

    // 并发修改昵称/学校旧值保护：弹窗打开后外部改动 school，保存被 409 拒绝且不覆盖
    await page.click('#editAccountButton');
    await page.fill('#editAccountId', '00990000');
    service.agent.store.profile = service.agent.store._writeProfile({ ...service.agent.store.profile, school: 'EXTERNAL' });
    await page.click('#saveAccountEditButton');
    await page.waitForFunction(() => (document.getElementById('toast').textContent || '').includes('档案信息已变化'));
    assert.equal(await page.locator('#editAccountId').count(), 1, '并发冲突时弹窗保持打开');
    assert.equal(service.agent.store.getProfile(pidA).school, 'EXTERNAL', '未覆盖外部已改字段');
    await page.click('#cancelAccountEditButton');
    service.agent.store.profile = service.agent.store._writeProfile({ ...service.agent.store.profile, school: 'JNU' });

    // 2) 完整备份导出保留学号与待核验；分享副本为新 UUID、空学号、中性名、无待核验
    const [dlBackup] = await Promise.all([page.waitForEvent('download'), page.click('#exportProfileButton')]);
    const backupJson = JSON.parse(fs.readFileSync(await dlBackup.path(), 'utf8'));
    assert.equal(dlBackup.suggestedFilename(), pidA + '.json', '完整备份文件名沿用原规则');
    assert.equal(backupJson.accountId, '00445566');
    assert.equal(backupJson.pendingVerifications.length, 1, '完整备份保留待核验记录');

    const [dlShare] = await Promise.all([page.waitForEvent('download'), page.click('#exportShareProfileButton')]);
    const shareJson = JSON.parse(fs.readFileSync(await dlShare.path(), 'utf8'));
    assert.equal(dlShare.suggestedFilename(), '课程档案-分享副本.json');
    assert.match(shareJson.profileId, /^[0-9a-f-]{36}$/i);
    assert.notEqual(shareJson.profileId, pidA, '分享副本使用新 UUID');
    assert.equal(shareJson.accountId, '', '分享副本清空原学号');
    assert.equal(shareJson.displayName, '共享课程档案', '分享副本使用中性名称');
    assert.ok(!('pendingVerifications' in shareJson), '分享副本不含待核验记录');
    assert.equal(shareJson.courses.length, 1);
    assert.equal(shareJson.plans.length, 1);

    // 3) 接收方导入分享副本：填自己的学号与昵称后生成独立档案，不覆盖发送方
    const shareFile = path.join(os.tmpdir(), `kc-share-${Date.now()}.json`);
    tmpFiles.push(shareFile);
    fs.writeFileSync(shareFile, JSON.stringify(shareJson, null, 2), 'utf8');
    const profilesBeforeImport = service.agent.store.listProfiles().length;
    await page.setInputFiles('#profileFileInput', shareFile);
    await page.waitForSelector('#importConfirmOkButton');
    assert.equal(await page.inputValue('#impProfileAccount'), '', '分享副本学号留空待接收方填写');
    assert.equal(await page.locator('#importPreviewErrors').count(), 0, '分享副本可直接通过预览');
    await page.fill('#impProfileName', '接收方乙的名字');
    await page.fill('#impProfileAccount', '00998811');
    await page.evaluate(() => { document.getElementById('toast').textContent = ''; });
    await page.check('#importConfirmCheckbox');
    await page.click('#importConfirmOkButton');
    await page.waitForFunction(() => document.getElementById('toast')?.textContent.includes('档案已导入并切换'));
    const newPid = service.agent.store.activeProfileId;
    assert.notEqual(newPid, pidA, '导入后切换到新档案');
    const imported = service.agent.store.getProfile(newPid);
    assert.equal(imported.accountId, '00998811');
    assert.equal(imported.displayName, '接收方乙的名字');
    assert.ok(!imported.pendingVerifications || imported.pendingVerifications.length === 0);
    assert.equal(service.agent.store.listProfiles().length, profilesBeforeImport + 1);
    const afterA = service.agent.store.getProfile(pidA);
    assert.equal(afterA.accountId, '00445566');
    assert.equal(afterA.displayName, '自定义甲');

    // 4) 同 profileId 但跨人不同学号：预览 409 弹窗引导，自动勾选作为新档案导入且不覆盖原档
    const conflictPayload = { ...shareJson, profileId: pidA, accountId: '00775533', displayName: '他人同名包' };
    const conflictFile = path.join(os.tmpdir(), `kc-conflict-${Date.now()}.json`);
    tmpFiles.push(conflictFile);
    fs.writeFileSync(conflictFile, JSON.stringify(conflictPayload, null, 2), 'utf8');
    await page.setInputFiles('#profileFileInput', conflictFile);
    await page.waitForSelector('#importPreviewErrors');
    assert.equal(await page.locator('#importAsNewProfileCheckbox').isChecked(), true, '预览冲突时自动勾选作为新档案导入');
    assert.ok(!(await page.textContent('#importEffectivePid')).includes(pidA), '新导入使用不同 profileId');
    await page.evaluate(() => { document.getElementById('toast').textContent = ''; });
    await page.check('#importConfirmCheckbox');
    await page.click('#importConfirmOkButton');
    await page.waitForFunction(() => document.getElementById('toast')?.textContent.includes('档案已导入并切换'));
    const pidC = service.agent.store.activeProfileId;
    assert.notEqual(pidC, pidA);
    assert.equal(service.agent.store.getProfile(pidC).accountId, '00775533');
    const stillA = service.agent.store.getProfile(pidA);
    assert.equal(stillA.accountId, '00445566', '原档案学号未被同 ID 跨人包覆盖');
    assert.equal(stillA.displayName, '自定义甲', '原档案名称未被覆盖');

    // 本人备份的预览打开后，另一窗口修改了档案，旧预览不能覆盖新值。
    await page.setInputFiles('#profileFileInput', { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backupJson)) });
    await page.waitForSelector('#importConfirmCheckbox');
    service.store._writeProfile({ ...stillA, displayName: '另一窗口更新' });
    await page.check('#importConfirmCheckbox');
    await page.click('#importConfirmOkButton');
    await page.waitForFunction(() => !document.getElementById('importConfirmOkButton')?.disabled);
    assert.equal(service.store.getProfile(pidA).displayName, '另一窗口更新', '旧预览不得覆盖其他窗口的修改');
    assert.match(await page.textContent('#toast'), /重新预览/);
    await page.close();
  } finally {
    await browser.close().catch(() => {});
    for (const f of tmpFiles) { try { fs.rmSync(f, { force: true }); } catch (_) {} }
    service.agent.store.state.courses = [];
    service.agent.store.save();
    await service.shutdown().catch(() => {});
  }
});


test('目录直投预设：按档案记忆与重载恢复、PUT去重与默认抢课、未选新建需填学期、980双页与学分页缺口', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const origStart = service.agent.start.bind(service.agent);
  const origStop = service.agent.stop.bind(service.agent);
  service.agent.start = async () => {};
  service.agent.stop = async () => {};
  const browser = await launchBrowser(t);
  if (!browser) { await service.shutdown(); return; }
  const errors = [];
  try {
    const { activeProfileId: profileId } = await api(base, '/api/profiles', 'POST', { displayName: '虚构直投记忆档案', accountId: '00996655', activate: true });
    assert.ok(profileId);
    const directFuture = new Date(Date.now() + 3600_000).toISOString();
    const { preset: directPreset } = await api(base, '/api/presets', 'POST', { profileId, preset: {
      kind: 'selection-preset', schemaVersion: 1, term: '2026-2027-2', batchCode: 'B-DIRECT',
      name: '直投记忆预设甲', startAt: directFuture,
      targets: [{ courseNumber: 'SEED01', courseName: '种子虚构课', teachingClassId: 'SEED-TC', mode: 'grab', credits: 2, order: 1, teachingClassType: 'TJKC' }],
    } });

    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('dialog', d => d.accept());
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(id => window.jnuWorkbench?.state?.activeProfileId === id, profileId);
    // 0) 七页侧栏进入 #presetsPage（按 #1241 移除任务栏 #openPresetsButton，入口统一为 #openPresetsNavButton），正常导航切换不依赖弹窗关闭
    assert.equal(await page.locator('#openPresetsButton').count(), 0, '#1241 移除任务栏选课预设按钮');
    await page.click('#openPresetsNavButton');
    assert.ok(await page.isVisible('#presetsPage'), '点击侧栏选课预设后 #presetsPage 可见');
    assert.ok(await page.isHidden('#modalBackdrop'), '打开预设独立页不弹模态窗');
    assert.equal(await page.getAttribute('#workspaceNav [aria-current]', 'aria-controls'), 'presetsPage');
    await page.waitForSelector('#presetsPage .preset-layout');
    await page.click('#workspaceNav button[aria-controls="grabTasksPage"]');
    assert.ok(await page.isVisible('#grabTasksPage'));
    assert.equal(await page.getAttribute('#workspaceNav [aria-current]', 'aria-controls'), 'grabTasksPage');
    await page.click('#openCatalogsButton');
    await page.getByRole('button', { name: /载入虚构目录示例/ }).click();
    await page.waitForSelector('#catalogRowsBody tr [data-cat-row]');

    // 1) 选择预设按档案记忆，重载后恢复上次所选预设
    const memPut = page.waitForResponse(r => r.url().endsWith('/api/presets/selection/current') && r.request().method() === 'PUT');
    await page.selectOption('#catalogPresetSelect', directPreset.presetId);
    await memPut;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(id => window.jnuWorkbench?.state?.activeProfileId === id, profileId);
    await page.click('#openCatalogsButton');
    await page.waitForFunction(id => document.querySelector('#catalogPresetSelect')?.value === id, directPreset.presetId);
    assert.equal(await page.inputValue('#catalogPresetSelect'), directPreset.presetId, '重载后恢复上次选择的预设');

    // 2) 已选直接 PUT 写入：去重、新课程定时抢课、保留实验班；自动 openPair 左目录右预设、原筛选/页数/目录 DOM 保持
    await page.getByRole('button', { name: /载入虚构目录示例/ }).click().catch(() => {});
    await page.fill('#catKeywordInput', 'SIM');
    await page.selectOption('#catalogPager select', '10');
    await page.evaluate(() => { document.getElementById('catalogRowsBody').dataset.kcKeepBody = 'same'; });
    await page.waitForSelector('#catalogRowsBody tr .test-select');
    const labRow = page.locator('#catalogRowsBody tr', { has: page.locator('.test-select') }).first();
    await labRow.locator('.test-select').selectOption('SIM-EX-A2');
    await labRow.locator('input[data-cat-row]').check();
    const putOne = page.waitForResponse(r => r.url().endsWith('/api/presets/' + directPreset.presetId) && r.request().method() === 'PUT');
    await page.click('#addCheckedCatalogRowsButton');
    await putOne;
    const afterFirst = (await api(base, '/api/presets')).items.find(p => p.presetId === directPreset.presetId);
    assert.equal(afterFirst.targets.length, 2, '首次投入增加 1 个目标');
    const added = afterFirst.targets.find(t => t.teachingClassId !== 'SEED-TC');
    assert.equal(added.mode, 'grab');
    assert.equal(added.testTeachingClassId, 'SIM-EX-A2');
    assert.ok(String(added.term || afterFirst.term).includes('2026-2027'));

    // 自动 openPair：左 catalogPage 右 presetsPage，无模态弹窗，原目录节点/筛选/页数保持
    await page.waitForFunction(() => {
      const c = document.getElementById('catalogPage'), p = document.getElementById('presetsPage');
      return c && p && !c.hidden && !p.hidden && c.parentElement.id === 'pane1' && p.parentElement.id === 'pane2' && document.getElementById('modalBackdrop').classList.contains('hidden');
    });
    await page.waitForFunction(() => document.querySelectorAll('#presetsPage #presetTargetsBody tr').length === 2);
    assert.match(await page.innerText('#presetsPage #presetTargetsBody'), new RegExp(added.teachingClassId), '右页预设立即显示本次新增行');
    assert.equal(await page.inputValue('#presetListBox'), directPreset.presetId);
    assert.equal(await page.evaluate(() => document.getElementById('catalogRowsBody')?.dataset.kcKeepBody), 'same', 'openPair 后目录 tbody 原节点保留未重建');
    assert.equal(await page.inputValue('#catKeywordInput'), 'SIM', '投入预设后原搜索筛选保持');
    assert.equal(await page.inputValue('#catalogPager select'), '10', '投入预设后原每页行数保持');
    await page.evaluate(() => { window.__kcPresetLayoutNode = document.querySelector('#presetsPage .preset-layout'); });

    // 再次勾选同一行投入（已在预设中，不新增）；右页预设 DOM 不被重复挂载破坏
    if (!(await labRow.locator('input[data-cat-row]').isChecked())) await labRow.locator('input[data-cat-row]').check();
    await page.evaluate(() => { document.getElementById('toast').textContent = ''; });
    await page.click('#addCheckedCatalogRowsButton');
    await page.locator('#toast', { hasText: /已在预设中，已跳过重复项/ }).waitFor();
    assert.equal(await page.evaluate(() => window.__kcPresetLayoutNode === document.querySelector('#presetsPage .preset-layout')), true, '重复投放完成后右页预设布局节点保持');
    assert.equal((await api(base, '/api/presets')).items.find(p => p.presetId === directPreset.presetId).targets.length, 2, '重复投入去重不新增目标');

    // 3) 下拉首项「新建预设」→ 直接点「加入预设」由后端推断学期并落盘、自动选中新预设 → 下拉新建/已有往返 → 重载恢复
    assert.equal((await page.locator('#catalogPresetSelect option').first().innerText()).trim(), '新建预设');
    await page.selectOption('#catalogPresetSelect', '');
    if ((await page.locator('#catalogRowsBody input[data-cat-row]:checked').count()) === 0) {
      await page.locator('#catalogRowsBody input[data-cat-row]').first().check();
    }
    const beforeItems = (await api(base, '/api/presets')).items;
    const idsBeforeNew = new Set(beforeItems.map(p => p.presetId));
    const createPost = page.waitForResponse(r => r.url().endsWith('/api/presets') && r.request().method() === 'POST');
    await page.click('#addCheckedCatalogRowsButton');
    assert.equal((await createPost).ok(), true, '选「新建预设」直接投递创建，不弹中转对话框');
    await page.locator('#toast', { hasText: /已新建预设/ }).waitFor();
    const itemsAfterNew = (await api(base, '/api/presets')).items;
    assert.equal(itemsAfterNew.length, beforeItems.length + 1);
    const newPreset = itemsAfterNew.find(p => !idsBeforeNew.has(p.presetId));
    assert.ok(newPreset);
    assert.ok(newPreset.term && newPreset.term.startsWith('2026-2027-'), '后端按目标任务推断学期: ' + newPreset.term);
    assert.ok(newPreset.targets.length >= 1);
    assert.ok(await page.isHidden('#modalBackdrop'), '直接新建并落盘无需弹模态窗');
    assert.equal(await page.inputValue('#catalogPresetSelect'), newPreset.presetId, '新建保存后自动选中新预设');
    await page.selectOption('#catalogPresetSelect', directPreset.presetId);
    assert.equal(await page.inputValue('#catalogPresetSelect'), directPreset.presetId, '下拉可切回已有预设');
    await page.selectOption('#catalogPresetSelect', '');
    assert.equal(await page.inputValue('#catalogPresetSelect'), '', '下拉可再切回「新建预设」');
    const selBack = page.waitForResponse(r => r.url().endsWith('/api/presets/selection/current') && r.request().method() === 'PUT' && r.request().postDataJSON()?.presetId === newPreset.presetId);
    await page.selectOption('#catalogPresetSelect', newPreset.presetId);
    await selBack;
    // 编辑/离开改用正常侧栏导航（替代原弹窗关闭按钮）
    await page.click('#workspaceNav button[aria-controls="profilesPage"]');
    assert.equal(await page.getAttribute('#workspaceNav [aria-current]', 'aria-controls'), 'profilesPage');
    assert.ok(await page.isHidden('#modalBackdrop'));

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(id => window.jnuWorkbench?.state?.activeProfileId === id, profileId);
    await page.click('#openCatalogsButton');
    await page.waitForFunction(id => document.querySelector('#catalogPresetSelect')?.value === id, newPreset.presetId);
    // 另验管理预设主入口 #openPresetsNavButton 随时可打开预设独立页（含多个已保存预设项）
    await page.click('#openPresetsNavButton');
    assert.ok(await page.isVisible('#presetsPage'));
    assert.ok((await page.locator('#presetListBox option').count()) >= 2);
    await page.click('#openCatalogsButton');
    await page.waitForSelector('#catalogRowsBody');

    // 4) 980×680 目录与规划页双页：两页标题栏可见、目录标题栏预设控件在视口内、缺口在 #planningPage 下且默认折叠
    await page.setViewportSize({ width: 980, height: 680 });
    await page.click('#splitViewButton');
    await page.waitForFunction(() => {
      const c = document.querySelector('#catalogPage'), cr = document.querySelector('#planningPage');
      return c && cr && !c.hidden && !cr.hidden && c.closest('.workspace-pane') !== cr.closest('.workspace-pane');
    });
    assert.ok(await page.evaluate(() => document.querySelector('#workspacePanes').classList.contains('is-split')));
    const dual = await page.evaluate(() => {
      const catPane = document.querySelector('#catalogPage').closest('.workspace-pane');
      const crPane = document.querySelector('#planningPage').closest('.workspace-pane');
      const overlap = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
      const ids = ['catalogPresetSelect', 'addCheckedCatalogRowsButton', 'catalogMaximize'];
      const rects = ids.map(id => { const el = document.getElementById(id); const b = el.getBoundingClientRect(); return { id, left: b.left, right: b.right, top: b.top, bottom: b.bottom, w: b.width, h: b.height }; });
      let pairOverlap = false;
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) if (overlap(rects[i], rects[j])) pairOverlap = true;
      return {
        catHeadVisible: catPane.querySelector('.pane-head').getBoundingClientRect().height > 0 && catPane.querySelector('.pane-title').getBoundingClientRect().width > 0,
        crHeadVisible: crPane.querySelector('.pane-head').getBoundingClientRect().height > 0 && crPane.querySelector('.pane-title').getBoundingClientRect().width > 0,
        rects, pairOverlap, winW: innerWidth,
        gapsInPlanning: !!document.querySelector('#planningPage #catalogGaps'),
        gapsInCatalog: !!document.querySelector('#catalogPage #catalogGaps'),
        gapsOpen: document.querySelector('#planningPage #catalogGaps')?.open,
      };
    });
    assert.ok(dual.catHeadVisible && dual.crHeadVisible, '双页两栏标题栏均应可见');
    for (const r of dual.rects) assert.ok(r.w > 20 && r.h > 10 && r.left >= 0 && r.right <= dual.winW + 1, JSON.stringify(r));
    assert.equal(dual.pairOverlap, false, '标题栏控件互不重叠');
    assert.equal(dual.gapsInPlanning, true, '缺口应在 #planningPage 下');
    assert.equal(dual.gapsInCatalog, false, '目录页内不应再有缺口面板');
    assert.equal(dual.gapsOpen, false, '缺口默认折叠');
    assert.deepEqual(errors, []);

    await context.close();
  } finally {
    await browser.close().catch(() => {});
    service.agent.start = origStart;
    service.agent.stop = origStop;
    await service.shutdown();
  }
});
