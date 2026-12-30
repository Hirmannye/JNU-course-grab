'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');
const Timetable = require('../public/lib/timetable.js');

const BROWSER_BLOCKED_PORTS = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

async function listenBrowserSafe(server) {
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise((resolve, reject) => {
      const onError = err => { server.off('listening', onListening); reject(err); };
      const onListening = () => { server.off('error', onError); resolve(); };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(0, '127.0.0.1');
    });
    if (!BROWSER_BLOCKED_PORTS.has(server.address().port)) return;
    await new Promise(resolve => server.close(resolve));
  }
  throw new Error('测试本地服务未分配到浏览器可用端口');
}

function sampleCourses() {
  const all = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
  return [
    {
      courseNumber: '01001', teachingClassId: 'TC-101', testTeachingClassId: '', term: '2026-2027-2', batchCode: 'B1',
      courseName: '数据结构(虚构)', teacherName: '教师甲', credits: 2.5, teachingPlace: '1-8周 星期一 第1-3节 A101',
      meetings: [{ day: 1, weeks: [1,2,3,4,5,6,7,8], periods: [1,2,3], room: 'A101' }, { day: 1, weeks: [1,2,3,4,5,6,7,8], periods: [7], room: 'A102' }],
      sources: ['目录快照'],
    },
    {
      courseNumber: '01001', teachingClassId: 'TC-102', testTeachingClassId: '', term: '2026-2027-2', batchCode: 'B1',
      courseName: '数据结构(另一班)', teacherName: '教师乙', credits: 2.5, teachingPlace: '1-8周 星期三 第5-6节 B202',
      meetings: [{ day: 3, weeks: [1,2,3,4], periods: [5,6], room: 'B202' }], sources: ['候选'],
    },
    {
      courseNumber: '02002', teachingClassId: 'TC-201', testTeachingClassId: 'LAB-01', term: '2026-2027-2', batchCode: 'B1',
      courseName: '操作系统(虚构)', teacherName: '教师丙', credits: null, teachingPlace: '',
      meetings: [{ day: 1, weeks: [1,2,3,4], periods: [2,3,4], room: 'C303' }], sources: ['计划清单'],
    },
    {
      courseNumber: '03003', teachingClassId: 'TC-301', testTeachingClassId: '', term: '2026-2027-2', batchCode: 'B2',
      courseName: '单周晚课(虚构)', teacherName: '教师丁', credits: 1.5, teachingPlace: '',
      meetings: [{ day: 2, weeks: '1-16周(单)', periods: '9-10', room: 'D401' }], sources: ['目录快照'],
    },
    {
      courseNumber: '03003', teachingClassId: 'TC-302', testTeachingClassId: '', term: '2026-2027-2', batchCode: 'B2',
      courseName: '双周晚课(虚构)', teacherName: '教师戊', credits: 1.5, teachingPlace: '',
      meetings: [{ day: 2, weeks: [2,4,6,8,10], periods: [2], room: 'D402' }], sources: ['目录快照'],
    },
    {
      courseNumber: '04004', teachingClassId: 'TC-401', testTeachingClassId: '', term: '2026-2027-2', batchCode: 'B2',
      courseName: '下午延时段课(虚构)', teacherName: '教师己', credits: 1, teachingPlace: '',
      meetings: [{ day: 4, weeks: all, periods: [13,14], room: 'E501' }], sources: ['目录快照'],
    },
    {
      courseNumber: '05005', teachingClassId: 'TC-501', testTeachingClassId: '', term: '2026-2027-2', batchCode: 'B3',
      courseName: '时间待核对课(虚构)', teacherName: '教师庚', credits: 2, teachingPlace: '周八第20节（待本人核对）',
      meetings: [], sources: ['手工录入'],
    },
  ];
}

test('课表学期预算按首选去重，排除已选与备选，保留缺失和冲突学分', () => {
  const rows = [
    { courseNumber: '01', credits: 2, selected: true },
    { courseNumber: '01', credits: 2 },
    { courseNumber: '02', credits: null },
    { courseNumber: '02', credits: 0.1 },
    { courseNumber: '03', credits: 5, fallbackOnly: true },
  ];
  const stats = () => Timetable.analyze(rows, 3).stats;
  assert.equal(stats().newCredits, 0.1);
  assert.equal(stats().unknownNewCount, 0);
  assert.equal(stats().dedupCredits, 2.1);
  rows.push({ courseNumber: '02', credits: 3 });
  assert.equal(stats().unknownNewCount, 1);
  assert.equal(stats().newCredits, 0);
});

test('只看首选：纯备选不参与渲染与冲突统计，独立与已选课程保留，学分合计不变', () => {
  const rows = [
    { courseNumber: 'A1', teachingClassId: 'A1-1', courseName: '首选课', credits: 3, teachingPlace: '1-16周 星期一 第1-2节 A101', meetings: [{ day: 1, weeks: [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16], periods: [1, 2], room: 'A101' }] },
    { courseNumber: 'A1', teachingClassId: 'A1-2', courseName: '首选课备选', credits: 3, fallbackOnly: true, teachingPlace: '1-16周 星期一 第1-2节 A102', meetings: [{ day: 1, weeks: [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16], periods: [1, 2], room: 'A102' }] },
    { courseNumber: 'B2', teachingClassId: 'B2-1', courseName: '独立课', credits: 2, teachingPlace: '1-16周 星期二 第3-4节 B201', meetings: [{ day: 2, weeks: [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16], periods: [3, 4], room: 'B201' }] },
    { courseNumber: 'C3', teachingClassId: 'C3-1', courseName: '已选上的备选', credits: 1, fallbackOnly: true, selected: true, teachingPlace: '1-16周 星期三 第5节 C301', meetings: [{ day: 3, weeks: [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16], periods: [5], room: 'C301' }] },
  ];
  const kept = Timetable.primaryOnly(rows);
  assert.deepEqual(kept.map(row => row.teachingClassId), ['A1-1', 'B2-1'], '课号命中已选仍排除纯备选');
  const all = Timetable.analyze(rows, 0);
  const only = Timetable.analyze(kept, 0);
  assert.ok(all.conflictPairs.length >= 1, '全部视图里首选与同段备选会报冲突');
  assert.equal(only.conflictPairs.length, 0, '只看首选时不再报备选冲突');
  assert.equal(only.courses.length, 2);
  assert.equal(only.stats.dedupCredits, 5, '学分只算首选：3 + 2');
  assert.equal(only.stats.dedupCredits, all.stats.dedupCredits, '切换视图不改变首选学分合计');
  assert.equal(Timetable.primaryOnly([]).length, 0);
  assert.equal(Timetable.primaryOnly([null, 1, {}]).length, 1, '非对象与空输入被忽略');
});
test('timetable 纯模型：按周筛选、连续合并与离散分开、节次按需延至16、冲突周次交集判定', () => {
  const courses = sampleCourses();

  const m3 = Timetable.analyze(courses, 3);
  assert.equal(m3.week, 3);
  assert.equal(m3.displayPeriods, 14, '第 14 节课程使纵向节次从 12 按需延至 14');
  const aBlocks = m3.courses.find(c => c.teachingClassId === 'TC-101').blocks;
  assert.equal(aBlocks.length, 2, '第 1-3 节连续合并为一块，第 7 节离散分开为第二块');
  assert.deepEqual(aBlocks.map(b => [b.startP, b.endP, b.span]), [[1, 3, 3], [7, 7, 1]]);
  assert.ok(!aBlocks.some(b => b.day === 2 && b.startP === 9), '第 3 周（奇数周）周二晚课匹配保留，此处确认无混入其它周');
  const oddCourse = m3.courses.find(c => c.teachingClassId === 'TC-301');
  assert.equal(oddCourse.blocks.length, 1, '第 3 周为奇数周，单周晚课应出现');
  const evenCourse = m3.courses.find(c => c.teachingClassId === 'TC-302');
  assert.equal(evenCourse.blocks.length, 0, '第 3 周双周晚课不应排入网格');

  // 第 2 周：单周晚课不出现，双周晚课出现在周二第 2 节
  const m2 = Timetable.analyze(courses, 2);
  assert.equal(m2.courses.find(c => c.teachingClassId === 'TC-301').blocks.length, 0);
  assert.equal(m2.courses.find(c => c.teachingClassId === 'TC-302').blocks.length, 1);

  // 冲突：TC-101（周一1-3节）与 TC-201（周一2-4节，第1-4周）在第1-3周重叠 -> 标冲突且明细含交集周
  assert.ok(m3.conflictPairs.length >= 1);
  const cf = m3.conflictPairs.find(c => c.day === 1);
  assert.ok(cf, '周一存在冲突明细');
  assert.equal(cf.startP, 2);
  assert.equal(cf.endP, 3);
  assert.equal(cf.weeksLabel, '3周', '指定第 3 周视图下冲突交集为第 3 周');

  // 全部周次：TC-301（周二2节仅偶数周 [2,4,6,8,10]）与 TC-301? 验证 odd/even 不共享周时视觉并排但不误标红
  const oddEven = [
    { courseNumber: 'X1', teachingClassId: 'C1', courseName: '单周甲', credits: 2, meetings: [{ day: 2, weeks: [1,3], periods: [2], room: 'R1' }] },
    { courseNumber: 'X2', teachingClassId: 'C2', courseName: '双周乙', credits: 2, meetings: [{ day: 2, weeks: [2,4], periods: [2], room: 'R2' }] },
  ];
  const mAll = Timetable.analyze(oddEven, 0);
  assert.equal(mAll.conflictPairs.length, 0, '单双周错开课程在全部周次视图共享格子但不构成真实周冲突');
  assert.equal(mAll.dayBlocks[2].length, 2, '两个错周课程都显示在周二第 2 节位置');
});

