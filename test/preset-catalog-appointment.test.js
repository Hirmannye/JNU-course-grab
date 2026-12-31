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

function addCheckedCatalogMeta(ui, row, cat, options = {}) {
  const source = options.source || { id: 'SRC', _local: false };
  const cand = Rules.normalizeCandidateRow({
    ...row,
    teachingClassType: row.teachingClassType || cat.teachingClassType,
    campus: row.campus !== undefined ? row.campus : (cat.campus || ''),
    isMajor: row.isMajor !== undefined ? row.isMajor : cat.isMajor,
    beginTime: row.beginTime || cat.beginTime || '',
    endTime: row.endTime || cat.endTime || '',
    serverTime: row.serverTime || cat.serverTime || '',
  });
  if (!cand.batchCode) cand.batchCode = row.batchCode || cat.batchCode || '';
  if (options.testId) cand.testTeachingClassId = options.testId;
  const key = options.key || [cat.term || '', cand.batchCode, cand.id, source.id, options.testId || cand.testTeachingClassId || ''].join('|');
  ui._catKnownRows.set(key, {
    cand, cat, source, testId: options.testId || '',
    catalogComplete: !(cat.complete === false || cat.truncated || (Array.isArray(cat.incompleteReasons) && cat.incompleteReasons.length)),
  });
  ui.catalogCheckedKeys.add(key);
  return key;
}

test('旧目录目标缺少课型时，生成任务不会自动指定推荐课 TJKC', () => {
  const ui = createWorkbench({ document: {}, window: {}, Rules });
  const row = makeCatalog('A', 'B-A').rows[0];
  delete row.teachingClassType;
  addCheckedCatalogMeta(ui, row, { term: '2026-2027-2', batchCode: 'B-A', complete: true });
  const picked = ui.checkedCatalogTargets();
  assert.equal(picked.targets.length, 1);
  const [target] = picked.targets;
  assert.ok(!target.teachingClassType && !target.queryType && !target.submitType);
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
      const dialogs = [];
      page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
      const jsErrors = [];
      page.on('pageerror', e => jsErrors.push(e.message));
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state);

      for (const sel of ['#openCatalogsButton', '#openPresetsNavButton', '#openAppointmentButton', '#appointmentBadge', '#startButton', '#stopButton']) {
        const box = await page.locator(sel).boundingBox();
        assert.ok(box && box.y >= 0 && box.y + box.height <= 860, `${sel} 应在首屏可见`);
      }
      await page.click('#workspaceNav [aria-controls="snipTasksPage"]');
      {
        const box = await page.locator('#openSnipAppointmentButton').boundingBox();
        assert.ok(box && box.y >= 0 && box.y + box.height <= 860, '#openSnipAppointmentButton 应在蹲课页首屏可见');
      }
      const scrollH = await page.evaluate(() => document.documentElement.scrollHeight);
      assert.ok(scrollH <= 861, `首屏整页不应滚动，实际 scrollHeight=${scrollH}`);

      await page.click('#openCatalogsButton');
      await page.waitForSelector('[data-catalog-source]');
      await page.waitForSelector('#catalogRowsBody input[data-cat-row]');
      const liveTypeValues = await page.locator('#liveCatalogTypeSelect option').evaluateAll(opts => opts.map(o => o.value));
      assert.deepEqual(liveTypeValues, ['TJKC', 'XGXK', 'FANKC', 'QXKC'], '常用课型仅保留四类，辅修/低频入口隐藏');
      assert.equal(await page.locator('#liveCatalogCampusSelect').count(), 0, '手填跨校区入口隐藏');
      assert.equal(await page.locator('#liveCatalogCampusInfo').count(), 1);
      // 默认全选快照 -> 跨目录合并 + 不完整快照原因 banner 可见
      const bannerText = await page.textContent('#catalogIncompleteBanner');
      assert.match(bannerText, /不完整/);
      assert.match(bannerText, /第 2 页|模拟缺页/);
      // 0 人数显示为 0 而非人数待核实
      const catTableText = await page.textContent('#catalogRowsBody');
      assert.match(catTableText, /0\/50/);
      assert.equal(await page.locator('[data-cat-row]').count(), 6, '同一目录的两份快照仅展示一次，保留不同实验班');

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
      await page.locator(`[data-catalog-source="${impA2.catalogId}"]`).uncheck();
      await page.locator(`input[data-cat-row*="|${impA1.catalogId}|"]`).first().check();
      await source.getByRole('button', { name: '删除', exact: true }).click();
      await page.waitForSelector('#kcPopconfirm:not([hidden])');
      await page.click('#kcPopconfirm .kc-pc-confirm');
      await source.waitFor({ state: 'detached' });
      assert.ok(await page.isDisabled('#addCheckedCatalogRowsButton'), '删除快照后清除该快照的勾选');
      const remaining = (await api(base, '/api/catalogs')).json.items.map(item => item.catalogId);
      assert.ok(!remaining.includes(impA1.catalogId) && remaining.includes(impA2.catalogId));
      await page.getByRole('checkbox', { name: '全选快照' }).check();
      assert.equal(await page.locator('[data-catalog-source]:checked').count(), 3);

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
      assert.equal(await page.locator('#catalogBasketBox').count(), 0, '目标篮设计已移除');
      assert.equal(await page.locator('#catalogPresetSelect + #addCheckedCatalogRowsButton').count(), 1);
      assert.equal(await page.locator('#catalogPresetSelect').count(), 1);
      assert.equal((await page.locator('#addCheckedCatalogRowsButton').innerText()).trim(), '加入预设');
      assert.equal(await page.locator('#catalogPresetSelect option').first().innerText(), '新建预设');
      assert.equal(await page.inputValue('#catalogPresetSelect'), '', '下拉默认选中「新建预设」');

      // 下拉「新建预设」→ 加入预设直接投递新预设，学期由后端从目标推断，不弹中转对话框
      const createResPromise = page.waitForResponse(r => r.url().endsWith('/api/presets') && r.request().method() === 'POST');
      await page.click('#addCheckedCatalogRowsButton');
      assert.equal((await createResPromise).ok(), true, '新建预设直接 POST 落盘');
      await page.locator('#toast', { hasText: /已新建预设/ }).waitFor();
      assert.equal(await page.locator('#catalogNewPresetButton').count(), 0);
      const createdId = await page.evaluate(() => window.jnuWorkbench.catalogPresetId);
      const createdPreset = (await api(base, '/api/presets')).json.items.find(p => p.presetId === createdId);
      assert.ok(createdPreset, '新建预设已写入后端');
      assert.equal(createdPreset.term, catA.term, '后端从勾选目标自动推断学期');
      assert.equal(createdPreset.startAt, null, '目录新建预设不预填开抢时间');
      assert.deepEqual(createdPreset.targets.map(t => [t.teachingClassId, t.mode]), [['TC-A-1', 'grab'], ['TC-B-1', 'grab']], '默认定时抢课');
      assert.deepEqual(createdPreset.targets.map(t => t.batchCode), ['B-A', 'B-B']);
      await page.waitForSelector('#presetEditorBox #presetNameInput');
      assert.equal(await page.inputValue('#presetTermInput'), catA.term, '编辑器回显后端返回的推断学期');
      assert.equal(await page.locator('#presetTermInput').isEditable(), false, '保存返回后学期只读回显');
      await page.fill('#presetNameInput', '跨目录组合');
      await page.fill('#presetStartInput', '2030-01-01T10:00');
      await page.click('#presetSaveButton');
      await page.locator('#toast', { hasText: '预设已保存' }).waitFor();
      const saved = await page.evaluate(() => window.jnuWorkbench.activePresetDraft);
      assert.equal(saved.name, '跨目录组合');
      assert.deepEqual(saved.targets.map(t => t.teachingClassId), ['TC-A-1', 'TC-B-1']);
      const selected = saved.targets[1];
      assert.equal(selected.submitType, 'FANKC');
      assert.equal(selected.queryType, 'FANKC');
      assert.equal(selected.typeCode, '02');
      assert.equal(selected.credits, 3.5);
      assert.equal(saved.term, catA.term);
      await page.reload();
      await page.click('#openCatalogsButton');
      await page.waitForFunction(id => [...document.querySelectorAll('#catalogPresetSelect option')].some(o => o.value === id), saved.presetId);
      const picked = page.waitForResponse(r => r.url() === base + '/api/presets/selection/current' && r.request().method() === 'PUT');
      await page.selectOption('#catalogPresetSelect', saved.presetId);
      assert.equal((await picked).ok(), true, '选择目标预设按档案记忆');
      await page.getByRole('button', { name: /载入虚构目录示例/ }).click();

      const labRow = page.locator('#catalogRowsBody tr').filter({ has: page.locator('[data-cat-row*="|SIM-A-201|"]') });
      await labRow.getByRole('checkbox').check();
      await page.click('#addCheckedCatalogRowsButton');
      await page.locator('#toast', { hasText: '未选定具体实验班' }).waitFor();
      assert.equal((await api(base, '/api/presets')).json.items.find(p => p.presetId === saved.presetId).targets.length, 2, '缺实验班跳过，不写入预设');

      function assertLab(target) {
        assert.equal(target.teachingClassId, 'SIM-A-201');
        assert.equal(target.hasTest, true);
        assert.equal(target.testTeachingClassId, 'SIM-EX-A2');
        assert.equal(target.dryRun, true);
      }
      await labRow.locator('.test-select').selectOption('SIM-EX-A2');
      await page.check('[data-cat-row*="|SIM-B-401|"]');
      await page.click('#addCheckedCatalogRowsButton');
      await page.waitForSelector('#kcPopconfirm:not([hidden])');
      assert.match(await page.textContent('#kcPopconfirm'), /不完整目录/, '不完整目录来源应弹气泡确认');
      const invested = page.waitForResponse(r => r.url() === base + '/api/presets/' + saved.presetId && r.request().method() === 'PUT');
      await page.click('#kcPopconfirm .kc-pc-confirm');
      assert.equal((await invested).ok(), true, '直接投入所选预设并写盘');
      const afterInvest = (await api(base, '/api/presets')).json.items.find(p => p.presetId === saved.presetId);
      assert.deepEqual(afterInvest.targets.map(t => t.teachingClassId), ['TC-A-1', 'TC-B-1', 'SIM-A-201', 'SIM-B-401']);
      assertLab(afterInvest.targets.find(t => t.teachingClassId === 'SIM-A-201'));
      const demo = afterInvest.targets.find(t => t.teachingClassId === 'SIM-B-401');
      assert.equal(demo.dryRun, true);
      assert.equal(demo.submitType, 'XGXK');
      assert.equal(demo.catalogComplete, false);
      assert.equal(demo.catalogConfirmed, true, '原生 confirm 后才标记 catalogConfirmed');
      assert.ok(afterInvest.targets.slice(2).every(t => t.mode === 'grab'), '新投入课程默认定时抢课');
      assert.equal(afterInvest.term, catA.term);
      assert.equal(new Date(afterInvest.startAt).getTime(), new Date('2030-01-01T02:00:00.000Z').getTime(), '已有预设沿用自身开抢时间');
      await page.waitForSelector('#pane2 #presetsPage #presetEditorBox');
      await page.waitForSelector('#presetApplyButton');
      await page.click('#presetApplyButton');
      await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 4);
      const tasks = service.agent.store.state.courses;
      assertLab(tasks.find(c => c.teachingClassId === 'SIM-A-201'));
      const applied = tasks.find(c => c.teachingClassId === 'SIM-B-401');
      assert.equal(applied.dryRun, true);
      assert.equal(applied.presetId, saved.presetId);
      await page.click('#openCatalogsButton');
      const allSources = page.getByRole('checkbox', { name: '全选快照' });
      await allSources.uncheck();
      assert.equal(await page.locator('[data-cat-row]').count(), 0);
      await page.evaluate(() => {
        const ui = window.jnuWorkbench;
        const original = ui.localCatalogs.find(c => c.catalogId === 'local-demo-catalog-a');
        const row = { ...original.rows[0], courseNumber: 'OTHER', teachingClassId: 'OTHER-101', batchCode: 'BATCH-OTHER' };
        ui.localCatalogs.push({ ...original, catalogId: 'other', batchCode: row.batchCode, rows: [row], total: 1 });
        ui.renderCatalogSourceList();
      });
      await allSources.check();
      const keyword = page.locator('#catKeywordInput');
      await keyword.fill('SIM-A-101');
      await page.check('[data-cat-row*="|SIM-A-101|"]');
      await keyword.fill('OTHER-101');
      await page.check('[data-cat-row*="|OTHER-101|"]');
      await keyword.fill('示例课程');
      assert.equal(await page.locator('[data-cat-row]:checked').count(), 1, '跨快照切换时仅保留最后勾选的班');
      assert.ok(await page.isChecked('[data-cat-row*="|OTHER-101|"]'));
      assert.equal(await page.locator('[data-cat-row*="|SIM-A-102|"]').count(), 1, '其他教师和时间的班级仍可选');
      const origin = page.getByLabel('选择目录来源 示例课程');
      const original = await origin.locator('option').filter({ hasText: 'SIM-A-101' }).getAttribute('value');
      await origin.selectOption(original);
      await page.click('#addCheckedCatalogRowsButton');
      await page.locator('#toast', { hasText: /已加入预设/ }).waitFor();
      const chosen = (await api(base, '/api/presets')).json.items.find(p => p.presetId === saved.presetId).targets.filter(t => t.courseName === '示例课程');
      assert.deepEqual(chosen.map(t => [t.courseNumber, t.teachingClassId, t.batchCode]), [['SIM1001', 'SIM-A-101', 'BATCH-A-SIM']]);
      assert.deepEqual(chosen.map(t => [t.courseNumber, t.teachingClassId, t.batchCode]), [['SIM1001', 'SIM-A-101', 'BATCH-A-SIM']]);
      await page.uncheck('[data-catalog-source="other"]');
      await page.locator('[data-cat-row]').first().check();
      const removeAll = page.getByRole('button', { name: '删除全部快照', exact: true });
      page.removeAllListeners('dialog');
      await removeAll.click();
      await page.waitForSelector('#kcPopconfirm:not([hidden])');
      await page.click('#kcPopconfirm .kc-pc-cancel');
      await page.waitForSelector('#kcPopconfirm[hidden]', { state: 'attached' });
      assert.equal(await page.locator('[data-catalog-source]').count(), 6);
      await removeAll.click();
      await page.waitForSelector('#kcPopconfirm:not([hidden])');
      await page.click('#kcPopconfirm .kc-pc-confirm');
      await page.waitForSelector('[data-catalog-source]', { state: 'detached' });
      assert.equal(await page.locator('[data-cat-row]').count(), 0);
      assert.ok(await page.isDisabled('#addCheckedCatalogRowsButton'));
      assert.equal((await api(base, '/api/catalogs')).json.items.length, 0);
      assert.equal(service.agent.store.state.courses.length, 4);
      assert.ok((await api(base, '/api/presets')).json.items.some(p => p.presetId === saved.presetId));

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
      id: 'pending-keep-1', courseNumber: 'PK001', teachingClassId: 'TC-PK', mode: 'snip',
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

      await page.click('#openPresetsNavButton');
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
      await page.click('#presetTestColumnToggle');
      await row0.locator('.test-input').fill('LAB-F1');

      // 下移第 1 行 -> 顺序变为 TC-ORDER-2 在前，组序徽章随组刷新为 1-0、2-0
      await page.locator('[data-preset-down="0"]').click();
      const badges = await page.locator('#presetTargetsBody .plan-priority-badge').allTextContents();
      assert.deepEqual(badges, ['1-0', '2-0']);
      assert.equal(await page.locator('.preset-target-row').nth(0).locator('.tc-id-input').inputValue(), 'TC-ORDER-2');

      await page.click('#presetSaveButton');
      await page.locator('#toast', { hasText: '预设已新建并保存' }).waitFor();
      assert.equal((await api(base, '/api/presets')).json.items.length, 1);
      assert.ok(await page.evaluate(() => window.jnuWorkbench.activePresetDraft?.presetId));
      assert.equal(await page.locator('#presetTargetsBody input:not([type="checkbox"]):not([readonly])').count(), 0, '手动新增行保存后锁定');
      assert.equal(await row1.locator('.test-input').inputValue(), 'LAB-F1');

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
          { order: 1, mode: 'snip', courseNumber: 'C77001', courseName: '导入课一', credits: 2, teachingClassId: 'TC-IMP-1', testTeachingClassId: '', teachingClassType: 'TJKC' },
        ],
      };
      await page.fill('#presetNameInput', '尚未保存的名称');
      const importFile = { name: 'preset-in.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(importPayload)) };
      await page.setInputFiles('.preset-toolbar input[type="file"]', importFile);
      await page.getByRole('button', { name: '返回预设' }).click();
      assert.equal(await page.inputValue('#presetNameInput'), '尚未保存的名称');
      await page.setInputFiles('.preset-toolbar input[type="file"]', importFile);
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

      assert.equal(await page.inputValue('#presetNameInput'), '尚未保存的名称');
      // 切回带 grab 的预设应用测 order
      const listRes = (await api(base, '/api/presets')).json;
      const grabPreset = listRes.items.find(x => x.name === '预选顺序预设甲');
      await page.selectOption('#presetListBox', grabPreset.presetId);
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
      assert.equal(task.presetId, grabPreset.presetId);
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
    const p = await api(base, '/api/profiles', 'POST', { displayName: '预约测试人', accountId: '008803' });
    const profileId = p.json.profile?.profileId || service.agent.store.activeProfileId;
    await api(base, '/api/courses/batch-add', 'POST', {
      profileId, tasks: [
        { courseNumber: 'APPT01', teachingClassId: 'TC-APPT-1', mode: 'snip', courseName: '预约课' },
        { courseNumber: 'APPT02', teachingClassId: 'TC-APPT-2', mode: 'snip', courseName: '预约课乙' },
        { courseNumber: 'APPT03', teachingClassId: 'TC-APPT-3', mode: 'grab', courseName: '预约课丙', startAt: new Date(Date.now() + 3600_000).toISOString() },
      ],
    });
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

    // 未勾选时只绑定当前模式的全部任务。
    const sentBodies = [];
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/api/appointment')) sentBodies.push(request.postDataJSON());
    });
    await page.click('#openAppointmentButton');
    await page.waitForSelector('#apptScopeText');
    assert.match(await page.textContent('#apptScopeText'), /未勾选.*全部 1 个抢课任务/);
    assert.match(await page.textContent('#apptDryRunNotice'), /默认演练.*0 次选课提交/);
    assert.equal(await page.locator('#apptAutoConfirmNotice').count(), 0, '自动确认默认开启时不显示关闭提示');
    const preconditions = await page.textContent('#apptPreconditionsNotice');
    for (const keyword of ['工作台保持运行', '引擎空闲', '「登录」', '各自任务开抢时间执行']) assert.ok(preconditions.includes(keyword), keyword);

    await api(base, '/api/settings', 'PATCH', { portal: 'standard', snipMinSeconds: 20, snipMaxSeconds: 30, autoConfirm: false, dryRun: true });
    await page.evaluate(() => window.jnuWorkbench.openAppointmentModal({ mode: 'grab' }));
    await page.waitForSelector('#apptAutoConfirmNotice');
    assert.match(await page.textContent('#apptAutoConfirmNotice'), /自动确认.*时间间隔设置/);
    await api(base, '/api/settings', 'PATCH', { portal: 'standard', snipMinSeconds: 20, snipMaxSeconds: 30, autoConfirm: true, dryRun: true });

    // 预设入口保持预设真实范围，不受主页 0 勾选影响。
    await page.evaluate(() => {
      const c = window.jnuWorkbench.state.courses[0];
      window.jnuWorkbench.openAppointmentModal({
        presetDraft: { term: c.term, batchCode: c.batchCode, targets: [{ courseNumber: c.courseNumber, teachingClassId: c.teachingClassId, testTeachingClassId: c.testTeachingClassId || '', term: c.term, batchCode: c.batchCode }] },
      });
    });
    await page.waitForFunction(() => document.getElementById('apptScopeText')?.textContent.includes('按预设范围绑定'));
    assert.match(await page.textContent('#apptScopeText'), /按预设范围绑定 1 个匹配任务，不受主页勾选影响/);
    await page.evaluate(() => window.jnuWorkbench.closeModal());

    // 抢课页与蹲课页各自勾选独立；不同模式列表勾选互不串扰预约范围。
    const [selectedTaskId, grabId] = ['APPT01', 'APPT03'].map(code => service.agent.store.state.courses.find(c => c.courseNumber === code).id);
    await page.click('#workspaceNav [aria-controls="snipTasksPage"]');
    await page.locator(`#snipCourseRows [data-select-id="${selectedTaskId}"]`).check();
    await page.click('#openSnipAppointmentButton');
    await page.waitForSelector('#apptScopeText');
    assert.match(await page.textContent('#apptScopeText'), /勾选.*1 个蹲课任务/);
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
    assert.equal(appt.mode, 'snip');
    assert.match(await page.textContent('#appointmentBadge'), /预约蹲课.*·/);
    await page.waitForSelector('#apptCancelButton:enabled');
    await page.click('#modalCloseButton');

    await page.click('#workspaceNav [aria-controls="grabTasksPage"]');
    await page.locator(`#grabCourseRows [data-select-id="${grabId}"]`).check();
    await page.click('#openAppointmentButton');
    assert.match(await page.textContent('#apptScopeText'), /1 个抢课任务.*替换当前预约/);
    await page.click('#apptSaveButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.appointment?.mode === 'grab');
    assert.deepEqual(service.agent.store.state.appointment.taskIds, [grabId]);
    assert.deepEqual(sentBodies.map(b => b.mode), ['snip', 'grab'], '两个模式入口显式发送后端契约 mode=snip/grab');
    await page.waitForFunction(() => document.getElementById('apptScopeText')?.textContent.includes('保留原预约范围'));
    await page.click('#modalCloseButton');
    await page.click('#appointmentBadge');
    assert.match(await page.textContent('#apptScopeText'), /保留原预约范围.*模式：抢课/);
    const changedTime = isoToBeijingInput(new Date(Date.now() + 30 * 60_000).toISOString());
    await page.fill('#apptTimeInput', changedTime);
    await page.click('#apptSaveButton');
    await page.waitForFunction(time => Date.parse(window.jnuWorkbench.state.appointment?.startAt) === time, Date.parse(beijingInputToIso(changedTime)));
    assert.equal(service.agent.store.state.appointment.mode, 'grab', '顶部改约保留原模式');
    assert.deepEqual(sentBodies.map(b => b.mode), ['snip', 'grab', 'grab']);
    assert.deepEqual(sentBodies[2].taskIds, [grabId], '徽标管理替换保持原绑定任务范围');

    // 通过 UI 取消
    await page.click('#apptCancelButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.appointment === null);
    assert.equal((await page.textContent('#appointmentBadge')).trim(), '无预约');
    await page.waitForSelector('#apptSaveButton:disabled');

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
    assert.match(await page.textContent('#apptScopeText'), /改约保留原预约范围：仍绑定原预约的 \d+ 个任务/);
    const newFutureIso = new Date(Date.now() + 20 * 60_000).toISOString();
    await page.fill('#apptTimeInput', isoToBeijingInput(newFutureIso));
    await page.click('#apptSaveButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.appointment?.status === 'scheduled');
    assert.equal(Date.parse(await page.evaluate(() => window.jnuWorkbench.state.appointment.scheduledAt)), Date.parse(beijingInputToIso(isoToBeijingInput(newFutureIso))));
    assert.equal(await page.evaluate(() => window.jnuWorkbench.state.appointment.status), 'scheduled');
    assert.equal(service.agent.store.state.appointment.mode, undefined);
    assert.equal(service.agent.store.state.appointment.taskIds.length, 3);

    await page.click('#apptCancelButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.appointment === null);
    assert.equal(await page.textContent('#appointmentBadge'), '无预约');
  } finally {
    if (browser) await browser.close().catch(() => {});
    restore();
    await service.shutdown();
  }
});

test('Edge 保存等待检查设置，按批次同步已选课程与学分', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  const service = await startServer(0);
  const base = serviceUrl(service);
  const { agent } = service;
  const { readCatalogContext, sessionIdentityMatchesProfile, courseResultProvider } = agent;
  try {
    await api(base, '/api/profiles', 'POST', { displayName: '同步测试人', accountId: '009901' });
    agent.runtime.login = 'ok';
    agent.running = agent.runtime.running = true;
    agent.readCatalogContext = async () => ({ ok: true, context: {
      currentBatchCode: 'B1', campus: '2', batches: [{ code: 'B1', campus: '2', campusName: '番禺校区' }, { code: 'B2', campus: '3' }],
    } });
    agent.sessionIdentityMatchesProfile = async () => true;
    agent.courseResultProvider = async ({ batchCode }) => ({ ok: true, complete: true, rows: [
      { batchCode, courseNumber: 'C1', teachingClassId: 'TC1', credit: batchCode === 'B2' ? 2.5 : 1 },
    ] });
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(base);
    await page.click('#openSettingsButton');
    const toggle = page.getByRole('switch', { name: '每分钟检查登录状态' });
    assert.equal(await page.locator('#preferenceSwitches').getByRole('switch').count(), 4);
    assert.equal(await page.isVisible('#modalBackdrop'), false);
    assert.equal(await toggle.isChecked(), false);
    assert.deepEqual(await toggle.evaluate(input => [input.offsetWidth, input.offsetHeight,
      getComputedStyle(input, '::before').height]), [48, 28, '24px']);
    await toggle.press('Space');
    await page.waitForSelector('#keepAlive:enabled:checked');
    assert.equal((await api(base, '/api/state')).json.settings.keepAlive, true);
    await page.waitForFunction(() => {
      const knob = getComputedStyle(document.getElementById('keepAlive'), '::before');
      return new DOMMatrix(knob.transform).m41 === 20;
    });
    await page.click('#splitViewButton');
    await page.click('#openSettingsButton');
    assert.equal(await page.locator('#workspacePanes.is-split #settingsPage:visible').count(), 1);
    await page.route('**/api/settings', route => route.fulfill({ status: 409, json: { error: '设置保存失败' } }), { times: 1 });
    await toggle.press('Space');
    await page.getByText('设置保存失败', { exact: true }).waitFor();
    assert.equal(await toggle.isChecked(), true, '保存失败恢复原值');
    await page.click('#closeSplitButton');
    await page.click('#openCatalogsButton');
    await page.locator('#liveCatalogCampusInfo', { hasText: '番禺校区' }).waitFor();
    assert.equal(await page.innerText('#liveCatalogCampusInfo'), '番禺校区');
    assert.equal(await page.getAttribute('#liveCatalogCampusInfo', 'title'), '校区代码 2');
    await page.selectOption('#liveCatalogBatchSelect', 'B2');
    assert.match(await page.innerText('#liveCatalogCampusInfo'), /3/);
    await page.click('#syncSelectedButton');
    await page.locator('#liveCatalogNotice').filter({ hasText: '本批次已选 1 门，已知 2.5 学分' }).waitFor();
    agent.courseResultProvider = async ({ teachingClassType }) => ({
      ok: true, complete: teachingClassType === 'XGXK', rows: [],
    });
    await page.click('#syncSelectedButton');
    await page.locator('#liveCatalogNotice[role="alert"]').filter({ hasText: '专业课读取不完整' }).waitFor();
    assert.doesNotMatch(await page.innerText('#liveCatalogNotice'), /本批次已选 0 门/);
    assert.match(await page.innerText('#liveCatalogStatus'), /已加载 2 个批次/, '同步已选后批次状态仍持续显示');
    await page.selectOption('#liveCatalogBatchSelect', 'B1');
    assert.match(await page.innerText('#liveCatalogStatus'), /已加载 2 个批次/, '切换批次后状态仍为已加载批次');
  } finally {
    await browser.close();
    agent.running = agent.runtime.running = false;
    Object.assign(agent, { readCatalogContext, sessionIdentityMatchesProfile, courseResultProvider });
    await service.shutdown();
  }
});

