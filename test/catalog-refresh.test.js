'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright-core');

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-cat-refresh-'));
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

const BATCHES_FULL = [
  { code: 'B-PRE', name: '虚拟预选第一批', typeCode: '01', campus: '2', campusName: '番禺（虚构）', beginTime: '2026-12-29T10:00:00+08:00', isMajor: '1' },
  { code: 'B-MAIN', name: '虚拟正选第二批', typeCode: '02', campus: '2', campusName: '番禺（虚构）', beginTime: '2026-12-30T10:00:00+08:00', isMajor: '1' },
];

function makeMockCatalog(batchCode, typeCode, tag) {
  return {
    schemaVersion: 1, kind: 'course-catalog',
    fetchedAt: new Date().toISOString(), term: '2026-2027-2', batchCode,
    batchName: `批次${batchCode}`, teachingClassType: typeCode, queryType: typeCode, submitType: typeCode,
    typeName: typeCode, campus: '2', campusName: '番禺（虚构）', source: 'mock-agent',
    complete: true, truncated: false, incompleteReasons: [],
    total: 2,
    rows: [
      { courseNumber: `CR-${tag}-1`, courseName: `批次${batchCode}课程甲`, teachingClassId: `TC-${tag}-1`, testTeachingClassId: '', batchCode, teachingClassType: typeCode, queryType: typeCode, submitType: typeCode, teacherName: '虚构教师甲', credit: 2, teachingPlace: '1-16周 星期一 第1节-第2节 1-101', capacity: 50, capacityKnown: true, people: 1, peopleKnown: true, selected: false, isConflict: false, canSelect: true, isFull: false, testClasses: [] },
      { courseNumber: `CR-${tag}-2`, courseName: `批次${batchCode}课程乙`, teachingClassId: `TC-${tag}-2`, testTeachingClassId: '', batchCode, teachingClassType: typeCode, queryType: typeCode, submitType: typeCode, teacherName: '虚构教师乙', credit: 2, teachingPlace: '1-16周 星期二 第3节-第4节 1-102', capacity: 50, capacityKnown: true, people: 0, peopleKnown: true, selected: false, isConflict: false, canSelect: true, isFull: false, testClasses: [] },
    ],
  };
}

function installMockReaders(service, state) {
  const agent = service.agent;
  agent.readCatalogContext = async () => {
    state.ctxCalls += 1;
    if (state.onContext) return state.onContext(state.ctxCalls);
    const list = state.batchList || BATCHES_FULL;
    return { ok: true, context: { batches: list, campus: '2', campusName: '番禺（虚构）', currentBatchCode: list[0] ? list[0].code : '', hintType: state.hintType || 'XGXK', serverTime: '2026-12-28T10:00:00+08:00' } };
  };
  agent.readCatalog = async (options) => {
    state.readCalls.push({ ...options });
    if (state.readDelayMs) await new Promise(r => setTimeout(r, state.readDelayMs));
    if (state.failRead) return { ok: false, error: state.failRead };
    return { ok: true, catalog: makeMockCatalog(options.batchCode, options.teachingClassType || 'XGXK', state.tag || 'M'), batches: state.readBatches || BATCHES_FULL };
  };
}

async function bootPage(t, service, accountId, name) {
  const browser = await launchEdge(t);
  if (!browser) return null;
  const base = `http://127.0.0.1:${service.port}`;
  await httpJson(base, '/api/profiles', 'POST', { displayName: name, accountId });
  const page = await browser.newPage({ viewport: { width: 1360, height: 920 } });
  page.setDefaultTimeout(12000);
  page.on('dialog', d => d.accept());
  return { browser, page, base };
}

const noticeState = (page) => page.evaluate(() => {
  const n = document.getElementById('liveCatalogNotice');
  return { source: n?.dataset.source || '', kind: n ? (n.classList.contains('is-error') ? 'error' : (n.classList.contains('is-ok') ? 'ok' : 'info')) : '', text: n?.textContent || '', title: n?.title || '' };
});



async function exportedCourses(page) {
  const download = page.waitForEvent('download');
  await page.click('#exportTimetableButton');
  const file = await download;
  const html = fs.readFileSync(await file.path(), 'utf8');
  const match = html.match(/decodeURIComponent\("([^"]*)"\)/);
  assert.ok(match, '导出 HTML 应包含课表数据');
  const { term, courses } = JSON.parse(decodeURIComponent(match[1]));
  return { term, names: courses.map(course => course.courseName) };
}

test('课表直接打开时从本地目录找回已选，已选 17 分与预设 23 分重合只计 23 分', async t => {
  const service = await startServer(0);
  let browser;
  try {
    const launched = await bootPage(t, service, '009959', '课表学分去重测试');
    if (!launched) return;
    browser = launched.browser;
    const { page, base } = launched;
    const profileId = service.agent.store.activeProfileId;
    const catalog = makeMockCatalog('B-PRE', 'TJKC', 'TT');
    const { term, batchCode } = catalog;
    catalog.rows = [3, 1, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2].map((credit, i) => ({
      ...catalog.rows[0], credit, selected: i < 9, courseNumber: 'CR-' + i,
      teachingClassId: 'TC-' + i, courseName: '模拟课' + i,
      teachingPlace: '1-16周 星期' + '一二三四五六'[i % 6] + (i < 6 ? ' 第1节-第2节' : ' 第3节-第4节'),
    }));
    catalog.total = catalog.rows.length;
    const imported = await httpJson(base, '/api/catalogs/import', 'POST', { profileId, payload: catalog, confirm: true });
    assert.equal(imported.status, 200);
    const settings = await httpJson(base, '/api/settings', 'PATCH', {
      profileId, creditTerm: term, termCredits: 17, termCreditLimit: 22, snipMinSeconds: 15, snipMaxSeconds: 30,
    });
    assert.equal(settings.status, 200);
    const preset = {
      kind: 'selection-preset', schemaVersion: 1, name: '含已选的预设', term, batchCode,
      targets: catalog.rows.map(row => ({ ...row, selected: false, term, mode: 'grab' })),
    };
    assert.equal((await httpJson(base, '/api/presets', 'POST', { profileId, preset })).status, 200);
    await page.goto(base);
    await page.click('#openTimetableNavButton');
    const blocks = page.locator('#timetableView .tt-block');
    const budget = page.locator('#timetableView [data-stat="budget"]');
    await blocks.first().waitFor();
    assert.equal(await blocks.count(), 9);
    assert.equal(await budget.textContent(), '预计 17 / 22 · 剩余 5');
    await page.selectOption('#timetablePreset', { index: 1 });
    await blocks.nth(11).waitFor();
    assert.equal(await blocks.count(), 12);
    assert.equal(await budget.textContent(), '预计 23 / 22 · 超出 1');
    await page.selectOption('#timetablePreset', '');
    await page.waitForFunction(() => document.querySelectorAll('#timetableView .tt-block').length === 9);
    assert.equal(await budget.textContent(), '预计 17 / 22 · 剩余 5');
  } finally {
    await browser?.close();
    await service.shutdown();
  }
});

test('本期课表按七列显示位置识别分离表头、跨节课块和分行时段，拒绝残缺课程', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  t.after(() => browser.close());
  const page = await browser.newPage();
  const { readSelectionTimetableInPage } = require('../src/catalog-reader');
  const blocks = [
    [1, 2, 4], [2, 1, 2], [2, 3, 4], [3, 3, 4],
    [2, 6, 8], [3, 6, 8], [4, 6, 8], [5, 6, 8],
    [1, 10, 12], [2, 10, 12], [3, 10, 12], [4, 10, 12],
  ];
  const grid =
    '<style>section{display:grid;grid-template-columns:66px repeat(7, 140px);text-align:center}' +
    'article{display:grid;align-content:center} main section{grid-auto-rows:54px}</style>' +
    '<h2>我的课表</h2>2026-2027学年 第2学期 1-17周 虚构校区' +
    '<section><div>节次/星期</div>' + [...'一二三四五六日'].map(day => '<div>周' + day + '</div>').join('') + '</section>' +
    '<main><section><div style="grid-row:1/14">上午<br>下午<br>晚上</div>' +
    blocks.map(([day, start, end], i) =>
      '<article style="grid-column:' + (day + 1) + ';grid-row:' + start + '/' + (end + 1) + '">' +
      '<div>模拟课' + i + '-01[分班]</div><div>1-17周</div><div>' + start + '-' + end + '节</div>' +
      '<div>模拟楼' + i + '室</div><div>甲、乙</div></article>').join('') +
    '</section></main><h3>未安排时间课程</h3><div>没有未安排时间的课表数据。。</div>';
  await page.setContent(grid);
  const result = await page.evaluate(readSelectionTimetableInPage);
  assert.equal(result?.rows?.length, blocks.length);
  for (const [i, [day, start, end]] of blocks.entries()) {
    const row = result.rows.find(item => item.courseName === '模拟课' + i);
    assert.equal(row.term, '2026-2027学年第2学期');
    assert.equal(row.teacherName, '甲、乙');
    assert.equal(row.teachingPlace, '1-17周 星期' + '一二三四五六日'[day - 1] + ' 第' + start + '节-第' + end + '节 模拟楼' + i + '室');
  }
  await page.setContent(grid.replace('1-2节', '未知节次'));
  assert.match((await page.evaluate(readSelectionTimetableInPage)).error, /周二.*未识别/);
});

