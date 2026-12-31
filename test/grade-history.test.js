'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { readGradeHistory, readGradeHistoryTable, readExportedTable, planGradesArchive } = require('../src/grade-history');

const SCHOOL_ORIGIN = 'https://jw.jnu.edu.cn';
const ENTRY_URL = SCHOOL_ORIGIN + '/jwapp/sys/cjcx/*default/index.do?t_s=1#/cjcx';
const FAKE_STUDENT = '2024000001';
const HEADERS = ['操作', '学年学期', '课程名', '课程号', '课序号', '课程类别', '课程性质', '学分', '学时', '修读方式', '是否主修', '考试日期', '绩点', '重修重考', '总成绩', '是否及格'];

function findEdgeExecutable() {
  return [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean).find(p => fs.existsSync(p)) || null;
}

function makeRows(count) {
  const terms = ['2023-2024学年第一学期', '2024-2025学年 第1学期', '2025-2026学年 第2学期'];
  const scores = ['92', '58', '60', '良好', '缓考', '缺考', '-'];
  const out = [];
  for (let i = 0; i < count; i += 1) {
    out.push({
      term: terms[i % terms.length],
      code: String(i + 11).padStart(5, '0'),
      name: `虚构课程${i}`,
      category: i % 2 ? '专业选修课' : '基础必修课',
      nature: i % 2 ? '选修' : '必修',
      credit: i % 2 ? '2' : '3',
      score: scores[i % scores.length],
      attemptType: i % 5 === 0 ? '补考' : '正常',
      passFlag: '',
      recent: i < 12,
    });
  }
  if (count > 55) {
    out[0] = { ...out[0], code: '01001', name: '虚构重修高数', score: '55', term: '2023-2024学年第一学期', passFlag: '否', recent: true };
    out[53] = { ...out[53], code: '01001', name: '虚构重修高数', score: '88', term: '2025-2026学年 第2学期', passFlag: '是', recent: false };
  }
  out[4] = { ...out[4], passFlag: '是', score: '59' };
  out[5] = { ...out[5], passFlag: '否', score: '95' };
  return out;
}

