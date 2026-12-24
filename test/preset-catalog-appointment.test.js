const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');
const { beijingInputToIso, isoToBeijingInput, createWorkbench } = require('../public/app.js');
const Rules = require('../public/lib/course-rules.js');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-t9i-test-'));
process.env.JNU_RUNTIME_DIR = runtimeDir;
const { startServer } = require('../src/server');

function findEdge() {
  return [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean).find(p => fs.existsSync(p)) || null;
}

async function launchEdge(t) {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge'); return null; }
  return chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
}

async function api(base, p, method = 'GET', body, expectOk = true) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : {}; } catch (_) { json = { raw: text }; }
  if (expectOk && !res.ok) throw new Error(`API ${method} ${p} -> ${res.status}: ${text}`);
  return { status: res.status, ok: res.ok, json };
}

function makeCatalog(idSuffix, batchCode, complete = true) {
  const rows = [
    {
      courseNumber: `C${idSuffix}001`, courseName: '目录示例甲', teachingClassId: `TC-${idSuffix}-1`, testTeachingClassId: '',
      batchCode, teachingClassType: 'TJKC', teacherName: '教师甲', credit: 2,
      teachingPlace: `1-16周 星期${({ A: '一', B: '三', C: '五' })[idSuffix] || '四'} 第1节-第2节`, capacity: 50, capacityKnown: true, people: 0, peopleKnown: true,
      selected: false, isConflict: false, canSelect: true, isFull: false, testClasses: [],
    },
    {
      courseNumber: `C${idSuffix}002`, courseName: '目录示例乙', teachingClassId: `TC-${idSuffix}-2`, testTeachingClassId: '',
      batchCode, teachingClassType: 'TJKC', teacherName: '教师乙', credit: 2,
      teachingPlace: '1-16周 星期二 第3节-第4节', capacity: 40, capacityKnown: true, people: 10, peopleKnown: true,
      selected: false, isConflict: false, canSelect: true, isFull: false, testClasses: [],
    },
  ];
  if (!complete) rows.pop(); // 不完整快照只返回 1 行但报告 total=2
  return {
    schemaVersion: 1, kind: 'course-catalog',
    fetchedAt: new Date().toISOString(), term: '2026-2027-2', batchCode,
    batchName: `批次${idSuffix}`, teachingClassType: 'TJKC', typeName: '专业课',
    campus: '2', campusName: '番禺（虚构）', source: 'test',
    complete, truncated: false,
    incompleteReasons: complete ? [] : ['模拟缺页：第 2 页请求失败，不能证明已到末页'],
    total: complete ? 2 : 2, rows,
  };
}

test('旧目录目标缺少课型时，生成任务不会自动指定推荐课 TJKC', () => {
  const ui = createWorkbench({ document: {}, window: {}, Rules });
  const row = makeCatalog('A', 'B-A').rows[0];
  delete row.teachingClassType;
  ui.catalogBasket.push(row);
  const [task] = ui.buildBasketTasks('watch', '', '');
  assert.ok(!task.teachingClassType && !task.queryType && !task.submitType);
});

function stubEngineLifecycle(service) {
  const origStart = service.agent.start.bind(service.agent);
  const origStop = service.agent.stop.bind(service.agent);
  service.agent.start = async () => {
    service.agent.runtime.running = true;
    service.agent.runtime.login = 'ok';
    service.agent.updateRuntime({ running: true, message: '模拟引擎已启动（测试桩，未开浏览器）' });
  };
  service.agent.stop = async () => {
    service.agent.runtime.running = false;
    service.agent.updateRuntime({ running: false, message: '已停止（测试桩）' });
  };
  return () => {
    service.agent.start = origStart;
    service.agent.stop = origStop;
  };
}

