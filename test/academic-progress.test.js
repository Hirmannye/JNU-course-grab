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
  assert.equal((await post('/api/grade-history', { profileId })).status, 409);
  assert.equal((await post('/api/academic-login', { profileId: 'other' })).status, 409);
  const context = await browser.newContext();
  const launch = t.mock.method(chromium, 'launchPersistentContext', async () => context);
  t.mock.method(agent, 'findBrowser', () => ({ executablePath, label: 'Edge' }));
  const calls = [];
  let plans = [{ PYFADM: 'P1', BYNJDM: '2030' }];
  const loginUrl = 'https://icas.jnu.edu.cn/cas/login';
  const openedUrls = [];
  let omitSummaryTime = false;
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.isNavigationRequest()) openedUrls.push(url.href);
    if (url.href === loginUrl) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<input type="password"><button>登录</button>' });
    if (url.hostname === 'jwxk.jnu.edu.cn') return route.fulfill({ contentType: 'text/html', body: '<div id="cvSchoolCourse"></div>' });
    if (url.hostname !== 'jw.jnu.edu.cn') return route.abort();
    if (url.pathname === '/') return route.abort();
    if (url.pathname.includes('/cjcx/')) return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
      `<div>学号：009955</div>
       <label>学期范围<select id="termRange"><option>最近两学期</option><option>全部</option></select></label>
       <table><thead><tr><th>学年学期</th><th>课程号</th><th>课程名</th><th>学分</th><th>总成绩</th></tr></thead>
       <tbody><tr><td>2025-2026学年 第2学期</td><td>0001</td><td>虚构课程</td><td>2</td><td>78</td></tr></tbody></table>
       <div class="pagination">第 1/1 页 共 1 条<select aria-label="每页行数"><option>10</option><option>50</option></select></div>
       <script>document.querySelector('#termRange').addEventListener('change', () => {
         const body = document.querySelector('tbody');
         body.replaceWith(body.cloneNode(true));
       });</script>` });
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
      cxscfa: [{ WCXF: '81.5', YQXF: '160', XM: '虚构姓名', ...(omitSummaryTime ? {} : { CZSJ: '2026-12-20 12:00:00' }) }],
      cxscfakz: [
        { KZH: '01', FKZH: -1, KZM: '基础', YQXF: 50, WCXF: 0, XKXF: 88, KCXZDM_DISPLAY: ' ', KCXZ: ' 必修 ', KXKCS: '3' },
        { KZH: '02', FKZH: '01', KZM: '子类', WCXF: 15, KCXZDM_DISPLAY: '选修', KCXZ: '必修', KXKCS: '-1' },
        { KZH: '03', FKZH: '01', KZM: '选修池', WCXF: 0, KCXZDM_DISPLAY: ['必修'], KCXZ: '1' },
      ],
      cxfakzyxxfgj: [{ XKXF: params.KZH ? '' : '12' }],
      // 同号保留后续通过结果，分页总数以有效值为准。
      cxsxkqk: params.KZH === '01' ? { rows: [
        { KCH: '0001', KCM: '虚构课程', XF: '2', SFTG_DISPLAY: '未通过' },
        { KCH: '0001', KCM: '虚构课程', XF: '2', SFTG_DISPLAY: '已通过' },
        { KCH: '0001', KCM: '另一门课', XF: '2', SFTG_DISPLAY: '方案池' },
        { KCH: '0003', KCM: '重修课程', XF: '1', SFTG_DISPLAY: '已选' },
        { KCH: '0003', KCM: '重修课程', XF: '1', SFTG_DISPLAY: '不及格' },
        { KCH: '0002', KCM: '方案池课程', XF: '', SFTG_DISPLAY: '方案池' },
      ], totalCount: null, extParams: { totalSize: 8 } } : (params.KZH === '03' ? { rows: [
        { KCH: '0004', KCM: '选修甲', XF: '1.5', SFTG_DISPLAY: '通过' },
        { KCH: '0005', KCM: '选修乙', XF: '2', SFTG: '是' },
        { KCH: '0006', KCM: '方案候选', XF: '1', SFTG: 3 },
        { KCH: '0007', KCM: '补考课', XF: '1', SFTG_DISPLAY: '未通过', SFTG: '是' },
        { KCH: '0008', KCM: '异常状态', XF: '1', SFTG_DISPLAY: ['已通过'] },
        { KCH: ['0006'], KCM: '异常课号', XF: '1', SFTG_DISPLAY: '已通过' },
      ], totalCount: 6 } : undefined),
    };
    const entry = data[action];
    return route.fulfill({ json: { datas: { [action]: Array.isArray(entry) ? { rows: entry } : entry } } });
  });
  const opened = context.waitForEvent('page', { timeout: 5000 });
  assert.equal((await post('/api/academic-login', { profileId })).status, 200);
  const school = await opened;
  await school.waitForURL(loginUrl, { timeout: 15000 });
  assert.deepEqual(openedUrls, [loginUrl]);
  assert.equal(agent.running, false);
  assert.notEqual(agent.runtime.login, 'ok');
  await post('/api/login', { profileId });
  assert.equal(context.pages().length, 1);
  await school.setContent('<p>您已经成功登录统一身份认证系统</p><a href="/cas/logout">注销</a>');
  assert.ok(await agent.waitForLogin(4000, () => true));
  const standalone = await (await post('/api/grade-history', { profileId })).json();
  assert.equal(standalone.ok, true, standalone.error);
  await context.pages()[1].close();
  const result = await (await query()).json();
  assert.equal(result.ok, true, '统一认证后可直接读取学业进度');
  assert.equal(openedUrls.some(url => url.startsWith('https://jwxk.') || url === 'https://jw.jnu.edu.cn/'), false);
  const academic = context.pages()[1];
  const address = new URL(academic.url());
  assert.equal(address.origin + address.pathname + address.hash, 'https://jw.jnu.edu.cn/jwapp/sys/xywccx/*default/index.do#/xywccx');
  assert.equal(launch.mock.callCount(), 1);
  const readCredits = () => post('/api/term-credits', { profileId });
  assert.equal((await readCredits()).status, 409);
  assert.equal(school.url(), 'https://jwxk.jnu.edu.cn/');
  await school.evaluate(() => sessionStorage.setItem('studentInfo', JSON.stringify({ code: '009955' })));
  const schoolTerm = '2026-2027学年 第2学期';
  const header = async text => {
    await school.locator('#cvSchoolCourse').evaluate((el, value) => { el.innerText = value; }, schoolTerm + ' 1-17周 ' + text);
    return (await readCredits()).json();
  };
  assert.deepEqual(await header('本学期最高选课学分：22 本学期最高选课学分：0.0'), {
    ok: true, creditTerm: schoolTerm, termCreditLimit: 22, termCredits: null, limits: [22, 0],
  });
  assert.deepEqual(await header('番禺校区 切换 本学期最高选课学分： 24.5 本学期已选学分: 0.0'), {
    ok: true, creditTerm: schoolTerm, termCreditLimit: 24.5, termCredits: 0, limits: [24.5],
  });
  assert.equal((await header('本学期最高选课学分：22 本学期最高选课学分：3.5')).termCreditLimit, null);
  assert.deepEqual(await header('本学期主修最高选课学分：22 本学期主修已选学分：0.0'), {
    ok: true, creditTerm: schoolTerm, termCreditLimit: 22, termCredits: 0, limits: [22],
  });
  assert.deepEqual(await header('本学期 主修 最高选课学分 ： 24.5 本学期 主修 已选学分 ： 3.5'), {
    ok: true, creditTerm: schoolTerm, termCreditLimit: 24.5, termCredits: 3.5, limits: [24.5],
  });
  assert.deepEqual(await header('本学期主修最高选课学分：22 本学期主修已选学分：0.0 本学期辅修最高选课学分：40 本学期辅修已选学分：12.5'), {
    ok: true, creditTerm: schoolTerm, termCreditLimit: 22, termCredits: 0, limits: [22],
  });
  assert.equal((await header('本学期辅修最高选课学分：40 本学期辅修已选学分：12.5')).ok, false);
  assert.deepEqual(await header('本学期主修最高选课学分：22 本学期已选学分：1.5'), {
    ok: true, creditTerm: schoolTerm, termCreditLimit: 22, termCredits: null, limits: [22],
  });
  assert.equal((await header('本学期最高选课学分：22.555')).ok, false);
  assert.equal((await post('/api/term-credits', { profileId: 'other' })).status, 409);
  assert.equal(agent.store.state.settings.termCreditLimit, null);
  assert.deepEqual(result, { ok: true, progress: {
    requiredCredits: 160, earnedCredits: 81.5, currentCredits: 12, calculatedAt: '2026-12-20 12:00:00',
    currentTerm: 'now', selectionTerm: 'next',
    categories: [{ name: '基础', requiredCredits: 50, earnedCredits: 0, currentCredits: null }],
  } });
  assert.deepEqual(calls.slice(2), [['cxscfakz', 'next', undefined], ['cxfakzyxxfgj', 'now', undefined], ['cxfakzyxxfgj', 'now', '01']]);
  assert.equal('nodes' in result.progress, false, '普通查询不返回节点明细');

  // 明细：只给白名单字段；重复课程按课程号去重；缺数 null；单节点明细失败不影响汇总
  assert.equal((await post('/api/academic-progress', { profileId, includeDetails: 'false' })).status, 400);
  calls.length = 0;
  const details = await (await post('/api/academic-progress', { profileId, includeDetails: true })).json();
  assert.equal(details.ok, true);
  assert.deepEqual(details.progress.currentTerm, 'now');
  assert.deepEqual(details.progress.selectionTerm, 'next');
  assert.deepEqual(details.progress.nodes.map(node => [node.id, node.parentId, node.name, node.requiredCredits, node.earnedCredits, node.currentCredits]), [
    ['01', '-1', '基础', 50, 0, null],
    ['02', '01', '子类', null, 15, null],
    ['03', '01', '选修池', null, 0, null],
  ]);
  assert.deepEqual(details.progress.nodes.map(node => [node.kind, node.availableCount]), [['必修', 3], ['选修', null], [null, null]], '性质取显示文本；可修门数只收非负整数');
  assert.equal(details.progress.nodes[1].availableCount, null, '负数门数按 null');
  // 同号多次：明确已通过 > 已选 > 明确不及格 > 未知；后出现的好结果不能被先出现的丢掉
  assert.deepEqual(details.progress.nodes[0].courses, [
    { courseNumber: '0001', courseName: '虚构课程', credits: 2, status: '已通过' },
    { courseNumber: '0001', courseName: '另一门课', credits: 2, status: '方案池' },
    { courseNumber: '0003', courseName: '重修课程', credits: 1, status: '已选' },
    { courseNumber: '0002', courseName: '方案池课程', credits: null, status: '方案池' },
  ]);
  assert.deepEqual(details.progress.nodes.map(node => node.coursesComplete), [false, null, true], '分页总数大于本页为 false，无总数为 null，相等为 true');
  const elective = details.progress.nodes[2];
  assert.deepEqual(elective.courses.map(c => c.status), ['已通过', '已通过', '3', '未通过', null]);
  const [row] = require('../public/lib/course-rules').buildAcademicPlan([elective], []).rows;
  assert.deepEqual(row.passed.map(c => c.courseName), ['选修甲', '选修乙']);
  assert.deepEqual(row.pool.map(c => c.courseName), ['方案候选', '补考课', '异常状态']);
  assert.equal(details.progress.nodes[1].courses, null, '单个节点明细失败只影响自己');
  assert.equal(JSON.stringify(details).includes('虚构姓名'), false, '不返回个人信息');
  assert.ok(calls.some(call => call[0] === 'cxsxkqk' && call[1] === 'next' && call[2] === '01'), '明细按选课学期与节点号查询');
  const creditCalls = calls.filter(call => call[0] === 'cxfakzyxxfgj').map(call => String(call[2] ?? ''));
  assert.equal(new Set(creditCalls).size, creditCalls.length, '每个节点只查一次已选学分，不重复请求');
  omitSummaryTime = true;
  for (const pg of context.pages()) {
    if (new URL(pg.url()).hostname === 'jw.jnu.edu.cn') await pg.evaluate(() => {
      const d = document.createElement('div');
      d.className = 'kc-test-calctime';
      d.textContent = '本数据上次计算时间：2026-09-16 14:31:43';
      document.body.appendChild(d);
    });
  }
  const fallbackTime = await (await query()).json();
  assert.equal(fallbackTime.ok, true, JSON.stringify(fallbackTime));
  assert.equal(fallbackTime.progress.calculatedAt, '2026-09-16 14:31:43', 'summary 缺 CZSJ 时从页面“本数据上次计算时间”文本读取');
  omitSummaryTime = false;
  await agent.keepOnlyPage(school);
  assert.equal(context.pages().length, 2);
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
  const grades = await post('/api/grade-history', { profileId });
  assert.equal(grades.headers.get('cache-control'), 'no-store');
  const history = await grades.json();
  assert.equal(history.ok, true, history.error);
  assert.deepEqual(history.attempts.map(row => [row.courseCode, row.passed]), [['0001', true]]);
  assert.equal(agent.page, school);
  assert.equal(school.isClosed(), false);
  assert.equal((await post('/api/academic-progress', { profileId: 'other' })).status, 409);
  await post('/api/profiles', { displayName: '另一虚构档案', accountId: '009956' });
  assert.equal(academic.isClosed(), true);
  assert.equal(school.isClosed(), true);
  assert.equal(agent.context, null);
});