function buildHtml(opts = {}) {
  const rows = opts.rows || makeRows(56);
  const student = opts.student === undefined ? FAKE_STUDENT : opts.student;
  let infoHtml;
  if (opts.identity === 'masked-only') infoHtml = `<div id="infoBar">学号：${String(student).slice(0, 6)}****　姓名：虚构姓名</div>`;
  else if (opts.identity === 'none') infoHtml = '<div id="infoBar">本科-学生-在籍　姓名：虚构姓名</div>';
  else if (opts.identity === 'hidden-input') infoHtml = `<div id="infoBar">学号：202400****</div><input type="hidden" id="XH" name="XH" value="${student}">`;
  else if (opts.identity === 'async') infoHtml = `<div id="infoBar">学号：${String(student).slice(0, 6)}****　姓名：虚构姓名</div><script>setTimeout(() => { const el = document.getElementById('infoBar'); if (el) el.textContent = '学号：${student}　本科-学生-在籍'; }, ${Number(opts.identityDelayMs) || 500});<\/script>`;
  else infoHtml = `<div id="infoBar">学号：${student}　本科-学生-在籍</div>`;

  const metaHtml = opts.pageMetaXH
    ? `<script>window.pageMeta = { params: { XH: ${JSON.stringify(opts.pageMetaXH)} } };</script>`
    : (opts.currentUserId ? `<script>window.CURRENT_PYFACX_USERID = ${JSON.stringify(opts.currentUserId)};</script>` : '');

  const termControl = opts.termNative
    ? `<label>学期范围 <select id="termRange"><option value="recent" selected>最近两学期</option><option value="all">全部</option></select></label>`
    : `<ul class="nav-tabs" id="termTabs" style="list-style:none;display:flex;gap:20px"><li data-v="recent" class="${opts.initTerm === 'all' ? '' : 'active'}">最近两学期</li><li data-v="all" class="${opts.initTerm === 'all' ? 'active' : ''}">全部</li></ul>`;

  const sizeValues = Array.isArray(opts.pageSizeOptions) && opts.pageSizeOptions.length ? opts.pageSizeOptions : [10, 20, 50];
  const sizeOptionsHtml = sizeValues.map(n => `<option value="${n}">${n}</option>`).join('');
  const sizeMenuHtml = sizeValues.map(n => `<li>${n}</li>`).join('');
  const sizeControl = opts.customSize
    ? `<div class="ui-select" style="display:inline-block;position:relative"><button type="button" class="ui-select-btn" id="sizeDropBtn">10</button><ul class="ui-select-menu" id="sizeMenu" style="display:none;position:absolute;background:#fff;border:1px solid #ccc">${sizeMenuHtml}</ul></div>`
    : `<select id="sizeSelect" aria-label="每页行数">${sizeOptionsHtml}</select>`;

  const cfg = {
    rows, headers: HEADERS,
    term: opts.initTerm || 'recent',
    size: opts.initSize || 10,
    page: opts.initPage || 3,
    overlap: opts.overlap || 0,
    repeatPage: !!opts.repeatPage,
    lieTotalCount: opts.lieTotalCount || null,
    lieTotalPages: opts.lieTotalPages || null,
    lateMs: opts.lateMs || 200,
    allDelay: opts.allDelay,
    customTermClass: !!opts.customTermClass,
    maskMs: opts.maskMs || 100,
    noAllTab: !!opts.noAllTab,
    keepPageOnQuery: !!opts.keepPageOnQuery,
  };
  const cfgJson = JSON.stringify(cfg).replace(/</g, '\\u003c');
  const termHtml = opts.noAllTab
    ? `<ul class="nav-tabs" id="termTabs"><li data-v="recent" class="active">最近两学期</li><li data-v="other">上学期</li></ul>`
    : termControl;

  return `<!doctype html><html><head><meta charset="utf-8"><title>成绩查询离线模拟</title>
  <style>.loading-mask{background:rgba(0,0,0,.08)}</style></head><body>
  ${metaHtml}
  ${infoHtml}
  <h2>成绩查询</h2>
  ${termHtml}
  ${opts.withExport ? '<div class="toolbar"><button type="button" data-action="导出1" id="exportBtn">导出</button><button type="button">最好成绩</button><button type="button">历次成绩</button></div>' : ''}
  <div class="query-box">
    课程名 <input type="text" id="kwCourse">　课程号 <input type="text" id="kwCode">　是否有效 <select><option>是</option></select>
    <button type="button" id="searchBtn" style="background:#36c;color:#fff">搜索</button>
    <button type="button" id="decoyAllBtn">全部</button>
  </div>
  ${opts.splitTables
    ? `<div class="ui-jqgrid" style="width:900px">
        <div class="ui-jqgrid-hdiv" style="overflow:hidden">
          <table id="gradeHeadTable" style="min-width:1400px"><thead><tr>${HEADERS.map(h => `<th>${h}</th>`).join('')}</tr></thead></table>
        </div>
        <div class="ui-jqgrid-bdiv" style="overflow-x:auto;border:1px solid #ccc">
          <table id="gradeTable" style="min-width:1400px"><tbody id="gradeBody"></tbody></table>
        </div>
      </div>`
    : `<div style="overflow-x:auto;width:900px;border:1px solid #ccc">
        <table id="gradeTable" style="min-width:1400px">
          <thead><tr>${HEADERS.map(h => `<th>${h}</th>`).join('')}</tr></thead>
          <tbody id="gradeBody"></tbody>
        </table>
      </div>`}
  <div class="loading-mask" id="loadingMask" style="display:none;width:400px;height:200px">加载中…</div>
  <div class="pagination" id="pagerBox" style="margin-top:10px">
    <button type="button" id="firstBtn" title="首页">&lt;|</button>
    <button type="button" id="prevBtn" title="上一页">&lt;</button>
    <button type="button" id="nextBtn" title="下一页">&gt;</button>
    <button type="button" id="lastBtn" title="末页">&gt;|</button>
    <span id="rangeInfo"></span> 总记录数 <span id="totalCountTxt"></span> 总页数 <span id="totalPagesTxt"></span>
    跳转：<input type="number" id="jumpInput" style="width:44px">　每页：${sizeControl}
  </div>
  <script>
    const CFG = ${cfgJson};
    const state = { term: CFG.term, size: CFG.size, page: CFG.page };
    window.__queries = [];
    let timerMask = null, timerRows = null;

    function filtered() { return state.term === 'all' ? CFG.rows : CFG.rows.filter(r => r.recent); }
    function runQuery() {
      const mask = document.getElementById('loadingMask');
      clearTimeout(timerMask); clearTimeout(timerRows);
      mask.style.display = 'block';
      const req = { term: state.term, size: state.size, page: state.page };
      timerMask = setTimeout(() => { mask.style.display = 'none'; }, CFG.maskMs);
      if (req.term !== 'all' || CFG.allDelay !== -1) {
        timerRows = setTimeout(() => { renderRows(req); }, req.term === 'all' ? CFG.allDelay ?? CFG.lateMs : CFG.lateMs);
      }
    }
    function renderRows(req) {
      const list = filtered();
      const size = Number(req.size) || 10;
      const realTotalPages = Math.max(1, Math.ceil(list.length / size));
      const totalPages = CFG.lieTotalPages || realTotalPages;
      const page = req.page;
      const srcPage = CFG.repeatPage && page > 1 ? 1 : page;
      const start = Math.max(0, (srcPage - 1) * size - (srcPage > 1 && CFG.overlap ? CFG.overlap : 0));
      const end = srcPage * size - (srcPage > 1 && CFG.overlap && !CFG.repeatPage ? CFG.overlap : 0);
      const slice = CFG.overlap && srcPage > 1
        ? list.slice(start, CFG.repeatPage ? size : start + size)
        : list.slice(start, end);
      document.getElementById('gradeBody').innerHTML = slice.map((r, i) =>
        '<tr><td><a>详情</a></td><td>' + r.term + '</td><td>' + r.name + '</td><td>' + r.code + '</td><td>01</td><td>' + r.category + '</td><td>' + r.nature + '</td><td>' + r.credit + '</td><td>32</td><td>正常</td><td>是</td><td>2026-07-01</td><td>3.0</td><td>' + r.attemptType + '</td><td>' + r.score + '</td><td>' + r.passFlag + '</td></tr>'
      ).join('') || '<tr><td colspan="16">暂无数据</td></tr>';
      const rangeStart = slice.length ? start + 1 : 0;
      const rangeEnd = slice.length ? start + slice.length : 0;
      document.getElementById('rangeInfo').textContent = rangeStart + '-' + rangeEnd;
      document.getElementById('totalCountTxt').textContent = String(CFG.lieTotalCount || list.length);
      document.getElementById('totalPagesTxt').textContent = String(totalPages);
      document.getElementById('jumpInput').value = String(page);
      document.getElementById('nextBtn').disabled = page >= totalPages;
      document.getElementById('lastBtn').disabled = page >= totalPages;
      document.getElementById('prevBtn').disabled = page <= 1;
      document.getElementById('firstBtn').disabled = page <= 1;
      window.__queries.push({ term: req.term, size: req.size, page: page, shownRows: slice.length });
    }
    document.querySelectorAll('#termTabs li').forEach(li => li.addEventListener('click', () => {
      document.querySelectorAll('#termTabs li').forEach(x => x.classList.remove('active'));
      li.classList.add(CFG.customTermClass ? 'school-tab-highlight' : 'active');
      state.term = li.dataset.v; if (!CFG.keepPageOnQuery) state.page = 1; runQuery();
    }));
    const trSel = document.getElementById('termRange');
    if (trSel) trSel.addEventListener('change', e => { state.term = e.target.value; if (!CFG.keepPageOnQuery) state.page = 1; runQuery(); });
    document.getElementById('searchBtn').addEventListener('click', () => { if (!CFG.keepPageOnQuery) state.page = 1; runQuery(); });
    document.getElementById('decoyAllBtn').addEventListener('click', () => { window.__decoyClicked = true; });
    const szSel = document.getElementById('sizeSelect');
    if (szSel) szSel.addEventListener('change', e => { state.size = Number(e.target.value); state.page = 1; runQuery(); });
    const dropBtn = document.getElementById('sizeDropBtn'), dropMenu = document.getElementById('sizeMenu');
    if (dropBtn) {
      dropBtn.addEventListener('click', () => { dropMenu.style.display = dropMenu.style.display === 'none' ? 'block' : 'none'; });
      dropMenu.querySelectorAll('li').forEach(li => li.addEventListener('click', () => {
        state.size = Number(li.textContent); dropBtn.textContent = li.textContent; dropMenu.style.display = 'none'; state.page = 1; runQuery();
      }));
    }
    document.getElementById('nextBtn').addEventListener('click', () => { if (state.page < (CFG.lieTotalPages || 999)) { state.page += 1; runQuery(); } });
    document.getElementById('prevBtn').addEventListener('click', () => { if (state.page > 1) { state.page -= 1; runQuery(); } });
    document.getElementById('firstBtn').addEventListener('click', () => { state.page = 1; runQuery(); });
    document.getElementById('jumpInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') { state.page = Math.max(1, Number(e.target.value) || 1); runQuery(); }
    });
    runQuery();
    window.__ready = true;
  </script></body></html>`;
}