test('本期课表按学校真实表格结构识别行合并课块、三节连排与带逗号教师', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const { readSelectionTimetableInPage } = require('../src/catalog-reader');
  // 按 2027-01-01 实站截图复刻：单表 thead/tbody、左侧两列（时段合并 + 节次），课块用 rowspan 跨节。
  const blocks = [
    [1, 2, 4, '马克思主义基本原理-20', '1-17周 2-4节', '知识产权楼316室', '何涛'],
    [1, 6, 8, '智能体技术基础-01', '6-15周 6-8节', '番禺教学大楼226室', '雷小林,龙丽蓝'],
    [1, 10, 12, '生活中的化学-01', '1-12周 10-12节', '番禺教学大楼330室', '方梅秀,朱红兵'],
    [2, 1, 2, '体育Ⅲ-138[男生网球]', '1-17周 1-2节', 'N网球2', '马晋思'],
    [2, 3, 4, '中国税法与税收筹划-02', '1-17周 3-4节', '番禺教学大楼417室', '赵晓阳'],
    [2, 6, 8, '高级财务会计Ⅰ-01', '1-12周 6-8节', '番禺教学大楼317室', '谭小平'],
    [2, 10, 12, '投资学-03', '1-12周 10-12节', '番禺教学大楼212室', '张明亮'],
    [3, 3, 4, '审计实务与案例-01', '1-17周 3-4节', '番禺教学大楼333室', '郭葆春'],
    [3, 6, 8, '人工智能与会计学-01', '12-17周 6-8节', '番禺教学大楼331室', '谭有超,李晓慧'],
    [3, 10, 12, '技术创新与孵化器-01', '1-12周 10-12节', '番禺教学大楼409室', '苏晓华'],
    [4, 6, 8, '物流与供应链管理-02', '1-12周 6-8节', '番禺教学大楼216室', '梁桂滢'],
    [4, 10, 12, '国际商务-01', '1-12周 10-12节', '番禺教学大楼234室', '张紫薇'],
  ];
  const cover = new Map();
  for (const [day, start, end, ...lines] of blocks) {
    for (let row = start; row <= end; row += 1) {
      if (!cover.has(row)) cover.set(row, new Map());
      cover.get(row).set(day, row === start ? { span: end - start + 1, lines } : null);
    }
  }
  const groups = [[1, 4, '上午'], [5, 9, '下午'], [10, 13, '晚上']];
  const body = [];
  for (let row = 1; row <= 13; row += 1) {
    let html = '<tr>';
    for (const [first, last, name] of groups) if (first === row) html += '<td class=g rowspan=' + (last - first + 1) + '>' + name + '</td>';
    html += '<td class=p>' + row + '</td>';
    for (let day = 1; day <= 7; day += 1) {
      const cell = cover.get(row)?.get(day);
      // 被上一行 rowspan 覆盖的列不能再输出单元格，否则整行列会右移。
      if (cell === null) continue;
      html += cell ? '<td rowspan=' + cell.span + '>' + cell.lines.map(line => '<div>' + line + '</div>').join('') + '</td>' : '<td></td>';
    }
    body.push(html + '</tr>');
  }
  const pageHtml = '<!doctype html><meta charset=utf-8><style>table{border-collapse:collapse;width:960px;table-layout:fixed}' +
    'td,th{border:1px solid #ddd;font:12px sans-serif;text-align:center;padding:0}.g{width:26px}.p{width:24px}td div{line-height:18px}</style>' +
    '<h2>我的课表</h2><p>2026-2027学年 第2学期 1-17周 番禺校区</p>' +
    '<table><thead><tr><th colspan=2>节次/星期</th>' + [...'一二三四五六日'].map(day => '<th>周' + day + '</th>').join('') + '</tr></thead>' +
    '<tbody>' + body.join('') + '</tbody></table><h3>未安排时间课程</h3><p>没有未安排时间的课表数据。。</p>';
  await page.setContent(pageHtml);
  const result = await page.evaluate(readSelectionTimetableInPage);
  assert.equal(result?.error, undefined, result?.error);
  assert.equal(result.rows.length, blocks.length);
  for (const [day, start, end, label, time, place, teacher] of blocks) {
    const name = label.replace(/[-－]\d+(?:\[.*\])?$/, '');
    const row = result.rows.find(item => item.courseName === name && item.teachingPlace.includes('星期' + '一二三四五六日'[day - 1]));
    assert.ok(row, '缺少课程 ' + name);
    assert.equal(row.term, '2026-2027学年第2学期');
    assert.equal(row.teacherName, teacher);
    assert.equal(row.teachingPlace, [time.split(' ')[0], '星期' + '一二三四五六日'[day - 1] + ' 第' + start + '节-第' + end + '节', place].join(' '));
  }
  assert.equal(result.rows.filter(row => row.teachingPlace.includes('星期二')).length, 4, '周二当天 4 门');
});

test('本期课表缺课名的课块单独报错，不借用上一课教师名', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  t.after(() => browser.close());
  const page = await browser.newPage();
  const { readSelectionTimetableInPage } = require('../src/catalog-reader');
  const article = lines => '<article>' + lines.map(line => '<div>' + line + '</div>').join('') + '</article>';
  const wrap = body => '<style>section{display:grid;grid-template-columns:66px repeat(7,140px);text-align:center}article{display:grid}</style>' +
    '<h2>我的课表</h2>2026-2027学年 第2学期 1-17周' +
    '<section><div>节次/星期</div>' + [...'一二三四五六日'].map(day => '<div>周' + day + '</div>').join('') + '</section>' +
    '<main><section><div></div><div></div><div>' + body + '</div></section></main>' +
    '<h3>未安排时间课程</h3><div>没有未安排时间的课表数据。。</div>';
  // 周二列两个课块：第二块缺课名，旧实现会把上一块的教师甲当成本课课名并成功保存。
  await page.setContent(wrap(article(['模拟课甲-01', '1-17周', '1-2节', '模拟楼甲', '教师甲']) +
    article(['1-17周', '3-4节', '模拟楼乙', '教师乙'])));
  const broken = await page.evaluate(readSelectionTimetableInPage);
  assert.equal(broken.rows, undefined, '缺课名的课块不能通过校验');
  assert.match(broken.error || '', /周二的课程名称或时段未识别/);
  // 补回课名后两门都要完整识别，教师与地点不得互换。
  await page.setContent(wrap(article(['模拟课甲-01', '1-17周', '1-2节', '模拟楼甲', '教师甲']) +
    article(['模拟课乙-02', '1-17周', '3-4节', '模拟楼乙', '教师乙'])));
  const ok = await page.evaluate(readSelectionTimetableInPage);
  assert.equal(ok.error, undefined, ok.error);
  assert.deepEqual(ok.rows.map(row => [row.courseName, row.teacherName]), [['模拟课甲', '教师甲'], ['模拟课乙', '教师乙']]);
  assert.match(ok.rows[1].teachingPlace, /星期二 第3节-第4节 模拟楼乙/);
});

test('本期课表分批填入时等解析稳定后再保存，持续变化超过期限则报错保留快照', async t => {
  const service = await startServer(0);
  const { agent } = service;
  const { store } = agent;
  let browser;
  try {
    const base = `http://127.0.0.1:${service.port}`;
    await httpJson(base, '/api/profiles', 'POST', { displayName: '课表分批渲染测试', accountId: '009962' });
    browser = await launchEdge(t);
    if (!browser) return;
    const profileId = store.activeProfileId;
    const endpoint = '/api/selection-timetable';
    const read = () => httpJson(base, endpoint, 'POST', { profileId });
    const school = await browser.newContext();
    const url = 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/curriculum.do';
    const entry = url.replace('curriculum.do', 'curriculavariable.do');
    const menu = '<div id="cvSchoolCourse">全校课程</div>' +
      '<aside style="position:fixed;right:0;top:40%;width:50px;background:#374055">' +
      '<style>aside button{display:block;width:50px;height:36px;color:black}</style>' +
      '<button>人</button><button title="我的课表" onclick="window.open(\'curriculum.do?from=menu\')">▦</button>' +
      '<button>单</button><button>换</button><div>1 已选<br>课程</div></aside>';
    let body = '';
    await school.route('**/*', async route => {
      const target = route.request().url();
      if (target === entry) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: menu });
      if (target !== url + '?from=menu') return route.abort();
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
    });
    agent.context = school;
    agent.page = await school.newPage();
    await agent.page.goto(entry);
    agent.keepBrowserOpen = true;
    agent.runtime.login = 'ok';
    const oldCode = agent.getSessionStudentCode;
    t.after(() => { agent.getSessionStudentCode = oldCode; });
    agent.getSessionStudentCode = async () => '009962';
    const heads = '<tr><th colspan="2">节次</th>' + [...'一二三四五六日'].map(day => '<th>周' + day + '</th>').join('') + '</tr>';
    const pageHead = '<h1>我的课表</h1>2026-2027学年 第2学期 1-17周<table>' + heads + '<tbody id="rows">';
    const firstRow = '<tr><td>上午</td><td>1</td><td></td><td>首批课-01<br>1-17周 1-2节<br>模拟楼<br>教师甲</td><td></td><td></td><td></td><td></td><td></td></tr>';
    const secondRow = '<tr><td></td><td>2</td><td></td><td></td><td></td><td>稍后课-02<br>1-17周 3-4节<br>实验楼<br>教师乙</td><td></td><td></td><td></td></tr>';
    // 先只渲染第一门课，900ms 后才补第二门课和未安排课程；解析器必须等到内容稳定再采信。
    body = pageHead + firstRow + '</tbody></table><div id="pending">未安排时间课程</div>' +
      '<script>setTimeout(() => { document.getElementById("rows").insertAdjacentHTML("beforeend", ' + JSON.stringify(secondRow) + ');' +
      ' document.getElementById("pending").insertAdjacentHTML("afterend", "<div>刷出实习-01</div>"); }, 900)</script>';
    const staged = await read();
    assert.equal(staged.status, 200, staged.body.error);
    assert.deepEqual(store.state.timetableSelectedCourses.map(row => row.courseName).sort(), ['刷出实习', '首批课', '稍后课'].sort());
    assert.equal(store.state.timetableCompleteTerm, '2026-2027-2');
    const saved = store.state.timetableSelectedCourses;
    // 每次解析结果都不同，5 秒期限到仍不稳定：报错并保留刚才的完整快照，不返回最后一次的部分结果。
    body = pageHead + firstRow + '</tbody></table><div id="pending">未安排时间课程</div>' +
      '<script>let n = 0; setInterval(() => { n += 1; document.getElementById("rows").innerHTML = "<tr><td>上午</td><td>1</td><td></td><td>变化课" + String.fromCharCode(65 + (n % 26)) + "<br>1-17周 1-2节<br>模拟楼<br>教师甲</td><td></td><td></td><td></td><td></td><td></td></tr>"; }, 200)</script>';
    const unstable = await read();
    assert.equal(unstable.status, 409);
    assert.match(unstable.body.error, /仍在变化|未能确认完整/);
    assert.equal(store.state.timetableSelectedCourses, saved);
    assert.equal(store.state.timetableCompleteTerm, '2026-2027-2');
  } finally {
    await browser?.close();
    await service.shutdown();
  }
});

test('同一单元格内连续 div 展示两组完整课程可解析，独立缺课名课块仍拒绝', async t => {
  const browser = await launchEdge(t);
  if (!browser) return;
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const { readSelectionTimetableInPage } = require('../src/catalog-reader');
  const cellHtml = '<td><div>上段课-01</div><div>1-8周 1-2节</div><div>模拟楼甲101</div><div>教师甲</div>' +
    '<div>下段课-02</div><div>9-17周 1-2节</div><div>模拟楼乙202</div><div>教师乙</div></td>';
  const table = rows => '<!doctype html><meta charset=utf-8><style>table{border-collapse:collapse;width:960px;table-layout:fixed}' +
    'td,th{border:1px solid #ddd;font:12px sans-serif;text-align:center;padding:0}td div{line-height:18px}</style>' +
    '<h2>我的课表</h2><p>2026-2027学年 第2学期 1-17周 虚构校区</p><table><thead><tr><th colspan=2>节次/星期</th>' +
    [...'一二三四五六日'].map(day => '<th>周' + day + '</th>').join('') + '</tr></thead><tbody>' + rows + '</tbody></table>' +
    '<h3>未安排时间课程</h3><p>没有未安排时间的课表数据。。</p>';
  const emptyDays = '<td></td>'.repeat(6);
  await page.setContent(table('<tr><td>上午</td><td>1</td>' + cellHtml + emptyDays + '</tr><tr><td></td><td>2</td><td></td>' + emptyDays + '</tr>'));
  const result = await page.evaluate(readSelectionTimetableInPage);
  assert.equal(result.error, undefined, result.error);
  assert.equal(result.rows.length, 2, '同一 td 内两组完整课程应解析为两行');
  const first = result.rows.find(row => row.courseName === '上段课');
  const second = result.rows.find(row => row.courseName === '下段课');
  assert.ok(first && second, '两门课名都不丢失');
  assert.equal(first.teacherName, '教师甲');
  assert.equal(first.teachingPlace, '1-8周 星期一 第1节-第2节 模拟楼甲101');
  assert.equal(second.teacherName, '教师乙');
  assert.equal(second.teachingPlace, '9-17周 星期一 第1节-第2节 模拟楼乙202');

  await page.setContent(table('<tr><td>上午</td><td>1</td><td><div>完整课-01</div><div>1-2周 1-2节</div><div>楼甲</div><div>师甲</div></td>' + emptyDays + '</tr>' +
    '<tr><td></td><td>2</td><td><div>1-2周 3-4节</div><div>楼乙</div><div>师乙</div></td>' + emptyDays + '</tr>'));
  const broken = await page.evaluate(readSelectionTimetableInPage);
  assert.equal(broken.rows, undefined, '同列另一个缺课名的 td 课块仍须单独报错');
  assert.match(broken.error || '', /周一的课程名称或时段未识别/);
});

