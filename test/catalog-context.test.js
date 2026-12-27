const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { CourseAgent } = require('../src/course-agent');

function makeAgent({ frames, closed = false } = {}) {
  const calls = [];
  const page = {
    isClosed: () => closed,
    evaluate: async (fn, arg) => { calls.push({ where: 'main', arg }); return { ok: true, context: { serverTime: '2026-12-29 10:00:00' } }; },
  };
  if (frames) {
    page.frames = () => frames.map((f) => ({
      url: () => f.url,
      evaluate: async (fn, arg) => { calls.push({ where: f.url, arg }); return f.result !== undefined ? f.result : { ok: true, context: { serverTime: '2026-12-29 10:00:00' } }; },
      isDetached: () => false,
    }));
  }
  const store = { state: { settings: {}, courses: [], completed: [] }, profile: { accountId: 'A' }, save() {}, snapshot: () => ({}) };
  const agent = new CourseAgent({ store, profileDir: '', emit: () => {} });
  agent.sleep = async () => {};
  agent.page = page;
  agent.running = true;
  agent.now = () => Date.parse('2026-12-29 09:59:00');
  return { agent, calls };
}

test('目录读取只落在本科选课 frame，第三方 frame 不读', async () => {
  const { agent, calls } = makeAgent({ frames: [
    { url: 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/index.html', result: { ok: true, context: { serverTime: '2026-12-29 10:00:00', currentBatchCode: 'B1' } } },
    { url: 'https://jwxk.jnu.edu.cn/other/page.html', result: { ok: true, context: { currentBatchCode: 'WRONG' } } },
    { url: 'https://third-party.example.com/ad.html', result: { ok: true, context: { currentBatchCode: 'ADS' } } },
  ] });
  const res = await agent.readCatalogContext();
  assert.equal(res.ok, true);
  assert.equal(res.context.currentBatchCode, 'B1');
  assert.deepEqual(calls.map((c) => c.where), ['https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/index.html']);
  assert.equal(calls[0].arg.pathPrefix, '/xsxkapp/sys/xsxkapp', '本科固定路径，不再有研究生前缀');
});

test('没有本科选课 frame 时明确报未找到，且不碰其它 frame', async () => {
  const { agent, calls } = makeAgent({ frames: [
    { url: 'https://jwxk.jnu.edu.cn/login.html' },
    { url: 'https://jwxk.jnu.edu.cn.example.org/xsxkapp/sys/xsxkapp/index.html' },
  ] });
  const res = await agent.readCatalogContext();
  assert.equal(res.ok, false);
  assert.equal(res.code, 'NO_CATALOG_FRAME');
  assert.match(res.error, /本科选课页面/);
  assert.equal(calls.length, 0, '不得访问任何非目录 frame');
});

test('任务已停与页面关闭可以区分，并保留可读原因', async () => {
  const { agent } = makeAgent({ frames: [] });
  agent.running = false;
  const stopped = await agent.readCatalogContext();
  assert.equal(stopped.stage, 'task');
  assert.match(stopped.error, /任务已停止/);
  const { agent: a2 } = makeAgent({ frames: [], closed: true });
  const closed = await a2.readCatalogContext();
  assert.equal(closed.stage, 'page');
  assert.match(closed.error, /页面已关闭/);
  const readClosed = await a2.readCatalog();
  assert.equal(readClosed.stage, 'page');
});

test('嵌入式选课页读取与轮次选择只作用于明确匹配的可用单选项', async t => {
  const executablePath = [process.env.PLAYWRIGHT_EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => p && fs.existsSync(p));
  if (!executablePath) return t.skip('未找到本机 Edge');
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const base = 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/';
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body:
    route.request().url() === base + 'index.html' ? '<iframe src="./app.html"></iframe>' : '<div id="cvSchoolCourse"></div>' }));
  await page.goto(base + 'index.html');
  const frame = page.frames()[1];
  const { agent } = makeAgent();
  agent.page = page;
  await frame.evaluate(() => {
    sessionStorage.setItem('studentInfo', JSON.stringify({ code: 'A', campus: '2' }));
    sessionStorage.setItem('token', 'mock');
    window.fetch = async url => Response.json(url.includes('/student/')
      ? { code: '1', data: { electiveBatchList: [{ code: 'B1' }, { code: 'B2' }] } }
      : { code: '0', msg: '请先连接' });
  });
  async function show(second, title = '理论课选课轮次') {
    await frame.evaluate(({ second, title }) => {
      window.confirmed = 0;
      document.body.innerHTML = '<div id="cvSchoolCourse"></div><section role="dialog">' + title +
        '<table><tr><td><input type="radio" name="round" checked></td><td>通选课</td></tr>' +
        '<tr><td>' + second + '</td><td>专业课</td></tr></table><button>确定</button></section>';
      document.querySelector('button').onclick = () => {
        window.confirmed = document.querySelectorAll('input')[1].checked ? 2 : 1;
        document.querySelector('section').remove();
      };
    }, { second, title });
  }
  const confirmed = () => frame.evaluate(() => window.confirmed);
  const radio = '<input type="radio" name="round">';
  const args = { batchCode: 'B2', batchName: '专业课', teachingClassType: 'TJKC' };
  await show(radio);
  assert.equal((await agent.readCatalogContext()).context.batches.length, 2);
  assert.equal(await confirmed(), 0);
  const failed = await agent.readCatalog(args);
  assert.equal(failed.stage, 'query');
  assert.match(failed.error, /请先连接/);
  assert.equal(await confirmed(), 2);
  await show(radio, '请选择');
  assert.equal((await agent.readCatalog(args)).stage, 'query');
  assert.equal(await confirmed(), 0);
  for (const attrs of ['disabled', 'onclick="return false"', 'value="B20"']) {
    await show('<input type="radio" name="round" ' + attrs + '>');
    assert.equal((await agent.readCatalog(args)).stage, 'round');
    assert.equal(await confirmed(), 0);
  }
  await show(radio);
  await frame.evaluate(() => { document.querySelector('td:nth-child(2)').textContent = '专业课'; });
  assert.equal((await agent.readCatalog(args)).stage, 'round');
  assert.equal(await confirmed(), 0);
  await show(radio);
  await frame.evaluate(() => {
    const dialog = document.querySelector('section');
    dialog.removeAttribute('role');
    dialog.id = 'cvDialog';
    const confirm = document.createElement('span');
    confirm.className = 'cv-sure';
    confirm.textContent = '确定';
    confirm.onclick = dialog.querySelector('button').onclick;
    dialog.querySelector('button').replaceWith(confirm);
  });
  await agent.readCatalog({ batchCode: 'B1', batchName: '通选课' });
  assert.equal(await confirmed(), 1);
});