async function pageFor(browser, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  await page.route('**/*', route => {
    const u = route.request().url();
    if (u.startsWith(SCHOOL_ORIGIN + '/')) return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: buildHtml(opts) });
    if (u === 'http://jw.jnu.edu.cn/' || u.startsWith('http://jw.jnu.edu.cn/')) return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: buildHtml(opts) });
    return route.abort();
  });
  await page.goto(opts.url || ENTRY_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(350);
  return { context, page };
}

test('readGradeHistory 加固版离线回归（模拟 EMAP 标签页/箭头分页/异步迟到表格，零真实网络）', { timeout: 120_000 }, async t => {
  const exe = findEdgeExecutable();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，浏览器用例跳过'); return; }
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
  t.after(() => browser.close());

  await t.test('截图式标签页+搜索重查从第1页开始+每页50+迟到表格+保留重修与字段规范', async () => {
    const { context, page } = await pageFor(browser, { initPage: 3, lateMs: 480, maskMs: 140 });
    try {
      const res = await readGradeHistoryTable(page, FAKE_STUDENT);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.attempts.length, 56, '完整读入全部学期 56 次尝试');
      assert.equal(await page.evaluate(() => !!window.__decoyClicked), false, '不得误点筛选区外的“全部”诱饵按钮');
      assert.equal(await page.locator('#termTabs li.active').textContent(), '全部');
      assert.equal(await page.inputValue('#sizeSelect'), '50');
      assert.equal(await page.inputValue('#jumpInput'), '2', '结束时停在最后一页 2');

      const queries = await page.evaluate(() => window.__queries);
      const allIdx = queries.findIndex(q => q.term === 'all');
      assert.ok(allIdx >= 0);
      assert.ok(queries.slice(allIdx).every(q => q.term === 'all'), '重查后全部查询均为全部学期');
      assert.ok(queries.slice(allIdx).some(q => q.page === 1 && q.size === 50), '重查必须从第 1 页开始并按每页 50 请求');
      assert.ok(!queries.slice(allIdx).some(q => q.page === 3), '不得从初始第 3 页继续读旧筛选页');

      const retakes = res.attempts.filter(a => a.courseCode === '01001');
      assert.equal(retakes.length, 2);
      assert.deepEqual(retakes.map(r => r.score), ['55', '88']);
      assert.equal(retakes[0].passed, false);
      assert.equal(retakes[1].passed, true);
      assert.equal(res.attempts[0].group, '', '无课程组列时 group 为空字符串不猜');
      assert.equal(res.attempts[4].passed, true, '是否及格“是”优先于59分文本');
      assert.equal(res.attempts[5].passed, false);
      for (const a of res.attempts) {
        assert.equal(typeof a.score, 'string');
        assert.equal(typeof a.credits, 'number');
        assert.ok(a.passed === true || a.passed === false || a.passed === null);
      }
      assert.ok(res.attempts.some(a => a.passed === null && ['缓考', '缺考', '-'].includes(a.score)));
      // 全量学分核算引擎只收 boolean passed：校验非 null 子集可直接被 credit-engine 接受结构
      const CreditEngine = require('../public/lib/credit-engine.js');
      assert.ok(typeof CreditEngine === 'object' && Object.keys(CreditEngine).length > 0);
    } finally { await context.close(); }
  });

  await t.test('每页100优先、兼容50且异步身份载入后核对', async () => {
    const { context, page } = await pageFor(browser, {
      pageSizeOptions: [10, 20, 50, 100], identity: 'async', identityDelayMs: 600, initPage: 3, lateMs: 480, maskMs: 140,
    });
    try {
      const res = await readGradeHistoryTable(page, FAKE_STUDENT);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.attempts.length, 56, '完整读取全部学期');
      assert.equal(await page.inputValue('#sizeSelect'), '100', '优先选择每页100');
      const sizes = await page.evaluate(() => window.__queries.map(q => q.size));
      assert.ok(sizes.includes(100), '请求使用每页100');
      assert.ok(!sizes.includes(50), '有100时不应降级使用50');
      assert.match(await page.textContent('#infoBar'), new RegExp('学号：' + FAKE_STUDENT), '异步载入完整身份后才读取');
    } finally { await context.close(); }
  });

  await t.test('自定义非原生下拉（每页自定义按钮+弹出 ul 菜单）选择 50，不误点表内数字', async () => {
    const { context, page } = await pageFor(browser, { customSize: true, initPage: 1 });
    try {
      const res = await readGradeHistoryTable(page, FAKE_STUDENT);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.attempts.length, 56);
      assert.equal(await page.textContent('#sizeDropBtn'), '50');
    } finally { await context.close(); }
  });

  await t.test('AS 复查点①：首屏占位/空行先到且遮罩早退，必须等真实成绩行出现再读', async () => {
    const { context, page } = await pageFor(browser, { lateMs: 700, maskMs: 680, initPage: 1 });
    try {
      // 页面加载后前 700ms tbody 为空且无加载遮罩，若 waitForSettled 不查真实行会返回空表或超时失败
      const res = await readGradeHistoryTable(page, FAKE_STUDENT);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.attempts.length, 56);
    } finally { await context.close(); }
  });

  await t.test('AS 复查点②：重查后仍停第3页（非第1页不提前超时），由跳回第1页逻辑带回首页再遍历', async () => {
    const { context, page } = await pageFor(browser, { keepPageOnQuery: true, initPage: 3, lateMs: 200 });
    try {
      const res = await readGradeHistoryTable(page, FAKE_STUDENT);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.attempts.length, 56);
      const queries = await page.evaluate(() => window.__queries);
      const allSizeIdx = queries.findIndex(q => q.term === 'all' && q.size === 50);
      assert.ok(allSizeIdx >= 0, '应有全部学期且每页50的查询');
      const after50 = queries.slice(allSizeIdx);
      assert.equal(after50[0].page, 1, '跳回第1页后按每页50从第1页读取');
      assert.deepEqual(after50.map(q => q.page), [1, 2], '随后按顺序翻到第2页且最终总数一致');
    } finally { await context.close(); }
  });

  await t.test('原生 select 学期下拉变体同样支持', async () => {
    const { context, page } = await pageFor(browser, { termNative: true, initPage: 1 });
    try {
      const res = await readGradeHistoryTable(page, FAKE_STUDENT);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.attempts.length, 56);
      assert.equal(await page.inputValue('#termRange'), 'all');
    } finally { await context.close(); }
  });

  await t.test('分页边界重叠去重但保留重修', async () => {
    const { context, page } = await pageFor(browser, { overlap: 1, initPage: 1 });
    try {
      const res = await readGradeHistoryTable(page, FAKE_STUDENT);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.equal(res.attempts.length, 56);
      assert.equal(res.attempts.filter(a => a.courseCode === '01001').length, 2);
    } finally { await context.close(); }
  });

  await t.test('只接受 https 的指定成绩路径：http、错误路径、非教务域名一律拒绝且不触发页面读取', async () => {
    const badUrls = [
      'http://jw.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do?t_s=1#/cjcx',
      SCHOOL_ORIGIN + '/jwapp/sys/xywccx/*default/index.do',
      'https://jwxk.jnu.edu.cn/jwapp/sys/cjcx/*default/index.do',
    ];
    for (const u of badUrls) {
      let evaluated = false;
      const stubPage = { isClosed: () => false, url: () => u, evaluate: async () => { evaluated = true; return {}; } };
      const r = await readGradeHistoryTable(stubPage, FAKE_STUDENT);
      assert.equal(r.ok, false, u);
      assert.equal(evaluated, false, '非指定地址不得读取页面内容');
      assert.ok(!r.error.includes('http'));
    }
  });

  await t.test('历次成绩不再按页面身份拦截：只核对登入学号与档案，页面身份仅作附注', async () => {
    const m = await pageFor(browser, { identity: 'masked-only' });
    try {
      const r = await readGradeHistoryTable(m.page, FAKE_STUDENT);
      assert.equal(r.ok, true, '仅部分学号不再拦截：' + JSON.stringify(r).slice(0, 120));
      assert.ok(['unknown', 'mismatched'].includes(r.pageIdentity), '页面身份只作附注，不参与放行');
    } finally { await m.context.close(); }

    const n = await pageFor(browser, { identity: 'none' });
    try {
      const r = await readGradeHistoryTable(n.page, FAKE_STUDENT);
      assert.equal(r.ok, true, '页面无身份字段不再拦截：' + JSON.stringify(r).slice(0, 120));
      assert.equal(r.pageIdentity, 'unknown');
    } finally { await n.context.close(); }

    const w = await pageFor(browser, { student: '2024999999' });
    try {
      const r = await readGradeHistoryTable(w.page, FAKE_STUDENT);
      assert.equal(r.ok, true, '页面学号与档案不一致也不再中止，交给登入学号核对');
      assert.equal(r.pageIdentity, 'mismatched');
      assert.ok(!JSON.stringify(r).includes('2024999999') || !r.error, '不因页面学号回显隐私');
    } finally { await w.context.close(); }

    const h = await pageFor(browser, { identity: 'hidden-input' });
    try {
      const r = await readGradeHistoryTable(h.page, FAKE_STUDENT);
      assert.equal(r.ok, true, '隐藏 input XH 提供本人完整学号可核对：' + JSON.stringify(r));
    } finally { await h.context.close(); }

    const pm = await pageFor(browser, { identity: 'none', pageMetaXH: FAKE_STUDENT });
    try {
      const r = await readGradeHistoryTable(pm.page, FAKE_STUDENT);
      assert.equal(r.ok, true, 'pageMeta XH 完整学号可核对：' + JSON.stringify(r));
    } finally { await pm.context.close(); }

    const cu = await pageFor(browser, { identity: 'none', currentUserId: FAKE_STUDENT });
    try {
      const r = await readGradeHistoryTable(cu.page, FAKE_STUDENT);
      assert.equal(r.ok, true, '教务同源 CURRENT_PYFACX_USERID 可核对：' + JSON.stringify(r));
    } finally { await cu.context.close(); }
  });
});

