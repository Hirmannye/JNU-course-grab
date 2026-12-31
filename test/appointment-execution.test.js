const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright-core');

test('真实时钟预约唤醒已登入的抢课循环，按绑定范围和任务时间提交并核验', { timeout: 30000 }, async t => {
  const executablePath = [process.env.PLAYWRIGHT_EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].find(file => file && fs.existsSync(file));
  if (!executablePath) return t.skip('未找到本机 Edge');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-appointment-'));
  process.env.JNU_RUNTIME_DIR = dir;
  const trace = require('../src/grab-trace');
  trace.__setNowForTests(() => trace.TRACE_DAY_START_MS + 36_000_000);
  t.after(() => trace.__resetForTests());
  const { startServer } = require('../src/server');
  const { agent, store, port, shutdown } = await startServer(0);
  const origin = 'http://127.0.0.1:' + port;
  let browser;
  t.after(async () => {
    await shutdown();
    await browser?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  async function api(endpoint, body, method = 'POST') {
    const res = await fetch(origin + '/api/' + endpoint, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, 200, data.error);
    return data;
  }
  const { profile } = await api('profiles', { displayName: '预约联验', accountId: '009912' });
  const { profileId } = profile;
  await api('settings', { dryRun: false, realSubmissionConfirmed: true, snipMinSeconds: 20, snipMaxSeconds: 30 }, 'PATCH');
  browser = await chromium.launch({ executablePath, headless: true, args: ['--no-proxy-server'] });
  const page = await browser.newPage();
  const submits = [];
  const endpoints = [];
  const submitted = '  受理成功\r\n班号  00123456\t' + '回执说明'.repeat(130) + '【末尾】 ';
  const finished = '处理完成\n流水号  9912345678';
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<main>模拟选课系统</main>' });
    if (!url.pathname.includes('/elective/')) return route.abort();
    const name = path.basename(url.pathname);
    endpoints.push(name);
    if (name === 'volunteer.do') {
      const form = new URLSearchParams(request.postData());
      submits.push({ id: JSON.parse(form.get('addParam')).data.teachingClassId, at: Date.now() });
    }
    const dataList = submits.map(({ id }) => ({ teachingClassID: id, batchCode: 'B1' }));
    const reply = name === 'volunteer.do' ? { msg: submitted } : { message: finished };
    return route.fulfill({ json: { code: '1', ...reply, dataList, totalCount: dataList.length } });
  });
  await page.goto(origin);
  await page.evaluate(() => {
    sessionStorage.setItem('studentInfo', JSON.stringify({ code: '009912', campus: 'X' }));
    sessionStorage.setItem('token', crypto.randomUUID());
  });
  agent.ensureBrowser = async () => { agent.page = page; };
  agent.isSelectionApp = async () => true;
  agent.notify = agent.beep = () => {};
  await api('login', {});
  const started = [];
  const start = agent.start.bind(agent);
  agent.start = options => {
    started.push(Date.now());
    return start(options);
  };
  const target = Date.now() + 1200;
  const scheduledAt = new Date(target).toISOString();
  const grab = { mode: 'grab', startAt: scheduledAt, batchCode: 'B1', submitType: 'XGXK', confirmed: true };
  const { courses } = await api('courses/batch-add', { profileId, tasks: [
    { ...grab, courseNumber: 'A', teachingClassId: 'A1' },
    { ...grab, courseNumber: 'B', teachingClassId: 'B1', startAt: new Date(target + 1000).toISOString() },
    { ...grab, courseNumber: 'C', teachingClassId: 'C1' },
    { mode: 'snip', courseNumber: 'D', teachingClassId: 'D1' },
  ] });
  const taskIds = courses.slice(0, 2).map(c => c.id);
  await api('appointment', { profileId, confirm: true, scheduledAt, taskIds });
  assert.equal(agent.running, false);
  while (Date.now() < target + 6000 && (store.state.completed.length < 2 || agent.running)) await delay(20);
  assert.equal(store.state.appointment.status, 'fired');
  assert.equal(started.length, 1);
  assert.ok(started[0] >= target);
  assert.deepEqual(submits.map(s => s.id), ['A1', 'B1']);
  assert.ok(submits[0].at >= target && submits[1].at >= target + 1000);
  assert.deepEqual(endpoints, Array(2).fill(['volunteer.do', 'studentstatus.do', 'publicCourseResult.do']).flat());
  const records = fs.readFileSync(path.join(dir, trace.RECEIPT_FILE_NAME), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(records.map(r => r.msg), [submitted, finished, submitted, finished]);
  assert.doesNotMatch(JSON.stringify(store.state), /【末尾】/);
  assert.equal(new Set(records.map(r => r.task)).size, 2);
  assert.deepEqual(store.state.completed.map(c => c.id), taskIds.reverse());
  assert.equal(agent.running, false);
  t.diagnostic('预约启动 +' + (started[0] - target) + ' ms，首单 +' + (submits[0].at - target) + ' ms，第二单相对自己的开抢时间 +' + (submits[1].at - target - 1000) + ' ms');
});