test('本期课表等待延迟数据请求结束与稳定后一次保存完整课表', async t => {
  const service = await startServer(0);
  const { agent } = service;
  const { store } = agent;
  let browser;
  try {
    const base = `http://127.0.0.1:${service.port}`;
    await httpJson(base, '/api/profiles', 'POST', { displayName: '课表延迟请求测试', accountId: '009964' });
    browser = await launchEdge(t);
    if (!browser) return;
    const profileId = store.activeProfileId;
    const read = () => httpJson(base, '/api/selection-timetable', 'POST', { profileId });
    const school = await browser.newContext();
    const url = 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/curriculum.do';
    const entry = url.replace('curriculum.do', 'curriculavariable.do');
    const batchApi = 'https://jwxk.jnu.edu.cn/xsxkapp/mockBatch2.do';
    const menu = '<div id="cvSchoolCourse">全校课程</div><aside style="position:fixed;right:0;top:40%;width:50px;background:#374055">' +
      '<style>aside button{display:block;width:50px;height:36px;color:black}</style>' +
      `<button>人</button><button title="我的课表" onclick="window.open('curriculum.do?from=menu')">▦</button><button>单</button><button>换</button><div>1 已选<br>课程</div></aside>`;
    const heads = '<tr><th>节次</th>' + [...'一二三四五六日'].map(day => '<th>周' + day + '</th>').join('') + '</tr>';
    const row1 = '<tr><td>1</td><td>分批甲课-01<br>1-17周 1-2节<br>模拟楼甲<br>教师甲</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>';
    const row2 = '<tr><td>3</td><td></td><td>分批乙课-02<br>1-17周 3-4节<br>模拟楼乙<br>教师乙</td><td></td><td></td><td></td><td></td><td></td></tr>';
    // 第二批不是直接改 DOM，而是 1.5 秒后才返回的数据请求回来后再渲染。
    const body = '<h1>我的课表</h1>2026-2027学年 第2学期 1-17周<table><thead>' + heads + '</thead><tbody id="rows">' + row1 + '</tbody></table>' +
      '<div>未安排时间课程</div><div>没有未安排时间的课表数据。。</div>' +
      '<script>setTimeout(() => { fetch(' + JSON.stringify(batchApi) + ').then(r => r.json()).then(() => {' +
      'document.getElementById("rows").insertAdjacentHTML("beforeend", ' + JSON.stringify(row2) + '); }); }, 80)</script>';
    await school.route('**/*', async route => {
      const target = route.request().url();
      if (target === entry) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: menu });
      if (target === batchApi) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        return route.fulfill({ contentType: 'application/json; charset=utf-8', body: '{"ok":true}' });
      }
      if (target !== url + '?from=menu') return route.abort();
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
    });
    agent.context = school;
    agent.page = await school.newPage();
    await agent.page.goto(entry);
    agent.keepBrowserOpen = true;
    agent.runtime.login = 'ok';
    const oldCode = agent.getSessionStudentCode;
    t.after(() => { agent.getSessionStudentCode = oldCode; });
    agent.getSessionStudentCode = async () => '009964';
    const baseListeners = ['request', 'requestfinished', 'requestfailed'].map(ev => agent.page.listenerCount(ev));
    const result = await read();
    assert.equal(result.status, 200, result.body.error);
    assert.deepEqual(store.state.timetableSelectedCourses.map(row => row.courseName).sort(), ['分批乙课', '分批甲课'].sort());
    assert.equal(store.state.timetableCompleteTerm, '2026-2027-2');
    const popupPage = school.pages().find(item => item !== agent.page && !item.isClosed());
    assert.ok(popupPage, '成功读取后课表弹页保留');
    assert.deepEqual(['request', 'requestfinished', 'requestfailed'].map(ev => popupPage.listenerCount(ev)), baseListeners, '请求监听器在读取结束后全部移除');
  } finally {
    await browser?.close();
    await service.shutdown();
  }
});

test('本期课表减少旧课程先请用户确认再覆盖，取消或确认分支均保留正确数据', async t => {
  const service = await startServer(0);
  const { agent } = service;
  const { store } = agent;
  let browser;
  try {
    const base = `http://127.0.0.1:${service.port}`;
    await httpJson(base, '/api/profiles', 'POST', { displayName: '课表减少确认测试', accountId: '009963' });
    browser = await launchEdge(t);
    if (!browser) return;
    const profileId = store.activeProfileId;
    const endpoint = '/api/selection-timetable';
    const read = extra => httpJson(base, endpoint, 'POST', { profileId, ...extra });
    const school = await browser.newContext();
    const url = 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/curriculum.do';
    const entry = url.replace('curriculum.do', 'curriculavariable.do');
    const menu = '<div id="cvSchoolCourse">全校课程</div><aside style="position:fixed;right:0;top:40%;width:50px;background:#374055">' +
      '<style>aside button{display:block;width:50px;height:36px;color:black}</style>' +
      `<button>人</button><button title="我的课表" onclick="window.open('curriculum.do?from=menu')">▦</button><button>单</button><button>换</button><div>1 已选<br>课程</div></aside>`;
    const heads = '<tr><th>节次</th>' + [...'一二三四五六日'].map(day => '<th>周' + day + '</th>').join('') + '</tr>';
    const firstCell = '<td><div>完整甲课-01</div><div>1-17周 1-2节</div><div>模拟楼甲</div><div>教师甲</div></td>';
    const secondCell = '<td><div>完整乙课-02</div><div>1-17周 3-4节</div><div>模拟楼乙</div><div>教师乙</div></td>';
    const emptyRow = cell => '<tr><td>节次</td>' + cell + '<td></td><td></td><td></td><td></td><td></td><td></td></tr>';
    const wrapPage = (rows, script = '') => '<h1>我的课表</h1>2026-2027学年 第2学期 1-17周<table><thead>' + heads + '</thead><tbody id="rows">' +
      rows + '</tbody></table><div>未安排时间课程</div><div>没有未安排时间的课表数据。。</div>' + script;
    let body = wrapPage(emptyRow(firstCell) + emptyRow(secondCell));
    await school.route('**/*', async route => {
      const target = route.request().url();
      if (target === entry) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: menu });
      if (target !== url + '?from=menu') return route.abort();
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
    });
    agent.context = school;
    agent.page = await school.newPage();
    await agent.page.goto(entry);
    agent.keepBrowserOpen = true;
    agent.runtime.login = 'ok';
    const oldCode = agent.getSessionStudentCode;
    t.after(() => { agent.getSessionStudentCode = oldCode; });
    agent.getSessionStudentCode = async () => '009963';
    const seeded = await read();
    assert.equal(seeded.status, 200, seeded.body.error);
    assert.equal(store.state.timetableSelectedCourses.length, 2);
    const savedRef = store.state.timetableSelectedCourses;

    // 固定页面始终缺少第二门课：不依赖定时器与稳定窗口的相对速度，必定触发减课确认。
    body = wrapPage('<tr><td>1</td>' + firstCell + '<td></td><td></td><td></td><td></td><td></td><td></td></tr>');
    const guarded = await read();
    assert.equal(guarded.status, 409, '课次减少且未确认时必须拒绝覆盖');
    assert.equal(guarded.body.needsConfirmShrink, true);
    assert.ok(typeof guarded.body.shrinkToken === 'string' && guarded.body.shrinkToken.length > 10, '返回一次性确认令牌');
    assert.ok(guarded.body.missingCourses.includes('完整乙课'), '提示缺少的课程名');
    assert.equal(store.state.timetableSelectedCourses, savedRef, '未确认时原快照引用与内容均不变');
    assert.deepEqual(store.state.timetableSelectedCourses.map(row => row.courseName).sort(), ['完整乙课', '完整甲课'].sort());

    // 界面点击读取：弹 Popconfirm，先点「保留原课表」，再重读点「确认覆盖」。
    body = wrapPage('<tr><td>1</td>' + firstCell + '<td></td><td></td><td></td><td></td><td></td><td></td></tr>');
    const uiPage = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    await uiPage.goto(base);
    await uiPage.click('#openTimetableNavButton');
    await uiPage.click('#readSelectionTimetableButton');
    await uiPage.waitForSelector('#kcPopconfirm.is-open', { timeout: 15000 });
    assert.match(await uiPage.textContent('#kcPcTitle'), /仍要覆盖|课表/);
    assert.equal(store.state.timetableSelectedCourses.length, 2, '气泡未确认前不写快照');
    await uiPage.click('.kc-pc-cancel');
    await uiPage.waitForFunction(() => !document.getElementById('kcPopconfirm')?.classList.contains('is-open'));
    await uiPage.waitForFunction(() => document.getElementById('timetableStatus').textContent.includes('保留本地原课表'));
    assert.equal(store.state.timetableSelectedCourses.length, 2, '取消后保留原两门课');
    assert.equal(await uiPage.isEnabled('#readSelectionTimetableButton'), true);

    await uiPage.click('#readSelectionTimetableButton');
    await uiPage.waitForSelector('#kcPopconfirm.is-open', { timeout: 15000 });
    const confirmedResp = uiPage.waitForResponse(res => res.url() === base + endpoint && res.status() === 200, { timeout: 15000 });
    await uiPage.click('.kc-pc-confirm');
    const confirmedResult = await confirmedResp;
    const sentBody = confirmedResult.request().postDataJSON();
    assert.ok(sentBody.shrinkToken, '确认时回传一次性令牌');
    assert.equal(sentBody.confirmShrink, undefined, '不再只发布尔值跳过检查');
    await uiPage.waitForFunction(() => document.getElementById('timetableStatus').textContent.includes('本次读取 1 门'));
    assert.equal(store.state.timetableSelectedCourses.length, 1);
    assert.equal(store.state.timetableSelectedCourses[0].courseName, '完整甲课');
    await uiPage.close();
  } finally {
    await browser?.close();
    await service.shutdown();
  }
});

