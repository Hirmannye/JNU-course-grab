'use strict';

// 教务课表入口：实站裸深链（.../wdkb/*default/index.do#/xskcb）会 403，正式路径是
// 「教务首页 → 我的课表」菜单（学校生成参数，可能新开标签）。全部用虚构参数与虚构课程。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { readSchoolTimetable, toTermCode, timetableEntry } = require('../src/school-timetable');

const ACCOUNT = '009001';
const SUMMER = '2026-2027-3';
const FICTIONAL_PARAM = '?t_s=1000000000001&EMAP_LANG=zh&THEME=cherry';

function findEdge() {
  return [process.env.PLAYWRIGHT_EDGE_PATH, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].filter(Boolean).find(p => fs.existsSync(p)) || null;
}

function timetableHtml(label) {
  const termLabel = label || '2026-2027学年 第3学期';
  return `<!doctype html><html><body>
<div class="kb-header"><span class="term-name">${termLabel}</span><button id="c">更改</button></div>
<div class="timetable"><div class="course-item"><div>数据库原理</div>
<div>课程号：030009 班号：02 学分：3</div>
<div>6-16周 星期二 第1节-第2节 番禺D105 教师：虚构教师</div></div></div>
<script>window.CURRENT_PYFACX_USERID = ${JSON.stringify(ACCOUNT)};</script>
</body></html>`;
}

