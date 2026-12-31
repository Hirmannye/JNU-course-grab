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

test('同一天按重叠时段分别分栏，独立课块在课表和 PNG 中都占满单日宽度', () => {
  const periods = [[1, 2, 3], [2], [3, 4], [5, 6], [8], [8, 9], [8], [10]];
  const courses = periods.map((slots, i) => ({
    courseNumber: 'C' + i, teachingClassId: 'T' + i, courseName: '示例课' + i,
    meetings: [{ day: 1, weeks: [1], periods: slots }],
  }));
  const blocks = Timetable.analyze(courses, 1).allBlocks;
  assert.deepEqual(blocks.map(block => block.lanes), [2, 2, 2, 1, 3, 3, 3, 1]);
  const scene = Timetable.planPngScene(courses, '2026-2027-2', 1);
  const widths = scene.ops.filter(op => op.type === 'clip').map(op => op.w).sort((a, b) => a - b);
  assert.equal(widths.length, 8);
  assert.ok(widths[2] < widths[3] && widths[5] < widths[6] && widths[6] === widths[7]);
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
        mondaySeventhWidth: host.querySelector('[data-day="1"] .tt-top-7').offsetWidth,
        mondayWidth: host.querySelector('.tt-day-canvas[data-day="1"]').clientWidth,
        detail1, detail2, alignedDiff, canvasHeight, rowHeight: slot1.getBoundingClientRect().height,
        unknownText: host.querySelector('[data-role="unknown"]').textContent,
      };
    }, xssFixture);
    assert.ok(interact.monConflictCount >= 2);
    assert.ok(interact.mondaySeventhWidth >= interact.mondayWidth - 5, '周一上午冲突不压缩第七节的独立课块');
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
  <div id="workspacePanes"><section id="pane1"><button class="pane-title" id="pane1Title"></button>${pages.replace('<section class="workspace-page" id="timetablePage" hidden>timetablePage</section>', `<section class="workspace-page" id="timetablePage" hidden><header class="schedule-head"><h2 id="timetableTitle">我的课表</h2><button class="btn" id="localTimetableButton" type="button">本地本期课表</button><button class="btn" id="readSelectionTimetableButton" type="button">读取本期课表</button><select id="timetablePreset"></select><label class="schedule-primary-only" title="隐藏纯备选课程，只统计首选"><input type="checkbox" id="timetablePrimaryOnly" checked>只看首选</label><select id="timetableWeek"></select><span id="timetableStatus"></span><button id="exportTimetableImageButton"></button><button id="exportTimetableButton"></button><button id="printTimetableButton"></button><button id="closeTimetableButton"></button></header><div class="schedule-scroll"><h2 id="timetablePrintTitle"></h2><div class="timetable-view" id="timetableView"></div><div id="timetableUnscheduled" class="timetable-unscheduled"></div></div></section></section>`)}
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
        state: { activeProfileId: 'p-sim', presets: [], settings: { creditTerm: '2026-2027-2', termCredits: 2, termCreditLimit: 22 }, selectedCourses: [course], timetableSelectedCourses: [course], courses: [{ courseNumber: 'U100', courseName: '任务待排课', credits: 2, term: '2026-2027-2', batchCode: 'B1', teachingClassId: '', teachingPlace: '', scheduleMissing: true }], catalogs: [] },
        loadedCatalogs: new Map(),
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
    assert.equal(await page.inputValue('#timetablePreset'), '');
    assert.equal(await page.locator('#timetableTerm, #readSchoolTimetable, #timetablePage input[value="past"], #timetablePage .schedule-filters').count(), 0, '已移除学校读取、学期下拉与过往学期控件');
    assert.equal(await page.locator('#timetablePage .schedule-head label').count(), 1, '标题行只保留只看首选');
    assert.equal(await page.locator('#timetablePage input[value="tasks"], #timetablePage input[value="preset"]').count(), 0);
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
  <dialog id="timetableDialog"><header class="schedule-head">
    <label><input type="checkbox" id="timetablePrimaryOnly" checked>只看首选</label>
  <select id="timetablePreset"></select><select id="timetableWeek"></select>
  <span id="timetableStatus"></span><button id="exportTimetableImageButton" type="button">导出图片</button><button id="exportTimetableButton" type="button">导出</button>
  <button id="printTimetableButton" type="button">打印</button><button id="closeTimetableButton" type="button">关闭</button></header>
  <div class="schedule-scroll"><h2 id="timetablePrintTitle"></h2><div id="timetableView"></div><div id="timetableUnscheduled"></div></div></dialog>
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
          selectedCourses: [
            { courseNumber: 'CA001', courseName: '目录补全课', teachingClassId: 'TC-A', term: cnTerm, batchCode: 'B1' },
            { courseNumber: 'CB002', courseName: '代码学期课', teachingClassId: 'TC-B', term: codeTerm, batchCode: 'B1', credit: 1.5, teachingPlace: '1-16周 星期三 第3节-第4节 虚构B202' },
          ],
          catalogs: [{ catalogId: 'cat-sim', term: codeTerm, batchCode: 'B1', complete: true }],
        },
        loadedCatalogs: new Map([['cat-sim', catalog]]),
        readTermCredits: async () => ({ creditTerm: codeTerm }),
      };
      window.__panel = window.createTimetablePanel(workbench, { api: async () => ({ catalog }), downloadFn: async () => {}, knownTerm: t => String(t || '').trim() });
      window.__panel.open('selected');
    });
    await page.waitForFunction(() => {
      return document.querySelectorAll('#timetableView .tt-block').length === 2 && document.getElementById('timetableStatus').textContent !== '正在核对本地目录…';
    }, null, { timeout: 8000 });

    const info = await page.evaluate(() => {
      const printTitle = document.getElementById('timetablePrintTitle').textContent;
      const blocks = Array.from(document.querySelectorAll('#timetableView .tt-block')).map(b => ({
        text: b.textContent, credit: b.querySelector('.tt-b-credit')?.textContent || '',
      }));
      return { printTitle, blocks, status: document.getElementById('timetableStatus').textContent };
    });

    assert.ok(info.printTitle.includes('2026-2027-2'), '中文与代码同一学期只生成一个课表学期分组: ' + info.printTitle);
    assert.equal(info.blocks.length, 2, '已选中中文期与代码期两块按同一学期排入课表');
    const aBlock = info.blocks.find(b => b.text.includes('目录补全课'));
    assert.ok(aBlock, '缺时间的已选课从匹配学期目录补出排课');
    assert.match(aBlock.text, /虚构A101/);
    assert.equal(aBlock.credit, '2.5 学分', '跨中文/代码学期从目录补全课程学分');
    await page.reload({ waitUntil: 'load' });
    const afterDrop = await page.evaluate(async () => {
      const a = { term: '2026-2027-2', batchCode: 'B1', courseNumber: 'C1', courseName: '示例物流',
        teachingClassId: 'F1', credit: 2, teachingPlace: '1-16周 星期五 第6-8节' };
      const b = { ...a, teachingClassId: 'F2', teachingPlace: '1-16周 星期五 第10-12节' };
      const state = { selectedCourses: [a], completed: [{ ...a, status: 'selected' }],
        settings: { creditTerm: a.term, termCredits: 4, termCreditLimit: 5 },
        presets: [{ presetId: 'plan', name: '周五', targets: [b] }] };
      const panel = window.createTimetablePanel({ state }, {});
      panel.open('selected');
      const until = async fn => { for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 20)); } throw new Error('等待课表刷新超时'); };
      const presetSelect = document.getElementById('timetablePreset');
      presetSelect.value = 'plan';
      presetSelect.dispatchEvent(new Event('change'));
      await until(() => document.querySelectorAll('#timetableView .tt-block').length === 1 && !document.getElementById('timetableWeek').disabled && document.querySelector('.tt-b-name')?.textContent === '示例物流');
      const presetOnlyCount = document.querySelectorAll('#timetableView .tt-block').length;
      state.presets[0].targets = [a, b];
      await panel.refresh();
      const warning = document.querySelector('[data-role="multi-class"]')?.textContent;
      state.presets[0].targets = [b];
      state.selectedCourses = [];
      await panel.refresh();
      return { warning, presetOnlyCount, count: document.querySelectorAll('.tt-block').length,
        budget: document.querySelector('[data-stat="budget"]').textContent };
    });
    assert.equal(afterDrop.presetOnlyCount, 1, '下拉选定预设后直接替换显示该预设课表');
    assert.match(afterDrop.warning, /重复首选/);
    assert.equal(afterDrop.count, 1);
    assert.equal(afterDrop.budget, '至少 4 / 5 · 已选重叠待核对', '无已选明细时不把已选与新增直接相加，已退课程历史也不抵扣');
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