test('课程目录：导入防覆盖、跨目录勾选、不完整提示、实验班确认与预设应用、首屏按钮可见', { timeout: 60_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const restore = stubEngineLifecycle(service);
  let profileId = null;
  try {
    const p = await api(base, '/api/profiles', 'POST', { displayName: '目录测试人', accountId: '009001' });
    profileId = p.json.activeProfileId || p.json.profile?.profileId;
    assert.ok(profileId);

    const catA = makeCatalog('A', 'B-A');
    const catB = makeCatalog('B', 'B-B');
    catB.teachingClassType = 'FANKC';
    for (const row of catB.rows) row.teachingClassType = 'FANKC';
    Object.assign(catB.rows[0], { typeCode: '02', credit: 3.5 });
    catB.rows[1].testTeachingClassId = 'LAB-A';
    catB.rows.push({ ...catB.rows[1], testTeachingClassId: 'LAB-B' });
    catB.total = catB.rows.length;
    const catC = makeCatalog('C', 'B-C', false);

    // 未 confirm 不落盘
    const noConfirm = await api(base, '/api/catalogs/import', 'POST', { payload: catA, profileId }, false);
    assert.equal(noConfirm.status, 400);

    const impA1 = (await api(base, '/api/catalogs/import', 'POST', { payload: catA, confirm: true, profileId })).json;
    const impA2 = (await api(base, '/api/catalogs/import', 'POST', { payload: catA, confirm: true, profileId })).json;
    assert.notEqual(impA1.fileName, impA2.fileName, '同秒导入两份快照文件名防覆盖加序号');
    assert.notEqual(impA1.catalogId, impA2.catalogId);
    assert.match(impA1.fileName, /^catalog-\d{8}-\d{6}(-\d+)?\.json$/);

    await api(base, '/api/catalogs/import', 'POST', { payload: catB, confirm: true, profileId });
    await api(base, '/api/catalogs/import', 'POST', { payload: catC, confirm: true, profileId });

    // 错误 profileId 被中间件 409 拒绝（防切档误写）
    const wrongPid = await api(base, '/api/catalogs/import', 'POST', {
      payload: catB, confirm: true, profileId: '00000000-0000-4000-8000-000000000000',
    }, false);
    assert.equal(wrongPid.status, 409);

    // 档案隔离：快照按人分开
    const listA = (await api(base, '/api/catalogs')).json;
    assert.ok(listA.items.length >= 4);

    const browser = await launchEdge(t);
    if (!browser) return;
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      page.on('dialog', d => d.accept());
      const jsErrors = [];
      page.on('pageerror', e => jsErrors.push(e.message));
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state);

      for (const sel of ['#openCatalogsButton', '#openPresetsButton', '#openAppointmentButton', '#appointmentBadge', '#startButton', '#stopButton']) {
        const box = await page.locator(sel).boundingBox();
        assert.ok(box && box.y >= 0 && box.y + box.height <= 860, `${sel} 应在首屏可见`);
      }
      const scrollH = await page.evaluate(() => document.documentElement.scrollHeight);
      assert.ok(scrollH <= 861, `首屏整页不应滚动，实际 scrollHeight=${scrollH}`);

      await page.click('#openCatalogsButton');
      await page.waitForSelector('[data-catalog-source]');
      await page.waitForSelector('#catalogRowsBody input[data-cat-row]');
      // 默认全选快照 -> 跨目录合并 + 不完整快照原因 banner 可见
      const bannerText = await page.textContent('#catalogIncompleteBanner');
      assert.match(bannerText, /不完整/);
      assert.match(bannerText, /第 2 页|模拟缺页/);
      // 0 人数显示为 0 而非人数待核实
      const catTableText = await page.textContent('#catalogRowsBody');
      assert.match(catTableText, /0\/50/);

      const source = page.locator('.catalog-source-item').filter({
        has: page.locator(`[data-catalog-source="${impA1.catalogId}"]`),
      });
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        source.getByRole('button', { name: '导出', exact: true }).click(),
      ]);
      assert.equal(download.suggestedFilename(), impA1.fileName);
      const exported = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
      assert.equal(exported.catalogId, impA1.catalogId);
      assert.equal(exported.rows.length, catA.rows.length);
      await page.locator(`input[data-cat-row*="|${impA1.catalogId}|"]`).first().check();
      await source.getByRole('button', { name: '删除', exact: true }).click();
      await source.waitFor({ state: 'detached' });
      assert.ok(await page.isDisabled('#addCheckedCatalogRowsButton'), '删除快照后清除该快照的勾选');
      const remaining = (await api(base, '/api/catalogs')).json.items.map(item => item.catalogId);
      assert.ok(!remaining.includes(impA1.catalogId) && remaining.includes(impA2.catalogId));

      const labs = page.locator('input[data-cat-row*="|TC-B-2|"]');
      assert.equal(await labs.count(), 2);
      await labs.first().check();
      await page.locator('#catKeywordInput').fill('TC-B-2');
      await page.waitForFunction(() => document.querySelectorAll('[data-cat-row]').length === 2);
      assert.equal(await labs.nth(1).isChecked(), false, '同一教学班不同实验班分别记录勾选状态');
      await labs.first().uncheck();
      await page.locator('#catKeywordInput').fill('');

      // 从两个不同批次快照中各勾选一行（跨目录勾选），含明确 0 人的那行
      await page.locator('input[data-cat-row*="|B-A|"]').first().check();
      await page.locator('input[data-cat-row*="|B-B|"]').first().check();
      await page.click('#addCheckedCatalogRowsButton');
      assert.match(await page.textContent('#catalogBasketBox'), /2 个/);

      // 目标篮加入任务表（带 order）
      await page.fill('#basketTermInput', '2027-2028-1');
      await page.click('#basketApplyTasksButton');
      assert.match(await page.textContent('#toast'), /学期不一致/);
      assert.equal(service.agent.store.state.courses.length, 0);
      await page.fill('#basketTermInput', catA.term);
      await page.click('#basketApplyTasksButton');
      await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 2);
      const st = await page.evaluate(() => window.jnuWorkbench.state.courses.map(c => ({ order: c.order, batchCode: c.batchCode })));
      assert.deepEqual(st.map(x => x.order), [1, 2]);
      assert.equal(st[0].batchCode, 'B-A');
      assert.equal(st[1].batchCode, 'B-B');
      const selected = service.agent.store.state.courses[1];
      assert.equal(selected.submitType, 'FANKC');
      assert.equal(selected.queryType, 'FANKC');
      assert.equal(selected.typeCode, '02');
      assert.equal(selected.credit, 3.5);

      await page.getByRole('button', { name: /载入虚构目录示例/ }).click();
      const labRow = page.locator('#catalogRowsBody tr').filter({ has: page.locator('[data-cat-row*="|SIM-A-201|"]') });
      await labRow.getByRole('checkbox').check();
      await page.click('#addCheckedCatalogRowsButton');
      assert.equal(await page.evaluate(() => window.jnuWorkbench.catalogBasket.length), 0);
      const warning = page.locator('#catalogBasketBox .banner-note.warn');
      assert.ok(await warning.isVisible());
      assert.match(await warning.textContent(), /已跳过未确认项.*SIM-A-201.*未选定具体实验班/);

      function assertLab(target) {
        assert.equal(target.teachingClassId, 'SIM-A-201');
        assert.equal(target.hasTest, true);
        assert.equal(target.testTeachingClassId, 'SIM-EX-A2');
        assert.equal(target.dryRun, true);
      }
      await labRow.locator('.test-select').selectOption('SIM-EX-A2');
      await page.check('[data-cat-row*="|SIM-B-401|"]');
      await labRow.getByRole('checkbox').check();
      await page.click('#addCheckedCatalogRowsButton');
      assertLab(await page.evaluate(() => window.jnuWorkbench.catalogBasket[1]));
      await page.click('#basketToPresetButton');
      await page.click('#presetSaveButton');
      await page.waitForFunction(() => window.jnuWorkbench.activePresetDraft?.presetId);
      const saved = await page.evaluate(() => window.jnuWorkbench.activePresetDraft);
      assertLab(saved.targets[1]);
      const demo = saved.targets.find(t => t.teachingClassId === 'SIM-B-401');
      assert.equal(demo.dryRun, true);
      assert.equal(demo.submitType, 'XGXK');
      await page.click('#presetApplyButton');
      await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 4);
      assertLab(service.agent.store.state.courses[3]);
      const applied = service.agent.store.state.courses[2];
      assert.equal(applied.dryRun, true);
      assert.equal(applied.teachingClassId, 'SIM-B-401');
      assert.equal(applied.presetId, saved.presetId);

      await context.close();
      assert.deepEqual(jsErrors, []);
    } finally {
      await browser.close().catch(() => {});
    }
  } finally {
    restore();
    await service.shutdown();
  }
});