test('学分设置、按顺序分组及整组预约可在工作台完成，退出时释放资源', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  const service = await startServer(0);
  t.mock.method(service.agent, 'readTermCredits', async () => ({ ok: true, creditTerm: 'T1', termCredits: 15.25, termCreditLimit: 15.25, limits: [15.25] }));
  const base = serviceUrl(service);
  try {
    const profile = await api(base, '/api/profiles', 'POST', { displayName: '备选验收', accountId: '009937' });
    service.agent.runtime.login = 'ok';
    const profileId = profile.json.activeProfileId;
    const tasks = ['A', 'B', 'C', 'D'].map(id => ({
      courseNumber: id, teachingClassId: 'TC-' + id, mode: 'grab', term: 'T1', credit: 2,
      startAt: new Date(Date.now() + 3600000).toISOString(), place: '1-16周 星期一 第1-2节',
    }));
    const added = await api(base, '/api/courses/batch-add', 'POST', { profileId, tasks });
    const [a, b, c, d] = added.json.courses.map(task => task.id);
    const page = await browser.newPage({ viewport: { width: 980, height: 680 } });
    page.setDefaultTimeout(5000);
    await page.goto(base);
    await page.click('#workspaceNav [aria-controls="catalogPage"]');
    await page.click('#openCreditsButton');
    await page.waitForFunction(() => document.querySelector('#termCreditLimit')?.value === '15.25' && !document.getElementById('termCreditReadStatus').textContent.includes('正在读取'));
    await page.click('#saveCreditsButton');
    await page.waitForSelector('#saveCreditsButton', { state: 'detached' });
    await page.waitForSelector('#termCreditChip');
    assert.match(await page.innerText('#termCreditChip'), /15.25 .*已达限/);
    await page.click('#openCreditsButton');
    await page.waitForFunction(() => document.getElementById('termCreditReadStatus') && !document.getElementById('termCreditReadStatus').textContent.includes('正在读取'));
    for (const id of ['creditTerm', 'termCredits', 'termCreditLimit']) await page.fill('#' + id, '');
    await page.click('#saveCreditsButton');
    await page.waitForSelector('#saveCreditsButton', { state: 'detached' });
    await page.waitForSelector('#termCreditChip', { state: 'hidden' });
    await page.click('#workspaceNav [aria-controls="grabTasksPage"]');
    const configure = page.locator('#grabCourseRows [data-action="fallback"]').first();
    await configure.click();
    await page.selectOption('#fallbackCandidateSelect', d);
    await page.click('#fallbackAddButton');
    await page.selectOption('#fallbackCandidateSelect', c);
    await page.click('#fallbackAddButton');
    assert.equal(await page.locator('#fallbackEditList .fallback-edit-row').count(), 2, '动态备选清单显示已添加的 2 个备选');
    await page.press('#saveFallbacks', 'Enter');
    await page.waitForSelector('.fallback-row');
    assert.deepEqual(await page.evaluate(() => [
      { status: 'manual', capacityRejected: true },
      { status: 'manual', fallbackConflict: true },
      { status: 'manual' },
    ].map(task => window.jnuWorkbench.nextCheckText(task))), ['已满员', '冲突跳过', '待核对']);
    const checks = page.locator('#grabCourseRows [data-select-id]');
    assert.deepEqual(await checks.evaluateAll(nodes => nodes.map(n => n.dataset.selectId)), [a, d, c, b]);
    for (const width of [980, 1280, 1920]) {
      await page.setViewportSize({ width, height: width === 980 ? 680 : 860 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await checks.nth(1).check();
    await page.click('#openAppointmentButton');
    assert.match(await page.innerText('#apptScopeText'), /整组.*共 3 个/);
    await page.click('#apptSaveButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.appointment?.status === 'scheduled');
    assert.deepEqual(new Set(service.store.state.appointment.taskIds), new Set([a, d, c]));
    await page.click('#modalCloseButton');
    await configure.click();
    assert.deepEqual(await page.locator('#fallbackEditList .fallback-edit-row').evaluateAll(rows => rows.map(r => r.getAttribute('data-fallback-edit-id'))), [d, c], '重开弹窗保留已保存的备选顺序');
    await page.locator('#fallbackEditList .fallback-edit-remove').first().click();
    await page.locator('#fallbackEditList .fallback-edit-remove').first().click();
    await page.click('#saveFallbacks');
    await page.waitForSelector('.fallback-row', { state: 'detached' });
    assert.equal(service.store.state.courses.find(task => task.id === d).status, 'paused');
    assert.deepEqual(await page.evaluate(() => {
      const app = window.jnuWorkbench;
      app._catKnownRows.set('stale', {});
      app._catKnownRows.set('experiment', { testId: 'EX' });
      app.clearCatalogPage();
      const keys = Array.from(app._catKnownRows.keys());
      app.destroy();
      return [keys, app._catKnownRows.size, app.eventSource.readyState === EventSource.CLOSED];
    }), [['experiment'], 0, true]);
  } finally {
    await browser.close();
    await service.shutdown();
  }
});

test('替换型蹲课按勾选顺序绑定，支持整组解除及学校退选确认', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  const service = await startServer(0);
  const base = serviceUrl(service);
  try {
    const profile = await api(base, '/api/profiles', 'POST', { displayName: '替换预览', accountId: '009935' });
    const profileId = profile.json.activeProfileId;
    const tasks = ['D', 'B', 'X', 'C'].map((id, i) => ({ term: 'T1', batchCode: 'S1', courseNumber: id, teachingClassId: 'TC-' + id, mode: 'snip', order: i + 1 }));
    await api(base, '/api/courses/batch-add', 'POST', { profileId, tasks });
    service.agent.knownSelectedRows = [{ term: 'T1', batchCode: 'S1', courseNumber: 'A', teachingClassId: 'TC-A', isMajor: '1' }];
    const page = await browser.newPage({ viewport: { width: 980, height: 680 } });
    page.setDefaultTimeout(5000);
    await page.goto(base);
    await page.click('#workspaceNav [aria-controls="snipTasksPage"]');
    await page.waitForSelector('#snipCourseRows input[data-select-id]');
    const checks = page.locator('#snipCourseRows [data-select-id]');
    for (const index of [1, 3, 0]) await checks.nth(index).check();
    await page.click('#snipPreviewButton');
    assert.deepEqual(await page.locator('#snipPriority li').allTextContents(), ['B / TC-B', 'C / TC-C', 'D / TC-D']);
    await page.selectOption('#snipOriginal', '0');
    page.on('dialog', dialog => dialog.accept());
    const save = async () => {
      await page.click('#saveReplacement');
      await page.waitForSelector('#kcPopconfirm:not([hidden])');
      const response = page.waitForResponse(res => res.url().endsWith('/api/courses/replacement'));
      await page.click('#kcPopconfirm .kc-pc-confirm');
      assert.equal((await response).status(), 200);
      await page.locator('#saveReplacement').waitFor({ state: 'hidden' });
    };
    await save();
    const agent = service.agent;
    const courses = agent.store.state.courses;
    assert.deepEqual(courses.map(c => c.replacement?.rank), [3, 1, undefined, 2]);
    const rows = () => page.locator('#snipCourseRows tr').evaluateAll(list => list.map(row =>
      row.querySelector('.task-course-number').textContent + ':' + row.querySelector('.group-priority-badge').textContent));
    assert.deepEqual(await rows(), ['B:1-0', 'C:1-1', 'D:1-2', 'X:2-0']);
    await page.click('#snipCollapseAllFallbacksButton');
    assert.deepEqual(await rows(), ['B:1-0', 'X:2-0']);
    await page.fill('#snipTaskSearchInput', 'TC-C');
    assert.deepEqual(await rows(), ['C:1-1']);
    await page.fill('#snipTaskSearchInput', '');
    await page.click('#snipExpandAllFallbacksButton');
    const [d, b, x, c] = courses;
    const childOrder = page.locator(`[data-order-input="${c.id}"]`);
    await childOrder.fill('30');
    await childOrder.press('Enter');
    await page.waitForSelector(`#snipCourseRows tr:first-child[data-row-id="${x.id}"]`);
    assert.equal(b.order, 30);
    assert.equal(c.replacement.rank, 2);
    // 首选上下移动带动整组；备选上下只调整组内顺位（与预设表一致，不再带动整组）。
    await page.click(`[data-order-up="${b.id}"]`);
    await page.waitForSelector(`#snipCourseRows tr:first-child[data-row-id="${b.id}"]`);
    assert.deepEqual(await rows(), ['B:1-0', 'C:1-1', 'D:1-2', 'X:2-0']);
    await page.click(`[data-order-down="${c.id}"]`);
    await page.waitForFunction(id => window.jnuWorkbench.state.courses.find(item => item.id === id)?.replacement?.rank === 3, c.id);
    assert.deepEqual(await rows(), ['B:1-0', 'D:1-1', 'C:1-2', 'X:2-0'], '备选下移只换组内顺位，组位置不变');
    await page.click(`[data-order-up="${c.id}"]`);
    await page.waitForFunction(id => window.jnuWorkbench.state.courses.find(item => item.id === id)?.replacement?.rank === 2, c.id);
    assert.deepEqual(await rows(), ['B:1-0', 'C:1-1', 'D:1-2', 'X:2-0']);
    await page.click(`[data-order-down="${b.id}"]`);
    await page.waitForSelector(`#snipCourseRows tr:first-child[data-row-id="${x.id}"]`);
    assert.deepEqual(await rows(), ['X:1-0', 'B:2-0', 'C:2-1', 'D:2-2']);
    await page.evaluate(([from, to]) => window.jnuWorkbench.dropReorderTasks(from, to, 'snip'), [d.id, x.id]);
    assert.deepEqual(await rows(), ['X:1-0', 'B:2-0', 'C:2-1', 'D:2-2'], '拖动替换备选到组外不移动整组');
    await page.evaluate(([from, to]) => window.jnuWorkbench.dropReorderTasks(from, to, 'snip'), [d.id, c.id]);
    assert.deepEqual(await rows(), ['X:1-0', 'B:2-0', 'D:2-1', 'C:2-2']);
    await page.evaluate(([from, to]) => window.jnuWorkbench.dropReorderTasks(from, to, 'snip', 'after'), [d.id, c.id]);
    await page.evaluate(([from, to]) => window.jnuWorkbench.dropReorderTasks(from, to, 'snip'), [b.id, x.id]);
    await page.reload();
    await page.click('#workspaceNav [aria-controls="snipTasksPage"]');
    await checks.first().waitFor();
    assert.deepEqual(await rows(), ['B:1-0', 'C:1-1', 'D:1-2', 'X:2-0']);
    assert.deepEqual([b, c, d, x].map(task => task.order), [1, 2, 3, 4]);
    await checks.nth(1).check();
    assert.equal(courses[0].replacement.original.teachingClassId, 'TC-A');
    assert.equal((await api(base, '/api/courses/' + courses[0].id, 'DELETE', undefined, false)).status, 409);
    await page.click('#snipPreviewButton');
    assert.equal(await page.textContent('#saveReplacement'), '解除整组替换');
    await save();
    assert.ok(courses.every(c => !c.replacement));
    assert.deepEqual(await rows(), ['B:1-0', 'C:2-0', 'D:3-0', 'X:4-0']);
    assert.equal(agent.store.state.completed.length, 0);
    const { CourseAgent } = require('../src/course-agent');
    const local = new CourseAgent({ store: agent.store });
    let dropped = false;
    const withdrawCalls = [];
    local.page = {
      isClosed: () => false,
      evaluate: async (fn, args) => {
        if (fn.toString().includes('deleteVolunteer.do')) {
          withdrawCalls.push(args);
          dropped = true;
          return { stage: 'withdraw', ok: true, code: '1', message: '退选成功' };
        }
        return {};
      },
    };
    local.replacementReady = async () => true;
    local.replacementSelections = async () => ({ target: {}, original: dropped ? null : agent.knownSelectedRows[0] });
    const task = { batchCode: 'S1', isMajor: '1', replacement: { original: agent.knownSelectedRows[0] } };
    assert.equal(await local.withdrawOriginal(task), true);
    assert.equal(dropped, true);
    assert.equal(withdrawCalls[0].teachingClassId, 'TC-A');
    assert.equal(withdrawCalls[0].isMajor, '1');
    dropped = false;
    local.replacementSelections = async () => ({ target: {}, original: agent.knownSelectedRows[0] });
    assert.equal(await local.withdrawOriginal(task), false, '回执成功但原课仍在已选结果中时不能当成功');
  } finally {
    service.agent.knownSelectedRows = [];
    await browser.close();
    await service.shutdown();
  }
});

test('勾选活动任务可新建或并入预设，核对保存后才落盘', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  const service = await startServer(0);
  const base = serviceUrl(service);
  try {
    const profile = await api(base, '/api/profiles', 'POST', { displayName: '勾选任务测试', accountId: '009932' });
    const profileId = profile.json.activeProfileId;
    const catalog = makeCatalog('A', 'B-A');
    const tasks = catalog.rows.map(row => ({ ...row, term: catalog.term, mode: 'snip', dryRun: true, confirmed: true }));
    tasks[1].testTeachingClassId = 'LAB2';
    await api(base, '/api/courses/batch-add', 'POST', { profileId, tasks });
    const presets = async () => (await api(base, '/api/presets')).json.items;
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(base);
    await page.click('#workspaceNav [aria-controls="snipTasksPage"]');
    const checks = page.locator('#snipCourseRows [data-select-id]');
    await checks.nth(1).waitFor();
    assert.equal(await page.isDisabled('#snipSelectedToPresetButton'), true);
    await checks.first().check();
    await page.click('#snipSelectedToPresetButton');
    await page.waitForSelector('.preset-target-row');
    assert.equal(await page.locator('.preset-target-row').count(), 1);
    assert.equal((await presets()).length, 0);
    await page.click('#presetSaveButton');
    await page.locator('#toast', { hasText: '预设已新建并保存' }).waitFor();
    const [saved] = await presets();
    assert.equal(saved.term, catalog.term);
    assert.equal(saved.targets.length, 1);
    await page.click('#workspaceNav [aria-controls="snipTasksPage"]');
    await page.check('#snipSelectAllCheckbox');
    await page.click('#snipSelectedToPresetButton');
    await page.selectOption('#mergePresetSelect', saved.presetId);
    await page.click('#mergePresetConfirmButton');
    assert.equal(await page.locator('.preset-target-row').count(), 2);
    assert.equal((await presets())[0].targets.length, 1);
    await page.click('#presetSaveButton');
    await page.locator('#toast', { hasText: '预设已保存' }).waitFor();
    const [merged] = await presets();
    assert.deepEqual(merged.targets.map(t => [t.teachingClassId, t.testTeachingClassId, t.dryRun]), [
      ['TC-A-1', '', true], ['TC-A-2', 'LAB2', true],
    ]);
  } finally {
    await browser.close();
    await service.shutdown();
  }
});

test('错误备选关系在预设导入和批量建任务前被拒绝，不写入部分任务', async () => {
  const service = await startServer(0);
  const base = serviceUrl(service);
  try {
    const profile = await api(base, '/api/profiles', 'POST', { displayName: '分组校验', accountId: '009946' });
    const profileId = profile.json.activeProfileId;
    const catalog = makeCatalog('A', 'B-A');
    const preset = { kind: 'selection-preset', schemaVersion: 2, term: catalog.term, batchCode: catalog.batchCode, name: '虚构分组' };
    const primary = { ...catalog.rows[0], mode: 'grab', term: catalog.term, startAt: '2030-01-01T10:00:00+08:00' };
    const backup = { ...primary, teachingClassId: 'A1', fallbackForOrder: 1 };
    const other = { ...primary, teachingClassId: 'B' };
    const last = { ...backup, teachingClassId: 'B1', fallbackForOrder: 3 };
    for (const tasks of [
      [backup], [primary, { ...backup, fallbackForOrder: '1' }], [primary, backup, { ...last, fallbackForOrder: 2 }],
      [primary, backup, other, { ...last, mode: 'snip' }], [primary, backup, other, { ...last, term: 'T2' }],
      [primary, backup, other, { ...last, teachingClassId: 'B' }],
      [primary, ...Array.from({ length: 100 }, (_, i) => ({ ...backup, teachingClassId: 'A' + (i + 1) }))],
    ]) {
      const payload = { ...preset, targets: tasks };
      assert.equal((await api(base, '/api/presets/import', 'POST', { profileId, payload, confirm: true }, false)).status, 400);
      assert.equal((await api(base, '/api/courses/batch-add', 'POST', { profileId, tasks }, false)).status, 400);
    }
    assert.equal(service.agent.store.state.courses.length, 0);
    assert.equal((await api(base, '/api/presets')).json.items.length, 0);
    const tasks = [primary, backup, other, last];
    const result = await api(base, '/api/courses/batch-add', 'POST', { profileId, tasks });
    const [a, a1, b, b1] = result.json.courses;
    assert.deepEqual([a.fallbackIds, b.fallbackIds], [[a1.id], [b1.id]]);
  } finally {
    await service.shutdown();
  }
});

test('预设整组双向切换、保存重开、确认替换蹲课并核对预约顺位', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  const service = await startServer(0);
  const base = serviceUrl(service);
  try {
    await api(base, '/api/profiles', 'POST', { displayName: '替换组示例', accountId: '009946' });
    const catalog = makeCatalog('A', 'B-A');
    const targets = ['T1', 'T2', 'T3'].map((teachingClassId, i) => ({
      ...catalog.rows[0], teachingClassId, credits: 2, mode: 'grab', fallbackForOrder: i ? 1 : undefined,
    }));
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(base);
    await page.click('#openPresetsNavButton');
    await page.waitForSelector('#presetsPage:not([hidden])');
    await page.evaluate(({ targets, term }) => {
      const app = window.jnuWorkbench;
      app.presetDrafts.delete('');
      app.editPreset({ ...app.newPresetDraftObject(targets), term, batchCode: 'B-A' });
    }, { targets, term: catalog.term });
    const modes = page.locator('[data-preset-mode]');
    assert.ok(await modes.nth(1).isEnabled());
    await modes.nth(1).click();
    assert.deepEqual(await modes.allTextContents(), Array(3).fill('替换蹲课'));
    await modes.first().click();
    assert.deepEqual(await modes.allTextContents(), Array(3).fill('定时抢课'));
    await modes.last().click();
    await page.click('#presetSaveButton');
    await page.waitForFunction(() => window.jnuWorkbench.activePresetDraft?.presetId);
    const id = await page.evaluate(() => window.jnuWorkbench.activePresetDraft.presetId);
    await page.reload();
    await page.click('#openPresetsNavButton');
    await page.selectOption('#presetListBox', id);
    await modes.last().waitFor();
    assert.deepEqual(await modes.allTextContents(), Array(3).fill('替换蹲课'));
    await page.click('#presetApplyButton');
    await page.click('#kcPopconfirm .kc-pc-cancel');
    assert.equal(service.agent.store.state.courses.length, 0);
    await page.click('#presetApplyButton');
    await page.click('#kcPopconfirm .kc-pc-confirm');
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 3);
    const courses = service.agent.store.state.courses;
    assert.deepEqual(courses.map(c => c.replacement.rank), [1, 2, 3]);
    assert.equal(new Set(courses.map(c => c.replacement.group)).size, 1);
    const ids = await page.evaluate(() => {
      const app = window.jnuWorkbench;
      const preset = app.activePresetDraft;
      return [preset.targets, preset.targets.slice(0, 2), preset.targets.map(t => ({ ...t, mode: 'grab' }))]
        .map(targets => app.appointmentTaskIds({ presetDraft: { ...preset, targets } }));
    });
    assert.deepEqual(ids, [courses.map(c => c.id), [], []]);
  } finally {
    await browser.close();
    await service.shutdown();
  }
});