test('课表页移除来源勾选，标题行只保留只看首选，宽屏一行窄屏自适应、切换来源取消旧导出', { timeout: 60_000 }, async t => {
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
  <section class="workspace-page" id="timetablePage"><header class="schedule-head"><h2 id="timetableTitle">我的课表</h2><button class="btn" id="localTimetableButton" type="button">本地本期课表</button><button class="btn" id="readSelectionTimetableButton" type="button">读取本期课表</button><select id="timetablePreset"></select><label class="schedule-primary-only" title="隐藏纯备选课程，只统计首选"><input type="checkbox" id="timetablePrimaryOnly" checked>只看首选</label><select id="timetableWeek" aria-label="课表周次"></select><span id="timetableStatus" role="status"></span><button class="btn primary-soft btn-icon-export" id="exportTimetableImageButton" type="button">导出图片</button><button class="btn primary-soft btn-icon-export" id="exportTimetableButton" type="button">导出离线 HTML</button><button class="btn primary" id="printTimetableButton" type="button">打印课表</button><button class="btn" id="closeTimetableButton" type="button">返回选课台</button></header><div class="schedule-scroll"><h2 id="timetablePrintTitle"></h2><div class="timetable-view" id="timetableView"></div><div id="timetableUnscheduled" class="timetable-unscheduled" role="status"></div></div></section>
  <script src="/course-rules.js"></script><script src="/lib/timetable.js"></script><script src="/timetable-panel.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (files[req.url]) { res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(files[req.url])); return; }
    res.writeHead(404); res.end('not found');
  });
  await listenBrowserSafe(server);
  const termA = '2026-2027-1';
  const termB = '2026-2027-2';
  const rowA = { courseNumber: '01001', teachingClassId: 'TC-A', term: termA, batchCode: 'B1', courseName: '甲学期课', credits: 2, teachingPlace: '1-16周 星期一 第1-2节 A101' };
  const rowB = { courseNumber: '02002', teachingClassId: 'TC-B', term: termB, batchCode: 'B1', courseName: '乙学期课', credits: 3, teachingPlace: '1-16周 星期二 第3-4节 B202' };
  let browser = null;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
    await page.evaluate(({ termA, termB, rowA, rowB }) => {
      window.__apiUrls = [];
      window.__downloads = 0;
      const api = (url) => { window.__apiUrls.push(url); return Promise.resolve({ catalog: { rows: [] } }); };
      const workbench = {
        state: {
          activeProfileId: 'p1', settings: { creditTerm: termA, termCredits: 2, termCreditLimit: 22 },
          timetableSelectedCourses: [rowA], courses: [rowB], catalogs: [],
          presets: [{ presetId: 'p-b', name: '乙期', term: termB, targets: [{ ...rowB, courseName: '预设乙期课' }] }],
        },
        loadedCatalogs: new Map(),
      };
      window.__panel = window.createTimetablePanel(workbench, { api, downloadFn: () => { window.__downloads++; } });
      window.__panel.open('selected');
    }, { termA, termB, rowA, rowB });

    await page.locator('.tt-b-name', { hasText: '甲学期课' }).waitFor();
    assert.equal(await page.locator('#timetableTerm, #readSchoolTimetable, #readTimetableCredits, input[value="past"], .schedule-filters').count(), 0);
    assert.equal(await page.locator('.schedule-head label').count(), 1);
    assert.equal(await page.locator('#timetablePage input[value="preset"], #timetablePage input[value="tasks"]').count(), 0);

    const wide = await page.evaluate(() => {
      const h2 = document.getElementById('timetableTitle').getBoundingClientRect();
      const labels = [...document.querySelectorAll('.schedule-head label, #localTimetableButton, #readSelectionTimetableButton, #timetablePreset')].map(l => l.getBoundingClientRect());
      const h2Center = h2.top + h2.height / 2;
      return {
        maxCenterDiff: Math.max(...labels.map(r => Math.abs(r.top + r.height / 2 - h2Center))),
        overflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    assert.ok(wide.maxCenterDiff < 4, '1280 宽屏下课表按钮、预设和只看首选与标题同一行: ' + JSON.stringify(wide));
    assert.equal(wide.overflow, false, '宽屏无横向溢出');

    await page.setViewportSize({ width: 280, height: 720 });
    await page.waitForTimeout(60);
    const narrow = await page.evaluate(() => {
      const tops = [...document.querySelectorAll('.schedule-head label, #localTimetableButton, #readSelectionTimetableButton, #timetablePreset')].map(l => l.getBoundingClientRect().top);
      return { span: Math.max(...tops) - Math.min(...tops), overflow: document.documentElement.scrollWidth > window.innerWidth };
    });
    assert.ok(narrow.span > 10, '窄屏标题行自适应换行: ' + JSON.stringify(narrow));
    assert.equal(narrow.overflow, false, '窄屏无横向溢出');
    await page.setViewportSize({ width: 1280, height: 860 });

    await page.selectOption('#timetablePreset', 'p-b');
    await page.locator('.tt-b-name', { hasText: '预设乙期课' }).waitFor();
    assert.ok((await page.textContent('#timetablePrintTitle')).includes(termB));
    assert.deepEqual(await page.locator('.tt-b-name').allTextContents(), ['预设乙期课'], '下拉选中预设替换而非叠加');
    await page.selectOption('#timetablePreset', '');
    await page.locator('.tt-b-name', { hasText: '甲学期课' }).waitFor();

    for (const [selector, value] of [['#timetableWeek', '2'], ['#timetablePrimaryOnly', false], ['#timetablePreset', 'p-b']]) {
      await page.evaluate(({ selector, value }) => {
        document.getElementById('exportTimetableButton').click();
        const input = document.querySelector(selector);
        if (input.type === 'checkbox') input.checked = value;
        else input.value = value;
        input.dispatchEvent(new Event('change'));
      }, { selector, value });
      await page.waitForFunction(() => !document.getElementById('exportTimetableButton').disabled);
      assert.equal(await page.evaluate(() => window.__downloads), 0, selector + ' 改变后取消旧课表下载');
    }
    await page.click('#exportTimetableButton');
    await page.waitForFunction(() => window.__downloads === 1);
    assert.ok((await page.evaluate(() => window.__apiUrls)).every(url => !url.includes('school-timetable')), '全程不请求教务课表接口');
    assert.deepEqual(errors, [], '页面零未捕获异常');
  } finally {
    await browser?.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('周次上限 25、PNG 场景文本与 creditBudget 去重/重叠下界纯函数校验', () => {
  assert.equal(Timetable.analyze([], 25).week, 25);
  assert.equal(Timetable.analyze([], 26).week, 0);
  assert.equal(Timetable.analyze([], 30).week, 0);
  const weekCourse = {
    courseNumber: 'W25', teachingClassId: 'W25-1', courseName: '第25周专属课虚构', credits: 2,
    meetings: [{ day: 1, weeks: [25], periods: [1, 2], room: 'W101' }],
  };
  const wk1Only = {
    courseNumber: 'W01', teachingClassId: 'W01-1', courseName: '第1周专属课虚构', credits: 1,
    meetings: [{ day: 2, weeks: [1], periods: [1, 2], room: 'W102' }],
  };
  const fallbackCourse = {
    courseNumber: 'FB9', teachingClassId: 'FB9-1', courseName: '纯备选图片过滤课虚构', credits: 2, fallbackOnly: true,
    meetings: [{ day: 3, weeks: [25], periods: [3, 4], room: 'F101' }],
  };
  assert.equal(Timetable.analyze([weekCourse, wk1Only], 25).allBlocks.length, 1, '第25周只排入第25周课');
  const scene = Timetable.planPngScene(Timetable.primaryOnly([weekCourse, wk1Only, fallbackCourse]), '2026-2027-2', 25, { termCreditLimit: 22, termCredits: 4 });
  assert.equal(scene.width, 1360);
  assert.equal(scene.blockCount, 1);
  assert.ok(scene.texts.some(t => t.includes('第25周专属课虚构')));
  assert.ok(!scene.texts.some(t => t.includes('纯备选图片过滤课虚构')), '只看首选过滤的备选课不进入图片');
  assert.ok(scene.texts.some(t => /预算|剩余|待核对/.test(t)) || scene.texts.some(t => t.includes(' / 22')), '图片包含学分预算文字');

  const eqBudget = (stats, budget, expectedText, expectedLevel) => {
    const [textOut, level] = Timetable.creditBudget(stats, budget);
    assert.equal(textOut, expectedText);
    assert.equal(level, expectedLevel);
  };
  eqBudget({ dedupCredits: 17, newCredits: 0, unknownNewCount: 0 }, { termCreditLimit: 22, termCredits: 17 }, '预计 17 / 22 · 剩余 5', 'available');
  eqBudget({ dedupCredits: 23, newCredits: 6, unknownNewCount: 0 }, { termCreditLimit: 22, termCredits: 17 }, '预计 23 / 22 · 超出 1', 'over');
  eqBudget({ dedupCredits: 23, newCredits: 6, unknownNewCount: 0 }, { termCreditLimit: 22, termCredits: 17, overlapUnknown: true }, '至少 23 / 22 · 已选重叠待核对', 'unknown');
  eqBudget({ dedupCredits: 2, newCredits: 2, unknownNewCount: 0 }, { termCreditLimit: 5, termCredits: 4, overlapUnknown: true }, '至少 4 / 5 · 已选重叠待核对', 'unknown');
  eqBudget({ dedupCredits: 17, newCredits: 0, unknownNewCount: 0 }, { termCreditLimit: 22, termCredits: 17, overlapUnknown: true }, '预计 17 / 22 · 剩余 5', 'available');
});

function decodePngRgba(buf) {
  const zlib = require('node:zlib');
  assert.deepEqual(Array.from(buf.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG 文件魔数正确');
  let offset = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    offset += 12 + len;
  }
  assert.equal(bitDepth, 8, 'PNG 8bit 色深');
  assert.ok(colorType === 6 || colorType === 2, 'PNG RGBA/RGB 格式: ' + colorType);
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const rgba = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    const cur = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? cur[x - bpp] : 0;
      const up = prev[x] || 0;
      const upLeft = x >= bpp ? (prev[x - bpp] || 0) : 0;
      let val = raw[rowStart + 1 + x];
      if (filter === 1) val += left;
      else if (filter === 2) val += up;
      else if (filter === 3) val += Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
        val += (pa <= pb && pa <= pc) ? left : (pb <= pc ? up : upLeft);
      }
      cur[x] = val & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const si = x * bpp, di = (y * width + x) * 4;
      rgba[di] = cur[si]; rgba[di + 1] = cur[si + 1]; rgba[di + 2] = cur[si + 2]; rgba[di + 3] = 255;
    }
    prev = cur;
  }
  return { width, height, rgba };
}

function assertPngHasBlocksAndText(buf, minWidth = 2000) {
  const { width, height, rgba } = decodePngRgba(buf);
  assert.ok(width >= minWidth && height >= 1000, '导出图片尺寸足够: ' + width + 'x' + height);
  const fills = new Set(['#e0f2fe', '#dcfce7', '#ede9fe', '#fef3c7', '#ccfbf1', '#fce7f3', '#e0e7ff', '#ffedd5'].map(hex =>
    [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)].join(',')));
  let blockPixels = 0, darkTextPixels = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    if (fills.has(r + ',' + g + ',' + b)) blockPixels++;
    if (r < 60 && g < 60 && b < 60) darkTextPixels++;
  }
  assert.ok(blockPixels > 5000, '图片中包含足量课块配色像素: ' + blockPixels);
  assert.ok(darkTextPixels > 500, '图片中包含足量深色文字像素: ' + darkTextPixels);
  return { width, height, blockPixels, darkTextPixels };
}