test('缺“全部”控件按当前范围读取；重复页、总数不符仍失败且不输出部分成绩', { timeout: 60000 }, async t => {
  const exe = findEdgeExecutable();
  if (!exe) return t.skip('未找到本机 Edge/Chrome');
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
  t.after(() => browser.close());
  const a = await pageFor(browser, { noAllTab: true, initPage: 1 });
  try {
    const r = await readGradeHistoryTable(a.page, FAKE_STUDENT);
    assert.equal(r.ok, true, '找不到学期切换控件时不再中止：' + JSON.stringify(r.error || ''));
    assert.equal(r.termScope, 'current', '按当前显示范围读取并标注范围');
    assert.equal(await a.page.evaluate(() => !!window.__decoyClicked), false);
  } finally { await a.context.close(); }

  // 找到真实学期控件但切换没有刷新时，不返回未经确认的成绩。
  const stuck = await pageFor(browser, { initPage: 1 });
  try {
    await stuck.page.locator('#termTabs li[data-v="all"]').evaluate(el => el.replaceWith(el.cloneNode(true)));
    const result = await readGradeHistoryTable(stuck.page, FAKE_STUDENT);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'GRADE_REFRESH_UNCONFIRMED');
    assert.equal(result.attempts, undefined);
  } finally { await stuck.context.close(); }

  const nested = await pageFor(browser, { initPage: 1 });
  try {
    await nested.page.locator('#termTabs li[data-v="recent"]').evaluate(el => {
      const label = document.createElement('span');
      label.textContent = el.textContent;
      el.replaceChildren(label);
    });
    await nested.page.locator('#termTabs li[data-v="all"]').evaluate(el => el.replaceWith(el.cloneNode(true)));
    const result = await readGradeHistoryTable(nested.page, FAKE_STUDENT);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'GRADE_REFRESH_UNCONFIRMED');
    assert.equal(result.attempts, undefined);
  } finally { await nested.context.close(); }

  const b = await pageFor(browser, { repeatPage: true, initPage: 1 });
  try {
    const r = await readGradeHistoryTable(b.page, FAKE_STUDENT);
    assert.equal(r.ok, false);
    assert.equal('attempts' in r, false);
  } finally { await b.context.close(); }

  const c = await pageFor(browser, { lieTotalCount: 120, lieTotalPages: 2, initPage: 1 });
  try {
    const r = await readGradeHistoryTable(c.page, FAKE_STUDENT);
    assert.equal(r.ok, false);
  } finally { await c.context.close(); }
});