function fridayClasses() {
  return [[6, 7, 8], [10, 11, 12]].map((periods, index) => ({
    courseNumber: 'C1', teachingClassId: 'F' + index, courseName: '示例物流', credits: 2,
    meetings: [{ day: 5, weeks: [1, 2], periods }],
  }));
}

test('周五错时同课的两个首选均标重复，备选和同班多时段除外，异号同名同学分提示核对', () => {
  const [a, b] = fridayClasses();
  const model = Timetable.analyze([a, b]);
  assert.equal(model.conflictPairs.length, 0);
  assert.equal(model.stats.dedupCredits, 2);
  assert.deepEqual(model.courses.map(c => c.duplicate), ['重复首选', '重复首选']);
  assert.equal(Timetable.analyze([a, { ...b, fallbackOnly: true }]).multiClass.length, 0);
  assert.equal(Timetable.analyze([{ ...a, meetings: a.meetings.concat(b.meetings) }]).multiClass.length, 0);
  const similar = { ...b, courseNumber: 'C2', courseName: ' 示例 物流 ' };
  const review = Timetable.analyze([a, similar]);
  assert.equal(review.multiClass[0].label, '疑似重复');
  assert.equal(review.stats.dedupCredits, 4);
  assert.equal(Timetable.analyze([a, { ...similar, credits: 3 }]).multiClass.length, 0);
});

test('timetable 纯模型：学分按课程号去重、同课多班提示、时段/每日分布一致、空闲天数与未知时间单列', () => {
  const m = Timetable.analyze(sampleCourses(), 3);
  // 去重课程：01001(2.5)、02002(null)、03003(1.5 两个号不同 03003 合并 1.5)、04004(1)、05005(2) -> 5 门，学分 2.5+1.5+1+2 = 7
  assert.equal(m.stats.dedupCourseCount, 5);
  assert.equal(m.stats.dedupCredits, 7);
  assert.equal(m.stats.unknownCreditsCount, 1);
  assert.ok(m.multiClass.some(g => g.courseNumber === '01001' && g.count === 2 && g.classIds.includes('TC-101') && g.classIds.includes('TC-102')));

  const sumBands = m.stats.bandPeriods.reduce((acc, x) => acc + x.periods, 0);
  const sumDays = m.stats.dayPeriods.reduce((acc, x) => acc + x.periods, 0);
  assert.equal(sumBands, m.stats.periodCount, '上午+下午+晚上节数之和等于当前周总节数');
  assert.equal(sumDays, m.stats.periodCount, '每日节数之和等于当前周总节数');

  // 手工核对周一第3周：TC-101 1-3节(3,上午) + 7节(1,下午) + TC-201 2-4节(3,上午) => 上午6 下午1
  const mon = m.stats.dayPeriods[0].periods;
  assert.equal(mon, 7);
  assert.equal(m.stats.bandPeriods[0].periods, 6);
  assert.equal(m.stats.bandPeriods[2].periods, 4, '晚上段含单周晚课 9-10(2) 与第 13-14 节延时段(2)');
  assert.ok(m.stats.freeDayCount >= 1 && typeof m.stats.freeDaysLabel === 'string', '周日无课计入空闲天数');

  const unk = m.unknownEntries.filter(u => u.courseNumber === '05005');
  assert.equal(unk.length, 1);
  assert.match(unk[0].teachingPlace, /待本人核对/);
  const t05005 = m.courses.find(c => c.courseNumber === '05005');
  assert.equal(t05005.blocks.length, 0, '未知时间不排入网格');

  // 极端越界或空输入安全降级
  const empty = Timetable.analyze(null, 99);
  assert.equal(empty.week, 0);
  assert.equal(empty.allBlocks.length, 0);
  assert.equal(Timetable.analyze([], 25).week, 25);
});

function findEdge() {
  return [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean).find(p => fs.existsSync(p)) || null;
}

