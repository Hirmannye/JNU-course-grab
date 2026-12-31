const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');
const FallbackDrag = require('../public/lib/fallback-drag.js');
const Rules = require('../public/lib/course-rules.js');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-fb-list-test-'));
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

test('备选拖拽纯规则：共享 99 上限、三热区划分与 3 秒悬停计时器', async () => {
  assert.equal(Rules.MAX_FALLBACKS, 99, '共享常量 Rules.MAX_FALLBACKS 为 99');
  assert.equal(FallbackDrag.maxFallbacksOf(Rules), Rules.MAX_FALLBACKS);
  assert.equal(FallbackDrag.maxFallbacksOf(), Rules.MAX_FALLBACKS, '无参调用也直接绑定共享 Rules.MAX_FALLBACKS');
  assert.equal(FallbackDrag.DEFAULT_LIMIT, undefined, '不导出第二份上限常量');
  assert.equal(FallbackDrag.DEFAULT_HOVER_MS, 3000, '默认停留挂备选时长为 3 秒');
  assert.equal(typeof FallbackDrag.createHoverTimer, 'function', '导出悬停计时器工厂');

  const rect = { top: 100, bottom: 140, height: 40 };
  assert.equal(FallbackDrag.resolveDropZone(100, rect).zone, 'before');
  assert.equal(FallbackDrag.resolveDropZone(108, rect).zone, 'before', '上边缘线热区插到目标之前');
  assert.equal(FallbackDrag.resolveDropZone(109, rect).zone, 'attach', '行中央为停留挂备选热区');
  assert.equal(FallbackDrag.resolveDropZone(120, rect).zone, 'attach');
  assert.equal(FallbackDrag.resolveDropZone(131, rect).zone, 'attach');
  assert.equal(FallbackDrag.resolveDropZone(132, rect).zone, 'after', '下边缘线热区插到目标之后');
  assert.equal(FallbackDrag.resolveDropZone(140, rect).zone, 'after');
  assert.equal(FallbackDrag.resolveDropZone(0, rect).zone, 'before', '超出上边缘按插前处理');
  assert.equal(FallbackDrag.resolveDropZone(120, null).zone, 'before');

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  let completes = 0;
  let sawReady = false;
  const timer = FallbackDrag.createHoverTimer({
    delayMs: 60,
    intervalMs: 10,
    onUpdate: ({ ready }) => { if (ready) sawReady = true; },
    onComplete: () => { completes += 1; },
  });
  timer.start('g1');
  await sleep(25);
  timer.start('g1');
  assert.ok(timer.elapsedMs() >= 20, '同 key 重复 start 不重置计时');
  await sleep(50);
  assert.equal(timer.isReady('g1'), true, '停留满 delayMs 后 ready');
  assert.equal(timer.isReady('other'), false, '其它 key 不匹配');
  assert.equal(completes, 1, 'onComplete 只触发一次');
  assert.equal(sawReady, true);
  timer.start('g1');
  assert.equal(timer.isReady('g1'), true, '完成后同 key 重复 start 保持完成态');
  timer.start('g2');
  assert.equal(timer.activeKey(), 'g2');
  assert.equal(timer.isReady('g2'), false, '切换 key 重新计时');
  timer.cancel();
  assert.equal(timer.activeKey(), null);
  assert.equal(timer.isReady(), false);
  timer.start('g3');
  timer.dispose();
  assert.equal(timer.activeKey(), null, 'dispose 清理活动计时');

  assert.equal(FallbackDrag.insertIndexForMove(3, 1, true), 1);
  assert.equal(FallbackDrag.insertIndexForMove(0, 3, true), 2);
  assert.equal(FallbackDrag.insertIndexForMove(0, 3, false), 3);

  const makeItem = (id, extra = {}) => ({ id, mode: 'grab', term: '2026-2027-1', teachingClassId: 'TC-' + id, ...extra });
  const primary = makeItem('P');
  const group98 = [primary];
  const groupOf = new Map([[primary, group98]]);
  for (let i = 1; i <= 98; i++) {
    const f = makeItem('F' + i);
    group98.push(f);
    groupOf.set(f, group98);
  }
  assert.equal(FallbackDrag.canAttachFallback({ dragged: makeItem('N99'), targetPrimary: primary, groupOf, maxFallbacks: 99 }).ok, true, '第 99 个备选允许加入');

  const f99 = makeItem('F99');
  group98.push(f99);
  groupOf.set(f99, group98);
  const over = FallbackDrag.canAttachFallback({ dragged: makeItem('N100'), targetPrimary: primary, groupOf, maxFallbacks: 99 });
  assert.equal(over.ok, false, '第 100 个备选被拒绝');
  assert.match(over.reason, /99/);
  assert.match(over.reason, /上限/);

  const otherP = makeItem('OP');
  const otherGroup = [otherP, f99];
  const crossGroupOf = new Map([[otherP, otherGroup], [f99, otherGroup]]);
  assert.equal(FallbackDrag.canAttachFallback({ dragged: f99, targetPrimary: primary, groupOf: crossGroupOf, maxFallbacks: 99 }).ok, true, '原属其它组的单个备选允许跨组移动加入（不跨组复用）');

  const ownerP = makeItem('OWNP');
  const ownerGroup = [ownerP, makeItem('OWNF')];
  const bothMap = new Map([[primary, [primary]], [ownerP, ownerGroup], [ownerGroup[1], ownerGroup]]);
  const nested = FallbackDrag.canAttachFallback({ dragged: ownerP, targetPrimary: primary, groupOf: bothMap, maxFallbacks: 99 });
  assert.equal(nested.ok, false, '自身带备选的组不能被挂进其它组（禁嵌套）');
  const ownerMap = new Map([[ownerP, ownerGroup], [ownerGroup[1], ownerGroup]]);
  assert.equal(FallbackDrag.canAttachFallback({ dragged: ownerGroup[0], targetPrimary: ownerGroup[1], groupOf: ownerMap, maxFallbacks: 99 }).ok, false);

  assert.equal(FallbackDrag.canAttachFallback({ dragged: makeItem('S1', { mode: 'snip' }), targetPrimary: primary, groupOf: new Map(), maxFallbacks: 99 }).ok, false, '蹲课不能挂备选');
  assert.equal(FallbackDrag.canAttachFallback({ dragged: makeItem('T2', { term: '2026-2027-2' }), targetPrimary: primary, groupOf: new Map(), maxFallbacks: 99 }).ok, false, '跨学期拒绝');
});