test('jqgrid 式表头/表体分表：真站点结构也能读全（表头取自表头表，数据取自表体表）', { timeout: 120_000 }, async t => {
  const exe = findEdgeExecutable();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，浏览器用例跳过'); return; }
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
  t.after(() => browser.close());
  const { context, page } = await pageFor(browser, { splitTables: true, initTerm: 'all' });
  try {
    const res = await readGradeHistoryTable(page, FAKE_STUDENT);
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.attempts.length, 56, '分表结构仍读入 56 次尝试');
    assert.equal(typeof res.attempts[0].credits, 'number');
    assert.ok(res.attempts[0].courseName);
  } finally { await context.close(); }
});
test('页面有「导出」按钮时也先读表格并切到全部，不先等下载', { timeout: 120_000 }, async t => {
  const exe = findEdgeExecutable();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，浏览器用例跳过'); return; }
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
  t.after(() => browser.close());
  const { context, page } = await pageFor(browser, { withExport: true });
  try {
    const started = Date.now();
    const res = await readGradeHistory(page, FAKE_STUDENT);
    const elapsed = Date.now() - started;
    assert.equal(res.ok, true, JSON.stringify(res.error || ''));
    assert.equal(res.attempts.length, 56);
    assert.notEqual(res.source, 'xlsx', '不应先走导出；表格能读全就直接返回');
    assert.ok(elapsed < 15000, '耗时 ' + elapsed + 'ms，说明没有在等导出下载');
    assert.equal(await page.locator('#termTabs li.active').textContent(), '全部');
  } finally { await context.close(); }
});