test('timetable 浏览器集成：严格 CSP 外部 JS/CSS 渲染、零内联样式、并排标红、点击详情、安全文本与打印横版样式', { timeout: 60_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge'); return; }

  const jsCode = fs.readFileSync(path.join(__dirname, '../public/lib/timetable.js'), 'utf8');
  const cssCode = fs.readFileSync(path.join(__dirname, '../public/timetable.css'), 'utf8');
  const htmlWithScript = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>timetable test</title><link rel="stylesheet" href="/timetable.css"></head><body><div id="host"></div><script src="/timetable.js"></script></body></html>';

  const server = http.createServer((req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'");
    if (req.url === '/timetable.js') { res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' }); res.end(jsCode); return; }
    if (req.url === '/timetable.css') { res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }); res.end(cssCode); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmlWithScript);
  });

  await listenBrowserSafe(server);

  let browser = null;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'networkidle' });
    await page.evaluate(() => {
      const host = document.getElementById('host');
      host.style.width = '930px';
      // 通过样式属性仅控制外层测试宿主宽度（不属于组件内部 DOM），再验证组件 100% 填充
    });

    const fixture = sampleCourses();
    const info = await page.evaluate(courses => {
      const host = document.getElementById('host');
      host.style.width = '930px';
      const ret = window.Timetable.render(host, courses, 3);
      return {
        hasApi: typeof window.Timetable.render === 'function',
        retWeek: ret && ret.week,
        viewClass: host.classList.contains('timetable-view'),
        blockCount: host.querySelectorAll('.tt-block').length,
      };
    }, fixture);
    assert.equal(info.hasApi, true);
    assert.equal(info.viewClass, true);
    assert.equal(info.retWeek, 3);
    assert.ok(info.blockCount >= 5);
    await page.evaluate(rows => window.Timetable.render(document.getElementById('host'), rows, 0), fridayClasses());
    const duplicates = page.locator('#host .tt-block[aria-label*="重复首选"]');
    assert.equal(await duplicates.count(), 2);
    await duplicates.first().click();
    const detail = await page.locator('#host [data-role="detail"]').textContent();
    assert.match(detail, /重复首选.*F1/);
    assert.doesNotMatch(detail, /无冲突|实验班号/);
    assert.match(await page.locator('#host [data-role="conflicts"]').textContent(), /重复首选/);

    // 同步替换检查：立即再渲染第二周，不遗留第 3 周的单周晚课块
    const replaced = await page.evaluate(courses => {
      const host = document.getElementById('host');
      window.Timetable.render(host, courses, 2);
      const hasOdd = Array.from(host.querySelectorAll('.tt-b-name')).some(n => n.textContent.includes('单周晚课'));
      window.Timetable.render(host, courses, 3);
      const hasOddBack = Array.from(host.querySelectorAll('.tt-b-name')).some(n => n.textContent.includes('单周晚课'));
      return { hasOdd, hasOddBack, roots: host.querySelectorAll('.tt-root').length };
    }, fixture);
    assert.deepEqual(replaced, { hasOdd: false, hasOddBack: true, roots: 1 }, '同步替换内容且无重复根节点');

    // CSP 安全 DOM：组件内部无 style 属性、无内联事件、无 script/img 注入
    const xssFixture = fixture.concat([{
      courseNumber: 'XSS1', teachingClassId: 'TC-XSS', courseName: '<img src=x onerror="window.__pwned=1">测试课',
      credits: 1, meetings: [{ day: 6, weeks: [3], periods: [5], room: '<b>教室</b>' }], sources: ['测试'],
    }]);
    const cspCheck = await page.evaluate(courses => {
      const host = document.getElementById('host');
      window.Timetable.render(host, courses, 3);
      const all = Array.from(host.querySelectorAll('*'));
      const inlineStyleCount = all.filter(n => n.hasAttribute('style')).length;
      const inlineAttrCount = all.filter(n => Array.from(n.attributes).some(a => /^on/i.test(a.name))).length;
      const gridCard = host.querySelector('.tt-grid-card');
      return {
        inlineStyleCount, inlineAttrCount,
        injectedImgs: host.querySelectorAll('img, script, b').length,
        pwned: Boolean(window.__pwned),
        literalNamePresent: Array.from(host.querySelectorAll('.tt-b-name')).some(n => n.textContent.includes('<img src=x')),
        overflowX: gridCard.scrollWidth - gridCard.clientWidth,
      };
    }, xssFixture);
    assert.equal(cspCheck.inlineStyleCount, 0, '组件内部零内联 style 属性');
    assert.equal(cspCheck.inlineAttrCount, 0, '组件内部零 on* 事件属性');
    assert.equal(cspCheck.injectedImgs, 0);
    assert.equal(cspCheck.pwned, false);
    assert.equal(cspCheck.literalNamePresent, true, '恶意样式字符串按纯文本展示');
    assert.ok(cspCheck.overflowX <= 1, `930px 容器下课表网格不横向溢出，实际 ${cspCheck.overflowX}px`);

    // 并排车道位置不重叠 + 冲突标红计算样式 + 点击与键盘详情
    const interact = await page.evaluate(courses => {
      const host = document.getElementById('host');
      window.Timetable.render(host, courses, 3);
      const blocks = Array.from(host.querySelectorAll('.tt-block'));
      const conflicts = blocks.filter(b => b.classList.contains('is-conflict'));
      const monConflict = conflicts.filter(b => b.parentElement.getAttribute('data-day') === '1');
      const rects = monConflict.map(b => b.getBoundingClientRect());
      let laneOverlap = false;
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
        const horizOverlap = Math.min(rects[i].right, rects[j].right) - Math.max(rects[i].left, rects[j].left);
        const vertOverlap = Math.min(rects[i].bottom, rects[j].bottom) - Math.max(rects[i].top, rects[j].top);
        if (horizOverlap > 1 && vertOverlap > 1) laneOverlap = true;
      }
      const conflictColor = getComputedStyle(monConflict[0]).borderLeftColor;
      // 点第 1 块
      blocks[0].click();
      const detail1 = host.querySelector('[data-role="detail"]').textContent;
      // 键盘触发另一块
      const other = blocks[blocks.length - 1];
      other.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const detail2 = host.querySelector('[data-role="detail"]').textContent;
      // 第 1 节块顶对齐左侧第 1 节行
      const p1Block = blocks.find(b => b.className.includes('tt-top-1'));
      const slot1 = host.querySelector('.tt-period-slot');
      const alignedDiff = Math.abs(p1Block.getBoundingClientRect().top - slot1.getBoundingClientRect().top);
      const canvasHeight = host.querySelector('.tt-canvas-p14').getBoundingClientRect().height;
      return {
        conflictBlocks: conflicts.length, monConflictCount: monConflict.length, laneOverlap, conflictColor,
        detail1, detail2, alignedDiff, canvasHeight, rowHeight: slot1.getBoundingClientRect().height,
        unknownText: host.querySelector('[data-role="unknown"]').textContent,
      };
    }, xssFixture);
    assert.ok(interact.monConflictCount >= 2);
    assert.equal(interact.laneOverlap, false, '并排冲突车道在视觉上互不覆盖');
    assert.equal(interact.conflictColor, 'rgb(220, 38, 38)', '冲突课块左边框为红色');
    assert.match(interact.detail1, /课程详情/);
    assert.notEqual(interact.detail1, interact.detail2, '点击不同课块切换详情');
    assert.match(interact.detail2, /教室|TJKC|时段|来源|学分/);
    assert.ok(interact.alignedDiff <= 6, `首节课块与左侧第 1 节标尺对齐（偏差 ${interact.alignedDiff}px）`);
    assert.ok(Math.abs(interact.canvasHeight - 14 * interact.rowHeight) < 1, '14 节画布与标尺等高');
    assert.match(interact.unknownText, /时间待核对课/);

    // 课块学分：每个彩块直接显示学分（含未知），单节/最窄车道/冲突块内完整可见，aria-label 同步
    const creditCheck = await page.evaluate(courses => {
      const host = document.getElementById('host');
      window.Timetable.render(host, courses, 3);
      const blocks = Array.from(host.querySelectorAll('.tt-block'));
      const creditOf = b => b.querySelector('.tt-b-credit');
      const inside = (child, parent) => {
        const c = child.getBoundingClientRect();
        const p = parent.getBoundingClientRect();
        return c.width > 0 && c.height > 0 && c.left >= p.left - 1 && c.right <= p.right + 1 && c.top >= p.top - 1 && c.bottom <= p.bottom + 1;
      };
      const unknownBlock = blocks.find(b => creditOf(b) && creditOf(b).getAttribute('data-credits') === 'unknown');
      const singles = blocks.filter(b => b.classList.contains('tt-h-1'));
      const narrowest = blocks.slice().sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width)[0];
      const conflict = blocks.find(b => b.classList.contains('is-conflict'));
      const names = blocks.map(b => b.querySelector('.tt-b-name').textContent);
      return {
        blockCount: blocks.length,
        missing: blocks.filter(b => !creditOf(b)).length,
        duplicate: blocks.filter(b => b.querySelectorAll('.tt-b-credit').length > 1).length,
        ariaSynced: blocks.filter(b => !b.getAttribute('aria-label').includes(creditOf(b).textContent)).length,
        knownSample: creditOf(blocks[0]).textContent,
        unknownText: unknownBlock ? creditOf(unknownBlock).textContent : '',
        unknownAria: unknownBlock ? unknownBlock.getAttribute('aria-label') : '',
        singleCount: singles.length,
        singleInside: singles.every(b => inside(creditOf(b), b)),
        narrowestWidth: Math.round(narrowest.getBoundingClientRect().width),
        narrowestInside: inside(creditOf(narrowest), narrowest),
        narrowestFontSize: parseFloat(getComputedStyle(creditOf(narrowest)).fontSize),
        conflictInside: conflict ? inside(creditOf(conflict), conflict) : false,
        conflictAria: conflict ? conflict.getAttribute('aria-label') : '',
        conflictCredit: conflict ? creditOf(conflict).textContent : '',
        nameKept: names.includes('数据结构(虚构)'),
        overflowBlocks: blocks.filter(b => b.scrollWidth > b.clientWidth + 1).length,
      };
    }, fixture);
    assert.ok(creditCheck.blockCount >= 5);
    assert.equal(creditCheck.missing, 0, '每个彩色课块都有 .tt-b-credit');
    assert.equal(creditCheck.duplicate, 0, '每个课块只有一个学分元素');
    assert.equal(creditCheck.ariaSynced, 0, 'aria-label 含与可见文本一致的学分');
    assert.equal(creditCheck.knownSample, '2.5 学分', '已知学分按 n 学分显示');
    assert.equal(creditCheck.unknownText, '学分未知', '未知学分不猜 0');
    assert.match(creditCheck.unknownAria, /学分未知/, '未知学分的 aria-label 同步');
    assert.ok(creditCheck.singleCount >= 1, '存在单节块的用例');
    assert.equal(creditCheck.singleInside, true, '单节课块的学分完整落在块内');
    assert.equal(creditCheck.narrowestInside, true, '最窄车道的学分未被横向裁切');
    assert.ok(creditCheck.narrowestFontSize >= 9, '窄道学分不低于 9px 仍可读');
    assert.equal(creditCheck.conflictInside, true, '冲突课块的学分仍完整可见');
    assert.match(creditCheck.conflictAria, /学分/);
    assert.match(creditCheck.conflictAria, /存在时间冲突/);
    assert.match(creditCheck.conflictCredit, /学分/);
    assert.equal(creditCheck.nameKept, true, '原 tt-b-name 内容保持');
    assert.equal(creditCheck.overflowBlocks, 0, '学分元素未把课块撑出横向溢出');

    // 窄屏（720px 宿主）：学分仍完整落在块内，不依赖悬浮或点开
    await page.setViewportSize({ width: 780, height: 900 });
    const narrowCheck = await page.evaluate(courses => {
      const host = document.getElementById('host');
      host.style.width = '720px';
      window.Timetable.render(host, courses, 3);
      const blocks = Array.from(host.querySelectorAll('.tt-block'));
      const inside = (child, parent) => {
        const c = child.getBoundingClientRect();
        const p = parent.getBoundingClientRect();
        return c.width > 0 && c.height > 0 && c.left >= p.left - 1 && c.right <= p.right + 1 && c.top >= p.top - 1 && c.bottom <= p.bottom + 1;
      };
      return {
        total: blocks.length,
        missing: blocks.filter(b => !b.querySelector('.tt-b-credit')).length,
        clipped: blocks.filter(b => !inside(b.querySelector('.tt-b-credit'), b)).length,
        minFont: Math.min(...blocks.map(b => parseFloat(getComputedStyle(b.querySelector('.tt-b-credit')).fontSize))),
        overflow: blocks.filter(b => b.scrollWidth > b.clientWidth + 1).length,
      };
    }, fixture);
    assert.equal(narrowCheck.missing, 0, '窄屏下每个课块仍有学分');
    assert.equal(narrowCheck.clipped, 0, '窄屏下学分完整落在块内');
    assert.ok(narrowCheck.minFont >= 9, '窄屏学分字号不低于 9px');
    assert.equal(narrowCheck.overflow, 0, '窄屏下学分不撑破课块');
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.evaluate(() => { document.getElementById('host').style.width = '930px'; });
    // @media print 紧凑横版：step 变为 44px，详情隐藏，几何仍对齐
    await page.emulateMedia({ media: 'print' });
    const printInfo = await page.evaluate(() => {
      const host = document.getElementById('host');
      const canvas = host.querySelector('.tt-canvas-p14');
      const p1Block = Array.from(host.querySelectorAll('.tt-block')).find(b => b.className.includes('tt-top-1'));
      const slot1 = host.querySelector('.tt-period-slot');
      let landscapeRule = false;
      for (const sheet of Array.from(document.styleSheets)) {
        for (const rule of Array.from(sheet.cssRules || [])) {
          if (rule.cssText && rule.cssText.includes('landscape')) landscapeRule = true;
        }
      }
      return {
        canvasH: getComputedStyle(canvas).height,
        blockTop: getComputedStyle(p1Block).top,
        slotH: getComputedStyle(slot1).height,
        detailDisplay: getComputedStyle(host.querySelector('[data-role="detail"]')).display,
        landscapeRule,
      };
    });
    assert.equal(printInfo.landscapeRule, true, '@page 包含 A4 landscape');
    assert.equal(printInfo.canvasH, '616px', '打印态 14 节画布按 14*44=616px 紧凑收缩');
    assert.equal(printInfo.slotH, '44px', '打印态标尺行高同步 44px');
    assert.equal(printInfo.blockTop, '3px');
    assert.equal(printInfo.detailDisplay, 'none', '打印态隐藏交互详情面板');

    assert.deepEqual(errors, [], `页面与 CSP 零报错：${errors.join(' | ')}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});


test('workspace 双页 API 与独立课表页：七页顺序、相邻页、退出重入不重复挂载', { timeout: 60_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge'); return; }
  const rootDir = path.join(__dirname, '..');
  const files = {
    '/lib/workspace.js': path.join(rootDir, 'public/lib/workspace.js'),
    '/course-rules.js': path.join(rootDir, 'public/lib/course-rules.js'),
    '/lib/timetable.js': path.join(rootDir, 'public/lib/timetable.js'),
    '/timetable-panel.js': path.join(rootDir, 'public/lib/timetable-panel.js'),
    '/timetable.css': path.join(rootDir, 'public/timetable.css'),
    '/style.css': path.join(rootDir, 'public/style.css'),
  };
  const pageButtons = ['profilesPage', 'creditsPage', 'planningPage', 'catalogPage', 'grabTasksPage', 'snipTasksPage', 'presetsPage', 'timetablePage']
    .map((id, i) => `<button type="button" aria-controls="${id}"${i === 4 ? ' aria-current="page"' : ''}><span class="nav-text">${id}</span></button>`).join('');
  const pages = ['profilesPage', 'creditsPage', 'planningPage', 'catalogPage', 'grabTasksPage', 'snipTasksPage', 'presetsPage', 'timetablePage']
    .map(id => `<section class="workspace-page" id="${id}" hidden>${id}</section>`).join('');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/timetable.css"></head><body>
  <div id="appShell"><button id="toggleSidebarButton" aria-controls="workspaceNav"></button><div class="sidebar-pane-actions"><button id="splitViewButton"></button><button id="closeSplitButton" hidden></button><button id="swapPanesButton" hidden></button></div><nav id="workspaceNav">${pageButtons}</nav>
  <div id="workspacePanes"><section id="pane1"><button class="pane-title" id="pane1Title"></button>${pages.replace('<section class="workspace-page" id="timetablePage" hidden>timetablePage</section>', `<section class="workspace-page" id="timetablePage" hidden><header class="schedule-head"><h2 id="timetableTitle">我的课表</h2><select id="timetableTerm"></select><select id="timetableWeek"></select><button id="readTimetableCredits"></button><button id="exportTimetableButton"></button><button id="printTimetableButton"></button><button id="closeTimetableButton"></button></header><div class="schedule-filters"><label><input type="checkbox" value="selected">本期已选</label><label><input type="checkbox" value="tasks">活动已选</label><label><input type="checkbox" id="timetablePrimaryOnly">只看首选</label><label><input type="checkbox" value="preset">选课预设</label><select id="timetablePreset"></select><label><input type="checkbox" value="past">过往学期</label><span id="timetableStatus"></span></div><div class="schedule-scroll"><h2 id="timetablePrintTitle"></h2><div class="timetable-view" id="timetableView"></div><div id="timetableUnscheduled" class="timetable-unscheduled"></div></div></section></section>`)}
  <section id="pane2" hidden><button class="pane-title" id="pane2Title"></button></section></div></div>
  <script src="/lib/workspace.js"></script><script src="/course-rules.js"></script><script src="/lib/timetable.js"></script><script src="/timetable-panel.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (req.url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (files[req.url]) { res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(files[req.url])); return; }
    res.writeHead(404); res.end('not found');
  });
  await listenBrowserSafe(server);
  let browser = null;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
    const api = await page.evaluate(() => {
      const changes = [];
      window.workspace = window.bindWorkspacePanes(() => changes.push('change'));
      const initial = window.workspace.getState();
      const buttonsSingle = { split: !document.getElementById('splitViewButton').hidden, close: !document.getElementById('closeSplitButton').hidden, swap: !document.getElementById('swapPanesButton').hidden };
      window.workspace.openPage('profilesPage');
      const afterProfile = window.workspace.getState();
      window.workspace.openAdjacentPage('presetsPage');
      const afterAdjacent = window.workspace.getState();
      window.workspace.openPair('catalogPage', 'presetsPage');
      const afterPair = window.workspace.getState();
      const buttonsPair = { split: !document.getElementById('splitViewButton').hidden, close: !document.getElementById('closeSplitButton').hidden, swap: !document.getElementById('swapPanesButton').hidden };
      const swapped = window.workspace.swapPanes();
      const afterSwap = window.workspace.getState();
      const buttonsSplit = { split: !document.getElementById('splitViewButton').hidden, close: !document.getElementById('closeSplitButton').hidden, swap: !document.getElementById('swapPanesButton').hidden };
      window.workspace.swapPanes();
      const afterSwapBack = window.workspace.getState();
      window.workspace.openPage('timetablePage', { pane: 2 });
      const beforeOpen = window.workspace.getState();
      const course = { courseNumber: 'C100', courseName: '虚构课表课', teachingClassId: 'T100', term: '2026-2027-2', batchCode: 'B1', credit: 2, teachingPlace: '1-8周 星期一 第1节-第2节 A101' };
      const workbench = {
        workspace: window.workspace,
        state: { activeProfileId: 'p-sim', presets: [], settings: { creditTerm: '2026-2027-2', termCredits: 2, termCreditLimit: 22 }, selectedCourses: [course], timetableSelectedCourses: [course], pastTermCourses: [], courses: [], catalogs: [] },
        loadedCatalogs: new Map(),
        readTermCredits: async () => ({ creditTerm: '2026-2027-2' }),
        pastTermCourses: [],
      };
      window.__pastWorkbench = workbench;
      window.__pastLoadCount = 0;
      workbench.loadPastTermCourses = async () => {
        window.__pastLoadCount += 1;
        workbench.pastTermCourses = [{ term: '2025-2026-1', courseNumber: 'P100', courseName: '过往待排课', credits: 2, teachingClassId: '', teachingPlace: '', scheduleMissing: true }];
      };
      window.__panel = window.createTimetablePanel(workbench, { api: async () => ({ catalog: {} }), downloadFn: async () => {} });
      window.__panel.open('selected');
      return { changes, initial, afterProfile, afterAdjacent, afterPair, buttonsSingle, buttonsPair, swapped, afterSwap, buttonsSplit, afterSwapBack, beforeOpen };
    });
    assert.deepEqual(api.initial.pageIds, ['profilesPage', 'creditsPage', 'planningPage', 'catalogPage', 'grabTasksPage', 'snipTasksPage', 'presetsPage', 'timetablePage']);
    assert.equal(api.initial.pane1PageId, 'grabTasksPage', '初始页为抢课页');
    assert.equal(api.afterProfile.pane1PageId, 'profilesPage');
    assert.deepEqual([api.afterAdjacent.split, api.afterAdjacent.pane1PageId, api.afterAdjacent.pane2PageId], [true, 'profilesPage', 'presetsPage']);
    assert.deepEqual([api.afterPair.pane1PageId, api.afterPair.pane2PageId], ['catalogPage', 'presetsPage']);
    assert.deepEqual(api.buttonsSingle, { split: true, close: false, swap: false }, '单页只显示双页按钮');
    assert.deepEqual(api.buttonsPair, { split: false, close: true, swap: true }, '双页显示单页与交换按钮');
    assert.equal(api.swapped, true);
    assert.deepEqual([api.afterSwap.pane1PageId, api.afterSwap.pane2PageId], ['presetsPage', 'catalogPage'], '交换左右页');
    assert.equal(api.afterSwap.activePageId, 'catalogPage', '交换后焦点页面保持');
    assert.deepEqual([api.afterSwapBack.pane1PageId, api.afterSwapBack.pane2PageId], ['catalogPage', 'presetsPage'], '再次交换恢复');
    assert.equal(api.afterSwapBack.activePageId, 'catalogPage');
    assert.deepEqual([api.beforeOpen.pane1PageId, api.beforeOpen.pane2PageId], ['catalogPage', 'timetablePage']);
    await page.waitForFunction(() => !document.getElementById('timetablePage').hidden && document.querySelectorAll('#timetableView .tt-block').length === 1, null, { timeout: 8000 });
    const opened = await page.evaluate(() => ({ visible: !document.getElementById('timetablePage').hidden, blocks: document.querySelectorAll('#timetableView .tt-block').length, roots: document.querySelectorAll('#timetableView .tt-root').length, active: document.querySelector('#workspaceNav [aria-current]')?.getAttribute('aria-controls') }));
    assert.deepEqual(opened, { visible: true, blocks: 1, roots: 1, active: 'timetablePage' });
    const defaultFilters = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#timetablePage .schedule-filters input[value]')].map(input => [input.value, input.checked])));
    assert.deepEqual(defaultFilters, { selected: true, tasks: false, preset: false, past: false }, '默认只勾本期已选');
    await page.check('#timetablePage input[value="past"]');
    await page.waitForFunction(() => document.querySelectorAll('#timetableUnscheduled li').length === 1);
    assert.match(await page.innerText('#timetableUnscheduled'), /过往待排课.*班号待核对.*上课时间待核对/);
    assert.equal(await page.evaluate(() => window.__pastLoadCount), 1, '首次勾选过往学期读取一次');
    await page.uncheck('#timetablePage input[value="past"]');
    await page.evaluate(() => { window.__pastWorkbench.pastTermCourses = []; });
    await page.check('#timetablePage input[value="past"]');
    await page.waitForFunction(() => window.__pastLoadCount === 2 && document.querySelectorAll('#timetableUnscheduled li').length === 1, null, { timeout: 8000 });
    assert.equal(await page.evaluate(() => window.__pastLoadCount), 2, '重勾过往学期可再次读取');
    assert.match(await page.innerText('#timetableUnscheduled'), /未排课/);
    await page.evaluate(() => { document.getElementById('catalogPage').dataset.keep = 'yes'; });
    const splitStart = await page.evaluate(() => {
      const left = document.getElementById('pane1').getBoundingClientRect().width;
      const right = document.getElementById('pane2').getBoundingClientRect().width;
      const splitter = document.querySelector('.workspace-splitter');
      return { left, right, hidden: splitter.hidden, ratio: Number(splitter.getAttribute('aria-valuenow')) };
    });
    assert.equal(splitStart.hidden, false, '双页显示分隔线');
    assert.equal(splitStart.ratio, 50, '初始比例 50%');
    assert.ok(Math.abs(splitStart.left - splitStart.right) < 1, '扣除分隔条后均分可用宽度');
    const splitterBox = await page.locator('.workspace-splitter').boundingBox();
    await page.mouse.move(splitterBox.x + splitterBox.width / 2, splitterBox.y + splitterBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(splitterBox.x + 160, splitterBox.y + splitterBox.height / 2, { steps: 5 });
    await page.mouse.up();
    const dragged = await page.evaluate(() => {
      const left = document.getElementById('pane1').getBoundingClientRect().width;
      const right = document.getElementById('pane2').getBoundingClientRect().width;
      return { left, right, ratio: Number(document.querySelector('.workspace-splitter').getAttribute('aria-valuenow')) };
    });
    assert.ok(dragged.left > splitStart.left + 60, '左页拖宽 ' + JSON.stringify({ splitStart, dragged }));
    assert.ok(dragged.right < splitStart.right - 60, '右页联动变窄');
    assert.ok(dragged.ratio > 50 && dragged.ratio < 90, '拖动比例落在合法区间');
    const splitterBox2 = await page.locator('.workspace-splitter').boundingBox();
    await page.mouse.move(splitterBox2.x + 5, splitterBox2.y + 10);
    await page.mouse.down();
    await page.mouse.move(100, splitterBox2.y + 10);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.equal(await page.locator('.workspace-splitter').getAttribute('aria-valuenow'), String(dragged.ratio));
    await page.mouse.move(splitterBox2.x + splitterBox2.width / 2, splitterBox2.y + splitterBox2.height / 2);
    await page.mouse.down();
    await page.mouse.move(1270, splitterBox2.y + splitterBox2.height / 2, { steps: 5 });
    await page.mouse.up();
    assert.equal(await page.locator('.workspace-splitter').getAttribute('aria-valuenow'), '80', '拖动越界钳制到 80%');
    await page.locator('.workspace-splitter').focus();
    await page.keyboard.press('End');
    assert.equal(await page.locator('.workspace-splitter').getAttribute('aria-valuenow'), '80', 'End 到最大比例');
    await page.keyboard.press('Home');
    assert.equal(await page.locator('.workspace-splitter').getAttribute('aria-valuenow'), '20', 'Home 到最小比例');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('.workspace-splitter').getAttribute('aria-valuenow'), '22', '方向键微调');
    const beforeResize = await page.evaluate(() => {
      const left = document.getElementById('pane1').getBoundingClientRect().width;
      const right = document.getElementById('pane2').getBoundingClientRect().width;
      return left / (left + right);
    });
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.waitForTimeout(120);
    const afterResize = await page.evaluate(() => {
      const left = document.getElementById('pane1').getBoundingClientRect().width;
      const right = document.getElementById('pane2').getBoundingClientRect().width;
      return left / (left + right);
    });
    assert.ok(Math.abs(afterResize - beforeResize) < 0.03, '窗口缩放保持比例');
    await page.setViewportSize({ width: 1280, height: 860 });
    assert.equal(await page.evaluate(() => document.getElementById('catalogPage').dataset.keep), 'yes', '拖动不移除页面 DOM');
    await page.evaluate(() => window.__panel.close());
    const splitClosed = await page.evaluate(() => ({
      visible: !document.getElementById('timetablePage').hidden,
      blocks: document.querySelectorAll('#timetableView .tt-block').length,
      roots: document.querySelectorAll('#timetableView .tt-root').length,
      active: document.querySelector('#workspaceNav [aria-current]')?.getAttribute('aria-controls'),
    }));
    assert.deepEqual(splitClosed, { visible: true, blocks: 1, roots: 1, active: 'catalogPage' }, '双页关闭只交焦点，保留课表与另一页');
    await page.click('#closeSplitButton');
    const collapsed = await page.evaluate(() => ({ ...window.workspace.getState(), visible: !document.getElementById('timetablePage').hidden }));
    assert.equal(collapsed.split, false);
    assert.equal(collapsed.visible, false);
    await page.evaluate(() => window.__panel.open('selected'));
    await page.waitForFunction(() => !document.getElementById('timetablePage').hidden && document.querySelectorAll('#timetableView .tt-block').length === 1, null, { timeout: 8000 });
    await page.evaluate(() => window.__panel.close());
    const singleClosed = await page.evaluate(() => ({ visible: !document.getElementById('timetablePage').hidden, active: document.querySelector('#workspaceNav [aria-current]')?.getAttribute('aria-controls') }));
    assert.equal(singleClosed.visible, false, '单页关闭后隐藏');
    assert.equal(singleClosed.active, 'catalogPage', '单页关闭返回上一页');
    await page.evaluate(() => window.__panel.open('selected'));
    await page.waitForFunction(() => !document.getElementById('timetablePage').hidden && document.querySelectorAll('#timetableView .tt-block').length === 1, null, { timeout: 8000 });
    await page.evaluate(() => window.workspace.openPage('grabTasksPage'));
    await page.waitForFunction(() => document.getElementById('timetablePage').hidden);
    await page.evaluate(() => window.__panel.syncPage());
    const hiddenSync = await page.evaluate(() => ({ visible: !document.getElementById('timetablePage').hidden, active: document.querySelector('#workspaceNav [aria-current]')?.getAttribute('aria-controls'), children: document.getElementById('timetableView').childElementCount }));
    assert.deepEqual(hiddenSync, { visible: false, active: 'grabTasksPage', children: 0 }, 'syncPage 隐藏时只清理不导航');
    await page.evaluate(() => window.__panel.open('selected'));
    await page.waitForFunction(() => !document.getElementById('timetablePage').hidden && document.querySelectorAll('#timetableView .tt-block').length === 1, null, { timeout: 8000 });
    await page.evaluate(() => window.__panel.reset());
    const afterReset = await page.evaluate(() => ({ visible: !document.getElementById('timetablePage').hidden, active: document.querySelector('#workspaceNav [aria-current]')?.getAttribute('aria-controls'), children: document.getElementById('timetableView').childElementCount }));
    assert.deepEqual(afterReset, { visible: true, active: 'timetablePage', children: 0 }, 'reset 只释放状态不导航');
    await page.evaluate(() => window.__panel.syncPage());
    await page.waitForFunction(() => document.querySelectorAll('#timetableView .tt-block').length === 1, null, { timeout: 8000 });
    const afterSync = await page.evaluate(() => ({ visible: !document.getElementById('timetablePage').hidden, blocks: document.querySelectorAll('#timetableView .tt-block').length, roots: document.querySelectorAll('#timetableView .tt-root').length }));
    assert.deepEqual(afterSync, { visible: true, blocks: 1, roots: 1 }, '已显示后 syncPage 只 refresh 且不重复挂载');
    await page.evaluate(() => window.__panel.close());
    await page.evaluate(() => window.__panel.open('selected'));
    await page.waitForFunction(() => !document.getElementById('timetablePage').hidden && document.querySelectorAll('#timetableView .tt-block').length === 1, null, { timeout: 8000 });
    const reopened = await page.evaluate(() => ({ blocks: document.querySelectorAll('#timetableView .tt-block').length, roots: document.querySelectorAll('#timetableView .tt-root').length }));
    assert.deepEqual(reopened, { blocks: 1, roots: 1 }, '重入不重复挂载');
    const closeFlow = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('.pane-close-button')].map(btn => ({ className: btn.className, aria: btn.getAttribute('aria-label'), pane: btn.getAttribute('data-pane-close'), text: btn.textContent }));
      window.workspace.openPair('catalogPage', 'presetsPage');
      const split = window.workspace.getState();
      document.querySelector('.pane-close-button[data-pane-close="2"]').click();
      const oneClosed = window.workspace.getState();
      document.querySelector('.pane-close-button[data-pane-close="1"]').click();
      const allClosed = window.workspace.getState();
      if (!document.getElementById('pane1').hidden) throw new Error('空窗口仍显示页头');
      const emptyClass = document.getElementById('workspacePanes').classList.contains('is-empty');
      const visiblePages = [...document.querySelectorAll('.workspace-page')].filter(p => !p.hidden).length;
      document.querySelector('#workspaceNav button[aria-controls="grabTasksPage"]').click();
      const restored = window.workspace.getState();
      return { buttons, split, oneClosed, allClosed, emptyClass, visiblePages, restored };
    });
    assert.deepEqual(closeFlow.buttons.map(b => [b.className, b.aria, b.pane, b.text]), [
      ['pane-close-button', '关闭页面 1', '1', '×'], ['pane-close-button', '关闭页面 2', '2', '×'],
    ], '每页动态 × 按钮与 DOM 契约');
    assert.deepEqual([closeFlow.split.pane1PageId, closeFlow.split.pane2PageId], ['catalogPage', 'presetsPage']);
    assert.deepEqual([closeFlow.oneClosed.split, closeFlow.oneClosed.pane1PageId, closeFlow.oneClosed.pane2PageId], [false, 'catalogPage', null], '关闭一页后剩余单页');
    assert.deepEqual([closeFlow.allClosed.pane1PageId, closeFlow.allClosed.pane2PageId, closeFlow.allClosed.activePageId], [null, null, null], '关闭全部为空窗口');
    assert.equal(closeFlow.emptyClass, true, '空窗口 class is-empty');
    assert.equal(closeFlow.visiblePages, 0);
    assert.deepEqual([closeFlow.restored.split, closeFlow.restored.pane1PageId], [false, 'grabTasksPage'], '点击侧栏恢复单页');
    assert.deepEqual(errors, [], '页面零未捕获异常');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('timetable-panel 学期中英文混合时仍按单学期分组、补时间与学分并正常选课显示（a24 复现）', { timeout: 60_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge'); return; }

  const rootDir = path.join(__dirname, '..');
  const files = {
    '/course-rules.js': path.join(rootDir, 'public/lib/course-rules.js'),
    '/timetable.js': path.join(rootDir, 'public/lib/timetable.js'),
    '/lib/timetable.js': path.join(rootDir, 'public/lib/timetable.js'),
    '/timetable-panel.js': path.join(rootDir, 'public/lib/timetable-panel.js'),
    '/timetable.css': path.join(rootDir, 'public/timetable.css'),
  };
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="/timetable.css"></head><body>
  <dialog id="timetableDialog"><header><select id="timetableTerm"></select><select id="timetableWeek"></select>
  <button id="readTimetableCredits" type="button">读取学分</button><button id="exportTimetableButton" type="button">导出</button>
  <button id="printTimetableButton" type="button">打印</button><button id="closeTimetableButton" type="button">关闭</button></header>
  <div class="schedule-filters">
    <label><input type="checkbox" value="selected">已选</label>
    <label><input type="checkbox" value="tasks">任务</label><label><input type="checkbox" value="preset">预设</label>
    <select id="timetablePreset"></select><input type="checkbox" id="timetablePrimaryOnly">
    <span id="timetableStatus"></span></div>
  <div class="schedule-scroll"><h2 id="timetablePrintTitle"></h2><div id="timetableView"></div></div></dialog>
  <script src="/course-rules.js"></script><script src="/timetable.js"></script><script src="/timetable-panel.js"></script></body></html>`;

  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (files[req.url]) {
      res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8' });
      res.end(fs.readFileSync(files[req.url]));
      return;
    }
    res.writeHead(404); res.end('not found');
  });
  await listenBrowserSafe(server);

  let browser = null;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
    await page.evaluate(() => {
      const codeTerm = '2026-2027-2';
      const cnTerm = '2026-2027学年 第2学期';
      const catalog = {
        schemaVersion: 1, kind: 'course-catalog', term: codeTerm, batchCode: 'B1', complete: true,
        rows: [{ courseNumber: 'CA001', teachingClassId: 'TC-A', courseName: '目录补全课', credit: 2.5, teachingPlace: '1-16周 星期一 第1节-第2节 虚构A101' }],
      };
      const workbench = {
        state: {
          activeProfileId: 'prof-sim', presets: [], settings: { creditTerm: codeTerm, termCredits: 4, termCreditLimit: 22 },
          selectedCourses: [{ courseNumber: 'CA001', courseName: '目录补全课', teachingClassId: 'TC-A', term: cnTerm, batchCode: 'B1' }],
          courses: [{ courseNumber: 'CB002', courseName: '代码学期课', teachingClassId: 'TC-B', term: codeTerm, batchCode: 'B1', credit: 1.5, teachingPlace: '1-16周 星期三 第3节-第4节 虚构B202' }],
          catalogs: [{ catalogId: 'cat-sim', term: codeTerm, batchCode: 'B1', complete: true }],
        },
        loadedCatalogs: new Map([['cat-sim', catalog]]),
        readTermCredits: async () => ({ creditTerm: codeTerm }),
      };
      window.__panel = window.createTimetablePanel(workbench, { api: async () => ({ catalog }), downloadFn: async () => {}, knownTerm: t => String(t || '').trim() });
      window.__panel.open('selected');
      const tasksInput = document.querySelector('.schedule-filters input[value="tasks"]');
      tasksInput.checked = true;
      tasksInput.dispatchEvent(new Event('change'));
    });
    await page.waitForFunction(() => {
      const termSel = document.getElementById('timetableTerm');
      return termSel.options.length > 0 && !!termSel.options[0].value && document.getElementById('timetableStatus').textContent !== '正在核对本地目录…';
    }, null, { timeout: 8000 });

    const info = await page.evaluate(() => {
      const opts = Array.from(document.getElementById('timetableTerm').options).map(o => o.value);
      const blocks = Array.from(document.querySelectorAll('#timetableView .tt-block')).map(b => ({
        text: b.textContent, credit: b.querySelector('.tt-b-credit')?.textContent || '',
      }));
      return { opts, blocks, status: document.getElementById('timetableStatus').textContent };
    });

    assert.deepEqual(info.opts, ['2026-2027-2'], '中文与代码同一学期只生成一个课表学期分组');
    assert.equal(info.blocks.length, 2, '学校已选（中文期）与任务（代码期）两块都排入课表');
    const aBlock = info.blocks.find(b => b.text.includes('目录补全课'));
    assert.ok(aBlock, '缺时间的已选课从匹配学期目录补出排课');
    assert.match(aBlock.text, /虚构A101/);
    assert.equal(aBlock.credit, '2.5 学分', '跨中文/代码学期从目录补全课程学分');
    const afterDrop = await page.evaluate(async () => {
      window.__panel.close();
      const a = { term: '2026-2027-2', batchCode: 'B1', courseNumber: 'C1', courseName: '示例物流',
        teachingClassId: 'F1', credit: 2, teachingPlace: '1-16周 星期五 第6-8节' };
      const b = { ...a, teachingClassId: 'F2', teachingPlace: '1-16周 星期五 第10-12节' };
      const state = { selectedCourses: [a], completed: [{ ...a, status: 'selected' }],
        settings: { creditTerm: a.term, termCredits: 4, termCreditLimit: 5 },
        presets: [{ presetId: 'plan', name: '周五', targets: [b] }] };
      const panel = window.createTimetablePanel({ state }, {});
      panel.open('selected');
      const preset = document.querySelector('input[value="preset"]');
      preset.checked = true;
      await panel.refresh({ target: preset });
      const warning = document.querySelector('[data-role="multi-class"]')?.textContent;
      state.selectedCourses = [];
      await panel.refresh();
      return { warning, count: document.querySelectorAll('.tt-block').length,
        budget: document.querySelector('[data-stat="budget"]').textContent };
    });
    assert.match(afterDrop.warning, /重复首选/);
    assert.equal(afterDrop.count, 1);
    assert.equal(afterDrop.budget, '预计 6 / 5 · 超出 1', '已退课程的完成历史不抵扣预设学分');
    assert.deepEqual(errors, [], '页面零未捕获异常');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});


