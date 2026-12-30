'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { readSchoolTimetable, timetableEntry, timetableTarget } = require('../src/school-timetable');
const { academicPages, academicTargets, isAcademicLogin } = require('../src/academic-progress');
const Rules = require('../public/lib/course-rules.js');
const Timetable = require('../public/lib/timetable.js');

const ACCOUNT = '009955';
const OTHER_ACCOUNT = '009966';

function findEdgeExecutable() {
  return [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].find(p => p && fs.existsSync(p));
}

const CARDS_TERM_1 = [
  `<div class="course-item" data-course-name="高等数学A(1)" data-kch="010001" data-jxbid="001">
    <div>高等数学A(1)</div><div>1-16周 星期一 第1-2节 番禺A101</div><div>教师：虚构教师甲</div><div>学分：4</div>
  </div>`,
  `<div class="course-item" data-course-name="高等数学A(1)" data-kch="010001" data-jxbid="001">
    <div>高等数学A(1)</div><div>3-17周 星期三 第3-4节 番禺B202</div><div>教师：虚构教师甲</div>
  </div>`,
  `<div class="course-item" data-kcm="艺术鉴赏">
    <div>课程号：020002</div><div>教师：虚构教师乙  学分：2</div><div>上课时间：2-16周(双) 星期五 第5节-第6节</div><div>地点：大学城G304</div>
  </div>`,
  `<div class="kc-card"><b>体育专项课</b><span>3-14周 星期三 第7-8节 体育馆3号场</span></div>`,
].join('\n');

const GRID_TERM_1 = `<table class="timetable" style="width:900px;border-collapse:collapse">
  <thead><tr><th>节次</th><th>星期一</th><th>星期二</th><th>星期三</th></tr></thead>
  <tbody>
    <tr><td>第1-2节</td>
      <td><div class="course-card"><div>线性代数</div><div>1-15周</div><div>教师：虚构教师丁</div></div></td>
      <td></td>
      <td><div class="kc-item">课程名称：概率论\n班号：007\n1-16周 第3-4节 番禺C303</div></td>
    </tr>
  </tbody>
</table>`;

const CARDS_TERM_2 = `<div class="course-item"><div>数据库原理</div><div>课程号：030009 班号：02 学分：3</div><div>6-16周 星期二 第1节-第2节 番禺D105 教师：虚构教师戊</div></div>`;

function labelFor(code) {
  const m = /^(\d{4}-\d{4})-(\d+)$/.exec(code);
  const cn = { 1: '一', 2: '二', 3: '三', 4: '四' };
  return `${m[1]}学年 第${cn[m[2]] || m[2]}学期`;
}

