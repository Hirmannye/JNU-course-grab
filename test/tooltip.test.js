const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');
const TooltipModule = require('../public/lib/tooltip');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-tooltip-test-'));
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

test('Tooltip 纯几何定位：上方首选、水平居中、上下翻转与贴边钳制、箭头跟随锚点', () => {
  const viewport = { width: 1000, height: 700 };
  const anchor = { left: 480, top: 200, width: 40, height: 24 };
  const box = { width: 120, height: 30 };

  const topPos = TooltipModule.computePlacement(anchor, box, viewport);
  assert.equal(topPos.placement, 'top');
  assert.equal(topPos.y, 200 - 30 - 8);
  assert.equal(topPos.x, 500 - 60);
  assert.equal(topPos.arrowX, 60);

  const nearTop = TooltipModule.computePlacement({ left: 480, top: 12, width: 40, height: 24 }, box, viewport);
  assert.equal(nearTop.placement, 'bottom', '顶部空间不足自动翻转到下方');
  assert.equal(nearTop.y, 36 + 8);

  const preferBottom = TooltipModule.computePlacement({ left: 480, top: 300, width: 40, height: 24 }, box, viewport, { prefer: 'bottom' });
  assert.equal(preferBottom.placement, 'bottom');
  assert.equal(preferBottom.y, 324 + 8);

  const nearLeft = TooltipModule.computePlacement({ left: 4, top: 200, width: 24, height: 24 }, box, viewport);
  assert.equal(nearLeft.x, 8, '靠左贴边时气泡左边缘夹在安全边距');
  assert.ok(nearLeft.arrowX > 8 && nearLeft.arrowX < box.width - 8, '箭头仍指向触发元素中心');

  const nearRight = TooltipModule.computePlacement({ left: 972, top: 200, width: 24, height: 24 }, box, viewport);
  assert.equal(nearRight.x, viewport.width - box.width - 8);
  assert.ok(nearRight.arrowX < box.width - 8 && nearRight.arrowX > 8);

  const cramped = TooltipModule.computePlacement({ left: 10, top: 20, width: 30, height: 20 }, { width: 160, height: 90 }, { width: 180, height: 100 });
  assert.ok(Number.isFinite(cramped.x) && Number.isFinite(cramped.y));
  assert.ok(cramped.y >= 8 && cramped.x >= 8);
});

