const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-title-icon-test-'));
process.env.JNU_RUNTIME_DIR = runtimeDir;
const { startServer } = require('../src/server');

function findEdgeExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || null;
}

const EXPECTED = [
  ['profilesPage', '档案管理', '#3b6fe0', 'rgb(59, 111, 224)'],
  ['creditsPage', '学业情况', '#7f52d9', 'rgb(127, 82, 217)'],
  ['planningPage', '未来规划', '#0d8fb8', 'rgb(13, 143, 184)'],
  ['catalogPage', '课程目录', '#d17c0b', 'rgb(209, 124, 11)'],
  ['grabTasksPage', '抢课', '#e04b37', 'rgb(224, 75, 55)'],
  ['snipTasksPage', '蹲课', '#1e945b', 'rgb(30, 148, 91)'],
  ['presetsPage', '选课预设', '#bf437a', 'rgb(191, 67, 122)'],
  ['timetablePage', '我的课表', '#4f56c8', 'rgb(79, 86, 200)'],
];

test('页面左上角标题：同步侧栏彩色图标、无底部轮廓线、各页配色区分且切页/双页/窄屏正常', { timeout: 90_000 }, async t => {
  const exe = findEdgeExecutable();
  if (!exe) { t.skip('未找到本机 Edge，跳过浏览器用例'); return; }

  let service = null;
  let browser = null;
  const errors = [];
  try {
    service = await startServer(0);
    const base = `http://127.0.0.1:${service.port}`;
    service.agent.start = async () => { throw new Error('离线测试禁止启动学校浏览器'); };
    browser = await chromium.launch({
      executablePath: exe,
      headless: true,
      chromiumSandbox: true,
      args: ['--no-proxy-server'],
    });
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

    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.jnuWorkbench && window.jnuWorkbench.state));

    for (const [pageId, label, hex, rgb] of EXPECTED) {
      await page.evaluate(id => window.jnuWorkbench.workspace.openPage(id), pageId);
      const info = await page.evaluate(id => {
        const title = document.getElementById('pane1Title');
        const iconWrap = title.querySelector('.pane-title-icon');
        const svg = iconWrap && iconWrap.querySelector('svg');
        const textSpan = title.querySelector('.pane-title-text');
        const navIcon = document.querySelector(`#workspaceNav button[aria-controls="${id}"] .nav-icon`);
        const cs = getComputedStyle(title);
        return {
          text: title.textContent,
          textSpan: textSpan?.textContent,
          dataPageId: title.getAttribute('data-page-id'),
          hasSvg: Boolean(svg),
          iconHidden: iconWrap?.hidden,
          iconAriaHidden: iconWrap?.getAttribute('aria-hidden'),
          svgColor: svg ? getComputedStyle(svg).color : '',
          navColor: navIcon ? getComputedStyle(navIcon).color : '',
          tileBg: iconWrap ? getComputedStyle(iconWrap).backgroundColor : '',
          radius: iconWrap ? getComputedStyle(iconWrap).borderRadius : '',
          titleShadow: cs.boxShadow,
          titleBg: cs.backgroundColor,
          fontWeight: Number(cs.fontWeight),
        };
      }, pageId);

      assert.equal(info.text, label, `${pageId} 标题 textContent 保持纯文字（图标不影响可访问文本断言）`);
      assert.equal(info.textSpan, label);
      assert.equal(info.dataPageId, pageId);
      assert.equal(info.hasSvg, true, `${pageId} 标题前显示与侧栏一致的 SVG 图标`);
      assert.equal(info.iconHidden, false);
      assert.equal(info.iconAriaHidden, 'true', '装饰图标对读屏隐藏，避免重复朗读');
      assert.equal(info.svgColor, rgb, `${pageId} 标题图标已上色`);
      assert.equal(info.navColor, rgb, `${pageId} 侧栏图标同步上色且与标题同色`);
      assert.notEqual(info.tileBg, 'rgba(0, 0, 0, 0)', `${pageId} 标题图标带浅色圆角色块底`);
      assert.equal(info.radius, '7px');
      assert.equal(info.titleShadow, 'none', `${pageId} 标题已去除底部深色轮廓线/box-shadow`);
      assert.equal(info.titleBg, 'rgba(0, 0, 0, 0)');
      assert.ok(info.fontWeight >= 700);
    }

    // 设置页也带 SVG 齿轮图标（纯 SVG 不污染标题文本）
    await page.evaluate(() => window.jnuWorkbench.workspace.openPage('settingsPage'));
    const settingsTitle = await page.evaluate(() => ({
      text: document.getElementById('pane1Title').textContent,
      hasSvg: Boolean(document.querySelector('#pane1Title .pane-title-icon svg')),
      shadow: getComputedStyle(document.getElementById('pane1Title')).boxShadow,
    }));
    assert.deepEqual(settingsTitle, { text: '设置', hasSvg: true, shadow: 'none' });

    // 双页：两个标题各自显示对应页面的图标和颜色，且互不相同
    await page.evaluate(() => window.jnuWorkbench.workspace.openPair('grabTasksPage', 'snipTasksPage'));
    const split = await page.evaluate(() => {
      const t1 = document.getElementById('pane1Title'), t2 = document.getElementById('pane2Title');
      return {
        t1Text: t1.textContent, t2Text: t2.textContent,
        t1Color: getComputedStyle(t1.querySelector('.pane-title-icon svg')).color,
        t2Color: getComputedStyle(t2.querySelector('.pane-title-icon svg')).color,
        t1Shadow: getComputedStyle(t1).boxShadow, t2Shadow: getComputedStyle(t2).boxShadow,
      };
    });
    assert.equal(split.t1Text, '抢课');
    assert.equal(split.t2Text, '蹲课');
    assert.equal(split.t1Color, 'rgb(224, 75, 55)');
    assert.equal(split.t2Color, 'rgb(30, 148, 91)');
    assert.equal(split.t1Shadow, 'none');
    assert.equal(split.t2Shadow, 'none');

    const headNormal = await page.evaluate(() => document.getElementById('pane1').querySelector('.pane-head').getBoundingClientRect().height);
    assert.ok(headNormal <= 37, `常规窗口页头高度不增加纵向预算（原 36px，实测 ${headNormal}）`);
    await page.setViewportSize({ width: 980, height: 600 });
    await page.waitForTimeout(40);
    const headLow = await page.evaluate(() => document.getElementById('pane1').querySelector('.pane-head').getBoundingClientRect().height);
    assert.ok(headLow <= 33, `低窗口（高 600）页头保持原 32px 紧凑高度，实测 ${headLow}`);

    // 侧栏收起与多尺寸下不溢出、不丢图标；0 重复 id
    await page.evaluate(() => window.jnuWorkbench.workspace.openPage('grabTasksPage'));
    for (const vp of [{ width: 980, height: 680 }, { width: 1280, height: 860 }, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(50);
      const ok = await page.evaluate(() => {
        const t = document.getElementById('pane1Title');
        const r = t.getBoundingClientRect();
        return {
          visible: r.width > 0 && r.height > 0,
          iconVisible: t.querySelector('.pane-title-icon svg')?.getBoundingClientRect().width > 0,
          noDocOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
          uniqueId: document.querySelectorAll('#pane1Title').length === 1,
        };
      });
      assert.deepEqual(ok, { visible: true, iconVisible: true, noDocOverflow: true, uniqueId: true }, `视口 ${vp.width}×${vp.height} 正常`);
    }

    await page.click('#toggleSidebarButton');
    await page.waitForTimeout(60);
    assert.equal(await page.evaluate(() => {
      const svg = document.querySelector('#pane1Title .pane-title-icon svg');
      return Boolean(svg && svg.getBoundingClientRect().width > 0);
    }), true, '收起侧栏后标题图标仍正常显示');

    assert.deepEqual(errors, [], '零 pageerror / 零 CSP 错误');
    await context.close();
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (service) await service.shutdown().catch(() => {});
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