test('预设编辑器备选分组、导入预设和直接应用还原整组，已有备选预设可追加首选', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  const service = await startServer(0);
  const base = serviceUrl(service);
  try {
    const profile = await api(base, '/api/profiles', 'POST', { displayName: '备选分组', accountId: '009945' });
    const profileId = profile.json.activeProfileId;
    const catalog = makeCatalog('A', 'B-A');
    const [a, b] = catalog.rows;
    catalog.rows.push({ ...a, teachingClassId: 'A1', teachingPlace: b.teachingPlace }, { ...a, teachingClassId: 'A2' });
    catalog.rows.push({ ...a, courseNumber: 'C3', teachingClassId: 'C3' });
    catalog.total = catalog.rows.length;
    await api(base, '/api/catalogs/import', 'POST', { profileId, payload: catalog, confirm: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(8000);
    page.on('dialog', dialog => dialog.accept());
    await page.goto(base);
    await page.click('#openCatalogsButton');
    const check = id => page.check('input[data-cat-row*="|' + id + '|"]');
    await check(a.teachingClassId);
    await check(b.teachingClassId);
    await check('A2');
    await check('A1');
    await page.evaluate(async () => {
      const ui = window.jnuWorkbench;
      const { targets } = ui.checkedCatalogTargets();
      const draft = ui.newPresetDraftObject(targets);
      draft.batchCode = targets.find(t => t.batchCode)?.batchCode || '';
      await ui.openPresetsPage(draft, true);
    });
    await page.waitForSelector('#presetEditorBox #presetNameInput');
    assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.activePresetDraft.targets.map(x => [x.teachingClassId, x.mode])),
      [['TC-A-1', 'grab'], ['TC-A-2', 'grab'], ['A2', 'grab'], ['A1', 'grab']], '新投入目标默认定时抢课并按勾选顺序排列');
    const rows = page.locator('.preset-target-row');
    await rows.nth(2).locator('.plan-role select').selectOption({ label: '备选 → 目录示例乙 · TC-A-2' });
    await rows.nth(3).locator('.plan-role select').selectOption({ label: '备选 → 目录示例乙 · TC-A-2' });
    assert.equal(await page.locator('.preset-target-row.plan-fallback').count(), 2);
    assert.ok(await page.isEnabled('[data-preset-mode="2"]'));
    assert.equal(await page.inputValue('#presetTermInput'), catalog.term, '未保存草稿学期已按勾选目录自动带出');
    await page.fill('#presetStartInput', '2030-01-01T10:00');
    await page.fill('#presetNameInput', '备选组合');
    await page.click('#presetSaveButton');
    await page.waitForFunction(() => window.jnuWorkbench.activePresetDraft?.presetId);
    const id = await page.evaluate(() => window.jnuWorkbench.activePresetDraft.presetId);
    const exported = (await api(base, '/api/presets/' + id + '/export')).json.preset;
    assert.equal(exported.schemaVersion, 2);
    assert.deepEqual(exported.targets.map(t => t.teachingClassId), ['TC-A-1', 'TC-A-2', 'A2', 'A1']);
    assert.deepEqual(exported.targets.map(t => t.fallbackForOrder), [undefined, undefined, 2, 2]);
    const imported = await api(base, '/api/presets/import', 'POST', { profileId, payload: exported, confirm: true });
    await page.reload();
    await page.click('#openPresetsNavButton');
    await page.selectOption('#presetListBox', imported.json.presetId);
    assert.equal(await page.locator('.preset-target-row.plan-fallback').count(), 2);
    await page.click('#presetTimetableButton');
    await page.waitForSelector('#timetableView .tt-block');
    assert.equal(await page.isChecked('#timetablePrimaryOnly'), true);
    assert.equal(await page.locator('.tt-block').count(), 2);
    assert.equal(await page.locator('.tt-conflict-item').count(), 0);
    assert.equal(await page.innerText('[data-stat="credits"]'), '首选总学分 4 分');
    await page.uncheck('#timetablePrimaryOnly');
    assert.equal(await page.locator('.tt-block').count(), 4);
    assert.equal(await page.innerText('[data-stat="credits"]'), '首选总学分 4 分');
    await page.click('#closeTimetableButton');
    await page.click('#presetApplyButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 4);
    const courses = service.agent.store.state.courses;
    const primary = courses.find(c => c.teachingClassId === 'TC-A-2');
    const first = courses.find(c => c.teachingClassId === 'A2');
    const second = courses.find(c => c.teachingClassId === 'A1');
    assert.deepEqual(primary.fallbackIds, [first.id, second.id]);
    assert.deepEqual([first.fallbackFor, first.fallbackRank, second.fallbackRank], [primary.id, 1, 2]);
    const appointmentIds = targets => page.evaluate(presetDraft =>
      window.jnuWorkbench.appointmentTaskIds({ presetDraft }), { ...exported, targets });
    assert.deepEqual(await appointmentIds(exported.targets), courses.map(c => c.id));
    assert.deepEqual(await appointmentIds(exported.targets.slice(0, -1)), []);
    assert.deepEqual(await appointmentIds([{ ...exported.targets[2], fallbackForOrder: undefined }]), []);
    await page.reload();
    await page.check('[data-select-id="' + first.id + '"]');
    await page.click('#grabSelectedToPresetButton');
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    await page.click('#kcPopconfirm .kc-pc-confirm');
    await page.waitForSelector('#mergePresetConfirmButton');
    await page.click('#mergePresetConfirmButton');
    assert.equal(await page.locator('.preset-target-row.plan-fallback').count(), 2);
    await page.click('#openCatalogsButton');
    await page.waitForFunction(pid => [...document.querySelectorAll('#catalogPresetSelect option')].some(o => o.value === pid), id);
    await page.selectOption('#catalogPresetSelect', id);
    await check('C3');
    await page.click('#addCheckedCatalogRowsButton');
    await page.locator('#toast', { hasText: /已加入预设/ }).waitFor();
    const appended = (await api(base, '/api/presets')).json.items.find(p => p.presetId === id);
    assert.deepEqual(appended.targets.map(t => t.teachingClassId), ['TC-A-1', 'TC-A-2', 'A2', 'A1', 'C3']);
    assert.equal(appended.targets[4].fallbackForOrder, undefined, '已有 v2 预设追加新首选');
    assert.equal(appended.targets[4].mode, 'grab');
  } finally {
    await browser.close();
    await service.shutdown();
  }
});


test('勾选直接投入已有预设：不完整目录原生确认、沿用学期时间、去重与改名重开', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  const service = await startServer(0);
  const base = serviceUrl(service);
  try {
    const profile = await api(base, '/api/profiles', 'POST', { displayName: '直投测试人', accountId: '009931' });
    const profileId = profile.json.activeProfileId;
    const cat = makeCatalog('A', 'B-A', false);
    await api(base, '/api/catalogs/import', 'POST', { profileId, payload: cat, confirm: true });
    const target = { ...makeCatalog('B', 'B-B').rows[0], mode: 'snip' };
    const presetStart = '2030-01-02T01:00:00.000Z';
    const saved = await api(base, '/api/presets', 'POST', { profileId, preset: {
      kind: 'selection-preset', schemaVersion: 1, name: '原预设', term: cat.term, batchCode: 'B-B', startAt: presetStart, targets: [target],
    } });
    const presetId = saved.json.preset.presetId;
    const readPreset = async () => (await api(base, '/api/presets')).json.items.find(p => p.presetId === presetId);
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(base);
    await page.click('#openCatalogsButton');
    await page.check('input[data-cat-row*="|TC-A-1|"]');
    assert.equal(await page.inputValue('#catalogPresetSelect'), '', '初始下拉为「新建预设」（值为空）');
    assert.equal(await page.locator('#catalogPresetSelect option').first().innerText(), '新建预设');
    assert.equal((await page.locator('#addCheckedCatalogRowsButton').innerText()).trim(), '加入预设');
    await page.selectOption('#catalogPresetSelect', presetId);
    await page.click('#addCheckedCatalogRowsButton');
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    assert.match(await page.textContent('#kcPopconfirm'), /不完整目录/);
    await page.click('#kcPopconfirm .kc-pc-cancel');
    await page.waitForSelector('#kcPopconfirm[hidden]', { state: 'attached' });
    assert.equal((await readPreset()).targets.length, 1, '取消不完整目录确认不写盘');
    await page.click('#addCheckedCatalogRowsButton');
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    assert.match(await page.textContent('#kcPopconfirm'), /不完整目录/);
    const invested = page.waitForResponse(r => r.url() === base + '/api/presets/' + presetId && r.request().method() === 'PUT');
    await page.click('#kcPopconfirm .kc-pc-confirm');
    assert.equal((await invested).ok(), true);
    await page.locator('#toast', { hasText: /已加入预设/ }).waitFor();
    const investedPreset = await readPreset();
    assert.deepEqual(investedPreset.targets.map(t => [t.teachingClassId, t.mode]), [['TC-B-1', 'snip'], ['TC-A-1', 'grab']]);
    assert.equal(investedPreset.targets[1].catalogComplete, false);
    assert.equal(investedPreset.targets[1].catalogConfirmed, true);
    assert.equal(investedPreset.term, cat.term);
    assert.equal(new Date(investedPreset.startAt).getTime(), new Date(presetStart).getTime(), '沿用已有预设开抢时间');
    await page.check('input[data-cat-row*="|TC-A-1|"]');
    await page.click('#addCheckedCatalogRowsButton');
    await page.locator('#toast', { hasText: /已在预设中|重复/ }).waitFor();
    assert.equal((await readPreset()).targets.length, 2, '重复教学班不重复写入');
    await page.waitForSelector('#pane2 #presetsPage #presetEditorBox');
    await page.waitForSelector('#presetEditorBox #presetNameInput');
    assert.equal(await page.locator('.preset-target-row').count(), 2);
    await page.click('#presetTimetableButton');
    await page.waitForSelector('#timetableView .tt-block');
    assert.equal(await page.locator('#timetableView .tt-block').count(), 2);
    await page.click('#closeTimetableButton');
    assert.equal((await readPreset()).targets.length, 2);
    await page.fill('#presetNameInput', '改名后');
    await page.click('#presetSaveButton');
    await page.locator('#toast', { hasText: '预设已保存' }).waitFor();
    await page.reload();
    await page.click('#openPresetsNavButton');
    await page.selectOption('#presetListBox', presetId);
    assert.equal(await page.inputValue('#presetNameInput'), '改名后');
    assert.equal(await page.locator('.preset-target-row').count(), 2);
    await page.click('[data-preset-remove="1"]');
    assert.equal(await page.locator('.preset-target-row').count(), 1);
    assert.equal((await readPreset()).targets.length, 2, '未保存前原预设不变');
    await page.click('#presetSaveButton');
    await page.locator('#toast', { hasText: '预设已保存' }).waitFor();
    assert.deepEqual((await readPreset()).targets.map(t => t.teachingClassId), ['TC-B-1']);
  } finally {
    await browser.close();
    await service.shutdown();
  }
});


test('目录勾选加入预设：新建直建推断学期、下拉往返选择、按档案记忆、跨学期阻止与同预设去重', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  const service = await startServer(0);
  const base = serviceUrl(service);
  try {
    const profile = await api(base, '/api/profiles', 'POST', { displayName: '直投回归测试', accountId: '009947' });
    const profileId = profile.json.activeProfileId;
    const cat = makeCatalog('A', 'B-A');
    await api(base, '/api/catalogs/import', 'POST', { profileId, payload: cat, confirm: true });
    const olderTerm = '2026-2027-1';
    const olderStart = '2030-01-02T01:00:00.000Z';
    const olderSaved = await api(base, '/api/presets', 'POST', { profileId, preset: {
      kind: 'selection-preset', schemaVersion: 1, name: '旧学期预设', term: olderTerm, batchCode: 'B-B', startAt: olderStart,
      targets: [{ ...makeCatalog('B', 'B-B').rows[0], term: olderTerm, mode: 'snip' }],
    } });
    const olderId = olderSaved.json.preset.presetId;
    const sameStart = '2030-01-03T02:00:00.000Z';
    const sameTarget = { ...makeCatalog('C', 'B-C').rows[0], term: cat.term, mode: 'snip' };
    const sameSaved = await api(base, '/api/presets', 'POST', { profileId, preset: {
      kind: 'selection-preset', schemaVersion: 1, name: '同学期预设', term: cat.term, batchCode: 'B-C', startAt: sameStart, targets: [sameTarget],
    } });
    const sameId = sameSaved.json.preset.presetId;
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(base);
    await page.click('#openCatalogsButton');
    await page.waitForFunction(([a, b]) => {
      const vals = [...document.querySelectorAll('#catalogPresetSelect option')].map(o => o.value);
      return vals.includes(a) && vals.includes(b);
    }, [olderId, sameId]);
    assert.equal(await page.locator('#catalogBasketBox, .basket-item, #basketModeSelect, #basketStartInput, #basketTermInput').count(), 0, '目标篮界面与旧控件已移除');
    assert.equal(await page.inputValue('#catalogPresetSelect'), '', '未选择时值为空，对应「新建预设」');
    assert.equal(await page.locator('#catalogPresetSelect option').first().innerText(), '新建预设');
    assert.equal((await page.locator('#addCheckedCatalogRowsButton').innerText()).trim(), '加入预设');
    assert.equal(await page.locator('#catalogPresetSelect + #addCheckedCatalogRowsButton').count(), 1);
    await page.check('input[data-cat-row*="|TC-A-1|"]');
    const beforeCreate = (await api(base, '/api/presets')).json.items.length;
    const postCreate = page.waitForResponse(r => r.url().endsWith('/api/presets') && r.request().method() === 'POST');
    await page.click('#addCheckedCatalogRowsButton');
    assert.equal((await postCreate).ok(), true, '选「新建预设」直接投递新建，不弹中转对话框');
    await page.locator('#toast', { hasText: /已新建预设/ }).waitFor();
    assert.equal((await api(base, '/api/presets')).json.items.length, beforeCreate + 1);
    const createdId = await page.evaluate(() => window.jnuWorkbench.catalogPresetId);
    const created = (await api(base, '/api/presets')).json.items.find(p => p.presetId === createdId);
    assert.ok(created);
    assert.equal(created.term, cat.term);
    assert.equal(created.startAt, null, '新预设不猜开抢时间');
    assert.equal(created.targets[0].mode, 'grab');
    assert.equal(await page.inputValue('#catalogPresetSelect'), created.presetId);
    assert.equal(await page.inputValue('#presetTermInput'), cat.term, '保存后回显后端推断学期');
    await page.selectOption('#catalogPresetSelect', olderId);
    assert.equal(await page.inputValue('#catalogPresetSelect'), olderId, '下拉可切到已有预设');
    await page.selectOption('#catalogPresetSelect', '');
    assert.equal(await page.inputValue('#catalogPresetSelect'), '', '下拉可切回「新建预设」');
    const selCreated = page.waitForResponse(r => r.url().endsWith('/api/presets/selection/current') && r.request().method() === 'PUT' && r.request().postDataJSON()?.presetId === created.presetId);
    await page.selectOption('#catalogPresetSelect', created.presetId);
    await selCreated;
    await page.reload();
    await page.click('#openCatalogsButton');
    await page.waitForFunction(([a, b]) => {
      const vals = [...document.querySelectorAll('#catalogPresetSelect option')].map(o => o.value);
      return vals.includes(a) && vals.includes(b);
    }, [olderId, sameId]);
    await page.check('input[data-cat-row*="|TC-A-1|"]');
    const selOlder = page.waitForResponse(r => r.url() === base + '/api/presets/selection/current' && r.request().method() === 'PUT');
    await page.selectOption('#catalogPresetSelect', olderId);
    await selOlder;
    await page.click('#addCheckedCatalogRowsButton');
    await page.locator('#toast', { hasText: /学期不一致/ }).waitFor();
    assert.equal((await api(base, '/api/presets')).json.items.find(p => p.presetId === olderId).targets.length, 1, '跨学期不写盘');
    const selSame = page.waitForResponse(r => r.url() === base + '/api/presets/selection/current' && r.request().method() === 'PUT');
    await page.selectOption('#catalogPresetSelect', sameId);
    await selSame;
    await page.click('#splitViewButton');
    await page.click('#pane2 .pane-head');
    await page.click('#openPresetsNavButton');
    await page.waitForSelector('#presetsPage #presetNameInput');
    await page.fill('#presetNameInput', '同学期未保存改名');
    await page.uncheck('#presetSelectAll');
    const invested = page.waitForResponse(r => r.url() === base + '/api/presets/' + sameId && r.request().method() === 'PUT');
    await page.click('#addCheckedCatalogRowsButton');
    assert.equal((await invested).ok(), true);
    await page.locator('#toast', { hasText: /已加入预设/ }).waitFor();
    const merged = (await api(base, '/api/presets')).json.items.find(p => p.presetId === sameId);
    assert.equal(merged.name, '同学期预设');
    assert.equal(await page.inputValue('#pane2 #presetsPage #presetNameInput'), '同学期未保存改名');
    assert.equal(await page.locator('#pane2 .preset-target-row').count(), 2);
    assert.equal(await page.locator('#presetTargetsBody input[data-preset-select]').first().isChecked(), false);
    assert.deepEqual(merged.targets.map(t => [t.teachingClassId, t.mode]), [[sameTarget.teachingClassId, 'snip'], ['TC-A-1', 'grab']]);
    assert.equal(merged.term, cat.term);
    assert.equal(new Date(merged.startAt).getTime(), new Date(sameStart).getTime(), '已有预设沿用自身开抢时间');
    await page.check('input[data-cat-row*="|TC-A-1|"]');
    await page.click('#addCheckedCatalogRowsButton');
    await page.locator('#toast', { hasText: /已在预设中|重复/ }).waitFor();
    assert.equal((await api(base, '/api/presets')).json.items.find(p => p.presetId === sameId).targets.length, 2, '重复教学班去重');
    await page.reload();
    await page.click('#openCatalogsButton');
    await page.waitForFunction(id => document.querySelector('#catalogPresetSelect')?.value === id, sameId);
    await page.click('#openPresetsNavButton');
    await page.waitForSelector('#presetEditorBox #presetNameInput');
    assert.equal(await page.inputValue('#presetNameInput'), '同学期预设');
    assert.equal(await page.locator('.preset-target-row').count(), 2);
  } finally {
    await browser.close();
    await service.shutdown();
  }
});