test('Tooltip/Popover 浏览器实测：样式参数、延迟淡入、翻转、浅色变体、无障碍、触屏长按与销毁无残留', { timeout: 120_000 }, async t => {
  const exe = findEdgeExecutable();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，跳过浏览器用例'); return; }

  const service = await startServer(0);
  t.after(async () => {
    await service.shutdown().catch(() => {});
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${service.port}`;
  const origStart = service.agent.start.bind(service.agent);
  const origStop = service.agent.stop.bind(service.agent);
  service.agent.start = async () => { throw new Error('离线 Tooltip 测试禁止启动真实学校浏览器'); };
  service.agent.stop = async () => {};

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
    page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
    page.on('console', msg => {
      const text = msg.text();
      if (msg.type() === 'error' || /Content Security Policy|Refused to apply inline/i.test(text)) errors.push(`console: ${text}`);
    });

    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForFunction(() => Boolean(window.jnuWorkbench && window.Tooltip));
    await page.mouse.move(640, 500);
    await page.evaluate(() => {
      const addFixture = (id, attrs, css, text) => {
        const el = document.createElement('button');
        el.type = 'button';
        el.id = id;
        Object.entries(attrs || {}).forEach(([k, v]) => el.setAttribute(k, v));
        el.textContent = text == null ? '示例按钮' : text;
        Object.entries(css || {}).forEach(([k, v]) => el.style.setProperty(k, v));
        document.body.appendChild(el);
        return el;
      };
      addFixture('fxLight', { 'data-tooltip': '浅色变体提示', 'data-tooltip-variant': 'light' }, { position: 'fixed', left: '600px', top: '300px', width: '120px', height: '32px', zIndex: '50', background: '#17171b', color: '#fff' }, '深色底按钮');
      addFixture('fxLong', { 'data-tooltip': '这是一条用于演示超过两行说明时的长文本提示内容，按照规范不再挤进单行气泡，而是自动切换为白色 Popover 卡片展示完整信息。' }, { position: 'fixed', left: '600px', top: '400px', width: '120px', height: '32px', zIndex: '50' }, '长说明');
      addFixture('fxEdge', { 'data-tooltip': '贴边自动向下翻转' }, { position: 'fixed', left: '10px', top: '2px', width: '100px', height: '26px', zIndex: '50' }, '顶边');
      window.__touchClicks = 0;
      const touchBtn = addFixture('fxTouch', { title: '触屏长按说明' }, { position: 'fixed', left: '600px', top: '520px', width: '120px', height: '36px', zIndex: '50' }, '触屏目标');
      touchBtn.addEventListener('click', () => { window.__touchClicks += 1; });
    });

    const bubbleInfo = () => page.evaluate(() => {
      const b = document.getElementById('kcTooltipBubble');
      if (!b) return null;
      const cs = getComputedStyle(b);
      const r = b.getBoundingClientRect();
      const arrow = b.querySelector('.kc-bubble-arrow');
      const acs = getComputedStyle(arrow);
      return {
        cls: b.className,
        role: b.getAttribute('role'),
        ariaHidden: b.getAttribute('aria-hidden'),
        text: b.querySelector('.kc-bubble-text').textContent,
        bg: cs.backgroundColor,
        color: cs.color,
        fontSize: parseFloat(cs.fontSize),
        radius: parseFloat(cs.borderRadius),
        padTop: parseFloat(cs.paddingTop),
        padLeft: parseFloat(cs.paddingLeft),
        whiteSpace: cs.whiteSpace,
        pointerEvents: cs.pointerEvents,
        transitionDuration: cs.transitionDuration,
        placement: b.dataset.placement,
        visibility: cs.visibility,
        opacity: parseFloat(cs.opacity),
        rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height },
        arrowTopBorder: acs.borderTopWidth,
        arrowLeftBorder: acs.borderLeftWidth,
        count: document.querySelectorAll('#kcTooltipBubble').length,
      };
    });

    // 1. 设置齿轮：400ms 延迟内不显示，随后淡入为深色单行 Tooltip，位于上方居中
    await page.hover('#openSettingsButton');
    await page.waitForTimeout(200);
    let info = await bubbleInfo();
    assert.ok(!info || !info.cls.includes('is-visible'), '悬停 200ms 时气泡尚未显示');
    assert.equal(await page.getAttribute('#openSettingsButton', 'title'), null, '悬停期间暂存原生 title 防止双弹');
    await page.waitForFunction(() => {
      const b = document.getElementById('kcTooltipBubble');
      return b && b.classList.contains('is-visible') && getComputedStyle(b).opacity === '1';
    }, null, { timeout: 3000 });
    info = await bubbleInfo();
    const settingsRect = await page.locator('#openSettingsButton').boundingBox();
    assert.equal(info.text, '设置');
    assert.equal(info.role, 'tooltip');
    assert.equal(info.ariaHidden, 'false');
    assert.equal(info.bg, 'rgb(23, 23, 27)');
    assert.equal(info.color, 'rgb(255, 255, 255)');
    assert.ok(info.fontSize >= 12 && info.fontSize <= 13, `字号 ${info.fontSize}`);
    assert.ok(info.radius >= 6 && info.radius <= 8, `圆角 ${info.radius}`);
    assert.ok(info.padTop >= 5 && info.padTop <= 9, `内边距 ${info.padTop}`);
    assert.equal(info.whiteSpace, 'nowrap');
    assert.equal(info.pointerEvents, 'none');
    assert.ok(info.transitionDuration.split(',')[0].startsWith('0.15'), `淡入时长 ${info.transitionDuration}`);
    assert.equal(info.placement, 'top');
    assert.ok(info.rect.bottom <= settingsRect.y + 0.5, '气泡整体位于触发按钮上方');
    const bubbleCenter = (info.rect.left + info.rect.right) / 2;
    assert.ok(Math.abs(bubbleCenter - (settingsRect.x + settingsRect.width / 2)) < 2, '水平居中');
    assert.equal(info.arrowTopBorder, '6px');
    assert.equal(info.arrowLeftBorder, '6px');
    assert.equal(info.count, 1);
    assert.ok((await page.getAttribute('#openSettingsButton', 'aria-describedby')).includes('kcTooltipBubble'));

    await page.mouse.move(640, 620);
    await page.waitForTimeout(220);
    info = await bubbleInfo();
    assert.ok(!info.cls.includes('is-visible'));
    assert.equal(info.ariaHidden, 'true');
    assert.equal(await page.getAttribute('#openSettingsButton', 'title'), '设置', '离开后恢复 title');
    assert.equal(await page.getAttribute('#openSettingsButton', 'aria-describedby'), null, '离开后清理 aria-describedby');

    // 2. 悬停按钮内部 SVG 图标：锚定外层按钮且不弹原生 title
    await page.hover('#toggleSidebarButton svg');
    await page.waitForFunction(() => {
      const b = document.getElementById('kcTooltipBubble');
      return b && b.classList.contains('is-visible') && b.textContent === '收起侧栏';
    });
    assert.equal(await page.getAttribute('#toggleSidebarButton', 'title'), null);
    await page.mouse.move(640, 620);
    await page.waitForTimeout(50);
    assert.equal(await page.getAttribute('#toggleSidebarButton', 'title'), '收起侧栏');

    // 3. 键盘焦点立即显示 + Escape 立即关闭
    await page.focus('#openSettingsButton');
    assert.ok((await bubbleInfo()).cls.includes('is-visible'), '键盘 focus 无需悬停延迟立即显示');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(50);
    assert.ok(!(await bubbleInfo()).cls.includes('is-visible'), 'Escape 立即关闭');
    assert.equal(await page.getAttribute('#openSettingsButton', 'title'), '设置');

    // 4. 浅色变体：白底 + 描边 + 投影
    await page.hover('#fxLight');
    await page.waitForFunction(() => document.getElementById('kcTooltipBubble').classList.contains('is-visible'));
    await page.waitForTimeout(180);
    info = await bubbleInfo();
    assert.equal(info.bg, 'rgb(255, 255, 255)');
    assert.equal(info.color, 'rgb(23, 32, 51)');
    const lightExtras = await page.evaluate(() => {
      const b = document.getElementById('kcTooltipBubble');
      const cs = getComputedStyle(b);
      return { border: cs.borderTopWidth, shadow: cs.boxShadow };
    });
    assert.equal(lightExtras.border, '1px');
    assert.notEqual(lightExtras.shadow, 'none');
    await page.mouse.move(640, 620);
    await page.waitForTimeout(100);

    // 5. 超长说明改用 Popover 多行白卡；顶边贴边自动翻转到下方
    await page.hover('#fxLong');
    await page.waitForFunction(() => document.getElementById('kcTooltipBubble').classList.contains('is-visible'));
    info = await bubbleInfo();
    assert.ok(info.cls.includes('kc-popover'), '超长文本渲染为 Popover');
    assert.equal(info.bg, 'rgb(255, 255, 255)');
    assert.ok(info.rect.height > 45, `Popover 多行高度 ${info.rect.height}`);
    await page.mouse.move(640, 620);
    await page.waitForTimeout(100);

    await page.hover('#fxEdge');
    await page.waitForFunction(() => document.getElementById('kcTooltipBubble').classList.contains('is-visible'));
    info = await bubbleInfo();
    assert.equal(info.placement, 'bottom');
    const edgeRect = await page.locator('#fxEdge').boundingBox();
    assert.ok(info.rect.top >= edgeRect.y + edgeRect.height, '上方不足时定位在下方');
    await page.mouse.move(640, 620);
    await page.waitForTimeout(100);

    // 6. 触屏：短按正常触发点击；长按 450ms 显示提示且抑制松手后的误点击
    const touchBox = await page.locator('#fxTouch').boundingBox();
    const tx = touchBox.x + touchBox.width / 2;
    const ty = touchBox.y + touchBox.height / 2;
    await page.evaluate(({ tx, ty }) => {
      const el = document.getElementById('fxTouch');
      const opts = { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', clientX: tx, clientY: ty };
      el.dispatchEvent(new PointerEvent('pointerdown', opts));
      window.setTimeout(() => {
        document.dispatchEvent(new PointerEvent('pointerup', opts));
        el.click();
      }, 80);
    }, { tx, ty });
    await page.waitForTimeout(160);
    assert.equal(await page.evaluate(() => window.__touchClicks), 1, '短按不拦截正常点击');
    assert.ok(!(await bubbleInfo()).cls.includes('is-visible'));

    await page.evaluate(({ tx, ty }) => {
      const el = document.getElementById('fxTouch');
      const opts = { bubbles: true, cancelable: true, pointerId: 8, pointerType: 'touch', clientX: tx, clientY: ty };
      el.dispatchEvent(new PointerEvent('pointerdown', opts));
      window.setTimeout(() => {
        document.dispatchEvent(new PointerEvent('pointerup', opts));
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      }, 560);
    }, { tx, ty });
    await page.waitForTimeout(700);
    info = await bubbleInfo();
    assert.ok(info.cls.includes('is-visible'), '触屏长按显示提示');
    assert.equal(info.text, '触屏长按说明');
    assert.equal(await page.evaluate(() => window.__touchClicks), 1, '长按后的松手点击被抑制，不误触按钮');

    // 7. 重复 show/hide 与 destroy 无节点、title、aria-describedby 残留
    const stability = await page.evaluate(() => {
      window.Tooltip.init();
      window.Tooltip.init();
      for (let i = 0; i < 50; i++) {
        window.Tooltip.show('#openSettingsButton');
        window.Tooltip.hide();
      }
      const beforeDestroy = {
        bubbleCount: document.querySelectorAll('#kcTooltipBubble').length,
        describedBy: document.getElementById('openSettingsButton').getAttribute('aria-describedby'),
      };
      window.Tooltip.show('#openSettingsButton');
      window.Tooltip.destroy();
      return {
        ...beforeDestroy,
        afterBubble: document.getElementById('kcTooltipBubble'),
        restoredTitle: document.getElementById('openSettingsButton').getAttribute('title'),
      };
    });
    assert.equal(stability.bubbleCount, 1, '重复 init/show 不重复创建气泡节点');
    assert.equal(stability.describedBy, null);
    assert.equal(stability.afterBubble, null, 'destroy 移除气泡节点');
    assert.equal(stability.restoredTitle, '设置', 'destroy 恢复触发元素 title');

    assert.deepEqual(errors, [], '零 pageerror / 零 CSP 或控制台错误');
    await context.close();
  } finally {
    service.agent.start = origStart;
    service.agent.stop = origStop;
  }
});

test('Tooltip 恢复 title：提示期间业务新设置的 title 不被旧缓存覆盖，未改动时正常恢复', { timeout: 60_000 }, async t => {
  const exe = findEdgeExecutable();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，跳过浏览器用例'); return; }
  const http = require('node:http');
  const rootDir = path.join(__dirname, '..');
  const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body>' +
    '<button id="bizBtn" type="button" title="收起侧栏">收起</button>' +
    '<button id="plainBtn" type="button" title="原始提示">普通</button>' +
    '<script src="/lib/tooltip.js"></script></body></html>';
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (req.url === '/lib/tooltip.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      fs.createReadStream(path.join(rootDir, 'public/lib/tooltip.js')).pipe(res);
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
  t.after(async () => { await browser.close().catch(() => {}); });
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(window.Tooltip));

  const result = await page.evaluate(async () => {
    const biz = document.getElementById('bizBtn');
    const plain = document.getElementById('plainBtn');
    biz.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    const stashedAway = !biz.hasAttribute('title');
    biz.setAttribute('title', '展开侧栏');
    biz.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
    await new Promise(r => setTimeout(r, 20));
    const afterBiz = biz.getAttribute('title');

    plain.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    const plainStashed = !plain.hasAttribute('title');
    plain.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
    await new Promise(r => setTimeout(r, 20));
    return { stashedAway, afterBiz, plainStashed, afterPlain: plain.getAttribute('title') };
  });
  assert.deepEqual(result, {
    stashedAway: true,
    afterBiz: '展开侧栏',
    plainStashed: true,
    afterPlain: '原始提示',
  });
});