test('确认令牌绑定已确认缺课集合与原快照，重读缺更多课时再次拒绝', async t => {
  const service = await startServer(0);
  const { agent } = service;
  const { store } = agent;
  let browser;
  try {
    const base = `http://127.0.0.1:${service.port}`;
    await httpJson(base, '/api/profiles', 'POST', { displayName: '课表确认令牌绑定测试', accountId: '009965' });
    browser = await launchEdge(t);
    if (!browser) return;
    const profileId = store.activeProfileId;
    const read = extra => httpJson(base, '/api/selection-timetable', 'POST', { profileId, ...extra });
    const school = await browser.newContext();
    const url = 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/curriculum.do';
    const entry = url.replace('curriculum.do', 'curriculavariable.do');
    const menu = '<div id="cvSchoolCourse">全校课程</div><aside style="position:fixed;right:0;top:40%;width:50px;background:#374055">' +
      '<style>aside button{display:block;width:50px;height:36px;color:black}</style>' +
      `<button>人</button><button title="我的课表" onclick="window.open('curriculum.do?from=menu')">▦</button><button>单</button><button>换</button><div>1 已选<br>课程</div></aside>`;
    const heads = '<tr><th>节次</th>' + [...'一二三四五六日'].map(day => '<th>周' + day + '</th>').join('') + '</tr>';
    const rowFor = (n, name, code) => '<tr><td>' + n + '</td><td><div>' + name + '-' + code + '</div><div>1-17周 ' + n + '-' + (n + 1) + '节</div><div>模拟楼' + n + '</div><div>教师' + n + '</div></td>' + '<td></td>'.repeat(6) + '</tr>';
    const rA = rowFor(1, '课程A', '01');
    const rB = rowFor(3, '课程B', '02');
    const rC = rowFor(5, '课程C', '03');
    const pageOf = rows => '<h1>我的课表</h1>2026-2027学年 第2学期 1-17周<table><thead>' + heads + '</thead><tbody>' + rows +
      '</tbody></table><div>未安排时间课程</div><div>没有未安排时间的课表数据。。</div>';
    let body = pageOf(rA + rB + rC);
    await school.route('**/*', async route => {
      const target = route.request().url();
      if (target === entry) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: menu });
      if (target !== url + '?from=menu') return route.abort();
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
    });
    agent.context = school;
    agent.page = await school.newPage();
    await agent.page.goto(entry);
    agent.keepBrowserOpen = true;
    agent.runtime.login = 'ok';
    const oldCode = agent.getSessionStudentCode;
    t.after(() => { agent.getSessionStudentCode = oldCode; });
    agent.getSessionStudentCode = async () => '009965';
    assert.equal((await read()).status, 200);
    assert.equal(store.state.timetableSelectedCourses.length, 3);

    // 首次提示缺 A；用户点确认前学校重读页面变成缺 A 和 B，确认不得放行未被告知的 B。
    body = pageOf(rB + rC);
    const first = await read();
    assert.equal(first.status, 409);
    assert.deepEqual(first.body.missingCourses, ['课程A']);
    assert.ok(first.body.shrinkToken);

    body = pageOf(rC);
    const second = await read({ shrinkToken: first.body.shrinkToken });
    assert.equal(second.status, 409, '重读比已确认集合多缺课程时必须重新询问');
    assert.equal(second.body.needsConfirmShrink, true);
    assert.deepEqual(second.body.missingCourses, ['课程A', '课程B'].sort());
    assert.ok(second.body.shrinkToken && second.body.shrinkToken !== first.body.shrinkToken, '换发新令牌');
    assert.equal(store.state.timetableSelectedCourses.length, 3, 'B 未被确认前绝不落盘');

    const replay = await read({ shrinkToken: first.body.shrinkToken });
    assert.equal(replay.status, 409, '一次性令牌重放无效');
    assert.equal(store.state.timetableSelectedCourses.length, 3);
    const tamper = await read({ shrinkToken: 'forged-token' });
    assert.equal(tamper.status, 409, '伪造令牌无效');

    const accepted = await read({ shrinkToken: second.body.shrinkToken });
    assert.equal(accepted.status, 200, accepted.body.error);
    assert.deepEqual(store.state.timetableSelectedCourses.map(row => row.courseName), ['课程C']);
  } finally {
    await browser?.close();
    await service.shutdown();
  }
});

test('HTML 解析时立即发请求且响应延迟 2.5 秒也计入在途跟踪，首次无旧快照仍存全量', async t => {
  const service = await startServer(0);
  const { agent } = service;
  const { store } = agent;
  let browser;
  try {
    const base = `http://127.0.0.1:${service.port}`;
    await httpJson(base, '/api/profiles', 'POST', { displayName: '课表提前请求跟踪测试', accountId: '009966' });
    browser = await launchEdge(t);
    if (!browser) return;
    const profileId = store.activeProfileId;
    const read = () => httpJson(base, '/api/selection-timetable', 'POST', { profileId });
    const school = await browser.newContext();
    const url = 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/curriculum.do';
    const entry = url.replace('curriculum.do', 'curriculavariable.do');
    const batchApi = 'https://jwxk.jnu.edu.cn/xsxkapp/earlyBatch.do';
    const menu = '<div id="cvSchoolCourse">全校课程</div><aside style="position:fixed;right:0;top:40%;width:50px;background:#374055">' +
      '<style>aside button{display:block;width:50px;height:36px;color:black}</style>' +
      `<button>人</button><button title="我的课表" onclick="window.open('curriculum.do?from=menu')">▦</button><button>单</button><button>换</button><div>1 已选<br>课程</div></aside>`;
    const heads = '<tr><th>节次</th>' + [...'一二三四五六日'].map(day => '<th>周' + day + '</th>').join('') + '</tr>';
    const row1 = '<tr><td>1</td><td>早批甲课-01<br>1-17周 1-2节<br>模拟楼甲<br>教师甲</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>';
    const row2 = '<tr><td>3</td><td></td><td>早批乙课-02<br>1-17周 3-4节<br>模拟楼乙<br>教师乙</td><td></td><td></td><td></td><td></td><td></td></tr>';
    // fetch 在 head 解析阶段立即发出（无 setTimeout），响应 2.5 秒后才回来渲染第二批。
    const body = '<!doctype html><html><head><meta charset="utf-8"><script>fetch(' + JSON.stringify(batchApi) + ').then(r => r.json()).then(() => {' +
      'document.getElementById("rows").insertAdjacentHTML("beforeend", ' + JSON.stringify(row2) + '); });</script></head><body>' +
      '<h1>我的课表</h1>2026-2027学年 第2学期 1-17周<table><thead>' + heads + '</thead><tbody id="rows">' + row1 + '</tbody></table>' +
      '<div>未安排时间课程</div><div>没有未安排时间的课表数据。。</div></body></html>';
    await school.route('**/*', async route => {
      const target = route.request().url();
      if (target === entry) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: menu });
      if (target === batchApi) {
        await new Promise(resolve => setTimeout(resolve, 2500));
        return route.fulfill({ contentType: 'application/json; charset=utf-8', body: '{"ok":true}' });
      }
      if (target !== url + '?from=menu') return route.abort();
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
    });
    agent.context = school;
    agent.page = await school.newPage();
    await agent.page.goto(entry);
    agent.keepBrowserOpen = true;
    agent.runtime.login = 'ok';
    const oldCode = agent.getSessionStudentCode;
    t.after(() => { agent.getSessionStudentCode = oldCode; });
    agent.getSessionStudentCode = async () => '009966';
    const baseListeners = ['request', 'requestfinished', 'requestfailed'].map(ev => school.listenerCount(ev));
    const started = Date.now();
    const result = await read();
    const elapsed = Date.now() - started;
    assert.equal(result.status, 200, result.body.error);
    assert.deepEqual(store.state.timetableSelectedCourses.map(row => row.courseName).sort(), ['早批乙课', '早批甲课'].sort(), '首次读取也须等 2.5 秒批次返回');
    assert.ok(elapsed >= 2500, '耗时 ' + elapsed + 'ms 应覆盖请求完成时刻');
    assert.deepEqual(['request', 'requestfinished', 'requestfailed'].map(ev => school.listenerCount(ev)), baseListeners, 'context 请求监听器全部回收');
  } finally {
    await browser?.close();
    await service.shutdown();
  }
});