test('课表在工作台和离线文件中按周查看、打印，预览保留草稿并隔离档案', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  const service = await startServer(0);
  const base = serviceUrl(service);
  try {
    const profile = await api(base, '/api/profiles', 'POST', { displayName: '课表隔离测试人', accountId: '009939' });
    service.agent.runtime.login = 'ok';
    const profileId = profile.json.activeProfileId;
    const cat = makeCatalog('A', 'B-A');
    let schoolCredits = { ok: true, creditTerm: '2026-2027学年 第二学期', termCredits: null, termCreditLimit: 22, limits: [22, 0] };
    t.mock.method(service.agent, 'readTermCredits', async () => schoolCredits);
    cat.rows[0].teachingPlace = '1-16周(单) 星期一 第1节-第2节 虚构楼201';
    await api(base, '/api/catalogs/import', 'POST', { profileId, payload: cat, confirm: true });
    const title = '测试课</script><script>window.injected=true</script>';
    service.agent.knownSelectedRows = [{ ...cat.rows[0], courseName: title, teachingPlace: '' }];
    const olderTerm = '2026-2027-1';
    const earlier = { ...makeCatalog('B', 'B-B').rows[0], term: olderTerm, mode: 'snip', courseName: '上学期预设' };
    const savedPreset = await api(base, '/api/presets', 'POST', { profileId, preset: {
      kind: 'selection-preset', schemaVersion: 1, term: olderTerm, batchCode: 'B-B', name: '早期预设', targets: [earlier],
    } });
    const presetId = savedPreset.json.preset.presetId;
    await api(base, '/api/courses/batch-add', 'POST', { profileId, tasks: [{
      mode: 'snip', courseNumber: 'X123', teachingClassId: 'CLASS-X', term: olderTerm, batchCode: 'B-B',
      courseName: '上学期任务', place: '1-8周 周五 第2节 A101',
    }] });
    const page = await browser.newPage({ viewport: { width: 980, height: 680 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    await page.click('#workspaceNav [aria-controls="catalogPage"]');
    await page.click('#openCreditsButton');
    await page.waitForFunction(() => document.querySelector('#termCreditLimit')?.value === '22');
    assert.equal(await page.inputValue('#creditTerm'), '2026-2027-2');
    assert.equal(await page.inputValue('#termCredits'), '');
    assert.match(await page.innerText('#termCreditReadStatus'), /22、0/);
    await page.fill('#termCredits', '21.25');
    await page.click('#saveCreditsButton');
    await page.waitForSelector('#saveCreditsButton', { state: 'detached' });
    await page.waitForSelector('#termCreditChip');
    await page.click('#openTimetableNavButton');
    await page.waitForSelector('#timetableView .tt-block');
    const budget = page.locator('[data-stat="budget"]');
    assert.match(await budget.innerText(), /21\.25 \/ 22.*剩余 0\.75/);
    assert.match(await page.innerText('.tt-block'), /虚构楼201/);
    assert.equal(await page.locator('#timetableTerm, #readSchoolTimetable, #timetablePage input[value="past"], #timetablePage input[value="preset"], #timetablePage input[value="tasks"], #timetablePage input[value="selected"], #timetablePage .schedule-filters').count(), 0, '课表页无学校读取、学期下拉、过往学期和各来源勾选控件');
    await page.selectOption('#timetablePreset', presetId);
    await page.locator('.tt-b-name', { hasText: '上学期预设' }).waitFor();
    assert.ok((await page.textContent('#timetablePrintTitle')).includes(olderTerm), '选中上学期预设后显示预设所在学期');
    assert.equal(await page.locator('#timetablePage #readTimetableCredits').count(), 0, '课表页不再单独读取学分，统一沿用目录核对保存的学分');
    assert.match(await budget.innerText(), /未设置/);
    assert.deepEqual((await page.locator('.tt-b-name').allTextContents()).sort(), ['上学期预设'], '下拉选定预设后直接替换为该预设课表');
    await page.click('#localTimetableButton');
    await page.locator('.tt-block', { hasText: '虚构楼201' }).waitFor();
    assert.equal(await page.inputValue('#timetablePreset'), '');
    assert.equal(await page.isChecked('#timetablePrimaryOnly'), false, '只看首选被按钮取消勾选');
    for (const [width, height] of [[1280, 860], [1366, 768], [980, 600], [980, 680]]) {
      await page.setViewportSize({ width, height });
      const fits = await page.evaluate(() => {
        const pane = document.querySelector('.schedule-scroll');
        const last = document.querySelectorAll('.tt-period-slot')[11];
        return last.getBoundingClientRect().bottom <= pane.getBoundingClientRect().bottom && pane.scrollWidth <= pane.clientWidth;
      });
      assert.ok(fits, width + '×' + height + ' 首屏完整显示 12 节、七天');
    }
    await page.selectOption('#timetableWeek', '2');
    assert.equal(await page.locator('.tt-block').count(), 0);
    assert.match(await budget.innerText(), /21\.25 \/ 22/);
    await page.selectOption('#timetableWeek', '1');
    const download = page.waitForEvent('download');
    await page.click('#exportTimetableButton');
    const file = await download;
    assert.match(file.suggestedFilename(), /\.html$/);
    const saved = path.join(runtimeDir, file.suggestedFilename());
    await file.saveAs(saved);
    const html = fs.readFileSync(saved, 'utf8');
    for (const excluded of ['009939', '课表隔离测试人', '目录示例乙', '上学期任务', '上学期预设']) {
      assert.ok(!html.includes(excluded) && !html.includes(encodeURIComponent(excluded)));
    }
    const offline = await browser.newPage({ offline: true });
    offline.on('pageerror', error => errors.push(error.message));
    offline.setDefaultTimeout(5000);
    await offline.goto(require('node:url').pathToFileURL(saved).href);
    assert.deepEqual(errors, []);
    assert.equal(await offline.evaluate(() => window.injected), undefined);
    assert.equal(await offline.textContent('.tt-b-name'), title);
    assert.match(await offline.innerText('[data-stat="budget"]'), /21\.25 \/ 22/);
    await offline.selectOption('select', '2');
    assert.equal(await offline.locator('.tt-block').count(), 0);
    for (const tab of [page, offline]) {
      await tab.evaluate(() => { window.print = () => { window.printRequested = true; }; });
      await tab.getByRole('button', { name: '打印课表' }).click();
      assert.equal(await tab.evaluate(() => window.printRequested), true);
      await tab.emulateMedia({ media: 'print' });
      assert.equal(await tab.locator('.tt-grid-card').isVisible(), true);
      assert.equal(await tab.locator('#workspaceNav').isVisible(), false);
      assert.ok((await tab.pdf({ preferCSSPageSize: true })).length > 2000);
      await tab.emulateMedia({ media: 'screen' });
    }
    await page.click('#closeTimetableButton');
    await page.click('#openCatalogsButton');
    await page.check('input[data-cat-row*="|B-A|"] >> nth=1');
    await page.evaluate(async () => {
      const ui = window.jnuWorkbench;
      const { targets } = ui.checkedCatalogTargets();
      const draft = ui.newPresetDraftObject(targets);
      draft.batchCode = targets.find(t => t.batchCode)?.batchCode || '';
      await ui.openPresetsPage(draft, true);
    });
    await page.waitForSelector('#presetEditorBox #presetNameInput');
    await page.fill('#presetNameInput', '未保存的组合');
    await page.uncheck('#presetSelectAll');
    await page.getByRole('button', { name: '按此预设预约' }).click();
    await page.getByRole('button', { name: '返回预设' }).click();
    assert.equal(await page.inputValue('#presetNameInput'), '未保存的组合');
    assert.equal(await page.isChecked('#presetSelectAll'), false);
    await page.click('#presetTimetableButton');
    assert.equal(await page.textContent('.tt-b-name'), '目录示例乙');
    assert.match(await budget.innerText(), /23\.25 \/ 22.*超出 1\.25/);
    assert.equal(await page.locator('#timetableView .tt-block').count(), 1, '预设预览只显示草稿课程');
    await page.click('#closeTimetableButton');
    await page.click('#presetTimetableButton');
    assert.match(await budget.innerText(), /23\.25 \/ 22.*超出 1\.25/);
    schoolCredits = { ok: true, creditTerm: '2026-2027学年 第2学期', termCredits: 20, termCreditLimit: 22, limits: [22] };
    await api(base, '/api/settings', 'PATCH', { profileId, dryRun: true, snipMinSeconds: 20, snipMaxSeconds: 30, creditTerm: cat.term, termCredits: 20, termCreditLimit: 22 });
    await page.evaluate(() => window.jnuWorkbench.timetable?.refresh?.());
    await page.locator('[data-stat="budget"]', { hasText: '已达上限' }).waitFor();
    assert.equal(service.agent.store.state.settings.termCredits, 20, '课表预算读取已保存的学分设置');
    assert.equal(await page.textContent('.tt-b-name'), '目录示例乙');
    await page.click('#closeTimetableButton');
    assert.equal(await page.inputValue('#presetNameInput'), '未保存的组合');
    await page.click('#presetTimetableButton');
    await api(base, '/api/profiles/activate', 'POST', { profileId: null });
    await page.waitForFunction(() => window.jnuWorkbench.state.activeProfileId === null);
    assert.equal(await page.locator('#timetableView .tt-block').count(), 0);
    assert.equal(await page.locator('#presetNameInput').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    service.agent.knownSelectedRows = [];
    await service.shutdown();
  }
});

function serviceUrl(service) {
  return `http://127.0.0.1:${service.port}`;
}

test('不完整目录目标保留 catalogComplete；仅确认后标记 catalogConfirmed 并允许应用', async () => {
  const ui = createWorkbench({ document: {}, window: {}, Rules });
  const item = {
    courseNumber: 'C500', courseName: '不完整来源虚构课', credits: 2, teachingClassId: 'TC500',
    testTeachingClassId: '', teacherName: '虚构教师', teachingPlace: '1-16周 星期一 第1节-第2节',
    term: 'T-2026', batchCode: 'B-SIM', teachingClassType: 'TJKC', queryType: 'TJKC', submitType: 'TJKC',
    campus: '2', isMajor: '1', beginTime: '2026-12-29 10:00:00', endTime: '2026-12-29T12:00:00+08:00',
    serverTime: '2026-12-24T19:00:00Z', canSelect: true, isConflict: false, timeOk: true,
    catalogComplete: false, testClasses: [], hasTest: false,
  };
  addCheckedCatalogMeta(ui, item, { term: 'T-2026', batchCode: 'B-SIM', complete: false, rows: [item] });
  const picked = ui.checkedCatalogTargets();
  assert.equal(picked.targets.length, 1);
  const target = picked.targets[0];
  assert.equal(target.catalogComplete, false);
  assert.notEqual(target.catalogConfirmed, true, '调用方确认前不得标记 catalogConfirmed');

  const draft = ui.newPresetDraftObject([{ ...target, order: 1, mode: 'snip', catalogConfirmed: true }]);
  draft.name = '不完整已确认预设';
  draft.term = 'T-2026';
  draft.batchCode = 'B-SIM';
  const payload = ui.buildPresetPayload(draft);
  assert.equal(payload.targets[0].catalogComplete, false);
  assert.equal(payload.targets[0].catalogConfirmed, true);

  const unconfirmedDraft = {
    schemaVersion: 1, kind: 'selection-preset', name: '不完整未确认预设', term: 'T-2026', batchCode: 'B-SIM', startAt: null,
    targets: [{ ...item, order: 1, mode: 'snip', catalogConfirmed: false }],
  };
  ui.collectPresetDraftFromDom = () => unconfirmedDraft;
  const presetMessages = [];
  ui.showPresetMsg = (text, isError) => presetMessages.push({ text, isError });
  ui.state = { activeProfileId: null, completed: [] };
  await ui.applyPresetToTasks();
  assert.equal(presetMessages.length, 1);
  assert.equal(presetMessages[0].isError, true);
  assert.match(presetMessages[0].text, /不完整目录/);
});

test('常用选班字段前端闭环：勾选目标/预设保留字段与预检标记，缺失值安全，开始时间留空继承 beginTime', () => {
  const ui = createWorkbench({ document: {}, window: {}, Rules });
  ui.toast = () => {};
  const place = '1-16周 星期一 第1节-第2节';
  const base = {
    courseNumber: 'C100', courseName: '虚构课程甲', credits: 2, teachingClassId: 'TC100', testTeachingClassId: '',
    term: 'T-2026', batchCode: 'B-SIM', teachingClassType: 'FXKC', teachingPlace: place,
    teacherName: '虚构教师', testClasses: [], hasTest: false, canSelect: true, isConflict: false,
    timeOk: true, catalogComplete: true,
  };
  const cat = { term: 'T-2026', batchCode: 'B-SIM', complete: true };
  addCheckedCatalogMeta(ui, { ...base, campus: '2', isMajor: '0', beginTime: '2026-12-29 10:00:00', endTime: '2026-12-29T12:00:00+08:00', serverTime: '2026-12-24T19:00:00Z' }, cat);
  addCheckedCatalogMeta(ui, { ...base, courseNumber: 'C101', teachingClassId: 'TC101', teachingPlace: '1-16周 星期二 第3节-第4节', campus: '', isMajor: '', beginTime: '', endTime: '', serverTime: '' }, cat);
  const targets = ui.checkedCatalogTargets().targets;
  assert.ok(targets && targets.length === 2);
  assert.equal(targets[0].campus, '2');
  assert.equal(targets[0].isMajor, '0');
  assert.equal(targets[0].beginTime, '2026-12-29 10:00:00');
  assert.equal(targets[0].endTime, '2026-12-29T12:00:00+08:00');
  assert.equal(targets[0].serverTime, '2026-12-24T19:00:00Z');
  assert.ok(!targets[1].campus);
  assert.equal(targets[1].isMajor, '0');
  assert.ok(!targets[1].beginTime);
  assert.ok(!targets[1].endTime);
  assert.ok(!targets[1].serverTime);

  const draft = ui.newPresetDraftObject([
    { order: 1, mode: 'grab', ...base, campus: '2', isMajor: '0', beginTime: '2026-12-29 10:00:00', endTime: '2026-12-29T12:00:00+08:00', serverTime: '2026-12-24T19:00:00Z', isConflict: true, canSelect: false, catalogComplete: false },
  ]);
  draft.name = '虚构字段预设';
  draft.term = 'T-2026';
  draft.batchCode = 'B-SIM';
  draft._startLocal = '';
  const payload = ui.buildPresetPayload(draft);
  assert.equal(payload.campus, '2');
  assert.equal(payload.isMajor, '0');
  assert.equal(payload.beginTime, '2026-12-29 10:00:00');
  assert.equal(payload.endTime, '2026-12-29T12:00:00+08:00');
  assert.equal(payload.serverTime, '2026-12-24T19:00:00Z');
  assert.equal(payload.targets[0].isConflict, true);
  assert.equal(payload.targets[0].canSelect, false);
  assert.equal(payload.targets[0].catalogComplete, false);
  assert.equal(payload.targets[0].beginTime, '2026-12-29 10:00:00');

  const preset = { batchCode: 'B-SIM', startAt: null, beginTime: '', targets: [] };
  assert.equal(ui.resolvePresetTargetStartIso(preset, { batchCode: 'B-SIM', beginTime: '2026-12-29 10:00:00' }), '2026-12-29T02:00:00.000Z');
  assert.equal(ui.resolvePresetTargetStartIso(preset, { batchCode: 'B-SIM', beginTime: '2026-12-29T10:00:00+08:00' }), '2026-12-29T02:00:00.000Z');
  assert.equal(ui.resolvePresetTargetStartIso({ ...preset, startAt: '2026-12-30T04:00:00Z' }, { beginTime: '2026-12-29 10:00:00' }), '2026-12-30T04:00:00.000Z');
  assert.equal(ui.resolvePresetTargetStartIso(preset, { beginTime: '' }), null);
});

test('应用跨批次预设只继承所属批次的时间和校区，缺少开抢时间时整批提示', async () => {
  const requests = [];
  const ui = createWorkbench({ document: {}, window: {}, Rules, fetchImpl: async (url, options) => {
    requests.push(JSON.parse(options.body).tasks);
    return Response.json({ ok: true });
  } });
  const a = { courseNumber: 'C1', teachingClassId: 'F1', mode: 'grab', batchCode: 'A', campus: '1',
    beginTime: '2026-12-29 10:00:00', endTime: '2026-12-29 11:00:00' };
  const b = { courseNumber: 'C2', teachingClassId: 'F2', mode: 'grab', batchCode: 'B' };
  const draft = { term: '2026-2027-2', batchCode: 'A', targets: [a, b] };
  let message;
  ui.collectPresetDraftFromDom = () => draft;
  ui.showPresetMsg = text => { message = text; };
  ui.applyBackendResult = async () => true;
  ui.toast = () => {};
  ui.liveCatalogContext = { batches: [{ code: 'B', campus: '2', beginTime: '2026-12-29 14:00:00', endTime: '2026-12-29 15:00:00' }] };
  await ui.applyPresetToTasks();
  assert.deepEqual(requests[0].map(t => [t.startAt, t.beginTime, t.endTime, t.campus]), [
    ['2026-12-29T02:00:00.000Z', a.beginTime, a.endTime, '1'],
    ['2026-12-29T06:00:00.000Z', '2026-12-29 14:00:00', '2026-12-29 15:00:00', '2'],
  ]);
  ui.liveCatalogContext = null;
  ui.localCatalogs = [{ ...a, term: '2026-2027-1', batchCode: 'B' }];
  await ui.applyPresetToTasks();
  assert.equal(requests.length, 1);
  assert.match(message, /开抢时间.*[\s\S]*F2/);
  draft.batchCode = 'B';
  assert.equal(ui.buildPresetPayload(draft).beginTime, '');
  draft.startAt = '2026-12-29T07:00:00.000Z';
  await ui.applyPresetToTasks();
  assert.equal(requests[1][1].startAt, draft.startAt);
  assert.equal(requests[1][1].endTime, '');
  ui.localCatalogs = [{ ...a, term: draft.term, batchCode: 'B' }];
  b.alreadySelected = true;
  ui.state = { syncedSelectionBatches: ['B'], selectedCourses: [b] };
  await ui.applyPresetToTasks();
  assert.equal(requests.length, 2, '完整同步仍有该班时拦截');
  ui.state.selectedCourses = [];
  await ui.applyPresetToTasks();
  assert.equal(requests.length, 3, '同步为空后旧预设的已选标记失效');
  assert.equal(requests[2][1].campus, '', '旧快照不能替缺少校区的目标指定校区');
});

test('完整同步后同批次的旧目录与完成历史退出已选预检，保留其它批次', () => {
  const ui = createWorkbench({ document: {}, window: {}, Rules });
  const course = { term: '2026-2027-2', courseNumber: 'C1', teachingClassId: 'F1', batchCode: 'B1', status: 'selected' };
  ui.state = { completed: [course, { ...course, batchCode: 'B2', teachingClassId: 'F2' }] };
  ui.localCatalogs = [{ term: course.term, batchCode: 'B1', rows: [{ teachingClassId: 'F3', alreadySelected: true }] }];
  assert.equal(ui.getSelectedCoursesFor().length, 3);
  ui.state.syncedSelectionBatches = ['B1'];
  ui.state.selectedCourses = [];
  assert.deepEqual(ui.getSelectedCoursesFor().map(c => c.teachingClassId), ['F2']);
  ui.state.selectedCourses.push({ ...course, teachingClassId: 'F4' });
  assert.deepEqual(ui.getSelectedCoursesFor().map(c => c.teachingClassId), ['F4', 'F2']);
});

test('已选课程不可投入预设并在应用预设时参与冲突预检', async () => {
  const ui = createWorkbench({ document: {}, window: {}, Rules });
  const messages = [];
  ui.toast = (message, isError) => messages.push({ message, isError });
  const selectedRow = Rules.normalizeCandidateRow({
    courseNumber: 'C200', courseName: '已选虚构课程', teachingClassId: 'TC200', teachingClassType: 'TJKC',
    campus: '2', isMajor: '1', selected: true, credit: 2, teachingPlace: '1-16周 星期一 第1节-第2节',
  });
  const key = 'T-2026|B-SIM|TC200|SRC|';
  ui._catKnownRows.set(key, { cand: selectedRow, cat: { batchCode: 'B-SIM', term: 'T-2026', complete: true }, source: { _local: true }, testId: '' });
  ui.catalogCheckedKeys.add(key);
  const picked = ui.checkedCatalogTargets();
  assert.equal(picked.targets.length, 0, '已选行不可投入预设');
  assert.ok(picked.skipped.some(n => /已选/.test(typeof n === 'string' ? n : JSON.stringify(n))), '应跳过已选课程并提示');

  const draft = {
    schemaVersion: 1, kind: 'selection-preset', name: '虚构冲突预检预设', term: 'T-2026', batchCode: 'B-SIM', startAt: null,
    targets: [{
      order: 1, mode: 'snip', courseNumber: 'C300', courseName: '虚构冲突课程', credits: 2,
      teachingClassId: 'TC300', testTeachingClassId: '', teachingClassType: 'TJKC', queryType: 'TJKC', submitType: 'TJKC',
      batchCode: 'B-SIM', term: 'T-2026', teachingPlace: '1-16周 星期一 第1节-第2节',
      campus: '2', isMajor: '1', isConflict: true, canSelect: false,
    }],
  };
  ui.collectPresetDraftFromDom = () => draft;
  ui.showPresetMsg = (text, isError) => messages.push({ preset: text, isError });
  ui.state = { activeProfileId: null, completed: [] };
  await ui.applyPresetToTasks();
  const blockedFlag = messages.filter(m => m.preset).map(m => m.preset).pop();
  assert.match(blockedFlag, /预检未通过/);
  assert.match(blockedFlag, /不可选|冲突/);
  assert.equal(messages.some(m => /应用预设失败/.test(m.preset || '')), false);

  messages.length = 0;
  draft.targets[0].isConflict = false;
  draft.targets[0].canSelect = true;
  draft.targets[0].courseNumber = 'C301';
  draft.targets[0].teachingClassId = 'TC301';
  draft.targets[0].teachingPlace = '1-16周 星期一 第2节-第3节';
  ui.state = {
    activeProfileId: null,
    completed: [{ status: 'selected', selectedAt: new Date().toISOString(), term: 'T-2026', courseNumber: 'C999', courseName: '已选虚构课程', teachingClassId: 'TC999', teachingPlace: '1-16周 星期一 第2节-第3节' }],
  };
  await ui.applyPresetToTasks();
  const blockedSelected = messages.filter(m => m.preset).map(m => m.preset).pop();
  assert.match(blockedSelected, /预检未通过/);
  assert.match(blockedSelected, /时间冲突/);
  assert.equal(messages.some(m => /应用预设失败/.test(m.preset || '')), false);
});

test('预设字段经后端规范化保存后可往返（含 ISO/北京时间、缺失值与布尔预检标记）', { timeout: 30_000 }, async () => {
  const service = await startServer(0);
  const base = serviceUrl(service);
  try {
    const created = await api(base, '/api/profiles', 'POST', { displayName: '字段往返测试人', accountId: '009102' });
    const profileId = created.json.activeProfileId || created.json.profile?.profileId;
    assert.ok(profileId);
    const target = {
      order: 1, mode: 'grab', courseNumber: 'C401', courseName: '虚构往返课', credits: 2,
      teachingClassId: 'TC401', testTeachingClassId: '', teachingClassType: 'TJKC', queryType: 'TJKC', submitType: 'TJKC',
      batchCode: 'B-ROUND', term: 'T-ROUND', teachingPlace: '1-16周 星期五 第5节-第6节',
      campus: '2', isMajor: '1', beginTime: '2026-12-29 10:00:00', endTime: '2026-12-29T12:00:00+08:00',
      serverTime: '2026-12-24T19:00:00Z', isConflict: true, canSelect: false, catalogComplete: false, catalogConfirmed: true,
    };
    const payload = {
      schemaVersion: 1, kind: 'selection-preset', name: '字段往返预设', term: 'T-ROUND', batchCode: 'B-ROUND',
      startAt: null, campus: '2', isMajor: '1', beginTime: '2026-12-29T02:00:00.000Z', endTime: '2026-12-29T12:00:00+08:00',
      serverTime: '2026-12-24 19:00:00', targets: [target],
    };
    const saved = await api(base, '/api/presets/import', 'POST', { profileId, payload, confirm: true });
    const row = saved.json.preset.targets[0];
    assert.equal(row.mode, 'grab');
    assert.equal(saved.json.preset.startAt, null);
    assert.equal(saved.json.preset.campus, '2');
    assert.equal(saved.json.preset.isMajor, '1');
    assert.equal(saved.json.preset.beginTime, '2026-12-29T02:00:00.000Z');
    assert.equal(saved.json.preset.serverTime, '2026-12-24 19:00:00');
    assert.equal(row.campus, '2');
    assert.equal(row.isMajor, '1');
    assert.equal(row.beginTime, '2026-12-29 10:00:00');
    assert.equal(row.endTime, '2026-12-29T12:00:00+08:00');
    assert.equal(row.serverTime, '2026-12-24T19:00:00Z');
    assert.equal(row.isConflict, true);
    assert.equal(row.canSelect, false);
    assert.equal(row.catalogComplete, false);
    assert.equal(row.catalogConfirmed, true);
    assert.equal(Rules.parseBeijingTime(row.beginTime), Date.parse('2026-12-29T02:00:00.000Z'));

    const legacy = JSON.parse(JSON.stringify(payload));
    legacy.name = '旧字段兼容预设';
    delete legacy.campus; delete legacy.isMajor; delete legacy.beginTime; delete legacy.endTime; delete legacy.serverTime;
    for (const key of ['campus', 'isMajor', 'beginTime', 'endTime', 'serverTime', 'isConflict', 'canSelect', 'catalogComplete', 'catalogConfirmed']) delete legacy.targets[0][key];
    const oldSaved = await api(base, '/api/presets/import', 'POST', { profileId, payload: legacy, confirm: true });
    assert.equal(oldSaved.json.preset.targets[0].campus, '');
    assert.equal(oldSaved.json.preset.targets[0].isMajor, '');
    assert.equal(oldSaved.json.preset.targets[0].beginTime, '');
    assert.equal(oldSaved.json.preset.targets[0].endTime, '');
    assert.equal(oldSaved.json.preset.targets[0].serverTime, '');
    assert.equal(oldSaved.json.preset.targets[0].catalogConfirmed, undefined);

    const added = await api(base, '/api/courses/batch-add', 'POST', { profileId, tasks: [{
      courseNumber: 'C500', teachingClassId: 'TC500', mode: 'snip',
      courseName: '不完整来源虚构课', catalogComplete: false, catalogConfirmed: true,
    }] });
    const storedTask = added.json.courses.find(c => c.courseNumber === 'C500' && c.teachingClassId === 'TC500');
    assert.ok(storedTask);
    assert.equal(storedTask.catalogComplete, false);
    assert.equal(storedTask.catalogConfirmed, true, '人工确认标记随任务持久化');
  } finally {
    await service.shutdown();
  }
});

test('预约重启恢复：未来预约重新分段定时，过期一秒也需本人确认', async () => {
  const { appointmentTestHooks } = require('../src/server');
  let service = await startServer(0);
  const originalStart = service.agent.start;
  let starts = 0;
  service.agent.start = async () => { starts += 1; };
  let nowMs = Date.now();
  const pending = new Map();
  let seq = 0;
  appointmentTestHooks.setClock({
    now: () => nowMs,
    setTimer: (fn, ms) => { const id = ++seq; pending.set(id, { fn, ms }); return id; },
    clearTimer: id => pending.delete(id),
  });

  try {
    const base = serviceUrl(service);
    const profile = await api(base, '/api/profiles', 'POST', { displayName: '预约重启可控时钟', accountId: '009913' });
    const profileId = profile.json.profile.profileId;
    const added = await api(base, '/api/courses/batch-add', 'POST', {
      profileId,
      tasks: [{ courseNumber: 'RSAPPT01', teachingClassId: 'TC-RSAPPT-1', mode: 'snip', courseName: '重启预约课' }],
    });
    const taskIds = [added.json.courses[0].id];
    const targetMs = nowMs + 2 * appointmentTestHooks.policy.segmentMaxMs;
    await api(base, '/api/appointment', 'POST', {
      profileId, taskIds, confirm: true, scheduledAt: new Date(targetMs).toISOString(),
    });
    await service.shutdown();
    assert.equal(pending.size, 0);
    service = await startServer(0);
    assert.equal(service.agent.store.state.appointment.status, 'scheduled', '重启时未来预约保持 scheduled');
    assert.equal(pending.size, 1, '重启恢复后重新挂载定时器');
    assert.equal(pending.values().next().value.ms, appointmentTestHooks.policy.segmentMaxMs, '长等待重启分段定时');

    // 模拟停机跨过预约时间后再次启动：只要已过 scheduledAt 就不在重启时自动补跑
    nowMs = targetMs + 1_000;
    await service.shutdown();
    service = await startServer(0);
    assert.equal(service.agent.store.state.appointment.status, 'expired-pending-confirm');
    assert.deepEqual(service.agent.store.state.appointment.taskIds, taskIds);
    assert.equal(pending.size, 0);
    assert.equal(starts, 0, '重启恢复对过期预约绝不自动补跑');
  } finally {
    appointmentTestHooks.resetClock();
    service.agent.start = originalStart;
    await service.shutdown();
  }
});

test('预设表用户四要素与实验班列按需显隐、980宽可用及保存重开（非课表）', { timeout: 60_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const restore = stubEngineLifecycle(service);
  let browser = null;
  t.after(async () => {
    if (browser) await browser.close().catch(() => {});
    restore();
    await service.shutdown().catch(() => {});
  });

  const p = await api(base, '/api/profiles', 'POST', { displayName: '虚构预设界面人', accountId: '007731' });
  const profileId = p.json.profile?.profileId || p.json.activeProfileId;
  const futureIso = new Date(Date.now() + 3600_000).toISOString();
  const timeP = '1-16周 星期二 第3节-第4节 番禺C303（虚构）';
  const timeF = '3-17周 星期四 第7节-第8节 番禺D202（虚构）';
  const timeB = '5-13周(双) 星期五 第9节-第10节 番禺E305（虚构）';
  await api(base, '/api/courses/batch-add', 'POST', {
    profileId,
    tasks: [
      { courseNumber: '02010015', courseName: '国际商务虚构', teacher: '虚构教师甲', teachingClassId: '2627206775', mode: 'grab', startAt: futureIso, credit: 2, term: '2026-2027-2', batchCode: 'B-UI', teachingClassType: 'FANKC', place: timeP, order: 1 },
      { courseNumber: '02010015', courseName: '国际商务备选甲', teacher: '张<三>&"师', teachingClassId: '2627206776', mode: 'grab', startAt: futureIso, credit: 2, term: '2026-2027-2', batchCode: 'B-UI', teachingClassType: 'FANKC', place: timeF, fallbackForOrder: 1, order: 2 },
      { courseNumber: '11020140', courseName: '组织理论虚构', teachingClassId: '2627206788', mode: 'snip', term: '2026-2027-2', batchCode: 'B-UI', teachingClassType: 'FANKC', place: timeB, order: 3 },
    ],
  });

  browser = await launchEdge(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 980, height: 860 } });
  page.setDefaultTimeout(8000);
  page.on('dialog', d => d.accept());
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));
  await page.addInitScript(() => {
    window.__unhandled = [];
    window.addEventListener('unhandledrejection', e => window.__unhandled.push(String(e.reason && e.reason.message || e.reason)));
  });

  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.length === 3);
  await page.click('#openPresetsNavButton');
  await page.click('#presetNewButton');
  await page.getByRole('button', { name: '从当前任务导入目标', exact: true }).click();
  assert.equal(await page.inputValue('#presetTermInput'), '2026-2027-2');
  assert.equal(await page.inputValue('#presetBatchInput'), 'B-UI');
  assert.equal(await page.locator('#presetsPage select#presetListBox').count(), 1);
  assert.equal(await page.isVisible('#presetBatchInput'), false);
  assert.equal(await page.isVisible('#presetTargetsBody .batch-code-input'), false);
  assert.ok(await page.evaluate(() => document.querySelector('#presetListBox').getBoundingClientRect().bottom <=
    document.querySelector('#presetEditorBox').getBoundingClientRect().top));

  assert.deepEqual(await page.locator('.preset-name-mini').evaluateAll(els => els.map(e => e.value)), ['国际商务虚构', '国际商务备选甲', '组织理论虚构']);
  assert.deepEqual(await page.locator('.preset-time-text').allTextContents(), [timeP, timeF, timeB], '首选与备选各自显示教学时间原文');
  assert.deepEqual(await page.locator('.preset-teacher-text').allTextContents(), ['虚构教师甲', '张<三>&"师', '教师待核对'], '教师纯文本展示、备选显示自身教师、缺失标待核对');
  assert.equal(await page.locator('#presetTestColumnHeader').isVisible(), false, '无实验班值时实验班列默认隐藏');

  const visibleHeaders = await page.locator('#presetEditorBox .preset-table thead th').evaluateAll(list =>
    list.filter(th => !th.classList.contains('hidden')).map(th => th.querySelector('input') ? '勾选' : th.textContent.trim()));
  assert.deepEqual(visibleHeaders, ['勾选', '组序', '操作', '课程名称', '上课时间与地点', '教师', '学分', '模式', '课程号', '班号', '课型'],
    '列顺序为勾选/组序/操作/课程名称/上课时间与地点/教师/学分/模式/课程号/班号/课型（实验班列隐藏时收起）');
  const layoutInfo = await page.evaluate(() => {
    const mb = document.getElementById('presetsPage');
    const scrollBox = document.querySelector('#presetsPage .preset-table-scroll').getBoundingClientRect();
    const firstRow = document.querySelector('#presetTargetsBody tr.preset-target-row');
    const cells = [...firstRow.children].map(td => td.className);
    const actRect = firstRow.querySelector('td.preset-actions-cell').getBoundingClientRect();
    const heights = [...document.querySelectorAll('#presetTargetsBody tr.preset-target-row')].map(tr => tr.getBoundingClientRect().height);
    return {
      noOverflow: mb.scrollWidth <= mb.clientWidth + 2 && document.documentElement.scrollWidth <= window.innerWidth,
      rowHeights: heights,
      actionsInView: actRect.left >= scrollBox.left - 1 && actRect.right <= scrollBox.right + 1,
      nameTimeTeacherSeparate: firstRow.querySelectorAll('td.preset-name-cell .preset-name-mini').length === 1 &&
        firstRow.querySelectorAll('td.preset-time-cell .preset-time').length === 1 &&
        firstRow.querySelectorAll('td.preset-teacher-cell .preset-teacher').length === 1 &&
        firstRow.querySelectorAll('.preset-name-cell .preset-time, .preset-name-cell .preset-teacher').length === 0,
      cells: cells.length,
    };
  });
  assert.equal(layoutInfo.noOverflow, true, '980 宽下预设与页面均无横向溢出（只在表内横滚）');
  assert.equal(layoutInfo.actionsInView, true, '980 宽下左侧操作列无需横滚即可完整看到');
  assert.equal(layoutInfo.nameTimeTeacherSeparate, true, '课程、时间、教师各自独立 td');
  assert.ok(Math.max(...layoutInfo.rowHeights) <= 44, '980 常规行高约 40px，实测 ' + JSON.stringify(layoutInfo.rowHeights));
  assert.equal(await page.locator('[data-preset-down="0"]').isVisible(), true, '980 宽下操作按钮可见');

  assert.equal(await page.locator('#presetTargetsBody input:not([type="checkbox"]):not([readonly])').count(), 0, '从任务导入后课程信息只读');
  assert.equal(await page.locator('#presetTestColumnToggle').isVisible(), false);
  assert.equal(await page.locator('#presetTermInput').isEditable(), false);
  assert.equal(await page.locator('#presetBatchInput').isEditable(), false);
  await page.fill('#presetNameInput', '四要素与实验班往返虚构');

  // 缺失学分仍按未知处理，需更换来源或移除该行。
  assert.deepEqual(await page.locator('.credit-input').evaluateAll(els => els.map(e => e.value)), ['2', '2', '']);
  assert.equal(await page.locator('.credit-input').nth(2).getAttribute('placeholder'), '学分未知');
  assert.equal(await page.evaluate(() => window.jnuWorkbench.activePresetDraft.targets[2].credits), null);
  const unknownInTimetable = await page.evaluate(() => {
    const t = window.jnuWorkbench.activePresetDraft.targets[2];
    const model = window.Timetable.analyze([{ courseNumber: t.courseNumber, teachingClassId: t.teachingClassId, courseName: t.courseName, credits: t.credits, teachingPlace: t.teachingPlace }], 0);
    return model.stats.unknownCreditsCount;
  });
  assert.equal(unknownInTimetable, 1, '草稿 null 学分在课表模型中计为未知而非 0');

  await page.click('#presetSaveButton');
  assert.match(await page.locator('#presetMsgBox').innerText(), /学分必须为正数/, '学分未知时保存被正数契约拦截并提示补齐');
  assert.equal(await page.evaluate(() => window.jnuWorkbench.activePresetDraft.presetId), undefined, '未知学分未补齐时不落盘');

  await page.click('[data-preset-remove="2"]');
  await page.getByRole('button', { name: '手动加一行' }).click();
  const added = page.locator('.preset-target-row').nth(2);
  await added.locator('.preset-name-mini').fill('手动虚构');
  await added.locator('.credit-input').fill('3');
  await added.locator('.cn-id-input').fill('C3');
  await added.locator('.tc-id-input').fill('T3');
  await added.getByLabel('课型代码').fill('FANKC');
  await page.click('#presetTestColumnToggle');
  await added.locator('.test-input').fill('LAB-F1');
  assert.equal(await page.locator('.preset-target-row').first().locator('.test-input').isEditable(), false);
  await page.click('#presetSaveButton');
  await page.waitForFunction(() => Boolean(window.jnuWorkbench.activePresetDraft?.presetId));
  const presetId = await page.evaluate(() => window.jnuWorkbench.activePresetDraft.presetId);

  await page.click('#presetNewButton');
  assert.equal(await page.locator('#presetTestColumnHeader').isVisible(), false, '新草稿不继承上一份草稿的手动展开状态');
  await page.selectOption('#presetListBox', presetId);
  assert.equal(await page.textContent('#presetListBox option:checked'), '四要素与实验班往返虚构 · 2026-2027-2');
  await page.waitForFunction(id => window.jnuWorkbench.activePresetDraft?.presetId === id, presetId);
  assert.equal(await page.locator('#presetTestColumnHeader').isVisible(), true, '有实验班值的预设重开自动显示列');
  assert.equal(await page.locator('.preset-target-row .test-input').nth(2).inputValue(), 'LAB-F1');
  assert.equal(await page.locator('#presetTargetsBody input:not([type="checkbox"]):not([readonly])').count(), 0, '重开后课程信息只读');
  assert.equal(await page.locator('#presetStartInput').isEditable(), true);
  assert.deepEqual(await page.locator('.preset-teacher-text').allTextContents(), ['虚构教师甲', '张<三>&"师', '教师待核对']);
  assert.deepEqual(await page.locator('.credit-input').evaluateAll(els => els.map(e => e.value)), ['2', '2', '3']);

  assert.deepEqual(await page.evaluate(() => window.__unhandled), []);
  assert.deepEqual(pageErrors, [], '页面无未捕获异常');
});

