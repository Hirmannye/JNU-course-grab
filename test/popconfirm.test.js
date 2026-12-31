const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');
const PopconfirmModule = require('../public/lib/popconfirm.js');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-popconfirm-test-'));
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

test('Popconfirm 纯函数：几何定位上方首选/翻转/贴边钳制/无锚点居中与文案提取', () => {
  const viewport = { width: 1000, height: 700 };
  const box = { width: 260, height: 112 };
  const top = PopconfirmModule.computePlacement({ left: 400, top: 300, width: 80, height: 30 }, box, viewport);
  assert.equal(top.placement, 'top');
  assert.equal(top.y, 300 - 112 - 10);
  assert.equal(top.x, 440 - 130);
  assert.equal(top.arrowX, 130);

  const bottom = PopconfirmModule.computePlacement({ left: 400, top: 20, width: 80, height: 30 }, box, viewport);
  assert.equal(bottom.placement, 'bottom');
  assert.equal(bottom.y, 50 + 10);

  const nearRight = PopconfirmModule.computePlacement({ left: 960, top: 300, width: 30, height: 30 }, box, viewport);
  assert.equal(nearRight.x, 1000 - 260 - 10);
  assert.ok(nearRight.arrowX < 260 - 10 && nearRight.arrowX > 14);

  const noAnchor = PopconfirmModule.computePlacement(null, box, viewport);
  assert.equal(noAnchor.placement, 'center');
  assert.ok(Number.isFinite(noAnchor.x) && Number.isFinite(noAnchor.y));

  const split = PopconfirmModule.deriveCopy({ fallbackMessage: '删除预设「高等数学」？（不影响已加入任务表的任务）' });
  assert.equal(split.title, '删除预设「高等数学」？');
  assert.equal(split.detail, '不影响已加入任务表的任务');
  const explicit = PopconfirmModule.deriveCopy({ title: '确认清空？', detail: '自定义说明', fallbackMessage: '原消息' });
  assert.deepEqual(explicit, { title: '确认清空？', detail: '自定义说明' });
});

