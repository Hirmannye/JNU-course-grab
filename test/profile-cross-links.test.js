'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-profile-links-'));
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

async function api(base, pathname, method = 'GET', body) {
  const res = await fetch(base + pathname, {
    method,
    headers: { 'Content-Type': 'application/json', Connection: 'close' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch (_) { json = { raw: text }; }
  if (res.status >= 400) throw new Error(`${method} ${pathname} -> ${res.status} ${text.slice(0, 300)}`);
  return json;
}

async function seedProfile(base, name, accountId, courses, presetTargets) {
  const created = await api(base, '/api/profiles', 'POST', { displayName: name, accountId });
  const profileId = created.profileId || created.profile?.profileId || created.state?.activeProfileId;
  assert.ok(profileId, '创建档案返回 profileId');
  await api(base, '/api/profiles/activate', 'POST', { profileId });
  const listPayload = { schemaVersion: 1, kind: 'course-list', courses };
  const preview = await api(base, `/api/profiles/${profileId}/course-list/preview`, 'POST', { profileId, payload: listPayload });
  const baseFingerprint = preview.baseFingerprint || preview.fingerprint || preview.summary?.baseFingerprint;
  await api(base, `/api/profiles/${profileId}/course-list/apply`, 'POST', {
    profileId, confirm: true, baseFingerprint,
    payload: listPayload,
  });
  let preset = null;
  if (presetTargets) {
    const saved = await api(base, '/api/presets', 'POST', {
      profileId,
      preset: {
        schemaVersion: 1, kind: 'selection-preset', name: name + '本期预设', term: '2026-2027-2', batchCode: 'B1',
        targets: presetTargets.map((t, i) => ({
          courseName: t.name, courseNumber: t.code || ('KC' + (i + 1)), teachingClassId: t.tc || ('TC' + (i + 1)),
          teachingClassType: 'TJKC', credits: t.credits, order: i + 1, mode: 'snip',
        })),
      },
    });
    preset = saved.preset;
  }
  await api(base, '/api/settings', 'PATCH', { profileId, snipMinSeconds: 20, snipMaxSeconds: 30, creditTerm: '2026-2027-2', termCreditLimit: 22, termCredits: 0 });
  return { profileId, preset };
}

test('当前档案跨功能联动：规划对比本期预设、目录培养方案推荐与档案概览（虚构数据）', async t => {
  const service = await startServer(0);
  const base = 'http://127.0.0.1:' + service.port;
  let browser = null;
  try {
    const a = await seedProfile(base, '虚构档案甲', '009951', [
      { name: '甲课', credits: 2, category: '必修', group: '', status: '待修' },
      { name: '乙课', credits: 3, category: '必修', group: '', status: '待修' },
      { name: '丙课', credits: 1, category: '通识', group: '', status: '待修' },
    ], [
      { name: '甲课', credits: 2, code: 'A01' },
      { name: '乙课', credits: 4, code: 'B01' },
      { name: '丁课', credits: 2, code: 'D01' },
    ]);
    const b = await seedProfile(base, '虚构档案乙', '009952', [
      { name: '乙档案专属课', credits: 2, category: '必修', group: '', status: '待修' },
    ], [{ name: '乙档案专属课', credits: 2, code: 'Z01' }]);

    const savedForB = await api(base, '/api/academic-progress?profileId=' + b.profileId).catch(() => ({ progress: null }));
    assert.ok(!savedForB.progress, 'B 起初无学业存档');

    // 为 B 放一份本地学业存档（含节点缺口课程），用于目录培养方案推荐
    const progressB = {
      requiredCredits: 40, earnedCredits: 10, currentCredits: 0, currentTerm: '2026-2027-1', selectionTerm: '2026-2027-2',
      nodes: [{ id: 'n1', name: '专业必修', kind: '必修', requiredCredits: 20, earnedCredits: 0, currentCredits: 0,
        courses: [{ courseNumber: 'P01', courseName: '乙档案培养方案推荐课', credits: 2, status: '不及格' }] }],
      categories: [],
    };
    const dirB = path.join(runtimeDir, 'profiles', b.profileId);
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(path.join(dirB, 'academic-progress.json'), JSON.stringify({
      profileId: b.profileId, accountId: '009952', savedAt: '2026-12-20T12:00:00.000Z', progress: progressB,
    }));
    const readBack = await api(base, '/api/academic-progress?profileId=' + b.profileId);
    assert.ok(readBack.progress, '写入磁盘的本机学业存档可被读取');

    // 为 B 的目录准备一份含推荐课的目录快照
    await api(base, '/api/catalogs', 'POST', {
      profileId: b.profileId,
      payload: {
        schemaVersion: 1, kind: 'course-catalog', term: '2026-2027-2', batchCode: 'B1', batchName: '虚构批次B1',
        typeCode: 'XGXK', teachingClassType: 'TJKC', campus: '2', fetchedAt: '2026-12-20T10:00:00.000Z', complete: true,
        rows: [
          { courseNumber: 'P01', teachingClassId: 'P01T', courseName: '乙档案培养方案推荐课', credits: 2, teachingClassType: 'TJKC', term: '2026-2027-2', batchCode: 'B1', canSelect: true },
          { courseNumber: 'Q99', teachingClassId: 'Q99T', courseName: '乙档案其他课', credits: 2, teachingClassType: 'TJKC', term: '2026-2027-2', batchCode: 'B1', canSelect: true },
        ],
      },
    });

    await api(base, '/api/profiles/activate', 'POST', { profileId: a.profileId });

    browser = await launchEdge(t);
    if (!browser) { await service.shutdown(); return; }
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.setDefaultTimeout(30000);
    page.setDefaultNavigationTimeout(30000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId);

    // 1) 未来规划与本期预设对比
    await page.click('#workspaceNav button[aria-controls="planningPage"]');
    await page.waitForSelector('#planningPresetCompare .ap-plan-info');
    await page.waitForFunction(() => document.querySelector('#planningPresetCompare')?.textContent.includes('未进预设 1 门'));
    const compareText = await page.textContent('#planningPresetCompare');
    assert.match(compareText, /候选 3 门/);
    assert.match(compareText, /已进预设 1 门/);
    assert.match(compareText, /未进预设 1 门/);
    assert.match(compareText, /学分待核对 1 门/);
    assert.match(compareText, /预设另有 1 门不在候选清单/);
    assert.match(await page.textContent('#planningPresetCompare'), /丙课/);
    assert.doesNotMatch(await page.textContent('#planningPresetCompare table'), /甲课|乙课/);
    assert.match(await page.textContent('#planningCompareMatchButton'), /1 门/);
    const disabledInitially = await page.isDisabled('#planningCompareMatchButton');
    assert.equal(disabledInitially, false, '有未进预设课程时可点击匹配');

    await page.click('#planningCompareMatchButton');
    await page.waitForSelector('#catPlannedOnly');
    assert.equal(await page.isChecked('#catPlannedOnly'), true);
    const overrideKeys = await page.evaluate(() => window.jnuWorkbench._plannedOnlyKeys || null);
    assert.deepEqual(overrideKeys, ['丙课#1'], '目录临时筛选键为未进预设的那门课');
    assert.equal(await page.locator('#modalBackdrop:not(.hidden)').count(), 0, '跳转目录不开弹窗');

    // 目录培养方案推荐：甲没有本地学业存档 → 提示先读学业，不访问学校、不跳目录
    await page.click('#workspaceNav button[aria-controls="catalogPage"]');
    await page.waitForSelector('#catalogPlanRecommendButton');
    await page.click('#catalogPlanRecommendButton');
    await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('学业完成存档'));
    assert.match(await page.textContent('#toast'), /学业情况/);

    // 2) 档案概览与切档隔离
    await page.click('#workspaceNav button[aria-controls="profilesPage"]');
    await page.waitForSelector('#profileCurrentSummary');
    await page.waitForFunction(() => document.querySelector('#profileCurrentSummary')?.textContent.includes('虚构档案甲'));
    await page.waitForFunction(() => document.querySelector('#profileCurrentSummary')?.textContent.includes('暂无本机存档'));
    const summaryA = await page.textContent('#profileCurrentSummary');
    assert.match(summaryA, /候选课程 3 门/);
    assert.match(summaryA, /本档案预设 1 个/);
    assert.match(summaryA, /暂无本机存档/);

    // 概览「学业完成」按钮跳到学业页并在页内打开面板（不开弹窗）
    await page.locator('#profileCurrentSummaryBlock button', { hasText: '学业完成' }).click();
    await page.waitForSelector('#academicPanel:not([hidden])');
    assert.equal(await page.evaluate(() => document.querySelector('.workspace-page:not([hidden])')?.id), 'creditsPage');
    assert.equal(await page.locator('#modalBackdrop:not(.hidden)').count(), 0);

    // 切到档案乙：候选/预设/学业存档全部换成乙的
    await page.click('#workspaceNav button[aria-controls="profilesPage"]');
    await page.selectOption('#profileSelect', b.profileId);
    await page.waitForFunction(id => window.jnuWorkbench?.state?.activeProfileId === id, b.profileId);
    await page.click('#workspaceNav button[aria-controls="profilesPage"]');
    await page.waitForFunction(() => document.querySelector('#profileCurrentSummary')?.textContent.includes('虚构档案乙'));
    await page.waitForFunction(() => document.querySelector('#profileCurrentSummary')?.textContent.includes('保存于'));
    const summaryB = await page.textContent('#profileCurrentSummary');
    assert.match(summaryB, /候选课程 1 门/);

    await page.click('#workspaceNav button[aria-controls="planningPage"]');
    await page.waitForFunction(() => document.querySelector('#planningPresetCompare')?.textContent.includes('乙档案专属课'));
    const compareB = await page.textContent('#planningPresetCompare');
    assert.match(compareB, /已进预设 1 门/);
    assert.match(compareB, /未进预设 0 门/);
    assert.doesNotMatch(compareB, /甲课|丙课/);
    assert.equal(await page.isDisabled('#planningCompareMatchButton'), true, '全部已进预设时禁用匹配按钮');

    // 培养方案推荐目录：B 有本地学业存档与目录快照 → 进入目录并显示缺口推荐面板
    await page.click('#workspaceNav button[aria-controls="catalogPage"]');
    await page.waitForSelector('#catalogPlanRecommendButton');
    await page.click('#catalogPlanRecommendButton');
    await page.waitForFunction(() => document.getElementById('catalogGaps')?.hidden === false);
    await page.waitForFunction(() => document.getElementById('catalogScope')?.textContent.includes('培养方案缺口推荐'));
    const panelState = await page.evaluate(() => ({
      groupHasProgress: Boolean(document.getElementById('catAcademicGroup')?.progress),
      options: document.getElementById('catAcademicGroup')?.options.length || 0,
      scope: document.getElementById('catalogScope')?.textContent || '',
    }));
    assert.equal(panelState.groupHasProgress, true, '目录带上当前档案的学业进度');
    assert.ok(panelState.options > 1, '生成培养方案分类筛选');
    assert.match(panelState.scope, /培养方案缺口推荐/);
    if (await page.isChecked('#catAvailableOnly')) await page.uncheck('#catAvailableOnly');
    await page.selectOption('#catAcademicGroup', '*');
    await page.waitForFunction(() => document.querySelector('#catalogRowsBody')?.textContent.includes('乙档案培养方案推荐课'));
    const rowsText = await page.textContent('#catalogRowsBody');
    assert.ok(rowsText.includes('乙档案培养方案推荐课'), '目录展示当前档案的目录快照课程 ' + rowsText.slice(0, 120));

    // 切回档案甲：档案概览跟着变回甲，说明不串档
    await page.click('#workspaceNav button[aria-controls="profilesPage"]');
    await page.selectOption('#profileSelect', a.profileId);
    await page.waitForFunction(id => window.jnuWorkbench?.state?.activeProfileId === id, a.profileId);
    await page.click('#workspaceNav button[aria-controls="profilesPage"]');
    await page.waitForFunction(() => document.querySelector('#profileCurrentSummary')?.textContent.includes('虚构档案甲'));
    await page.waitForFunction(() => document.querySelector('#profileCurrentSummary')?.textContent.includes('暂无本机存档'));
    assert.match(await page.textContent('#profileCurrentSummary'), /暂无本机存档/);

    assert.deepEqual(errors, [], '无页面异常');
  } finally {
    if (browser) await browser.close().catch(() => {});
    await service.shutdown();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