test('选课预设：新建/上下移排序 order 连续/保存/另存/删除/导入预览保演练与待核验/应用到任务表', { timeout: 60_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const restore = stubEngineLifecycle(service);
  try {
    // 确保激活一个个人档案（上个测试创建过，可新建独立的）
    const p = await api(base, '/api/profiles', 'POST', { displayName: '预设测试人', accountId: '008802' });
    const profileId = p.json.profile?.profileId || service.agent.store.activeProfileId;
    assert.equal(service.agent.store.activeProfileId, profileId);
    // 预置一个带待核验记录的任务，验证导入预设不覆盖 pending 与演练设置
    service.agent.store.state.courses = [];
    service.agent.store.state.courses.push({
      id: 'pending-keep-1', courseNumber: 'PK001', teachingClassId: 'TC-PK', mode: 'watch',
      status: 'pending-verification', nextCheckAt: Date.now() + 60000, createdAt: new Date().toISOString(),
      pendingVerification: { reason: '导入预设前已有待核验', updatedAt: new Date().toISOString(), teachingClassId: 'TC-PK' },
    });
    service.agent.store.save();
    assert.equal(service.agent.store.state.settings.dryRun, true);

    const browser = await launchEdge(t);
    if (!browser) return;
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
      page.setDefaultTimeout(12000);
      page.on('dialog', d => d.accept());
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state);

      await page.click('#openPresetsButton');
      await page.click('#presetNewButton');
      await page.fill('#presetNameInput', '预选顺序预设甲');
      await page.fill('#presetTermInput', '2026-2027-2');
      await page.fill('#presetBatchInput', 'B-PRESET');
      const futureLocal = isoToBeijingInput(new Date(Date.now() + 30 * 60_000).toISOString());
      await page.fill('#presetStartInput', futureLocal);

      await page.getByRole('button', { name: '手动加一行' }).click();
      await page.getByRole('button', { name: '手动加一行' }).click();
      const row0 = page.locator('.preset-target-row').nth(0);
      const row1 = page.locator('.preset-target-row').nth(1);
      await row0.locator('.cn-id-input').fill('C90001');
      await row0.locator('.tc-id-input').fill('TC-ORDER-1');
      await row0.getByLabel('课型代码').fill('XGXK');
      await row1.locator('.cn-id-input').fill('C90002');
      await row1.locator('.tc-id-input').fill('TC-ORDER-2');
      await row1.getByLabel('课型代码').fill('FANKC');

      // 下移第 1 行 -> 顺序变为 TC-ORDER-2 在前，order 徽章仍为 1,2
      await page.locator('[data-preset-down="0"]').click();
      const badges = await page.locator('#presetTargetsBody .order-badge').allTextContents();
      assert.deepEqual(badges, ['1', '2']);
      assert.equal(await page.locator('.preset-target-row').nth(0).locator('.tc-id-input').inputValue(), 'TC-ORDER-2');

      await page.click('#presetSaveButton');
      await page.waitForFunction(async () => {
        const r = await fetch('/api/presets').then(x => x.json());
        return Array.isArray(r.items) && r.items.length === 1 && window.jnuWorkbench.activePresetDraft?.presetId;
      });

      // 另存为 -> 2 个预设
      await page.locator('#presetEditorBox').getByRole('button', { name: '另存为', exact: true }).click();
      await page.waitForFunction(async () => {
        const r = await fetch('/api/presets').then(x => x.json());
        return r.items.length === 2;
      });

      // 导出当前草稿（本地 JSON 下载）验证有下载事件
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 10000 }),
        page.locator('#presetEditorBox').getByRole('button', { name: '导出', exact: true }).click(),
      ]);
      assert.ok((await download.suggestedFilename()).endsWith('.json'));

      // 导入预设预览 + 确认：导入同名预设文件并验证 dryRun 与 pending 保持
      const importPayload = {
        schemaVersion: 1, kind: 'selection-preset',
        name: '导入的预设丙', term: '2026-2027-2', batchCode: 'B-IMP', startAt: null,
        targets: [
          { order: 1, mode: 'watch', courseNumber: 'C77001', courseName: '导入课一', credits: 2, teachingClassId: 'TC-IMP-1', testTeachingClassId: '', teachingClassType: 'TJKC' },
        ],
      };
      await page.setInputFiles('.preset-sidebar input[type="file"]', {
        name: 'preset-in.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(importPayload)),
      });
      await page.waitForSelector('#presetImportConfirmCheckbox');
      assert.equal(await page.locator('#presetImportConfirmButton').isDisabled(), true);
      await page.check('#presetImportConfirmCheckbox');
      await page.click('#presetImportConfirmButton');
      await page.waitForFunction(async () => {
        const r = await fetch('/api/presets').then(x => x.json());
        return r.items.some(p => p.name === '导入的预设丙');
      });
      const afterImportState = await page.evaluate(() => window.jnuWorkbench.state);
      assert.equal(afterImportState.settings.dryRun, true, '导入预设不得关闭默认演练');
      const keepTask = afterImportState.courses.find(c => c.id === 'pending-keep-1');
      assert.ok(keepTask && keepTask.pendingVerification, '导入预设不得覆盖已有待核验记录');

      // 选中刚导入的预设并应用（导入预设 mode=watch 无需时间；切回带 rush 的预设应用测 order）
      const listRes = (await api(base, '/api/presets')).json;
      const rushPreset = listRes.items.find(x => x.name === '预选顺序预设甲');
      await page.locator(`[data-preset-item="${rushPreset.presetId}"]`).click();
      await page.waitForTimeout(100);
      await page.click('#presetApplyButton');
      await page.waitForFunction(() => window.jnuWorkbench.state.courses.some(c => c.order === 1), null, { timeout: 8000 })
        .catch(async err => {
          const msgBox = await page.locator('#presetMsgBox').textContent().catch(() => '');
          const toast = await page.textContent('#toast').catch(() => '');
          throw new Error(`${err.message}\n预设提示框: ${msgBox || '(空)'}\nToast: ${toast || '(空)'}`, { cause: err });
        });
      const addedTasks = await page.evaluate(() => window.jnuWorkbench.state.courses.filter(c => c.order).map(c => ({ order: c.order, tc: c.teachingClassId })));
      assert.deepEqual(addedTasks, [
        { order: 1, tc: 'TC-ORDER-2' },
        { order: 2, tc: 'TC-ORDER-1' },
      ], '任务按预设调整后的顺序带 order 落盘');
      const task = service.agent.store.state.courses.find(c => c.order === 1);
      assert.equal(task.presetId, rushPreset.presetId);
      assert.equal(task.submitType, 'FANKC');

      const ignored = await page.evaluate(async () => {
        const ui = window.jnuWorkbench;
        const old = ui.state;
        ui.renderState({ ...old, activeProfileId: 'second-profile', presets: [] });
        const applied = await ui.applyBackendResult(old, old.activeProfileId, 'presets');
        return [applied, ui.state.activeProfileId, ui.getPresetsList().length];
      });
      assert.deepEqual(ignored, [false, 'second-profile', 0], '切档后忽略旧档案的延迟回包');
      await page.close();
    } finally {
      await browser.close().catch(() => {});
    }
  } finally {
    restore();
    await service.shutdown();
  }
});