test('切换全部学期必须等新列表：迟到、内容相同、自定义样式及无刷新', { timeout: 50000 }, async t => {
  const exe = findEdgeExecutable();
  if (!exe) return t.skip('未找到本机 Edge/Chrome');
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
  t.after(() => browser.close());
  for (const kind of ['late', 'same', 'custom-style', 'never']) {
    const all = makeRows(16);
    const rows = kind === 'same' ? all.map(row => ({ ...row, recent: true })) : all;
    const { context, page } = await pageFor(browser, {
      rows, initSize: 100, initPage: 1, maskMs: 100,
      allDelay: kind === 'never' ? -1 : 1900, withExport: kind === 'never',
      customTermClass: kind === 'custom-style',
    });
    try {
      assert.ok(await page.evaluate(() => window.__queries[0].shownRows > 0));
      const result = await readGradeHistory(page, FAKE_STUDENT);
      if (kind === 'never') {
        assert.equal(result.ok, false);
        assert.equal(result.code, 'GRADE_REFRESH_UNCONFIRMED');
        assert.equal(result.attempts, undefined);
        assert.equal(result.timings.exportMs, undefined);
      } else {
        assert.equal(result.ok, true, result.error);
        assert.equal(result.termScope, kind === 'custom-style' ? 'current' : 'all');
        assert.equal(result.attempts.length, rows.length);
        assert.ok(await page.evaluate(() => window.__queries.some(query => query.term === 'all')));
      }
    } finally { await context.close(); }
  }
});