test('预设应用到任务：同课备选组入表、跨课冲突与隐藏异常首屏可见（非课表）', { timeout: 60_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const restore = stubEngineLifecycle(service);
  let browser = null;
  t.after(async () => {
    if (browser) await browser.close().catch(() => {});
    restore();
    await service.shutdown().catch(() => {});
  });

  const p = await api(base, '/api/profiles', 'POST', { displayName: '虚构应用反馈人', accountId: '007733' });
  const profileId = p.json.profile?.profileId || p.json.activeProfileId;
  const futureIso = new Date(Date.now() + 3600_000).toISOString();
  await api(base, '/api/courses/batch-add', 'POST', {
    profileId,
    tasks: [
      { courseNumber: '02010015', courseName: '国际商务首选虚构', teachingClassId: '2627206901', mode: 'grab', startAt: futureIso, credit: 2, term: '2026-2027-2', batchCode: 'B-GRP', teachingClassType: 'FANKC', place: '1-16周 星期一 第1节-第2节（虚构）', order: 1 },
      { courseNumber: '02010015', courseName: '国际商务备选甲虚构', teachingClassId: '2627206902', mode: 'grab', startAt: futureIso, credit: 2, term: '2026-2027-2', batchCode: 'B-GRP', teachingClassType: 'FANKC', place: '1-16周 星期一 第3节-第4节（虚构）', fallbackForOrder: 1, order: 2 },
      { courseNumber: '02010015', courseName: '国际商务备选乙虚构', teachingClassId: '2627206903', mode: 'grab', startAt: futureIso, credit: 2, term: '2026-2027-2', batchCode: 'B-GRP', teachingClassType: 'FANKC', place: '1-16周 星期二 第5节-第6节（虚构）', fallbackForOrder: 1, order: 3 },
    ],
  });

  browser = await launchEdge(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 980, height: 860 } });
  page.setDefaultTimeout(8000);
  page.on('dialog', d => d.accept());
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));
  await page.addInitScript(() => {
    window.__unhandled = [];
    window.addEventListener('unhandledrejection', e => window.__unhandled.push(String(e.reason && e.reason.message || e.reason)));
  });

  const bannerInfo = () => page.evaluate(() => {
    const b = document.querySelector('#presetMsgBox .banner-note');
    const r = b ? b.getBoundingClientRect() : null;
    const toast = document.getElementById('toast');
    return {
      text: b ? b.textContent : '',
      bad: !!b && b.classList.contains('bad'),
      onScreen: !!b && b.getClientRects().length > 0 && r.top >= 0 && r.bottom <= window.innerHeight,
      toastText: toast && toast.classList.contains('show') ? toast.textContent : '',
    };
  });

  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.length === 3);
  await page.click('#openPresetsNavButton');
  await page.click('#presetNewButton');
  await page.fill('#presetTermInput', '2026-2027-2');
  await page.fill('#presetBatchInput', 'B-GRP');
  await page.getByRole('button', { name: '从当前任务导入目标', exact: true }).click();
  assert.equal((await page.inputValue('#presetStartInput')).slice(0, 16), isoToBeijingInput(futureIso));
  assert.equal(await page.locator('.preset-target-row.plan-fallback').count(), 2);

  // 同课首选+备选组再加 1 个独立首选：应用横幅与 toast 区分首选(含独立)、备选与总数
  await page.evaluate(() => {
    const ui = window.jnuWorkbench;
    ui.activePresetDraft.targets.push({
      courseNumber: 'C77099', courseName: '独立首选虚构', credits: 1, teachingClassId: 'TC-IND-9', mode: 'snip',
      batchCode: 'B-GRP', teachingClassType: 'TJKC', term: '2026-2027-2', place: '1-16周 星期四 第7节-第8节',
    });
    ui.renderPresetTargetsTable();
  });
  await page.click('#presetApplyButton');
  await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 7);
  assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.state.courses.slice(3).map(c => c.startAt).slice(0, 3)), Array(3).fill(futureIso));
  const ok = await bannerInfo();
  assert.equal(ok.bad, false);
  assert.equal(ok.onScreen, true, '980 窗口成功横幅无需滚动即可见');
  assert.match(ok.text, /已按 order 1\.\.4/);
  assert.match(ok.text, /2\s*门首选/);
  assert.match(ok.text, /2\s*个备选/);
  assert.match(ok.text, /共\s*4\s*个任务/);
  assert.match(ok.toastText, /已按 order 加入/);
  assert.match(ok.toastText, /2\s*门首选/);
  assert.match(ok.toastText, /2\s*个备选/);
  assert.match(ok.toastText, /共\s*4\s*个任务/);

  // 跨课时间冲突：不部分入表，首屏错误横幅与 toast 同时给出原因
  await page.click('#presetNewButton');
  await page.waitForSelector('#kcPopconfirm:not([hidden])');
  await page.click('#kcPopconfirm .kc-pc-confirm');
  await page.fill('#presetTermInput', '2026-2027-2');
  await page.fill('#presetBatchInput', 'B-CF');
  await page.evaluate(() => {
    const ui = window.jnuWorkbench;
    ui.activePresetDraft.targets = [
      { courseNumber: 'C91001', courseName: '冲突甲虚构', credits: 2, teachingClassId: 'TC-CF-1', mode: 'snip', batchCode: 'B-CF', teachingClassType: 'TJKC', term: '2026-2027-2', place: '1-16周 星期三 第1节-第2节' },
      { courseNumber: 'C91002', courseName: '冲突乙虚构', credits: 2, teachingClassId: 'TC-CF-2', mode: 'snip', batchCode: 'B-CF', teachingClassType: 'TJKC', term: '2026-2027-2', place: '1-16周 星期三 第2节-第3节' },
    ];
    ui.renderPresetTargetsTable();
  });
  await page.click('#presetApplyButton');
  const conflict = await bannerInfo();
  assert.equal(conflict.bad && conflict.onScreen, true, '跨课冲突拦截原因在首屏直接可见');
  assert.match(conflict.text, /冲突/);
  assert.match(conflict.toastText, /冲突/);
  assert.equal(await page.evaluate(() => window.jnuWorkbench.state.courses.length), 7, '冲突拦截时不部分入表');

  // 隐藏异步异常兜底：点击处理捕获拒绝并显示，不产生未处理 Promise 拒绝
  await page.evaluate(() => {
    const ui = window.jnuWorkbench;
    window.__origApply = ui.applyPresetToTasks;
    ui.applyPresetToTasks = async () => { throw new Error('模拟应用内部异常'); };
  });
  await page.click('#presetApplyButton');
  const crashed = await bannerInfo();
  assert.equal(crashed.bad && crashed.onScreen && crashed.text.includes('模拟应用内部异常'), true);
  assert.match(crashed.toastText, /模拟应用内部异常/);
  assert.deepEqual(await page.evaluate(() => window.__unhandled), [], '无静默 unhandledrejection');
  assert.deepEqual(pageErrors, [], '无 pageerror');
});

test('a24 工作台已选/预设/预约链路中文与代码同一学期不误判（纯离线虚构）', () => {
  const ui = createWorkbench({ document: {}, window: {}, Rules });
    ui.state = {
    ...ui.state,
    activeProfileId: 'p-term-sim',
    selectedCourses: [{
      courseNumber: 'C5001', courseName: '已选中文期课', teachingClassId: 'TC-SEL-CN', term: '2026-2027学年 第2学期',
      batchCode: 'B1', teachingPlace: '1-16周 星期二 第3节-第4节', testTeachingClassId: '',
    }],
    courses: [{
      id: 'task-cn-term', courseNumber: 'C5001', courseName: '任务课', teachingClassId: 'TC1', testTeachingClassId: '',
      term: '2026-2027学年 第2学期', batchCode: 'B1', mode: 'snip',
    }],
  };

  const targetsCode = [{ courseNumber: 'C5002', teachingClassId: 'TC-NEW', term: '2026-2027-2' }];
  const sel = ui.getSelectedCoursesFor(targetsCode);
  assert.equal(sel.length, 1, '代码学期目标能取到中文同一学期的已选课程');

  const conflictTargets = [{
    courseNumber: 'C5002', courseName: '拟选冲突课', teachingClassId: 'TC-NEW', term: '2026-2027-2',
    batchCode: 'B1', mode: 'snip', teachingPlace: '1-16周 星期二 第3节-第4节',
  }];
  const pf = Rules.preflightPlanTargets(conflictTargets, { selectedCourses: ui.getSelectedCoursesFor(conflictTargets) });
  assert.equal(pf.ok, false, '跨格式已选过滤不漏后应检出时间冲突');

  const payload = ui.buildPresetPayload({
    name: '中英学期混合草稿', term: '2026-2027学年 第2学期', batchCode: 'B1',
    targets: [{
      courseNumber: 'C5001', courseName: '预设课甲', credits: 2, teachingClassId: 'TC1',
      mode: 'snip', batchCode: 'B1', teachingClassType: 'TJKC', term: '2026-2027-2',
    }],
  });
  assert.equal(payload.term, '2026-2027-2', '预设学期保存载荷统一归一为代码格式');
  assert.equal(payload.targets[0].term, '2026-2027-2');
  assert.equal(ui.validatePresetForBackend(payload), null, '同一学期的中文预设学期与代码目标学期不判不一致');

  const apptIds = ui.appointmentTaskIds({
    presetDraft: {
      term: '2026-2027-2', batchCode: 'B1',
      targets: [{ courseNumber: 'C5001', teachingClassId: 'TC1', testTeachingClassId: '', term: '2026-2027-2', batchCode: 'B1' }],
    },
  });
  assert.deepEqual(apptIds, ['task-cn-term'], '预约匹配对中文任务学期与代码预设学期命中同一任务');
});

test('课程目录当期学分读取独立弹窗：自动读取、手填清空、参数设置不覆盖与异步保护（#711，980及宽屏）', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const restore = stubEngineLifecycle(service);
  const origReadCredits = service.agent.readTermCredits;
  let readCalls = 0;
  const defaultRead = () => ({ ok: true, creditTerm: '2026-2027-2', termCredits: 18.5, termCreditLimit: 22, limits: [22, 0] });
  let readHandler = defaultRead;
  service.agent.readTermCredits = async () => { readCalls += 1; return readHandler(); };
  let browser = null;
  t.after(async () => {
    service.agent.readTermCredits = origReadCredits;
    if (browser) await browser.close().catch(() => {});
    restore();
    await service.shutdown().catch(() => {});
  });

  const p = await api(base, '/api/profiles', 'POST', { displayName: '虚构首页学分时', accountId: '007744' });
  service.agent.runtime.login = 'ok';
  const profileId = p.json.profile?.profileId || p.json.activeProfileId;
  assert.ok(profileId);

  browser = await launchEdge(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 980, height: 860 } });
  page.setDefaultTimeout(6000);
  page.on('dialog', d => d.accept());
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));
  const modalClosed = () => page.waitForSelector('#modalBackdrop.hidden', { state: 'attached', timeout: 6000 });
  const backendSettings = async () => (await api(base, '/api/state')).json.settings;
  const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId);

  // 课程目录读取当期学分，选课台设置时间间隔。
  assert.equal(await page.locator('#catalogPage #openCreditsButton').count(), 1);
  assert.equal(await page.locator('#creditsPage #openCreditsButton').count(), 0);
  assert.equal(await page.locator('#grabTasksPage #grabSettingsButton').isVisible(), true);
  await page.click('#grabSettingsButton');
  assert.equal(await page.locator('#modalBody #creditTerm').count(), 0, '参数设置内不再出现学期/学分输入');
  assert.equal(await page.locator('#modalBody #termCredits').count(), 0);
  assert.equal(await page.locator('#modalBody #termCreditLimit').count(), 0);
  assert.equal(await page.locator('#modalBody #readTermCredits').count(), 0, '参数设置内不再出现读取学分按钮');
  await page.click('#modalCloseButton');
  await modalClosed();

  // 2. 点击读取当期学分直接触发读取并打开弹窗，核对后保存
  await page.click('#workspaceNav [aria-controls="catalogPage"]');
  await page.click('#openCreditsButton');
  await page.waitForFunction(() => document.getElementById('termCreditLimit')?.value === '22');
  assert.ok(readCalls >= 1, '点击核对学分已直接触发读取');
  assert.match(await page.textContent('#modalTitle'), /学分/);
  assert.match(await page.textContent('#termCreditReadStatus'), /22、0/);
  assert.deepEqual(await page.evaluate(() => ['creditTerm', 'termCredits', 'termCreditLimit'].map(id => document.getElementById(id).value)), ['2026-2027-2', '18.5', '22']);
  await page.fill('#termCredits', '17.25');
  assert.equal(await page.locator('#saveCreditsButton').count(), 1);
  await page.click('#saveCreditsButton');
  await modalClosed();
  let s = await backendSettings();
  assert.equal(s.termCredits, 17.25);
  assert.equal(s.termCreditLimit, 22);
  assert.equal(s.creditTerm, '2026-2027-2');
  assert.match(await page.innerText('#termCreditChip'), /17\.25/);

  // 3. 普通参数设置独立保存不覆盖学分
  await page.click('#workspaceNav [aria-controls="grabTasksPage"]');
  await page.click('#openSettingsButton');
  const keepAlive = page.getByLabel('每分钟检查登录状态');
  await keepAlive.check();
  await page.check('#disableIdentityWarning');
  await page.check('#hideDefaultWorkspace');
  assert.equal(await page.getByLabel(/跳过批次和开抢时间等待/).isChecked(), false, '忽略批次开放时间默认不勾选');
  await page.getByLabel(/跳过批次和开抢时间等待/).check();
  await page.waitForSelector('#ignoreBatchOpenTime:enabled:checked');
  s = await backendSettings();
  assert.equal(s.keepAlive, true);
  assert.equal(s.disableIdentityWarning, true);
  assert.equal(await page.locator('#profileSelect option[value="default"]:not([hidden])').count(), 0);
  assert.equal(s.ignoreBatchOpenTime, true, '勾选保存后设置写入后端');
  await page.click('#workspaceNav [aria-controls="grabTasksPage"]');
  await page.click('#openSettingsButton');
  assert.equal(await page.getByLabel(/跳过批次和开抢时间等待/).isChecked(), true, '重回设置页回填已保存开关');
  assert.equal(await page.isChecked('#hideDefaultWorkspace'), true);
  await page.uncheck('#hideDefaultWorkspace');
  await page.getByLabel(/跳过批次和开抢时间等待/).uncheck();
  await page.waitForSelector('#ignoreBatchOpenTime:enabled:not(:checked)');
  assert.equal((await backendSettings()).ignoreBatchOpenTime, false, '取消勾选保存恢复开启检验');
  assert.equal(s.termCredits, 17.25, '普通参数保存后已选学分未被覆盖');
  assert.equal(s.termCreditLimit, 22);
  assert.equal(s.creditTerm, '2026-2027-2');

  // 4. 学分弹窗内手动清空三栏关闭上限限制
  await page.click('#workspaceNav [aria-controls="catalogPage"]');
  await page.click('#openCreditsButton');
  await page.waitForFunction(() => document.getElementById('termCreditLimit')?.value === '22' && !document.getElementById('termCreditReadStatus')?.textContent.includes('正在读取'));
  for (const id of ['creditTerm', 'termCredits', 'termCreditLimit']) await page.fill('#' + id, '');
  await page.click('#saveCreditsButton');
  await modalClosed();
  s = await backendSettings();
  assert.deepEqual([s.creditTerm, s.termCredits, s.termCreditLimit], ['', null, null], '三栏清空保存关闭学分上限');
  assert.equal(await page.locator('#termCreditChip').isVisible(), false);

  // 5. 自动读取迟到不覆盖手动编辑；保存前核对三项齐全与外部更新
  const d1 = deferred();
  readHandler = () => d1.promise;
  await page.click('#openCreditsButton');
  await page.waitForFunction(() => document.getElementById('termCreditReadStatus')?.textContent === '正在读取…');
  await page.fill('#termCredits', '12.5');
  d1.resolve({ ok: true, creditTerm: '2026-2027-2', termCredits: 20, termCreditLimit: 22, limits: [22] });
  await page.waitForFunction(() => document.getElementById('termCreditReadStatus')?.textContent.includes('已保留刚编辑'));
  assert.equal(await page.inputValue('#termCredits'), '12.5', '用户手动输入未被迟到读取结果覆盖');
  await page.fill('#creditTerm', '2026-2027-2');
  await page.fill('#termCreditLimit', '22');
  await page.fill('#creditTerm', '');
  await page.click('#saveCreditsButton');
  assert.equal(await page.locator('#saveCreditsButton').count(), 1, '三项未同时填写时保存被拦截且弹窗不关闭');
  assert.match(await page.textContent('#toast'), /同时填写/);
  await page.fill('#creditTerm', '2026-2027-2');
  await page.evaluate(() => { window.jnuWorkbench.state.settings.termCredits = 99; });
  await page.click('#saveCreditsButton');
  assert.match(await page.textContent('#toast'), /重新打开核对/);
  assert.notEqual((await backendSettings()).termCredits, 12.5, '外部已更新时不用旧快照覆盖后端');
  await page.click('#modalCloseButton');
  await modalClosed();
  readHandler = defaultRead;

  // 6. 读取失败提示仍可手动填写保存
  readHandler = async () => { throw new Error('模拟选课系统读取失败请手动核对'); };
  await page.click('#openCreditsButton');
  await page.waitForFunction(() => document.getElementById('termCreditReadStatus')?.textContent.includes('模拟选课系统读取失败'));
  assert.equal(await page.locator('#termCredits').isEnabled(), true);
  await page.fill('#creditTerm', '2026-2027-2');
  await page.fill('#termCredits', '16.5');
  await page.fill('#termCreditLimit', '22');
  await page.click('#saveCreditsButton');
  await modalClosed();
  assert.equal((await backendSettings()).termCredits, 16.5, '读取失败后手动填写仍可保存');
  readHandler = defaultRead;

  // 7. 运行限制：运行中打开只读提示，读取/输入/保存禁用且不自动读取
  const beforeRunCalls = readCalls;
  service.agent.updateRuntime({ running: true });
  await page.waitForFunction(() => window.jnuWorkbench?.state?.runtime?.running === true);
  await page.click('#openCreditsButton');
  await page.waitForSelector('#saveCreditsButton');
  assert.equal(await page.locator('#creditTerm').isDisabled(), true);
  assert.equal(await page.locator('#saveCreditsButton').isDisabled(), true);
  assert.equal(readCalls, beforeRunCalls, '运行中不自动触发读取');
  await page.click('#modalCloseButton');
  await modalClosed();
  service.agent.updateRuntime({ running: false });
  await page.waitForFunction(() => window.jnuWorkbench?.state?.runtime?.running === false);

  // 8. 切档保护：弹窗随切档关闭，迟到的读取结果不写入
  const d2 = deferred();
  readHandler = () => d2.promise;
  await page.click('#openCreditsButton');
  await page.waitForFunction(() => document.getElementById('termCreditReadStatus')?.textContent === '正在读取…');
  const p2 = await api(base, '/api/profiles', 'POST', { displayName: '虚构切档目标人', accountId: '007745' });
  assert.notEqual(p2.json.profile?.profileId, profileId);
  await page.waitForSelector('#saveCreditsButton', { state: 'detached' });
  const lateRead = page.waitForResponse('**/api/term-credits');
  d2.resolve(defaultRead());
  await lateRead;
  assert.equal(await page.locator('#saveCreditsButton').count(), 0, '切档后迟到读取不重新弹出或写入');
  readHandler = defaultRead;

  // 9. 宽屏 1920×1080 与 1440×900 下弹窗与入口均正常可用、无横向溢出
  await api(base, '/api/profiles/activate', 'POST', { profileId });
  service.agent.updateRuntime({ login: 'ok' });
  await page.waitForFunction(id => window.jnuWorkbench?.state?.activeProfileId === id, profileId);
  for (const [width, height] of [[1920, 1080], [1440, 900], [980, 860]]) {
    await page.setViewportSize({ width, height });
    await page.click('#openCreditsButton');
    await page.waitForSelector('#saveCreditsButton');
    await page.waitForFunction(() => !document.getElementById('termCreditReadStatus')?.textContent.includes('正在读取'));
    const fits = await page.evaluate(() => {
      const btn = document.getElementById('openCreditsButton').getBoundingClientRect();
      const save = document.getElementById('saveCreditsButton').getBoundingClientRect();
      return document.documentElement.scrollWidth <= window.innerWidth &&
        btn.top >= 0 && btn.bottom <= window.innerHeight && save.right <= window.innerWidth && save.bottom <= window.innerHeight;
    });
    assert.equal(fits, true, width + ' 宽下学分入口与弹窗完整可见且无横向溢出');
    await page.click('#modalCloseButton');
    await modalClosed();
  }

  assert.deepEqual(pageErrors, [], '页面无未捕获异常');
});