test('electron-main 原生保存处理器支持 PNG base64 写盘、取消不写、JSON 文本保持', async () => {
  const vm = require('node:vm');
  const os = require('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-electron-save-'));
  const handlers = new Map();
  const electronMock = {
    app: {
      setName() {}, setAppUserModelId() {}, getPath: () => tmp, setPath() {},
      requestSingleInstanceLock: () => true, whenReady: () => ({ then() {} }),
      on() {}, quit() {}, exit() {},
    },
    BrowserWindow: Object.assign(function () {}, { fromWebContents: () => null }),
    screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
    shell: { openExternal: async () => {} },
    dialog: { showErrorBox() {}, showSaveDialog: null },
    ipcMain: { on() {}, handle: (channel, fn) => handlers.set(channel, fn) },
  };
  electronMock.dialog.showSaveDialog = async () => ({ canceled: true });
  const code = fs.readFileSync(path.join(__dirname, '../electron-main.js'), 'utf8');
  const sandbox = {
    require: id => id === 'electron' ? electronMock : require(id),
    __dirname: path.join(__dirname, '..'),
    process: { ...process, env: { ...process.env }, platform: process.platform },
    console, Buffer, setTimeout, clearTimeout,
  };
  try {
    vm.runInNewContext(code + '\n; globalThis.__reg = registerDesktopHandlers;', sandbox);
    sandbox.__reg();
    const save = handlers.get('jnu:save-text-file');
    assert.equal(typeof save, 'function', '已注册 jnu:save-text-file');

    let shownOptions = null;
    electronMock.dialog.showSaveDialog = async (win, opts) => { shownOptions = opts; return { canceled: true }; };
    const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    await save({ sender: {} }, { defaultName: '课表.png', mime: 'image/png', base64: pngBytes.toString('base64') });
    assert.ok(shownOptions.filters.some(f => f.name === 'PNG 图片'), 'PNG 保存对话框过滤项正确');

    const outPng = path.join(tmp, 'out.png');
    electronMock.dialog.showSaveDialog = async () => ({ canceled: false, filePath: outPng });
    const savedRes = await save({ sender: {} }, { defaultName: '课表.png', mime: 'image/png', base64: pngBytes.toString('base64') });
    assert.equal(savedRes.canceled, false);
    assert.deepEqual(fs.readFileSync(outPng), pngBytes, 'PNG 二进制按 base64 原样写盘，未做 UTF-8 字符串化');

    const outJson = path.join(tmp, 'out.json');
    electronMock.dialog.showSaveDialog = async () => ({ canceled: false, filePath: outJson });
    await save({ sender: {} }, { defaultName: 'preset.json', mime: 'application/json', text: '{"a":1}' });
    assert.equal(fs.readFileSync(outJson, 'utf8'), '{"a":1}', '文本 JSON 保存不受影响');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('主界面与离线课表导出 PNG：窄屏完整、周次25筛选、课块与文字像素、Electron 下载桥', { timeout: 90_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge'); return; }
  const os = require('node:os');
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-tt-png-'));
  process.env.JNU_RUNTIME_DIR = runtimeDir;
  const { startServer } = require('../src/server');
  const service = await startServer(0);
  const base = 'http://127.0.0.1:' + service.port;
  const httpJson = async (pathname, method = 'GET', body) => {
    const res = await fetch(base + pathname, {
      method, headers: { 'Content-Type': 'application/json', Connection: 'close' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : {} };
  };
  let browser = null;
  try {
    await httpJson('/api/profiles', 'POST', { displayName: 'PNG导出虚构人', accountId: '009955' });
    const term = '2026-2027-2';
    service.agent.knownSelectedRows = [
      { courseNumber: 'PN001', teachingClassId: 'PN-TC1', courseName: '第25周验证课虚构', credit: 2, term, batchCode: 'B-PNG', teachingPlace: '25周 星期一 第1节-第2节 图101' },
      { courseNumber: 'PN002', teachingClassId: 'PN-TC2', courseName: '全周基础课虚构', credit: 3, term, batchCode: 'B-PNG', teachingPlace: '1-16周 星期二 第3节-第4节 图202' },
    ];
    browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(base);
    await page.waitForFunction(() => window.jnuWorkbench?.state?.timetableSelectedCourses?.length === 2);
    await page.click('#openTimetableNavButton');
    await page.locator('#timetableView .tt-block').first().waitFor();

    const domCheck = await page.evaluate(() => {
      const localBtn = document.getElementById('localTimetableButton');
      const readBtn = document.getElementById('readSelectionTimetableButton');
      const prev = localBtn?.previousElementSibling;
      const next = readBtn?.nextElementSibling;
      const primaryLabel = document.getElementById('timetablePrimaryOnly')?.closest('label');
      const weekOptions = Array.from(document.getElementById('timetableWeek').options).map(o => o.value);
      return {
        localAfterTitle: prev?.id === 'timetableTitle',
        readNextToLocal: readBtn?.previousElementSibling === localBtn,
        presetAfterRead: next?.tagName === 'SELECT' && next.id === 'timetablePreset',
        primaryRightOfPreset: primaryLabel?.previousElementSibling === document.getElementById('timetablePreset'),
        localText: localBtn?.textContent,
        readText: readBtn?.textContent,
        weekCount: weekOptions.length,
        lastWeek: weekOptions[weekOptions.length - 1],
        labelCount: document.querySelectorAll('#timetablePage .schedule-head label').length,
        presetCheckboxCount: document.querySelectorAll('#timetablePage input[value="preset"]').length,
      };
    });
    assert.deepEqual(domCheck, {
      localAfterTitle: true, readNextToLocal: true, presetAfterRead: true, primaryRightOfPreset: true,
      localText: '本地本期课表', readText: '读取本期课表', weekCount: 26, lastWeek: '25', labelCount: 1, presetCheckboxCount: 0,
    });

    await page.selectOption('#timetableWeek', '25');
    await page.waitForFunction(() => document.querySelectorAll('#timetableView .tt-block').length === 1);
    assert.equal(await page.textContent('#timetableView .tt-b-name'), '第25周验证课虚构');

    // 窄屏 420px 下导出图片仍是完整固定逻辑宽度 2x（2720px）且只含第 25 周课块
    await page.setViewportSize({ width: 420, height: 720 });
    await page.waitForTimeout(80);
    const dlPromise = page.waitForEvent('download');
    await page.click('#exportTimetableImageButton');
    const dl = await dlPromise;
    assert.ok(dl.suggestedFilename().endsWith('.png'));
    const narrowPngPath = path.join(runtimeDir, 'narrow.png');
    await dl.saveAs(narrowPngPath);
    const narrowInfo = assertPngHasBlocksAndText(fs.readFileSync(narrowPngPath));
    assert.ok(narrowInfo.width >= 2720, '窄屏导出图片宽度不随视口压缩: ' + narrowInfo.width);

    // 模拟 Electron jnuDesktop.saveTextFile：走原生 base64 写盘桥，PNG 字节与网页端一致结构
    await page.evaluate(() => {
      window.__savedFiles = [];
      Object.defineProperty(window, 'jnuDesktop', {
        configurable: true,
        value: { saveTextFile: async opts => { window.__savedFiles.push(opts); return { canceled: false, path: 'C:/mock/' + opts.defaultName }; } },
      });
    });
    await page.click('#exportTimetableImageButton');
    await page.waitForFunction(() => window.__savedFiles.length === 1);
    const savedPng = await page.evaluate(() => window.__savedFiles[0]);
    assert.equal(savedPng.mime, 'image/png');
    assert.ok(savedPng.defaultName.endsWith('.png') && savedPng.defaultName.includes('第25周'));
    assert.equal(typeof savedPng.text, 'undefined');
    assertPngHasBlocksAndText(Buffer.from(savedPng.base64, 'base64'), 2720);

    await page.click('#exportTimetableButton');
    await page.waitForFunction(() => window.__savedFiles.length === 2);
    const savedHtml = await page.evaluate(() => window.__savedFiles[1]);
    assert.ok(savedHtml.text && savedHtml.text.includes('<!doctype html>') && savedHtml.base64 === undefined, '文本导出仍走 text 字段');

    // 离线 HTML：25 周上限、第25周筛选与导出图片下载在严格 CSP 下可用
    const offline = await browser.newPage({ offline: true, viewport: { width: 420, height: 720 } });
    offline.setDefaultTimeout(10000);
    offline.on('pageerror', e => errors.push(e.message));
    const offHtmlPath = path.join(runtimeDir, 'offline.html');
    fs.writeFileSync(offHtmlPath, savedHtml.text, 'utf8');
    await offline.goto(require('node:url').pathToFileURL(offHtmlPath).href, { waitUntil: 'load' });
    assert.equal(await offline.locator('select[aria-label="课表周次"] option').count(), 26);
    await offline.selectOption('select[aria-label="课表周次"]', '25');
    assert.equal(await offline.locator('.tt-block').count(), 1);
    const offDlPromise = offline.waitForEvent('download');
    await offline.locator('[data-action="png"]').click();
    const offDl = await offDlPromise;
    assert.ok(offDl.suggestedFilename().endsWith('.png'));
    const offPngPath = path.join(runtimeDir, 'offline.png');
    await offDl.saveAs(offPngPath);
    assertPngHasBlocksAndText(fs.readFileSync(offPngPath), 2720);
    assert.deepEqual(errors, [], '页面与离线页均无未捕获异常');
  } finally {
    await browser?.close().catch(() => {});
    await service.shutdown();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('课表读取按钮调用当前课表接口、失败保留旧视图；批次闸跳过已同步批次的旧目录 selected 标记', { timeout: 60_000 }, async t => {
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
  <section class="workspace-page" id="timetablePage"><header class="schedule-head"><h2 id="timetableTitle">我的课表</h2><button class="btn" id="localTimetableButton" type="button">本地本期课表</button><button class="btn" id="readSelectionTimetableButton" type="button">读取本期课表</button><select id="timetablePreset"></select><label class="schedule-primary-only"><input type="checkbox" id="timetablePrimaryOnly" checked>只看首选</label><select id="timetableWeek"></select><span id="timetableStatus" role="status"></span><button id="exportTimetableImageButton" type="button">导出图片</button><button id="exportTimetableButton" type="button">导出离线 HTML</button><button id="printTimetableButton" type="button">打印课表</button><button id="closeTimetableButton" type="button">返回</button></header><div class="schedule-scroll"><h2 id="timetablePrintTitle"></h2><div id="timetableView"></div><div id="timetableUnscheduled"></div></div></section>
  <script src="/course-rules.js"></script><script src="/lib/timetable.js"></script><script src="/timetable-panel.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (files[req.url]) { res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(files[req.url])); return; }
    res.writeHead(404); res.end('not found');
  });
  await listenBrowserSafe(server);
  let browser = null;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + server.address().port + '/');

    await page.evaluate(() => {
      window.__readMode = 'ok';
      window.__readCalls = [];
      const rowX = { courseNumber: 'RX001', teachingClassId: 'RX-TC1', courseName: '读取回来的课虚构', credit: 2, term: '2026-2027-2', batchCode: 'B-RX', teachingPlace: '1-16周 星期四 第1节-第2节 R101' };
      const state = { activeProfileId: 'p1', settings: { creditTerm: '2026-2027-2', termCredits: 2, termCreditLimit: 22 }, timetableSelectedCourses: [], presets: [], courses: [], catalogs: [], runtime: { login: 'ok' } };
      const workbench = {
        state,
        renderState(next) { this.state = Object.assign({}, this.state, next, { activeProfileId: 'p1' }); },
      };
      const api = async (url, method, body) => {
        window.__readCalls.push({ url, method, body });
        if (url === '/api/selection-timetable') {
          if (window.__readMode === 'fail') throw new Error('当前课表字段未适配，未写入');
          return { ok: true, count: 1, activeProfileId: 'p1', settings: state.settings, timetableSelectedCourses: [rowX], courses: [], presets: [] };
        }
        if (url === '/api/state') return { activeProfileId: 'p1', settings: state.settings, timetableSelectedCourses: [rowX], courses: [], presets: [] };
        return { catalog: { rows: [] } };
      };
      window.__panel = window.createTimetablePanel(workbench, { api, downloadFn: async () => {} });
      window.__panel.open('selected');
    });
    await page.evaluate(() => {
      const primary = document.getElementById('timetablePrimaryOnly');
      primary.checked = true;
      document.getElementById('timetableWeek').value = '5';
    });
    await page.click('#readSelectionTimetableButton');
    await page.locator('.tt-b-name', { hasText: '读取回来的课虚构' }).waitFor();
    await page.waitForFunction(() => document.getElementById('timetableStatus').textContent.includes('本次读取 1 门'));
    assert.deepEqual(await page.evaluate(() => window.__readCalls.filter(c => c.url === '/api/selection-timetable')), [{ url: '/api/selection-timetable', method: 'POST', body: { profileId: 'p1' } }]);
    assert.deepEqual(await page.evaluate(() => ({
      primary: document.getElementById('timetablePrimaryOnly').checked,
      week: document.getElementById('timetableWeek').value,
      tasksCount: document.querySelectorAll('input[value="tasks"]').length,
    })), { primary: false, week: '0', tasksCount: 0 }, '读取成功覆盖视图并取消只看首选');
    assert.equal(await page.inputValue('#timetablePreset'), '');

    // 本地本期课表按钮：不发学校读取接口，立即覆盖为本期已选并取消只看首选
    await page.evaluate(() => {
      document.getElementById('timetablePrimaryOnly').checked = true;
      document.getElementById('timetableWeek').value = '3';
    });
    await page.click('#localTimetableButton');
    await page.waitForFunction(() => !document.getElementById('timetableWeek').disabled && document.getElementById('timetableWeek').value === '0');
    assert.equal(await page.evaluate(() => window.__readCalls.filter(c => c.url === '/api/selection-timetable').length), 1, '本地本期课表按钮不调用学校读取接口');
    assert.equal(await page.locator('input[value="selected"]').count(), 0);
    assert.equal(await page.isChecked('#timetablePrimaryOnly'), false);

    // 读取失败：保留旧课表视图与当前勾选，不清空不覆盖
    await page.evaluate(() => {
      window.__readMode = 'fail';
      document.getElementById('timetablePrimaryOnly').checked = true;
      document.getElementById('timetableWeek').value = '3';
    });
    await page.click('#readSelectionTimetableButton');
    await page.waitForFunction(() => document.getElementById('timetableStatus').classList.contains('red') && document.getElementById('timetableStatus').textContent.includes('字段未适配'));
    assert.equal(await page.textContent('.tt-b-name'), '读取回来的课虚构', '读取失败保留旧课表视图不清空');
    assert.equal(await page.isChecked('#timetablePrimaryOnly'), true, '读取失败保留只看首选勾选');
    assert.equal(await page.inputValue('#timetableWeek'), '3', '读取失败保留周次');
    assert.equal(await page.isEnabled('#readSelectionTimetableButton'), true, '失败后按钮恢复可点击');

    // 批次闸：B-SYNC 已完整同步且结果为空（用户已退课），目录里的 selected:true 不得复活；B-UNSYNC 未同步可恢复
    await page.evaluate(() => {
      window.__panel.close();
      const term = '2026-2027-2';
      const catSync = { catalogId: 'c-sync', term, batchCode: 'B-SYNC', complete: true, rows: [
        { courseNumber: 'DROP1', teachingClassId: 'DROP-TC', courseName: '已退旧目录课虚构', credit: 3, selected: true, batchCode: 'B-SYNC', teachingPlace: '1-16周 星期一 第1节-第2节 A101' },
      ] };
      const catUnsync = { catalogId: 'c-unsync', term, batchCode: 'B-UNSYNC', complete: true, rows: [
        { courseNumber: 'KEEP1', teachingClassId: 'KEEP-TC', courseName: '未同步目录已选课虚构', credit: 2, selected: true, batchCode: 'B-UNSYNC', teachingPlace: '1-16周 星期二 第1节-第2节 B201' },
      ] };
      const state = {
        activeProfileId: 'p1', settings: { creditTerm: term, termCredits: 2, termCreditLimit: 22 },
        timetableSelectedCourses: [], timetableSyncedBatches: ['B-SYNC'], syncedSelectionBatches: [],
        courses: [], presets: [], catalogs: [],
      };
      const workbench = { state };
      const api = async url => {
        if (url === '/api/catalogs') return { items: [
          { catalogId: 'c-sync', term, batchCode: 'B-SYNC' },
          { catalogId: 'c-unsync', term, batchCode: 'B-UNSYNC' },
        ] };
        if (url.includes('c-sync')) return { catalog: catSync };
        if (url.includes('c-unsync')) return { catalog: catUnsync };
        return {};
      };
      window.__panel2 = window.createTimetablePanel(workbench, { api, downloadFn: async () => {} });
      window.__panel2.open('selected');
    });
    await page.locator('.tt-b-name', { hasText: '未同步目录已选课虚构' }).waitFor();
    await page.waitForFunction(() => document.getElementById('timetableStatus').textContent !== '正在核对本地目录…');
    assert.deepEqual(await page.locator('.tt-b-name').allTextContents(), ['未同步目录已选课虚构'], '已同步批次的旧目录 selected 标记不复活');
    assert.equal(await page.locator('[data-stat="budget"]').textContent(), '预计 2 / 22 · 剩余 20');
    assert.deepEqual(errors, [], '全程零未捕获异常');
  } finally {
    await browser?.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('timetable-panel 补全排课排除批次不一致与空实验班误配、内容未变刷新不取消 HTML 导出', { timeout: 60_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge'); return; }
  const rootDir = path.join(__dirname, '..');
  const files = {
    '/course-rules.js': path.join(rootDir, 'public/lib/course-rules.js'),
    '/lib/timetable.js': path.join(rootDir, 'public/lib/timetable.js'),
    '/timetable-panel.js': path.join(rootDir, 'public/lib/timetable-panel.js'),
    '/timetable.css': path.join(rootDir, 'public/timetable.css'),
  };
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'"><link rel="stylesheet" href="/timetable.css"></head><body>
  <section class="workspace-page" id="timetablePage"><header class="schedule-head"><h2 id="timetableTitle">我的课表</h2><button class="btn" id="localTimetableButton" type="button">本地本期课表</button><button class="btn" id="readSelectionTimetableButton" type="button">读取本期课表</button><select id="timetablePreset"></select><label class="schedule-primary-only"><input type="checkbox" id="timetablePrimaryOnly" checked>只看首选</label><select id="timetableWeek"></select><span id="timetableStatus" role="status"></span><button id="exportTimetableImageButton" type="button">导出图片</button><button id="exportTimetableButton" type="button">导出离线 HTML</button><button id="printTimetableButton" type="button">打印课表</button><button id="closeTimetableButton" type="button">返回</button></header><div class="schedule-scroll"><h2 id="timetablePrintTitle"></h2><div class="timetable-view" id="timetableView"></div><div id="timetableUnscheduled"></div></div></section>
  <script src="/course-rules.js"></script><script src="/lib/timetable.js"></script><script src="/timetable-panel.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (files[req.url]) { res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(files[req.url])); return; }
    res.writeHead(404); res.end('not found');
  });
  await listenBrowserSafe(server);
  const browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
  t.after(async () => {
    await browser.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
  const waitSettled = () => page.waitForFunction(() => !document.getElementById('timetableWeek').disabled && document.getElementById('timetableStatus').textContent !== '正在核对本地目录…');

  await page.evaluate(() => {
    window.__state = { activeProfileId: 'p1', timetableSelectedCourses: [], selectedCourses: [], settings: {}, presets: [] };
    window.__catalogs = [];
    window.__exportDownloads = [];
    window.__releaseExportGate = null;
    window.__gateExport = false;
    window.__exportingActive = false;
    const origFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (window.__exportingActive && String(url).includes('/timetable.css')) {
        return new Promise(resolve => { window.__releaseExportGate = () => resolve(origFetch(input, init)); });
      }
      return origFetch(input, init);
    };
    const workbench = {
      get state() { return window.__state; },
      localCatalogs: [],
      loadedCatalogs: new Map(),
      fetchCatalogSummaries: async () => window.__catalogs,
      getCatalogSummaries: () => window.__catalogs,
      renderState: next => { window.__state = next; },
    };
    window.__panel = window.createTimetablePanel(workbench, {
      api: async (url) => {
        if (String(url).startsWith('/api/catalogs/')) {
          window.__catalogRequested = true;
          if (window.__catalogGate) await window.__catalogGate;
          return { catalog: window.__slowCatalog };
        }
        return { items: window.__catalogs };
      },
      downloadFn: async (name, content) => { window.__exportDownloads.push({ name, size: String(content).length, hasPresetCourse: String(content).includes(encodeURIComponent('预设新课')) }); },
    });
    window.__panel.open('selected');
  });

  // 1) 已选属于 B1 缺排课，仅 B2 目录含同班号排课：不得借用 B2 时间
  await page.evaluate(async () => {
    const term = '2026-2027-2';
    window.__state.timetableSelectedCourses = [{ term, batchCode: 'B1', courseNumber: 'C100', teachingClassId: 'TC1', testTeachingClassId: '', courseName: '批次隔离课', credits: 2 }];
    window.__catalogs = [{ catalogId: 'cat-b2', term, batchCode: 'B2', rows: [
      { courseNumber: 'C100', courseName: '批次隔离课', teachingClassId: 'TC1', testTeachingClassId: '', credits: 2, teachingPlace: '1-16周 星期一 第1-2节' },
    ] }];
    await window.__panel.refresh();
  });
  await waitSettled();
  assert.equal(await page.locator('#timetableView .tt-block').count(), 0, 'B1 已选不得借用 B2 目录同班号的排课');
  const unsched1 = await page.locator('#timetableUnscheduled').textContent();
  assert.match(unsched1, /批次隔离课/);
  assert.match(unsched1, /上课时间待核对/);

  // 对照：补入 B1 自身目录后排课正常补出
  await page.evaluate(async () => {
    const term = '2026-2027-2';
    window.__catalogs.push({ catalogId: 'cat-b1', term, batchCode: 'B1', rows: [
      { courseNumber: 'C100', courseName: '批次隔离课', teachingClassId: 'TC1', testTeachingClassId: '', credits: 2, teachingPlace: '1-16周 星期二 第3-4节' },
    ] });
    await window.__panel.refresh();
  });
  await page.locator('#timetableView .tt-block').first().waitFor();

  // 2) testTeachingClassId 为空时必须精确匹配空值，不得借用 LAB1 排课
  await page.evaluate(async () => {
    const term = '2026-2027-2';
    window.__state.timetableSelectedCourses = [{ term, batchCode: 'B1', courseNumber: 'C200', teachingClassId: 'TC9', testTeachingClassId: '', courseName: '无实验班课', credits: 2 }];
    window.__catalogs = [{ catalogId: 'cat-lab', term, batchCode: 'B1', rows: [
      { courseNumber: 'C200', courseName: '无实验班课', teachingClassId: 'TC9', testTeachingClassId: 'LAB1', credits: 2, teachingPlace: '1-16周 星期四 第5-6节' },
    ] }];
    await window.__panel.refresh();
  });
  await page.waitForFunction(() => document.getElementById('timetableStatus').textContent !== '正在核对本地目录…' && document.querySelectorAll('#timetableView .tt-block').length === 0);
  await waitSettled();
  const unsched2 = await page.locator('#timetableUnscheduled').textContent();
  assert.match(unsched2, /无实验班课/);
  assert.match(unsched2, /上课时间待核对/, '空实验班号不得借用 LAB1 的排课时间');

  await page.evaluate(async () => {
    window.__catalogs[0].rows.push({ courseNumber: 'C200', courseName: '无实验班课', teachingClassId: 'TC9', testTeachingClassId: '', credits: 2, teachingPlace: '1-16周 星期五 第7-8节' });
    await window.__panel.refresh();
  });
  await page.locator('#timetableView .tt-block').first().waitFor();

  // 3) HTML 导出等待组件文件时，内容未变的 refresh 不取消导出；筛选变化才取消
  await page.evaluate(async () => {
    window.__state.timetableSelectedCourses = [{ term: '2026-2027-2', batchCode: 'B1', courseNumber: 'C300', teachingClassId: 'TC3', testTeachingClassId: '', courseName: '导出稳定课', credits: 2, teachingPlace: '1-16周 星期一 第1-2节' }];
    window.__catalogs = [];
    await window.__panel.refresh();
  });
  await page.locator('#timetableView .tt-block').first().waitFor();
  await page.evaluate(() => { window.__exportingActive = true; window.__releaseExportGate = null; });
  await page.click('#exportTimetableButton');
  await page.waitForFunction(() => typeof window.__releaseExportGate === 'function' && document.getElementById('exportTimetableButton').disabled);
  await page.evaluate(async () => { await window.__panel.refresh(); });
  await page.evaluate(() => window.__releaseExportGate());
  await page.waitForFunction(() => !document.getElementById('exportTimetableButton').disabled);
  assert.equal(await page.evaluate(() => window.__exportDownloads.length), 1, '内容未变的 refresh 不应取消正在进行的 HTML 导出');

  await page.evaluate(() => { window.__releaseExportGate = null; });
  await page.click('#exportTimetableButton');
  await page.waitForFunction(() => typeof window.__releaseExportGate === 'function' && document.getElementById('exportTimetableButton').disabled);
  await page.click('#timetablePrimaryOnly');
  await page.evaluate(() => window.__releaseExportGate());
  await page.waitForFunction(() => !document.getElementById('exportTimetableButton').disabled);
  assert.equal(await page.evaluate(() => window.__exportDownloads.length), 1, '筛选条件变化后旧导出仍被取消');

  // 4) 切预设时目录仍在加载：旧 HTML 导出立即失效；目录加载完成后新导出正常，内容未变 refresh 仍不取消
  await page.evaluate(async () => {
    window.__exportingActive = false;
    window.__state.presets = [{
      presetId: 'pA', name: '预设甲', term: '2026-2027-2', batchCode: 'B1',
      targets: [{ term: '2026-2027-2', batchCode: 'B1', courseNumber: 'C500', teachingClassId: 'TC500', testTeachingClassId: '', courseName: '预设新课', credits: 2, teachingPlace: '1-16周 星期三 第3-4节' }],
    }];
    window.__catalogs = [{ catalogId: 'cat-slow-preset', term: '2026-2027-2', batchCode: 'B1', fetchedAt: 'f-slow-1' }];
    window.__slowCatalog = { catalogId: 'cat-slow-preset', term: '2026-2027-2', batchCode: 'B1', fetchedAt: 'f-slow-2', rows: [
      { courseNumber: 'C500', courseName: '预设新课', teachingClassId: 'TC500', testTeachingClassId: '', credits: 2, teachingPlace: '1-16周 星期三 第3-4节' },
    ] };
    await window.__panel.refresh();
  });
  await page.waitForFunction(() => !document.getElementById('timetableWeek').disabled && !document.getElementById('exportTimetableButton').disabled);
  assert.equal(await page.evaluate(() => document.getElementById('timetablePreset').value), '');
  const downloadsBeforePreset = await page.evaluate(() => window.__exportDownloads.length);

  await page.evaluate(() => {
    window.__catalogRequested = false;
    window.__catalogGate = new Promise(resolve => { window.__releaseCatalogGate = resolve; });
    window.__exportingActive = true;
    window.__releaseExportGate = null;
  });
  await page.click('#exportTimetableButton');
  await page.waitForFunction(() => typeof window.__releaseExportGate === 'function' && document.getElementById('exportTimetableButton').disabled);
  await page.evaluate(() => {
    window.__catalogs[0].fetchedAt = 'f-slow-2';
    window.__catalogRequested = false;
  });
  await page.selectOption('#timetablePreset', 'pA');
  await page.waitForFunction(() => window.__catalogRequested === true && document.getElementById('timetableWeek').disabled, null, { timeout: 5000 });
  await page.evaluate(() => window.__releaseExportGate());
  await page.waitForFunction(() => !document.getElementById('exportTimetableButton').disabled);
  assert.equal(await page.evaluate(() => window.__exportDownloads.length), downloadsBeforePreset, '切预设后目录仍在加载时，切换前的 HTML 导出不得下载');

  await page.evaluate(() => { window.__releaseCatalogGate(); window.__catalogGate = null; });
  await page.waitForFunction(() => !document.getElementById('timetableWeek').disabled && document.getElementById('timetableStatus').textContent !== '正在核对本地目录…');
  await page.evaluate(() => { window.__releaseExportGate = null; });
  await page.click('#exportTimetableButton');
  await page.waitForFunction(() => typeof window.__releaseExportGate === 'function' && document.getElementById('exportTimetableButton').disabled);
  await page.evaluate(async () => { await window.__panel.refresh(); });
  await page.evaluate(() => window.__releaseExportGate());
  await page.waitForFunction(() => !document.getElementById('exportTimetableButton').disabled);
  assert.equal(await page.evaluate(() => window.__exportDownloads.length), downloadsBeforePreset + 1, '新预设加载完成后内容未变的 refresh 不取消导出');
  assert.equal(await page.evaluate(() => window.__exportDownloads[window.__exportDownloads.length - 1].hasPresetCourse), true, '新导出内容为切换后的预设课程');

  await page.evaluate(() => {
    window.__exportingActive = true;
    window.__releaseExportGate = null;
  });
  await page.click('#exportTimetableButton');
  await page.waitForFunction(() => typeof window.__releaseExportGate === 'function' && document.getElementById('exportTimetableButton').disabled);
  await page.click('#localTimetableButton');
  await page.evaluate(() => window.__releaseExportGate());
  await page.waitForFunction(() => !document.getElementById('exportTimetableButton').disabled);
  assert.equal(await page.evaluate(() => window.__exportDownloads.length), downloadsBeforePreset + 1, '切回本地本期课表也立即使旧导出失效');
  await page.evaluate(() => { window.__exportingActive = false; });
  assert.deepEqual(errors, [], '全程零未捕获异常');
});

test('双页并排时打印课表占满整页宽度，另一窗格与分隔条不占版面，第 12 节和底部说明完整', { timeout: 60_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge'); return; }
  const rootDir = path.join(__dirname, '..');
  const files = {
    '/style.css': path.join(rootDir, 'public/style.css'),
    '/timetable.css': path.join(rootDir, 'public/timetable.css'),
    '/course-rules.js': path.join(rootDir, 'public/lib/course-rules.js'),
    '/lib/timetable.js': path.join(rootDir, 'public/lib/timetable.js'),
  };
  const head = `<header class="schedule-head"><h2 id="timetableTitle">我的课表</h2></header><div class="schedule-scroll"><h2 id="timetablePrintTitle">我的课表 · 2026-2027-2</h2><div class="timetable-view" id="timetableView"></div><div id="timetableUnscheduled" class="timetable-unscheduled"></div></div>`;
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/timetable.css"></head><body>
  <div class="app-shell"><aside class="sidebar">侧栏</aside><div class="work-area"><div class="workbench"><div id="workspacePanes" class="is-split">
    <div class="workspace-pane" id="pane1"><div class="pane-head">目录标题</div><section class="workspace-page" id="otherPage">另一页内容</section></div>
    <div class="workspace-splitter" role="separator"></div>
    <div class="workspace-pane" id="pane2"><div class="pane-head">课表标题</div><section class="workspace-page" id="timetablePage" hidden>${head}</section></div>
  </div></div></div></div>
  <script src="/course-rules.js"></script><script src="/lib/timetable.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (files[req.url]) { res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(files[req.url])); return; }
    res.writeHead(404); res.end('not found');
  });
  await listenBrowserSafe(server);
  const browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
  t.after(async () => {
    await browser.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
  await page.evaluate(() => {
    const rows = [
      { courseNumber: 'P01', courseName: '早间虚构课', teachingClassId: 'P-T1', testTeachingClassId: '', term: '2026-2027-2', credits: 2, teachingPlace: '1-16周 星期一 第1-2节 101' },
      { courseNumber: 'P02', courseName: '午后虚构课', teachingClassId: 'P-T2', testTeachingClassId: '', term: '2026-2027-2', credits: 2, teachingPlace: '1-16周 星期三 第11-12节 112' },
    ];
    const courses = window.CourseRules.buildTimetableCourses(rows, []);
    window.Timetable.render(document.getElementById('timetableView'), courses, 0, {});
  });
  await page.emulateMedia({ media: 'print' });

  const measure = placement => page.evaluate(which => {
    const panes = document.getElementById('workspacePanes');
    const p1 = document.getElementById('pane1');
    const p2 = document.getElementById('pane2');
    const split = panes.querySelector('.workspace-splitter');
    if (which === 'left') { panes.insertBefore(p2, p1); panes.insertBefore(split, p1); }
    else if (which === 'right') { panes.insertBefore(p1, p2); panes.insertBefore(split, p2); }
    else { panes.classList.remove('is-split'); }
    if (which !== 'single') panes.classList.add('is-split');
    const pageEl = document.getElementById('timetablePage');
    pageEl.hidden = false;
    const r = pageEl.getBoundingClientRect();
    const view = document.getElementById('timetableView').getBoundingClientRect();
    const slots = [...document.querySelectorAll('#timetableView .tt-period-slot')];
    const lastSlot = slots[slots.length - 1]?.getBoundingClientRect();
    const bottomBox = document.querySelector('#timetableView .tt-unknown')?.getBoundingClientRect();
    return {
      width: r.width,
      viewWidth: view.width,
      otherDisplay: getComputedStyle(document.getElementById('otherPage').closest('.workspace-pane')).display,
      splitterDisplay: getComputedStyle(split).display,
      lastPeriodText: slots[slots.length - 1]?.textContent || '',
      lastSlotHeight: lastSlot?.height || 0,
      bottomBelowGrid: bottomBox ? bottomBox.bottom >= view.top + 400 && bottomBox.height > 0 : false,
    };
  }, placement);

  const single = await measure('single');
  assert.ok(single.width >= 1200 && single.viewWidth >= single.width - 40, '单页打印基线宽度正常: ' + JSON.stringify(single));
  for (const placement of ['left', 'right']) {
    const m = await measure(placement);
    assert.ok(m.width >= single.width - 2, `课表在${placement}窗格时打印宽度占满整页（接近单页宽度）: ` + JSON.stringify({ m, single }));
    assert.equal(m.otherDisplay, 'none', '未显示课表的窗格打印时隐藏');
    assert.equal(m.splitterDisplay, 'none', '分隔条打印时隐藏');
    assert.ok(m.lastSlotHeight > 0 && m.lastPeriodText.includes('12'), '第 12 节在打印中完整呈现: ' + JSON.stringify(m));
    assert.equal(m.bottomBelowGrid, true, '底部说明区在打印中完整渲染未被裁切: ' + JSON.stringify(m));
  }
});

test('部分已选本地班号未关联时保留已选重叠待核对，缩减确认与请求次数一一对应', { timeout: 90_000 }, async t => {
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
  <section class="workspace-page" id="timetablePage"><header class="schedule-head"><h2 id="timetableTitle">我的课表</h2><button class="btn" id="localTimetableButton" type="button">本地本期课表</button><button class="btn" id="readSelectionTimetableButton" type="button">读取本期课表</button><select id="timetablePreset"></select><label class="schedule-primary-only"><input type="checkbox" id="timetablePrimaryOnly" checked>只看首选</label><select id="timetableWeek" aria-label="课表周次"></select><span id="timetableStatus" role="status"></span><button id="exportTimetableImageButton"></button><button id="exportTimetableButton"></button><button id="printTimetableButton"></button><button id="closeTimetableButton"></button></header><div class="schedule-scroll"><h2 id="timetablePrintTitle"></h2><div class="timetable-view" id="timetableView"></div><div id="timetableUnscheduled" class="timetable-unscheduled" role="status"></div></div></section>
  <script src="/course-rules.js"></script><script src="/lib/timetable.js"></script><script src="/timetable-panel.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (files[req.url]) { res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(files[req.url])); return; }
    res.writeHead(404); res.end('not found');
  });
  await listenBrowserSafe(server);
  let browser = null;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + server.address().port + '/');

    // A 在目录里查不到仍是 localClassId，B 被目录补成真实班号；预设 A 不应被重复计为新增学分。
    const partialEvidence = await page.evaluate(async () => {
      const catB = { term: '2026-2027-2', batchCode: 'B1', courseNumber: 'CB', teachingClassId: 'TC-B', courseName: '课程B', teacherName: '教师B', credit: 2, credits: 2, teachingPlace: '1-16周 星期二 第3节-第4节 教室B' };
      const catFull = { catalogId: 'cat-b', term: '2026-2027-2', batchCode: 'B1', complete: true, total: 1, rows: [catB] };
      const rowA = { term: '2026-2027-2', batchCode: 'B1', courseName: '课程A', teachingClassId: 'local-1', localClassId: true, credit: 2, teachingPlace: '1-16周 星期一 第1节-第2节 教室A' };
      const rowB = { term: '2026-2027-2', batchCode: 'B1', courseNumber: 'CB', courseName: '课程B', teachingClassId: 'local-2', localClassId: true, credit: 2, teacherName: '教师B', teachingPlace: '1-16周 星期二 第3节-第4节 教室B' };
      const pA = { term: '2026-2027-2', batchCode: 'B1', courseNumber: 'CA', teachingClassId: 'TC-A', courseName: '课程A', credit: 2, credits: 2, teacherName: '教师A', teachingPlace: '1-16周 星期四 第5节-第6节 教室C' };
      const state = {
        activeProfileId: 'p1',
        settings: { creditTerm: '2026-2027-2', termCredits: 4, termCreditLimit: 5 },
        timetableCompleteTerm: '',
        timetableSelectedCourses: [rowA, rowB],
        presets: [{ presetId: 'plan-ab', name: '计划AB', term: '2026-2027-2', batchCode: 'B1', targets: [pA, catB] }],
      };
      const workbench = {
        state,
        loadedCatalogs: new Map([['cat-b', catFull]]),
        fetchCatalogSummaries: async () => [{ catalogId: 'cat-b', term: '2026-2027-2', batchCode: 'B1', complete: true, total: 1, fetchedAt: '2026-01-01' }],
        renderState() {},
      };
      window.__p1 = window.createTimetablePanel(workbench, { api: async () => ({ items: [] }), downloadFn: async () => {} });
      window.__p1.open('selected');
      const until = async fn => { for (let i = 0; i < 150; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 20)); } throw new Error('等待课表刷新超时'); };
      await until(() => !document.getElementById('timetableWeek').disabled && document.getElementById('timetableStatus').textContent !== '正在核对本地目录…');
      const sel = document.getElementById('timetablePreset');
      sel.value = 'plan-ab';
      sel.dispatchEvent(new Event('change'));
      await until(() => sel.value === 'plan-ab' && !document.getElementById('timetableWeek').disabled && document.getElementById('timetableStatus').textContent !== '正在核对本地目录…' && document.querySelector('[data-stat="budget"]'));
      await until(() => document.querySelector('[data-stat="budget"]').textContent.includes('/ 5'));
      return {
        budget: document.querySelector('[data-stat="budget"]').textContent,
        blocks: document.querySelectorAll('#timetableView .tt-block').length,
      };
    });
    assert.equal(partialEvidence.blocks, 2, '预设两门课正常渲染');
    assert.equal(partialEvidence.budget, '至少 4 / 5 · 已选重叠待核对', '只要还有未关联的本地班号记录就保留待核对而非直接相加');

    await page.reload({ waitUntil: 'load' });
    const loopAllFail = await page.evaluate(async () => {
      const bodies = [];
      let confirmCalls = 0;
      const workbench = {
        state: { activeProfileId: 'p1', runtime: { login: 'ok' }, settings: { creditTerm: '2026-2027-2' }, timetableSelectedCourses: [] },
        renderState() {},
        confirmAction: async () => { confirmCalls += 1; return true; },
      };
      const api = async (url, method, body) => {
        if (url === '/api/selection-timetable') {
          bodies.push(body);
          const n = bodies.length;
          const err = new Error('课表少了课程');
          err.status = 409;
          err.body = { needsConfirmShrink: true, shrinkToken: 'tok-' + n, missingCourses: ['课' + n], missingCount: 1 };
          throw err;
        }
        return {};
      };
      const panel = window.createTimetablePanel(workbench, { api, downloadFn: async () => {} });
      panel.open('selected');
      document.getElementById('readSelectionTimetableButton').click();
      for (let i = 0; i < 200 && !document.getElementById('timetableStatus').textContent.includes('多次变化'); i += 1) {
        await new Promise(r => setTimeout(r, 20));
      }
      return { confirmCalls, bodies, status: document.getElementById('timetableStatus').textContent, enabled: document.getElementById('readSelectionTimetableButton').disabled === false };
    });
    assert.equal(loopAllFail.confirmCalls, 5, '最多弹 5 次确认');
    assert.equal(loopAllFail.bodies.length, 6, '5 次确认各对应一次真实提交请求');
    assert.equal(loopAllFail.bodies[0].shrinkToken, undefined);
    for (let i = 1; i < loopAllFail.bodies.length; i += 1) assert.equal(loopAllFail.bodies[i].shrinkToken, 'tok-' + i, '每次确认的新令牌都被发出');
    assert.match(loopAllFail.status, /多次变化/);
    assert.equal(loopAllFail.enabled, true, '结束后按钮恢复可点击');

    await page.reload({ waitUntil: 'load' });
    const fourthConfirmSucceeds = await page.evaluate(async () => {
      let confirmCalls = 0, apiCalls = 0;
      const workbench = {
        state: { activeProfileId: 'p1', runtime: { login: 'ok' }, settings: { creditTerm: '2026-2027-2' }, timetableSelectedCourses: [] },
        renderState() {},
        confirmAction: async () => { confirmCalls += 1; return true; },
      };
      const api = async (url) => {
        if (url === '/api/selection-timetable') {
          apiCalls += 1;
          if (apiCalls <= 4) {
            const err = new Error('课表少了课程');
            err.status = 409;
            err.body = { needsConfirmShrink: true, shrinkToken: 'ok-tok-' + apiCalls, missingCourses: ['课'], missingCount: 1 };
            throw err;
          }
          return { ok: true, count: 1, timetableSelectedCourses: [{ courseName: '成功课' }], settings: workbench.state.settings };
        }
        return { activeProfileId: 'p1', settings: workbench.state.settings, timetableSelectedCourses: [] };
      };
      const panel = window.createTimetablePanel(workbench, { api, downloadFn: async () => {} });
      panel.open('selected');
      document.getElementById('readSelectionTimetableButton').click();
      for (let i = 0; i < 200 && !document.getElementById('timetableStatus').textContent.includes('本次读取 1 门'); i += 1) {
        await new Promise(r => setTimeout(r, 20));
      }
      return { confirmCalls, apiCalls, status: document.getElementById('timetableStatus').textContent };
    });
    assert.equal(fourthConfirmSucceeds.confirmCalls, 4);
    assert.equal(fourthConfirmSucceeds.apiCalls, 5);
    assert.match(fourthConfirmSucceeds.status, /本次读取 1 门/);
    assert.deepEqual(errors, [], '页面零未捕获异常');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('本地班号与真实班号已选记录唯一匹配时合并课块，歧义时保留待核对', { timeout: 90_000 }, async t => {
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
  <section class="workspace-page" id="timetablePage"><header class="schedule-head"><h2 id="timetableTitle">我的课表</h2><button class="btn" id="localTimetableButton" type="button">本地本期课表</button><button class="btn" id="readSelectionTimetableButton" type="button">读取本期课表</button><select id="timetablePreset"></select><label class="schedule-primary-only"><input type="checkbox" id="timetablePrimaryOnly" checked>只看首选</label><select id="timetableWeek" aria-label="课表周次"></select><span id="timetableStatus" role="status"></span><button id="exportTimetableImageButton"></button><button id="exportTimetableButton"></button><button id="printTimetableButton"></button><button id="closeTimetableButton"></button></header><div class="schedule-scroll"><h2 id="timetablePrintTitle"></h2><div class="timetable-view" id="timetableView"></div><div id="timetableUnscheduled" class="timetable-unscheduled" role="status"></div></div></section>
  <script src="/course-rules.js"></script><script src="/lib/timetable.js"></script><script src="/timetable-panel.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (files[req.url]) { res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(files[req.url])); return; }
    res.writeHead(404); res.end('not found');
  });
  await listenBrowserSafe(server);
  let browser = null;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + server.address().port + '/');

    const uniqueMatch = await page.evaluate(async () => {
      const rowLocal = { term: '2026-2027-2', batchCode: 'B1', courseName: '合并课甲', teachingClassId: 'local-1', localClassId: true, credit: 2, teacherName: '教师甲', teachingPlace: '1-16周 星期一 第1节-第2节 模拟楼甲101' };
      const rowReal = { term: '2026-2027-2', batchCode: 'B1', courseNumber: 'CA901', courseName: '合并课甲', teachingClassId: 'TC-901', testTeachingClassId: '', credit: 2, credits: 2, teacherName: '教师甲', teachingPlace: '1-16周 星期一 第1节-第2节 模拟楼甲101' };
      const pNew = { term: '2026-2027-2', batchCode: 'B1', courseNumber: 'CNEW1', courseName: '新课丙', teachingClassId: 'TC-NEW', credits: 2, credit: 2, teacherName: '教师丙', teachingPlace: '1-16周 星期五 第5节-第6节 模拟楼丙301' };
      const state = {
        activeProfileId: 'p1',
        settings: { creditTerm: '2026-2027-2', termCredits: 2, termCreditLimit: 10 },
        timetableCompleteTerm: '',
        timetableSelectedCourses: [rowLocal, rowReal],
        presets: [{ presetId: 'p-only', name: '仅新课', term: '2026-2027-2', batchCode: 'B1', targets: [pNew] }],
      };
      const workbench = { state, loadedCatalogs: new Map(), fetchCatalogSummaries: async () => [], renderState() {} };
      const panel = window.createTimetablePanel(workbench, { api: async () => ({ items: [] }), downloadFn: async () => {} });
      panel.open('selected');
      const until = async fn => { for (let i = 0; i < 150; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 20)); } throw new Error('等待课表刷新超时'); };
      await until(() => !document.getElementById('timetableWeek').disabled && document.getElementById('timetableStatus').textContent !== '正在核对本地目录…' && document.querySelector('[data-stat="budget"]'));
      const selectedBlocks = document.querySelectorAll('#timetableView .tt-block').length;
      const selectedConflicts = document.querySelectorAll('#timetableView .tt-block.is-conflict').length;
      const creditsChip = document.querySelector('[data-stat="credits"]')?.textContent || '';
      const sel = document.getElementById('timetablePreset');
      sel.value = 'p-only';
      sel.dispatchEvent(new Event('change'));
      await until(() => document.querySelector('[data-stat="budget"]')?.textContent.includes('/ 10'));
      return { selectedBlocks, selectedConflicts, creditsChip, budget: document.querySelector('[data-stat="budget"]').textContent };
    });
    assert.equal(uniqueMatch.selectedBlocks, 1, '目录缺失时按真实班号已选记录唯一核对后只渲染一个课块');
    assert.equal(uniqueMatch.selectedConflicts, 0, '合并后不产生虚假重叠冲突');
    assert.equal(uniqueMatch.creditsChip, '去重学分 2 分', '同一门课不重复累计显示学分');
    assert.ok(!uniqueMatch.budget.includes('已选重叠待核对'), '本地班号已关联真实班号后不再提示该学期重叠未知');

    await page.reload({ waitUntil: 'load' });
    const ambiguous = await page.evaluate(async () => {
      const rowLocal = { term: '2026-2027-2', batchCode: 'B1', courseName: '歧义课', teachingClassId: 'local-1', localClassId: true, credit: 2, teacherName: '教师乙', teachingPlace: '1-16周 星期三 第1节-第2节 模拟楼乙201' };
      const rowRealA = { term: '2026-2027-2', batchCode: 'B1', courseNumber: 'CB801', courseName: '歧义课', teachingClassId: 'TC-801', credit: 2, credits: 2, teacherName: '教师乙', teachingPlace: '1-16周 星期三 第1节-第2节 模拟楼乙201' };
      const rowRealB = { term: '2026-2027-2', batchCode: 'B1', courseNumber: 'CB801', courseName: '歧义课', teachingClassId: 'TC-802', credit: 2, credits: 2, teacherName: '教师乙', teachingPlace: '1-16周 星期三 第1节-第2节 模拟楼乙201' };
      const pNew = { term: '2026-2027-2', batchCode: 'B1', courseNumber: 'CNEW1', courseName: '新课丙', teachingClassId: 'TC-NEW', credits: 2, credit: 2, teacherName: '教师丙', teachingPlace: '1-16周 星期五 第5节-第6节 模拟楼丙301' };
      const state = {
        activeProfileId: 'p1',
        settings: { creditTerm: '2026-2027-2', termCredits: 2, termCreditLimit: 10 },
        timetableCompleteTerm: '',
        timetableSelectedCourses: [rowLocal, rowRealA, rowRealB],
        presets: [{ presetId: 'p-only', name: '仅新课', term: '2026-2027-2', batchCode: 'B1', targets: [pNew] }],
      };
      const workbench = { state, loadedCatalogs: new Map(), fetchCatalogSummaries: async () => [], renderState() {} };
      const panel = window.createTimetablePanel(workbench, { api: async () => ({ items: [] }), downloadFn: async () => {} });
      panel.open('selected');
      const until = async fn => { for (let i = 0; i < 150; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 20)); } throw new Error('等待课表刷新超时'); };
      await until(() => !document.getElementById('timetableWeek').disabled && document.getElementById('timetableStatus').textContent !== '正在核对本地目录…' && document.querySelector('[data-stat="budget"]'));
      const selectedBlocks = document.querySelectorAll('#timetableView .tt-block').length;
      const sel = document.getElementById('timetablePreset');
      sel.value = 'p-only';
      sel.dispatchEvent(new Event('change'));
      await until(() => document.querySelector('[data-stat="budget"]')?.textContent.includes('/ 10'));
      return { selectedBlocks, budget: document.querySelector('[data-stat="budget"]').textContent };
    });
    assert.equal(ambiguous.selectedBlocks, 3, '匹配到两个不同真实班号时不能强行合并本地班号记录');
    assert.ok(ambiguous.budget.includes('已选重叠待核对'), '无法唯一匹配时继续标记已选重叠待核对');
    assert.deepEqual(errors, [], '页面零未捕获异常');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('课表周次解析：26 周及以后的课程不落入前 25 周，周筛选仍为 1-25 周且标签真实', () => {
  const late = { courseNumber: 'LATE26', teachingClassId: 'LATE-1', courseName: '晚周次课', credits: 2, meetings: [{ day: 2, weeks: [26, 27, 28], periods: [3, 4], room: '夏101' }] };
  assert.equal(Timetable.analyze([late], 1).allBlocks.length, 0, '26-28周课程不显示在第1周');
  assert.equal(Timetable.analyze([late], 25).allBlocks.length, 0, '26-28周课程不显示在第25周');
  const allLate = Timetable.analyze([late], 0);
  assert.equal(allLate.allBlocks.length, 1, '全部周次仍展示晚周次课程');
  assert.equal(allLate.allBlocks[0].shortWeeks, '26-28周', '全部周次标签保留真实周次范围');
  assert.equal(allLate.week, 0);
  assert.equal(Timetable.analyze([late], 26).week, 0, '周次下拉参数仍限 1-25 周');

  const mixed = { courseNumber: 'MIX24', teachingClassId: 'MIX-1', courseName: '跨25周边界课', credits: 2, meetings: [{ day: 2, weeks: [24, 25, 26, 27], periods: [5, 6], room: '混101' }] };
  assert.equal(Timetable.analyze([mixed], 23).allBlocks.length, 0);
  assert.equal(Timetable.analyze([mixed], 24).allBlocks.length, 1);
  assert.equal(Timetable.analyze([mixed], 25).allBlocks.length, 1);
  assert.equal(Timetable.analyze([mixed], 0).allBlocks[0].shortWeeks, '24-27周', '跨界课程全部周次标签不被截成 24-25 周');

  const early = { courseNumber: 'EARLY1', teachingClassId: 'EARLY-1', courseName: '前16周课', credits: 2, meetings: [{ day: 2, weeks: Array.from({ length: 16 }, (_, i) => i + 1), periods: [3, 4], room: '春101' }] };
  const both = Timetable.analyze([early, late], 0);
  assert.equal(both.conflictPairs.length, 0, '第26周以后的课不与第1-16周同节次课产生虚假周重叠冲突');
  assert.equal(both.allBlocks.every(b => !b.conflict), true);
});