// menu: 'same' 原标签跳转 | 'popup' 立即新开标签 | 'popup-delayed' 延迟新开 | 'none' 无该菜单
async function setup(browser, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const navUrls = [];
  const external = [];
  const menu = opts.menu || 'same';
  const href = '/jwapp/sys/wdkb/*default/index.do' + FICTIONAL_PARAM + '#/xskcb';
  let portal;
  if (menu === 'popup') portal = `<nav><a target="_blank" rel="noopener" href="${href}">我的课表</a></nav>`;
  else if (menu === 'popup-delayed') portal = `<nav><button type="button" id="m">我的课表</button></nav><script>document.getElementById('m').addEventListener('click',()=>setTimeout(()=>window.open(${JSON.stringify(href)},'_blank'),600));</script>`;
  else if (menu === 'same') portal = `<nav><a href="${href}">我的课表</a></nav>`;
  else portal = '<div>教务首页</div>';
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname !== 'jw.jnu.edu.cn') { external.push(request.url()); return route.abort(); }
    if (request.isNavigationRequest()) navUrls.push(request.url());
    if (!request.isNavigationRequest()) return route.fulfill({ status: 204, body: '' });
    if (url.pathname.startsWith('/jwapp/sys/wdkb/')) {
      if (opts.bare403 && !url.searchParams.has('t_s')) {
        return route.fulfill({ status: 403, contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html><body><h1>403 无权访问</h1><p>访问被拒绝</p></body></html>' });
      }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: timetableHtml(opts.termLabel) });
    }
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>${portal}</body></html>` });
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html><body></body></html>' });
  });
  return { context, navUrls, external };
}

const fast = { timeoutMs: 8000, menuTimeoutMs: 2000, menuNavTimeoutMs: 5000 };

async function withBrowser(t) {
  const executablePath = findEdge();
  if (!executablePath) { t.skip('未找到本机 Edge'); return null; }
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  return browser;
}

test('门户优先：先开教务首页点我的课表，不先试裸深链，读到 2026-2027-3', async t => {
  const browser = await withBrowser(t);
  if (!browser) return;
  const { context, navUrls, external } = await setup(browser, { menu: 'same', bare403: true });
  t.after(() => context.close());
  const res = await readSchoolTimetable(context, ACCOUNT, SUMMER, fast);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.term, SUMMER);
  assert.equal(res.courses.length, 1);
  assert.equal(res.courses[0].courseName, '数据库原理');
  assert.ok(navUrls.some(u => new URL(u).pathname === '/'), '先进入教务首页');
  const wdkb = navUrls.filter(u => new URL(u).pathname.startsWith('/jwapp/sys/wdkb/'));
  assert.equal(wdkb.some(u => !new URL(u).searchParams.has('t_s')), false, '门户可用时不得先试无参数裸深链');
  assert.deepEqual(external, []);
  const serialized = JSON.stringify(res);
  assert.equal(serialized.includes('t_s='), false, '结果不回传任何参数');
  assert.equal(serialized.includes('http'), false, '结果不含地址');
});

test('门户立即新开标签时复用该标签读取', async t => {
  const browser = await withBrowser(t);
  if (!browser) return;
  const { context } = await setup(browser, { menu: 'popup', bare403: true });
  t.after(() => context.close());
  const res = await readSchoolTimetable(context, ACCOUNT, SUMMER, fast);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(context.pages().filter(p => !p.isClosed() && new URL(p.url()).pathname.startsWith('/jwapp/sys/wdkb/')).length, 1);
});

test('门户延迟 600ms 才弹新标签时也能接管（不空等到超时）', async t => {
  const browser = await withBrowser(t);
  if (!browser) return;
  const { context } = await setup(browser, { menu: 'popup-delayed', bare403: true });
  t.after(() => context.close());
  const started = Date.now();
  const res = await readSchoolTimetable(context, ACCOUNT, SUMMER, fast);
  const elapsed = Date.now() - started;
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(elapsed < 8000, '延迟弹窗不应拖到超时：' + elapsed + 'ms');
});

test('门户无菜单且裸深链 403：TIMETABLE_FORBIDDEN，不带课程与地址', async t => {
  const browser = await withBrowser(t);
  if (!browser) return;
  const { context } = await setup(browser, { menu: 'none', bare403: true });
  t.after(() => context.close());
  const res = await readSchoolTimetable(context, ACCOUNT, SUMMER, { ...fast, menuTimeoutMs: 800, menuNavTimeoutMs: 1500 });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'TIMETABLE_FORBIDDEN');
  assert.equal(res.stage, 'entry', '入口阶段可机读');
  assert.equal(res.fallback, 'timetable-archive', '提示界面可降级到历史存档');
  assert.match(res.error, /403/);
  assert.match(res.error, /菜单/);
  assert.equal('courses' in res, false);
  assert.equal(/https?:|t_s=|gid_=/.test(res.error), false);
});

test('门户无菜单但裸深链可用时兜底，且不构造参数', async t => {
  const browser = await withBrowser(t);
  if (!browser) return;
  const { context } = await setup(browser, { menu: 'none', bare403: false });
  t.after(() => context.close());
  const res = await readSchoolTimetable(context, ACCOUNT, SUMMER, { ...fast, menuTimeoutMs: 800, menuNavTimeoutMs: 1500 });
  assert.equal(res.ok, true, JSON.stringify(res));
});

test('已有课表标签原地刷新：不回退裸链、不丢学校参数', async t => {
  const browser = await withBrowser(t);
  if (!browser) return;
  const { context, navUrls } = await setup(browser, { menu: 'same', bare403: true });
  t.after(() => context.close());
  const pre = await context.newPage();
  await pre.goto('https://jw.jnu.edu.cn/jwapp/sys/wdkb/*default/index.do' + FICTIONAL_PARAM + '#/xskcb', { waitUntil: 'commit' });
  const before = navUrls.length;
  const res = await readSchoolTimetable(context, ACCOUNT, SUMMER, fast);
  assert.equal(res.ok, true, JSON.stringify(res));
  const after = navUrls.slice(before).filter(u => new URL(u).pathname.startsWith('/jwapp/sys/wdkb/'));
  assert.equal(after.some(u => !new URL(u).searchParams.has('t_s')), false, '不得回退无参数裸链');
  assert.ok(context.pages().some(p => !p.isClosed() && new URL(p.url()).searchParams.has('t_s')), '学校参数原样保留');
});

test('中文暑期/暑假标签统一映射为第三学期', async () => {
  assert.equal(toTermCode('2025-2026学年 暑期'), '2025-2026-3');
  assert.equal(toTermCode('2025-2026学年 暑假'), '2025-2026-3');
  assert.equal(toTermCode('2026 暑期'), '2026-2027-3');
  assert.equal(toTermCode('2026年 暑假'), '2026-2027-3');
  assert.equal(toTermCode('2025-2026学年 第3学期'), '2025-2026-3');
  assert.equal(toTermCode('2026-2027-3'), '2026-2027-3');
  assert.equal(toTermCode('随便写的'), '');
});

test('页头显示双年份暑期标签时按 2026-2027-3 读取', async t => {
  const browser = await withBrowser(t);
  if (!browser) return;
  const { context } = await setup(browser, { menu: 'same', bare403: true, termLabel: '2026-2027学年 暑期' });
  t.after(() => context.close());
  const res = await readSchoolTimetable(context, ACCOUNT, SUMMER, fast);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.term, SUMMER);
});

test('页头只有单年份暑期标签（2026 暑期）也按 2026-2027-3 读取', async t => {
  const browser = await withBrowser(t);
  if (!browser) return;
  const { context } = await setup(browser, { menu: 'same', bare403: true, termLabel: '2026 暑期' });
  t.after(() => context.close());
  const res = await readSchoolTimetable(context, ACCOUNT, SUMMER, fast);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.term, SUMMER);
});