test('预约入口任务栏顺序、980/1280首屏、混合范围与过期重确认', { timeout: 60_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const restore = stubEngineLifecycle(service);
  const browser = await launchEdge(t);
  try {
    const profile = await api(base, '/api/profiles', 'POST', { displayName: '虚构预约入口人', accountId: '007755' });
    const profileId = profile.json.activeProfileId || profile.json.profile?.profileId;
    const futureIso = new Date(Date.now() + 15 * 60_000).toISOString();
    await api(base, '/api/courses/batch-add', 'POST', {
      profileId,
      tasks: [
        { courseNumber: 'W001', courseName: '蹲课甲', teachingClassId: 'TC-W1', mode: 'snip', term: '2026-2027-2', batchCode: 'B1' },
        { courseNumber: 'R001', courseName: '抢课甲', teachingClassId: 'TC-R1', mode: 'grab', startAt: futureIso, term: '2026-2027-2', batchCode: 'B1' },
        { courseNumber: 'R002', courseName: '抢课乙', teachingClassId: 'TC-R2', mode: 'grab', startAt: futureIso, term: '2026-2027-2', batchCode: 'B1' },
      ],
    });
    if (!browser) return;
    const page = await browser.newPage({ viewport: { width: 980, height: 860 } });
    page.setDefaultTimeout(8000);
    page.on('dialog', d => d.accept());
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const bodies = [];
    page.on('request', req => {
      if (req.method() === 'POST' && (req.url().endsWith('/api/appointment') || req.url().endsWith('/api/appointment/reconfirm'))) bodies.push({ path: new URL(req.url()).pathname, body: req.postDataJSON() });
    });

    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.length === 3);
    const grabOrder = await page.evaluate(() => Array.from(document.querySelectorAll('#grabTasksPage .mode-run-bar button')).map(b => b.id));
    assert.equal(grabOrder.indexOf('openAppointmentButton'), grabOrder.indexOf('startGrabButton') - 1, '预约抢课紧邻开始抢课前');
    assert.equal(await page.locator('.list-group #openAppointmentButton').count(), 0, '原顶部通用预约按钮已移出列表工具栏');
    await page.click('#workspaceNav [aria-controls="snipTasksPage"]');
    const snipOrder = await page.evaluate(() => Array.from(document.querySelectorAll('#snipTasksPage .mode-run-bar button')).map(b => b.id));
    assert.equal(snipOrder.indexOf('openSnipAppointmentButton'), snipOrder.indexOf('startSnipButton') - 1, '预约蹲课紧邻开始蹲课前');
    await page.click('#workspaceNav [aria-controls="grabTasksPage"]');

    for (const [width, height] of [[980, 860], [1280, 860]]) {
      await page.setViewportSize({ width, height });
      for (const [pageId, ids] of [['grabTasksPage', ['openAppointmentButton', 'startGrabButton']], ['snipTasksPage', ['openSnipAppointmentButton', 'startSnipButton']]]) {
        await page.click(`#workspaceNav [aria-controls="${pageId}"]`);
        const vis = await page.evaluate(ids => ids.every(id => {
          const r = document.getElementById(id).getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth;
        }) && document.documentElement.scrollWidth <= window.innerWidth, ids);
        assert.equal(vis, true, `${pageId} ${width} 宽首屏预约与启动主要按钮全部可见且无横向溢出`);
      }
    }
    await page.click('#workspaceNav [aria-controls="grabTasksPage"]');

    const mixedPreset = {
      term: '2026-2027-2', batchCode: 'B1', name: '混合预设草稿',
      targets: [
        { courseNumber: 'W001', courseName: '蹲课甲', teachingClassId: 'TC-W1', mode: 'snip', term: '2026-2027-2', batchCode: 'B1', credits: 2, teachingClassType: 'TJKC' },
        { courseNumber: 'R001', courseName: '抢课甲', teachingClassId: 'TC-R1', mode: 'grab', term: '2026-2027-2', batchCode: 'B1', credits: 2, teachingClassType: 'FANKC' },
      ],
    };
    await page.evaluate(draft => window.jnuWorkbench.openAppointmentModal({ presetDraft: draft }), mixedPreset);
    await page.waitForSelector('#apptScopeText');
    assert.match(await page.textContent('#apptScopeText'), /按预设范围绑定 2 个匹配任务/);
    await page.fill('#apptTimeInput', isoToBeijingInput(futureIso));
    await page.click('#apptSaveButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.appointment?.status === 'scheduled');
    assert.equal('mode' in bodies[bodies.length - 1].body, false, '预设预约不发送 mode');
    assert.equal(service.agent.store.state.appointment.mode, undefined);
    assert.equal(service.agent.store.state.appointment.taskIds.length, 2, '混合绑定保留蹲课与抢课两个任务');

    await page.click('#modalCloseButton');
    await page.click('#openAppointmentButton');
    assert.match(await page.textContent('#apptScopeText'), /【预约抢课】/);
    assert.match(await page.textContent('#apptScopeText'), /全部 2 个抢课任务/);
    await page.fill('#apptTimeInput', isoToBeijingInput(futureIso));
    await page.click('#apptSaveButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.appointment?.mode === 'grab');
    assert.deepEqual(bodies[bodies.length - 1].body.mode, 'grab');
    assert.equal(service.agent.store.state.appointment.taskIds.length, 2);
    await page.click('#modalCloseButton');

    service.agent.store.state.appointment = {
      ...service.agent.store.state.appointment, status: 'expired-pending-confirm', scheduledAt: new Date(Date.now() - 60_000).toISOString(), startAt: new Date(Date.now() - 60_000).toISOString(), note: '模拟过期需本人确认',
    };
    service.agent.store.save();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.appointment?.status === 'expired-pending-confirm');
    await page.click('#workspaceNav [aria-controls="snipTasksPage"]');
    await page.click('#openSnipAppointmentButton');
    await page.waitForSelector('#apptTimeInput');
    assert.match(await page.textContent('#modalBody'), /不自动补跑|本人确认/);
    assert.match(await page.textContent('#apptScopeText'), /保留原预约范围/);
    await page.fill('#apptTimeInput', isoToBeijingInput(new Date(Date.now() + 25 * 60_000).toISOString()));
    await page.click('#apptSaveButton');
    await page.waitForFunction(() => window.jnuWorkbench.state.appointment?.status === 'scheduled');
    const last = bodies[bodies.length - 1];
    assert.equal(last.path, '/api/appointment/reconfirm');
    assert.equal('mode' in last.body, false, '过期重确认不发送 mode');
    assert.equal(service.agent.store.state.appointment.mode, 'grab', '过期重确认保持原预约模式');
    assert.equal(service.agent.store.state.appointment.taskIds.length, 2, '过期重确认保持原范围不扩大');
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close().catch(() => {});
    restore();
    await service.shutdown();
  }
});

test('预设子集勾选在无 activePresetDraft 时回退 undefined，有草稿按集合计算且不污染目标字段', () => {
  const ui = createWorkbench({ document: {}, window: {}, Rules });
  assert.equal(ui.selectedPresetOrders(), undefined);
  ui.activePresetDraft = {
    name: '虚构草稿',
    targets: [
      { courseNumber: 'C1', teachingClassId: 'T1', order: 1 },
      { courseNumber: 'C2', teachingClassId: 'T2', order: 2 },
      { courseNumber: 'C3', teachingClassId: 'T3', order: 3 },
    ],
  };
  ui.presetUncheckedSet(ui.activePresetDraft).add(ui.activePresetDraft.targets[1]);
  assert.deepEqual(ui.selectedPresetOrders(), new Set([1, 3]));
  assert.deepEqual(Object.keys(ui.activePresetDraft.targets[0]), ['courseNumber', 'teachingClassId', 'order']);
});

test('预设保存与另存后保留未勾选子集：按目标身份迁移到新草稿目标对象', async () => {
  const { normalizePreset } = require('../src/plan-library');
  const requests = [];
  const makeTarget = (id) => ({
    courseNumber: 'C-' + id, courseName: '课程' + id, teachingClassId: 'T-' + id, testTeachingClassId: '',
    batchCode: 'B1', term: '2026-2027-2', teachingClassType: 'TJKC', credits: 2, mode: 'snip',
  });
  let serverTargets = null;
  const ui = createWorkbench({
    document: { getElementById: () => null },
    window: {},
    Rules,
    fetchImpl: async (path, options) => {
      const body = JSON.parse(options.body);
      requests.push({ path, method: options.method, body });
      const preset = normalizePreset(body.preset);
      preset.presetId ||= require('node:crypto').randomUUID();
      if (serverTargets) preset.targets = serverTargets.map(t => ({ ...t }));
      return { ok: true, status: 200, text: async () => JSON.stringify({ preset }) };
    },
  });
  ui.state = { activeProfileId: 'p1', presets: [] };
  ui.getPresetsList = () => ui.state.presets;
  ui.applyBackendResult = async () => true;
  ui.selectCatalogPreset = () => {};
  ui.renderPresetSelect = () => {};
  ui.renderPresetEditor = () => {};
  ui.showPresetMsg = () => {};
  ui.toast = () => {};

  // 1) 新建保存：取消第 2 个目标，保存后 selectedPresetOrders 仍为 {1,3}
  const draft = { name: '虚构保存勾选', term: '2026-2027-2', batchCode: 'B1', targets: [makeTarget('1'), makeTarget('2'), makeTarget('3')] };
  delete draft.targets[1].batchCode;
  ui.activePresetDraft = draft;
  ui.handlePresetTargetCheck(1, false);
  assert.deepEqual(ui.selectedPresetOrders(), new Set([1, 3]));
  await ui.savePresetDraft(false);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'POST');
  assert.notEqual(ui.activePresetDraft, draft, '保存后替换为新草稿对象');
  assert.deepEqual(ui.selectedPresetOrders(), new Set([1, 3]), '新建保存后未勾选状态不丢');
  assert.equal(ui.presetUncheckedSet(ui.activePresetDraft).size, 1);
  assert.equal(ui.presetUncheckedSet(ui.activePresetDraft).has(ui.activePresetDraft.targets[1]), true);

  // 2) 已有预设 PUT 保存：取消第 2、3 个，保存后仍只勾选第 1 个（order {1}）
  ui.state.presets = [{ ...structuredClone(ui.activePresetDraft), presetId: ui.activePresetDraft.presetId }];
  ui.handlePresetTargetCheck(2, false);
  assert.deepEqual(ui.selectedPresetOrders(), new Set([1]));
  await ui.savePresetDraft(false);
  assert.equal(requests.at(-1).method, 'PUT');
  assert.deepEqual(ui.selectedPresetOrders(), new Set([1]), 'PUT 保存后仍只勾选第 1 个目标');

  // 3) 另存副本且服务端逆序返回：未勾选的 T-2、T-3 仍不勾选，勾选的 T-1 仍勾选（order {3}）
  serverTargets = [...ui.activePresetDraft.targets].reverse();
  await ui.savePresetDraft(true);
  assert.deepEqual([...ui.selectedPresetOrders()], [3], '另存副本逆序返回时按目标身份映射勾选态');
  assert.deepEqual(ui.activePresetDraft.targets.map(t => ui.presetUncheckedSet(ui.activePresetDraft).has(t)), [true, true, false]);
});

test('预设保存在途手动改班号：未勾选归属按发出请求时的身份键不串行', async () => {
  const { normalizePreset } = require('../src/plan-library');
  const makeTarget = (tc) => ({
    courseNumber: 'C-SAME', courseName: '同号课程', teachingClassId: tc, testTeachingClassId: '',
    batchCode: 'B1', term: '2026-2027-2', teachingClassType: 'TJKC', credits: 2, mode: 'snip',
  });
  let releaseRequest = null;
  const ui = createWorkbench({
    document: { getElementById: () => null },
    window: {},
    Rules,
    fetchImpl: async (path, options) => {
      const body = JSON.parse(options.body);
      const preset = normalizePreset(body.preset);
      preset.presetId = preset.presetId || 'p-flight';
      await new Promise(resolve => { releaseRequest = resolve; });
      return { ok: true, status: 200, text: async () => JSON.stringify({ preset }) };
    },
  });
  ui.state = { activeProfileId: 'p1', presets: [] };
  ui.getPresetsList = () => ui.state.presets;
  ui.applyBackendResult = async () => true;
  ui.selectCatalogPreset = () => {};
  ui.renderPresetSelect = () => {};
  ui.renderPresetEditor = () => {};
  ui.showPresetMsg = () => {};
  ui.toast = () => {};

  const draft = { name: '在途改班号', term: '2026-2027-2', batchCode: 'B1', targets: [makeTarget('TA'), makeTarget('TB')] };
  ui.activePresetDraft = draft;
  ui.handlePresetTargetCheck(0, false);
  assert.deepEqual(ui.selectedPresetOrders(), new Set([2]), '保存前 TA 未勾选、TB 勾选');

  const saving = ui.savePresetDraft(false);
  assert.equal(typeof releaseRequest, 'function', '保存请求已发出并在途挂起');
  draft.targets[0].teachingClassId = 'TB';
  releaseRequest();
  await saving;

  assert.deepEqual(ui.activePresetDraft.targets.map(t => t.teachingClassId), ['TA', 'TB'], '服务端返回请求时的 TA、TB');
  assert.deepEqual(ui.activePresetDraft.targets.map(t => ui.presetUncheckedSet(ui.activePresetDraft).has(t)), [true, false],
    'TA 仍未勾选，TB 仍勾选（未勾选键在请求前已固定）');
});

test('预设保存在途勾选变更：按响应时最新勾选集合迁移，同时保留在途改班号保护', async () => {
  const { normalizePreset } = require('../src/plan-library');
  const makeTarget = (tc) => ({
    courseNumber: 'C-SAME', courseName: '同号课程', teachingClassId: tc, testTeachingClassId: '',
    batchCode: 'B1', term: '2026-2027-2', teachingClassType: 'TJKC', credits: 2, mode: 'snip',
  });
  const runScenario = async ({ initialUncheckSecond, duringFlight }) => {
    let releaseRequest = null;
    const ui = createWorkbench({
      document: { getElementById: () => null },
      window: {},
      Rules,
      fetchImpl: async (path, options) => {
        const body = JSON.parse(options.body);
        const preset = normalizePreset(body.preset);
        preset.presetId = preset.presetId || 'p-flight-check';
        await new Promise(resolve => { releaseRequest = resolve; });
        return { ok: true, status: 200, text: async () => JSON.stringify({ preset }) };
      },
    });
    ui.state = { activeProfileId: 'p1', presets: [] };
    ui.getPresetsList = () => ui.state.presets;
    ui.applyBackendResult = async () => true;
    ui.selectCatalogPreset = () => {};
    ui.renderPresetSelect = () => {};
    ui.renderPresetEditor = () => {};
    ui.showPresetMsg = () => {};
    ui.toast = () => {};

    const draft = { name: '在途勾选变更', term: '2026-2027-2', batchCode: 'B1', targets: [makeTarget('TA'), makeTarget('TB')] };
    ui.activePresetDraft = draft;
    if (initialUncheckSecond) ui.handlePresetTargetCheck(1, false);
    const saving = ui.savePresetDraft(false);
    assert.equal(typeof releaseRequest, 'function', '保存请求已发出并在途挂起');
    duringFlight(ui, draft);
    releaseRequest();
    await saving;
    return {
      orders: ui.selectedPresetOrders(),
      unchecked: ui.activePresetDraft.targets.map(t => ui.presetUncheckedSet(ui.activePresetDraft).has(t)),
      classIds: ui.activePresetDraft.targets.map(t => t.teachingClassId),
    };
  };

  assert.deepEqual(
    await runScenario({ initialUncheckSecond: false, duringFlight: ui => ui.handlePresetTargetCheck(1, false) }),
    { orders: new Set([1]), unchecked: [false, true], classIds: ['TA', 'TB'] },
    '保存等待期间取消第二项勾选，响应不得恢复成 {1,2}',
  );
  assert.deepEqual(
    await runScenario({ initialUncheckSecond: true, duringFlight: ui => ui.handlePresetTargetCheck(1, true) }),
    { orders: new Set([1, 2]), unchecked: [false, false], classIds: ['TA', 'TB'] },
    '保存等待期间重新勾上第二项，响应不得恢复成 {1}',
  );
  assert.deepEqual(
    await runScenario({
      initialUncheckSecond: false,
      duringFlight: (ui, draft) => {
        ui.handlePresetTargetCheck(1, false);
        draft.targets[0].teachingClassId = 'TB';
      },
    }),
    { orders: new Set([1]), unchecked: [false, true], classIds: ['TA', 'TB'] },
    '在途取消 TB 且改 TA 班号时，仍按请求时身份键把未勾选归属映射到响应的 TB',
  );
});

test('预设保存在途移除未勾选目标：按请求前固定的 keyByTarget 恢复，响应中的该目标仍未选', async () => {
  const { normalizePreset } = require('../src/plan-library');
  const makeTarget = (tc) => ({
    courseNumber: 'C-SAME', courseName: '同号课程', teachingClassId: tc, testTeachingClassId: '',
    batchCode: 'B1', term: '2026-2027-2', teachingClassType: 'TJKC', credits: 2, mode: 'snip',
  });
  let releaseRequest = null;
  const ui = createWorkbench({
    document: { getElementById: () => null },
    window: {},
    Rules,
    fetchImpl: async (path, options) => {
      const body = JSON.parse(options.body);
      const preset = normalizePreset(body.preset);
      preset.presetId = preset.presetId || 'p-flight-remove';
      await new Promise(resolve => { releaseRequest = resolve; });
      return { ok: true, status: 200, text: async () => JSON.stringify({ preset }) };
    },
  });
  ui.state = { activeProfileId: 'p1', presets: [] };
  ui.getPresetsList = () => ui.state.presets;
  ui.applyBackendResult = async () => true;
  ui.selectCatalogPreset = () => {};
  ui.renderPresetSelect = () => {};
  ui.renderPresetEditor = () => {};
  ui.showPresetMsg = () => {};
  ui.toast = () => {};

  const draft = { name: '在途移除目标', term: '2026-2027-2', batchCode: 'B1', targets: [makeTarget('TA'), makeTarget('TB')] };
  ui.activePresetDraft = draft;
  ui.handlePresetTargetCheck(1, false);
  assert.deepEqual(ui.selectedPresetOrders(), new Set([1]), '保存前仅勾选 TA');

  const saving = ui.savePresetDraft(false);
  assert.equal(typeof releaseRequest, 'function', '保存请求已发出并在途挂起');
  draft.targets.splice(1, 1);
  assert.equal(draft.targets.length, 1, '原地移除 TB，数组引用不变');
  releaseRequest();
  await saving;

  assert.deepEqual(ui.activePresetDraft.targets.map(t => t.teachingClassId), ['TA', 'TB'], '响应含服务端请求时的 TA、TB');
  assert.deepEqual(ui.activePresetDraft.targets.map(t => ui.presetUncheckedSet(ui.activePresetDraft).has(t)), [false, true],
    '已从数组移除但仍在响应中的 TB 保持未选');
  assert.deepEqual(ui.selectedPresetOrders(), new Set([1]), '随后点加入活动任务只提交 TA（order 1）');
});