test('本地班号并入真实班号后保留双方全部排课时段（屏幕与离线导出一致）', { timeout: 90_000 }, async t => {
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
  <section class="workspace-page" id="timetablePage"><header class="schedule-head"><h2 id="timetableTitle">我的课表</h2><button class="btn" id="localTimetableButton" type="button">本地本期课表</button><button class="btn" id="readSelectionTimetableButton" type="button">读取本期课表</button><select id="timetablePreset"></select><label class="schedule-primary-only"><input type="checkbox" id="timetablePrimaryOnly" checked>只看首选</label><select id="timetableWeek" aria-label="课表周次"></select><span id="timetableStatus" role="status"></span><button id="exportTimetableImageButton"></button><button id="exportTimetableButton"></button><button id="printTimetableButton"></button><button id="closeTimetableButton"></button></header><div class="schedule-scroll"><h2 id="timetablePrintTitle"></h2><div class="timetable-view" id="timetableView"></div><div id="timetableUnscheduled" class="timetable-unscheduled" role="status"></div></div></section>
  <script src="/course-rules.js"></script><script src="/lib/timetable.js"></script><script src="/timetable-panel.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/?')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
    if (files[req.url]) { res.writeHead(200, { 'Content-Type': req.url.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8' }); res.end(fs.readFileSync(files[req.url])); return; }
    res.writeHead(404); res.end('not found');
  });
  await listenBrowserSafe(server);
  let browser = null;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-proxy-server'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + server.address().port + '/');

    const result = await page.evaluate(async () => {
      const rowLocal = { term: '2026-2027-2', batchCode: 'B1', courseName: '双时段课', teachingClassId: 'local-1', localClassId: true, credit: 2, teacherName: '教师丁', teachingPlace: '1-8周 星期一 第1节-第2节 模拟楼甲101' };
      const rowReal = { term: '2026-2027-2', batchCode: 'B1', courseNumber: 'C902', courseName: '双时段课', teachingClassId: 'TC-902', testTeachingClassId: '', credit: 2, credits: 2, teacherName: '教师丁', teachingPlace: '1-8周 星期一 第1节-第2节 模拟楼甲101, 9-16周 星期三 第3节-第4节 模拟楼甲302' };
      let exportedHtml = '';
      const state = {
        activeProfileId: 'p1',
        settings: { creditTerm: '2026-2027-2', termCredits: 2, termCreditLimit: 10 },
        timetableCompleteTerm: '',
        timetableSelectedCourses: [rowLocal, rowReal],
      };
      const workbench = { state, loadedCatalogs: new Map(), fetchCatalogSummaries: async () => [], renderState() {} };
      const panel = window.createTimetablePanel(workbench, {
        api: async () => ({ items: [] }),
        downloadFn: async (name, content) => { exportedHtml = content; },
      });
      panel.open('selected');
      const until = async fn => { for (let i = 0; i < 150; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 20)); } throw new Error('等待课表刷新超时'); };
      await until(() => !document.getElementById('timetableWeek').disabled && document.getElementById('timetableStatus').textContent !== '正在核对本地目录…' && document.querySelector('[data-stat="credits"]'));
      const blocks = document.querySelectorAll('#timetableView .tt-block').length;
      const rooms = [...document.querySelectorAll('#timetableView .tt-block .tt-b-sub')].map(el => el.textContent).sort();
      const creditsChip = document.querySelector('[data-stat="credits"]').textContent;
      document.getElementById('exportTimetableButton').click();
      await until(() => exportedHtml.length > 0);
      const m = exportedHtml.match(/decodeURIComponent\("([^"]+)"\)/);
      const snap = JSON.parse(decodeURIComponent(m[1]));
      const tcCourses = snap.courses.filter(c => c.teachingClassId === 'TC-902');
      return {
        blocks, rooms, creditsChip,
        exportCourseCount: tcCourses.length,
        exportDays: tcCourses.flatMap(c => c.meetings.map(x => x.day)).sort(),
        exportWeek1Days: window.Timetable.analyze(snap.courses, 1).allBlocks.map(b => b.day),
        exportWeek12Days: window.Timetable.analyze(snap.courses, 12).allBlocks.map(b => b.day),
      };
    });
    assert.equal(result.blocks, 2, '合并后只渲染周一和周三两个真实时段，无重复周一也不丢周三');
    assert.deepEqual(result.rooms, ['模拟楼甲101', '模拟楼甲302']);
    assert.equal(result.creditsChip, '去重学分 2 分');
    assert.equal(result.exportCourseCount, 1, '离线导出只含一门合并后的课程模型');
    assert.deepEqual(result.exportDays, [1, 3], '离线导出课程模型保留周一与周三时段');
    assert.deepEqual(result.exportWeek1Days, [1], '导出后第1周只显示周一时段');
    assert.deepEqual(result.exportWeek12Days, [3], '导出后第12周只显示周三时段');
    assert.deepEqual(errors, [], '页面零未捕获异常');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('课表同班多批次记录缺教室或子集周次时不重复占位，已知教室补全且节次不翻倍', () => {
  const R = require('../public/lib/course-rules.js');
  const base = { courseNumber: 'U902', teachingClassId: 'TC-U902', testTeachingClassId: '', term: '2026-2027-2', courseName: '跨批重复课', credits: 2 };
  const rows = [
    { ...base, batchCode: 'B1', teachingPlace: '1-16周 星期一 第1-2节' },
    { ...base, batchCode: 'B2', teachingPlace: '1-16周 星期一 第1-2节 A101' },
    { ...base, batchCode: 'B3', teachingPlace: '1-8周 星期一 第1-2节 A101' },
  ];
  const courses = R.buildTimetableCourses(rows, []);
  assert.equal(courses.length, 1, '跨批同班仍合并为一门课程');
  assert.equal(courses[0].meetings.length, 1, '同星期同节次且教室不冲突的重复课次合并为一项');
  assert.equal(courses[0].meetings[0].room, 'A101', '空教室用已知教室 A101 补全');
  assert.equal(courses[0].meetings[0].weeks.length, 16, '1-16 与 1-8 周次覆盖合并为 1-16 周');

  const wk1 = Timetable.analyze(courses, 1);
  assert.equal(wk1.allBlocks.length, 1, '第 1 周只显示一个全宽课块');
  assert.equal(wk1.allBlocks[0].lanes, 1, '唯一课块占满整列车道');
  assert.equal(wk1.allBlocks[0].room, 'A101');
  assert.equal(wk1.stats.periodCount, 2, '第 1 周节次数保持 2 节不翻倍成 4 节');
  assert.equal(wk1.allBlocks[0].conflict, false, '同班课次不产生自冲突');
  assert.equal(Timetable.analyze(courses, 0).allBlocks.length, 1, '全部周次视图也不重复显示 1-16 周与 1-8 周');

  const withWed = R.buildTimetableCourses([...rows, { ...base, batchCode: 'B2', teachingPlace: '1-16周 星期三 第3节-第4节 A101' }], []);
  assert.equal(withWed.length, 1);
  const withWedModel = Timetable.analyze(withWed, 1);
  assert.equal(withWedModel.allBlocks.length, 2, '真正新增的星期三时段仍然保留');
  assert.equal(withWedModel.stats.periodCount, 4);
});

test('课表空教室与多个已知教室并存时只在教室唯一时补全，全部输入顺序结果一致', () => {
  const R = require('../public/lib/course-rules.js');
  const base = { courseNumber: 'U903', teachingClassId: 'TC-U903', testTeachingClassId: '', term: '2026-2027-2', courseName: '多教室课', credits: 2 };
  const items = [
    { ...base, batchCode: 'B0', teachingPlace: '1-16周 星期一 第1-2节' },
    { ...base, batchCode: 'B1', teachingPlace: '1-8周 星期一 第1-2节 A101' },
    { ...base, batchCode: 'B2', teachingPlace: '9-16周 星期一 第1-2节 B101' },
  ];
  const permutations = [];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (j === i) continue;
      const k = 3 - i - j;
      permutations.push([items[i], items[j], items[k]]);
    }
  }
  assert.equal(permutations.length, 6);
  const signatures = permutations.map(rows => {
    const courses = R.buildTimetableCourses(rows, []);
    assert.equal(courses.length, 1);
    const wk10 = Timetable.analyze(courses, 10);
    return JSON.stringify({
      meetings: courses[0].meetings,
      wk10Blocks: wk10.allBlocks.map(b => ({ room: b.room, startP: b.startP, endP: b.endP })).sort((a, b) => a.room < b.room ? -1 : 1),
      wk10Periods: wk10.stats.periodCount,
    });
  });
  for (let p = 1; p < signatures.length; p++) {
    assert.equal(signatures[p], signatures[0], '第 ' + (p + 1) + ' 种排列与第 1 种排列的课次及第 10 周课块完全一致');
  }
  const courses = R.buildTimetableCourses(items, []);
  const a101 = courses[0].meetings.find(m => m.room === 'A101');
  const b101 = courses[0].meetings.find(m => m.room === 'B101');
  assert.ok(a101 && b101);
  assert.deepEqual(a101.weeks, [1, 2, 3, 4, 5, 6, 7, 8], 'A101 周次不被空教室扩写到 9-16 周');
  assert.deepEqual(b101.weeks, [9, 10, 11, 12, 13, 14, 15, 16], 'B101 保持 9-16 周');
  const wk10 = Timetable.analyze(courses, 10);
  assert.equal(wk10.allBlocks.filter(b => b.room === 'A101').length, 0, '第 10 周不出现凭空补出的 A101 课块');
  assert.equal(wk10.allBlocks.filter(b => b.room === 'B101').length, 1, '第 10 周保留真实 B101 课块');
  const fullWeeks = Array.from({ length: 16 }, (_, i) => i + 1);
  assert.equal(courses[0].meetings.length, 3, '多教室并存时三个课次全部保留不丢失');
  assert.deepEqual(courses[0].meetings.map(m => m.room), ['', 'A101', 'B101'], '课次教室集合包含空教室与两个已知教室');
  const emptySlot = courses[0].meetings.find(m => m.room === '');
  assert.deepEqual(emptySlot, { day: 1, weeks: fullWeeks, periods: [1, 2], room: '' }, '空教室课次完整保留第 1-16 周、星期一及第 1-2 节');

  // 多个已知教室同时覆盖全周次时同样不按顺序把空教室并入某一个
  const overlapRooms = [
    { ...base, teachingPlace: '1-16周 星期一 第1-2节' },
    { ...base, teachingPlace: '1-16周 星期一 第1-2节 A101' },
    { ...base, teachingPlace: '1-16周 星期一 第1-2节 B101' },
  ];
  const m1 = R.buildTimetableCourses(overlapRooms, [])[0].meetings;
  const m2 = R.buildTimetableCourses([overlapRooms[2], overlapRooms[0], overlapRooms[1]], [])[0].meetings;
  assert.deepEqual(m1, m2, '全重叠多教室下交换顺序结果仍一致');
  assert.equal(m1.length, 3, '全重叠多教室夹具同样保留 3 个课次');
  assert.deepEqual(m1.find(m => m.room === ''), { day: 1, weeks: fullWeeks, periods: [1, 2], room: '' }, '全重叠多教室下空教室课次完整保留');
});

