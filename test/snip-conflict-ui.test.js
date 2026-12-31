const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-snip-conflict-ui-'));
process.env.JNU_RUNTIME_DIR = runtimeDir;
const { startServer } = require('../src/server');

function findEdge() {
  return [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean).find(p => fs.existsSync(p)) || null;
}

test('无替换蹲课冲突弹窗与预选替换设置、去重与延迟提示、提示码中文标签（#1474 契约，离线虚构）', { timeout: 120_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，跳过浏览器用例'); return; }
  const service = await startServer(0);
  t.after(async () => {
    await service.shutdown().catch(() => {});
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${service.port}`;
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

  await api('/api/profiles', 'POST', { displayName: '虚构冲突档案', accountId: '009966', activate: true });
  const codes = ['C-ONE', 'C-TWO', 'C-THREE', 'X-CREDIT', 'X-UNK', 'X-PEER', 'X-REPO', 'X-DROP'];
  for (const code of codes) {
    await api('/api/courses', 'POST', {
      courseNumber: code, courseName: `虚构_${code}`, teachingClassId: `TC-${code}`, mode: 'snip',
      term: '2026-2027-2', batchCode: 'B1', teachingClassType: 'FANKC', dryRun: true,
    });
  }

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
      if (msg.type() === 'error' || /Content Security Policy|Refused/i.test(msg.text())) {
        if (!/Failed to load resource/.test(msg.text())) errors.push(`console: ${msg.text()}`);
      }
    });
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(n => window.jnuWorkbench?.state?.courses?.length === n, codes.length);
    await page.click('#workspaceNav button[aria-controls="snipTasksPage"]');

    const applyPatch = async (fnSource) => page.evaluate(({ src, codeList }) => {
      const fn = new Function('state', 'codes', src);
      const draft = window.jnuWorkbench.state.courses.map(c => ({ ...c }));
      fn({ ...window.jnuWorkbench.state, courses: draft }, codeList);
      return draft;
    }, { src: fnSource, codeList: codes }).then(async draft => {
      // 同步写入本地服务 state（隔离虚构目录）并触发前端 renderState，避免 SSE 拉回旧值
      for (const updated of draft) {
        const idx = service.agent.store.state.courses.findIndex(c => c.id === updated.id);
        if (idx >= 0) service.agent.store.state.courses[idx] = updated;
      }
      service.agent.store.save();
      await page.evaluate(async () => {
        window.jnuWorkbench.renderState(await (await fetch('/api/state')).json());
      });
    });

    // 1. 两门冲突任务触发一次冲突弹窗；主按钮浅蓝填充唯一，次按钮无填充
    const t1 = '2026-12-30T01:10:00.000Z';
    await applyPatch(`
      const t1 = '${t1}';
      for (const c of state.courses) {
        if (c.courseNumber === 'C-ONE' || c.courseNumber === 'C-TWO') {
          c.status = 'paused';
          c.snipReplacementSuggested = true;
          c.lastResult = { checkedAt: t1, message: '与已选课程冲突：模拟时间冲突原因', diagnostic: { code: 'snip_needs_replacement', at: t1 } };
        }
      }
    `);
    await page.waitForSelector('#modalBackdrop:not(.hidden) #snipConflictPromptList');
    assert.match(await page.textContent('#modalTitle'), /冲突/);
    assert.match(await page.textContent('#snipConflictPromptList'), /C-ONE/);
    assert.match(await page.textContent('#snipConflictPromptList'), /C-TWO/);
    const promptFills = await page.evaluate(() => {
      const fb = [...document.querySelectorAll('.modal-foot .btn-fill')];
      return {
        count: fb.length,
        id: fb[0]?.id,
        bg: fb[0] ? getComputedStyle(fb[0]).backgroundColor : null,
        laterBg: getComputedStyle(document.getElementById('snipConflictLaterButton')).backgroundColor,
      };
    });
    assert.deepEqual(promptFills, { count: 1, id: 'snipConflictGoReplaceButton', bg: 'rgb(47, 111, 237)', laterBg: 'rgb(255, 255, 255)' });

    // 2. 暂不处理后同一 checkedAt 不重复弹窗
    await page.click('#snipConflictLaterButton');
    await page.waitForSelector('#modalBackdrop.hidden', { state: 'attached' });
    for (let i = 0; i < 3; i++) {
      await page.evaluate(async () => window.jnuWorkbench.renderState(await (await fetch('/api/state')).json()));
    }
    await page.waitForTimeout(700);
    assert.equal(await page.locator('#snipConflictPromptList').count(), 0, '同一冲突事件去重，不反复弹窗');

    // 3. 他窗打开时不抢占，关闭后延迟弹出最新冲突
    await page.evaluate(() => {
      window.jnuWorkbench.openModal('占用中的其他弹窗', [], []);
    });
    const t2 = '2026-12-30T01:12:00.000Z';
    await applyPatch(`
      const t2 = '${t2}';
      for (const c of state.courses) {
        if (c.courseNumber === 'C-THREE') {
          c.status = 'paused';
          c.snipReplacementSuggested = true;
          c.lastResult = { checkedAt: t2, message: '与已选课程冲突：第二起冲突', diagnostic: { code: 'snip_needs_replacement', at: t2 } };
        }
      }
    `);
    await page.waitForTimeout(650);
    assert.equal(await page.textContent('#modalTitle'), '占用中的其他弹窗', '已有其他弹窗时不覆盖');
    await page.evaluate(() => window.jnuWorkbench.closeModal());
    await page.waitForSelector('#modalBackdrop:not(.hidden) #snipConflictPromptList', { timeout: 4000 });
    assert.match(await page.textContent('#snipConflictPromptList'), /C-THREE/);

    // 4. 主按钮一键预选冲突任务并进入现有 configureReplacement 设置页；关闭后不回弹
    await page.click('#snipConflictGoReplaceButton');
    await page.waitForSelector('#snipPriority');
    assert.equal(await page.textContent('#modalTitle'), '替换型蹲课');
    assert.equal(await page.locator('#snipPriority li').count(), 1, '预选 C-THREE 进入替换候选列表（只含本弹窗预选任务）');
    assert.match(await page.textContent('#snipPriority'), /C-THREE/);
    assert.equal(await page.textContent('#snipSelectedCountLabel'), '1', '蹲课页预选勾选同步');
    const repFillCount = await page.locator('.modal-foot .btn-fill').count();
    assert.ok(repFillCount <= 1, '替换设置弹窗实心按钮至多 1 个');
    await page.click('#modalCloseButton');
    await page.waitForTimeout(700);
    assert.equal(await page.locator('#snipConflictPromptList').count(), 0, '关闭替换设置后不立即回弹冲突提示');

    // 5. 其余 5 个提示码显示中文标签与完整原因，不触发替换弹窗、不显示英文码
    const expectedHints = {
      'X-CREDIT': ['snip_credit_insufficient', '学分不足已停'],
      'X-UNK': ['snip_credit_unknown', '学分未知待核'],
      'X-PEER': ['snip_peer_conflict', '互冲突已停'],
      'X-REPO': ['snip_replacement_other_conflict', '退原课亦冲突'],
      'X-DROP': ['snip_original_withdrawn', '原课状态待核'],
    };
    await applyPatch(`
      const map = ${JSON.stringify(expectedHints)};
      for (const c of state.courses) {
        const entry = Object.entries(map).find(([k]) => k === c.courseNumber);
        if (entry) {
          c.status = 'paused';
          c.snipReplacementSuggested = false;
          c.lastResult = { checkedAt: '2026-12-30T01:20:00.000Z', message: '后端完整原因：' + entry[1][0], diagnostic: { code: entry[1][0] } };
        }
      }
    `);
    await page.waitForTimeout(700);
    assert.equal(await page.locator('#snipConflictPromptList').count(), 0, '非 snip_needs_replacement 提示码不自动弹替换冲突窗');
    for (const [codeKey, [diagCode, hint]] of Object.entries(expectedHints)) {
      const hintLoc = page.locator(`#snipCourseRows tr:has-text("${codeKey}") .snip-diag-hint`).first();
      assert.equal(await hintLoc.textContent(), hint, `${codeKey} 显示中文标签`);
      assert.equal(await hintLoc.getAttribute('data-snip-code'), diagCode);
      assert.match(await hintLoc.getAttribute('title'), new RegExp(diagCode));
    }
    // 切到包含全部提示码列的 snip 页后断言零 pageerror
    assert.deepEqual(errors, [], `零 pageerror / CSP 错误: ${JSON.stringify(errors)}`);
    await context.close();
  } finally {
  }
});