test('Popconfirm 浏览器实测：视觉规范、箭头指向、三种关闭、modal 叠层 Esc、防悬挂与零原生 confirm', { timeout: 120_000 }, async t => {
  const exe = findEdgeExecutable();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，跳过浏览器用例'); return; }

  const service = await startServer(0);
  t.after(async () => {
    await service.shutdown().catch(() => {});
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${service.port}`;
  const origStart = service.agent.start.bind(service.agent);
  service.agent.start = async () => { throw new Error('离线 Popconfirm 测试禁止启动真实学校浏览器'); };

  for (let i = 0; i < 2; i++) {
    const res = await fetch(`${base}/api/courses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ courseNumber: `PC90${i}`, courseName: `气泡确认虚构课${i}`, teachingClassId: `PC-T-${i}`, mode: 'grab', dryRun: true, startAt: new Date(Date.now() + 3600_000).toISOString() }),
    });
    assert.ok(res.ok, `创建虚构任务 ${i} 成功`);
  }

  const browser = await chromium.launch({
    executablePath: exe,
    headless: true,
    chromiumSandbox: true,
    args: ['--no-proxy-server'],
  });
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
    page.setDefaultTimeout(15000);
    const nativeDialogs = [];
    page.on('dialog', d => { nativeDialogs.push(d.message()); d.dismiss().catch(() => {}); });
    page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
    page.on('console', msg => {
      const text = msg.text();
      if (msg.type() === 'error' || /Content Security Policy|Refused to apply inline/i.test(text)) errors.push(`console: ${text}`);
    });

    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForFunction(() => Boolean(window.jnuWorkbench && window.jnuWorkbench.state?.courses?.length === 2 && window.Popconfirm));

    await page.evaluate(() => {
      const btn = document.createElement('button');
      btn.id = 'pcFixtureAnchor';
      btn.type = 'button';
      btn.textContent = '触发确认';
      btn.setAttribute('class', 'btn');
      btn.setAttribute('data-pc-fixture', '1');
      Object.entries({ position: 'fixed', left: '600px', top: '400px', width: '120px', height: '32px', 'z-index': '10' })
        .forEach(([k, v]) => btn.style.setProperty(k, v));
      document.body.appendChild(btn);
    });

    // 1) 普通确认：样式参数、文案结构、上方定位与箭头、确认按钮点击 resolve true
    await page.mouse.move(30, 820);
    await page.evaluate(() => {
      window.__pcPromise = window.Popconfirm.show({
        anchor: document.getElementById('pcFixtureAnchor'),
        title: '确认投入预设？',
        detail: '将勾选的 2 个教学班加入当前预设',
      });
    });
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    const styleInfo = await page.evaluate(() => {
      const bubble = document.getElementById('kcPopconfirm');
      const cs = getComputedStyle(bubble);
      const icon = bubble.querySelector('.kc-pc-icon');
      const title = document.getElementById('kcPcTitle');
      const detail = document.getElementById('kcPcDetail');
      const cancel = bubble.querySelector('.kc-pc-cancel');
      const confirm = bubble.querySelector('.kc-pc-confirm');
      const rect = bubble.getBoundingClientRect();
      const anchorRect = document.getElementById('pcFixtureAnchor').getBoundingClientRect();
      return {
        bg: cs.backgroundColor, radius: cs.borderTopLeftRadius, borderWidth: cs.borderTopWidth,
        shadow: cs.boxShadow, width: rect.width, placement: bubble.getAttribute('data-placement'),
        role: bubble.getAttribute('role'), modal: bubble.getAttribute('aria-modal'),
        iconHidden: icon.getAttribute('aria-hidden'), titleText: title.textContent, titleWeight: Number(getComputedStyle(title).fontWeight),
        detailText: detail.textContent, detailColor: getComputedStyle(detail).color, detailWrap: getComputedStyle(detail).whiteSpace,
        cancelBg: getComputedStyle(cancel).backgroundColor, confirmBg: getComputedStyle(confirm).backgroundColor,
        confirmColor: getComputedStyle(confirm).color,
        bubbleBottom: rect.bottom, anchorTop: anchorRect.top, anchorCenterX: anchorRect.left + anchorRect.width / 2,
        bubbleLeft: rect.left,
      };
    });
    assert.equal(styleInfo.bg, 'rgb(255, 255, 255)');
    assert.equal(styleInfo.radius, '10px');
    assert.equal(styleInfo.borderWidth, '1px');
    assert.notEqual(styleInfo.shadow, 'none');
    assert.ok(styleInfo.width >= 240 && styleInfo.width <= 280, `宽度 ${styleInfo.width} 在 240-280 内`);
    assert.equal(styleInfo.placement, 'top');
    assert.ok(styleInfo.bubbleBottom <= styleInfo.anchorTop, '浮层在触发元素上方');
    assert.equal(styleInfo.role, 'alertdialog');
    assert.equal(styleInfo.modal, null, '非模态浮层');
    assert.equal(styleInfo.iconHidden, 'true');
    assert.equal(styleInfo.titleText, '确认投入预设？');
    assert.ok(styleInfo.titleWeight >= 600, '问题加粗');
    assert.equal(styleInfo.detailText, '将勾选的 2 个教学班加入当前预设');
    assert.equal(styleInfo.detailColor, 'rgb(100, 116, 139)');
    assert.equal(styleInfo.detailWrap, 'nowrap');
    assert.equal(styleInfo.cancelBg, 'rgba(0, 0, 0, 0)', '取消按钮为 Ghost 透明底');
    assert.equal(styleInfo.confirmBg, 'rgb(47, 111, 237)', '普通确认浅蓝实心');
    assert.equal(styleInfo.confirmColor, 'rgb(255, 255, 255)');

    await page.click('#kcPopconfirm .kc-pc-confirm');
    assert.equal(await page.evaluate(() => window.__pcPromise), true, '点确认 resolve true');
    assert.equal(await page.locator('#kcPopconfirm').isVisible(), false);

    // 2) 危险样式 + 取消关闭（焦点归还触发元素）
    await page.mouse.move(30, 820);
    await page.evaluate(() => {
      window.__pcPromise = window.Popconfirm.show({ anchor: document.getElementById('pcFixtureAnchor'), title: '删除任务？', detail: '危险操作说明', danger: true });
    });
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    const dangerStyle = await page.evaluate(() => ({
      isDanger: document.getElementById('kcPopconfirm').classList.contains('is-danger'),
      confirmBg: getComputedStyle(document.querySelector('.kc-pc-confirm')).backgroundColor,
    }));
    assert.equal(dangerStyle.isDanger, true);
    assert.equal(dangerStyle.confirmBg, 'rgb(192, 40, 61)', '危险确认红色实心');
    await page.click('#kcPopconfirm .kc-pc-cancel');
    assert.equal(await page.evaluate(() => window.__pcPromise), false, '点取消 resolve false');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'pcFixtureAnchor', '关闭后焦点归还触发元素');

    // 3) 点击外部关闭
    await page.evaluate(() => {
      window.__pcPromise = window.Popconfirm.show({ anchor: document.getElementById('pcFixtureAnchor'), title: '外部点击测试？', detail: '点空白关闭' });
    });
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    await page.mouse.click(40, 780);
    assert.equal(await page.evaluate(() => window.__pcPromise), false, '点击外部 resolve false');
    assert.equal(await page.evaluate(() => window.Popconfirm.isOpen()), false);

    // 4) Esc 关闭 + modal 叠层下 Esc 只关气泡不误关底层 modal
    await page.evaluate(() => window.jnuWorkbench.openSettingsModal());
    await page.waitForSelector('#modalBackdrop:not(.hidden)');
    await page.evaluate(() => {
      window.__pcPromise = window.Popconfirm.show({ anchor: document.getElementById('grabActionGapMs') || document.getElementById('modalBody'), title: '弹窗内确认？', detail: 'Esc 不应关掉底层设置弹窗', danger: true });
    });
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    const zLayer = await page.evaluate(() => ({
      pcZ: Number(getComputedStyle(document.getElementById('kcPopconfirm')).zIndex),
      modalZ: Number(getComputedStyle(document.getElementById('modalBackdrop')).zIndex),
    }));
    assert.ok(zLayer.pcZ > zLayer.modalZ, `浮层 z-index ${zLayer.pcZ} 高于 modal ${zLayer.modalZ}`);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.__pcPromise), false, 'Esc resolve false');
    assert.equal(await page.locator('#modalBackdrop').isVisible(), true, 'Esc 未误关底层 modal');
    await page.evaluate(() => window.jnuWorkbench.closeModal());

    // 5) 顶部元素自动翻转到下方 + 连开互斥不悬挂 + 重复开关与 destroy 无 DOM 累积
    const lifecycleResult = await page.evaluate(async () => {
      const topBtn = document.createElement('button');
      topBtn.type = 'button';
      topBtn.textContent = '顶部';
      topBtn.setAttribute('data-pc-fixture', '2');
      Object.entries({ position: 'fixed', left: '500px', top: '4px', width: '80px', height: '26px' })
        .forEach(([k, v]) => topBtn.style.setProperty(k, v));
      document.body.appendChild(topBtn);
      const p1 = window.Popconfirm.show({ anchor: topBtn, title: '第一次', detail: '会被第二次顶掉' });
      const p2 = window.Popconfirm.show({ anchor: topBtn, title: '第二次', detail: '靠近顶边应翻转下方' });
      await new Promise(r => setTimeout(r, 30));
      const placement = document.getElementById('kcPopconfirm').getAttribute('data-placement');
      window.Popconfirm.close(false);
      const settled = await Promise.all([p1, p2]);

      for (let i = 0; i < 40; i++) {
        const p = window.Popconfirm.show({ anchor: document.getElementById('pcFixtureAnchor'), title: `第 ${i} 次`, detail: '压测' });
        window.Popconfirm.close(i % 2 === 0);
        await p;
      }
      const duringNodeCount = document.querySelectorAll('#kcPopconfirm').length;
      const pDestroy = window.Popconfirm.show({ anchor: document.getElementById('pcFixtureAnchor'), title: '销毁测试', detail: 'destroy' });
      window.Popconfirm.destroy();
      const destroyResult = await pDestroy;
      const afterDestroyCount = document.querySelectorAll('#kcPopconfirm').length;
      topBtn.remove();
      return { settled, placement, duringNodeCount, afterDestroyCount, destroyResult, isOpen: window.Popconfirm.isOpen() };
    });
    assert.deepEqual(lifecycleResult.settled, [false, false], '连续打开时前一 Promise 以 false 结算不悬挂');
    assert.equal(lifecycleResult.placement, 'bottom', '靠近顶边自动翻转到下方');
    assert.equal(lifecycleResult.duringNodeCount, 1, '40 次开关始终只有 1 个单例节点');
    assert.equal(lifecycleResult.destroyResult, false);
    assert.equal(lifecycleResult.afterDestroyCount, 0, 'destroy 移除节点');
    assert.equal(lifecycleResult.isOpen, false);

    // 6) 真实工作台批量删除：Popconfirm 取消与确认两条路径，原生 window.confirm 调用为 0
    await page.evaluate(() => {
      window.__nativeConfirmCalls = 0;
      window.confirm = () => { window.__nativeConfirmCalls++; return true; };
      window.jnuWorkbench.selectedIdsByMode.grab.clear();
      for (const c of window.jnuWorkbench.state.courses) window.jnuWorkbench.selectedIdsByMode.grab.add(c.id);
      window.jnuWorkbench.renderTaskTable();
    });
    await page.click('#grabBatchDeleteButton');
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    const batchInfo = await page.evaluate(() => ({
      isDanger: document.getElementById('kcPopconfirm').classList.contains('is-danger'),
      width: document.getElementById('kcPopconfirm').getBoundingClientRect().width,
    }));
    assert.equal(batchInfo.isDanger, true);
    assert.ok(batchInfo.width >= 240 && batchInfo.width <= 280);
    await page.click('#kcPopconfirm .kc-pc-cancel');
    await page.waitForSelector('#kcPopconfirm[hidden]', { state: 'attached' });
    assert.equal(await page.evaluate(() => window.jnuWorkbench.state.courses.length), 2, '取消批量删除任务保留');

    await page.click('#grabBatchDeleteButton');
    await page.waitForSelector('#kcPopconfirm:not([hidden])');
    await page.click('#kcPopconfirm .kc-pc-confirm');
    await page.waitForFunction(() => window.jnuWorkbench.state.courses.length === 0);
    const decisions = [];
    await page.route('**/api/courses/replacement-confirm', async route => {
      decisions.push(route.request().postDataJSON());
      await route.fulfill({ json: {} });
    });
    for (const accept of [false, true]) {
      const confirmId = accept ? 'approve' : 'cancel';
      await page.evaluate(confirmId => {
        const app = window.jnuWorkbench;
        const pendingReplacementConfirm = {
          profileId: app.state.activeProfileId, confirmId, groupKey: 'g', epoch: 7,
          original: '原课 A2', target: '目标 C0', reason: confirmId === 'cancel' ? 'same_course_parallel' : 'ab_conflict',
        };
        app.renderState({ ...app.state, pendingReplacementConfirm });
        app.renderState(app.state);
      }, confirmId);
      await page.waitForSelector('#kcPopconfirm:not([hidden])');
      assert.match(await page.textContent('#kcPcDetail'), /原课 A2.*目标 C0.*两门都可能丢失/);
      assert.match(await page.textContent('#kcPcDetail'), accept ? /上课时间冲突/ : /同课程号/);
      const riskVisible = await page.locator('#kcPcDetail').evaluate(element => {
        const text = element.firstChild;
        const range = document.createRange();
        range.setStart(text, text.length - '两门都可能丢失。'.length);
        range.setEnd(text, text.length);
        const bounds = element.getBoundingClientRect();
        const lines = [...range.getClientRects()];
        return lines.length > 0 && lines.every(line => line.left >= bounds.left - 1 &&
          line.right <= bounds.right + 1 && line.top >= bounds.top - 1 && line.bottom <= bounds.bottom + 1);
      });
      assert.equal(riskVisible, true, '结尾风险文字没有被裁切');

      const sent = page.waitForResponse(r => r.url().endsWith('/api/courses/replacement-confirm'));
      if (accept) await page.click('#kcPopconfirm .kc-pc-confirm');
      else await page.keyboard.press('Escape');
      await sent;
      assert.equal(decisions.at(-1).confirmId, confirmId);
    }
    assert.deepEqual(decisions.map(row => row.accept), [false, true]);
    assert.equal(await page.evaluate(() => window.__nativeConfirmCalls), 0, '工作台全程 0 次原生 window.confirm');
    assert.deepEqual(nativeDialogs, [], '工作台全程 0 次原生 dialog 事件');

    await page.setViewportSize({ width: 400, height: 240 });
    await page.evaluate(() => {
      window.__longConfirmation = window.Popconfirm.show({
        title: '删除分组？', detail: '长课程名称'.repeat(180) + '说明结束', danger: true,
      });
    });
    const detail = page.locator('#kcPcDetail');
    assert.ok(await detail.evaluate(node => node.scrollHeight > node.clientHeight));
    const buttons = await page.locator('#kcPopconfirm .kc-pc-foot').boundingBox();
    assert.ok(buttons.y >= 0 && buttons.y + buttons.height < 240, '两个按钮保持在视口内');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'kcPcDetail');
    await detail.evaluate(node => { node.scrollTop = node.scrollHeight; });
    assert.ok(await detail.evaluate(node => node.scrollTop + node.clientHeight >= node.scrollHeight - 1));
    await page.click('#kcPopconfirm .kc-pc-confirm');
    assert.equal(await page.evaluate(() => window.__longConfirmation), true);

    await page.evaluate(() => document.querySelectorAll('[data-pc-fixture]').forEach(el => el.remove()));
    assert.deepEqual(errors, [], '零 pageerror / 零 CSP 或控制台错误');
    await context.close();
  } finally {
    service.agent.start = origStart;
  }
});