test('备选清单、分割线排序与行中央停留挂备选浏览器实测 + 状态徽章', { timeout: 150_000 }, async t => {
  const exe = findEdgeExecutable();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，跳过浏览器用例'); return; }

  const service = await startServer(0);
  t.after(async () => {
    await service.shutdown().catch(() => {});
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${service.port}`;
  service.agent.start = async () => { throw new Error('离线备选测试禁止启动真实学校浏览器'); };
  const profileRes = await fetch(`${base}/api/profiles`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName: '备选清单虚构档案', accountId: '009981', activate: true }),
  });
  assert.ok(profileRes.ok);
  const profileId = service.store.activeProfileId;

  const spec = [
    ['P1', '首选甲'], ['P2', '首选乙'], ['P3', '首选丙'],
    ['A1', '候选一'], ['A2', '候选二'], ['A3', '候选三'], ['A4', '候选四'], ['A5', '候选五'], ['A6', '候选六'],
  ];
  const addedRes = await fetch(`${base}/api/courses/batch-add`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      profileId,
      tasks: spec.map(([cn, name]) => ({ courseNumber: cn, courseName: name, teachingClassId: 'TC-' + cn, mode: 'grab', term: '2026-2027-1', batchCode: 'B-GRP', dryRun: true, startAt: new Date(Date.now() + 3600_000).toISOString() })),
    }),
  });
  assert.ok(addedRes.ok, '批量创建虚构任务成功');
  const idByCn = {};
  for (const c of service.store.state.courses) idByCn[c.courseNumber] = c.id;

  const browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
  t.after(async () => { await browser.close().catch(() => {}); });
  const errors = [];
  const nativeDialogs = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith(base + '/') || url.startsWith('data:')) return route.continue();
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('dialog', d => { nativeDialogs.push(d.message()); d.dismiss().catch(() => {}); });
    page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
    page.on('console', msg => {
      const text = msg.text();
      if (msg.type() === 'error' || /Content Security Policy|Refused to apply inline/i.test(text)) errors.push(`console: ${text}`);
    });

    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench?.state?.courses?.length === 9);
    assert.deepEqual(await page.evaluate(() => [window.FallbackDrag.DEFAULT_HOVER_MS, typeof window.FallbackDrag.createHoverTimer]), [3000, 'function'], '页面加载 3 秒悬停计时器');

    // A. 任务行 openFallbackModal：加号清单（突破三槽）、上下移/拖拽排序、保存顺序
    await page.click(`[data-action="fallback"][data-id="${idByCn.P1}"]`);
    await page.waitForSelector('#fallbackEditList');
    for (const cn of ['A2', 'A1', 'A3', 'A4']) {
      await page.selectOption('#fallbackCandidateSelect', idByCn[cn]);
      await page.click('#fallbackAddButton');
    }
    assert.equal(await page.locator('#fallbackEditList .fallback-edit-row').count(), 4);
    assert.deepEqual(await page.locator('#fallbackEditList .fallback-edit-rank').allTextContents(), ['优先级 1', '优先级 2', '优先级 3', '优先级 4']);

    await page.locator('#fallbackEditList .fallback-edit-row').nth(1).locator('.fallback-move-up').click();
    await page.evaluate(() => {
      const rows = document.querySelectorAll('#fallbackEditList .fallback-edit-row');
      const first = rows[0], third = rows[2];
      const r = third.getBoundingClientRect();
      const dt = new DataTransfer();
      first.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      third.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.bottom - 2 }));
      third.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.bottom - 2 }));
      first.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
    });
    const domIds = await page.locator('#fallbackEditList .fallback-edit-row').evaluateAll(rows => rows.map(r => r.getAttribute('data-fallback-edit-id')));
    assert.deepEqual(domIds, [idByCn.A2, idByCn.A3, idByCn.A1, idByCn.A4]);

    await page.click('#saveFallbacks');
    await page.waitForSelector(`tr[data-fallback-for="${idByCn.P1}"]`);
    const savedGroup = await page.evaluate(pid => {
      const p = window.jnuWorkbench.state.courses.find(c => c.id === pid);
      const children = (p.fallbackIds || []).map(fid => window.jnuWorkbench.state.courses.find(c => c.id === fid));
      return {
        ids: p.fallbackIds,
        ranks: children.map(c => c.fallbackRank),
        badges: [p, ...children].map(c => document.querySelector(`tr[data-row-id="${c.id}"]`)?.querySelector('.group-priority-badge')?.textContent),
      };
    }, idByCn.P1);
    assert.deepEqual(savedGroup.ids, [idByCn.A2, idByCn.A3, idByCn.A1, idByCn.A4]);
    assert.deepEqual(savedGroup.ranks, [1, 2, 3, 4]);
    assert.deepEqual(savedGroup.badges, ['1-0', '1-1', '1-2', '1-3', '1-4']);

    // B. 任务表上/下边缘分割线拖动（分割线热区立即排序，不显示倒计时徽标）
    const hoverTask = (fromId, toRowId, half) => page.evaluate(({ fromId, toRowId, half }) => {
      const handle = document.querySelector(`[data-order-drag="${fromId}"]`);
      const row = document.querySelector(`tr[data-row-id="${toRowId}"]`);
      const r = row.getBoundingClientRect();
      const y = half === 'before' ? r.top + 2 : r.bottom - 2;
      const dt = new DataTransfer();
      handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      row.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y, clientX: r.left + 20 }));
      return {
        hasBefore: row.classList.contains('task-drop-before'),
        hasAfter: row.classList.contains('task-drop-after'),
        chips: document.querySelectorAll('.task-attach-countdown, .drop-countdown').length,
      };
    }, { fromId, toRowId, half });

    const dropTask = (toRowId, half) => page.evaluate(({ toRowId, half }) => {
      const row = document.querySelector(`tr[data-row-id="${toRowId}"]`);
      const r = row.getBoundingClientRect();
      const y = half === 'before' ? r.top + 2 : r.bottom - 2;
      const dt = new DataTransfer();
      row.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y, clientX: r.left + 20 }));
      document.querySelectorAll('.task-drag-handle').forEach(h => h.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt })));
    }, { toRowId, half });

    // B1. 备选拖到另一备选行上半区 -> 分割线调顺位，同时更新 fallbackIds 和 fallbackRank
    const b1Hover = await hoverTask(idByCn.A4, idByCn.A2, 'before');
    assert.deepEqual(b1Hover, { hasBefore: true, hasAfter: false, chips: 0 });
    await dropTask(idByCn.A2, 'before');
    await page.waitForFunction(({ pid, aid }) => window.jnuWorkbench.state.courses.find(c => c.id === pid).fallbackIds[0] === aid, { pid: idByCn.P1, aid: idByCn.A4 });
    assert.deepEqual(await page.evaluate(({ pid, fid }) => {
      const p = window.jnuWorkbench.state.courses.find(c => c.id === pid);
      return [p.fallbackIds.indexOf(fid) + 1, window.jnuWorkbench.state.courses.find(c => c.id === fid).fallbackRank];
    }, { pid: idByCn.P1, fid: idByCn.A4 }), [1, 1]);

    // B2. 把 P1 组的备选 A1 拖到独立首选 P3 的下半区分割线 -> 立即成为 P3 的第 1 备选（无需 3 秒）
    const b2Hover = await hoverTask(idByCn.A1, idByCn.P3, 'after');
    assert.equal(b2Hover.hasAfter, true);
    assert.equal(b2Hover.chips, 0);
    await dropTask(idByCn.P3, 'after');
    await page.waitForFunction(({ p1, p3, a1 }) => {
      const c1 = window.jnuWorkbench.state.courses.find(c => c.id === p1);
      const c3 = window.jnuWorkbench.state.courses.find(c => c.id === p3);
      return (c3.fallbackIds || [])[0] === a1 && (c1.fallbackIds || []).indexOf(a1) < 0;
    }, { p1: idByCn.P1, p3: idByCn.P3, a1: idByCn.A1 });
    assert.equal(await page.evaluate(aid => window.jnuWorkbench.state.courses.find(c => c.id === aid).fallbackRank, idByCn.A1), 1);

    // B3. 首选组整组拖到分割线排序（P3 组排到 P1 组之前，组内备选紧跟）
    await hoverTask(idByCn.P3, idByCn.P1, 'before');
    await dropTask(idByCn.P1, 'before');
    await page.waitForFunction(() => {
      const list = window.jnuWorkbench.visibleCourses('grab').map(c => c.courseNumber);
      return list.indexOf('P3') > -1 && list.indexOf('P3') < list.indexOf('P1');
    });
    assert.deepEqual(await page.evaluate(() => {
      const list = window.jnuWorkbench.visibleCourses('grab').map(c => c.courseNumber);
      return { adj: list.indexOf('A1') === list.indexOf('P3') + 1 };
    }), { adj: true }, '首选组移动时整组备选紧随首选');

    // B4. 任务表行中央热区停留挂备选（#1825）：未满不挂、连续 dragover 不重置、满时长挂上、离开取消
    await page.evaluate(() => { window.__fallbackHoverMs = 160; });
    const taskCenterHover = (fromId, toId) => page.evaluate(({ fromId, toId }) => {
      const handle = document.querySelector(`[data-order-drag="${fromId}"]`);
      const row = document.querySelector(`tr[data-row-id="${toId}"]`);
      const r = row.getBoundingClientRect();
      const y = r.top + r.height / 2;
      const dt = new DataTransfer();
      handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      row.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y, clientX: r.left + 40 }));
      const chip = row.querySelector('.task-attach-countdown');
      return {
        attachClass: row.classList.contains('task-drop-attach'),
        lineBefore: row.classList.contains('task-drop-before'),
        chipText: chip ? chip.textContent : '',
        chipReady: Boolean(chip && chip.classList.contains('is-ready')),
        rowH: row.getBoundingClientRect().height,
      };
    }, { fromId, toId });
    const taskCenterDrop = toId => page.evaluate(toId => {
      const row = document.querySelector(`tr[data-row-id="${toId}"]`);
      const r = row.getBoundingClientRect();
      const dt = new DataTransfer();
      row.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.top + r.height / 2, clientX: r.left + 40 }));
      row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return { chipsLeft: document.querySelectorAll('.task-attach-countdown').length };
    }, toId);

    const p3BeforeH = await page.locator(`tr[data-row-id="${idByCn.P3}"]`).evaluate(r => r.getBoundingClientRect().height);
    const b4First = await taskCenterHover(idByCn.A6, idByCn.P3);
    assert.equal(b4First.attachClass, true, '任务行中央进入 attach 高亮');
    assert.equal(b4First.lineBefore, false, '中央不画插入线');
    assert.equal(b4First.chipReady, false);
    assert.match(b4First.chipText, /加为备选/);
    assert.ok(Math.abs(b4First.rowH - p3BeforeH) < 1, '倒计时胶囊悬浮不撑高任务行');
    await page.waitForTimeout(50);
    await taskCenterDrop(idByCn.P3);
    await page.waitForTimeout(80);
    assert.equal(await page.evaluate(a6 => window.jnuWorkbench.state.courses.find(c => c.id === a6).fallbackFor || '', idByCn.A6), '', '未满停留时间松手不挂备选');
    assert.equal(await page.locator('.task-attach-countdown').count(), 0, '松手后倒计时胶囊清理');

    // 连续 dragover（模拟真实拖拽事件流）不重置计时，满 160ms 后进入 ready
    await taskCenterHover(idByCn.A6, idByCn.P3);
    for (let i = 0; i < 5; i++) {
      await page.waitForTimeout(32);
      await taskCenterHover(idByCn.A6, idByCn.P3);
    }
    await page.waitForFunction(() => {
      const chip = document.querySelector('.task-attach-countdown');
      return Boolean(chip && chip.classList.contains('is-ready'));
    });
    await taskCenterDrop(idByCn.P3);
    await page.waitForFunction(({ p3, a6, a1 }) => {
      const courses = window.jnuWorkbench.state.courses;
      const p3c = courses.find(c => c.id === p3);
      return (p3c.fallbackIds || []).includes(a6) && courses.find(c => c.id === a6).fallbackRank === 2;
    }, { p3: idByCn.P3, a6: idByCn.A6, a1: idByCn.A1 });
    assert.deepEqual(await page.evaluate(pid => window.jnuWorkbench.state.courses.find(c => c.id === pid).fallbackIds, idByCn.P3), [idByCn.A1, idByCn.A6], '停留满时长松手后追加为 P3 第 2 备选');

    // dragleave 离开行立即取消计时，不再出现倒计时或误挂
    await taskCenterHover(idByCn.A5, idByCn.P2);
    await page.evaluate(() => {
      const row = document.querySelector('tr.task-drop-attach');
      row.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true, relatedTarget: document.body }));
    });
    assert.equal(await page.locator('.task-attach-countdown').count(), 0, 'dragleave 立即移除倒计时');
    await page.waitForTimeout(220);
    assert.equal(await page.locator('.task-attach-countdown').count(), 0, '取消后计时器不再复活');
    await page.evaluate(() => {
      document.querySelectorAll('.task-drag-handle').forEach(h => h.dispatchEvent(new DragEvent('dragend', { bubbles: true })));
    });
    assert.equal(await page.evaluate(a5 => window.jnuWorkbench.state.courses.find(c => c.id === a5).fallbackFor || '', idByCn.A5), '');
    await page.evaluate(() => { delete window.__fallbackHoverMs; });

    // C. 预设编辑器：加号按钮 + 上/下边缘分割线插入排序（边缘热区不触发停留挂备选）
    await page.evaluate(async () => {
      const ui = window.jnuWorkbench;
      ui.presetDrafts.delete('');
      const draft = ui.newPresetDraftObject([]);
      draft.term = '2026-2027-1';
      draft.batchCode = 'B-GRP';
      await ui.openPresetsPage(draft, false);
    });
    await page.waitForSelector('#presetEditorBox', { state: 'visible' });

    const mkTargets = names => names.map((name, i) => ({
      courseNumber: 'PC' + i, courseName: name, teachingClassId: 'PTC-' + name, testTeachingClassId: '',
      mode: 'grab', term: '2026-2027-1', batchCode: 'B-GRP', credits: 2,
    }));

    // C1. ＋ 备选弹窗添加两个连续录入的备选
    await page.evaluate(targets => {
      const ui = window.jnuWorkbench;
      ui.activePresetDraft = { name: '测试预设', term: '2026-2027-1', batchCode: 'B-GRP', targets: targets.map((t, i) => ({ ...t, order: i + 1 })) };
      ui.renderPresetTargetsTable();
    }, mkTargets(['组一首选', '独立甲', '独立乙']));
    await page.click('[data-preset-add-fallback="0"]');
    await page.waitForSelector('#confirmAddPresetFallbacks');
    await page.fill('input[aria-label="新备选教学班号"]', 'MT-101');
    await page.fill('input[aria-label="新备选课程名称"]', '手动备选一');
    await page.click('button:has-text("＋ 录入候选")');
    await page.fill('input[aria-label="新备选教学班号"]', 'MT-102');
    await page.fill('input[aria-label="新备选课程名称"]', '手动备选二');
    await page.click('button:has-text("＋ 录入候选")');
    await page.click('#confirmAddPresetFallbacks');
    await page.waitForFunction(() => window.jnuWorkbench.activePresetDraft.targets.some(t => t.teachingClassId === 'MT-102'));
    assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.activePresetDraft.targets.map(t => [t.teachingClassId, t.fallbackForOrder ?? 0])), [
      ['PTC-组一首选', 0], ['MT-101', 1], ['MT-102', 1], ['PTC-独立甲', 0], ['PTC-独立乙', 0],
    ]);

    // 预设内备选分割线调序：MT-102 拖到 MT-101 上半区
    const preFbLine = await page.evaluate(() => {
      const rows = document.querySelectorAll('#presetTargetsBody tr.preset-target-row');
      const from = rows[2], to = rows[1];
      const r = to.getBoundingClientRect();
      const dt = new DataTransfer();
      from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.top + 1 }));
      const hasLine = to.classList.contains('drop-line-before');
      to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.top + 1 }));
      return { hasLine, chips: document.querySelectorAll('.drop-countdown, .drop-attach').length };
    });
    assert.deepEqual(preFbLine, { hasLine: true, chips: 0 });
    assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.activePresetDraft.targets.slice(0, 3).map(t => [t.teachingClassId, t.fallbackForOrder])), [
      ['PTC-组一首选', undefined], ['MT-102', 1], ['MT-101', 1],
    ]);

    // C2. 预设首选组纯分割线排序（上/下半区）
    await page.evaluate(targets => {
      const ui = window.jnuWorkbench;
      ui.activePresetDraft = { name: '拖拽测试', term: '2026-2027-1', batchCode: 'B-GRP', targets: targets.map((t, i) => ({ ...t, order: i + 1 })) };
      ui.renderPresetTargetsTable();
    }, mkTargets(['甲首选', '乙首选', '丙独立']));

    const presetDrag = (fromIdx, toIdx, half) => page.evaluate(({ fromIdx, toIdx, half }) => {
      const rows = document.querySelectorAll('#presetTargetsBody tr.preset-target-row');
      const from = rows[fromIdx], to = rows[toIdx];
      const r = to.getBoundingClientRect();
      const y = half === 'before' ? r.top + 1 : r.bottom - 1;
      const dt = new DataTransfer();
      from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y, clientX: r.left + 20 }));
      const snap = {
        lineBefore: to.classList.contains('drop-line-before'),
        lineAfter: to.classList.contains('drop-line-after'),
        chips: document.querySelectorAll('.drop-countdown, .drop-attach, .drop-attach-group').length,
      };
      to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y, clientX: r.left + 20 }));
      from.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      return snap;
    }, { fromIdx, toIdx, half });

    assert.deepEqual(await presetDrag(2, 0, 'before'), { lineBefore: true, lineAfter: false, chips: 0 });
    assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.activePresetDraft.targets.map(t => t.teachingClassId)), ['PTC-丙独立', 'PTC-甲首选', 'PTC-乙首选']);

    assert.deepEqual(await presetDrag(0, 2, 'after'), { lineBefore: false, lineAfter: true, chips: 0 });
    assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.activePresetDraft.targets.map(t => [t.teachingClassId, t.order])), [
      ['PTC-甲首选', 1], ['PTC-乙首选', 2], ['PTC-丙独立', 3],
    ]);

    // 预设内备选拖到目标首选下半区分割线：立即成为该组第一备选（零等待）
    await page.evaluate(targets => {
      const ui = window.jnuWorkbench;
      ui.activePresetDraft = { name: '跨组分割线', term: '2026-2027-1', batchCode: 'B-GRP', targets: targets.map((t, i) => ({ ...t, order: i + 1 })) };
      ui.renderPresetTargetsTable();
    }, [
      { ...mkTargets(['甲首选'])[0], order: 1 },
      { ...mkTargets(['甲备一'])[0], order: 2, fallbackForOrder: 1 },
      { ...mkTargets(['乙首选'])[0], order: 3 },
    ]);
    const crossSnap = await presetDrag(1, 2, 'after');
    assert.equal(crossSnap.lineAfter, true, '线在目标首选下方（与落点一致）');
    assert.equal(crossSnap.chips, 0);
    assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.activePresetDraft.targets.map(t => [t.teachingClassId, t.fallbackForOrder ?? 0])), [
      ['PTC-甲首选', 0], ['PTC-乙首选', 0], ['PTC-甲备一', 2],
    ]);

    // C4. 预设行中央停留挂备选：悬浮胶囊不撑行、未满不挂、连续 dragover 满时长挂上、蹲课不可混入
    await page.evaluate(targets => {
      const ui = window.jnuWorkbench;
      ui.activePresetDraft = { name: '停留挂备选测试', term: '2026-2027-1', batchCode: 'B-GRP', targets: targets.map((t, i) => ({ ...t, order: i + 1 })) };
      ui.renderPresetTargetsTable();
      window.__fallbackHoverMs = 160;
    }, mkTargets(['停留首选A', '停留独立B', '停留独立C', '停留独立D']));

    const presetCenterHover = (fromIdx, toIdx) => page.evaluate(({ fromIdx, toIdx }) => {
      const rows = document.querySelectorAll('#presetTargetsBody tr.preset-target-row');
      const from = rows[fromIdx], to = rows[toIdx];
      const r = to.getBoundingClientRect();
      const dt = new DataTransfer();
      from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.top + r.height / 2, clientX: r.left + 60 }));
      const chip = to.querySelector('.drop-countdown');
      return {
        attach: to.classList.contains('drop-attach'),
        groupHighlight: document.querySelectorAll('#presetTargetsBody tr.drop-attach-group').length,
        line: to.classList.contains('drop-line-before') || to.classList.contains('drop-line-after'),
        chipText: chip ? chip.textContent : '',
        rowH: r.height,
        afterRowH: to.getBoundingClientRect().height,
      };
    }, { fromIdx, toIdx });
    const presetCenterDrop = (toIdx, dragend = true) => page.evaluate(({ toIdx, dragend }) => {
      const rows = document.querySelectorAll('#presetTargetsBody tr.preset-target-row');
      const to = rows[toIdx];
      const r = to.getBoundingClientRect();
      const dt = new DataTransfer();
      to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.top + r.height / 2, clientX: r.left + 60 }));
      if (dragend) to.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return document.querySelectorAll('#presetTargetsBody .drop-countdown').length;
    }, { toIdx, dragend });

    const c4Early = await presetCenterHover(1, 0);
    assert.equal(c4Early.attach, true);
    assert.equal(c4Early.line, false);
    assert.equal(c4Early.chipText.includes('加为备选'), true);
    assert.ok(Math.abs(c4Early.afterRowH - c4Early.rowH) < 1, '预设行倒计时悬浮不撑高行');
    await page.waitForTimeout(45);
    assert.equal(await presetCenterDrop(0), 0, '提前松手后无残留倒计时胶囊');
    assert.equal(await page.evaluate(() => window.jnuWorkbench.activePresetDraft.targets.some(t => t.fallbackForOrder !== undefined)), false, '预设未满 3 秒（测试覆盖 160ms）松手不挂备选');

    await presetCenterHover(1, 0);
    for (let i = 0; i < 5; i++) {
      await page.waitForTimeout(32);
      await presetCenterHover(1, 0);
    }
    await page.waitForFunction(() => Boolean(document.querySelector('#presetTargetsBody .drop-countdown.is-ready')));
    await presetCenterDrop(0);
    await page.waitForFunction(() => {
      const ts = window.jnuWorkbench.activePresetDraft.targets;
      return ts.length === 4 && ts[0].courseName === '停留首选A' && ts[1].courseName === '停留独立B' && ts[1].fallbackForOrder === ts[0].order;
    });
    assert.deepEqual(await page.locator('#presetTargetsBody .plan-priority-badge').allTextContents(), ['1-0', '1-1', '2-0', '3-0'], '停留挂备选后组序连续刷新且蹲课/独立行顺延');

    // 蹲课目标拖到抢课首选中央：提示不可混入且不写 fallbackForOrder
    await page.evaluate(() => {
      const ui = window.jnuWorkbench;
      ui.activePresetDraft.targets.push({ courseNumber: 'SNIP1', courseName: '蹲课不混入', teachingClassId: 'SNIP-TC-1', mode: 'snip', term: '2026-2027-1', batchCode: 'B-GRP', credits: 2, order: 5 });
      ui.renderPresetTargetsTable();
    });
    await page.evaluate(() => {
      const rows = document.querySelectorAll('#presetTargetsBody tr.preset-target-row');
      const from = rows[4], to = rows[0];
      const r = to.getBoundingClientRect();
      const dt = new DataTransfer();
      from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.top + r.height / 2, clientX: r.left + 60 }));
    });
    assert.equal(await page.locator('#presetTargetsBody tr.preset-target-row').first().evaluate(n => n.classList.contains('drop-invalid')), true, '蹲课拖到抢课组中央显示不可加入提示');
    await presetCenterDrop(0);
    await page.evaluate(() => { delete window.__fallbackHoverMs; });

    // C3. 99 个备选上限：加号禁用、下拉跳过满员组
    await page.evaluate(() => {
      const ui = window.jnuWorkbench;
      const targets = [{ courseNumber: 'MAXP', courseName: '满员组首选', teachingClassId: 'MAXP-0', mode: 'grab', term: '2026-2027-1', batchCode: 'B-GRP', order: 1 }];
      for (let i = 1; i <= 99; i++) targets.push({ courseNumber: 'F' + i, courseName: '备选' + i, teachingClassId: 'MAXF-' + i, mode: 'grab', term: '2026-2027-1', batchCode: 'B-GRP', order: i + 1, fallbackForOrder: 1 });
      targets.push({ courseNumber: 'EXTR', courseName: '额外首选', teachingClassId: 'EXTR-0', mode: 'grab', term: '2026-2027-1', batchCode: 'B-GRP', order: 101 });
      ui.activePresetDraft = { name: '上限测试', term: '2026-2027-1', batchCode: 'B-GRP', targets };
      ui.renderPresetTargetsTable();
    });
    assert.equal(await page.locator('[data-preset-add-fallback="0"]').isDisabled(), true);
    assert.match(await page.locator('[data-preset-add-fallback="0"]').getAttribute('title'), /99/);
    const selectLabels = await page.locator('#presetTargetsBody tr.preset-target-row').nth(100).locator('.plan-role select option').allTextContents();
    assert.equal(selectLabels.some(text => text.includes('满员组首选')), false, '归属下拉不再提供已满 99 个备选的组');

    // D. AS #1605 指定的三种轮询文案与优先级（仅显示层，复用现有字段，不改运行 status）
    const labelsCheck = await page.evaluate(ids => {
      const ui = window.jnuWorkbench;
      ui.workspace.openPage('grabTasksPage');
      const all = ui.state.courses;
      const watchItem = all.find(c => c.id === ids[0]);
      const fullItem = all.find(c => c.id === ids[1]);
      const retiredItem = all.find(c => c.id === ids[2]);
      const retryItem = all.find(c => c.id === ids[3]);
      watchItem.securedWatch = true; watchItem.securedRank = 2; watchItem.capacityRejected = true; watchItem.status = 'retry-wait';
      fullItem.securedWatch = false; fullItem.capacityRejected = true; fullItem.status = 'full';
      retiredItem.groupCompleted = true; retiredItem.status = 'paused';
      retryItem.capacityRejected = false; retryItem.status = 'retry-wait'; retryItem.nextCheckAt = Date.now() + 5000;
      ui.renderTaskTable();
      const pillOf = id => document.querySelector(`tr[data-row-id="${id}"] .pill`);
      return {
        watchText: pillOf(ids[0])?.textContent,
        watchTitle: pillOf(ids[0])?.title || '',
        watchStatus: watchItem.status,
        fullText: pillOf(ids[1])?.textContent,
        retiredText: pillOf(ids[2])?.textContent,
        retryText: pillOf(ids[3])?.textContent,
      };
    }, [idByCn.P1, idByCn.A1, idByCn.A2, idByCn.A3]);
    assert.equal(labelsCheck.watchText, '只读观察');
    assert.match(labelsCheck.watchTitle, /第 2 顺位/);
    assert.equal(labelsCheck.watchStatus, 'retry-wait', '只改显示文案，不改运行 status');
    assert.equal(labelsCheck.fullText, '满员轮询');
    assert.equal(labelsCheck.retiredText, '组内已选，其余退役');
    assert.equal(labelsCheck.retryText, '等待重试', '同时具满员与退避时观察优先；无观察时 retry-wait 显示等待重试');

    assert.equal(nativeDialogs.length, 0, '全程 0 原生弹窗');
    assert.deepEqual(errors, [], '零 pageerror / 零 CSP 错误');
    await context.close();
  } finally {
  }
});