test('应用内单次预约：设定/取消、重启恢复与过期 pending-confirm 重确认（绝不自动补跑），错误 profileId 拦截', { timeout: 60_000 }, async t => {
  let service = await startServer(0);
  let restore = stubEngineLifecycle(service);
  const browser = await launchEdge(t);
  try {
    let base = serviceUrl(service);
    const st = (await api(base, '/api/state')).json;
    const profileId = st.activeProfileId;
    assert.ok(profileId, '沿用前面测试的激活档案');
    if (!service.agent.store.state.courses.length) {
      await api(base, '/api/courses/batch-add', 'POST', {
        profileId, tasks: [
          { courseNumber: 'APPT01', teachingClassId: 'TC-APPT-1', mode: 'watch', courseName: '预约课' },
          { courseNumber: 'APPT02', teachingClassId: 'TC-APPT-2', mode: 'watch', courseName: '预约课乙' },
        ],
      });
    }
    service.agent.store.state.courses = service.agent.store.state.courses.map(c => ({ ...c, nextCheckAt: Date.now() + 3600_000 }));
    service.agent.store.save();

    const futureIso = new Date(Date.now() + 10 * 60_000).toISOString();
    const noConfirm = await api(base, '/api/appointment', 'POST', { profileId, startAt: futureIso }, false);
    assert.equal(noConfirm.status, 400, '缺 confirm 必须拒绝');
    const wrongPid = await api(base, '/api/appointment', 'POST', {
      profileId: '00000000-0000-4000-8000-000000000000', startAt: futureIso, confirm: true,
    }, false);
    assert.equal(wrongPid.status, 409, 'profileId 不匹配拒绝防切档误写');

    if (!browser) return;
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(12000);
    page.on('dialog', d => d.accept());
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state);

    // 勾选一个任务，预约只绑定这个子集。
    await page.locator('[data-select-id]').first().check();
    const selectedTaskId = await page.locator('[data-select-id]').first().getAttribute('data-select-id');
    // 通过 UI 设定预约
    await page.click('#openAppointmentButton');
    await page.fill('#apptTimeInput', isoToBeijingInput(futureIso));
    await page.click('#apptSaveButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.appointment && window.jnuWorkbench.state.appointment.status === 'scheduled');
    const appt = await page.evaluate(() => window.jnuWorkbench.state.appointment);
    assert.equal(appt.profileId, profileId);
    assert.equal(Date.parse(appt.startAt), Date.parse(beijingInputToIso(isoToBeijingInput(futureIso))), '北京时间输入换算为正确 UTC 时刻（分钟精度），无 8 小时偏移');
    assert.ok(Array.isArray(appt.taskIds) && appt.taskIds.length > 0);
    assert.deepEqual(appt.taskIds, [selectedTaskId], 'appointment binds only the selected task subset');
    assert.ok(service.agent.store.state.courses.some(course => !appt.taskIds.includes(course.id)), 'an unselected task remains outside the appointment scope');
    assert.equal(appt.scheduledAt, appt.startAt);
    assert.match(await page.textContent('#appointmentBadge'), /预约 .*·/);

    // 通过 UI 取消
    await page.click('#apptCancelButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.appointment === null);
    assert.equal((await page.textContent('#appointmentBadge')).trim(), '无预约');

    // 构造过期 scheduled 预约落盘 -> 重启服务 -> 转 pending-confirm 不自动补跑
    service.agent.store.state.appointment = {
      id: 'exp-appt-1', profileId, startAt: new Date(Date.now() - 120_000).toISOString(),
      status: 'scheduled', scheduledAt: new Date(Date.now() - 120_000).toISOString(), taskIds: service.agent.store.state.courses.map(c => c.id), dryRun: true, portal: 'standard',
    };
    service.agent.store.save();
    restore(); // 还原真实 start/stop 后关闭服务
    await service.shutdown();

    let startCalledAfterRestart = 0;
    service = await startServer(0);
    restore = stubEngineLifecycle(service);
    service.agent.start = async () => { startCalledAfterRestart += 1; };
    assert.equal(service.agent.store.state.appointment.status, 'expired-pending-confirm', '重启发现过期预约转 pending-confirm');

    base = serviceUrl(service);
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.appointment?.status === 'expired-pending-confirm');
    assert.match(await page.textContent('#appointmentBadge'), /待本人确认/);
    await new Promise(r => setTimeout(r, 400));
    assert.equal(startCalledAfterRestart, 0, '过期预约重启后绝不自动补跑');

    // 过期重确认 -> 改约未来时间 -> 再取消
    await page.click('#openAppointmentButton');
    await page.waitForSelector('#apptTimeInput');
    assert.match(await page.textContent('#modalBody'), /不自动补跑|本人确认/);
    const newFutureIso = new Date(Date.now() + 20 * 60_000).toISOString();
    await page.fill('#apptTimeInput', isoToBeijingInput(newFutureIso));
    await page.click('#apptSaveButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.appointment?.status === 'scheduled');
    assert.equal(Date.parse(await page.evaluate(() => window.jnuWorkbench.state.appointment.scheduledAt)), Date.parse(beijingInputToIso(isoToBeijingInput(newFutureIso))));
    assert.equal(await page.evaluate(() => window.jnuWorkbench.state.appointment.status), 'scheduled');

    await page.click('#apptCancelButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.appointment === null);
    assert.equal(await page.textContent('#appointmentBadge'), '无预约');
  } finally {
    if (browser) await browser.close().catch(() => {});
    restore();
    await service.shutdown();
  }
});

function serviceUrl(service) {
  return `http://127.0.0.1:${service.port}`;
}
