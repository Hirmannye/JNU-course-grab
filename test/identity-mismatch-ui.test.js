'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-identity-ui-'));
process.env.JNU_RUNTIME_DIR = runtimeDir;
const { startServer } = require('../src/server');

function findEdge() {
  return [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean).find(p => fs.existsSync(p)) || null;
}

async function setupPage(t) {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge'); return null; }
  const service = await startServer(0);
  t.after(async () => {
    await service.shutdown().catch(() => {});
  });
  const browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
  t.after(async () => {
    await browser.close().catch(() => {});
  });
  const base = `http://127.0.0.1:${service.port}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.jnuWorkbench?.state));
  return { service, browser, base, page, errors };
}

async function createActiveProfile(base, page, service, displayName, accountId) {
  const res = await fetch(base + '/api/profiles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName, accountId, activate: true }),
  });
  assert.ok(res.ok, '创建虚构档案成功');
  await page.evaluate(() => fetch(location.origin + '/api/state').then(r => r.json()).then(s => window.jnuWorkbench.renderState(s)));
  const profileId = await page.evaluate(() => window.jnuWorkbench.state.activeProfileId);
  assert.equal(service.agent.store.activeProfileId, profileId);
  return { profileId, accountId };
}

async function fetchState(base) {
  const res = await fetch(base + '/api/state');
  assert.ok(res.ok);
  return res.json();
}

async function assertIdentityPopup(page, expectedCode, actualAccount) {
  await page.waitForSelector('#kcPopconfirm:not([hidden])');
  const info = await page.evaluate(() => {
    const pc = document.getElementById('kcPopconfirm');
    const cancel = pc.querySelector('.kc-pc-cancel').getBoundingClientRect();
    const confirm = pc.querySelector('.kc-pc-confirm').getBoundingClientRect();
    return {
      danger: pc.classList.contains('is-danger'),
      title: document.getElementById('kcPcTitle').textContent,
      detail: document.getElementById('kcPcDetail').textContent,
      cancelText: pc.querySelector('.kc-pc-cancel').textContent,
      confirmText: pc.querySelector('.kc-pc-confirm').textContent,
      cancelLeft: cancel.left < confirm.left,
    };
  });
  assert.deepEqual(info, {
    danger: true,
    title: '登录学号与档案学号不一致',
    detail: `当前登录学号 ${expectedCode || '（未能识别）'}，档案学号 ${actualAccount || '（未填写）'}。继续操作会把学校会话里的已选与课表写入当前档案。`,
    cancelText: '取消并返回',
    confirmText: '关闭检验继续',
    cancelLeft: true,
  });
}

test('身份不一致弹窗：启动 409 取消并返回不重试不改设置，红字提示一次原因', { timeout: 60_000 }, async t => {
  const ctx = await setupPage(t);
  if (!ctx) return;
  const { base, page, service, errors } = ctx;
  const { profileId } = await createActiveProfile(base, page, service, '身份甲', '00111');

  let startCalls = 0;
  const startBodies = [];
  await page.route('**/api/start', async route => {
    startCalls++;
    startBodies.push(route.request().postDataJSON());
    await route.fulfill({
      status: 409, contentType: 'application/json',
      body: JSON.stringify({ ok: false, code: 'IDENTITY_MISMATCH', error: '登录学号与档案学号不一致', identity: { profileId, expected: '00111', actual: '00999' } }),
    });
  });
  await page.click('[aria-controls="snipTasksPage"]');
  await page.click('#startSnipButton');
  await assertIdentityPopup(page, '00999', '00111');
  await page.click('#kcPopconfirm .kc-pc-cancel');
  await page.waitForFunction(() => !window.Popconfirm.isOpen() && (document.getElementById('toast')?.textContent || '').includes('已取消'));
  assert.equal(startCalls, 1, '取消后不重试启动请求');
  assert.deepEqual(startBodies, [{ mode: 'snip' }]);
  assert.equal((await fetchState(base)).settings.disableIdentityWarning, false, '取消不改 disableIdentityWarning 设置');
  assert.match(await page.locator('#toast').getAttribute('class'), /error/, '取消原因以红色错误提示显示一次');
  assert.deepEqual(errors, []);
});

test('身份不一致弹窗：关闭检验继续后写设置并只重试同一个原请求', { timeout: 60_000 }, async t => {
  const ctx = await setupPage(t);
  if (!ctx) return;
  const { base, page, service, errors } = ctx;
  const { profileId } = await createActiveProfile(base, page, service, '身份乙', '00222');

  let startCalls = 0;
  const startBodies = [];
  const settingsBodies = [];
  await page.route('**/api/settings', async route => {
    settingsBodies.push(route.request().postDataJSON());
    await route.continue();
  });
  await page.route('**/api/start', async route => {
    startCalls++;
    startBodies.push(route.request().postDataJSON());
    if (startCalls === 1) {
      return route.fulfill({
        status: 409, contentType: 'application/json',
        body: JSON.stringify({ ok: false, code: 'IDENTITY_MISMATCH', error: '学号不一致', identity: { profileId, expected: '00222', actual: '00998' } }),
      });
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(await fetchState(base)) });
  });
  await page.click('[aria-controls="grabTasksPage"]');
  await page.click('#startGrabButton');
  await assertIdentityPopup(page, '00998', '00222');
  await page.click('#kcPopconfirm .kc-pc-confirm');
  await page.waitForFunction(() => !window.Popconfirm.isOpen() && (document.getElementById('toast')?.textContent || '').includes('已开始定时抢课任务'));
  assert.equal(startCalls, 2, '重试恰好一次');
  assert.deepEqual(startBodies, [{ mode: 'grab' }, { mode: 'grab' }], '重试的是同一个带原参数的请求');
  assert.equal(settingsBodies.length, 1);
  assert.equal(settingsBodies[0].disableIdentityWarning, true);
  assert.equal(settingsBodies[0].profileId, profileId, '关闭身份核验的 PATCH 显式绑定确认时的档案');
  assert.equal((await fetchState(base)).settings.disableIdentityWarning, true, '服务端设置已落盘为强制不核验');
  assert.deepEqual(errors, []);
});

test('身份不一致弹窗：重试仍失败按原错误路径处理不二次弹窗；非本档案 409 不弹窗', { timeout: 60_000 }, async t => {
  const ctx = await setupPage(t);
  if (!ctx) return;
  const { base, page, service, errors } = ctx;
  const { profileId } = await createActiveProfile(base, page, service, '身份丙', '00333');

  let startCalls = 0;
  await page.route('**/api/start', async route => {
    startCalls++;
    if (startCalls === 1) {
      return route.fulfill({
        status: 409, contentType: 'application/json',
        body: JSON.stringify({ ok: false, code: 'IDENTITY_MISMATCH', error: '学号不一致', identity: { profileId, expected: '00333', actual: '00997' } }),
      });
    }
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '重试后仍被拒绝（模拟）' }) });
  });
  await page.click('[aria-controls="grabTasksPage"]');
  await page.click('#startGrabButton');
  await assertIdentityPopup(page, '00997', '00333');
  await page.click('#kcPopconfirm .kc-pc-confirm');
  await page.waitForFunction(() => (document.getElementById('toast')?.textContent || '').includes('重试后仍被拒绝（模拟）'));
  assert.equal(startCalls, 2, '只重试一次，失败后不再重试');
  assert.equal(await page.evaluate(() => window.Popconfirm.isOpen()), false, '重试失败不二次弹窗');

  await page.unroute('**/api/start');
  let staleCalls = 0;
  await page.route('**/api/start', async route => {
    staleCalls++;
    await route.fulfill({
      status: 409, contentType: 'application/json',
      body: JSON.stringify({ ok: false, code: 'IDENTITY_MISMATCH', error: '其它档案的不一致', identity: { profileId: 'other-profile-id', expected: '88888', actual: '99999' } }),
    });
  });
  await page.click('#startGrabButton');
  await page.waitForFunction(() => (document.getElementById('toast')?.textContent || '').includes('其它档案的不一致'));
  assert.equal(staleCalls, 1);
  assert.equal(await page.evaluate(() => window.Popconfirm.isOpen()), false, 'identity.profileId 与当前档案不符不弹窗');
  assert.deepEqual(errors, []);
});

test('身份不一致弹窗：已选同步与读取本期课表 409 取消保留原数据并红字提示', { timeout: 60_000 }, async t => {
  const ctx = await setupPage(t);
  if (!ctx) return;
  const { base, page, service, errors } = ctx;
  const { profileId } = await createActiveProfile(base, page, service, '身份丁', '00444');

  await page.click('[aria-controls="catalogPage"]');
  await page.waitForSelector('#syncSelectedButton');
  await page.evaluate(() => {
    window.jnuWorkbench.state.runtime.login = 'ok';
    const sel = document.getElementById('liveCatalogBatchSelect');
    sel.appendChild(new Option('批次B1', 'B1'));
    sel.value = 'B1';
  });
  let syncCalls = 0;
  await page.route('**/api/selected-courses/sync', async route => {
    syncCalls++;
    await route.fulfill({
      status: 409, contentType: 'application/json',
      body: JSON.stringify({ ok: false, code: 'IDENTITY_MISMATCH', error: '学号不一致', identity: { profileId, expected: '00444', actual: '00996' } }),
    });
  });
  await page.click('#syncSelectedButton');
  await assertIdentityPopup(page, '00996', '00444');
  await page.click('#kcPopconfirm .kc-pc-cancel');
  await page.waitForFunction(() => !window.Popconfirm.isOpen() && document.getElementById('liveCatalogStatus').classList.contains('red'));
  assert.equal(syncCalls, 1);
  assert.equal(await page.textContent('#liveCatalogStatus'), '已取消：登录学号与档案学号不一致');
  assert.equal((await fetchState(base)).settings.disableIdentityWarning, false);

  await page.click('[aria-controls="timetablePage"]');
  await page.waitForSelector('#timetablePage:not([hidden])');
  await page.evaluate(() => {
    window.jnuWorkbench.state.runtime.login = 'ok';
    window.jnuWorkbench.state.timetableSelectedCourses = [{ term: '2026-2027-2', courseName: '原有本地课', teachingClassId: 'OLD-1', courseNumber: 'OLD' }];
  });
  let readCalls = 0;
  await page.route('**/api/selection-timetable', async route => {
    readCalls++;
    await route.fulfill({
      status: 409, contentType: 'application/json',
      body: JSON.stringify({ ok: false, code: 'IDENTITY_MISMATCH', error: '学号不一致', identity: { profileId, expected: '00444', actual: '00996' } }),
    });
  });
  await page.click('#readSelectionTimetableButton');
  await assertIdentityPopup(page, '00996', '00444');
  await page.click('#kcPopconfirm .kc-pc-cancel');
  await page.waitForFunction(() => document.getElementById('timetableStatus').classList.contains('red') && document.getElementById('timetableStatus').textContent.includes('已取消'));
  assert.equal(readCalls, 1, '读取课表取消不重试');
  assert.equal(await page.textContent('#timetableStatus'), '已取消：登录学号与档案学号不一致');
  assert.equal(await page.evaluate(() => window.jnuWorkbench.state.timetableSelectedCourses.length), 1, '取消保留原课表快照');
  assert.equal((await fetchState(base)).settings.disableIdentityWarning, false);
  assert.deepEqual(errors, []);
});

test('身份不一致弹窗：登录 state.identityMismatch 触发弹窗，档案不符/开关开启/forced 不弹', { timeout: 60_000 }, async t => {
  const ctx = await setupPage(t);
  if (!ctx) return;
  const { base, page, service, errors } = ctx;
  const { profileId } = await createActiveProfile(base, page, service, '身份戊', '00555');

  await page.route('**/api/login', async route => {
    const state = await fetchState(base);
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        ...state,
        runtime: { ...state.runtime, login: 'ok', loginOnly: true },
        identityMismatch: { profileId, expected: '00555', actual: '00995', forced: false, stage: 'login', at: '2026-12-31T01:00:00.000Z' },
      }),
    });
  });
  await page.evaluate(() => window.jnuWorkbench.openSchoolLogin('selection'));
  await assertIdentityPopup(page, '00995', '00555');
  await page.click('#kcPopconfirm .kc-pc-cancel');
  await page.waitForFunction(() => !window.Popconfirm.isOpen());
  assert.equal((await fetchState(base)).settings.disableIdentityWarning, false);

  const nonPopupCases = await page.evaluate(async () => {
    const app = window.jnuWorkbench;
    const baseState = { ...app.state, settings: { ...app.state.settings, disableIdentityWarning: false } };
    app.renderState({ ...baseState, identityMismatch: { profileId: 'another-profile', expected: '00555', actual: '00995', forced: false, at: 't-other' } });
    await new Promise(r => setTimeout(r, 100));
    const otherProfileShown = window.Popconfirm.isOpen();
    app.renderState({ ...baseState, identityMismatch: { profileId: app.state.activeProfileId, expected: '00555', actual: '00995', forced: true, at: 't-forced' } });
    await new Promise(r => setTimeout(r, 100));
    const forcedShown = window.Popconfirm.isOpen();
    app.renderState({
      ...baseState,
      settings: { ...baseState.settings, disableIdentityWarning: true },
      identityMismatch: { profileId: app.state.activeProfileId, expected: '00555', actual: '00995', forced: false, at: 't-disabled' },
    });
    await new Promise(r => setTimeout(r, 100));
    const switchOnShown = window.Popconfirm.isOpen();
    return { otherProfileShown, forcedShown, switchOnShown };
  });
  assert.deepEqual(nonPopupCases, { otherProfileShown: false, forcedShown: false, switchOnShown: false });
  assert.deepEqual(errors, []);
});

test('替换蹲课确认气泡 danger 样式且退课说明在班号列表前；设置项文案更新为强制不核验', { timeout: 60_000 }, async t => {
  const ctx = await setupPage(t);
  if (!ctx) return;
  const { base, page, service, errors } = ctx;
  await createActiveProfile(base, page, service, '替换确认档', '00666');

  await page.click('[aria-controls="settingsPage"]');
  await page.waitForSelector('#disableIdentityWarningLabel');
  assert.equal(await page.textContent('#disableIdentityWarningLabel'), '强制不核验档案学号（危险）');

  await page.click('#openPresetsNavButton');
  await page.waitForSelector('#presetsPage:not([hidden])');
  await page.evaluate(() => {
    const app = window.jnuWorkbench;
    const baseRow = {
      courseNumber: 'REP01', courseName: '替换确认虚构课', credits: 2, term: '2026-2027-2', batchCode: 'B-A',
      teachingClassType: 'FANKC', teacherName: '教师甲', teachingPlace: '1-16周 星期一 第1-2节',
    };
    const targets = ['T1', 'T2', 'T3'].map((teachingClassId, i) => ({ ...baseRow, teachingClassId, mode: 'grab', fallbackForOrder: i ? 1 : undefined }));
    app.presetDrafts.delete('');
    app.editPreset({ ...app.newPresetDraftObject(targets), term: '2026-2027-2', batchCode: 'B-A' });
  });
  const modes = page.locator('[data-preset-mode]');
  await modes.nth(1).waitFor();
  await modes.nth(1).click();
  assert.deepEqual(await modes.allTextContents(), Array(3).fill('替换蹲课'));

  await page.click('#presetApplyButton');
  await page.waitForSelector('#kcPopconfirm:not([hidden])');
  const pc = await page.evaluate(() => ({
    danger: document.getElementById('kcPopconfirm').classList.contains('is-danger'),
    title: document.getElementById('kcPcTitle').textContent,
    detail: document.getElementById('kcPcDetail').textContent,
    whiteSpace: getComputedStyle(document.getElementById('kcPcDetail')).whiteSpace,
  }));
  assert.equal(pc.danger, true, '替换确认开启 danger 样式');
  assert.equal(pc.title, '确认加入替换蹲课组？');
  assert.equal(pc.whiteSpace, 'normal', '详情允许换行而非单行省略');
  assert.ok(pc.detail.startsWith('执行时可退掉本组低顺位班级以换入高顺位班级。先退后选需另行确认。班号从高到低：'), '退课说明置于班号列表前: ' + pc.detail);
  await page.click('#kcPopconfirm .kc-pc-cancel');
  await page.waitForFunction(() => !window.Popconfirm.isOpen());
  assert.equal(service.agent.store.state.courses.length, 0, '取消替换确认不创建任务');
  assert.deepEqual(errors, []);
});

test('身份不一致弹窗：确认后 PATCH 到达前另一窗口切到档案 B 时服务端 409 拒绝，A/B 设置均不被关闭且不重试', { timeout: 60_000 }, async t => {
  const ctx = await setupPage(t);
  if (!ctx) return;
  const { base, page, service, errors } = ctx;
  const { profileId: profileB } = await createActiveProfile(base, page, service, '身份竞态乙', '00777');
  const { profileId: profileA } = await createActiveProfile(base, page, service, '身份竞态甲', '00888');
  assert.notEqual(profileA, profileB);
  assert.equal(service.agent.store.activeProfileId, profileA);

  let startCalls = 0;
  const settingsBodies = [];
  let switched = false;
  await page.route('**/api/settings', async route => {
    settingsBodies.push(route.request().postDataJSON());
    if (!switched) {
      switched = true;
      const res = await fetch(base + `/api/profiles/${profileB}/activate`, { method: 'POST' });
      assert.ok(res.ok, '模拟另一窗口在 PATCH 到达前切到档案 B');
    }
    await route.continue();
  });
  await page.route('**/api/start', async route => {
    startCalls++;
    await route.fulfill({
      status: 409, contentType: 'application/json',
      body: JSON.stringify({ ok: false, code: 'IDENTITY_MISMATCH', error: '学号不一致', identity: { profileId: profileA, expected: '00888', actual: '00994' } }),
    });
  });

  await page.click('[aria-controls="grabTasksPage"]');
  await page.click('#startGrabButton');
  await assertIdentityPopup(page, '00994', '00888');
  const patchResponsePromise = page.waitForResponse(r => r.url().includes('/api/settings') && r.request().method() === 'PATCH');
  await page.click('#kcPopconfirm .kc-pc-confirm');
  const patchResponse = await patchResponsePromise;
  assert.equal(patchResponse.status(), 409, '服务端因档案已切到 B 拒绝针对 A 的 PATCH');
  assert.equal((await patchResponse.json()).error, '档案已切换，请重新设置');
  await page.waitForFunction(() => !window.Popconfirm.isOpen());
  await page.waitForTimeout(300);

  assert.equal(settingsBodies.length, 1, 'PATCH 只发送一次');
  assert.equal(settingsBodies[0].profileId, profileA, 'PATCH 携带确认时的档案 A');
  assert.equal(startCalls, 1, 'PATCH 被 409 拒绝后不重试原启动请求');
  assert.equal(service.agent.store.activeProfileId, profileB, '服务端当前激活档案确为 B');
  assert.equal((await fetchState(base)).settings.disableIdentityWarning, false, '档案 B 的 disableIdentityWarning 未被关闭');

  const backA = await fetch(base + `/api/profiles/${profileA}/activate`, { method: 'POST' });
  assert.ok(backA.ok);
  assert.equal((await fetchState(base)).settings.disableIdentityWarning, false, '档案 A 的 disableIdentityWarning 也未被写入');
  assert.deepEqual(errors, []);
});

test('身份不一致弹窗：state.identityMismatch（fromState）关闭检验继续绑定当前档案并提示停止后需重启', { timeout: 60_000 }, async t => {
  const ctx = await setupPage(t);
  if (!ctx) return;
  const { base, page, service, errors } = ctx;
  const { profileId } = await createActiveProfile(base, page, service, '身份己', '00991');
  const settingsBodies = [];
  await page.route('**/api/settings', async route => {
    settingsBodies.push(route.request().postDataJSON());
    await route.continue();
  });

  await page.evaluate(() => {
    const app = window.jnuWorkbench;
    app.renderState({
      ...app.state,
      runtime: { ...app.state.runtime, running: false },
      identityMismatch: { profileId: app.state.activeProfileId, expected: '00991', actual: '00992', forced: false, stage: 'submit-pre-check', at: '2026-12-31T06:00:00.000Z' },
    });
  });
  await assertIdentityPopup(page, '00992', '00991');
  await page.click('#kcPopconfirm .kc-pc-confirm');
  await page.waitForFunction(() => !window.Popconfirm.isOpen() && (document.getElementById('toast')?.textContent || '').includes('若任务已停止请重新启动'));

  assert.equal(settingsBodies.length, 1);
  assert.equal(settingsBodies[0].profileId, profileId);
  assert.equal(settingsBodies[0].disableIdentityWarning, true);
  assert.equal((await fetchState(base)).settings.disableIdentityWarning, true);
  assert.deepEqual(errors, []);
});
