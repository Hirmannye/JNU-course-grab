'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');

const Appearance = require('../public/lib/appearance.js');
const publicDir = path.resolve(__dirname, '../public');

const BROWSER_BLOCKED_PORTS = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

async function listenBrowserSafe(server) {
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise((resolve, reject) => {
      const onError = err => { server.off('listening', onListening); reject(err); };
      const onListening = () => { server.off('error', onError); resolve(); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(0, '127.0.0.1');
    });
    if (!BROWSER_BLOCKED_PORTS.has(server.address().port)) return;
    await new Promise(resolve => server.close(resolve));
  }
  throw new Error('测试本地服务未分配到浏览器可用端口');
}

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

const FIXTURE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>外观配色离线夹具</title>
<link rel="stylesheet" href="/fixture.css">
<link rel="stylesheet" href="/appearance.css">
<script src="/lib/appearance.js"></script>
</head>
<body>
<div id="shell">
  <div class="pane" id="pane1"><div id="appearanceSettings"></div></div>
  <div class="pane" id="pane2"></div>
</div>
<script src="/fixture.js"></script>
</body></html>`;

const FIXTURE_CSS = `* { box-sizing: border-box; }
body { margin: 0; font: 13px/1.5 "Segoe UI", "Microsoft YaHei", sans-serif; background: var(--shell-bg, #f9fafb); }
#shell { display: flex; gap: 8px; padding: 8px; align-items: flex-start; }
.pane { width: 390px; min-width: 0; background: #ffffff; border-radius: 12px; padding: 12px; }
.pane#pane2 { width: 120px; }
`;

const FIXTURE_JS = `window.harness = (function () {
  const previews = [];
  const saves = [];
  const state = { failNext: false, failure: '磁盘写入失败（模拟）' };
  function apply(value) {
    document.documentElement.style.setProperty('--shell-bg', value.color);
    document.documentElement.dataset.unrestricted = String(value.unrestricted);
  }
  function mount(initial) {
    window.appearanceApi = window.Appearance.mount(document.getElementById('appearanceSettings'), initial, {
      preview: value => { previews.push({ color: value.color, unrestricted: value.unrestricted }); apply(value); },
      save: value => {
        saves.push({ color: value.color, unrestricted: value.unrestricted });
        if (state.failNext) { state.failNext = false; return Promise.reject(new Error(state.failure)); }
        apply(value);
        return Promise.resolve();
      },
    });
    return true;
  }
  return { previews, saves, state, mount, apply };
})();`;

function startFixtureServer() {
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'");
    const url = new URL(request.url, 'http://127.0.0.1');
    const send = (type, body) => { response.writeHead(200, { 'content-type': type }); response.end(body); };
    if (url.pathname === '/') return send('text/html; charset=utf-8', FIXTURE_HTML);
    if (url.pathname === '/fixture.css') return send('text/css; charset=utf-8', FIXTURE_CSS);
    if (url.pathname === '/fixture.js') return send('text/javascript; charset=utf-8', FIXTURE_JS);
    const file = path.join(publicDir, url.pathname.replace(/^\/+/, ''));
    if (!file.startsWith(publicDir) || !fs.existsSync(file)) { response.writeHead(404); response.end('not found'); return; }
    const ext = path.extname(file);
    const type = ext === '.css' ? 'text/css; charset=utf-8' : ext === '.js' ? 'text/javascript; charset=utf-8' : 'application/octet-stream';
    send(type, fs.readFileSync(file));
  });
  return listenBrowserSafe(server).then(() => ({
    base: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise(done => server.close(done)),
  }));
}

test('外观配色纯逻辑：色号、HSL 往返、浅色限制与色轮映射', () => {
  assert.equal(Appearance.normalizeHex('#F9FAFB'), '#f9fafb');
  assert.equal(Appearance.normalizeHex(' f9fafb '), '#f9fafb');
  assert.equal(Appearance.normalizeHex('#e8e9e'), '');
  assert.equal(Appearance.normalizeHex('zzzzzz'), '');
  assert.equal(Appearance.normalizeHex('#f9fafb0'), '');
  assert.equal(Appearance.normalizeHex(null), '');

  for (const hex of ['#f9fafb', '#123456', '#000000', '#ffffff', '#7f3fbf']) {
    assert.equal(Appearance.rgbToHex(Appearance.hexToRgb(hex)), hex, '往返 ' + hex);
  }

  const gray = Appearance.rgbToHsl(Appearance.hexToRgb('#f9fafb'));
  assert.ok(Math.abs(gray.l - 98.04) < 0.5, '默认浅灰明度 ' + gray.l);
  assert.ok(Math.abs(gray.s - 20) < 0.01, '默认浅灰饱和度 ' + gray.s);
  assert.equal(Appearance.isLightColor('#f9fafb'), true);
  assert.equal(Appearance.isLightColor('#123456'), false);

  const clamped = Appearance.clampToLight('#123456');
  assert.notEqual(clamped, '#123456', '越界色被收回');
  assert.equal(Appearance.isLightColor(clamped), true, '越界色收回后是合法浅色 ' + clamped);
  // 真实判定：明度 91%–95%、饱和度 ≤60%，只留 8 位通道取整余量；合法浅色一律原样保留，不被改写。
  for (const legal of ['#e8e9ed', '#f7f2e0', '#f9fafb', '#f2f2f2', '#f1f1f1', '#dce9f6']) {
    assert.equal(Appearance.isLightColor(legal), true, legal + ' 判定为合法浅色');
    assert.equal(Appearance.clampToLight(legal), legal, legal + ' 原样保留');
  }
  // 饱和度 60% 边界：浅黄 #f7f1dd 与 #e2edf8 实测 S≈61%，按真实口径不属于浅色区间。
  for (const outside of ['#f7f1dd', '#e2edf8', '#ffdede']) {
    assert.equal(Appearance.isLightColor(outside), false, outside + ' 超出饱和度上限');
    assert.notEqual(Appearance.clampToLight(outside), outside, outside + ' 被收回');
  }
  const nearWhite = Appearance.clampToLight('#ffffff');
  assert.equal(Appearance.isLightColor(nearWhite), true, '纯白收回后合法 ' + nearWhite);
  assert.equal(Appearance.clampToLight(nearWhite), nearWhite, '收回结果幂等');
  assert.equal(Appearance.isLightColor('#123456'), false);
  assert.equal(Appearance.isLightColor('#d00000'), false);

  const red = Appearance.complementary('#d00000');
  const redHue = Appearance.rgbToHsl(Appearance.hexToRgb('#d00000')).h;
  const complementHue = Appearance.rgbToHsl(Appearance.hexToRgb(red)).h;
  assert.ok(Math.abs(((complementHue - redHue) + 360) % 360 - 180) < 2, '对径为互补色');

  const center = Appearance.wheelPointToHs(90, 90, 180);
  assert.equal(center.sNorm, 0, '中心为白（饱和度 0）');
  const rimRight = Appearance.wheelPointToHs(180, 90, 180);
  assert.ok(rimRight.sNorm > 0.9, '外缘饱和度 ' + rimRight.sNorm);
  assert.ok(Math.abs(rimRight.h) < 1, '右侧为 0 度');
  const up = Appearance.wheelPointToHs(90, 0, 180);
  assert.ok(Math.abs(up.h - 270) < 1, '上方为 270 度，实际 ' + up.h);
  const back = Appearance.hsToWheelPoint(0, 1, 180);
  assert.ok(Math.abs(back.x - 180) < 0.001 && Math.abs(back.y - 90) < 0.001, 'HSV 坐标准确');

  const lightPick = Appearance.colorFromHs(120, 1, false, 0);
  const lightHsl = Appearance.rgbToHsl(Appearance.hexToRgb(lightPick));
  assert.ok(lightHsl.s <= Appearance.LIGHT.maxS, '浅色模式外缘饱和度 ' + lightHsl.s);
  assert.ok(lightHsl.l >= Appearance.LIGHT.minL, '浅色模式外缘明度 ' + lightHsl.l);
  assert.equal(Appearance.isLightColor(lightPick), true, '色轮取色始终在浅色区间');
  const lightCenter = Appearance.colorFromHs(120, 0, false, 0);
  assert.ok(Appearance.rgbToHsl(Appearance.hexToRgb(lightCenter)).s < 1, '轮心无彩 ' + lightCenter);
  const darkPick = Appearance.colorFromHs(120, 1, true, 12);
  assert.ok(Appearance.rgbToHsl(Appearance.hexToRgb(darkPick)).l < 20, '无限制模式可精确取深色');

  assert.equal(Appearance.SWATCHES.length, 7);
  assert.deepEqual(Appearance.SWATCHES.map(item => item.color), [
    '#f9fafb', '#e2efe4', '#f7e7ea', '#e4ecf7', '#f7f2e0', '#eee7f6', '#f4efe6',
  ]);
  for (const swatch of Appearance.SWATCHES) assert.equal(Appearance.clampToLight(swatch.color), swatch.color, swatch.name + ' 在浅色范围内');
  assert.deepEqual(Appearance.DEFAULTS, { color: '#f9fafb', unrestricted: false });
});

test('外观配色浏览器验收：色卡、色号、色轮拖动与键盘、无限制开关、保存失败回滚、窄双页', async t => {
  const stub = await startFixtureServer();
  let browser = null;
  try {
    browser = await launchEdge(t);
    if (!browser) { await stub.close(); return; }
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(10000);
    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('console', message => {
      const text = message.text();
      if (message.type() === 'error' && /Content Security Policy|Refused to/i.test(text)) consoleErrors.push(text);
    });
    await page.goto(stub.base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.Appearance && window.harness);
    await page.evaluate(() => window.harness.mount({ color: '#f9fafb', unrestricted: false }));
    await page.waitForSelector('#appearanceSettings .appearance-card');

    const initial = await page.evaluate(() => ({
      previews: window.harness.previews.slice(),
      shell: getComputedStyle(document.documentElement).getPropertyValue('--shell-bg').trim(),
      swatches: [...document.querySelectorAll('.appearance-swatch')].map(node => node.dataset.color),
      pressed: [...document.querySelectorAll('.appearance-swatch[aria-pressed="true"]')].map(node => node.dataset.color),
      hex: document.querySelector('.appearance-hex').value,
      lightnessHidden: document.querySelector('.appearance-lightness').classList.contains('is-hidden'),
      wheel: (() => {
        const canvas = document.querySelector('canvas.appearance-wheel');
        const box = canvas.getBoundingClientRect();
        return { width: box.width, height: box.height };
      })(),
    }));
    assert.deepEqual(initial.previews, [{ color: '#f9fafb', unrestricted: false }], '挂载即预览当前配色');
    assert.equal(initial.shell, '#f9fafb');
    assert.deepEqual(initial.swatches, ['#f9fafb', '#e2efe4', '#f7e7ea', '#e4ecf7', '#f7f2e0', '#eee7f6', '#f4efe6']);
    assert.deepEqual(initial.pressed, ['#f9fafb'], '默认浅灰选中');
    assert.equal(initial.hex, '#f9fafb');
    assert.equal(initial.lightnessHidden, true, '浅色模式不显示明度');
    assert.deepEqual(initial.wheel, { width: 180, height: 180 });

    const wheelPainted = await page.evaluate(() => {
      const canvas = document.querySelector('canvas.appearance-wheel');
      const context = canvas.getContext('2d');
      const center = context.getImageData(Math.round(canvas.width / 2), Math.round(canvas.height / 2), 1, 1).data;
      const rim = context.getImageData(canvas.width - 2, Math.round(canvas.height / 2), 1, 1).data;
      return { center: [...center], rim: [...rim] };
    });
    assert.equal(wheelPainted.center[3], 255, '中心已绘制');
    assert.ok(wheelPainted.center[0] > 230 && wheelPainted.center[1] > 230 && wheelPainted.center[2] > 230, '中心为白');
    assert.equal(wheelPainted.rim[3], 255, '外缘已绘制');

    await page.click('.appearance-swatch[data-swatch="green"]');
    await page.waitForFunction(() => window.harness.saves.length === 1);
    let latest = await page.evaluate(() => ({ saves: window.harness.saves.slice(), shell: getComputedStyle(document.documentElement).getPropertyValue('--shell-bg').trim() }));
    assert.deepEqual(latest.saves.at(-1), { color: '#e2efe4', unrestricted: false });
    assert.equal(latest.shell, '#e2efe4');
    assert.equal(await page.getAttribute('.appearance-swatch[data-swatch="green"]', 'aria-pressed'), 'true');

    await page.fill('.appearance-hex', '#123456');
    await page.press('.appearance-hex', 'Enter');
    await page.waitForFunction(() => window.harness.saves.length === 2);
    latest = await page.evaluate(() => ({
      saves: window.harness.saves.slice(),
      hex: document.querySelector('.appearance-hex').value,
      status: document.querySelector('.appearance-status').textContent,
      pressed: [...document.querySelectorAll('.appearance-swatch[aria-pressed="true"]')].map(node => node.dataset.color),
    }));
    assert.deepEqual(latest.saves.at(-1), { color: Appearance.clampToLight('#123456'), unrestricted: false });
    assert.equal(latest.hex, Appearance.clampToLight('#123456'), '显示实际使用的色号');
    assert.match(latest.status, /收回到浅色范围/);
    assert.deepEqual(latest.pressed, [], '非预设色卡时无选中');

    const before = await page.evaluate(() => window.harness.saves.length);
    await page.fill('.appearance-hex', '#12345');
    await page.press('.appearance-hex', 'Enter');
    await page.waitForFunction(() => document.querySelector('.appearance-status').classList.contains('is-error'));
    let after = await page.evaluate(() => ({
      saves: window.harness.saves.length,
      hex: document.querySelector('.appearance-hex').value,
      status: document.querySelector('.appearance-status').textContent,
    }));
    assert.equal(after.saves, before, '非法色号不保存');
    assert.match(after.status, /6 位十六进制/);
    assert.notEqual(after.hex, '#12345', '非法输入回填当前色号');

    await page.click('.appearance-switch-input');
    await page.waitForFunction(() => window.harness.saves.at(-1).unrestricted === true);
    assert.equal(await page.evaluate(() => document.querySelector('.appearance-lightness').classList.contains('is-hidden')), false, '无限制模式显示明度');
    for (const endpoint of ['#000000', '#ffffff']) {
      await page.fill('.appearance-hex', endpoint);
      await page.press('.appearance-hex', 'Enter');
      await page.waitForFunction(color => window.harness.saves.at(-1).color === color, endpoint);
      await page.press('.appearance-wheel', 'End');
      await page.waitForFunction(() => window.harness.saves.at(-1).color === '#ff0000');
    }
    await page.fill('.appearance-hex', '#101010');
    await page.press('.appearance-hex', 'Enter');
    await page.waitForFunction(() => window.harness.saves.at(-1).color === '#101010');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--shell-bg').trim()), '#101010', '无限制模式可精确取深色');

    await page.locator('.appearance-lightness-input').fill('35');
    await page.waitForFunction(() => {
      const value = window.harness.saves.at(-1);
      return value.unrestricted === true && value.color !== '#101010';
    });
    const lightened = await page.evaluate(() => window.harness.saves.at(-1));
    assert.ok(Appearance.rgbToHsl(Appearance.hexToRgb(lightened.color)).l > 30, '明度调节生效 ' + lightened.color);

    await page.click('.appearance-switch-input');
    await page.waitForFunction(() => window.harness.saves.at(-1).unrestricted === false);
    const reverted = await page.evaluate(() => window.harness.saves.at(-1));
    const revertedHsl = Appearance.rgbToHsl(Appearance.hexToRgb(reverted.color));
    assert.ok(revertedHsl.l >= Appearance.LIGHT.minL - 1, '关闭后收回浅色 ' + reverted.color);
    assert.ok(revertedHsl.s <= Appearance.LIGHT.maxS + 1, '关闭后饱和度也收回 ' + reverted.color);

    const dragStart = await page.evaluate(() => ({ previews: window.harness.previews.length, saves: window.harness.saves.length }));
    const box = await page.locator('canvas.appearance-wheel').boundingBox();
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.42, { steps: 4 });
    await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.34, { steps: 4 });
    const duringDrag = await page.evaluate(() => ({ previews: window.harness.previews.length, saves: window.harness.saves.length }));
    assert.ok(duringDrag.previews >= dragStart.previews + 3, '拖动中持续预览');
    assert.equal(duringDrag.saves, dragStart.saves, '拖动中不保存');
    await page.mouse.up();
    await page.waitForFunction(count => window.harness.saves.length === count + 1, dragStart.saves);
    const afterDrag = await page.evaluate(() => window.harness.saves.at(-1));
    assert.equal(afterDrag.unrestricted, false);
    assert.match(afterDrag.color, /^#[0-9a-f]{6}$/);

    await page.focus('canvas.appearance-wheel');
    const beforeKey = await page.evaluate(() => window.harness.saves.length);
    await page.keyboard.press('Shift+ArrowRight');
    await page.waitForFunction(count => window.harness.saves.length === count + 1, beforeKey);
    const afterKey = await page.evaluate(() => window.harness.saves.at(-1));
    const hueBefore = Appearance.rgbToHsl(Appearance.hexToRgb(afterDrag.color)).h;
    const hueAfter = Appearance.rgbToHsl(Appearance.hexToRgb(afterKey.color)).h;
    assert.ok(Math.abs(((hueAfter - hueBefore) + 360) % 360 - 15) < 3, '方向键改色相并提交');
    await page.keyboard.press('End');
    await page.waitForFunction(count => window.harness.saves.length === count + 2, beforeKey);
    const saturated = await page.evaluate(() => window.harness.saves.at(-1));
    assert.ok(Appearance.rgbToHsl(Appearance.hexToRgb(saturated.color)).s > 50, 'End 拉满鲜艳度 ' + saturated.color);

    const shellBeforeFailure = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--shell-bg').trim());
    await page.evaluate(() => { window.harness.state.failNext = true; });
    await page.click('.appearance-swatch[data-swatch="pink"]');
    await page.waitForFunction(() => /保存失败/.test(document.querySelector('.appearance-status').textContent));
    const failed = await page.evaluate(() => ({
      shell: getComputedStyle(document.documentElement).getPropertyValue('--shell-bg').trim(),
      hex: document.querySelector('.appearance-hex').value,
      status: document.querySelector('.appearance-status').textContent,
      pressed: [...document.querySelectorAll('.appearance-swatch[aria-pressed="true"]')].map(node => node.dataset.color),
    }));
    assert.equal(failed.shell, shellBeforeFailure, '保存失败恢复到上次保存的配色');
    assert.equal(failed.hex, failed.shell);
    assert.match(failed.status, /磁盘写入失败（模拟）/);
    assert.deepEqual(failed.pressed, [], '失败后不留下新选中');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.unrestricted), 'false');

    await page.click('.appearance-reset');
    await page.waitForFunction(() => window.harness.saves.at(-1).color === '#f9fafb');
    const reset = await page.evaluate(() => ({ saves: window.harness.saves.at(-1), shell: getComputedStyle(document.documentElement).getPropertyValue('--shell-bg').trim() }));
    assert.deepEqual(reset.saves, { color: '#f9fafb', unrestricted: false });
    assert.equal(reset.shell, '#f9fafb');

    for (const size of [{ width: 980, height: 680 }, { width: 420, height: 720 }]) {
      await page.setViewportSize(size);
      await page.evaluate(() => window.harness.mount({ color: '#e4ecf7', unrestricted: false }));
      await page.waitForSelector('#appearanceSettings .appearance-card');
      const layout = await page.evaluate(() => {
        const card = document.querySelector('.appearance-card');
        const wheel = document.querySelector('canvas.appearance-wheel');
        const swatch = document.querySelector('.appearance-swatch');
        const boundary = document.getElementById('pane1').getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          cardRight: card.getBoundingClientRect().right,
          paneRight: boundary.right,
          wheelSize: wheel.getBoundingClientRect().width,
          wheelVisible: wheel.getBoundingClientRect().width > 120 && wheel.getBoundingClientRect().height > 120,
          swatchClickable: swatch.getBoundingClientRect().width >= 30 && swatch.getBoundingClientRect().height >= 30,
        };
      });
      assert.equal(layout.overflow, 0, size.width + ' 宽度下无整页横向溢出');
      assert.ok(layout.cardRight <= layout.paneRight + 1, size.width + ' 宽度下卡片不越界');
      assert.equal(layout.wheelVisible, true, size.width + ' 宽度下色轮可见 ' + layout.wheelSize);
      assert.equal(layout.swatchClickable, true, size.width + ' 宽度下色卡可点');
    }

    assert.deepEqual(pageErrors, [], '无页面异常');
    assert.deepEqual(consoleErrors, [], '无 CSP 拦截');
  } finally {
    if (browser) await browser.close();
    await stub.close();
  }
});