function timetableHtml(opts = {}) {
  const initialTerm = opts.initialTerm || '2025-2026-2';
  const terms = opts.terms || ['2025-2026-1', '2025-2026-2', '2025-2026-3'];
  const cfg = {
    initialTerm,
    terms,
    selectorMode: opts.selectorMode || 'select',
    studentCode: opts.studentCode === undefined ? ACCOUNT : opts.studentCode,
    switchDelayMs: opts.switchDelayMs === undefined ? 60 : opts.switchDelayMs,
    stickOnTerm: !!opts.stickOnTerm,
    missingOption: !!opts.missingOption,
    casOnConfirm: !!opts.casOnConfirm,
    tamperAfterUpdateMs: opts.tamperAfterUpdateMs || 0,
    renderedByTerm: opts.renderedByTerm || {
      '2025-2026-1': CARDS_TERM_1,
      '2025-2026-2': CARDS_TERM_2,
      '2025-2026-3': '',
    },
    emptyTerms: opts.emptyTerms || ['2025-2026-3'],
  };
  const cfgJson = JSON.stringify(cfg).replace(/</g, '\\u003c');
  const studentScript = cfg.studentCode
    ? `<script>window.CURRENT_PYFACX_USERID = ${JSON.stringify(cfg.studentCode)};</script>`
    : '';
  const termSelHtml = `<select id="termSel" style="display:${opts.selectorMode === 'list' ? 'none' : 'inline-block'}"></select>`;
  const termListHtml = opts.selectorMode === 'list'
    ? `<ul id="termList" role="listbox" hidden style="height:32px;overflow:auto">${terms.slice().reverse().map(t => `<li role="option" data-term="${t}" style="padding:6px">${labelFor(t)}</li>`).join('')}</ul>`
    : '';

  return `<!doctype html><html><head><meta charset="utf-8"><title>我的课表模拟</title>
  <style>.loading-mask{position:fixed;inset:0;background:rgba(0,0,0,.05)}</style></head><body>
  ${studentScript}
  <script>window.__cfg = ${cfgJson};</script>
  <div class="kb-header"><span id="termLabel" class="term-name"></span> <button type="button" id="changeBtn">更改</button></div>
  <div class="timetable" id="board" style="min-height:80px"></div>
  <div id="emptyHint" style="display:none">本学期暂无课程</div>
  <div id="loading" class="loading-mask" style="display:none"></div>
  <div id="dlg" class="bh-dialog" role="dialog" style="display:none;position:fixed;left:100px;top:100px;width:380px;height:260px;background:#fff;z-index:999;border:1px solid #999">
    <div class="dialog-title">选择学期</div>
    ${termSelHtml}
    ${termListHtml ? '<button role="combobox" id="termTrigger">学年学期</button>' : ''}
    <button type="button" id="okBtn" class="bh-btn bh-btn-primary">确定</button>
    <button type="button" id="cancelBtn">取消</button>
  </div>
  ${termListHtml}
  <script>
  (function () {
    const CFG = window.__cfg;
    const log = window.__termFlowLog = [];
    let currentTerm = CFG.initialTerm;
    let pendingTerm = currentTerm;
    window.CURRENT_XNXQ = currentTerm;
    const labelOf = code => {
      const m = /^(\\d{4}-\\d{4})-(\\d+)$/.exec(code);
      const cn = { 1: '一', 2: '二', 3: '三', 4: '四' };
      return m[1] + '学年 第' + (cn[m[2]] || m[2]) + '学期';
    };
    const sel = document.getElementById('termSel');
    for (const t of CFG.selectorMode === 'list' ? [] : CFG.terms) {
      const o = document.createElement('option');
      o.value = t; o.textContent = labelOf(t);
      sel.appendChild(o);
    }
    function renderBoard(code) {
      document.getElementById('board').innerHTML = CFG.renderedByTerm[code] || '';
      document.getElementById('emptyHint').style.display = CFG.emptyTerms.includes(code) ? 'block' : 'none';
      document.getElementById('termLabel').textContent = labelOf(code);
      sel.value = code;
    }
    renderBoard(currentTerm);
    document.getElementById('changeBtn').addEventListener('click', () => {
      log.push('更改');
      pendingTerm = currentTerm;
      sel.value = currentTerm;
      document.getElementById('dlg').style.display = 'block';
    });
    sel.addEventListener('change', () => {
      pendingTerm = sel.value;
      log.push('选择学期:' + pendingTerm);
    });
    document.getElementById('termTrigger')?.addEventListener('click', () => {
      log.push('展开');
      const menu = document.getElementById('termList');
      menu.hidden = !menu.hidden;
    });
    document.querySelectorAll('#termList li').forEach(li => li.addEventListener('click', () => {
      li.parentElement.hidden = true;
      pendingTerm = li.dataset.term;
      log.push('选择学期:' + pendingTerm);
    }));
    document.getElementById('cancelBtn').addEventListener('click', () => {
      document.getElementById('dlg').style.display = 'none';
    });
    document.getElementById('okBtn').addEventListener('click', () => {
      log.push('确定');
      document.getElementById('dlg').style.display = 'none';
      if (CFG.casOnConfirm) {
        location.replace('https://icas.jnu.edu.cn/cas/login?service=' + encodeURIComponent(location.href));
        return;
      }
      if (CFG.stickOnTerm) return;
      const target = pendingTerm;
      document.getElementById('loading').style.display = 'block';
      setTimeout(() => {
        currentTerm = target;
        if (CFG.selectorMode !== 'list') window.CURRENT_XNXQ = target;
        renderBoard(target);
        document.getElementById('loading').style.display = 'none';
        log.push('已加载:' + target);
        if (CFG.tamperAfterUpdateMs) {
          setTimeout(() => { window.CURRENT_PYFACX_USERID = '${OTHER_ACCOUNT}'; }, CFG.tamperAfterUpdateMs);
        }
      }, CFG.switchDelayMs);
    });
  })();
  <\/script>
  </body></html>`;
}