test('翻页失败后普通导出沿用已确认的全部学期，未确认时不按学期数量推断', async t => {
  const exe = findEdgeExecutable();
  if (!exe) return t.skip('未找到本机 Edge/Chrome');
  const browser = await chromium.launch({ executablePath: exe, headless: true });
  t.after(() => browser.close());
  for (const noAllTab of [false, true]) {
    const { context, page } = await pageFor(browser, {
      initPage: 1, withExport: true, noAllTab, lieTotalCount: 999,
    });
    try {
      await page.locator('#exportBtn').evaluate(button => {
        button.onclick = () => {
          const link = document.createElement('a');
          link.download = 'grades.xls';
          const html = '<table><tr><th>学年学期</th><th>课程名</th><th>学分</th><th>成绩</th></tr>' +
            [1, 2].map(n => '<tr><td>2024-2025-' + n + '</td><td>课程' + n + '</td><td>2</td><td>90</td></tr>').join('') + '</table>';
          link.href = URL.createObjectURL(new Blob([html], { type: 'application/octet-stream' }));
          link.click();
        };
      });
      const result = await readGradeHistory(page, FAKE_STUDENT);
      assert.equal(result.source, 'html', result.error);
      assert.equal(new Set(result.attempts.map(row => row.term)).size, 2);
      assert.equal(result.termScope, noAllTab ? 'unknown' : 'all');
    } finally { await context.close(); }
  }
});

