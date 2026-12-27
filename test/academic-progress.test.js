'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

test('学业完成查询核对本人、复用标签、按学期读取汇总与一级分类', async t => {
  const executablePath = [process.env.PLAYWRIGHT_EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => p && fs.existsSync(p));
  if (!executablePath) return t.skip('未找到本机 Edge');
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-progress-'));
  process.env.JNU_RUNTIME_DIR = runtime;
  const { startServer } = require('../src/server');
  const service = await startServer(0);
  const { agent } = service;
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(async () => {
    await service.shutdown();
    await browser.close();
    fs.rmSync(runtime, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + service.port;
  const post = (route, body) => fetch(base + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const profile = await post('/api/profiles', { displayName: '虚构档案', accountId: '009955' });
  const { activeProfileId: profileId } = await profile.json();
  const query = () => post('/api/academic-progress', { profileId });
  assert.equal((await query()).status, 409);
  const context = await browser.newContext();
  const calls = [];
  let plans = [{ PYFADM: 'P1', BYNJDM: '2030' }];
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname === 'jwxk.jnu.edu.cn') return route.fulfill({ contentType: 'text/html', body: '<div id="cvSchoolCourse"></div>' });
    if (url.hostname !== 'jw.jnu.edu.cn') return route.abort();
    if (url.searchParams.has('details')) return route.fulfill({ contentType: 'text/html', body:
      `<script>
        window.CURRENT_PYFACX_USERID = '009955';
        window.WIS_EMAP_SERV = { getAbsPath: path => path };
        window.CURRENT_XYWCCX_DQXNXQ = 'now';
        window.CURRENT_XYWCCX_XKXNXQ = 'next';
        window.CURRENT_PYFACX_PYFADM = 'P1';
      </script>` });
    if (request.method() === 'GET') return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
      `<button hidden>查看详情</button><a href="javascript:void(0)" id="details">查看详情</a>
      <button onclick="window.recalculated=true">重新计算</button>
      <script>
        history.replaceState({}, '', '?temporary=fictional#/xywccx');
        window.CURRENT_PYFACX_USERID = '009955';
        document.getElementById('details').onclick = function () {
          this.remove();
          setTimeout(() => {
            window.WIS_EMAP_SERV = { getAbsPath: path => path };
            window.CURRENT_XYWCCX_DQXNXQ = 'now';
            window.CURRENT_XYWCCX_XKXNXQ = 'next';
          }, 60);
        };
      </script>` });
    const action = path.basename(url.pathname, '.do');
    const params = Object.fromEntries(new URLSearchParams(request.postData()));
    calls.push([action, params.XNXQDM, params.KZH]);
    const data = {
      cxxsscfa: plans,
      cxscfa: [{ WCXF: '81.5', YQXF: '160', XM: '虚构姓名', CZSJ: '2026-12-20 12:00:00' }],
      cxscfakz: [
        { KZH: '01', FKZH: -1, KZM: '基础', YQXF: 50, WCXF: 0, XKXF: 88 },
        { KZH: '02', FKZH: '01', KZM: '子类', WCXF: 15 },
      ],
      cxfakzyxxfgj: [{ XKXF: params.KZH ? '' : '12' }],
    };
    return route.fulfill({ json: { datas: { [action]: { rows: data[action] } } } });
  });
  const school = await context.newPage();
  await school.goto('https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/index.html');
  agent.running = true;
  agent.context = context;
  agent.page = school;
  assert.equal((await query()).status, 409);
  assert.equal(context.pages().length, 1);
  await school.evaluate(() => sessionStorage.setItem('studentInfo', JSON.stringify({ code: '009955' })));
  const result = await (await query()).json();
  assert.deepEqual(result, { ok: true, progress: {
    requiredCredits: 160, earnedCredits: 81.5, currentCredits: 12, calculatedAt: '2026-12-20 12:00:00',
    categories: [{ name: '基础', requiredCredits: 50, earnedCredits: 0, currentCredits: null }],
  } });
  assert.deepEqual(calls.slice(2), [['cxscfakz', 'next', undefined], ['cxfakzyxxfgj', 'now', undefined], ['cxfakzyxxfgj', 'now', '01']]);
  await agent.keepOnlyPage(school);
  assert.equal(context.pages().length, 2);
  const academic = context.pages()[1];
  assert.equal(await academic.evaluate(() => !!window.recalculated), false);
  await academic.route('**/cxfakzyxxfgj.do', route => {
    if (new URLSearchParams(route.request().postData()).has('KZH')) return route.abort();
    return route.fallback();
  });
  assert.deepEqual(await (await query()).json(), result);
  // 入口先有学期信息，稍后才挂载蓝色链接。点击后旧卡片在详情加载时仍然可见。
  calls.length = 0;
  await academic.evaluate(() => {
    setTimeout(() => {
      const link = document.createElement('a');
      link.textContent = '查看详情';
      link.href = 'javascript:void(0)';
      link.onclick = () => {
        setTimeout(() => {
          window.CURRENT_PYFACX_PYFADM = 'P1';
          link.remove();
        }, 1400);
      };
      document.body.append(link);
    }, 250);
  });
  assert.deepEqual(await (await query()).json(), result);
  assert.equal(calls[0][0], 'cxscfa', '必须等详情页选定方案后再查询');
  assert.equal(await academic.evaluate(() => !!window.recalculated), false);
  await academic.route('**/cxscfa.do', route => route.fulfill({
    json: { datas: { cxscfa: { rows: [{ CZSJ: '2026-12-20 12:00:00' }] } } },
  }), { times: 1 });
  assert.match((await (await query()).json()).error, /学分汇总/);
  await academic.evaluate(() => {
    delete window.CURRENT_PYFACX_PYFADM;
    const button = document.createElement('button');
    button.textContent = '查看详情';
    button.onclick = () => setTimeout(() => window.open('?details=1'), 1400);
    document.body.append(button);
  });
  calls.length = 0;
  assert.deepEqual(await (await query()).json(), result);
  assert.equal(calls[0][0], 'cxscfa', '新标签页打开前不能从原卡片读取');
  assert.equal(context.pages().length, 3);
  await context.pages()[2].close();
  await academic.evaluate(() => document.querySelector('button:last-child').remove());
  plans.push({ PYFADM: 'P2' });
  assert.match((await (await query()).json()).error, /多个培养方案/);
  calls.length = 0;
  await academic.evaluate(() => {
    document.body.innerHTML = '<button>查看详情</button><button>查看详情</button>';
    document.body.onclick = () => { window.clicked = true; };
  });
  assert.match((await (await query()).json()).error, /手动/);
  await academic.evaluate(() => {
    document.querySelector('button').remove();
    window.CURRENT_PYFACX_USERID = '009956';
  });
  assert.equal((await query()).status, 409);
  assert.equal(await academic.evaluate(() => !!window.clicked), false);
  assert.equal(calls.length, 0);
  assert.equal(context.pages().length, 2);
  assert.equal(school.isClosed(), false);
  assert.equal((await post('/api/academic-progress', { profileId: 'other' })).status, 409);
});