test('读取本期课表从学校页面保存跨节课和未排课，异常、换号及保存失败保留快照', async t => {
  const service = await startServer(0);
  const { agent } = service;
  const { store } = agent;
  let browser;
  try {
    const launched = await bootPage(t, service, '009960', '本期课表读取测试');
    if (!launched) return;
    browser = launched.browser;
    const { page, base } = launched;
    const profileId = store.activeProfileId;
    const endpoint = '/api/selection-timetable';
    const read = (extra = {}) => httpJson(base, endpoint, 'POST', { profileId, ...extra });
    const readConfirm = async () => {
      let result = await read();
      for (let i = 0; result.status === 409 && result.body?.needsConfirmShrink && result.body.shrinkToken && i < 5; i += 1) {
        result = await read({ shrinkToken: result.body.shrinkToken });
      }
      return result;
    };
    assert.equal((await httpJson(base, endpoint, 'POST', {})).status, 409);
    const school = await browser.newContext();
    const url = 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/curriculum.do';
    const entry = url.replace('curriculum.do', 'curriculavariable.do');
    const menu = '<div id="cvSchoolCourse">全校课程</div>' +
      '<aside style="position:fixed;right:0;top:40%;width:50px;background:#374055">' +
      '<style>aside button{display:block;width:50px;height:36px;color:black}</style>' +
      `<button>人</button><button title="我的课表" onclick="window.open('curriculum.do?from=menu')">▦</button>` +
      '<button>单</button><button>换</button><div>1 已选<br>课程</div></aside>';
    const grid =
      '<h1>我的课表</h1>2026-2027学年 第2学期 1-17周<table><tr><th colspan="2">节次</th>' +
      [...'一二三四五六日'].map(d => '<th>周' + d + '</th>').join('') +
      '</tr><tr><td rowspan="2">上午</td><td>1</td><td></td>' +
      '<td rowspan="2">示例课-02<br>1-17周 1-2节<br>模拟楼<br>教师甲</td><td></td>' +
      '<td>示例课-02<br>1-17周 1节<br>实验楼<br>教师甲</td><td></td><td></td><td></td></tr>' +
      '<tr><td>2</td><td></td><td></td><td></td><td></td><td></td><td></td></tr></table>' +
      '<div>未安排时间课程</div><div>模拟实习-01</div>';
    let body = '<h1>我的课表</h1><div>未安排时间课程</div>' +
      '<script>setTimeout(() => document.body.innerHTML = ' + JSON.stringify(grid) + ', 450)</script>';
    let status = 200;
    let beforeReply;
    let directVisits = 0;
    let loginRedirect = false;
    await school.route('**/*', async route => {
      const target = route.request().url();
      if (target === entry) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: menu });
      if (target === url) {
        directVisits++;
        return route.fulfill({ contentType: 'text/html', body: '' });
      }
      if (target.startsWith('https://jwxk.jnu.edu.cn/cas/login')) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<h1>统一身份认证登录</h1><form>账号密码</form>' });
      }
      if (target === url + '?iframeLogin=1') {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<script>setTimeout(() => location.replace("/cas/login"), 250)</script>' });
      }
      if (target !== url + '?from=menu') return route.abort();
      await beforeReply?.();
      if (loginRedirect) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<script>setTimeout(() => location.replace("/cas/login"), 250)</script>' });
      await route.fulfill({ status, contentType: 'text/html; charset=utf-8', body });
    });
    agent.context = school;
    agent.page = await school.newPage();
    await agent.page.goto(entry);
    const popups = agent.page.listenerCount('popup');
    const navigations = agent.page.listenerCount('framenavigated');
    agent.keepBrowserOpen = true;
    agent.runtime.login = 'ok';
    const oldCode = agent.getSessionStudentCode;
    t.after(() => {
      agent.getSessionStudentCode = oldCode;
    });
    agent.getSessionStudentCode = async () => '009960';
    const catalog = makeMockCatalog('B-PRE', '01', 'S');
    Object.assign(catalog.rows[0], { courseName: '示例课', teacherName: '教师甲', teachingPlace: '1-17周 星期二 第1节-第2节 模拟楼' });
    catalog.rows[1].selected = true;
    assert.equal((await httpJson(base, '/api/catalogs/import', 'POST', { profileId, payload: catalog, confirm: true })).status, 200);
    await page.goto(base);
    await page.click('#openTimetableNavButton');
    const response = page.waitForResponse(res => res.url() === base + endpoint);
    await page.click('#readSelectionTimetableButton');
    const result = await (await response).json();
    assert.equal(directVisits, 0, '直达会空白，必须从选课页点击课表图标');
    assert.equal(result.ok, true, result.error);
    assert.equal(result.count, 2);
    assert.equal(result.timetableCompleteTerm, '2026-2027-2');
    assert.equal(result.selectedCourses.length, 0);
    const reopened = new (require('../src/store').Store)(store.filePath);
    assert.deepEqual(reopened.state.timetableSelectedCourses, store.state.timetableSelectedCourses);
    assert.equal(reopened.state.timetableCompleteTerm, '2026-2027-2');
    assert.match(reopened.state.timetableSelectedCourses[0].teachingPlace, /星期二 第1节-第2节 模拟楼.*星期四 第1节 实验楼/);
    await page.locator('#timetableView .tt-block').nth(1).waitFor();
    assert.equal(await page.locator('#timetableView .tt-block').count(), 2);
    assert.match(await page.textContent('#timetableUnscheduled'), /模拟实习/);
    assert.match(await page.locator('.tt-block').first().innerText(), /2 学分/);
    const timetablePage = school.pages().find(candidate => candidate !== agent.page);
    assert.ok(timetablePage && !timetablePage.isClosed(), '课表页打开后应保持存活，不能闪退回选课页');
    assert.equal(new URL(timetablePage.url()).pathname, new URL(url).pathname);
    assert.equal(agent.page.url(), entry);
    await agent.keepOnlyPage(agent.page);
    assert.equal(school.pages().length, 2);
    await agent.page.locator('aside button').nth(1).evaluate(button => {
      button.onclick = () => window.open('curriculum.do?from=menu', 'schoolTimetable');
    });
    body = grid.replace('<table>', '<style>table{table-layout:fixed;width:100%}</style><table>')
      .replace('</tr><tr>', '</tr></table><table><tr>')
      .replace('1-17周 1-2节', '<span>1-17周</span><br>1-2节');
    const split = await read();
    assert.equal(split.status, 200, split.body.error);
    assert.equal(split.body.count, 2);
    assert.deepEqual(store.state.timetableSelectedCourses, reopened.state.timetableSelectedCourses);
    assert.equal(timetablePage.isClosed(), true, '新课表保存成功后回收上次的弹页');
    const currentPage = school.pages().find(candidate => candidate !== agent.page);
    body = grid.replaceAll('示例课', '重读课');
    assert.equal((await readConfirm()).status, 200);
    assert.equal(currentPage.isClosed(), false, '复用学校同名课表窗口');
    assert.equal(store.state.timetableSelectedCourses[0].courseName, '重读课');
    await agent.page.locator('aside button').nth(1).evaluate(button => {
      button.onclick = () => window.open('curriculum.do?from=menu');
    });
    const saved = store.state.timetableSelectedCourses;
    assert.equal(school.pages().length, 2);
    status = 403;
    assert.equal((await read()).status, 409);
    status = 200;
    for (body of ['我的课表 未安排时间课程', grid.replace('1-17周 1-2节', '未知时段'), '{"rows":[]}',
      '{"menu":[{"name":"首页"}]}', '{"total":2,"rows":[{"courseNumber":"C1"}]}',
      '{"totalCount":2,"rows":[{"courseNumber":"C1"}]}',
      '{"totalCount":1,"truncated":true,"rows":[{"courseNumber":"C1"}]}']) {
      assert.equal((await read()).status, 409);
      assert.equal(store.state.timetableSelectedCourses, saved);
    }
    assert.equal(school.pages().length, 2, '失败不堆积标签页');
    assert.equal(currentPage.isClosed(), false);
    body = grid.replaceAll('示例课', '更新课');
    await agent.page.locator('aside button').nth(1).evaluate(button => {
      button.removeAttribute('title');
      button.removeAttribute('onclick');
      button.onclick = () => {
        const child = document.createElement('iframe');
        child.src = 'curriculum.do?from=menu';
        document.body.append(child);
      };
    });
    const save = store.save;
    store.save = () => { throw Error('模拟写失败'); };
    try { assert.match((await readConfirm()).body.error, /保存失败/); } finally { store.save = save; }
    assert.equal(store.state.timetableSelectedCourses, saved);
    assert.equal(await agent.page.locator('iframe').count(), 0, '保存失败回收本次新增的课表 iframe');

    // 课表打开后跳转到统一认证登录页：失败清理仍须回收本次新弹页或新 iframe，不残留登录页窗口
    const pagesBeforeRedirect = school.pages().length;
    await agent.page.locator('aside button').nth(1).evaluate(button => {
      button.onclick = () => window.open('curriculum.do?from=menu');
    });
    loginRedirect = true;
    const popupLoginRes = await read();
    loginRedirect = false;
    assert.equal(popupLoginRes.status, 409);
    assert.equal(school.pages().length, pagesBeforeRedirect, '弹页跳转登录页导致读取失败后，仍关闭本次新弹窗');
    assert.ok(school.pages().every(p => !p.url().startsWith('https://jwxk.jnu.edu.cn/cas/login')), '不残留停在登录页的课表弹页');

    const iframesBeforeRedirect = await agent.page.locator('iframe').count();
    await agent.page.locator('aside button').nth(1).evaluate(button => {
      button.onclick = () => {
        const child = document.createElement('iframe');
        child.src = 'curriculum.do?iframeLogin=1';
        document.body.append(child);
        const other = document.createElement('iframe');
        other.id = 'school-notice';
        other.srcdoc = '<p>学校通知</p>';
        document.body.append(other);
      };
    });
    assert.equal((await read()).status, 409, 'iframe 跳转登录页后读取失败');
    assert.equal(await agent.page.locator('#school-notice').count(), 1, '保留同期加载的无关框架');
    await agent.page.locator('#school-notice').evaluate(node => node.remove());
    assert.equal(await agent.page.locator('iframe').count(), iframesBeforeRedirect, 'iframe 跳转登录页失败后仍回收本次新增框架');

    // 恢复后续步骤使用的内嵌课表按钮
    await agent.page.locator('aside button').nth(1).evaluate(button => {
      button.onclick = () => {
        const child = document.createElement('iframe');
        child.src = 'curriculum.do?from=menu';
        document.body.append(child);
      };
    });
    await agent.page.evaluate(() => {
      const existing = document.createElement('iframe');
      existing.id = 'school-owned';
      document.body.append(existing);
      const button = document.querySelectorAll('aside button')[1];
      const openNew = button.onclick;
      button.onclick = () => {
        button.onclick = openNew;
        existing.src = 'curriculum.do?from=menu';
      };
    });
    assert.equal((await readConfirm()).status, 200);
    body = body.replace('模拟实习-01', '没有未安排时间的课表数据。。');
    const updated = await readConfirm();
    assert.equal(updated.body.count, 1);
    assert.equal(updated.body.timetableSelectedCourses[0].courseName, '更新课');
    assert.equal(await agent.page.locator('#school-owned').count(), 1, '保留学校原有框架');
    assert.equal(await agent.page.locator('iframe:not(#school-owned)').count(), 1, '保留本次内嵌课表');
    body = body.replace('更新课', '再次更新课');
    assert.equal((await readConfirm()).status, 200);
    assert.equal(await agent.page.locator('iframe:not(#school-owned)').count(), 1, '重复成功读取回收上次保留的旧 iframe，不堆积');
    const latest = store.state.timetableSelectedCourses;
    beforeReply = async () => {
      const concurrent = await read();
      assert.equal(concurrent.status, 409);
      store.profile.accountId = '009961';
    };
    assert.equal((await read()).status, 409);
    assert.equal(store.state.timetableSelectedCourses, latest);
    assert.deepEqual(agent.publicState().timetableSelectedCourses, []);
    assert.equal(await agent.page.locator('iframe:not(#school-owned)').count(), 1, '在途改号只清理本次新增的框架');
    await agent.closeAcademicLogin();
    assert.equal(await agent.page.locator('iframe:not(#school-owned)').count(), 0, '改号清理旧账号的课表');
    assert.equal(await agent.page.locator('#school-owned').count(), 1);
    assert.equal(school.pages().length, 1, '切换为内嵌课表后回收旧弹页');
    assert.equal(directVisits, 0);
    assert.equal(agent.page.listenerCount('popup'), popups);
    assert.equal(agent.page.listenerCount('framenavigated'), navigations);
  } finally {
    await browser?.close();
    await service.shutdown();
  }
});

test('我的课表仅读本地已选快照与本地目录，不请求教务课表，支持切换与双页往返', async t => {
  const service = await startServer(0);
  const { agent } = service;
  const row = makeMockCatalog('B-PRE', '01', 'M').rows[0];
  const term = '2026-2027-2';
  let schoolReadCalls = 0;
  agent.readSchoolTimetable = async () => { schoolReadCalls += 1; return { ok: true, term, courses: agent.knownSelectedRows }; };
  const schoolRequests = [];
  let browser = null;
  try {
    const launched = await bootPage(t, service, '009958', '本地课表页测试');
    if (!launched) { await service.shutdown(); return; }
    browser = launched.browser;
    const { page, base } = launched;
    page.on('request', req => { if (req.url().includes('/api/school-timetable')) schoolRequests.push(req.url()); });
    const profileId = agent.store.activeProfileId;
    const imported = await httpJson(base, '/api/catalogs/import', 'POST', { profileId, payload: makeMockCatalog('B-PRE', '01', 'M'), confirm: true });
    assert.equal(imported.status, 200, '虚构目录导入成功');
    const snapshotRow = { ...row, courseName: '本地已选快照课', teachingPlace: '1-16周 星期一 第1节-第2节 1-101' };
    delete snapshotRow.term;
    agent.knownSelectedRows = [snapshotRow];
    await page.goto(base);
    await page.waitForFunction(() => window.jnuWorkbench?.state?.timetableSelectedCourses?.length === 1);
    await page.click('#openTimetableNavButton');
    await page.locator('.tt-b-name', { hasText: '本地已选快照课' }).waitFor();
    assert.ok((await page.textContent('#timetablePrintTitle')).includes(term), '缺 term 的已选快照按 batchCode 唯一对应目录补出学期');
    assert.equal(await page.locator('#timetableTerm, #readSchoolTimetable, #timetablePage input[value="past"], #timetablePage .schedule-filters').count(), 0, '移除学校读取、历史学期下拉和过往学期勾选');
    assert.equal(await page.locator('#timetablePage .schedule-head label').count(), 1, '标题行只保留只看首选');
    assert.equal(await page.locator('#timetablePage input[value="tasks"], #timetablePage input[value="preset"]').count(), 0);
    assert.equal(await page.locator('#timetablePage input[value="selected"]').count(), 0);

    await page.evaluate(() => window.jnuWorkbench.workspace.openPair('timetablePage', 'catalogPage'));
    await page.waitForFunction(() => {
      const s = window.jnuWorkbench.workspace.getState();
      return s.split && s.pane1PageId === 'timetablePage' && !document.getElementById('timetablePage').hidden && document.querySelectorAll('#timetableView .tt-block').length === 1;
    });
    await page.evaluate(() => window.jnuWorkbench.workspace.openPage('timetablePage'));
    await page.locator('.tt-b-name', { hasText: '本地已选快照课' }).waitFor();

    const exported = await exportedCourses(page);
    assert.equal(exported.term, term);
    assert.deepEqual(exported.names, ['本地已选快照课']);
    assert.equal(schoolReadCalls, 0, '未调用 agent.readSchoolTimetable');
    assert.deepEqual(schoolRequests, [], '未发出 /api/school-timetable 请求');
  } finally {
    if (browser) await browser.close().catch(() => {});
    service.agent.runtime.running = false;
    service.agent.keepBrowserOpen = false;
    await service.shutdown();
  }
});