test('学业进度存档：只写本人档案、原子替换，损坏与保存失败都保留旧数据', async () => {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-progress-save-'));
  process.env.JNU_RUNTIME_DIR = runtime;
  for (const rel of ['../src/server', '../src/plan-library', '../src/store', '../src/profile', '../src/catalog-schema']) {
    try { delete require.cache[require.resolve(rel)]; } catch (_) {}
  }
  let { startServer } = require('../src/server');
  let service = await startServer(0);
  let base = 'http://127.0.0.1:' + service.port;
  const json = async response => ({ status: response.status, body: await response.json() });
  const post = (route, body) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(json);
  const get = route => fetch(base + route).then(json);
  const progress = { maskedStudentCode: '20******', terms: [{ term: '2026-2027学年 第1学期', categories: [] }], nodes: [] };
  try {
    // 还没有个人档案时也能查（返回空记录，不报错、不落盘）
    assert.deepEqual((await get('/api/academic-progress')).body, { progress: null });
    const created = await post('/api/profiles', { displayName: '存档甲', accountId: '009901' });
    const profileId = created.body.activeProfileId;
    const file = path.join(runtime, 'profiles', profileId, 'academic-progress.json');
    assert.equal(fs.existsSync(file), false);
    let schoolReads = 0;
    service.agent.readAcademicProgress = async () => {
      schoolReads++;
      return { ok: true, progress };
    };
    const openDetails = (id = profileId) => post('/api/academic-progress', { profileId: id, preferSaved: true });

    // includeDetails 不是布尔、档案不符都要挡住
    assert.equal((await post('/api/academic-progress', { profileId, includeDetails: 'yes' })).status, 400);
    assert.equal((await post('/api/academic-progress', { profileId, includeDetails: true, preferSaved: 'false' })).status, 400);
    assert.equal((await post('/api/academic-progress', { profileId, includeDetails: false, preferSaved: true })).status, 400);
    assert.equal(schoolReads, 0);
    assert.equal((await post('/api/academic-progress', { profileId: 'other', includeDetails: true })).status, 409);

    // 只查概要不存档
    assert.equal((await post('/api/academic-progress', { profileId })).status, 200);
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual((await get('/api/academic-progress?profileId=' + profileId)).body, { progress: null });

    // 学校查询 + 明细：存档并回 savedAt，磁盘内容绑定本档案
    const saved = await openDetails();
    assert.equal(saved.status, 200);
    assert.equal(saved.body.source, 'school');
    assert.equal(schoolReads, 2, '一次概要和一次首次读取明细');
    assert.equal(saved.body.ok, true);
    assert.ok(Number.isFinite(Date.parse(saved.body.savedAt)));
    assert.deepEqual(saved.body.progress, progress);
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(stored.profileId, profileId);
    assert.deepEqual(stored.progress, progress);
    const got = await get('/api/academic-progress?profileId=' + profileId);
    assert.deepEqual(got.body.progress, progress);
    assert.equal(got.body.savedAt, saved.body.savedAt);
    assert.deepEqual((await openDetails()).body, { ok: true, source: 'local', progress, savedAt: saved.body.savedAt });
    assert.equal(schoolReads, 2, '打开已保存的明细不应查询学校');

    // 学校读取失败：整体 409，旧存档原样保留
    service.agent.readAcademicProgress = async () => ({ ok: false, error: '读取失败' });
    assert.equal((await post('/api/academic-progress', { profileId, includeDetails: true })).status, 409);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).progress, progress);
    assert.equal((await openDetails()).body.savedAt, saved.body.savedAt);
    service.agent.readAcademicProgress = async () => ({ ok: true, progress: { nodes: [null] } });
    assert.equal((await post('/api/academic-progress', { profileId, includeDetails: true })).status, 409);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), stored);

    // 保存失败：返回 progress 与中文 saveError，旧存档不被破坏
    service.agent.readAcademicProgress = async () => ({ ok: true, progress });
    const realWrite = service.store._writeAtomic;
    service.store._writeAtomic = () => { throw new Error('EPERM: operation not permitted'); };
    let broken;
    try {
      broken = await post('/api/academic-progress', { profileId, includeDetails: true });
    } finally {
      service.store._writeAtomic = realWrite;
    }
    assert.equal(broken.status, 200);
    assert.deepEqual(broken.body.progress, progress);
    assert.match(broken.body.saveError, /保存到本地失败/);
    assert.equal((broken.body.saveError || '').includes(profileId), false, '错误提示不得包含档案标识');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).progress, progress);

    // 存档损坏：当作没有记录，且不删除文件
    for (const invalid of [{}, { nodes: 'bad' }, { nodes: [null] }, { nodes: [{ courses: {} }] }, { categories: [null] }]) {
      const content = JSON.stringify({ profileId, progress: invalid });
      fs.writeFileSync(file, content);
      assert.deepEqual((await get('/api/academic-progress')).body, { progress: null });
      assert.equal(fs.readFileSync(file, 'utf8'), content);
    }
    fs.writeFileSync(file, '{broken', 'utf8');
    assert.deepEqual((await get('/api/academic-progress?profileId=' + profileId)).body, { progress: null });
    assert.ok(fs.existsSync(file));

    // 切档后：读不到他人、也不能写他人档案
    const otherProfile = await post('/api/profiles', { displayName: '存档乙', accountId: '009902' });
    const otherId = otherProfile.body.activeProfileId;
    assert.equal((await get('/api/academic-progress?profileId=' + profileId)).status, 409);
    assert.deepEqual((await get('/api/academic-progress?profileId=' + otherId)).body, { progress: null });
    assert.equal((await post('/api/academic-progress', { profileId, includeDetails: true })).status, 409);
    assert.equal((await post('/api/academic-progress', { profileId: otherId, includeDetails: true })).status, 200);
    assert.deepEqual((await get('/api/academic-progress?profileId=' + otherId)).body.progress, progress);

    // 重启后仍能读回本人存档
    await service.shutdown();
    for (const rel of ['../src/server', '../src/plan-library', '../src/store', '../src/profile', '../src/catalog-schema']) {
      try { delete require.cache[require.resolve(rel)]; } catch (_) {}
    }
    ({ startServer } = require('../src/server'));
    service = await startServer(0);
    base = 'http://127.0.0.1:' + service.port;
    const afterRestart = await get('/api/academic-progress?profileId=' + otherId);
    assert.deepEqual(afterRestart.body.progress, progress);
    assert.equal((await openDetails()).status, 409);
    assert.deepEqual((await openDetails(otherId)).body, { ok: true, source: 'local', ...afterRestart.body });

    // 两次刷新按相反顺序返回，迟到的旧结果不能覆盖新存档。
    let started;
    const pending = new Promise(resolve => { started = resolve; });
    service.agent.readAcademicProgress = () => new Promise(resolve => { started(resolve); });
    const refresh = () => post('/api/academic-progress', { profileId: otherId, includeDetails: true });
    const earlier = refresh();
    const finish = await pending;
    const latest = { ...progress, earnedCredits: 26 };
    service.agent.readAcademicProgress = async () => ({ ok: true, progress: latest });
    const updated = await refresh();
    finish({ ok: true, progress });
    assert.equal((await earlier).status, 409);
    assert.equal(updated.status, 200);
    assert.deepEqual((await openDetails(otherId)).body.progress, latest);

    const reading = new Promise(resolve => { started = resolve; });
    service.agent.readAcademicProgress = () => new Promise(resolve => { started(resolve); });
    const inFlight = refresh();
    const finishOldAccount = await reading;
    const edit = await fetch(base + '/api/profiles/' + otherId + '/account-id', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ previousAccountId: '009902', accountId: '00021' }),
    });
    finishOldAccount({ ok: true, progress });
    assert.equal(edit.status, 200);
    assert.equal((await inFlight).status, 409, '改号前发起的查询不能覆盖档案');
    assert.equal((await get('/api/academic-progress')).body.progress, null, '新学号不得读到旧学号的学业存档');
    assert.deepEqual((await edit.json()).profiles.find(p => p.profileId === otherId).queryTimes, {});
  } finally {
    await service.shutdown();
    fs.rmSync(runtime, { recursive: true, force: true });
  }
});