test('课表同班同星期同教室且首节次相同时按完整节次集合排序，输入换序结果一致', () => {
  const R = require('../public/lib/course-rules.js');
  const rA = { courseNumber: 'U904', teachingClassId: 'TC-U904', testTeachingClassId: '', term: '2026-2027-2', courseName: '节次集合课', credits: 2, batchCode: 'B1', teachingPlace: '1周 星期一 第1节-第2节 A101' };
  const rB = { courseNumber: 'U904', teachingClassId: 'TC-U904', testTeachingClassId: '', term: '2026-2027-2', courseName: '节次集合课', credits: 2, batchCode: 'B1', teachingPlace: '2周 星期一 第1、2、4节 A101' };
  const m1 = R.buildTimetableCourses([rA, rB], [])[0].meetings;
  const m2 = R.buildTimetableCourses([rB, rA], [])[0].meetings;
  assert.deepEqual(m1, m2, '交换 [1,2] 与 [1,2,4] 两条记录顺序后 meetings 完全一致');
  assert.deepEqual(m1.map(m => m.periods), [[1, 2], [1, 2, 4]]);
  assert.deepEqual(m1.map(m => m.weeks), [[1], [2]]);
  const t1 = Timetable.analyze(R.buildTimetableCourses([rA, rB], []), 0);
  const t2 = Timetable.analyze(R.buildTimetableCourses([rB, rA], []), 0);
  assert.deepEqual(t1.allBlocks.map(b => [b.startP, b.endP]), t2.allBlocks.map(b => [b.startP, b.endP]), '全部周次视图课块先后顺序也一致');
});
