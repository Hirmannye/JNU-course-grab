'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-cat-batch-width-'));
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

async function httpJson(base, pathname, method = 'GET', body) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: { 'Content-Type': 'application/json', Connection: 'close' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch (_) { json = { raw: text }; }
  return { status: res.status, body: json };
}

const LONG_NAME = '虚构校区第一阶段（专业课选课轮次）正选第二时段补选说明';
const BATCHES_LONG = [
  { code: 'B-SHORT', name: '虚构短批次', typeCode: '01', campus: '2', campusName: '番禺（虚构）', beginTime: '2026-12-27T08:00:00+08:00', isMajor: '1' },
  { code: 'B-LONG', name: LONG_NAME, typeCode: '02', campus: '2', campusName: '番禺（虚构）', beginTime: '2026-12-28T10:00:00+08:00', isMajor: '1' },
];

function installMockContext(service, state) {
  const agent = service.agent;
  agent.readCatalogContext = async () => {
    const list = state.batchList || BATCHES_LONG;
    return { ok: true, context: { batches: list, campus: '2', campusName: '番禺（虚构）', currentBatchCode: list[0] ? list[0].code : '', hintType: 'XGXK', serverTime: '2026-12-28T10:00:00+08:00' } };
  };
}

const measureBatchSelect = page => page.evaluate(() => {
  const select = document.getElementById('liveCatalogBatchSelect');
  const css = getComputedStyle(select);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  ctx.font = [css.fontStyle, css.fontWeight, css.fontSize, css.fontFamily].filter(Boolean).join(' ');
  const texts = Array.from(select.options).map(item => (item.textContent || '').trim()).filter(Boolean);
  const widest = Math.max(...texts.map(text => ctx.measureText(text).width));
  const rect = select.getBoundingClientRect();
  const bar = document.getElementById('liveCatalogBar').getBoundingClientRect();
  return {
    texts,
    widest,
    width: rect.width,
    height: rect.height,
    right: rect.right,
    barWidth: bar.width,
    barRight: bar.right,
    lineHeight: parseFloat(css.lineHeight) || parseFloat(css.fontSize) * 1.2,
    verticalChrome: (parseFloat(css.paddingTop) || 0) + (parseFloat(css.paddingBottom) || 0)
      + (parseFloat(css.borderTopWidth) || 0) + (parseFloat(css.borderBottomWidth) || 0),
  };
});

const singleLine = m => m.height <= m.lineHeight + m.verticalChrome + 3;

test('目录批次下拉宽度：按最长批次名单行显示，窄屏靠换行不折行不溢出', async t => {
  const service = await startServer(0);
  const st = { batchList: BATCHES_LONG };
  installMockContext(service, st);
  let browser = null;
  try {
    browser = await launchEdge(t);
    if (!browser) { await service.shutdown(); return; }
    const base = `http://127.0.0.1:${service.port}`;
    await httpJson(base, '/api/profiles', 'POST', { displayName: '批次宽度测试', accountId: '009902' });
    const page = await browser.newPage({ viewport: { width: 1360, height: 920 } });
    page.setDefaultTimeout(12000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    service.agent.runtime.login = 'ok';
    service.agent.runtime.running = true;
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.activeProfileId);
    await page.click('#openCatalogsButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').options.length >= 2);

    const wide = await measureBatchSelect(page);
    assert.ok(wide.texts.some(text => text.includes('补选说明')), '批次名按学校原文进入选项');
    assert.ok(singleLine(wide), `宽屏批次下拉应为单行，实际高 ${wide.height.toFixed(1)}px（行高 ${wide.lineHeight}）`);
    assert.ok(wide.width >= wide.widest, `下拉宽度 ${wide.width.toFixed(1)} 应容纳最长批次名 ${wide.widest.toFixed(1)}`);
    assert.ok(wide.width <= wide.widest + 70, `下拉宽度 ${wide.width.toFixed(1)} 不应超出最长批次名过多（${wide.widest.toFixed(1)}）`);
    assert.ok(wide.width > 320, '旧 320px 上限已放开，长批次名不再被压成两行');

    await page.selectOption('#liveCatalogBatchSelect', 'B-SHORT');
    const afterShort = await measureBatchSelect(page);
    assert.equal(Math.round(afterShort.width), Math.round(wide.width), '选中短批次名时宽度仍按最长批次名保持稳定');

    st.batchList = [{ code: 'B-ONLY', name: '虚构短批次', typeCode: '02', campus: '2', campusName: '番禺（虚构）', beginTime: '2026-12-29T10:00:00+08:00', isMajor: '1' }];
    await page.click('#refreshCatalogBatchButton');
    await page.waitForFunction(() => {
      const select = document.getElementById('liveCatalogBatchSelect');
      return select.options.length === 1 && select.options[0].value === 'B-ONLY';
    });
    const narrowNames = await measureBatchSelect(page);
    assert.ok(narrowNames.width < wide.width, '批次名变短后下拉宽度同步收窄');
    assert.ok(narrowNames.width >= narrowNames.widest, '收窄后仍容纳当前最长批次名');
    assert.ok(singleLine(narrowNames), '短批次名单行显示');

    st.batchList = BATCHES_LONG;
    await page.click('#refreshCatalogBatchButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').options.length === 2);
    await page.setViewportSize({ width: 980, height: 680 });
    const narrow = await measureBatchSelect(page);
    assert.ok(narrow.right <= narrow.barRight + 1, `窄屏下下拉右边界 ${narrow.right.toFixed(1)} 不得越过工具条 ${narrow.barRight.toFixed(1)}`);
    assert.ok(singleLine(narrow), '窄屏仍单行，不折成两行');
    assert.ok(narrow.width >= narrow.widest, `窄屏宽度 ${narrow.width.toFixed(1)} 仍容纳最长批次名 ${narrow.widest.toFixed(1)}，靠工具条换行而不是截断`);
    assert.deepEqual(pageErrors, [], '无页面脚本错误');

    const overflow = await page.evaluate(() => {
      const page_ = document.getElementById('catalogPage');
      return { scrollW: page_.scrollWidth, clientW: page_.clientWidth };
    });
    assert.ok(overflow.scrollW <= overflow.clientW + 1, '目录页不产生横向溢出');
  } finally {
    if (browser) await browser.close();
    await service.shutdown();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
