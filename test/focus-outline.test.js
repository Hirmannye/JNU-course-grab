const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-focus-ring-test-'));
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

async function measureFocusClearance(page, selector) {
  return page.evaluate(sel => {
    const el = document.querySelector(sel);
    if (el.disabled) el.disabled = false;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    el.focus();
    const cs = getComputedStyle(el);
    const spread = (parseFloat(cs.outlineWidth) || 0) + (parseFloat(cs.outlineOffset) || 0);
    const r = el.getBoundingClientRect();
    const ring = { top: r.top - spread, bottom: r.bottom + spread, left: r.left - spread, right: r.right + spread };
    const violations = [];
    for (let p = el.parentElement; p; p = p.parentElement) {
      const pcs = getComputedStyle(p);
      const clipsX = /(auto|scroll|hidden|clip)/.test(`${pcs.overflowX} ${pcs.overflowY} ${pcs.overflow}`);
      const clipsY = /(auto|scroll|hidden|clip)/.test(`${pcs.overflowY} ${pcs.overflow}`);
      if (!clipsX && !clipsY) continue;
      const pr = p.getBoundingClientRect();
      const clip = { top: pr.top + p.clientTop, bottom: pr.bottom - p.clientBottom, left: pr.left + p.clientLeft, right: pr.right - p.clientRight };
      if (ring.top < clip.top - 0.5 || ring.left < clip.left - 0.5 || ring.right > clip.right + 0.5 || ring.bottom > clip.bottom + 0.5) {
        violations.push(`${p.tagName}#${p.id || ''}.${String(p.className || '')} 裁剪了焦点圈边缘`);
      }
    }
    return { outlineStyle: cs.outlineStyle, violations };
  }, selector);
}

test('目录与筛选滚动容器边缘控件的焦点蓝圈四边完整不被裁剪（1280×860、980×680、批次上方/左侧）', { timeout: 90_000 }, async t => {
  const exe = findEdgeExecutable();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，跳过浏览器检查'); return; }
  let service = null;
  let browser = null;
  try {
    service = await startServer(0);
    const base = `http://127.0.0.1:${service.port}`;
    browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
    for (const viewport of [{ width: 1280, height: 860 }, { width: 980, height: 680 }]) {
      const page = await browser.newPage({ viewport });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state);
      await page.click('#openCatalogsButton');
      await page.waitForSelector('#catKeywordInput');
      for (const pos of ['top', 'left']) {
        await page.evaluate(p => window.jnuWorkbench._applyCatalogPosition(p, false), pos);
        for (const sel of ['#catKeywordInput', '#catAcademicGroup', '#catCustomPageSize']) {
          const res = await measureFocusClearance(page, sel);
          assert.equal(res.outlineStyle, 'solid', `${sel} 应显示实线焦点框`);
          assert.deepEqual(res.violations, [], `${viewport.width}×${viewport.height} ${pos} 位置 ${sel}: ${res.violations.join('; ')}`);
        }
      }
      await page.close();
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (service) await service.shutdown().catch(() => {});
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