test('任务排序与改顺序号响应在切档或响应档案不符时不调用 renderState，同档案正常应用', async () => {
  const requests = [];
  let deferredResolve = null;
  const nextFor = profileId => ({ activeProfileId: profileId, courses: [{ id: 't1', order: 2 }, { id: 't2', order: 1 }], settings: {} });
  const ui = createWorkbench({
    document: { getElementById: () => null },
    window: {},
    Rules,
    fetchImpl: (path) => new Promise(resolve => {
      deferredResolve = () => resolve({ ok: true, status: 200, text: async () => JSON.stringify(lastResponse) });
      requests.push(path);
    }),
  });
  let lastResponse = nextFor('pA');
  const rendered = [];
  const toasts = [];
  ui.state = { activeProfileId: 'pA', courses: [{ id: 't1', order: 1 }, { id: 't2', order: 2 }] };
  ui.renderState = next => { rendered.push(next); };
  ui.toast = msg => { toasts.push(msg); };

  // 1) 排序在途切档到 pB：不应用 pA 响应
  const r1 = ui.reorderTasksToIds(['t2', 't1']);
  ui.state = { ...ui.state, activeProfileId: 'pB' };
  lastResponse = nextFor('pA');
  deferredResolve();
  await r1;
  assert.equal(rendered.length, 0, '切档后旧排序响应不 renderState');
  assert.equal(ui.state.activeProfileId, 'pB', '当前档案不被拉回 pA');

  // 2) 改顺序号在途响应档案与请求档案不符：不应用
  ui.state = { ...ui.state, activeProfileId: 'pA' };
  const r2 = ui.saveSingleTaskOrder('t1', 2);
  lastResponse = nextFor('pB');
  deferredResolve();
  await r2;
  assert.equal(rendered.length, 0, '响应档案非请求档案时不 renderState');

  // 3) 同档案正常返回：两个入口均应用
  lastResponse = nextFor('pA');
  const r3 = ui.reorderTasksToIds(['t2', 't1']);
  deferredResolve();
  await r3;
  lastResponse = nextFor('pA');
  const r4 = ui.saveSingleTaskOrder('t1', 2);
  deferredResolve();
  await r4;
  assert.equal(rendered.length, 2, '同档案且代次未变的响应正常 renderState');
  assert.deepEqual(requests, ['/api/courses/reorder', '/api/courses/t1', '/api/courses/reorder', '/api/courses/t1']);
});

test('预设归属下拉禁止自带备选的首选直接变为他人备选，且不丢失原备选', { timeout: 60_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const restore = stubEngineLifecycle(service);
  let browser = null;
  t.after(async () => {
    if (browser) await browser.close().catch(() => {});
    restore();
    await service.shutdown().catch(() => {});
  });
  const prof = await api(base, '/api/profiles', 'POST', { displayName: '虚构归属下拉档案', accountId: '00996655', activate: true });
  assert.ok(prof.json.activeProfileId || service.agent.store.activeProfileId);
  browser = await launchEdge(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(12000);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId);
  await page.click('#openPresetsNavButton');
  await page.click('#presetNewButton');
  await page.waitForSelector('#presetSelectAll');

  await page.evaluate(() => {
    const ui = window.jnuWorkbench;
    const mk = (id, name) => ({
      courseNumber: 'C-' + id, courseName: name, teachingClassId: 'TC-' + id, mode: 'grab', credits: 2,
      batchCode: 'B-G', term: '2026-2027-2', teachingClassType: 'TJKC', place: '1-16周 星期一 第1节-第2节 虚构楼101',
    });
    const p = mk('P', '首选P'), f = mk('F', '备选F'), q = mk('Q', '独立首选Q');
    f.fallbackForOrder = 1;
    ui.activePresetDraft.term = '2026-2027-2';
    ui.activePresetDraft.batchCode = 'B-G';
    ui.activePresetDraft.targets = [p, f, q];
    ui.renderPresetEditor();
  });

  const selects = () => page.locator('#presetTargetsBody select[aria-label$="首选或备选归属"]');
  assert.equal(await selects().count(), 3);

  // 在首选 P（自带备选 F）下拉里选择“备选 → Q”：应被拦截并提示，原备选 F 不丢
  const pSelect = selects().nth(0);
  await pSelect.selectOption('1');
  const afterBlock = await page.evaluate(() => {
    const ui = window.jnuWorkbench;
    return {
      ids: ui.activePresetDraft.targets.map(t => t.teachingClassId),
      fb: ui.activePresetDraft.targets.map(t => t.fallbackForOrder ?? null),
    };
  });
  assert.deepEqual(afterBlock, { ids: ['TC-P', 'TC-F', 'TC-Q'], fb: [null, 1, null] }, '自带备选首选迁移被拦截，P→F 完整保留');

  // 正向对照：无备选的独立首选 Q 仍可经归属下拉变为 P 的备选
  await selects().nth(2).selectOption('0');
  const afterMove = await page.evaluate(() => {
    const ui = window.jnuWorkbench;
    return {
      ids: ui.activePresetDraft.targets.map(t => t.teachingClassId),
      fb: ui.activePresetDraft.targets.map(t => t.fallbackForOrder ?? null),
    };
  });
  assert.deepEqual(afterMove, { ids: ['TC-P', 'TC-F', 'TC-Q'], fb: [null, 1, 1] }, '无备选独立首选 Q 可正常挂到 P 下且三个目标都不丢');
});

test('预设＋备选弹窗勾选位于目标组之前的独立目标时，加进目标组而不改错组', { timeout: 60_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const restore = stubEngineLifecycle(service);
  let browser = null;
  t.after(async () => {
    if (browser) await browser.close().catch(() => {});
    restore();
    await service.shutdown().catch(() => {});
  });
  const prof = await api(base, '/api/profiles', 'POST', { displayName: '虚构加备选分组档案', accountId: '00995544', activate: true });
  assert.ok(prof.json.activeProfileId || service.agent.store.activeProfileId);
  browser = await launchEdge(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(12000);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId);
  await page.click('#openPresetsNavButton');
  await page.click('#presetNewButton');
  await page.waitForSelector('#presetSelectAll');

  await page.evaluate(() => {
    const ui = window.jnuWorkbench;
    const mk = id => ({
      courseNumber: 'C-' + id, courseName: '课' + id, teachingClassId: 'TC-' + id, mode: 'grab', credits: 2,
      batchCode: 'B-PK', term: '2026-2027-2', teachingClassType: 'TJKC', place: '1-16周 星期二 第3节-第4节 虚构楼102',
    });
    ui.activePresetDraft.term = '2026-2027-2';
    ui.activePresetDraft.batchCode = 'B-PK';
    ui.activePresetDraft.targets = [mk('A'), mk('B'), mk('C')];
    ui.renderPresetEditor();
  });

  // 预设 [A, B]，给 B 添加 A（A 在目标组之前）：CR 复现的旧错误结果是 B 不变、A 被并进 C
  await page.click('[data-preset-add-fallback="1"]');
  await page.waitForSelector('#confirmAddPresetFallbacks');
  const firstLabel = await page.locator('.preset-fb-picker-item').first().textContent();
  assert.ok(firstLabel.includes('预设内独立目标') && firstLabel.includes('TC-A'), `首个候选应为 A：${firstLabel}`);
  await page.locator('[data-fb-cand="0"]').check();
  await page.click('#confirmAddPresetFallbacks');

  const after = await page.evaluate(() => {
    const targets = window.jnuWorkbench.activePresetDraft.targets;
    return {
      ids: targets.map(t => t.teachingClassId),
      fb: targets.map(t => t.fallbackForOrder ?? null),
      order: targets.map(t => t.order),
    };
  });
  assert.deepEqual(after, { ids: ['TC-B', 'TC-A', 'TC-C'], fb: [null, 1, null], order: [1, 2, 3] },
    'A 必须加进 B 组作为 B 的备选，C 保持独立首选');

  // 再验证 [A, B, C] 给 B 加 A 的原评审三元复现
  await page.evaluate(() => {
    const ui = window.jnuWorkbench;
    const mk = id => ({
      courseNumber: 'C-' + id, courseName: '课' + id, teachingClassId: 'TC-' + id, mode: 'grab', credits: 2,
      batchCode: 'B-PK', term: '2026-2027-2', teachingClassType: 'TJKC', place: '1-16周 星期二 第3节-第4节 虚构楼102',
    });
    ui.activePresetDraft.targets = [mk('A'), mk('B'), mk('C')];
    ui.renderPresetTargetsTable();
  });
  await page.click('[data-preset-add-fallback="1"]');
  await page.waitForSelector('#confirmAddPresetFallbacks');
  await page.locator('[data-fb-cand="0"]').check();
  await page.click('#confirmAddPresetFallbacks');
  const triple = await page.evaluate(() => window.jnuWorkbench.activePresetDraft.targets.map(t => t.teachingClassId));
  assert.deepEqual(triple, ['TC-B', 'TC-A', 'TC-C'], '[A,B,C] 给 B 添加 A 得到 [[B,A],[C]] 而非 [[B],[C,A]]');
});

test('预设勾选部分课程：全选半选、备选联动、只选首选、调序保持、不污染保存与部分加入', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const restore = stubEngineLifecycle(service);
  let browser = null;
  t.after(async () => {
    if (browser) await browser.close().catch(() => {});
    restore();
    await service.shutdown().catch(() => {});
  });
  const prof = await api(base, '/api/profiles', 'POST', { displayName: '虚构子集勾选档案', accountId: '00998877', activate: true });
  assert.ok(prof.json.activeProfileId || service.agent.store.activeProfileId);
  browser = await launchEdge(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(12000);
  page.on('dialog', d => d.accept());
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId);
  await page.click('#openPresetsNavButton');
  await page.click('#presetNewButton');
  await page.waitForSelector('#presetSelectAll');

  const futureIso = new Date(Date.now() + 3600_000).toISOString();
  await page.evaluate((futureIso) => {
    const ui = window.jnuWorkbench;
    const mk = (id, name, order, extra = {}) => ({
      courseNumber: 'C-' + id, courseName: name, teachingClassId: 'TC-' + id, mode: 'grab', credits: 2, order,
      batchCode: 'B-SEL', term: '2026-2027-2', teachingClassType: 'TJKC', place: '1-16周 星期一 第1节-第2节 虚构楼101', ...extra,
    });
    ui.activePresetDraft.term = '2026-2027-2';
    ui.activePresetDraft.batchCode = 'B-SEL';
    ui.activePresetDraft.startAt = futureIso;
    ui.activePresetDraft._startLocal = undefined;
    ui.activePresetDraft.targets = [
      mk('P1', '虚构首选P1', 1),
      mk('F1A', '虚构备选一', 2, { fallbackForOrder: 1 }),
      mk('F1B', '虚构备选二', 3, { fallbackForOrder: 1 }),
      mk('P2', '虚构独立首选P2', 4),
    ];
    ui.renderPresetEditor();
  }, futureIso);

  const state = () => page.evaluate(() => {
    const ui = window.jnuWorkbench;
    const all = document.querySelector('#presetSelectAll');
    return {
      boxes: Array.from(document.querySelectorAll('#presetTargetsBody input[data-preset-select]')).map(b => b.checked),
      selectAllChecked: all.checked, selectAllIndeterminate: all.indeterminate,
      applyDisabled: document.querySelector('#presetApplyButton').disabled,
      applyText: document.querySelector('#presetApplyButton').textContent,
      orders: Array.from(ui.selectedPresetOrders() || []).sort((a, b) => a - b),
      tcOrder: ui.activePresetDraft.targets.map(t => t.teachingClassId),
    };
  });
  const cbAt = i => page.locator('#presetTargetsBody input[data-preset-select]').nth(i);

  // 1) 默认全选，按钮文案含加入活动任务与数量，一键行为保留
  let s = await state();
  assert.deepEqual(s.boxes, [true, true, true, true]);
  assert.equal(s.selectAllChecked && !s.selectAllIndeterminate, true);
  assert.equal(s.applyDisabled, false);
  assert.match(s.applyText, /加入活动任务/);
  assert.match(s.applyText, /4/);
  assert.deepEqual(s.orders, [1, 2, 3, 4]);

  // 2) 允许只选首选：取消两个备选，首选仍勾选；表头半选、勾选数与 selectedPresetOrders 同步
  await cbAt(1).uncheck();
  await cbAt(2).uncheck();
  s = await state();
  assert.deepEqual(s.boxes, [true, false, false, true]);
  assert.equal(s.selectAllChecked, false);
  assert.equal(s.selectAllIndeterminate, true);
  assert.equal(s.applyDisabled, false);
  assert.match(s.applyText, /2/);
  assert.deepEqual(s.orders, [1, 4]);

  // 3) 取消首选连带取消其备选；勾备选自动带上首选
  await page.check('#presetSelectAll');
  s = await state();
  assert.deepEqual(s.orders, [1, 2, 3, 4]);
  await cbAt(0).uncheck();
  s = await state();
  assert.deepEqual(s.boxes, [false, false, false, true], '取消首选应连带取消它的全部备选');
  await cbAt(2).check();
  s = await state();
  assert.deepEqual(s.boxes, [true, false, true, true], '勾选备选应自动勾选所属首选但不强制勾其它备选');
  assert.deepEqual(s.orders, [1, 3, 4]);

  // 4) 调序重绘保持对象选择：独立首选 P2 上移整组后，勾选目标位置同步映射为 1、2、4
  await page.click('[data-preset-up="3"]');
  s = await state();
  assert.deepEqual(s.tcOrder, ['TC-P2', 'TC-P1', 'TC-F1A', 'TC-F1B']);
  assert.deepEqual(s.boxes, [true, true, false, true]);
  assert.deepEqual(s.orders, [1, 2, 4]);

  // 5) 半选状态点击表头全选框变为全选；再取消全选则空选禁用、应用给出提示且不入表
  await page.click('#presetSelectAll');
  s = await state();
  assert.deepEqual(s.orders, [1, 2, 3, 4]);
  assert.equal(s.selectAllChecked && !s.selectAllIndeterminate, true);
  await page.uncheck('#presetSelectAll');
  s = await state();
  assert.deepEqual(s.boxes, [false, false, false, false]);
  assert.equal(s.applyDisabled, true);
  assert.deepEqual(s.orders, []);
  await page.evaluate(() => window.jnuWorkbench.applyPresetToTasks());
  assert.match(await page.textContent('#presetMsgBox'), /请先勾选要加入活动任务的课程/);
  assert.equal(await page.evaluate(() => window.jnuWorkbench.state.courses.length), 0);

  // 6) 子集入表：按当前顺序选第 2、3 位（P1 与它的一个备选 F1A），仅这两项进入活动任务，原草稿与导出仍是 4 个目标
  await cbAt(1).check();
  await cbAt(2).check();
  s = await state();
  assert.deepEqual(s.orders, [2, 3]);
  const beforeDraftTargets = await page.evaluate(() => JSON.stringify(window.jnuWorkbench.activePresetDraft.targets));
  const batchResp = page.waitForResponse(r => r.url() === base + '/api/courses/batch-add' && r.request().method() === 'POST', { timeout: 5000 });
  await page.click('#presetApplyButton');
  const resp = await batchResp.catch(async err => { throw new Error('未发起 batch-add，页面提示：' + (await page.textContent('#presetMsgBox')) + ' | ' + err.message); });
  assert.equal(resp.status(), 200);
  await page.waitForFunction(() => window.jnuWorkbench.state.courses?.length === 2);
  const courses = await page.evaluate(() => window.jnuWorkbench.state.courses.map(c => ({ teachingClassId: c.teachingClassId, fallbackIds: c.fallbackIds || [] })));
  assert.deepEqual(courses.map(c => c.teachingClassId), ['TC-P1', 'TC-F1A']);
  assert.deepEqual(courses[0].fallbackIds.length, 1);
  assert.equal(await page.evaluate(() => JSON.stringify(window.jnuWorkbench.activePresetDraft.targets)), beforeDraftTargets, '应用子集不得修改原草稿目标或写入勾选字段');

  await page.click('#presetSaveButton');
  await page.waitForFunction(() => window.jnuWorkbench.activePresetDraft?.presetId);
  const presetId = await page.evaluate(() => window.jnuWorkbench.activePresetDraft.presetId);
  const exported = await api(base, `/api/presets/${presetId}/export`);
  assert.equal(exported.json.preset.targets.length, 4, '保存导出仍包含完整 4 个预设目标');
  for (const t of exported.json.preset.targets) {
    assert.equal('checked' in t || 'selected' in t || 'presetSelected' in t, false, '导出目标不得包含勾选状态字段');
  }
  assert.deepEqual(pageErrors, []);
});