test('目录、学业重读和成绩先等统一认证，成功续读一次，取消后丢弃', async t => {
  const service = await startServer(0);
  const { agent } = service;
  const st = { ctxCalls: 0, readCalls: [] };
  installMockReaders(service, st);
  st.onContext = () => agent.runtime.login === 'ok'
    ? { ok: true, context: { batches: BATCHES_FULL, currentBatchCode: 'B-MAIN' } }
    : { ok: false, auth: true, error: '尚未登录选课系统' };
  const login = t.mock.method(agent, 'login', async () => {
    agent.keepBrowserOpen = true;
    agent.updateRuntime({ login: 'manual', browser: 'open' });
  });
  const grades = t.mock.method(agent, 'readGradeHistory', async () => ({
    ok: true, termScope: 'current', hint: '仅覆盖当前学期', attempts: [{ courseName: '虚构课程' }],
  }));
  const academic = t.mock.method(agent, 'readAcademicProgress', async () => ({ ok: true, progress: { requiredCredits: 100 } }));
  const launched = await bootPage(t, service, '009912', '统一认证测试');
  if (!launched) { await service.shutdown(); return; }
  const { page, browser, base } = launched;
  const waitLogin = value => page.waitForFunction(login => window.jnuWorkbench.state.runtime.login === login, value);
  const offline = async () => {
    agent.keepBrowserOpen = false;
    agent.updateRuntime({ login: 'unknown', browser: 'closed' });
    await waitLogin('unknown');
  };
  const ready = () => agent.updateRuntime({ login: 'ok' });
  const checkRed = async selector => {
    const status = page.locator(selector + '.red');
    await status.waitFor();
    assert.equal(await status.evaluate(node => getComputedStyle(node).color), 'rgb(185, 28, 28)');
  };
  try {
    await page.goto(base);
    await page.waitForFunction(() => window.jnuWorkbench?.state?.activeProfileId);
    assert.equal((await httpJson(base, '/api/login', 'POST', { profileId: 'other' })).status, 409);
    assert.equal((await httpJson(base, '/api/login', 'POST', { target: 'https://example.invalid' })).status, 400);
    await page.click('#openCatalogsButton');
    await page.waitForSelector('#liveCatalogNotice.is-error');
    await checkRed('#liveCatalogStatus');
    assert.equal(login.mock.callCount(), 0);
    await page.click('#readLiveCatalogButton');
    await waitLogin('manual');
    await page.waitForSelector('#liveCatalogStatus.login-pending');
    assert.equal(st.readCalls.length, 0);
    ready();
    await page.waitForSelector('#liveCatalogNotice.is-ok');
    assert.equal(await page.locator('.login-pending').count(), 0);
    assert.deepEqual(st.readCalls.map(read => read.batchCode), ['B-MAIN']);
    assert.equal(st.ctxCalls, 2);
    assert.equal(agent.keepBrowserOpen, true);
    assert.equal(agent.running, false);

    await offline();
    await page.click('[aria-controls="creditsPage"]');
    await page.evaluate(() => window.jnuWorkbench.openAcademicDetails({ mode: 'local' }));
    await page.waitForSelector('#academicPanel:not([hidden])[data-state="ready"]');
    assert.equal(login.mock.callCount(), 1);
    await page.click('#academicProgressButton');
    await waitLogin('manual');
    await checkRed('#academicProgressStatus');
    assert.equal(academic.mock.callCount(), 0);
    ready();
    await page.waitForSelector('#academicPanel:not([hidden])[data-state="ready"]');
    assert.equal(academic.mock.callCount(), 1);
    assert.equal(await page.isVisible('#modalBackdrop'), false);
    await page.click('#academicPanelClose');

    await offline();
    await page.click('#gradeHistoryButton');
    await waitLogin('manual');
    await checkRed('#gradeHistoryStatus');
    assert.equal(grades.mock.callCount(), 0);
    ready();
    await page.locator('#gradeHistoryStatus').filter({ hasText: '教务读取' }).waitFor();
    assert.match(await page.innerText('#gradeHistoryStatus'), /当前显示范围.*仅覆盖当前学期/);
    assert.equal(grades.mock.callCount(), 1);
    assert.equal(login.mock.callCount(), 3);
    assert.deepEqual(login.mock.calls.map(call => call.arguments[0]), ['selection', 'academic', 'grades']);
    assert.equal(agent.keepBrowserOpen, true);

    await offline();
    await page.evaluate(() => window.jnuWorkbench.openGradeHistory(null, false));
    await page.waitForSelector('#gradeHistoryTable');
    await page.locator('#gradeHistoryStatus').filter({ hasText: '本地存档' }).waitFor();
    assert.equal(login.mock.callCount(), 3);
    await page.getByRole('button', { name: '重新读取', exact: true }).click();
    await waitLogin('manual');
    await offline();
    await page.getByText('登录已停止，请重新读取').waitFor();
    await checkRed('#gradeHistoryStatus');
    await page.getByRole('button', { name: '重新读取', exact: true }).click();
    await waitLogin('manual');
    await page.getByRole('button', { name: '取消读取' }).click();
    ready();
    await waitLogin('ok');
    await page.evaluate(() => window.jnuWorkbench.openGradeHistory(null, false));
    await page.waitForSelector('#gradeHistoryTable');
    await page.getByRole('button', { name: '重新读取', exact: true }).click();
    await page.waitForSelector('#gradeHistoryTable');
    await page.locator('#gradeHistoryStatus').filter({ hasText: '教务读取' }).waitFor();
    assert.equal(grades.mock.callCount(), 2);
    assert.equal(login.mock.callCount(), 5);
    await offline();
    await page.evaluate(() => window.jnuWorkbench.openAcademicDetails({ mode: 'local' }));
    await page.waitForSelector('#academicPanel:not([hidden])[data-state="ready"]');
    assert.equal(login.mock.callCount(), 5, '本地学业存档直接显示不登录');
    await page.click('#academicProgressButton');
    await waitLogin('manual');
    await page.click('#academicPanelClose');
    ready();
    await waitLogin('ok');
    assert.equal(academic.mock.callCount(), 1, '收起后取消续读');
    await offline();
    await page.evaluate(() => window.jnuWorkbench.openAcademicDetails({ mode: 'local' }));
    await page.waitForSelector('#academicPanel:not([hidden])[data-state="ready"]');
    await page.click('#academicProgressButton');
    await waitLogin('manual');
    const switched = await httpJson(base, '/api/profiles', 'POST', { displayName: '新档案', accountId: '009913' });
    await page.waitForFunction(id => window.jnuWorkbench.state.activeProfileId === id, switched.body.activeProfileId);
    ready();
    await waitLogin('ok');
    assert.equal(academic.mock.callCount(), 1, '切档后取消原档案的续读');
    assert.equal(await page.isVisible('#academicPanel'), false);
  } finally {
    await browser.close();
    agent.keepBrowserOpen = false;
    await service.shutdown();
  }
});


test('目录批次修复①：同一窗口两批连续读取保存，保存/刷新后保留有效批次和课型且不隐式多存', async t => {
  const service = await startServer(0);
  const st = { ctxCalls: 0, readCalls: [], tag: 'A' };
  installMockReaders(service, st);
  let browser = null;
  try {
    const launched = await bootPage(t, service, '009901', '目录连续读取测试');
    if (!launched) { await service.shutdown(); return; }
    browser = launched.browser;
    const { page, base } = launched;
    service.agent.runtime.login = 'ok';
    service.agent.runtime.running = true;
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.activeProfileId);
    await page.click('#openCatalogsButton');
    await page.waitForSelector('#liveCatalogBatchSelect option[value="B-MAIN"]', { state: 'attached' });
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1');

    assert.equal(await page.locator('#liveCatalogBatchSelect option:not([value=""])').count(), 2);
    const afterOpenCatalogs = await httpJson(base, '/api/catalogs');
    assert.equal(afterOpenCatalogs.body.items.length, 0, '打开目录页加载批次列表本身不得隐式保存目录快照');

    await page.selectOption('#liveCatalogBatchSelect', 'B-MAIN');
    await page.selectOption('#liveCatalogTypeSelect', 'FANKC');
    const initialCalls = st.ctxCalls;
    const select = page.locator('#liveCatalogBatchSelect');
    const firstOption = await select.locator('option').first().elementHandle();
    await page.click('#readLiveCatalogButton');
    await page.waitForFunction(() => {
      const n = document.getElementById('liveCatalogNotice');
      return n && n.dataset.source === 'read' && n.classList.contains('is-ok') && n.textContent.includes('B-MAIN');
    });
    assert.equal(await page.isEnabled('#readLiveCatalogButton'), true);
    assert.equal(st.ctxCalls, initialCalls, '保存后直接复用读取目录时取得的批次，避免等待第二次查询');
    assert.equal(await firstOption.evaluate(node => node.isConnected), true, '列表未变时保留原选项');
    assert.equal(await page.locator('#liveCatalogBatchSelect').inputValue(), 'B-MAIN', '保存后刷新批次保留下拉有效批次 B-MAIN');
    assert.equal(await page.locator('#liveCatalogTypeSelect').inputValue(), 'FANKC', '保存后刷新批次保留课型 FANKC');
    const afterFirst = await httpJson(base, '/api/catalogs');
    assert.equal(afterFirst.body.items.length, 1, '第一次读取只保存一份快照（保存后的批次刷新未再隐式保存）');
    assert.equal(afterFirst.body.items[0].batchCode, 'B-MAIN');

    st.tag = 'B';
    st.readBatches = [...BATCHES_FULL, { code: 'B-NEW', name: '虚拟第三批' }];
    await select.click();
    if (await select.evaluate(s => getComputedStyle(s).appearance === 'base-select')) {
      await select.locator('option[value="B-PRE"]').click();
    } else {
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Enter');
    }
    assert.equal(await select.inputValue(), 'B-PRE');
    await page.click('#readLiveCatalogButton');
    await page.waitForFunction(() => window.jnuWorkbench._catalogReadInFlight === false);
    await page.waitForFunction(() => {
      const n = document.getElementById('liveCatalogNotice');
      return n && n.dataset.source === 'read' && n.classList.contains('is-ok') && n.textContent.includes('B-PRE');
    });
    const afterSecond = await httpJson(base, '/api/catalogs');
    assert.equal(await select.locator('option').count(), 3);
    assert.equal(st.ctxCalls, initialCalls);
    assert.equal(afterSecond.body.items.length, 2, '两批快照都已落盘保存');
    assert.deepEqual(st.readCalls.map(c => c.batchCode), ['B-MAIN', 'B-PRE'], '两次目录读取均使用明确非空批次号');
    assert.deepEqual(st.readCalls.map(c => c.batchName), ['虚拟正选第二批', '虚拟预选第一批']);
    assert.ok(st.readCalls.every(c => c.batchCode), '绝未向 /api/catalogs/read 发送空批次号');

    await page.selectOption('#liveCatalogBatchSelect', 'B-MAIN');
    assert.match(await page.locator('#liveCatalogNotice').textContent(), /B-PRE/, '手动切换下拉不会清空上一次读取结果行内提示');
    await page.click('#refreshCatalogBatchButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').options.length === 2);
    assert.equal(await select.inputValue(), 'B-MAIN');
    assert.equal(await page.locator('#liveCatalogTypeSelect').inputValue(), 'FANKC');

    st.readBatches = [BATCHES_FULL[1]];
    st.readDelayMs = 250;
    await page.click('#readLiveCatalogButton');
    await select.selectOption('B-PRE');
    await page.waitForFunction(() => !window.jnuWorkbench._catalogReadInFlight);
    assert.equal(await select.inputValue(), 'B-PRE', '慢速保存返回时保留用户刚切换的批次');
    assert.equal(st.readCalls.at(-1).batchCode, 'B-MAIN', '保存仍使用点击时的批次');
  } finally {
    if (browser) await browser.close().catch(() => {});
    service.agent.runtime.running = false;
    await service.shutdown();
  }
});