async function setupContext(browser, opts = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const external = [];
  const navUrls = [];
  let timetableNavCount = 0;
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.hostname !== 'jw.jnu.edu.cn' && url.hostname !== 'icas.jnu.edu.cn') {
      external.push(req.url());
      return route.abort();
    }
    if (req.isNavigationRequest()) navUrls.push(req.url());
    if (url.hostname === 'icas.jnu.edu.cn') {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><body><h1>统一身份认证</h1><input type="password"><button>登录</button></body></html>',
      });
    }
    if (!req.isNavigationRequest()) return route.fulfill({ status: 204, body: '' });
    if (url.pathname.startsWith('/jwapp/sys/wdkb/')) {
      timetableNavCount += 1;
      // 实站现象：历史学期重载课表会被学校打回 403；首次进入正常。
      if (opts.forbidTimetableReload && timetableNavCount > 1) {
        return route.fulfill({ status: 403, contentType: 'text/html; charset=utf-8', body: '<h1>403 Forbidden</h1>' });
      }
      if (opts.casOnOpen) {
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><script>location.replace('https://icas.jnu.edu.cn/cas/login?service=${encodeURIComponent(timetableEntry)}');<\/script>`,
        });
      }
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: timetableHtml(opts) });
    }
    if (url.pathname === academicTargets.academic.split('#')[0] || url.pathname.startsWith('/jwapp/sys/xywccx/')) {
      const idScript = opts.academicAccount === null
        ? ''
        : `<script>window.CURRENT_PYFACX_USERID = ${JSON.stringify(opts.academicAccount || ACCOUNT)};<\/script>`;
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body>${idScript}<div>学业完成查询</div></body></html>` });
    }
    if (url.pathname === '/') {
      // 实站门户有「我的课表」菜单；参数一律虚构，学校真实参数不会被记录或回放。
      const param = '?t_s=1000000000001&EMAP_LANG=zh&THEME=cherry';
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><body><div class="portal">教务首页</div><nav><a href="/jwapp/sys/wdkb/*default/index.do${param}#/xskcb">我的课表</a></nav></body></html>` });
    }
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html><body></body></html>' });
  });
  return { context, external, navUrls };
}

test('按学期读教务课表 readSchoolTimetable 离线模拟验收', async t => {
  const executablePath = findEdgeExecutable();
  if (!executablePath) return t.skip('未找到本机 Edge');
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());

  await t.test('跳统一认证：返回 NEED_LOGIN 契约、保留登录页并纳入 academicPages、不泄露链接参数', async st => {
    const { context, external } = await setupContext(browser, { casOnOpen: true });
    st.after(() => context.close());
    const res = await readSchoolTimetable(context, ACCOUNT, '2025-2026-1');
    assert.equal(res.ok, false);
    assert.equal(res.code, 'NEED_LOGIN');
    assert.equal(res.retryable, true);
    assert.match(res.error, /统一认证/);
    assert.equal(res.error.includes('?') || res.error.includes('service='), false);
    assert.equal('courses' in res, false);
    const casPages = context.pages().filter(p => !p.isClosed() && isAcademicLogin(p.url()));
    assert.ok(casPages.length >= 1, '统一认证页应保留未关闭');
    assert.ok(casPages.every(p => academicPages.has(p)), '登录页需纳入 academicPages 供 retryAfterLogin 找到');
    assert.deepEqual(external, []);
  });

  await t.test('卡片课表：更改→选择学期→确定→等待加载，归一学期文本、合并多时段、缺班号本地标识', async st => {
    const { context, external } = await setupContext(browser, { initialTerm: '2025-2026-2' });
    st.after(() => context.close());
    const res = await readSchoolTimetable(context, ACCOUNT, '2025-2026学年 第1学期', { timeoutMs: 8000 });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.term, '2025-2026-1');
    assert.equal(res.courses.length, 3, '同班号两段合并为一行，另两门各一行');
    assert.ok(res.courses.every(c => c.term === '2025-2026-1' && c.teachingClassId));

    const math = res.courses.find(c => c.courseName === '高等数学A(1)');
    assert.ok(math);
    assert.equal(math.teachingClassId, '001', '班号字符串保留前导零');
    assert.equal(math.courseNumber, '010001');
    assert.equal(math.credits, 4);
    assert.equal(math.teacherName, '虚构教师甲');
    assert.equal(math.localClassId, undefined);
    assert.equal(math.meetings.length, 2, '两个上课时段合并到同一行 meetings');
    const parsedMath = Rules.parseTeachingPlace(math.teachingPlace);
    assert.equal(parsedMath.ok, true);
    assert.equal(parsedMath.partial, false);

    const art = res.courses.find(c => c.courseName === '艺术鉴赏');
    assert.ok(art);
    assert.ok(art.teachingClassId.startsWith('TT-LOCAL-'));
    assert.equal(art.localClassId, true);
    assert.equal(art.credits, 2);
    assert.equal(art.teacherName, '虚构教师乙');
    assert.equal(art.meetings.length, 1);
    assert.deepEqual(art.meetings[0].periods, [5, 6]);
    assert.ok(art.meetings[0].weeks.includes(2) && !art.meetings[0].weeks.includes(1));

    const pe = res.courses.find(c => c.courseName === '体育专项课');
    assert.ok(pe);
    assert.equal(pe.courseNumber, '');
    assert.equal(pe.localClassId, true);
    assert.equal(pe.credits, null, '未提供学分时不猜 0');
    assert.equal(pe.meetings[0].room, '体育馆3号场');

    const rebuilt = Rules.buildTimetableCourses(res.courses, []);
    assert.equal(rebuilt.length, 3, '经 buildTimetableCourses 重建不丢课');
    const analyzed = Timetable.analyze(res.courses, 0);
    assert.equal(analyzed.courses.length, 3);
    assert.equal(analyzed.unknownEntries.length, 0, '全部课程时间地点均可被 Timetable 解析');

    const ttPages = context.pages().filter(p => !p.isClosed() && new URL(p.url()).pathname === new URL(timetableEntry).pathname);
    assert.equal(ttPages.length, 1);
    // 门户优先后地址会带学校生成的参数（测试夹具里是虚构值）：只要求仍在本模块、未回退裸链、未外联。
assert.equal(new URL(ttPages[0].url()).pathname, new URL(timetableEntry).pathname, '仍停在课表模块');
assert.equal(new URL(ttPages[0].url()).searchParams.has('t_s'), true, '参数来自门户跳转（学校生成，测试用虚构值）');
    assert.equal(new URL(ttPages[0].url()).hash, '#/xskcb');
    const flow = await ttPages[0].evaluate(() => window.__termFlowLog);
    const iChange = flow.indexOf('更改');
    const iPick = flow.indexOf('选择学期:2025-2026-1');
    const iOk = flow.indexOf('确定');
    const iLoaded = flow.indexOf('已加载:2025-2026-1');
    assert.ok(iChange >= 0 && iChange < iPick && iPick < iOk && iOk < iLoaded, '交互顺序为 更改→选择学期→确定→加载: ' + JSON.stringify(flow));
    assert.deepEqual(external, []);
  });

  await t.test('自定义列表弹层选择学期 + 已是目标学期无需切换 + 表格网格（列头星期/行首节次推断）', async st => {
    const { context, external } = await setupContext(browser, {
      initialTerm: '2025-2026-1',
      selectorMode: 'list',
      renderedByTerm: { '2025-2026-1': GRID_TERM_1, '2025-2026-2': CARDS_TERM_2, '2025-2026-3': '' },
    });
    st.after(() => context.close());
    const already = await readSchoolTimetable(context, ACCOUNT, '2025-2026-1');
    assert.equal(already.ok, true, JSON.stringify(already));
    assert.equal(already.courses.length, 2);
    const la = already.courses.find(c => c.courseName === '线性代数');
    assert.ok(la && la.meetings.length === 1);
    assert.equal(la.meetings[0].day, 1);
    assert.deepEqual(la.meetings[0].periods, [1, 2]);
    const gl = already.courses.find(c => c.courseName === '概率论');
    assert.ok(gl && gl.teachingClassId === '007');
    assert.equal(gl.meetings[0].day, 3);
    assert.equal(gl.meetings[0].room, '番禺C303');
    const ttPage = context.pages().find(p => new URL(p.url()).pathname === new URL(timetableEntry).pathname);
    assert.deepEqual(await ttPage.evaluate(() => window.__termFlowLog), [], '已是目标学期不重复切换');

    // 切换到非当前学期，走列表弹层选择
    const { context: ctx2 } = await setupContext(browser, {
      initialTerm: '2025-2026-2',
      selectorMode: 'list',
      renderedByTerm: { '2025-2026-1': GRID_TERM_1, '2025-2026-2': CARDS_TERM_2, '2025-2026-3': '' },
    });
    st.after(() => ctx2.close());
    const switched = await readSchoolTimetable(ctx2, ACCOUNT, '2025-2026-1');
    assert.equal(switched.ok, true, JSON.stringify(switched));
    const ttPage2 = ctx2.pages().find(p => new URL(p.url()).pathname === new URL(timetableEntry).pathname);
    const flow2 = await ttPage2.evaluate(() => window.__termFlowLog);
    assert.deepEqual(flow2, ['更改', '展开', '选择学期:2025-2026-1', '确定', '已加载:2025-2026-1']);
    assert.deepEqual(external, []);
  });

  await t.test('课表明细按列读取完整标题，页码先变时等齐 12 条，缺页或重复页拒收', async st => {
    const headings = ['操作', '排课班号', '上课说明', '任课教师', '课程名称', '课程编号', '学分', '学时', '授课时间', '授课地点', '选课人数'];
    const row = n => {
      const cells = ['详情', '0' + n, '', '虚构教师', '示例课程' + n, 'KC' + n, '2.5', '40',
        n === 12 ? '' : '<span title="1-10周,12周 星期三 第1-2节">1-10周…</span>', '示例楼101', '50'];
      return '<div role="row">' + cells.map(c => '<div role="gridcell">' + c + '</div>').join('') + '</div>';
    };
    const grid = `<div role="grid">${headings.map(h => '<div role="columnheader">' + h + '</div>').join('')}
      <div id="rows">${Array.from({ length: 10 }, (_, i) => row(i + 1)).join('')}</div>
      <div class="jqx-grid-pager"><button title="下一页">›</button><span id="range">1-10</span> 总记录数 12 总页数 2 跳转: 1</div></div>`;
    for (const next of [row(11) + row(12), row(11), row(1) + row(2), '']) {
      const { context } = await setupContext(browser, { renderedByTerm: { '2025-2026-2': grid } });
      st.after(() => context.close());
      await context.addInitScript(html => document.addEventListener('click', event => {
        if (event.target.title !== '下一页' || !html) return;
        document.getElementById('range').textContent = '11-12';
        setTimeout(() => { document.getElementById('rows').innerHTML = html; }, 80);
      }), next);
      const result = await readSchoolTimetable(context, ACCOUNT, '', { timeoutMs: 800 });
      if (next !== row(11) + row(12)) {
        assert.equal(result.ok, false);
        assert.match(result.error, /分页/);
        assert.equal('courses' in result, false);
        continue;
      }
      assert.equal(result.ok, true, result.error);
      assert.equal(result.courses.length, 12);
      const item = result.courses.find(c => c.courseNumber === 'KC11');
      assert.equal(item.courseName, '示例课程11');
      assert.equal(item.teachingClassId, '011');
      assert.equal(item.teacherName, '虚构教师');
      assert.equal(item.credits, 2.5);
      assert.deepEqual(item.meetings, [{ day: 3, periods: [1, 2], weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12], room: '示例楼101' }]);
      assert.deepEqual(result.courses.find(c => c.courseNumber === 'KC12').meetings, []);
    }
  });

  await t.test('复用已打开的教务课表标签：学校正常打开的标签就地刷新，结果不含任何参数', async st => {
    const opts = { initialTerm: '2025-2026-1' };
    const { context, external } = await setupContext(browser, opts);
    st.after(() => context.close());
    const pre = await context.newPage();
    await pre.goto(timetableEntry + '?from=portal#/xskcb', { waitUntil: 'commit' });
    await pre.waitForTimeout(150);
    const res = await readSchoolTimetable(context, ACCOUNT, '2025-2026-1');
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.courses.length, 3);
    const ttPages = context.pages().filter(p => !p.isClosed() && new URL(p.url()).pathname === new URL(timetableEntry).pathname);
    assert.equal(ttPages.length, 1, '不新开重复课表标签');
    // 学校正常打开的标签（这里是虚构的 ?from=portal）就地刷新：原页 URL 保留、不 goto 裸链；对外结果不带参数。
    assert.equal(new URL(pre.url()).searchParams.get('from'), 'portal', '原页 URL 的 query 被保留（不做清除）');
    assert.equal(new URL(pre.url()).searchParams.has('t_s'), false, '不构造也不添加学校参数');
    assert.equal(JSON.stringify(res).includes('from=portal'), false, '结果不回传地址参数');
    await pre.goto(timetableEntry + '?from=portal#/other');
    opts.renderedByTerm = { '2025-2026-1': '' };
    opts.emptyTerms = ['2025-2026-1'];
    const reread = await readSchoolTimetable(context, ACCOUNT, '2025-2026-1');
    assert.deepEqual(reread, { ok: true, term: '2025-2026-1', courses: [] }, '手动退选后刷新同一学期读取最新页面');
    assert.equal(new URL(pre.url()).searchParams.get('from'), 'portal', '二次刷新仍保留原页 query');
    assert.deepEqual(await readSchoolTimetable(context, ACCOUNT, '2025-2026-1'), reread);
    assert.deepEqual(external, []);
  });

  await t.test('历史学期：已打开可用课表页时跳过 reload（reload 会 403），原地切换成功', async st => {
    const opts = {
      initialTerm: '2025-2026-2',
      forbidTimetableReload: true,
      terms: ['2025-2026-2', '2024-2025-1'],
      renderedByTerm: { '2025-2026-2': CARDS_TERM_2, '2024-2025-1': CARDS_TERM_1 },
      emptyTerms: [],
    };
    const { context, external, navUrls } = await setupContext(browser, opts);
    st.after(() => context.close());
    const pre = await context.newPage();
    await pre.goto(timetableEntry + '#/xskcb', { waitUntil: 'commit' });
    await pre.waitForTimeout(150);
    const before = navUrls.filter(u => u.includes('/wdkb/')).length;
    const res = await readSchoolTimetable(context, ACCOUNT, '2024-2025-1');
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.term, '2024-2025-1', '停在学校已打开的页面上原地切到历史学期');
    assert.ok(res.courses.length > 0, '切换后读到历史学期课程');
    assert.equal(navUrls.filter(u => u.includes('/wdkb/')).length, before, '没有重载课表（重载会 403）');
    const pages = context.pages().filter(p => !p.isClosed() && new URL(p.url()).pathname === new URL(timetableEntry).pathname);
    assert.equal(pages.length, 1, '不新开重复课表标签');
    assert.deepEqual(external, []);
  });

  await t.test('明确无课才返回空数组；未加载空白、目标学期缺选项、点确定后学期不变均不返回 courses', async st => {
    const { context: cEmpty, external: e1 } = await setupContext(browser, {
      initialTerm: '2025-2026-3',
      renderedByTerm: { '2025-2026-1': CARDS_TERM_1, '2025-2026-2': CARDS_TERM_2, '2025-2026-3': '' },
      emptyTerms: ['2025-2026-3'],
    });
    st.after(() => cEmpty.close());
    const emptyRes = await readSchoolTimetable(cEmpty, ACCOUNT, '2025-2026-3');
    assert.deepEqual(emptyRes, { ok: true, term: '2025-2026-3', courses: [] });

    const { context: cBlank, external: e2 } = await setupContext(browser, {
      initialTerm: '2025-2026-2',
      renderedByTerm: { '2025-2026-1': '', '2025-2026-2': CARDS_TERM_2, '2025-2026-3': '' },
      emptyTerms: [],
    });
    st.after(() => cBlank.close());
    const blankSame = await readSchoolTimetable(cBlank, ACCOUNT, '2025-2026-1', { timeoutMs: 1800 });
    assert.equal(blankSame.ok, false);
    assert.equal('courses' in blankSame, false, '空白未加载且非明确无课不能返回空课表成功');

    const { context: cMissing, external: e3 } = await setupContext(browser, { terms: ['2025-2026-2', '2025-2026-3'], initialTerm: '2025-2026-2' });
    st.after(() => cMissing.close());
    const missingRes = await readSchoolTimetable(cMissing, ACCOUNT, '2025-2026-1', { timeoutMs: 2000 });
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.code, 'TERM_OPTION_MISSING');
    assert.equal('courses' in missingRes, false);

    const { context: cStick, external: e4 } = await setupContext(browser, { stickOnTerm: true });
    st.after(() => cStick.close());
    const stickRes = await readSchoolTimetable(cStick, ACCOUNT, '2025-2026-1', { timeoutMs: 1800 });
    assert.equal(stickRes.ok, false);
    assert.equal(stickRes.code, 'TERM_MISMATCH');
    assert.equal('courses' in stickRes, false, '学期未切过去绝不返回旧学期课程');
    assert.ok(e1.length + e2.length + e3.length + e4.length === 0);
  });

  await t.test('身份核对：页面学号不符直接拒绝；页面无学号时借学业页核对通过与不符两路', async st => {
    const { context: cBad } = await setupContext(browser, { studentCode: OTHER_ACCOUNT });
    st.after(() => cBad.close());
    const bad = await readSchoolTimetable(cBad, ACCOUNT, '2025-2026-1');
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'ACCOUNT_MISMATCH');
    assert.equal('courses' in bad, false);
    assert.ok(!bad.error.includes(OTHER_ACCOUNT) && !bad.error.includes(ACCOUNT), '错误文案不回显完整学号');

    const beforePages = cBad.pages().length;
    void beforePages;

    const { context: cViaOk } = await setupContext(browser, { studentCode: null, academicAccount: ACCOUNT });
    st.after(() => cViaOk.close());
    const okVia = await readSchoolTimetable(cViaOk, ACCOUNT, '2025-2026-1');
    assert.equal(okVia.ok, true, JSON.stringify(okVia));
    assert.equal(okVia.courses.length, 3);
    const strayOk = cViaOk.pages().filter(p => !p.isClosed() && new URL(p.url()).pathname.startsWith('/jwapp/sys/xywccx/'));
    assert.equal(strayOk.length, 0, '借用的临时学业页核对后已关闭');

    const { context: cViaBad } = await setupContext(browser, { studentCode: null, academicAccount: OTHER_ACCOUNT });
    st.after(() => cViaBad.close());
    const badVia = await readSchoolTimetable(cViaBad, ACCOUNT, '2025-2026-1');
    assert.equal(badVia.ok, false);
    assert.equal(badVia.code, 'ACCOUNT_MISMATCH');
    assert.equal('courses' in badVia, false);
  });

  await t.test('读取过程中学期确认后跳统一认证或学号被切换：均不返回课程', async st => {
    const { context: cCas } = await setupContext(browser, { casOnConfirm: true });
    st.after(() => cCas.close());
    const casRes = await readSchoolTimetable(cCas, ACCOUNT, '2025-2026-1', { timeoutMs: 6000 });
    assert.equal(casRes.ok, false);
    assert.equal(casRes.code, 'NEED_LOGIN');
    assert.equal('courses' in casRes, false);

    const { context: cTamper } = await setupContext(browser, { tamperAfterUpdateMs: 150 });
    st.after(() => cTamper.close());
    const tamperRes = await readSchoolTimetable(cTamper, ACCOUNT, '2025-2026-1', { timeoutMs: 8000 });
    assert.equal(tamperRes.ok, false);
    assert.equal(tamperRes.code, 'ACCOUNT_MISMATCH');
    assert.equal('courses' in tamperRes, false, '读取后学号核对失败不得返回课程');
  });

  await t.test('参数与边界：非法学期与空学号不打开页面；省略学期时使用页面当前学期', async st => {
    const { context, external } = await setupContext(browser, {});
    st.after(() => context.close());
    const baseCount = context.pages().length;
    const badTerm = await readSchoolTimetable(context, ACCOUNT, 'abc');
    assert.equal(badTerm.ok, false);
    assert.equal(badTerm.code, 'INVALID_TERM');
    assert.equal(context.pages().length, baseCount, '非法学期不新建标签');

    const noAccount = await readSchoolTimetable(context, '', '2025-2026-1');
    assert.equal(noAccount.ok, false);
    assert.equal(context.pages().length, baseCount, '缺学号不新建标签');

    const defaultTerm = await readSchoolTimetable(context, ACCOUNT, undefined);
    assert.equal(defaultTerm.ok, true, JSON.stringify(defaultTerm));
    assert.equal(defaultTerm.term, '2025-2026-2');
    assert.ok(defaultTerm.courses.length === 1 && defaultTerm.courses[0].courseName === '数据库原理');
    assert.deepEqual(external, []);
  });
});