test('我的课表左侧节次标签居中不贴边，与节次表头、课表行高分隔线对齐（含打印媒体）', { timeout: 60_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge'); return; }

  const jsCode = fs.readFileSync(path.join(__dirname, '../public/lib/timetable.js'), 'utf8');
  const cssCode = fs.readFileSync(path.join(__dirname, '../public/timetable.css'), 'utf8');
  const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="/timetable.css"></head><body><div id="host"></div><script src="/timetable.js"></script></body></html>';
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:");
    if (req.url === '/timetable.js') { res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' }); res.end(jsCode); return; }
    if (req.url === '/timetable.css') { res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }); res.end(cssCode); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await listenBrowserSafe(server);

  const browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const result = await page.evaluate(rows => {
      const host = document.getElementById('host');
      window.Timetable.render(host, rows, 0);
      const slots = [...host.querySelectorAll('.tt-period-slot')];
      const centerOffsets = slots.map(s => {
        const sr = s.getBoundingClientRect();
        const num = s.querySelector('.tt-period-num').getBoundingClientRect();
        return (num.top + num.bottom) / 2 - (sr.top + sr.bottom) / 2;
      });
      const firstSlot = slots[0].getBoundingClientRect();
      const tag1 = slots[0].querySelector('.tt-tod-tag').getBoundingClientRect();
      const num1 = slots[0].querySelector('.tt-period-num').getBoundingClientRect();
      const corner = host.querySelector('.tt-corner').getBoundingClientRect();
      const dayHead = host.querySelector('.tt-day-head').getBoundingClientRect();
      const s4 = slots[3].getBoundingClientRect();
      const sep5 = host.querySelector('.tt-sep-5').getBoundingClientRect();
      return {
        slotCount: slots.length,
        maxCenterOffset: Math.max(...centerOffsets.map(Math.abs)),
        minLeftInset: Math.min(tag1.left, num1.left) - firstSlot.left,
        cornerVsDayHeadBottom: Math.abs(corner.bottom - dayHead.bottom),
        gapHeaderToSlot1: firstSlot.top - corner.bottom,
        bandDividerDiff: Math.abs(s4.bottom - sep5.top),
        slotHeights: slots.map(s => s.getBoundingClientRect().height),
      };
    }, fridayClasses());

    assert.equal(result.slotCount, 12, '全部周次显示 12 节');
    assert.ok(result.maxCenterOffset <= 1, `节次数字垂直居中（最大偏差 ${result.maxCenterOffset}px）`);
    assert.ok(result.minLeftInset >= 8, `节次标签不贴左边缘（内缩 ${result.minLeftInset}px）`);
    assert.ok(result.cornerVsDayHeadBottom <= 0.6, '节次表头与周一表头底边对齐');
    assert.ok(result.gapHeaderToSlot1 >= 3, '表头与第 1 节标签之间留有间隙不顶死');
    assert.ok(result.bandDividerDiff <= 2, `午后分隔虚线与课表分隔线对齐（差 ${result.bandDividerDiff}px）`);
    assert.equal(new Set(result.slotHeights).size, 1, '所有节次行高一致');

    await page.emulateMedia({ media: 'print' });
    const printOffset = await page.evaluate(() => {
      const slots = [...document.querySelectorAll('.tt-period-slot')];
      return Math.max(...slots.map(s => {
        const sr = s.getBoundingClientRect();
        const nr = s.querySelector('.tt-period-num').getBoundingClientRect();
        return Math.abs((nr.top + nr.bottom) / 2 - (sr.top + sr.bottom) / 2);
      }));
    });
    assert.ok(printOffset <= 1.5, `打印模式下节次数字同样居中（偏差 ${printOffset}px）`);
  } finally {
    await browser.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('课表切换学期读取本地存档时保留原视图，更新视图后取消旧导出', { timeout: 60_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge'); return; }
  const rootDir = path.join(__dirname, '..');
  const files = {
    '/course-rules.js': path.join(rootDir, 'public/lib/course-rules.js'),
    '/lib/timetable.js': path.join(rootDir, 'public/lib/timetable.js'),
    '/timetable-panel.js': path.join(rootDir, 'public/lib/timetable-panel.js'),
    '/timetable.css': path.join(rootDir, 'public/timetable.css'),
  };
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:"><link rel="stylesheet" href="/timetable.css"></head><body>
  <dialog id="timetableDialog"><div class="schedule-filters"><label><input type="checkbox" value="selected" checked>本期已选</label><label><input type="checkbox" value="tasks">活动已选</label><label><input type="checkbox" value="preset">选课预设</label><label><input type="checkbox" value="past">过往学期</label><input type="checkbox" id="timetablePrimaryOnly"></div>
  <select id="timetableTerm"></select><select id="timetableWeek"></select><select id="timetablePreset"></select>
  <button id="readTimetableCredits"></button><button id="readSchoolTimetable"></button><button id="exportTimetableButton"></button><button id="printTimetableButton"></button><button id="closeTimetableButton"></button>
  <span id="timetableStatus"></span><div class="schedule-scroll"><h2 id="timetablePrintTitle"></h2><div id="timetableView"></div><div id="timetableUnscheduled"></div></div></dialog>
  <script src="/course-rules.js"></script><script src="/lib/timetable.js"></script><script src="/timetable-panel.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (files[req.url]) { res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(files[req.url])); return; }
    res.writeHead(404); res.end('not found');
  });
  await listenBrowserSafe(server);
  const year = new Date().getFullYear();
  const termA = `${year}-${year + 1}-1`;
  const termB = `${year}-${year + 1}-2`;
  const rowA = { courseNumber: '01001', teachingClassId: 'TC-A', term: termA, batchCode: 'B1', courseName: '甲学期课', credits: 2, teachingPlace: '1-16周 星期一 第1-2节 A101' };
  const rowB = { courseNumber: '02002', teachingClassId: 'TC-B', term: termB, batchCode: 'B1', courseName: '乙学期课', credits: 3, teachingPlace: '1-16周 星期二 第3-4节 B202' };
  let browser = null;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(6000);
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
    await page.evaluate(({ termA, rowA, rowB }) => {
      window.__schoolCalls = [];
      window.__holdNext = false;
      window.__releaseHold = null;
      const responseFor = term => ({
        ok: true,
        source: 'local',
        term: term || termA,
        courses: [rowA, rowB].filter(r => r.term === (term || termA)),
        terms: [termA, rowB.term, '2019-2020-1'],
      });
      const api = (url, method, body) => {
        if (url !== '/api/school-timetable') return Promise.resolve({ catalog: {} });
        window.__schoolCalls.push(body);
        if (window.__holdNext) {
          window.__holdNext = false;
          return new Promise(resolve => { window.__releaseHold = () => { window.__releaseHold = null; resolve(responseFor(body.term)); }; });
        }
        return Promise.resolve(responseFor(body.term));
      };
      const workbench = {
        state: { activeProfileId: 'p1', profile: { accountId: String(Number(termA.slice(0, 4)) - 2) + '000001' }, runtime: { login: 'ok' }, presets: [], settings: {}, timetableSelectedCourses: [rowA, rowB], courses: [rowA, rowB], catalogs: [] },
        loadedCatalogs: new Map(),
      };
      window.__downloads = 0;
      window.__panel = window.createTimetablePanel(workbench, { api, downloadFn: () => { window.__downloads++; } });
      window.__panel.open('selected');
    }, { termA, rowA, rowB });

    await page.waitForFunction(() => document.querySelector('#timetableView')?.textContent.includes('乙学期课'));
    const initialTerm = await page.inputValue('#timetableTerm');
    assert.equal(initialTerm, termB, '初始默认落到本地最新学期');
    const options = await page.locator('#timetableTerm option').evaluateAll(items => items.map(item => item.value));
    assert.equal(options.length, 10, '入学至当年共三学年，另有教务当前学期');
    assert.equal(options[0], year + '-' + (year + 1) + '-3');
    assert.equal(options.at(-2), (year - 2) + '-' + (year - 1) + '-1');
    assert.equal(options.at(-1), '');
    const nextTerm = termA;
    await page.evaluate(() => { window.__holdNext = true; });
    await page.selectOption('#timetableTerm', nextTerm);
    await page.waitForFunction(() => typeof window.__releaseHold === 'function');

    const duringLocalLoad = await page.evaluate(() => ({
      text: document.querySelector('#timetableView').textContent,
      slots: document.querySelectorAll('#timetableView .tt-period-slot').length,
      termDisabled: document.getElementById('timetableTerm').disabled,
      lastCall: window.__schoolCalls[window.__schoolCalls.length - 1],
    }));
    assert.equal(duringLocalLoad.lastCall.preferSaved, true);
    assert.equal(duringLocalLoad.lastCall.term, nextTerm);
    assert.ok(duringLocalLoad.text.includes('乙学期课'), '本地存档尚未返回时旧课表仍保留，不被清空');
    assert.equal(duringLocalLoad.slots, 12, '本地存档读取中节次表不消失');
    assert.equal(duringLocalLoad.termDisabled, false, '本地存档预读不锁死学期下拉框');

    await page.evaluate(() => window.__releaseHold());
    await page.waitForFunction(() => document.querySelector('#timetableView')?.textContent.includes('甲学期课'));
    assert.equal(await page.inputValue('#timetableTerm'), nextTerm);
    assert.equal(await page.locator('#timetableView .tt-block').count(), 1);

    await page.evaluate(() => { window.__holdNext = true; });
    await page.selectOption('#timetableTerm', termB);
    await page.selectOption('#timetableTerm', termA);
    await page.waitForFunction(() => !document.getElementById('exportTimetableButton').disabled);
    await page.evaluate(() => window.__releaseHold());
    assert.equal(await page.inputValue('#timetableTerm'), termA);
    assert.equal(await page.innerText('.tt-b-name'), '甲学期课', '迟到响应不能覆盖最后选择');

    await page.evaluate(() => { window.__holdNext = true; });
    await page.selectOption('#timetableTerm', termB);
    await page.evaluate(() => {
      window.__panel.reset();
      window.__releaseHold();
    });
    assert.equal(await page.locator('#timetableView .tt-block').count(), 0);
    assert.equal(await page.isDisabled('#exportTimetableButton'), true);

    await page.evaluate(() => window.__panel.open('tasks'));
    assert.equal(await page.inputValue('#timetableTerm'), termB);
    for (const [id, value] of [['timetableTerm', termA], ['timetableWeek', '2'], ['timetablePrimaryOnly', false]]) {
      // 同一事件循环内重绘，确保导出资源仍在加载。
      await page.evaluate(({ id, value }) => {
        document.getElementById('exportTimetableButton').click();
        const input = document.getElementById(id);
        if (input.type === 'checkbox') input.checked = value;
        else input.value = value;
        input.dispatchEvent(new Event('change'));
      }, { id, value });
      await page.waitForFunction(() => !document.getElementById('exportTimetableButton').disabled);
      assert.equal(await page.evaluate(() => window.__downloads), 0, id + ' 改变后取消旧课表下载');
    }
    await page.click('#exportTimetableButton');
    await page.waitForFunction(() => window.__downloads === 1);
  } finally {
    await browser?.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