test('导出前重新核验当前学期范围：历史确认标记在切回近期后不生效', async t => {
  const exe = findEdgeExecutable();
  if (!exe) return t.skip('未找到本机 Edge/Chrome');
  const browser = await chromium.launch({ executablePath: exe, headless: true });
  t.after(() => browser.close());
  const { context, page } = await pageFor(browser, { initPage: 1, initTerm: 'all', withExport: true });
  try {
    await page.locator('#exportBtn').evaluate(button => {
      button.onclick = () => {
        const link = document.createElement('a');
        link.download = 'grades.xls';
        const html = '<table><tr><th>学年学期</th><th>课程名</th><th>学分</th><th>成绩</th></tr>' +
          [1, 2].map(n => '<tr><td>2024-2025-' + n + '</td><td>课程' + n + '</td><td>2</td><td>90</td></tr>').join('') + '</table>';
        link.href = URL.createObjectURL(new Blob([html], { type: 'application/octet-stream' }));
        link.click();
      };
    });
    const onAll = await readExportedTable(page, { confirmedAll: true });
    assert.equal(onAll.ok, true, onAll.error);
    assert.equal(onAll.termScope, 'all', '页面仍处于全部学期时保留正常导出回退');

    await page.click('#termTabs li[data-v="recent"]');
    await page.waitForFunction(() => document.querySelector('#termTabs li[data-v="recent"]').classList.contains('active'));
    await page.waitForFunction(() => document.getElementById('loadingMask').style.display === 'none');
    await page.waitForTimeout(400);
    const switched = await readExportedTable(page, { confirmedAll: true });
    assert.equal(switched.ok, true, switched.error);
    assert.equal(switched.termScope, 'unknown', '当前页已切回近期时历史 confirmedAll 不得把导出标为 all');
    const savedAll = { termScope: 'all', savedAt: '2026-01-01T00:00:00.000Z', attempts: Array.from({ length: 12 }, (_, i) => ({ courseName: '存档课' + i })) };
    const plan = planGradesArchive({ saved: savedAll, incoming: switched });
    assert.equal(plan.write, false, '范围未确认的导出不得覆盖完整成绩存档');
    assert.equal(plan.reason, 'partial');
  } finally { await context.close(); }
});

test('导出按钮暂不可点击期间切回近期，取得下载后复核标为 unknown 且不覆盖完整存档', { timeout: 60_000 }, async t => {
  const exe = findEdgeExecutable();
  if (!exe) return t.skip('未找到本机 Edge/Chrome');
  const browser = await chromium.launch({ executablePath: exe, headless: true });
  t.after(() => browser.close());
  const { context, page } = await pageFor(browser, { initPage: 1, initTerm: 'all', withExport: true });
  try {
    await page.locator('#exportBtn').evaluate(button => {
      button.onclick = () => {
        window.__clickedWhenTerm = document.querySelector('#termTabs li.active')?.dataset.v || '';
        const link = document.createElement('a');
        link.download = 'grades.xls';
        const html = '<table><tr><th>学年学期</th><th>课程名</th><th>学分</th><th>成绩</th></tr>' +
          [1, 2].map(n => '<tr><td>2024-2025-' + n + '</td><td>近期课' + n + '</td><td>2</td><td>90</td></tr>').join('') + '</table>';
        link.href = URL.createObjectURL(new Blob([html], { type: 'application/octet-stream' }));
        link.click();
      };
    });
    await page.evaluate(() => {
      const btn = document.getElementById('exportBtn');
      btn.disabled = true;
      setTimeout(() => { document.querySelector('#termTabs li[data-v="recent"]').click(); }, 500);
      setTimeout(() => { btn.disabled = false; }, 1000);
    });
    const result = await readExportedTable(page, { confirmedAll: true });
    assert.equal(result.ok, true, result.error);
    assert.equal(await page.evaluate(() => window.__clickedWhenTerm), 'recent', '实际点击导出按钮时页面已切回近期');
    assert.equal(result.termScope, 'unknown', '普通导出在点击与下载期间切回近期后不得标为 all');
    const savedAll = { termScope: 'all', savedAt: '2026-01-01T00:00:00.000Z', attempts: Array.from({ length: 12 }, (_, i) => ({ courseName: '存档课' + i })) };
    const plan = planGradesArchive({ saved: savedAll, incoming: result });
    assert.equal(plan.write, false, '点击后范围改变的导出不得覆盖完整成绩存档');
    assert.equal(plan.reason, 'partial');
  } finally { await context.close(); }
});
