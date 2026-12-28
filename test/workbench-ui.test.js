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
    else { service.agent.runningModes.add('watch'); service.agent.runningModes.add('rush'); }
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
        mode: 'watch',
      });
    }
    service.agent.store.state.completed = [
      { id: 'done-1', courseNumber: 'CN10001', teachingClassId: 'TC-A', mode: 'watch', status: 'selected', selectedAt: new Date().toISOString(), result: { courseName: '已完成课一', teacher: '教师甲', alreadySelected: false } },
      { id: 'done-2', courseNumber: 'CN10002', teachingClassId: 'TC-B', mode: 'rush', status: 'selected', selectedAt: new Date().toISOString(), result: { courseName: '已完成课二', teacher: '教师乙', alreadySelected: true } },
      { id: 'done-3', courseNumber: 'CN10003', teachingClassId: 'TC-C', mode: 'watch', status: 'selected', selectedAt: new Date().toISOString(), result: { courseName: '已完成课三', teacher: '教师丙', alreadySelected: false } },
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

    assert.equal(await page.textContent('#settingsButton'), '时间间隔设置');
    await page.click('#settingsButton');
    assert.equal(await page.textContent('#modalTitle'), '时间间隔设置');
    const gap = page.locator('#rushActionGapMs');
    assert.equal(await gap.inputValue(), '300');
    assert.equal(await gap.getAttribute('min'), '0');
    await gap.fill('0');
    await page.getByRole('button', { name: '保存设置' }).click();
    await gap.waitFor({ state: 'hidden' });
    await page.click('#settingsButton');
    assert.equal(await gap.inputValue(), '0');
    await page.click('#modalCloseButton');

    const layout = await page.evaluate(() => {
      const rect = sel => {
        const r = document.querySelector(sel).getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, height: r.height, width: r.width };
      };
      const scrollBox = document.getElementById('taskTableScroll');
      return {
        innerHeight: window.innerHeight,
        docScrollHeight: document.documentElement.scrollHeight,
        bodyScrollHeight: document.body.scrollHeight,
        hasHero: !!document.querySelector('.hero, .hero-card, .automation-banner, img:not(.brand-mark)'),
        brandMark: rect('.brand-mark'),
        bgColor: getComputedStyle(document.body).backgroundColor,
        startBtn: rect('#startButton'),
        stopBtn: rect('#stopButton'),
        activePanel: rect('.task-panel'),
        historyPanel: rect('.history-panel'),
        profileGroup: rect('.profile-group'),
        listBtn: rect('#importCourseListButton'),
        scrollClient: scrollBox.clientHeight,
        scrollHeight: scrollBox.scrollHeight,
        overflowY: getComputedStyle(scrollBox).overflowY,
        completedRows: document.getElementById('completedRows').children.length,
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
    assert.equal(layout.completedRows, 3, '已完成历史默认在首屏直接展示');
    assert.equal(layout.bgColor, 'rgb(244, 247, 251)', '浅色背景');

    for (const [button, table, other] of [
      ['#toggleTasksButton', '#taskTableScroll', '#historyTableScroll'],
      ['#toggleHistoryButton', '#historyTableScroll', '#taskTableScroll'],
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
    await page.click('#collapseDrawerInnerButton');

    await page.click('#openCatalogsButton');
    await page.getByRole('button', { name: /载入虚构目录示例/ }).click();
    await page.fill('#catKeywordInput', 'SIM-A-101');
    await page.check('#catalogCheckAll');
    await page.fill('#catKeywordInput', '');
    assert.equal(await page.locator('[data-cat-row]:checked').count(), 1);
    await page.click('#addCheckedCatalogRowsButton');
    const [demoTask] = await page.evaluate(() => window.jnuWorkbench.buildBasketTasks('watch', '', ''));
    assert.equal(demoTask.dryRun, true);
    assert.equal(demoTask.submitType, 'TJKC');
    for (const [width, height] of [[1280, 860], [2821, 1486], [980, 680]]) {
      await page.setViewportSize({ width, height });
      const sizes = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        return {
          width: rect('.modal-box').width, tableHeight: rect('.catalog-table-wrap').height,
          bottom: rect('#basketApplyTasksButton').bottom, right: rect('#addCheckedCatalogRowsButton').right,
          basketLeft: rect('#catalogBasketBox').left, tableRight: rect('.catalog-table-wrap').right,
          basketOverflow: document.querySelector('#catalogBasketBox').scrollWidth - rect('#catalogBasketBox').width,
        };
      });
      assert.ok(sizes.width > width * 0.9 && sizes.tableHeight > height * 0.3, JSON.stringify(sizes));
      assert.ok(sizes.bottom < height && sizes.right < width, JSON.stringify(sizes));
      assert.ok(sizes.basketLeft >= sizes.tableRight && sizes.basketOverflow <= 1, JSON.stringify(sizes));
    }
    for (const position of ['上方', '左侧']) {
      await page.getByLabel(position, { exact: true }).check();
      assert.ok(await page.locator('.catalog-table-wrap').evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    await page.selectOption('#catalogRowsBody .test-select', 'SIM-EX-A2');
    await page.check('[data-cat-row*="|SIM-A-201|"]');
    await page.fill('#catKeywordInput', 'SIM-A-101');
    await page.click('#addCheckedCatalogRowsButton');
    const lab = await page.evaluate(() => window.jnuWorkbench.catalogBasket[1]);
    assert.equal(lab.testTeachingClassId, 'SIM-EX-A2');
    assert.equal(lab.hasTest, true);

    await page.setViewportSize({ width: 2821, height: 1486 });
    const basketRows = page.locator('#catalogBasketBox .basket-item');
    await basketRows.last().locator('.drag-handle').dragTo(basketRows.first());
    assert.equal(await page.evaluate(() => window.jnuWorkbench.catalogBasket[0].testTeachingClassId), 'SIM-EX-A2');
    await page.fill('#catKeywordInput', '');
    await page.evaluate(async () => {
      const ui = window.jnuWorkbench;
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
    assert.equal(await visible.count(), 100);
    await page.click('#catalogMaximize');
    assert.equal((await page.locator('.modal-box').boundingBox()).width, 2821);
    const tableWidth = (await page.locator('.catalog-table-wrap').boundingBox()).width;
    await page.click('.catalog-sources > summary');
    assert.ok((await page.locator('.catalog-table-wrap').boundingBox()).width > tableWidth + 200);
    await page.getByLabel('上方', { exact: true }).check();
    const collapsed = await page.locator('.catalog-table-wrap').boundingBox();
    await page.click('.catalog-sources > summary');
    const expanded = await page.locator('.catalog-table-wrap').boundingBox();
    assert.ok(expanded.y > collapsed.y && expanded.width === collapsed.width);
    assert.equal(await basketRows.count(), 2);
    await page.click('.catalog-sources > summary');
    await page.getByLabel('左侧', { exact: true }).check();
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
    await page.click('.catalog-sources > summary');
    for (const [width, height, minRows] of [[2821, 1486, 20], [1280, 860, 6], [980, 680, 3]]) {
      await page.setViewportSize({ width, height });
      await page.getByLabel(width >= 1450 ? '左侧' : '上方', { exact: true }).check();
      const metrics = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const table = rect('.catalog-table-wrap');
        const rows = [...document.querySelectorAll('#catalogRowsBody tr')];
        return {
          visible: rows.filter(row => row.getBoundingClientRect().bottom <= table.bottom).length,
          bottom: rect('#basketApplyTasksButton').bottom,
          overflow: document.getElementById('modalBody').scrollHeight - document.getElementById('modalBody').clientHeight,
        };
      });
      assert.ok(metrics.visible >= minRows, JSON.stringify({ width, metrics }));
      assert.ok(metrics.bottom < height && metrics.overflow <= 1, JSON.stringify({ width, metrics }));
    }
    await page.check('#catalogCheckAll');
    await page.click('#addCheckedCatalogRowsButton');
    assert.equal(await basketRows.count(), 1091);
    const list = page.locator('#catalogBasketBox .basket-rows');
    assert.ok(await list.evaluate(el => el.scrollHeight > el.clientHeight && el.clientHeight > 100));
    await basketRows.nth(10).getByText('上移').click();
    assert.ok(await list.evaluate(el => el.scrollTop > 0));
    assert.match(await page.textContent('#catalogBasketBox .banner-note.bad'), /仅显示前 5 项/);
    assert.equal(await page.evaluate(() => window.jnuWorkbench.buildBasketTasks('watch', '', '')), null);
    await page.click('#modalCloseButton');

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
    for (let i = 0; i < 4; i++) await api(base, '/api/courses', 'POST', { courseNumber: `B1000${i}`, teachingClassId: `BT-${i}`, mode: 'watch' });
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 4);
    await page.check('#selectAllCheckbox');
    assert.equal(await page.textContent('#selectedCountLabel'), '4');
    await page.click('#batchPauseButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.every(c => c.status === 'paused'));
    await page.check('#selectAllCheckbox');
    await page.click('#batchResumeButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.every(c => c.status === 'queued'));

    const boxes = page.locator('#courseRows input[data-select-id]');
    await boxes.nth(1).uncheck();
    await boxes.nth(3).uncheck();
    assert.equal(await page.textContent('#selectedCountLabel'), '2', '取消勾选第 2、4 个后应剩 2 个已选');
    await page.click('#batchDeleteButton');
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
    assert.doesNotMatch(await page.textContent('#profileOverview'), /0099001/);
    await page.click('[aria-controls="tasksPage"]');

    // 3) 导入清单预览 + 身份确认勾选 + 候选选定具体班与实验班
    const listPayload = {
      schemaVersion: 1, kind: 'course-list',
      courses: [
        { name: '示例课程', credits: 2, category: '选修', group: '', status: '待修' },
        { name: '虚拟统计基础', credits: 3, category: '基础', group: '', status: '待修' },
        { name: '满额通识示例', credits: 3, category: '选修', group: '', status: '待修' },
      ],
    };
    await page.click('#importCourseListButton');
    await page.fill('#courseListTextarea', JSON.stringify(listPayload));
    await page.getByRole('button', { name: '预览差异', exact: true }).click();
    await page.waitForSelector('#listConfirmCheckbox');
    const applySelector = '#courseListPreviewBox .btn.primary';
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
    await page.getByRole('button', { name: '把本人选中的教学班加入任务表（仅确认目标）' }).click();
    await page.waitForTimeout(200);
    assert.match(await page.locator('#candidateMatchArea').textContent(), /预检未通过/, '应显示预检拦截原因');
    assert.equal(await page.locator('#courseRows tr').count(), 0, '预检未通过时不得向新档案加入任何目标');
    assert.equal(await page.evaluate(() => window.jnuWorkbench.state.courses.length), 0);

    // 补上具体实验班后再次提交
    const testSelect = page.locator('select.test-select').first();
    await testSelect.selectOption('SIM-EX-B');
    await page.getByRole('button', { name: '把本人选中的教学班加入任务表（仅确认目标）' }).click();
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 2);
    const st = await page.evaluate(() => window.jnuWorkbench.state);
    const added1 = st.courses.find(c => c.teachingClassId === 'SIM-TC-102');
    const added2 = st.courses.find(c => c.teachingClassId === 'SIM-TC-201');
    assert.ok(added1 && added2);
    assert.equal(added2.testTeachingClassId, 'SIM-EX-B');
    assert.ok(st.courses.every(task => task.dryRun === true));
    assert.equal(st.settings.dryRun, true, '新加入目标后仍为默认演练');

    await page.click('#importCourseListButton');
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
    await page.getByRole('button', { name: /仅在快照浏览器临时浏览/ }).click();
    await page.waitForSelector('[data-cat-row*="|101-A|"]');
    assert.equal(await page.locator('[data-cat-row]').count(), 1, '导入快照后继续按清单筛选');

    await page.reload();
    await page.waitForFunction(() => window.jnuWorkbench.state?.profile?.courses.length === 3);
    await page.click('[aria-controls="planningPage"]');
    assert.equal(await page.locator('#planningCourses tbody tr').count(), 3);
    await page.click('#planningMatchButton');
    assert.ok(await page.isChecked('#catPlannedOnly'));
    await page.click('#modalCloseButton');
    await page.click('[aria-controls="tasksPage"]');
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
    await page.click('#modalCloseButton');

    // 登入使用真实本地 HTTP 和调度循环，仅学校交互使用桩。
    assert.equal(await page.textContent('#startButton'), '登入');
    await page.click('#startButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.runtime.login === 'ok');
    assert.equal(await page.textContent('#runtimeStatus'), '待命');
    assert.deepEqual(service.agent.publicState().runtime.runningModes, []);
    assert.equal(service.agent.checkCourse.mock.callCount(), 0);
    assert.equal(await page.isDisabled('#startButton'), true);
    assert.equal(await page.isDisabled('#stopButton'), false);
    assert.equal(await page.isDisabled('#startRushButton'), false);
    assert.equal(await page.isDisabled('#startWatchButton'), false);
    const batches = await api(base, '/api/catalogs/context', 'POST', { profileId: st.activeProfileId });
    assert.equal(batches.context.batches.length, 1);

    // 分模式独立运行/停止按钮与任务行快速切换
    const controls = await page.locator('.mode-run-bar button').allTextContents();
    assert.deepEqual(controls, [
      '预约抢课', '开始抢课', '结束抢课',
      '预约蹲课', '开始蹲课', '结束蹲课',
      '加入预设', '模拟蹲课顺序', '全部折叠备选', '全部展开备选',
    ]);
    await page.click('#startWatchButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.runtime.watchRunning === true && window.jnuWorkbench.state.runtime.rushRunning === false);
    assert.equal(await page.locator('#stopWatchButton').isDisabled(), false);
    assert.equal(await page.locator('#startRushButton').isDisabled(), false);
    assert.equal(await page.locator('#stopRushButton').isDisabled(), true);
    await page.click('#startRushButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.runtime.watchRunning && window.jnuWorkbench.state.runtime.rushRunning);
    await page.click('#stopWatchButton');
    await page.waitForFunction(() => !window.jnuWorkbench.state.runtime.watchRunning && window.jnuWorkbench.state.runtime.rushRunning);
    assert.equal(await page.locator('#stopWatchButton').isDisabled(), true);
    assert.equal(await page.locator('#stopRushButton').isDisabled(), false);
    await page.click('#stopRushButton');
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
    let question;
    page.once('dialog', dialog => { question = dialog.message(); return dialog.dismiss(); });
    await switchButton.click();
    assert.match(question, /北京时间/);
    assert.ok(question.includes(beforeSwitch.teachingClassId));
    assert.equal(service.store.state.courses.find(c => c.id === beforeSwitch.id).mode, 'watch');
    page.on('dialog', dialog => dialog.accept());
    const switchRequest = page.waitForRequest(req => req.url().endsWith('/mode') && req.method() === 'PATCH');
    await switchButton.click();
    assert.equal((await switchRequest).postDataJSON().mode, 'garb');
    await page.waitForFunction(id => {
      const c = window.jnuWorkbench.state.courses.find(x => x.id === id);
      return c && c.mode === 'rush' && !!c.startAt;
    }, beforeSwitch.id);
    const switched = await page.evaluate(id => {
      const c = window.jnuWorkbench.state.courses.find(x => x.id === id);
      return { mode: c.mode, startAt: c.startAt, courseNumber: c.courseNumber, teachingClassId: c.teachingClassId, batchCode: c.batchCode };
    }, beforeSwitch.id);
    assert.equal(switched.mode, 'rush');
    assert.ok(Number.isFinite(Date.parse(switched.startAt)));
    assert.equal(switched.courseNumber, beforeSwitch.courseNumber);
    assert.equal(switched.teachingClassId, beforeSwitch.teachingClassId);
    assert.equal(switched.batchCode, beforeSwitch.batchCode);
    await page.click(`[data-action="toggle-mode"][data-id="${beforeSwitch.id}"]`);
    await page.waitForFunction(id => {
      const c = window.jnuWorkbench.state.courses.find(x => x.id === id);
      return c && c.mode === 'watch' && !c.startAt;
    }, beforeSwitch.id);

    const firstDir = service.agent.activeProfileDir();
    assert.equal(service.agent.activeProfileInfo().profileId, st.activeProfileId);
    assert.equal(firstDir, path.join(runtimeDir, 'profiles', st.activeProfileId, 'browser-profile'));
    service.agent.log('info', '虚构档案甲的日志');
    await page.fill('#taskSearchInput', 'SIM');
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
    await page.click('[aria-controls="tasksPage"]');
    assert.equal(await page.locator('#taskSearchInput').inputValue(), '');
    assert.equal(await page.locator('#courseRows tr').count(), 0);
    await page.click('#openCatalogsButton');
    assert.equal(await planned.isVisible(), false, '新档案没有上一份清单');
    await page.click('#modalCloseButton');
    await page.click('#importCourseListButton');
    assert.equal(await page.locator('#courseListTextarea').inputValue(), '');
    await page.setInputFiles('#courseListFileInput', {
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
    await page.locator('#candidateMatchArea select').first().selectOption('garb');
    await page.fill('#candidateMatchArea input[type="datetime-local"]', '2032-01-05T09:15');
    await page.getByRole('button', { name: /把本人选中的教学班/ }).click();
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
    mode: 'rush', startAt: new Date(Date.now() - 60_000).toISOString(), status: 'pending-verification',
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
    assert.match(await page.textContent('#completedRows'), /PEND01/);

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
  const mk = (courseNumber, teachingClassId, mode = 'rush') => api(base, '/api/courses', 'POST', {
    courseNumber, teachingClassId, mode, term, startAt, dryRun: true,
  }).then(s => s.courses.find(c => c.teachingClassId === teachingClassId));
  const p1 = await mk('FBA001', 'T101');
  const f1a = await mk('FBA002', 'T102');
  const f1b = await mk('FBA003', 'T103');
  const p2 = await mk('FBA004', 'T104');
  const f2a = await mk('FBA005', 'T105');
  const u1 = await mk('U1001', 'U1', 'watch');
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

    const rowCount = () => page.locator('#courseRows tr').count();
    const toggle = id => page.locator(`[data-action="toggle-fallbacks"][data-id="${id}"]`);
    const rowIds = () => page.locator('#courseRows tr[data-row-id]').evaluateAll(rows => rows.map(r => r.getAttribute('data-row-id')));

    // 1) 默认展开，首选显示备选数量箭头，备选显示缩进连线与顺位，无「另需」，保留「备选」设置入口
    assert.equal(await rowCount(), 6);
    assert.equal(await toggle(p1.id).getAttribute('aria-expanded'), 'true');
    assert.match(await toggle(p1.id).textContent(), /备选\s*2/);
    assert.match(await toggle(p2.id).textContent(), /备选\s*1/);
    assert.match(await page.locator(`#courseRows tr[data-row-id="${f1b.id}"]`).textContent(), /└─\s*顺位\s*2/);
    assert.equal(await page.locator(`#courseRows tr[data-fallback-for="${p1.id}"]`).count(), 2);
    assert.doesNotMatch(await page.textContent('#courseRows'), /另需/);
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
    assert.equal(await page.textContent('#selectedCountLabel'), '2');
    await toggle(p1.id).click();
    assert.equal(await page.textContent('#selectedCountLabel'), '1', '折叠后隐藏的备选不再计入已选');
    await page.check('#selectAllCheckbox');
    const selectedSet = await page.evaluate(() => Array.from(window.jnuWorkbench.selectedIds));
    assert.ok(selectedSet.includes(p1.id) && selectedSet.includes(u1.id));
    assert.ok(!selectedSet.includes(f1a.id) && !selectedSet.includes(f1b.id), '全选不包含折叠隐藏的备选');
    assert.equal(await page.isChecked('#selectAllCheckbox'), true);
    await page.uncheck('#selectAllCheckbox');

    // 4) 全部折叠 / 全部展开按钮
    await page.click('#collapseAllFallbacksButton');
    assert.deepEqual(await rowIds(), [p1.id, p2.id, u1.id]);
    assert.equal(await toggle(p2.id).getAttribute('aria-expanded'), 'false');
    await page.click('#expandAllFallbacksButton');
    assert.equal(await rowCount(), 6);
    assert.equal(await toggle(p1.id).getAttribute('aria-expanded'), 'true');
    assert.equal(await toggle(p2.id).getAttribute('aria-expanded'), 'true');

    // 5) 搜索命中已折叠组内的备选时仍显示，清除搜索后恢复折叠
    await toggle(p1.id).click();
    await page.fill('#taskSearchInput', 'FBA003');
    assert.deepEqual(await rowIds(), [f1b.id]);
    assert.equal(await toggle(p1.id).count(), 0);
    await page.check(`[data-select-id="${f1b.id}"]`);
    await page.fill('#taskSearchInput', '');
    assert.equal(await page.textContent('#selectedCountLabel'), '0');
    assert.deepEqual(await rowIds(), [p1.id, p2.id, f2a.id, u1.id]);
    await page.fill('#taskSearchInput', 'FBA00');
    assert.deepEqual(await rowIds(), [p1.id, p2.id, f2a.id]);
    assert.equal(await toggle(p1.id).getAttribute('aria-expanded'), 'false');
    await toggle(p1.id).click();
    assert.equal(await toggle(p1.id).getAttribute('aria-expanded'), 'true');
    assert.deepEqual(await rowIds(), [p1.id, f1a.id, f1b.id, p2.id, f2a.id]);
    await page.fill('#taskSearchInput', '');
    await page.click('#expandAllFallbacksButton');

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
    await page.click('#collapseAllFallbacksButton');
    await api(base, `/api/courses/${p1.id}`, 'PATCH', { paused: true });
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.find(c => c.teachingClassId === 'T101')?.status === 'paused');
    assert.equal(await rowCount(), 3);
    assert.equal(await toggle(p1.id).getAttribute('aria-expanded'), 'false');
    await page.click('#expandAllFallbacksButton');

    // 8) 切档重置折叠集合并禁用无分组时的全部按钮
    await page.click('#collapseAllFallbacksButton');
    assert.equal(await page.evaluate(() => window.jnuWorkbench.collapsedFallbackIds.size), 2);
    await api(base, '/api/profiles', 'POST', { displayName: '空档案', accountId: '009911', activate: true });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.courses.length === 0);
    assert.equal(await page.evaluate(() => window.jnuWorkbench.collapsedFallbackIds.size), 0);
    assert.equal(await page.locator('#collapseAllFallbacksButton').isDisabled(), true);
    assert.equal(await page.locator('#expandAllFallbacksButton').isDisabled(), true);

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
  const mk = (courseNumber, teachingClassId, mode = 'rush') => api(base, '/api/courses', 'POST', {
    courseNumber, teachingClassId, mode, term, startAt, dryRun: true,
  }).then(s => s.courses.find(c => c.teachingClassId === teachingClassId));
  const p1 = await mk('GRP001', 'G101');
  const f1 = await mk('GRP002', 'G102');
  const f2 = await mk('GRP003', 'G103');
  const f3 = await mk('GRP004', 'G104');
  const plain = await mk('PLN001', 'P101', 'watch');
  const p2 = await mk('GRP005', 'G105');
  const f4 = await mk('GRP006', 'G106');
  const plain2 = await mk('PLN002', 'P102', 'watch');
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
    const deleteAndWaitError = async () => {
      await page.evaluate(() => { document.getElementById('toast').textContent = ''; });
      await page.click('#batchDeleteButton');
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
    await page.check('#selectAllCheckbox');
    const visibleSelection = await page.evaluate(() => Array.from(window.jnuWorkbench.selectedIds).sort());
    assert.deepEqual(visibleSelection, [p1.id, p2.id, f4.id, plain.id, plain2.id].sort(), '全选只覆盖可见行');
    await page.evaluate(() => {
      window.__origConfirm = window.confirm;
      window.__lastConfirm = '';
      window.confirm = msg => { window.__lastConfirm = String(msg); return false; };
    });
    await page.click('#batchDeleteButton');
    await page.waitForFunction(() => window.__lastConfirm !== '');
    assert.match(await page.evaluate(() => window.__lastConfirm), /3\s*个[^。]*备选/, '确认框明确写出将带上的 3 个备选');
    assert.equal(await count(), 8, '取消确认时折叠隐藏的备选不得被删');
    await page.evaluate(() => { window.confirm = window.__origConfirm; });
    await toggle(p1.id).click();
    assert.equal(await page.locator(`#courseRows tr[data-fallback-for="${p1.id}"]`).count(), 3, '取消确认后隐藏备选仍保留');
    // 表头全选框此时可能处于半选，逐个取消勾选更可靠
    for (const id of [p1.id, p2.id, f4.id, plain.id, plain2.id]) await page.uncheck(`[data-select-id="${id}"]`);
    assert.equal(await page.textContent('#selectedCountLabel'), '0');

    // 3) 整组 + 普通任务一起勾选：批量删除成功，其它组不受影响
    for (const id of [p1.id, f1.id, f2.id, f3.id, plain.id]) await page.check(`[data-select-id="${id}"]`);
    assert.equal(await page.textContent('#selectedCountLabel'), '5');
    await page.click('#batchDeleteButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 3);
    assert.deepEqual(await ids(), [p2.id, f4.id, plain2.id].sort(), '整组与普通任务一起删除');

    // 4) 全选剩余单备选组和普通任务，整组删除
    await page.check('#selectAllCheckbox');
    await page.click('#batchDeleteButton');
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
  const mk = (courseNumber, teachingClassId, name, mode = 'rush') => api(base, '/api/courses', 'POST', {
    courseNumber, courseName: name, teachingClassId, mode, term, startAt, dryRun: true,
  }).then(s => s.courses.find(c => c.teachingClassId === teachingClassId));
  const pA = await mk('PA001', 'PA101', '甲组首选虚构');
  const fa1 = await mk('PA002', 'PA102', '甲组备选一虚构');
  const fa2 = await mk('PA003', 'PA103', '甲组备选二虚构');
  const pB = await mk('PB001', 'PB101', '乙组首选虚构');
  const fb1 = await mk('PB002', 'PB102', '乙组备选唯一虚构');
  const ind = await mk('IND01', 'IN101', '独立蹲课虚构', 'watch');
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
      await page.evaluate(([ok]) => {
        window.confirm = () => ok;
        document.getElementById('toast').textContent = '';
      }, [answer]);
      await page.click('#batchDeleteButton');
      await page.waitForFunction(expectFn, null, { timeout: 8000 });
      return page.textContent('#toast');
    };

    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.length === 6);

    // 1) 只勾折叠后的甲首选：确认框列出 2 个隐藏备选；取消后 6 条全留
    await page.click(`[data-action="toggle-fallbacks"][data-id="${pA.id}"]`);
    await page.check(`[data-select-id="${pA.id}"]`);
    await page.evaluate(() => {
      window.__msg = '';
      window.confirm = msg => { window.__msg = String(msg); return false; };
      document.getElementById('toast').textContent = '';
    });
    await page.click('#batchDeleteButton');
    await page.waitForFunction(() => (document.getElementById('toast').textContent || '').includes('未删除'));
    assert.match(await page.evaluate(() => window.__msg), /2\s*个[^。]*备选/);
    assert.match(await page.evaluate(() => window.__msg), /共删除\s*3\s*个|共\s*3\s*个/);
    assert.equal(await count(), 6, '取消确认零删除');

    // 2) 确认后只把甲组首选+2 隐藏备选整组删除，其余组与独立任务不动
    assert.equal(await clickDeleteAndRead(true, () => window.jnuWorkbench.state.courses.length === 3), '已批量删除 3 个本地任务');
    assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.state.courses.map(c => c.id).sort()), [pB.id, fb1.id, ind.id].sort());

    // 3) 乙组折叠但备选待核验：确认也不能删待核验备选，整组保留
    service.agent.store.state.courses.find(c => c.id === fb1.id).pendingVerification = true;
    service.agent.store.save();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.some(c => c.pendingVerification));
    await page.click(`[data-action="toggle-fallbacks"][data-id="${pB.id}"]`);
    await page.check(`[data-select-id="${pB.id}"]`);
    const pendingToast = await clickDeleteAndRead(true, () => (document.getElementById('toast').textContent || '').includes('核验'));
    assert.match(pendingToast, /核验/);
    assert.equal(await count(), 3, '含待核验备选的折叠组不得删除');

    // 4) 筛选隐藏备选（非折叠）只勾首选：严禁静默扩大删除，仍按部分分组拦截
    service.agent.store.state.courses.find(c => c.id === fb1.id).pendingVerification = false;
    service.agent.store.save();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.length === 3 && !window.jnuWorkbench.state.courses.some(c => c.pendingVerification));
    await page.fill('#taskSearchInput', '乙组首选虚构');
    await page.evaluate(() => window.jnuWorkbench.renderTaskTable());
    await page.check(`[data-select-id="${pB.id}"]`);
    await page.evaluate(() => { window.confirm = () => true; document.getElementById('toast').textContent = ''; });
    await page.click('#batchDeleteButton');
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