test('目录批次修复②：context 报错保留原来源且 contextOk 置0、简短文案接口名入详情、空批次先拉列表仍空拦截', async t => {
  const service = await startServer(0);
  const st = { ctxCalls: 0, readCalls: [], mode: 'fail' };
  installMockReaders(service, st);
  st.onContext = async () => {
    if (st.mode === 'fail') return { ok: false, auth: false, error: '模拟批次服务返回异常XYZ' };
    if (st.mode === 'empty') return { ok: true, context: { batches: [], campus: '2', campusName: '番禺（虚构）', currentBatchCode: '', hintType: '', serverTime: '2026-12-28T10:00:00+08:00' } };
    const one = st.mode === 'single' ? [BATCHES_FULL[0]] : BATCHES_FULL;
    return { ok: true, context: { batches: one, campus: '2', campusName: '番禺（虚构）', currentBatchCode: BATCHES_FULL[0].code, hintType: 'XGXK', serverTime: '2026-12-28T10:00:00+08:00' } };
  };
  let browser = null;
  try {
    const launched = await bootPage(t, service, '009902', '目录错误来源测试');
    if (!launched) { await service.shutdown(); return; }
    browser = launched.browser;
    const { page, base } = launched;
    service.agent.runtime.login = 'ok';
    service.agent.runtime.running = true;
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.activeProfileId);
    await page.click('#openCatalogsButton');

    await page.waitForSelector('#liveCatalogNotice.is-error');
    const firstErr = await noticeState(page);
    assert.equal(firstErr.source, 'context');
    assert.match(firstErr.text, /模拟批次服务返回异常XYZ/);
    assert.match(firstErr.text, /登录正常/);
    assert.match(firstErr.title, /\/api\/catalogs\/context/, '接口路径放 title 详情');
    assert.match(firstErr.title, /HTTP 409/);
    assert.equal(await page.locator('#liveCatalogBatchSelect').getAttribute('data-context-ok'), '0', '刷新失败后 contextOk 置 0');

    const toastInfo = await page.evaluate(() => {
      const t = document.getElementById('toast');
      return { cls: t.className, text: t.textContent, bg: getComputedStyle(t).backgroundColor, right: getComputedStyle(t).right, bottom: getComputedStyle(t).bottom };
    });
    assert.ok(toastInfo.cls.includes('error') && toastInfo.cls.includes('show'), '右下角红 toast 显示');
    assert.equal(toastInfo.bg, 'rgb(254, 242, 242)');
    assert.ok(parseFloat(toastInfo.right) < 40 && parseFloat(toastInfo.bottom) < 40, 'toast 固定在右下角');

    // before-read 拉取 context 再次报错：保留 context 原错误与来源，不被“空批次”提示覆盖
    await page.click('#readLiveCatalogButton');
    await page.waitForFunction(() => window.jnuWorkbench._catalogReadInFlight === false);
    const afterPreFail = await noticeState(page);
    assert.equal(afterPreFail.source, 'context', 'before-read 报错时来源仍是 context，不被批次检查覆盖');
    assert.match(afterPreFail.text, /模拟批次服务返回异常XYZ/);
    assert.equal(st.readCalls.length, 0, 'context 报错时未调用 /api/catalogs/read');
    assert.equal(await page.locator('#liveCatalogBatchSelect').getAttribute('data-context-ok'), '0');

    // context 返回成功但 0 批次：context 原“未读到批次”提示保留，同样不发 /api/catalogs/read
    st.mode = 'empty';
    await page.click('#readLiveCatalogButton');
    await page.waitForFunction(() => window.jnuWorkbench._catalogReadInFlight === false);
    const afterEmptyPre = await noticeState(page);
    assert.equal(afterEmptyPre.source, 'context', '0 批次结果保留 context 来源提示');
    assert.match(afterEmptyPre.text, /未读到|刷新批次/);
    assert.equal(st.readCalls.length, 0, '批次为空时未发起 /api/catalogs/read 请求');

    // 手动刷新补全下拉：从失败 -> 1 项 -> 2 项，无需重启
    st.mode = 'single';
    await page.click('#refreshCatalogBatchButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1');
    assert.equal(await page.locator('#liveCatalogBatchSelect option:not([value=""])').count(), 1);
    st.mode = 'full';
    await page.click('#refreshCatalogBatchButton');
    await page.waitForFunction(() => document.querySelectorAll('#liveCatalogBatchSelect option:not([value=""])').length === 2);
    assert.equal(await page.locator('#liveCatalogBatchSelect option:not([value=""])').count(), 2, '刷新批次后下拉从单项补全为两项');
  } finally {
    if (browser) await browser.close().catch(() => {});
    service.agent.runtime.running = false;
    await service.shutdown();
  }
});

test('目录批次修复③：登录完成自动补读、并发串行不重叠、离页/切档迟到 context 不覆盖', async t => {
  const service = await startServer(0);
  const st = { ctxCalls: 0, readCalls: [] };
  installMockReaders(service, st);
  let activeCtx = 0, maxConcurrentCtx = 0;
  st.onContext = async () => {
    activeCtx += 1;
    maxConcurrentCtx = Math.max(maxConcurrentCtx, activeCtx);
    try {
      await new Promise(r => setTimeout(r, 120));
      if (service.agent.runtime.login !== 'ok') return { ok: false, auth: true, error: '尚未登录选课系统' };
      return { ok: true, context: { batches: BATCHES_FULL, campus: '2', campusName: '番禺（虚构）', currentBatchCode: 'B-PRE', hintType: 'XGXK', serverTime: '2026-12-28T10:00:00+08:00' } };
    } finally {
      activeCtx -= 1;
    }
  };
  let browser = null;
  try {
    const launched = await bootPage(t, service, '009903', '目录自动补读测试');
    if (!launched) { await service.shutdown(); return; }
    browser = launched.browser;
    const { page, base } = launched;
    service.agent.runtime.login = 'manual';
    service.agent.runtime.running = false;
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.activeProfileId);
    await page.click('#openCatalogsButton');
    await page.waitForSelector('#liveCatalogNotice.is-error');

    service.agent.runtime.running = true;
    service.agent.updateRuntime({ running: true, login: 'ok' });
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1' && document.querySelectorAll('#liveCatalogBatchSelect option:not([value=""])').length === 2, null, { timeout: 10000 });

    maxConcurrentCtx = 0;
    await page.evaluate(() => Promise.all([
      window.jnuWorkbench.loadCatalogLiveContext({ reason: 'manual', preserveSelection: true }),
      window.jnuWorkbench.loadCatalogLiveContext({ reason: 'manual', preserveSelection: true }),
      window.jnuWorkbench.loadCatalogLiveContext({ reason: 'manual', preserveSelection: true }),
    ]));
    assert.equal(maxConcurrentCtx, 1, `串行链保证最大并发上下文请求为 1，实际 ${maxConcurrentCtx}`);

    // 等服务端成功响应后再离页或切档，让旧结果在页面变化后送达。
    st.onContext = null;
    async function holdContext() {
      st.batchList = [{ ...BATCHES_FULL[0], code: 'LATE-CLOSED' }];
      let capture;
      const pending = new Promise(resolve => { capture = resolve; });
      await page.route('**/api/catalogs/context', capture, { times: 1 });
      const request = page.waitForRequest('**/api/catalogs/context');
      await page.evaluate(() => {
        window.pendingContext = window.jnuWorkbench.loadCatalogLiveContext({ reason: 'manual' });
      });
      await request;
      const route = await pending;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      assert.equal((await response.json()).context.currentBatchCode, 'LATE-CLOSED');
      return async () => {
        await route.fulfill({ response });
        const result = await page.evaluate(() => window.pendingContext);
        assert.equal(result.skipped, true, '迟到的成功响应应被跳过');
      };
    }

    const releaseAfterLeave = await holdContext();
    await page.click('[aria-controls="grabTasksPage"]');
    await releaseAfterLeave();
    assert.equal(await page.isHidden('#catalogPage'), true);
    assert.equal(await page.evaluate(() => window.jnuWorkbench.liveCatalogContext.currentBatchCode), 'B-PRE', '离页后迟到 context 不覆盖缓存');

    st.batchList = BATCHES_FULL;
    await page.click('#openCatalogsButton');
    await page.waitForSelector('#liveCatalogBatchSelect[data-context-ok="1"]');
    const releaseAfterSwitch = await holdContext();
    st.batchList = [BATCHES_FULL[1]];
    const newProfile = await httpJson(base, '/api/profiles', 'POST', { displayName: '切档后新档案', accountId: '009904' });
    const newPid = newProfile.body.profile.profileId;
    await page.waitForFunction(id => window.jnuWorkbench.state.activeProfileId === id, newPid);
    await releaseAfterSwitch();
    await page.waitForSelector('#liveCatalogBatchSelect[data-context-ok="1"]');
    assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.liveCatalogContext.batches.map(b => b.code)), ['B-MAIN']);
    assert.equal(await page.inputValue('#liveCatalogBatchSelect'), 'B-MAIN', '切档后只显示新档案自动读取的批次');
  } finally {
    if (browser) await browser.close().catch(() => {});
    service.agent.runtime.running = false;
    await service.shutdown();
  }
});