test('学业存档按学号+档案绑定，学校计算时间只在更新时替换且同时间保留完整旧档', async () => {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-progress-calc-'));
  process.env.JNU_RUNTIME_DIR = runtime;
  for (const rel of ['../src/server', '../src/plan-library', '../src/store', '../src/profile', '../src/catalog-schema']) {
    try { delete require.cache[require.resolve(rel)]; } catch (_) {}
  }
  const { startServer } = require('../src/server');
  const service = await startServer(0);
  const base = 'http://127.0.0.1:' + service.port;
  const post = (route, body) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  const get = route => fetch(base + route).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    const createdProfile = await post('/api/profiles', { displayName: '存档甲', accountId: '009911' });
    const profileId = createdProfile.body.activeProfileId;
    const file = path.join(runtime, 'profiles', profileId, 'academic-progress.json');
    let schoolReads = 0;
    const richProgress = {
      requiredCredits: 160, earnedCredits: 90, currentCredits: 10, calculatedAt: '2026-09-16 14:31:43',
      nodes: [{ id: '1', parentId: null, name: '必修', requiredCredits: 40, earnedCredits: 30, currentCredits: 2, courses: [{ courseNumber: 'C1', courseName: '旧档完整明细课', credits: 2 }] }],
    };
    service.agent.readAcademicProgress = async () => { schoolReads++; return { ok: true, progress: richProgress }; };

    const first = await post('/api/academic-progress', { profileId, preferSaved: true, includeDetails: true });
    assert.equal(first.status, 200);
    assert.equal(first.body.source, 'school');
    assert.equal(schoolReads, 1);
    const disk1 = fs.readFileSync(file, 'utf8');
    assert.equal(JSON.parse(disk1).accountId, '009911');
    const times = async () => (await get('/api/state')).body.profiles.find(p => p.profileId === profileId).queryTimes;
    const academic = (await times()).academic;
    assert.ok(Number.isFinite(Date.parse(academic)));
    service.agent.readGradeHistory = async () => ({ ok: true, attempts: [] });
    await post('/api/grade-history', { profileId });
    const grades = (await times()).grades;
    assert.ok(Number.isFinite(Date.parse(grades)));
    service.agent.readGradeHistory = async () => ({ ok: false });
    assert.equal((await post('/api/grade-history', { profileId })).status, 409);
    assert.equal(JSON.parse(disk1).progress.calculatedAt, '2026-09-16 14:31:43');

    const localOpen = await post('/api/academic-progress', { profileId, preferSaved: true, includeDetails: true });
    assert.deepEqual(localOpen.body, { ok: true, source: 'local', progress: richProgress, savedAt: first.body.savedAt });
    assert.deepEqual(await times(), { academic, grades }, '本地查看与失败重试保留原查询时间');
    assert.equal(schoolReads, 1, '关闭重开走本地优先存档不重新查询学校');
    const got = await get('/api/academic-progress?profileId=' + profileId);
    assert.deepEqual(Object.keys(got.body).sort(), ['progress', 'savedAt'], 'GET 响应不额外泄露 accountId 字段');

    service.agent.readAcademicProgress = async () => ({ ok: true, progress: { ...richProgress, nodes: [], earnedCredits: 99 } });
    const sameTime = await post('/api/academic-progress', { profileId, includeDetails: true });
    assert.equal(sameTime.status, 200);
    assert.equal(sameTime.body.savedAt, first.body.savedAt);
    assert.equal(fs.readFileSync(file, 'utf8'), disk1, '同计算时间不重写文件且保留明细完整旧档');

    const newer = { ...richProgress, calculatedAt: '2026-09-20 10:00:00', earnedCredits: 95 };
    service.agent.readAcademicProgress = async () => ({ ok: true, progress: newer });
    const updated = await post('/api/academic-progress', { profileId, includeDetails: true });
    assert.equal(updated.status, 200);
    assert.notEqual(updated.body.savedAt, first.body.savedAt);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).progress.calculatedAt, '2026-09-20 10:00:00');
    const disk2 = fs.readFileSync(file, 'utf8');

    service.agent.readAcademicProgress = async () => ({ ok: true, progress: { ...richProgress, calculatedAt: undefined, earnedCredits: 12 } });
    const noTime = await post('/api/academic-progress', { profileId, includeDetails: true });
    assert.equal(noTime.status, 200);
    assert.equal(fs.readFileSync(file, 'utf8'), disk2, '缺失计算时间不覆盖带时间存档');

    assert.deepEqual((await get('/api/academic-progress?profileId=' + profileId)).body.progress.calculatedAt, '2026-09-20 10:00:00');
    const legacy = { profileId, savedAt: new Date().toISOString(), progress: newer };
    fs.writeFileSync(file, JSON.stringify(legacy));
    assert.equal((await get('/api/academic-progress?profileId=' + profileId)).body.progress.calculatedAt, '2026-09-20 10:00:00', '无 accountId 的旧版存档兼容读取');
  } finally {
    await service.shutdown();
    fs.rmSync(runtime, { recursive: true, force: true });
  }
});