test('预设表紧凑改版：组序合并、操作左移横排、拆列行高、重排转组、勾选子集与保存重开', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  const base = `http://127.0.0.1:${service.port}`;
  const restore = stubEngineLifecycle(service);
  let browser = null;
  t.after(async () => {
    if (browser) await browser.close().catch(() => {});
    restore();
    await service.shutdown().catch(() => {});
  });

  const p = await api(base, '/api/profiles', 'POST', { displayName: '紧凑预设虚构人', accountId: '007752' });
  const profileId = p.json.profile?.profileId || p.json.activeProfileId;
  const futureIso = new Date(Date.now() + 3600_000).toISOString();
  const place = '1-16周 星期一 第1节-第2节 番禺教学楼A栋101室（很长虚构地点名称）';
  await api(base, '/api/courses/batch-add', 'POST', {
    profileId,
    tasks: [
      { courseNumber: '02010015', courseName: '国际商务首选超长虚构名称用于验证单行省略效果', teacher: '虚构教师甲', teachingClassId: 'TC-COMP-1', testTeachingClassId: 'LAB-EX-1', mode: 'grab', startAt: futureIso, credit: 2, term: '2026-2027-2', batchCode: 'B-UI', teachingClassType: 'FANKC', place, order: 1 },
      { courseNumber: '02010015', courseName: '国际商务备选甲', teacher: '虚构教师乙', teachingClassId: 'TC-COMP-2', mode: 'grab', startAt: futureIso, credit: 2, term: '2026-2027-2', batchCode: 'B-UI', teachingClassType: 'FANKC', place: '3-17周 星期二 第3节-第4节 番禺B202', fallbackForOrder: 1, order: 2 },
      { courseNumber: '02010015', courseName: '国际商务备选乙', teacher: '虚构教师丙', teachingClassId: 'TC-COMP-3', mode: 'grab', startAt: futureIso, credit: 2, term: '2026-2027-2', batchCode: 'B-UI', teachingClassType: 'FANKC', place: '3-17周 星期三 第5节-第6节 番禺B203', fallbackForOrder: 1, order: 3 },
      { courseNumber: '02020020', courseName: '税收筹划虚构', teacher: '虚构教师丁', teachingClassId: 'TC-COMP-4', mode: 'grab', startAt: futureIso, credit: 3, term: '2026-2027-2', batchCode: 'B-UI', teachingClassType: 'TJKC', place: '1-16周 星期四 第7节-第8节 番禺C303', order: 4 },
      { courseNumber: '03030030', courseName: '蹲课独立目标虚构', teacher: '虚构教师戊', teachingClassId: 'TC-COMP-5', mode: 'snip', credit: 2, term: '2026-2027-2', batchCode: 'B-UI', teachingClassType: 'FANKC', place: '5-13周 星期五 第9节-第10节 番禺E305', order: 5 },
    ],
  });

  browser = await launchEdge(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(30000);
  page.setDefaultNavigationTimeout(30000);
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));
  page.on('dialog', d => d.accept());

  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.length === 5);
  await page.click('#openPresetsNavButton');
  await page.click('#presetNewButton');
  await page.getByRole('button', { name: '从当前任务导入目标', exact: true }).click();

  const badges = () => page.locator('#presetTargetsBody .plan-priority-badge').allTextContents();
  assert.deepEqual(await badges(), ['1-0', '1-1', '1-2', '2-0', '3-0'], '首选+两备选+第二组+蹲课独立项组序正确');
  assert.equal(await page.locator('#presetTargetsBody .order-badge, #presetTargetsBody .plan-role-summary').count(), 0, '取消重复行号与首选说明行');

  const headers = await page.locator('#presetEditorBox .preset-table thead th').evaluateAll(list =>
    list.filter(th => !th.classList.contains('hidden')).map(th => th.querySelector('input') ? '勾选' : th.textContent.trim()));
  assert.deepEqual(headers, ['勾选', '组序', '操作', '课程名称', '上课时间与地点', '教师', '学分', '模式', '课程号', '班号', '课型', '实验班']);

  const structure = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#presetTargetsBody tr.preset-target-row')];
    return {
      cellCounts: rows.map(r => r.children.length),
      seqHasBadgeAndHandle: rows.every(r => r.children[1].matches('.preset-seq-cell') && r.children[1].querySelectorAll('.plan-priority-badge, .drag-handle').length === 2),
      roleInThirdCell: rows.every(r => r.children[2].matches('.preset-actions-cell') && r.children[2].querySelectorAll(':scope > .plan-role').length === 1 && r.querySelectorAll('.preset-name-cell .plan-role').length === 0),
      independentTds: rows.every(r => r.children[3].querySelector('.preset-name-mini') && r.children[4].querySelector('.preset-time') && r.children[5].querySelector('.preset-teacher') && r.children[6].querySelector('.credit-input')),
      rolesControls: rows.map(r => {
        const role = r.querySelector('.plan-role');
        const items = [...role.children];
        const rects = items.map(el => el.getBoundingClientRect());
        return {
          text: role.textContent.replace(/\s+/g, ''),
          maxSpanY: Math.max(...rects.map(x => x.bottom)) - Math.min(...rects.map(x => x.top)),
          upLabel: role.querySelector('[data-preset-up]').getAttribute('aria-label'),
          downLabel: role.querySelector('[data-preset-down]').getAttribute('aria-label'),
          rmLabel: role.querySelector('[data-preset-remove]').getAttribute('aria-label'),
          rowH: r.getBoundingClientRect().height,
          seqTitle: r.querySelector('.plan-priority-badge').getAttribute('title'),
          childCount: items.length,
          upX: role.querySelector('[data-preset-up]').getBoundingClientRect().left,
          downX: role.querySelector('[data-preset-down]').getBoundingClientRect().left,
          rmX: role.querySelector('[data-preset-remove]').getBoundingClientRect().left,
          rmRightToNameLeft: r.querySelector('.preset-name-mini').getBoundingClientRect().left - role.querySelector('[data-preset-remove]').getBoundingClientRect().right,
          nameFontSize: getComputedStyle(r.querySelector('.preset-name-mini')).fontSize,
          nameFontWeight: getComputedStyle(r.querySelector('.preset-name-mini')).fontWeight,
        };
      }),
      primarySelectLabel: rows[0].querySelector('.plan-role select').selectedOptions[0].textContent,
      fallbackSelectLabel: rows[1].querySelector('.plan-role select').selectedOptions[0].textContent,
      fallbackHasIndependentOpt: [...rows[1].querySelectorAll('.plan-role select option')].some(o => o.value === '' && o.textContent === '改为独立首选'),
    };
  });
  assert.deepEqual(structure.cellCounts, [13, 13, 13, 13, 13]);
  assert.equal(structure.seqHasBadgeAndHandle, true, '组序格内徽章与拖柄并排');
  assert.equal(structure.roleInThirdCell, true, '.plan-role 在左侧第 3 格操作格，不在课程格内');
  assert.equal(structure.independentTds, true);
  for (const [i, r] of structure.rolesControls.entries()) {
    assert.ok(r.maxSpanY <= 27, `第 ${i} 行操作控件全部横排在同一行（纵向跨度 ${r.maxSpanY}）`);
    assert.equal(r.childCount, 5, `第 ${i} 行固定五槽位（归属/加备选或占位/上移/下移/移出）`);
    assert.equal(r.upLabel, '上移');
    assert.equal(r.downLabel, '下移');
    assert.equal(r.rmLabel, '移出预设');
    assert.ok(r.seqTitle.includes('组'), '组内说明在提示中');
    assert.ok(Math.abs(r.upX - structure.rolesControls[0].upX) < 0.5, `第 ${i} 行上移按钮与首选行 x 对齐`);
    assert.ok(Math.abs(r.downX - structure.rolesControls[0].downX) < 0.5, `第 ${i} 行下移按钮与首选行 x 对齐`);
    assert.ok(Math.abs(r.rmX - structure.rolesControls[0].rmX) < 0.5, `第 ${i} 行移出按钮与首选行 x 对齐`);
    assert.ok(r.rmRightToNameLeft >= 24, `第 ${i} 行操作区与课程名之间留有清晰空白间隙（${r.rmRightToNameLeft}px）`);
    assert.equal(r.nameFontSize, '14px', '课程名字号放大到 14px');
    assert.ok(Number(r.nameFontWeight) >= 700, '课程名加粗突出显示');
  }
  t.diagnostic('操作区槽位 x 坐标实测：' + JSON.stringify(structure.rolesControls.map(r => [r.upX, r.downX, r.rmX])));

  // #1824 上课时间与地点完整显示、不用省略号截断，单元格完整容纳
  const timeDisplay = await page.evaluate(() => {
    return [...document.querySelectorAll('#presetTargetsBody tr.preset-target-row')].map(tr => {
      const box = tr.querySelector('.preset-time');
      const text = tr.querySelector('.preset-time-text');
      const cs = getComputedStyle(text);
      const cell = tr.querySelector('.preset-time-cell');
      return {
        fullText: text.textContent,
        cellText: cell.innerText.replace(/\s+/g, ' ').trim(),
        textOverflow: cs.textOverflow,
        whiteSpace: cs.whiteSpace,
        overflow: cs.overflow,
        fitsVertically: box.getBoundingClientRect().height <= cell.getBoundingClientRect().height + 1,
      };
    });
  });
  for (const td of timeDisplay) {
    assert.equal(td.textOverflow, 'clip', '时间不再省略号截断');
    assert.equal(td.whiteSpace, 'normal', '超长教学时间允许换行完整显示');
    assert.equal(td.overflow, 'visible');
    assert.equal(td.fitsVertically, true, '时间格完整容纳全部文字不被裁切');
    assert.ok(td.cellText.includes(td.fullText), '时间全文在单元格内完整呈现');
  }

  // #1824 点击行任意位置切换勾选：点课程名、时间文本、组序徽章、勾选框本身均只切换一次
  const row3 = page.locator('#presetTargetsBody tr.preset-target-row').nth(3);
  const cb3 = row3.locator('input[data-preset-select]');
  assert.equal(await cb3.isChecked(), true);
  await row3.locator('.preset-name-mini').click();
  assert.equal(await cb3.isChecked(), false, '点击课程名所在位置切换勾选');
  assert.match(await page.locator('#presetApplyButton').textContent(), /（4）/);
  await row3.locator('.preset-time-text').click();
  assert.equal(await cb3.isChecked(), true, '点击上课时间位置再次切换勾选');
  await row3.locator('.preset-seq-badge').click();
  assert.equal(await cb3.isChecked(), false, '点击组序徽章位置切换勾选');
  await cb3.click();
  assert.equal(await cb3.isChecked(), true, '直接点勾选框只由原生切换一次（不重复触发）');
  assert.equal(await cb3.isChecked(), true);
  assert.equal(structure.primarySelectLabel, '改为备选…');
  assert.equal(structure.fallbackSelectLabel, '变更归属');
  assert.equal(structure.fallbackHasIndependentOpt, true, '备选可恢复独立首选');

  // 键盘聚焦时间格显示完整原文 Tooltip，悬停提示不丢原文
  await page.locator('#presetTargetsBody .preset-time').first().focus();
  await page.waitForTimeout(250);
  const tipInfo = await page.evaluate(() => {
    const bubble = document.querySelector('.kc-bubble');
    return bubble ? { visible: bubble.getAttribute('aria-hidden') === 'false', text: bubble.querySelector('.kc-bubble-text')?.textContent || '' } : null;
  });
  assert.ok(tipInfo && tipInfo.text.includes(place), '键盘聚焦时间格可查看完整教学时间原文: ' + JSON.stringify(tipInfo));

  // 上移第二组整组 -> 组号随组刷新
  await page.click('[data-preset-up="3"]');
  assert.deepEqual(await badges(), ['1-0', '2-0', '2-1', '2-2', '3-0']);
  assert.equal(await page.locator('.preset-target-row').first().locator('.tc-id-input').inputValue(), 'TC-COMP-4');
  await page.click('[data-preset-up="1"]');
  assert.deepEqual(await badges(), ['1-0', '1-1', '1-2', '2-0', '3-0']);

  // 拖拽转组：备选 F2（第 3 行）拖到首选 P2 下半区分割线 -> 立即成为 P2 第一备选
  const dragSnap = await page.evaluate(() => {
    const rows = document.querySelectorAll('#presetTargetsBody tr.preset-target-row');
    const from = rows[2], to = rows[3];
    const r = to.getBoundingClientRect();
    const dt = new DataTransfer();
    from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.bottom - 1, clientX: r.left + 30 }));
    const hasLine = to.classList.contains('drop-line-after');
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.bottom - 1, clientX: r.left + 30 }));
    from.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return hasLine;
  });
  assert.equal(dragSnap, true);
  assert.deepEqual(await badges(), ['1-0', '1-1', '2-0', '2-1', '3-0'], '拖拽转组后组序即时刷新');

  // 下拉恢复独立首选：将 P2 组里的 F2（现为第 2 组第 1 备选，第 4 行）恢复为独立首选
  await page.locator('.preset-target-row').nth(3).locator('.plan-role select').selectOption('');
  assert.deepEqual(await badges(), ['1-0', '1-1', '2-0', '3-0', '4-0'], '备选恢复独立首选后独占组号 3-0');
  assert.equal(await page.locator('.preset-target-row').nth(3).locator('[data-preset-mode]').isDisabled(), false, '恢复独立首选后模式按钮恢复可用');

  // 勾选子集：取消部分备选勾选，selectedPresetOrders 与应用按钮同步
  await page.locator('#presetTargetsBody input[data-preset-select]').nth(1).uncheck();
  const subset = await page.evaluate(() => ({
    orders: Array.from(window.jnuWorkbench.selectedPresetOrders() || []).sort((a, b) => a - b),
    applyText: document.getElementById('presetApplyButton').textContent,
  }));
  assert.equal(subset.orders.includes(2), false, '取消勾选的第 2 个目标不在选中 order 中');
  assert.ok(subset.applyText.includes('（' + subset.orders.length + '）'), '应用按钮数量与勾选子集一致: ' + subset.applyText);
  await page.check('#presetSelectAll');

  // 保存并从服务端重开：order、fallbackForOrder 与组序显示完整往返
  await page.fill('#presetNameInput', '紧凑预设保存虚构');
  await page.click('#presetSaveButton');
  await page.waitForFunction(() => Boolean(window.jnuWorkbench.activePresetDraft?.presetId));
  const presetId = await page.evaluate(() => window.jnuWorkbench.activePresetDraft.presetId);
  await page.click('#workspaceNav [aria-controls="grabTasksPage"]');
  await page.click('#openPresetsNavButton');
  await page.selectOption('#presetListBox', presetId);
  await page.waitForFunction(id => window.jnuWorkbench.activePresetDraft?.presetId === id, presetId);

  const exported = (await api(base, `/api/presets/${presetId}/export`)).json.preset;
  const Rules = require('../public/lib/course-rules');
  const groups = Rules.targetGroups(exported.targets);
  const expectedBadges = [];
  groups.forEach((g, gi) => g.forEach((_, rank) => expectedBadges.push((gi + 1) + '-' + rank)));
  assert.equal(exported.targets.length, 5, '保存重开保留完整 5 个目标');
  assert.deepEqual(exported.targets.map(t => t.order), [1, 2, 3, 4, 5]);
  assert.deepEqual(await badges(), expectedBadges, '重开后显示组序与服务端保存分组一致');
  assert.deepEqual(await page.locator('#presetTargetsBody .plan-priority-badge').allTextContents(), expectedBadges);

  // 多视口与双页：无页面级横向溢出、行高保持约 40px、表内横滚且左侧操作列在首屏可见
  const layoutSnapshots = [];
  for (const [width, height] of [[980, 680], [1280, 860], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(60);
    layoutSnapshots.push(await page.evaluate(label => {
      const pageEl = document.getElementById('presetsPage');
      const scrollEl = document.querySelector('#presetsPage .preset-table-scroll');
      const sr = scrollEl.getBoundingClientRect();
      const firstRow = document.querySelector('#presetTargetsBody tr.preset-target-row');
      const actRight = firstRow.querySelector('td.preset-actions-cell').getBoundingClientRect().right;
      const hs = [...document.querySelectorAll('#presetTargetsBody tr.preset-target-row')].map(tr => tr.getBoundingClientRect().height);
      return {
        label, maxRowH: Math.max(...hs), minRowH: Math.min(...hs),
        pageOverflow: pageEl.scrollWidth - pageEl.clientWidth,
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        tableInternalScroll: scrollEl.scrollWidth > scrollEl.clientWidth + 2,
        actionsVisibleInViewport: actRight <= sr.right + 1,
      };
    }, width + 'x' + height));
  }
  for (const s of layoutSnapshots) {
    assert.ok(s.pageOverflow <= 2 && s.docOverflow <= 1, '页面级无横向溢出: ' + JSON.stringify(s));
    assert.ok(s.maxRowH <= 44, '行高保持紧凑（≤44px）: ' + JSON.stringify(s));
    assert.equal(s.actionsVisibleInViewport, true, '左侧操作列在可视区内: ' + JSON.stringify(s));
  }
  assert.ok(layoutSnapshots.some(s => s.tableInternalScroll), '980/窄容器下在表内横向滚动');
  t.diagnostic('各视口预设行高与布局实测：' + JSON.stringify(layoutSnapshots));

  await page.setViewportSize({ width: 1280, height: 860 });
  await page.evaluate(() => {
    window.jnuWorkbench.workspace.openPair('grabTasksPage', 'presetsPage');
    window.jnuWorkbench.renderPresetTargetsTable();
  });
  await page.waitForTimeout(80);
  const splitInfo = await page.evaluate(() => {
    const pageEl = document.getElementById('presetsPage');
    const scrollEl = pageEl.querySelector('.preset-table-scroll');
    const sr = scrollEl.getBoundingClientRect();
    const firstRow = pageEl.querySelector('#presetTargetsBody tr.preset-target-row');
    const actRight = firstRow.querySelector('td.preset-actions-cell').getBoundingClientRect().right;
    const rowH = firstRow.getBoundingClientRect().height;
    return {
      pageOverflow: pageEl.scrollWidth - pageEl.clientWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      internalScroll: scrollEl.scrollWidth > scrollEl.clientWidth + 2,
      actionsVisible: actRight <= sr.right + 1,
      rowH,
    };
  });
  assert.ok(splitInfo.pageOverflow <= 2 && splitInfo.docOverflow <= 1, '双页下预设页无页面级横向溢出: ' + JSON.stringify(splitInfo));
  assert.equal(splitInfo.internalScroll, true, '双页下表格内部横向滚动');
  assert.equal(splitInfo.actionsVisible, true, '双页窄栏下左侧操作列无需横滚即可操作');
  assert.ok(splitInfo.rowH <= 44, '双页下行高同样紧凑: ' + splitInfo.rowH);
  t.diagnostic('双页预设行高与横滚实测：' + JSON.stringify(splitInfo));

  assert.deepEqual(pageErrors, [], '无页面未捕获异常');
});


test('预设交互优化（#2282/#2287/#2289）：任务自动带学期、缺学期手输提示格式且不锁定、跨期阻止、目录新建与已有下拉往返', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  const service = await startServer(0);
  const base = serviceUrl(service);
  let page;
  try {
    const profile = await api(base, '/api/profiles', 'POST', { displayName: '预设交互虚构', accountId: '009966' });
    const profileId = profile.json.activeProfileId;
    service.agent.store.state.courses.push(
      { id: 'pt-task-1', mode: 'snip', status: 'idle', order: 1, courseNumber: 'PT001', courseName: '任务课甲虚构', teachingClassId: 'PTC001', term: '2026-2027-2', batchCode: 'B-PT', credit: 2, teachingClassType: 'TJKC', teachingPlace: '1-16周 星期一 第1节-第2节 P101', dryRun: true },
      { id: 'pt-task-2', mode: 'snip', status: 'idle', order: 2, courseNumber: 'PT002', courseName: '任务课乙虚构', teachingClassId: 'PTC002', term: '2026-2027-2', batchCode: 'B-PT', credit: 2, teachingClassType: 'TJKC', teachingPlace: '1-16周 星期二 第3节-第4节 P102', dryRun: true },
    );
    service.agent.store.save();
    const cat = makeCatalog('A', 'B-A');
    await api(base, '/api/catalogs/import', 'POST', { profileId, payload: cat, confirm: true });

    page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(base);
    await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.length >= 2);

    await page.click('#openPresetsNavButton');
    await page.click('#presetNewButton');
    await page.getByRole('button', { name: '从当前任务导入目标', exact: true }).click();
    assert.equal(await page.inputValue('#presetTermInput'), '2026-2027-2', '从任务导入自动带出学期');
    assert.equal(await page.locator('#presetTermInput').isEditable(), false, '任务已唯一带出学期时不需手改');
    await page.fill('#presetNameInput', '任务学期自动预设');
    await page.click('#presetSaveButton');
    await page.waitForFunction(() => window.jnuWorkbench.activePresetDraft?.presetId);
    const firstSavedId = await page.evaluate(() => window.jnuWorkbench.activePresetDraft.presetId);
    const firstSaved = (await api(base, '/api/presets')).json.items.find(p => p.presetId === firstSavedId);
    assert.equal(firstSaved.term, '2026-2027-2', '保存后后端返回推断学期');
    assert.equal(await page.inputValue('#presetTermInput'), firstSaved.term, '输入框回显后端返回的 preset.term');

    // 任务与预设均无学期时允许手输：给格式提示、输入不锁定、可再次修改
    await page.click('#presetNewButton');
    await page.waitForFunction(() => !window.jnuWorkbench.activePresetDraft?.presetId);
    assert.equal(await page.locator('#presetTermInput').isEditable(), true);
    assert.equal(await page.getAttribute('#presetTermInput', 'placeholder'), 'xxxx-xxxx-x');
    assert.match(await page.innerText('#presetTermHint'), /xxxx-xxxx-x/);
    assert.match(await page.innerText('#presetTermHint'), /学年/);
    await page.fill('#presetTermInput', '2026-2027-1');
    assert.equal(await page.locator('#presetTermInput').isEditable(), true, '输入学期后仍可继续修改');
    await page.fill('#presetTermInput', '2026-2027-3');
    assert.equal(await page.inputValue('#presetTermInput'), '2026-2027-3');
    await page.fill('#presetNameInput', '手输学期可改预设');
    await page.getByRole('button', { name: '手动加一行' }).click();
    const manualRow = page.locator('.preset-target-row').first();
    await manualRow.locator('.cn-id-input').fill('MC001');
    await manualRow.locator('.tc-id-input').fill('MTC001');
    await manualRow.getByLabel('课型代码').fill('XGXK');
    await page.fill('#presetBatchInput', 'B-MANUAL');
    await page.click('#presetSaveButton');
    await page.waitForFunction(() => window.jnuWorkbench.activePresetDraft?.presetId);
    const secondSavedId = await page.evaluate(() => window.jnuWorkbench.activePresetDraft.presetId);
    const secondSaved = (await api(base, '/api/presets')).json.items.find(p => p.presetId === secondSavedId);
    assert.equal(secondSaved.term, '2026-2027-3', '手输学期经后端确认后保存并回显');
    assert.equal(await page.inputValue('#presetTermInput'), '2026-2027-3');

    // 跨学期目标阻止保存且不落盘
    await page.click('#presetNewButton');
    await page.waitForFunction(() => !window.jnuWorkbench.activePresetDraft?.presetId);
    const beforeCrossCount = (await api(base, '/api/presets')).json.items.length;
    await page.evaluate(() => {
      const ui = window.jnuWorkbench;
      ui.activePresetDraft.targets = [
        { courseNumber: 'CX001', courseName: '跨期甲虚构', credits: 2, teachingClassId: 'CXC001', mode: 'snip', batchCode: 'B-PT', teachingClassType: 'TJKC', term: '2026-2027-2' },
        { courseNumber: 'CX002', courseName: '跨期乙虚构', credits: 2, teachingClassId: 'CXC002', mode: 'snip', batchCode: 'B-PT', teachingClassType: 'TJKC', term: '2026-2027-1' },
      ];
      ui.renderPresetTargetsTable();
    });
    assert.match(await page.innerText('#presetTermHint'), /目标学期不一致/);
    await page.click('#presetSaveButton');
    await page.locator('#presetMsgBox', { hasText: '目标学期不一致' }).waitFor();
    assert.equal((await api(base, '/api/presets')).json.items.length, beforeCrossCount, '跨期预设不落盘');

    // 目录下拉：已有多个预设时仍默认/可选「新建预设」直接新建，也能下拉选已有预设加入并往返
    await page.click('#openCatalogsButton');
    await page.waitForSelector('#catalogRowsBody input[data-cat-row]');
    await page.check('input[data-cat-row*="|TC-A-1|"]');
    await page.selectOption('#catalogPresetSelect', '');
    assert.equal(await page.inputValue('#catalogPresetSelect'), '');
    const directCreate = page.waitForResponse(r => r.url().endsWith('/api/presets') && r.request().method() === 'POST');
    await page.click('#addCheckedCatalogRowsButton');
    assert.equal((await directCreate).ok(), true);
    await page.locator('#toast', { hasText: /已新建预设/ }).waitFor();
    const allAfterCreate = (await api(base, '/api/presets')).json.items;
    assert.equal(allAfterCreate.length, beforeCrossCount + 1, '已有预设存在时选「新建预设」仍直接新建独立预设');
    const thirdId = await page.evaluate(() => window.jnuWorkbench.catalogPresetId);

    await page.check('input[data-cat-row*="|TC-A-2|"]');
    await page.selectOption('#catalogPresetSelect', firstSavedId);
    assert.equal(await page.inputValue('#catalogPresetSelect'), firstSavedId, '下拉切到已有预设');
    const mergePut = page.waitForResponse(r => r.url().endsWith('/api/presets/' + firstSavedId) && r.request().method() === 'PUT');
    await page.click('#addCheckedCatalogRowsButton');
    assert.equal((await mergePut).ok(), true);
    await page.locator('#toast', { hasText: /已加入预设/ }).waitFor();
    const mergedExisting = (await api(base, '/api/presets')).json.items.find(p => p.presetId === firstSavedId);
    assert.equal(mergedExisting.targets.length, 3, '加入已有预设追加新目标');
    assert.equal(mergedExisting.term, '2026-2027-2', '已有预设学期保持不变');

    await page.selectOption('#catalogPresetSelect', '');
    assert.equal(await page.inputValue('#catalogPresetSelect'), '');
    await page.selectOption('#catalogPresetSelect', thirdId);
    assert.equal(await page.inputValue('#catalogPresetSelect'), thirdId, '已有与新建可往返选择');

    // #2304：学期提示不出现「后端/回显」，自动识别文案简洁，已保存预设隐藏提示
    await page.click('#openPresetsNavButton');
    await page.selectOption('#presetListBox', firstSavedId);
    assert.equal(await page.locator('#presetTermHint').isHidden(), true, '已保存预设隐藏多余学期提示');
    await page.evaluate(() => { window.jnuWorkbench.presetDrafts.delete(''); });
    await page.click('#presetNewButton');
    await page.waitForFunction(() => !window.jnuWorkbench.activePresetDraft?.presetId && window.jnuWorkbench.activePresetDraft?.targets.length === 0);
    await page.getByRole('button', { name: '从当前任务导入目标', exact: true }).click();
    assert.equal(await page.innerText('#presetTermHint'), '从任务自动识别', '自动识别提示文案简洁');
    assert.ok(!(await page.innerText('#presetTermHint')).match(/后端|回显/));

    // #2304：新建 POST 在途期间用户切换目录下拉，响应返回后不得抢回下拉或强切右侧编辑器
    await page.click('#openCatalogsButton');
    await page.waitForSelector('#catalogRowsBody input[data-cat-row*="|TC-A-1|"]');
    await page.check('input[data-cat-row*="|TC-A-1|"]');
    await page.selectOption('#catalogPresetSelect', '');
    let releasePost = () => {};
    const postGate = new Promise(resolve => { releasePost = resolve; });
    let markPostArrived = () => {};
    const postArrived = new Promise(resolve => { markPostArrived = resolve; });
    let delayedPosts = 0;
    await page.route('**/api/presets', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      delayedPosts++;
      markPostArrived();
      await postGate;
      return route.continue();
    });
    try {
      await page.click('#addCheckedCatalogRowsButton');
      await postArrived;
      assert.equal(delayedPosts, 1, '新建请求已发出并在途');
      await page.selectOption('#catalogPresetSelect', firstSavedId);
      assert.equal(await page.inputValue('#catalogPresetSelect'), firstSavedId);
      releasePost();
      await page.locator('#toast', { hasText: /已新建预设/ }).waitFor();
      await page.waitForTimeout(150);
      assert.equal(await page.inputValue('#catalogPresetSelect'), firstSavedId, '在途返回后保留下拉当前选择');
      assert.equal(await page.evaluate(() => window.jnuWorkbench.catalogPresetId), firstSavedId, 'catalogPresetId 不被新预设覆盖');
    } finally {
      releasePost();
      await page.unroute('**/api/presets');
    }

    // #2304：目标均无学期时不发 POST，复用已确认合并目标打开可补填学期草稿
    let noTermPosts = 0;
    const onReq = req => { if (req.url().endsWith('/api/presets') && req.method() === 'POST') noTermPosts++; };
    page.on('request', onReq);
    try {
      await page.evaluate(async () => {
        const ui = window.jnuWorkbench;
        ui.presetDrafts.delete('');
        ui.activePresetDraft = null;
        ui._catKnownRows.set('synthetic|NO-TERM-1', {
          cand: { courseNumber: 'NT001', id: 'NTC001', courseName: '无学期目录课虚构', creditNum: 2, teacherName: '教师', teachingPlace: '1-16周 星期四 第1节-第2节 N101', teachingClassType: 'TJKC', batchCode: 'B-NOTERM', term: '' },
          cat: { term: '', batchCode: 'B-NOTERM', teachingClassType: 'TJKC', complete: true, batchName: '无学期批次' },
          testId: '',
          source: null,
        });
        ui.catalogCheckedKeys.add('synthetic|NO-TERM-1');
        ui.renderCatalogPresets();
      });
      await page.selectOption('#catalogPresetSelect', '');
      await page.click('#addCheckedCatalogRowsButton');
      await page.locator('#presetMsgBox', { hasText: '请填写学期' }).waitFor();
      await page.waitForTimeout(100);
      assert.equal(noTermPosts, 0, '目标均无学期时不发送新建 POST');
      assert.equal(await page.locator('#presetTermInput').isEditable(), true, '草稿学期输入框可手输');
      assert.equal(await page.inputValue('#presetTermInput'), '');
      assert.match(await page.innerText('#presetTermHint'), /xxxx-xxxx-x.*学年/);
      assert.ok(!(await page.innerText('#presetTermHint')).match(/后端|回显/));
      assert.match(await page.innerText('#presetMsgBox'), /请填写学期.*xxxx-xxxx-x/);
      assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.activePresetDraft.targets.map(t => t.teachingClassId)), ['NTC001'], '草稿复用已确认的合并目标');
      assert.equal(await page.evaluate(() => typeof window.jnuWorkbench.openCatalogNewPresetDraft), 'undefined', '已删除多余中转草稿方法');
    } finally {
      page.off('request', onReq);
    }
    assert.deepEqual(errors, [], '全程无未捕获异常');
  } finally {
    if (page) await page.close().catch(() => {});
    await browser.close().catch(() => {});
    await service.shutdown();
  }
});