test('目录批次修复④：关闭重开后迟到的 read 不改新页面选择也不触发新页面批次刷新', async t => {
  const service = await startServer(0);
  const st = { ctxCalls: 0, readCalls: [], readDelayMs: 650, tag: 'OLD' };
  installMockReaders(service, st);
  let browser = null;
  try {
    const launched = await bootPage(t, service, '009906', '离页重开迟到读测试');
    if (!launched) { await service.shutdown(); return; }
    browser = launched.browser;
    const { page } = launched;
    const base = 'http://127.0.0.1:' + service.port;
    service.agent.runtime.login = 'ok';
    service.agent.runtime.running = true;
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.jnuWorkbench && window.jnuWorkbench.state?.activeProfileId);
    await page.click('#openCatalogsButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1');

    // 选第二批发起慢速 read，未返回前离开并立即重开目录页
    await page.selectOption('#liveCatalogBatchSelect', 'B-MAIN');
    await page.evaluate(() => {
      window.pendingRead = window.jnuWorkbench.readCatalogFromSchool();
    });
    await page.waitForTimeout(100);
    assert.equal(st.readCalls.length, 1, '慢速 read 已发出');
    await page.click('[aria-controls="grabTasksPage"]');
    await page.click('#openCatalogsButton');
    await page.waitForFunction(() => document.getElementById('liveCatalogBatchSelect').dataset.contextOk === '1');
    await page.selectOption('#liveCatalogBatchSelect', 'B-PRE'); // 用户在新页面手动选定第一批

    const selectedBefore = await page.evaluate(() => window.jnuWorkbench.selectedCatalogIds);
    const ctxCallsBeforeLateFinish = st.ctxCalls;

    // 等待旧 read 完成（已落盘属正常，但不能写新页面也不能触发新页面的 after-save 刷新）
    await page.evaluate(() => window.pendingRead);
    assert.deepEqual(await page.evaluate(() => window.jnuWorkbench.selectedCatalogIds), selectedBefore);
    const afterLate = await page.evaluate(() => ({
      batchVal: document.getElementById('liveCatalogBatchSelect').value,
      typeVal: document.getElementById('liveCatalogTypeSelect').value,
      noticeSource: document.getElementById('liveCatalogNotice').dataset.source,
      noticeText: document.getElementById('liveCatalogNotice').textContent,
      readBusy: window.jnuWorkbench._catalogReadInFlight,
    }));
    assert.equal(afterLate.batchVal, 'B-PRE', '新页面用户所选批次未被迟到 read 覆盖');
    assert.equal(st.ctxCalls, ctxCallsBeforeLateFinish, '迟到 read 完成后未对新页面触发 after-save 批次刷新');
    assert.notEqual(afterLate.noticeSource === 'read' && afterLate.noticeText.includes('B-MAIN') && afterLate.noticeText.includes('已保存'), true, '新页面行内提示未被旧页面的保存成功文案覆盖');
    assert.equal(afterLate.readBusy, false, '读取锁已释放，新页面仍可正常读取');
  } finally {
    if (browser) await browser.close().catch(() => {});
    service.agent.runtime.running = false;
    await service.shutdown();
  }
});

test('本期课表数据请求失败时不当作网络就绪，报错并保留原快照且回收监听器与弹页', async t => {
  const service = await startServer(0);
  const { agent } = service;
  const { store } = agent;
  let browser;
  try {
    const base = `http://127.0.0.1:${service.port}`;
    await httpJson(base, '/api/profiles', 'POST', { displayName: '课表请求失败保护测试', accountId: '009967' });
    browser = await launchEdge(t);
    if (!browser) return;
    const profileId = store.activeProfileId;
    const read = () => httpJson(base, '/api/selection-timetable', 'POST', { profileId });
    const school = await browser.newContext();
    const url = 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/curriculum.do';
    const entry = url.replace('curriculum.do', 'curriculavariable.do');
    const brokenApi = 'https://jwxk.jnu.edu.cn/xsxkapp/brokenBatch.do';
    const menu = '<div id="cvSchoolCourse">全校课程</div><aside style="position:fixed;right:0;top:40%;width:50px;background:#374055">' +
      '<style>aside button{display:block;width:50px;height:36px;color:black}</style>' +
      `<button>人</button><button title="我的课表" onclick="window.open('curriculum.do?from=menu')">▦</button><button>单</button><button>换</button><div>1 已选<br>课程</div></aside>`;
    const heads = '<tr><th>节次</th>' + [...'一二三四五六日'].map(day => '<th>周' + day + '</th>').join('') + '</tr>';
    const body = '<h1>我的课表</h1>2026-2027学年 第2学期 1-17周<table><thead>' + heads + '</thead><tbody id="rows">' +
      '<tr><td>1</td><td>残缺甲课-01<br>1-17周 1-2节<br>模拟楼甲<br>教师甲</td><td></td><td></td><td></td><td></td><td></td><td></td></tr></tbody></table>' +
      '<div>未安排时间课程</div><div>没有未安排时间的课表数据。。</div>' +
      '<script>setTimeout(() => { fetch(' + JSON.stringify(brokenApi) + ').catch(() => {}); }, 200)</script>';
    await school.route('**/*', async route => {
      const target = route.request().url();
      if (target === entry) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: menu });
      if (target === brokenApi) {
        await new Promise(resolve => setTimeout(resolve, 600));
        return route.abort('failed');
      }
      if (target !== url + '?from=menu') return route.abort();
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
    });
    agent.context = school;
    agent.page = await school.newPage();
    await agent.page.goto(entry);
    agent.keepBrowserOpen = true;
    agent.runtime.login = 'ok';
    const oldCode = agent.getSessionStudentCode;
    t.after(() => { agent.getSessionStudentCode = oldCode; });
    agent.getSessionStudentCode = async () => '009967';
    store.state.timetableSelectedCourses = [
      { courseName: '原有甲课', term: '2026-2027-2', teachingClassId: 'OLD-1', teachingPlace: '1-17周 星期一 第1节-第2节 旧楼甲' },
      { courseName: '原有乙课', term: '2026-2027-2', teachingClassId: 'OLD-2', teachingPlace: '1-17周 星期二 第3节-第4节 旧楼乙' },
    ];
    store.state.timetableAccountId = '009967';
    const beforeRef = store.state.timetableSelectedCourses;
    const baseListeners = ['request', 'requestfinished', 'requestfailed'].map(ev => school.listenerCount(ev));
    const result = await read();
    assert.equal(result.status, 409, '请求失败须返回 409 而非保存部分课表');
    assert.match(result.body.error || '', /请求失败|未能确认完整/);
    assert.equal(result.body.needsConfirmShrink, undefined, '请求失败直接报错，不走缩减覆盖确认');
    assert.equal(store.state.timetableSelectedCourses, beforeRef, '本地原快照引用不变');
    assert.deepEqual(['request', 'requestfinished', 'requestfailed'].map(ev => school.listenerCount(ev)), baseListeners, '失败后 context 监听器全部移除');
    assert.equal(school.pages().length, 1, '失败后本次新开的课表弹页已回收');
  } finally {
    await browser?.close();
    await service.shutdown();
  }
});

test('课表数据请求返回 HTTP 500 时不采信部分课块，成功重试后才清除失败记录', { timeout: 90_000 }, async t => {
  const service = await startServer(0);
  const { agent } = service;
  const { store } = agent;
  let browser;
  try {
    const base = `http://127.0.0.1:${service.port}`;
    await httpJson(base, '/api/profiles', 'POST', { displayName: '课表HTTP状态核验测试', accountId: '009968' });
    browser = await launchEdge(t);
    if (!browser) return;
    const profileId = store.activeProfileId;
    const read = () => httpJson(base, '/api/selection-timetable', 'POST', { profileId });
    const school = await browser.newContext();
    const url = 'https://jwxk.jnu.edu.cn/xsxkapp/sys/xsxkapp/*default/curriculum.do';
    const entry = url.replace('curriculum.do', 'curriculavariable.do');
    const dataApi = 'https://jwxk.jnu.edu.cn/xsxkapp/httpBatch.do';
    const menu = '<div id="cvSchoolCourse">全校课程</div><aside style="position:fixed;right:0;top:40%;width:50px;background:#374055">' +
      '<style>aside button{display:block;width:50px;height:36px;color:black}</style>' +
      `<button>人</button><button title="我的课表" onclick="window.open('curriculum.do?from=menu')">▦</button><button>单</button><button>换</button><div>1 已选<br>课程</div></aside>`;
    const heads = '<tr><th>节次</th>' + [...'一二三四五六日'].map(day => '<th>周' + day + '</th>').join('') + '</tr>';
    const row1 = '<tr><td>1</td><td>状态甲课-01<br>1-17周 1-2节<br>模拟楼甲<br>教师甲</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>';
    const row2 = '<tr><td>3</td><td></td><td>状态乙课-02<br>1-17周 3-4节<br>模拟楼乙<br>教师乙</td><td></td><td></td><td></td><td></td><td></td></tr>';
    const wrapBody = script => '<!doctype html><html><head><meta charset="utf-8"><script>' + script + '</script></head><body>' +
      '<h1>我的课表</h1>2026-2027学年 第2学期 1-17周<table><thead>' + heads + '</thead><tbody id="rows">' + row1 + '</tbody></table>' +
      '<div>未安排时间课程</div><div>没有未安排时间的课表数据。。</div></body></html>';
    const bodyAlways500 = wrapBody('setTimeout(() => { fetch(' + JSON.stringify(dataApi) + ').catch(() => {}); }, 100)');
    const bodyRetry = wrapBody('setTimeout(() => { fetch(' + JSON.stringify(dataApi) + ').catch(() => {})' +
      '.then(() => new Promise(r => setTimeout(r, 300))).then(() => fetch(' + JSON.stringify(dataApi) + '))' +
      '.then(r => r.json()).then(() => { document.getElementById("rows").insertAdjacentHTML("beforeend", ' + JSON.stringify(row2) + '); }); }, 100)');
    let mode = 'always500';
    let apiHits = 0;
    await school.route('**/*', async route => {
      const target = route.request().url();
      if (target === entry) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: menu });
      if (target === dataApi) {
        apiHits += 1;
        const fail = mode === 'always500' || apiHits === 1;
        await new Promise(resolve => setTimeout(resolve, 250));
        if (fail) return route.fulfill({ status: 500, contentType: 'application/json; charset=utf-8', body: '{"error":"server error"}' });
        return route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: '{"ok":true}' });
      }
      if (target !== url + '?from=menu') return route.abort();
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: mode === 'always500' ? bodyAlways500 : bodyRetry });
    });
    agent.context = school;
    agent.page = await school.newPage();
    await agent.page.goto(entry);
    agent.keepBrowserOpen = true;
    agent.runtime.login = 'ok';
    const oldCode = agent.getSessionStudentCode;
    t.after(() => { agent.getSessionStudentCode = oldCode; });
    agent.getSessionStudentCode = async () => '009968';
    store.state.timetableSelectedCourses = [];
    store.state.timetableCompleteTerm = '';
    const events = ['request', 'requestfinished', 'requestfailed', 'response'];
    const baseListeners = events.map(ev => school.listenerCount(ev));

    const failed = await read();
    assert.equal(apiHits, 1, '首次失败请求已实际发出并返回 500');
    assert.equal(failed.status, 409, 'HTTP 500 不得当作完成而保存页面保留的部分课块: ' + JSON.stringify(failed.body));
    assert.match(failed.body.error || '', /请求失败|未能确认完整/);
    assert.equal(failed.body.needsConfirmShrink, undefined, '请求失败直接报错，不走缩减确认');
    assert.deepEqual(store.state.timetableSelectedCourses, [], '首次读取遇 HTTP 500 也不写入部分课表');
    assert.deepEqual(events.map(ev => school.listenerCount(ev)), baseListeners, '失败后 context 全部请求与响应监听器移除');
    assert.equal(school.pages().length, 1, '失败后本次新课表弹页已回收');

    mode = 'retryOk';
    apiHits = 0;
    const retried = await read();
    assert.equal(retried.status, 200, retried.body.error);
    assert.equal(apiHits, 2, '第一次 500 后发起了第二次同 URL 请求');
    assert.deepEqual(store.state.timetableSelectedCourses.map(row => row.courseName).sort(), ['状态乙课', '状态甲课'].sort(), '同 URL 成功重试清除失败记录后才保存完整课表');
    assert.deepEqual(events.map(ev => school.listenerCount(ev)), baseListeners, '成功后 context 监听器同样全部回收');
  } finally {
    await browser?.close();
    await service.shutdown();
  }
});