test('学业存档保护：按 calculatedAt 更新时间且严格匹配档案与学号', () => {
  const { shouldReplaceSavedProgress } = require('../src/academic-progress');
  const base = { profileId: 'p1', accountId: '990001', progress: { calculatedAt: '2026-09-16 14:31:43', requiredCredits: 160 } };
  assert.equal(shouldReplaceSavedProgress({ saved: null, incoming: { progress: { calculatedAt: '2026-09-16 14:31:43' } }, profileId: 'p1', accountId: '990001' }), true, '没有存档时允许写入');
  assert.equal(shouldReplaceSavedProgress({ saved: base, incoming: { progress: { calculatedAt: '2026-09-16 14:31:43' } }, profileId: 'p1', accountId: '990001' }), false, '时间未更新不重复写盘');
  assert.equal(shouldReplaceSavedProgress({ saved: base, incoming: { progress: { calculatedAt: '2026-09-17 08:00:00' } }, profileId: 'p1', accountId: '990001' }), true, '时间更新替换本档案存档');
  assert.equal(shouldReplaceSavedProgress({ saved: base, incoming: { progress: { requiredCredits: 160 } }, profileId: 'p1', accountId: '990001' }), false, '缺时间的响应不覆盖带时间存档');
  assert.equal(shouldReplaceSavedProgress({ saved: base, incoming: { profileId: 'p2', progress: { calculatedAt: '2026-09-17 08:00:00' } }, profileId: 'p1', accountId: '990001' }), false, '别的档案不许覆盖');
  assert.equal(shouldReplaceSavedProgress({ saved: base, incoming: { accountId: '990002', progress: { calculatedAt: '2026-09-17 08:00:00' } }, profileId: 'p1', accountId: '990001' }), false, '别的学号不许覆盖');
  assert.equal(shouldReplaceSavedProgress({ saved: base, incoming: { progress: { accountId: '990002', calculatedAt: '2026-09-17 08:00:00' } }, profileId: 'p1', accountId: '990001' }), false, 'progress 里的学号同样比对');
  assert.equal(shouldReplaceSavedProgress({ saved: null, incoming: {}, profileId: 'p1' }), true, '空 incoming 视为无内容，仍按「无存档可写」处理（与原实现一致）');
});
