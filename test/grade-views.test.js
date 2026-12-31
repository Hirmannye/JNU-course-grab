'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright-core');
const GradeViews = require('../public/lib/grade-views.js');
const CourseRules = require('../public/lib/course-rules.js');

const publicDir = path.resolve(__dirname, '../public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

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

function findEdge() {
  return [
    process.env.PLAYWRIGHT_EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean).find(p => fs.existsSync(p)) || null;
}

function sampleAttempts() {
  return [
    { courseKey: 'CK-ECO', term: '2024-2025学年 第1学期', courseCode: 'ECO1', courseName: '宏观经济学', category: '选修', group: '专业选修课', credits: 3, score: '40', passed: false, retake: '正常' },
    { courseKey: 'CK-ECO', term: '2024-2025-2', courseCode: 'ECO1', courseName: '宏观经济学', category: '选修', group: '专业选修课', credits: 3, score: '81', gpa: 1.8, passed: true, retake: '补考' },
    { courseKey: 'CK-STA', term: '2024-2025-1', courseCode: 'STA1', courseName: '统计学', category: '必修', group: '基础必修课', credits: 3, score: '47', passed: false, retake: '正常' },
    { courseKey: 'CK-STA', term: '2024-2025-2', courseCode: 'STA1', courseName: '统计学', category: '必修', group: '基础必修课', credits: 3, score: '46', passed: false, retake: '补考' },
    { courseKey: 'CK-MAT', term: '2024-2025-1', courseCode: 'MAT1', courseName: '高等数学', category: '必修', group: '基础必修课', credits: 4, score: '85', passed: true, retake: '正常' },
    { courseKey: 'CK-ENG', term: '2024-2025-1', courseCode: 'ENG1', courseName: '大学英语（中级）', category: '必修', group: '通识教育必修课', credits: 3, score: '60', passed: true, retake: '正常' },
    { courseKey: 'CK-MIL', term: '2024-2025学年 第2学期', courseCode: 'MIL1', courseName: '军事理论', category: '必修', group: '通识教育必修课', credits: 2, score: '90', passed: true, retake: '正常' },
    { courseKey: 'CK-MIL', term: '2025-2026-1', courseCode: 'MIL1', courseName: '军事理论', category: '必修', group: '通识教育必修课', credits: 2, score: '95', passed: true, retake: '重修' },
  ];
}

function sampleProgram() {
  return {
    schemaVersion: 1, kind: 'curriculum-plan', programId: 'MOCK-PLAN-26', totalCredits: 30,
    requirements: [
      { id: 'r-major', name: '专业选修（按类别）', dimension: 'category', minCredits: 4, match: { category: ['选修'] } },
      { id: 'r-grp', name: '通识教育必修课', dimension: 'group', minCredits: 6, match: { group: ['通识教育必修课'] } },
      {
        id: 'r-gen', name: '必修课程包', dimension: 'category', minCredits: 6, match: {},
        subRequirements: [
          { id: 'r-gen-cat', name: '必修性质课程', dimension: 'category', minCredits: 4, match: { category: ['必修'] } },
          { id: 'r-gen-grp', name: '基础必修课', dimension: 'group', minCredits: 2, match: { group: ['基础必修课'] } },
        ],
      },
    ],
  };
}

function reusedIdentityAttempts() {
  return [
    { courseKey: 'U1', term: '2024-2025-1', courseCode: '1001', courseName: '复用号甲课', teachingClassId: 'B01', credits: 2, score: '88', passed: true, category: '选修', group: '基础选修课' },
    { courseKey: 'U1', term: '2024-2025-2', courseCode: '1001', courseName: '复用号甲课', teachingClassId: 'B02', credits: 2, score: '95', passed: true, category: '选修', group: '基础选修课', retake: '重修' },
    { courseKey: 'U2', term: '2024-2025-1', courseCode: '1001', courseName: '复用号乙课', teachingClassId: 'B01', credits: 3, score: '45', passed: false, category: '选修', group: '专业选修课' },
    { courseKey: 'U3', term: '2024-2025-1', courseCode: '1002', courseName: '同名同号不同身份', credits: 1, score: '60', passed: true, group: '基础必修课' },
    { courseKey: 'U4', term: '2024-2025-1', courseCode: '1002', courseName: '同名同号不同身份', credits: 1, score: '70', passed: true, group: '基础必修课' },
  ];
}

test('五视图定义与纯模型：顺序、已通过去重、首次通过学期、规则绩点修正与四格标红判据', () => {
  assert.deepEqual(GradeViews.VIEW_DEFS.map(v => v.label), [
    '已通过学分表', '历次成绩', '学生最好成绩表', '学期 × 课程群已修学分', '培养方案',
  ], '严格按 #1905 五个视图顺序命名');
  assert.deepEqual(GradeViews.VIEW_DEFS.map(v => v.key), ['passed', 'detail', 'best', 'matrix', 'program']);
  assert.ok(!GradeViews.VIEW_DEFS.some(v => /总览|计划表/.test(v.label)));
  assert.equal(GradeViews.normalizeTerm('2025-2026学年 第1学期'), '2025-2026-1');
  assert.equal(GradeViews.normalizeTerm('2026-2027学年 第3学期'), '2026-2027-3', '暑期学期 3 学期编码可识别');

  const legacy = GradeViews.buildViewModel({ attempts: [
    { courseName: '仅绩点', credits: 2, score: '3.7', gpa: '3.7', passed: true },
    { courseName: '缓考', credits: 3, score: '缓考', gpa: '2', passed: null },
  ] });
  assert.equal(legacy.passedCredits, 2);
  assert.equal(legacy.passedRows[0].gpaInfo.value, 3.7);
  assert.equal(legacy.passedRows[0].attempt.score, '');

  const model = GradeViews.buildViewModel({ attempts: sampleAttempts(), program: null });
  assert.equal(model.attempts.length, 8);
  assert.equal(model.passedRows.length, 4, '宏观（补考通过）、高数、英语、军事理论共 4 门去重通过');
  assert.equal(model.passedCredits, 12, '3 + 4 + 3 + 2 = 12，军事理论两次通过只计一次');

  const mil = model.passedRows.find(r => r.courseCode === 'MIL1');
  assert.equal(mil.term, '2024-2025-2', '军事理论取首次通过学期 2024-2025-2，而非后来的重修学期 2025-2026-1');
  const eco = model.passedRows.find(r => r.courseCode === 'ECO1');
  assert.equal(eco.term, '2024-2025-2', '宏观经济学首次通过学期为补考通过所在学期');

  const ecoBest = model.bestRows.find(r => r.courseCode === 'ECO1');
  assert.equal(ecoBest.gpaInfo.value, 3.1);
  assert.equal(ecoBest.gpaInfo.corrected, true, '81 分按规则 3.1，修正导出件错误 1.8');
  assert.equal(model.bestRows.find(r => r.courseCode === 'ENG1').gpaInfo.value, 1, '60 分绩点为 1');
  assert.equal(model.retakeList.length, 1);
  assert.equal(model.retakeList[0].name, '统计学');

  assert.equal(model.byTermPassed.reduce((s, r) => s + r.credits, 0), model.passedCredits);
  assert.equal(model.byGroupPassed.reduce((s, r) => s + r.credits, 0), model.passedCredits);
  assert.deepEqual(model.byGroupPassed.map(g => [g.name, g.courses, g.credits]), [
    ['通识教育必修课', 2, 5], ['基础必修课', 1, 4], ['专业选修课', 1, 3],
  ], '课程群汇总使用真实课程群 group 而非 category 性质');

  assert.equal(model.hasProgram, false);
  assert.equal(model.programInfo.totalRequired, null);
  assert.equal(model.programInfo.graduationGap, null, '无方案时毕业差额为 null（缺项），不硬猜 0');
  assert.equal(model.programInfo.planCourses, null);
});

test('二维已修学分矩阵：真实课程群分列、首次通过计一次、群缺失回退标准课程群类别或单列未标注、合计闭合', () => {
  const model = GradeViews.buildViewModel({ attempts: sampleAttempts(), program: sampleProgram() });
  assert.equal(GradeViews.buildMatrix.length, 1, '二维表构建只接收已通过去重行');

  const mat = model.matrix;
  assert.deepEqual(mat.rows.map(r => r.term), ['2024-2025-1', '2024-2025-2']);
  assert.ok(mat.columns.includes('基础必修课') && mat.columns.includes('专业选修课') && mat.columns.includes('通识教育必修课'));
  assert.ok(!mat.columns.some(c => /知识群/.test(c)), '不再使用知识群作二维表课程群');

  const cell = (term, col) => {
    const idx = mat.columns.indexOf(col);
    return idx === -1 ? 0 : mat.rows.find(r => r.term === term).cells[idx];
  };
  assert.equal(cell('2024-2025-1', '基础必修课'), 4);
  assert.equal(cell('2024-2025-1', '通识教育必修课'), 3);
  assert.equal(cell('2024-2025-2', '专业选修课'), 3);
  assert.equal(cell('2024-2025-2', '通识教育必修课'), 2);
  assert.equal(mat.rows.find(r => r.term === '2024-2025-1').total, 7);
  assert.equal(mat.rows.find(r => r.term === '2024-2025-2').total, 5);
  assert.equal(mat.grandTotal, 12);
  assert.equal(mat.grandTotal, model.passedCredits);
  assert.equal(mat.columnTotals.reduce((s, v) => s + v, 0), model.passedCredits);

  const mixed = GradeViews.buildMatrix([
    { key: 'a', attempt: { courseName: '甲', group: '', category: '基础选修课', credits: 2 }, group: '', credits: 2 },
    { key: 'b', attempt: { courseName: '乙', group: '', category: '必修', credits: 1 }, group: '', credits: 1 },
  ]);
  assert.ok(mixed.columns.includes('基础选修课'), 'group 空时 category 为标准课程群则回退用作课程群');
  assert.ok(mixed.columns.includes('未标注课程群') && mixed.columns[mixed.columns.length - 1] === '未标注课程群');
  assert.equal(mixed.grandTotal, 3);
});

test('消除复用课号班号误合并：courseKey 优先、缺失按课程号+课名、重修共用身份且换班号仍合并', () => {
  assert.equal(GradeViews.courseKeyOf({ courseKey: ' K-1 ', courseCode: '1001', courseName: '甲' }), 'key:K-1');
  assert.equal(GradeViews.courseKeyOf({ courseCode: '001001', courseName: ' 甲   课 ' }), 'cc:001001|n:甲 课', '字符串课号保留前导零');
  assert.equal(GradeViews.courseKeyOf({ courseNumber: '002', courseName: '乙' }), 'cc:002|n:乙');
  assert.equal(GradeViews.courseKeyOf({ courseName: '仅课名' }), 'name:仅课名');

  const model = GradeViews.buildViewModel({ attempts: reusedIdentityAttempts() });
  assert.equal(model.passedRows.length, 3, 'U1、U3、U4 三门通过；U2 未通过不混入甲课');
  assert.equal(model.passedCredits, 4, '甲课 2 + 同名不同身份两门各 1 = 4，不把乙课 3 学分算进甲课');
  const u1 = model.passedRows.find(r => r.key === 'key:U1');
  assert.equal(u1.attemptCount, 2, '同一 courseKey 重修合并，即使班号 B01→B02 改变');
  assert.equal(u1.term, '2024-2025-1');
  assert.equal(u1.credits, 2);
  assert.equal(model.bestRows.find(r => r.key === 'key:U1').attempt.score, '95', 'U1 最好成绩取自身重修 95 分');
  assert.equal(model.bestRows.length, 4, 'U1、U2、U3、U4 四条独立最好成绩行');
  assert.deepEqual(model.retakeList.map(r => [r.name, r.courseCode]), [['复用号乙课', '1001']], '只有乙课待重修，课号同为 1001 的甲课不受影响');
  assert.equal(model.byGroupPassed.find(g => g.name === '基础选修课').credits, 2, '基础选修课只计甲课 2 分');
  assert.equal(model.matrix.columns.includes('专业选修课'), true, '仅未过的乙课群仍列出列供已选核对（#2205）');
  assert.equal(model.matrix.columnTotals[model.matrix.columns.indexOf('专业选修课')], 0, '未过乙课不贡献该列已修学分');
  assert.equal(model.matrix.grandTotal, 4, '二维已修总计不含未过乙课 3 分');

  // 无显式 courseKey 回退：同课号同课名合并、同课号异名分开
  const fallback = GradeViews.buildViewModel({ attempts: [
    { term: '2024-2025-1', courseCode: '2001', courseName: '回退甲课', credits: 2, score: '70', passed: true },
    { term: '2024-2025-2', courseCode: '2001', courseName: '回退甲课', credits: 2, score: '85', passed: true },
    { term: '2024-2025-1', courseCode: '2001', courseName: '回退乙课', credits: 3, score: '30', passed: false },
  ] });
  assert.equal(fallback.passedRows.length, 1);
  assert.equal(fallback.passedRows[0].credits, 2);
  assert.equal(fallback.passedRows[0].attemptCount, 2);
  assert.equal(fallback.bestRows.length, 2);
  assert.equal(fallback.retakeList.length, 1);
  assert.equal(fallback.retakeList[0].name, '回退乙课');
});

test('培养方案历史修读对照与供未来规划复用的纯函数：sameCourseIdentity 防串状态、逐群汇总数据保留', () => {
  const program = {
    ...sampleProgram(),
    courses: [
      { courseCode: '1001', courseName: '复用号甲课', credits: 2, term: '2024-2025-1' },
      { courseCode: '1001', courseName: '复用号乙课', credits: 3, term: '2024-2025-1' },
      { courseCode: 'C9', courseName: '未修课', credits: 2, term: '2025-2026-1', group: '基础必修课' },
      { courseKey: 'CK-STA', courseCode: 'DIFF-NAME', courseName: '统计学（方案旧名）', credits: 3 },
      { courseCode: 'S-SEL', courseName: '学校已选选修课', credits: 2, status: '已选' },
      { courseCode: 'S-DONE', courseName: '学校已通过课', credits: 2, status: '已通过' },
      { courseCode: 'STA1', courseName: '统计学', credits: 3, status: '需重修' },
      { name: '自由选修（补足）', credits: 15, note: '补足' },
    ],
  };
  const model = GradeViews.buildViewModel({ attempts: [...sampleAttempts(), ...reusedIdentityAttempts()], program });
  assert.equal(model.hasProgram, true);
  assert.equal(model.programInfo.planCourses.length, 7, '跳过「补足」行；同课号异名与学校状态条目各自保留');
  const byName = name => model.programInfo.planCourses.find(c => c.name === name);
  const reqModel = GradeViews.buildViewModel({ attempts: sampleAttempts(), program });
  assert.equal(byName('复用号甲课').status, '已通过');
  assert.match(byName('复用号甲课').historySummary, /首次通过 2024-2025-1.*共修读 2 次/);
  assert.equal(byName('复用号乙课').status, '待重修', '复用同一课号 1001 的乙课不借用甲课的通过状态');
  assert.equal(byName('复用号乙课').historySummary, '修读 1 次均未通过');
  assert.equal(byName('未修课').status, '待修');
  assert.equal(byName('未修课').historySummary, '暂无修读记录');
  assert.equal(byName('统计学（方案旧名）').status, '待重修', '双方都有 courseKey 时按 courseKey 对应，即使方案课名略有差异');
  assert.equal(byName('统计学（方案旧名）').attemptCount, 2);

  // 学校学业记录 status 优先：已通过/已选无成绩明细时不误写待修，需重修优先于成绩派生文案
  assert.equal(byName('学校已选选修课').status, '已选');
  assert.equal(byName('学校已选选修课').schoolStatus, true);
  assert.match(byName('学校已选选修课').historySummary, /学校学业记录已选/);
  assert.equal(byName('学校已通过课').status, '已通过', '无成绩明细但学校学业记录已通过时不写待修');
  assert.match(byName('学校已通过课').historySummary, /学校学业记录已通过/);
  assert.equal(byName('统计学').status, '需重修', '学校需重修状态保留原文');
  assert.equal(byName('统计学').historySummary, '修读 2 次均未通过');

  assert.deepEqual(reqModel.programInfo.categoryModules.map(n => n.id), ['r-major', 'r-gen', 'r-gen-cat']);
  assert.deepEqual(reqModel.programInfo.groupModules.map(n => n.id), ['r-grp', 'r-gen-grp']);
  const grp = reqModel.programInfo.groupModules.find(n => n.id === 'r-grp');
  assert.equal(grp.earned, 5, '通识教育必修课 group 匹配 ENG1(3)+MIL1(2)=5（按 group 而非 category）');
  assert.equal(grp.remaining, 1);
  const gen = reqModel.programInfo.categoryModules.find(n => n.id === 'r-gen');
  assert.equal(gen.courses, 3);
  assert.equal(gen.earned, 9, '两个子要求都命中的 MAT1 只计一次（MAT1 4 + ENG1 3 + MIL1 2 = 9，而非 13）');

  // sameCourseIdentity 单元规则
  assert.equal(GradeViews.sameCourseIdentity({ courseKey: 'A', courseName: '甲' }, { courseKey: 'A', courseName: '乙' }), true);
  assert.equal(GradeViews.sameCourseIdentity({ courseKey: 'A', courseName: '甲' }, { courseKey: 'B', courseName: '甲' }), false);
  assert.equal(GradeViews.sameCourseIdentity({ courseCode: '1', courseName: '甲' }, { courseCode: '1', courseName: '乙' }), false);

  // requirementMatch：match.group 同时纳入 attempt.group（课程群）与 attempt.knowledgeGroup（知识群）
  const kgItem = { courseCode: 'X1', courseName: '知识群样例课', group: '通识教育选修课', knowledgeGroup: '外语能力群', category: '选修' };
  assert.equal(GradeViews._internal.requirementMatch(kgItem, { match: { group: ['外语能力群'] } }), true, '知识群命中 match.group');
  assert.equal(GradeViews._internal.requirementMatch(kgItem, { match: { group: ['通识教育选修课'] } }), true, '课程群命中 match.group');
  assert.equal(GradeViews._internal.requirementMatch(kgItem, { match: { group: ['财会管理知识群'] } }), false);
  const kgSummary = GradeViews.summarizeProgramRequirements({
    programId: 'KG', requirements: [{ id: 'kg1', name: '外语能力群', match: { group: ['外语能力群'] }, minCredits: 2 }],
  }, [{ ...kgItem, term: '2025-2026-1', credits: 2, score: '80', passed: true }]);
  assert.equal(kgSummary.groupModules[0].earned, 2, 'groupModules 汇总同样支持 knowledgeGroup 匹配');

  // normalizeCourse 固定对象契约
  const fixed = GradeViews.normalizeCourse(sampleAttempts()[0]);
  assert.deepEqual(Object.keys(fixed), [
    'courseKey', 'courseCode', 'courseName', 'credits', 'group', 'knowledgeGroup', 'category', 'term',
    'teachingClassId', 'teacherName', 'teachingPlace', 'score', 'gpa', 'passed', 'retake',
  ]);
  assert.equal(fixed.credits, 3);
  assert.equal(fixed.passed, false);
  assert.ok(model.passedRows[0].course && model.bestRows[0].course, '行模型挂载固定课程对象');
  assert.equal(model.passedRows.find(r => r.courseCode === 'MAT1').course.group, '基础必修课');

  // 未来规划第六表可直接复用的纯函数
  const summary = GradeViews.summarizeProgramRequirements(sampleProgram(), sampleAttempts());
  assert.equal(summary.hasProgram, true);
  assert.equal(summary.totalRequired, 30);
  assert.equal(summary.graduationGap, 18);
  assert.deepEqual(summary.categoryModules, reqModel.programInfo.categoryModules);
  assert.deepEqual(summary.groupModules, reqModel.programInfo.groupModules);
  const noProg = GradeViews.summarizeProgramRequirements(null, sampleAttempts());
  assert.equal(noProg.hasProgram, false);
  assert.equal(noProg.totalRequired, null);
  assert.equal(noProg.categoryModules.length, 0);
  const summaryWithCourses = GradeViews.summarizeProgramRequirements(program, sampleAttempts());
  assert.equal(summaryWithCourses.planCourses.length, 7, 'summarizeProgramRequirements 同步输出方案课程状态供第六表使用');
});

async function startStaticServer() {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'");
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/grade-views.css"><script src="/lib/course-rules.js"></script><script src="/lib/grade-views.js"></script></head><body><main id="stage"><div id="host"></div></main></body></html>');
      return;
    }
    const rel = pathname.replace(/^\/+/, '');
    const file = path.resolve(publicDir, rel);
    if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  await listenBrowserSafe(server);
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('GradeViews 五视图浏览器实测：默认历次成绩、推算四格标红、真实课程群二维表、第五表纯历史修读、复用号不混、严格 CSP', { timeout: 90_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，跳过浏览器用例'); return; }
  const { server, base } = await startStaticServer();
  const browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
  t.after(async () => {
    await browser.close().catch(() => {});
    await new Promise(resolve => server.close(resolve));
  });

  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await context.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(base + '/')) return route.continue();
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.setDefaultNavigationTimeout(30000);
  const errors = [];
  page.on('pageerror', err => errors.push('pageerror: ' + err.message));
  page.on('console', msg => {
    const text = msg.text();
    if (msg.type() === 'error' || /Content Security Policy|Refused to apply inline|Refused to execute/i.test(text)) errors.push('console: ' + text);
  });

  await page.goto(base, { waitUntil: 'domcontentloaded' });

  // 1. 默认打开第 2 个「历次成绩」：原 7 列 gradeHistoryTable 契约
  const init = await page.evaluate(({ attempts, program }) => {
    window.__gv = window.GradeViews.render(document.getElementById('host'), { attempts, program });
    const table = document.getElementById('gradeHistoryTable');
    return {
      view: window.__gv.getView(),
      tabs: [...document.querySelectorAll('[data-grade-view-tab]')].map(b => b.textContent),
      activeText: document.querySelector('[data-grade-view-tab][aria-selected="true"]').textContent,
      headers: [...table.querySelectorAll('thead th')].map(th => th.textContent),
      rowCount: table.querySelectorAll('tbody tr').length,
      text: table.innerText,
      thBg: getComputedStyle(table.querySelector('th')).backgroundColor,
    };
  }, { attempts: sampleAttempts(), program: sampleProgram() });
  assert.equal(init.view, 'detail');
  assert.equal(init.activeText, '历次成绩');
  assert.deepEqual(init.tabs, ['已通过学分表', '历次成绩', '学生最好成绩表', '学期 × 课程群已修学分', '培养方案']);
  assert.deepEqual(init.headers, ['学期', '课程号', '课程', '类别', '学分', '成绩', '通过情况']);
  assert.equal(init.rowCount, 8);
  assert.match(init.text, /2024-2025-1.*宏观经济学.*40.*未通过/);
  assert.match(init.text, /2024-2025-2.*宏观经济学.*81.*通过/);
  assert.equal(init.thBg, 'rgb(255, 255, 255)');

  // 2. 已通过学分表：4 行去重、分学期与课程群汇总表
  await page.click('[data-grade-view-tab="passed"]');
  assert.equal(await page.locator('#gradePassedTable tbody tr').count(), 4);
  assert.match(await page.locator('#gradePassedTable thead').innerText(), /课程类别.*课程群/);
  assert.equal(await page.locator('#gradeTermSummaryTable, #gradeGroupSummaryTable, #gradeCategorySummaryTable, .gv-summary-grid').count(), 0, '已通过学分三张分组汇总表已移除，汇总统一到二维表');
  assert.equal(await page.locator('#gradePassedTable').getAttribute('data-shown-rows'), '4');

  // 3. 学生最好成绩表：明确标注「按历次成绩推算」，四格标红
  await page.click('[data-grade-view-tab="best"]');
  assert.match(await page.locator('.gv-source-banner').innerText(), /按历次成绩推算/);
  assert.match(await page.locator('.gv-source-banner').getAttribute('data-source'), /inferred-from-attempts/);
  const redInfo = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('#gradeBestTable .gv-fail-cell')];
    return { count: cells.length, bg: getComputedStyle(cells[0]).backgroundColor, color: getComputedStyle(cells[0]).color };
  });
  assert.deepEqual(redInfo, { count: 4, bg: 'rgb(255, 199, 206)', color: 'rgb(156, 0, 6)' });
  assert.equal(await page.locator('#gradeBestTable tr[data-course-status="已通过"] .gv-fail-cell').count(), 0);

  // 4. 二维已修学分：真实课程群表头、纯展示无切换下拉、行列合计一致
  await page.click('[data-grade-view-tab="matrix"]');
  assert.equal(await page.locator('#gradeMatrixDimSelect, #gradeMatrixBasisSelect, select').count(), 0, '二维已修学分视图无任何切换下拉');
  assert.equal(await page.locator('#gradeMatrixTable').getAttribute('data-dim'), 'group');
  assert.equal(await page.locator('#gradeMatrixTable').getAttribute('data-basis'), 'earned');
  assert.equal(await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent(), '12');
  assert.deepEqual(await page.locator('#gradeMatrixTable thead th').allTextContents(), ['学期 ＼ 课程群', '通识教育必修课', '基础必修课', '专业选修课', '合计']);
  assert.deepEqual(await page.locator('#gradeMatrixTable tfoot tr').evaluateAll(trs => trs.map(tr => [...tr.querySelectorAll('th,td')].map(c => c.textContent))), [
    ['已修学分', '5', '4', '3', '12'],
    ['已选学分', '5', '7', '3', '15'],
    ['要求学分', '6', '—', '—', '6'],
  ], '二维表合计下三行从上到下为已修、已选、要求：已修与总学分闭合、已选含未过、要求未知显示 — 且合计不猜');
  const firstColWidth = await page.locator('#gradeMatrixTable thead th').first().evaluate(th => th.getBoundingClientRect().width);
  assert.ok(firstColWidth > 60 && firstColWidth <= 130, '二维表首列缩短为紧凑固定宽度（不再 30% 宽），实测 ' + firstColWidth);
  const labelFit = await page.evaluate(() => {
    const ths = [
      document.querySelector('#gradeMatrixTable thead th:first-child'),
      document.querySelector('#gradeMatrixTable tbody th.gv-row-head'),
      ...document.querySelectorAll('#gradeMatrixTable tfoot th'),
    ].filter(Boolean);
    return ths.map(th => ({ text: th.textContent, oneLine: th.getClientRects().length === 1 && th.scrollWidth <= th.clientWidth + 1, lineHeight: getComputedStyle(th).lineHeight }));
  });
  for (const item of labelFit) assert.ok(item.oneLine, '首列学期与学分标签完整单行显示不截断: ' + JSON.stringify(item));
  assert.equal(await page.locator('#gradeMatrixTable .gv-filter-btn').count(), 0, '二维表不加列筛选按钮');
  assert.match(await page.locator('[data-term-credit-estimate]').innerText(), /2024-2025-1 估算上限/);

  // 无已通过记录但有要求的课程群也进入二维表列并显示要求学分
  await page.evaluate(() => {
    const program = JSON.parse(JSON.stringify(window.__gv.getModel().program));
    program.requirements.push({ id: 'r-major2', name: '专业必修课', dimension: 'group', minCredits: 12, match: { group: ['专业必修课'] } });
    window.__gv.setData({ program });
  });
  const major2Col = await page.evaluate(() => [...document.querySelectorAll('#gradeMatrixTable thead th')].findIndex(th => th.textContent === '专业必修课'));
  assert.ok(major2Col > 0, '二维表含无历史修读记录的专业必修课列');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="required"] td').nth(major2Col - 1).textContent(), '12', '无历史群的要求学分在该列正确显示');
  await page.evaluate(({ attempts, program }) => {
    window.__gv.setData({ attempts, program });
  }, { attempts: sampleAttempts(), program: sampleProgram() });
  // 仅有学业群汇总、无成绩明细时，二维表已选/已修/要求采用学校汇总而非 0
  await page.evaluate(() => {
    window.__gv.setData({
      attempts: [],
      program: null,
      progress: { nodes: [{ id: 'e', parentId: '-1', name: '基础选修课', requiredCredits: 8, earnedCredits: 4, currentCredits: 2, courses: null }] },
      creditSummary: null,
      selectedCourses: [],
    });
  });
  const sumHeads = await page.locator('#gradeMatrixTable thead th').allTextContents();
  const sumCol = sumHeads.indexOf('基础选修课') - 1;
  assert.ok(sumCol >= 0, '仅有学校汇总的课程群也进入二维表列');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="required"] td').nth(sumCol).textContent(), '8');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="selected"] td').nth(sumCol).textContent(), '6');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="passed"] td').nth(sumCol).textContent(), '4', '无成绩明细时已修显示学校汇总 4 而非 0');
  assert.equal(await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent(), '4');
  await page.evaluate(({ attempts, program }) => {
    window.__gv.setData({ attempts, program, progress: null, creditSummary: null, selectedCourses: [] });
  }, { attempts: sampleAttempts(), program: sampleProgram() });
  assert.equal(await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent(), '12', '恢复成绩明细后总计还原');

  // #2203 回归①：无成绩，学校节点有已通过明细 2.5 + 另一群仅汇总已修 1.5 → 二维已修 2.5 + 1.5 = 4
  await page.evaluate(() => {
    window.__gv.setData({
      attempts: [],
      program: null,
      progress: { nodes: [
        { id: 'b1', parentId: '-1', name: '基础选修课', requiredCredits: 8, courses: [{ courseCode: 'BX1', courseName: '学校明细已修课', credits: 2.5, status: '已通过' }] },
        { id: 'z1', parentId: '-1', name: '专业选修课', requiredCredits: 6, earnedCredits: 1.5, currentCredits: 0, courses: [] },
      ] },
      creditSummary: null,
      selectedCourses: [],
    });
  });
  const mixHeads = await page.locator('#gradeMatrixTable thead th').allTextContents();
  const mixA = mixHeads.indexOf('基础选修课') - 1, mixB = mixHeads.indexOf('专业选修课') - 1;
  assert.ok(mixA >= 0 && mixB >= 0);
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="passed"] td').nth(mixA).textContent(), '2.5');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="passed"] td').nth(mixB).textContent(), '1.5');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="selected"] td').nth(mixA).textContent(), '2.5');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="selected"] td').nth(mixB).textContent(), '1.5');
  assert.equal(await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent(), '4');

  // #2203 回归②：缺类别通过课（3.5）与未过课（1.5）归入「未标注课程群」列，已修 3.5、已选 5（含未过）
  await page.evaluate(() => {
    window.__gv.setData({
      attempts: [
        { term: '2024-2025-1', courseCode: 'NL1', courseName: '缺群通过课', credits: 3.5, score: '88', passed: true },
        { term: '2024-2025-1', courseCode: 'NL2', courseName: '缺群未过课', credits: 1.5, score: '40', passed: false },
      ],
      program: null,
      progress: null,
      creditSummary: null,
      selectedCourses: [],
    });
  });
  const unlHeads = await page.locator('#gradeMatrixTable thead th').allTextContents();
  const unlIdx = unlHeads.indexOf('未标注课程群') - 1;
  assert.ok(unlIdx >= 0, '缺类别通过课进入未标注课程群列');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="selected"] td').nth(unlIdx).textContent(), '5', '未标注列已选含未过课');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="passed"] td').nth(unlIdx).textContent(), '3.5');
  assert.equal(await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent(), '3.5');

  // #2204/#2205 回归：无群节点、仅成绩有方案外未过课的课程群也列出该列并计入已选合计
  await page.evaluate(() => {
    window.__gv.setData({
      attempts: [
        { term: '2024-2025-1', courseCode: 'P1', courseName: '已修甲课', credits: 4, score: '90', passed: true, group: '基础必修课' },
        { term: '2024-2025-2', courseCode: 'F1', courseName: '通识未过课', credits: 3.5, score: '50', passed: false, group: '通识教育选修课' },
      ],
      program: null,
      progress: null,
      creditSummary: null,
      selectedCourses: [],
    });
  });
  const failOnlyHeads = await page.locator('#gradeMatrixTable thead th').allTextContents();
  const failOnlyIdx = failOnlyHeads.indexOf('通识教育选修课') - 1;
  assert.ok(failOnlyIdx >= 0, '仅未过成绩的课程群也进入二维表列');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="selected"] td').nth(failOnlyIdx).textContent(), '3.5');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="passed"] td').nth(failOnlyIdx).textContent(), '0');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="selected"] td').last().textContent(), '7.5', '已选合计含未过群 4+3.5=7.5');
  assert.equal(await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent(), '4', '已修总计仍为已通过 4');
  await page.evaluate(({ attempts, program }) => {
    window.__gv.setData({ attempts, program, progress: null, creditSummary: null, selectedCourses: [] });
  }, { attempts: sampleAttempts(), program: sampleProgram() });
  assert.equal(await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent(), '12', '各组回归后恢复默认模型');
  await page.click('[data-grade-view-tab="passed"]');

  // 2b. Excel 式表头筛选：单选去勾、搜索+全选组合、多列叠加、重开状态保留、Esc、清除全部、跨表隔离、窄屏弹层不越界
  await page.click('[data-grade-view-tab="detail"]');
  await page.click('#gradeHistoryTable .gv-filter-btn[data-filter-col="6"]');
  assert.equal(await page.locator('.gv-filter-pop').count(), 1);
  assert.equal(await page.locator('#gradeHistoryTable .gv-filter-btn[data-filter-col="6"]').getAttribute('aria-expanded'), 'true', '弹层打开时表头按钮 aria-expanded=true');
  await page.locator('.gv-filter-opt', { hasText: '未通过' }).locator('input[type="checkbox"]').uncheck();
  await page.click('.gv-filter-pop [data-filter-act="ok"]');
  assert.equal(await page.locator('.gv-filter-pop').count(), 0, '确定后筛选弹层从 DOM 移除');
  assert.equal(await page.locator('#gradeHistoryTable .gv-filter-btn[data-filter-col="6"]').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#gradeHistoryTable tbody tr').count(), 5, '取消勾选未通过后剩 5 行通过记录');
  assert.doesNotMatch(await page.innerText('#gradeHistoryTable'), /未通过/);
  assert.equal(await page.locator('#gradeHistoryTable').getAttribute('data-total-rows'), '8');
  assert.equal(await page.locator('#gradeHistoryTable').getAttribute('data-shown-rows'), '5');
  assert.match(await page.locator('[data-filter-summary]').innerText(), /已筛选：显示 5 \/ 共 8 行/);

  await page.click('#gradeHistoryTable .gv-filter-btn[data-filter-col="0"]');
  await page.click('.gv-filter-pop [data-filter-act="none"]');
  await page.fill('.gv-filter-search', '2024-2025-1');
  await page.click('.gv-filter-pop [data-filter-act="all"]');
  assert.match(await page.locator('.gv-filter-selected-count').innerText(), /已选 1 \/ 3/);
  await page.click('.gv-filter-pop [data-filter-act="ok"]');
  assert.equal(await page.locator('#gradeHistoryTable tbody tr').count(), 2, '学期+通过情况两列叠加筛选命中 2 行');
  assert.match(await page.locator('[data-filter-summary]').innerText(), /显示 2 \/ 共 8 行/);
  assert.equal(await page.locator('.gv-filter-btn.is-active').count(), 2);

  await page.click('#gradeHistoryTable .gv-filter-btn[data-filter-col="6"]');
  assert.equal(await page.locator('.gv-filter-opt', { hasText: '未通过' }).locator('input').isChecked(), false, '重开弹层保留上次未勾选状态');
  assert.equal(await page.locator('.gv-filter-opt', { hasText: '通过' }).first().locator('input').isChecked(), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.gv-filter-pop').count(), 0, 'Esc 关闭筛选弹层');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-filter-col')), '6', 'Esc 后焦点回到列头筛选按钮');
  assert.equal(await page.locator('#gradeHistoryTable tbody tr').count(), 2, 'Esc 不改变已生效筛选');

  await page.click('[data-clear-filters]');
  assert.equal(await page.locator('#gradeHistoryTable tbody tr').count(), 8);
  assert.equal(await page.locator('.gv-clear-filters').isHidden(), true);

  await page.click('[data-grade-view-tab="passed"]');
  await page.click('#gradePassedTable .gv-filter-btn[data-filter-col="5"]');
  await page.click('.gv-filter-pop [data-filter-act="none"]');
  await page.fill('.gv-filter-search', '基础必修课');
  await page.click('.gv-filter-pop [data-filter-act="all"]');
  await page.click('.gv-filter-pop [data-filter-act="ok"]');
  assert.equal(await page.locator('#gradePassedTable').getAttribute('data-shown-rows'), '1');
  await page.click('[data-grade-view-tab="detail"]');
  assert.equal(await page.locator('#gradeHistoryTable').getAttribute('data-shown-rows'), '8', '其他表的筛选互不影响');
  await page.click('[data-grade-view-tab="passed"]');
  assert.equal(await page.locator('#gradePassedTable').getAttribute('data-shown-rows'), '1', '切回已通过表筛选条件保留');
  await page.click('[data-clear-filters]');
  assert.equal(await page.locator('#gradePassedTable').getAttribute('data-shown-rows'), '4');

  await page.setViewportSize({ width: 380, height: 680 });
  await page.click('#gradePassedTable .gv-filter-btn[data-filter-col="8"]');
  const popRect = await page.evaluate(() => {
    const r = document.querySelector('.gv-filter-pop').getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, vh: innerHeight };
  });
  assert.ok(popRect.left >= 0 && popRect.right <= popRect.vw + 1 && popRect.top >= 0 && popRect.bottom <= popRect.vh + 1, '380px 窄屏下筛选弹层完整落在视口内: ' + JSON.stringify(popRect));
  await page.mouse.click(4, 4);
  assert.equal(await page.locator('.gv-filter-pop').count(), 0, '点击弹层外部关闭弹层');
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.click('[data-grade-view-tab="matrix"]');
  assert.equal(await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent(), '12');
  const matrixHeadText = await page.locator('#gradeMatrixTable thead').innerText();
  assert.match(matrixHeadText, /学期 ＼ 课程群/);
  assert.match(matrixHeadText, /基础必修课/);
  assert.match(matrixHeadText, /通识教育必修课/);
  assert.doesNotMatch(matrixHeadText, /财会管理知识群|知识群/);
  assert.equal(await page.locator('#gradeMatrixTable tbody tr[data-matrix-term="2025-2026-1"]').count(), 0);
  assert.equal(await page.locator('#gradeViewPanel table').count(), 1);

  // 5. 第五表「培养方案」：纯历史修读对照，不再渲染逐课程群学分缺口表
  await page.evaluate(program => {
    program.courses = [
      { courseCode: 'ECO1', courseName: '宏观经济学', credits: 3, term: '2024-2025-1', group: '专业选修课' },
      { courseCode: 'STA1', courseName: '统计学', credits: 3, term: '2024-2025-1', group: '基础必修课' },
      { courseCode: 'LIN1', courseName: '线性代数', credits: 3, term: '2025-2026-1', group: '基础必修课' },
    ];
    window.__gv.setData({ program });
  }, sampleProgram());
  await page.click('[data-grade-view-tab="program"]');
  assert.equal(await page.locator('#gradeProgramCategoryTable, #gradeProgramGroupTable').count(), 0, '逐课程群学分要求表已移出学业历史第五表');
  assert.equal(await page.locator('#gradeViewPanel .gv-missing').count(), 0);
  assert.match(await page.locator('[data-history-scope="program-courses"]').innerText(), /历史结果[\s\S]*未来规划/);
  assert.equal(await page.locator('#gradeProgramCourseTable tbody tr[data-plan-status]').count(), 3);
  const planRows = await page.locator('#gradeProgramCourseTable tbody tr').evaluateAll(rows =>
    rows.map(r => ({ status: r.getAttribute('data-plan-status'), text: r.innerText })));
  assert.deepEqual(planRows.map(r => r.status), ['已通过', '待重修', '待修']);
  assert.match(planRows[0].text, /宏观经济学[\s\S]*已通过[\s\S]*首次通过 2024-2025-2/);
  assert.match(planRows[1].text, /统计学[\s\S]*待重修[\s\S]*修读 2 次均未通过/);
  assert.match(planRows[2].text, /线性代数[\s\S]*待修[\s\S]*暂无修读记录/);
  assert.doesNotMatch(await page.locator('#gradeViewPanel').innerText(), /要求学分[\s\S]*缺口学分/);

  // 6. 无方案明确缺项
  await page.evaluate(() => window.__gv.setData({ program: null }));
  assert.equal(await page.locator('.gv-missing[data-missing-program="true"]').count(), 1);
  assert.match(await page.locator('#gradeProgramSummaryTable').innerText(), /缺项（未关联培养方案）/);
  assert.equal(await page.locator('#gradeProgramCourseTable').count(), 0);
  assert.doesNotMatch(await page.locator('.gv-panel').innerText(), /0 门/);
  await page.click('[data-grade-view-tab="matrix"]');
  assert.equal(await page.locator('#gradeViewPanel table').count(), 1);
  assert.equal(await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent(), '12');

  // 7. 浏览器端复用课号实测：同码甲课已过/乙课未过在最好成绩表分两行、二维表只计甲课、第五表状态不串
  await page.evaluate(() => {
    const attempts = [
      { courseKey: 'U1', term: '2024-2025-1', courseCode: '1001', courseName: '复用号甲课', credits: 2, score: '88', passed: true, group: '基础选修课' },
      { courseKey: 'U2', term: '2024-2025-1', courseCode: '1001', courseName: '复用号乙课', credits: 3, score: '45', passed: false, group: '专业选修课' },
    ];
    const program = {
      programId: 'P-REUSE', totalCredits: 5,
      requirements: [{ id: 'g1', name: '基础选修课', match: { group: ['基础选修课'] }, minCredits: 2 }],
      courses: [
        { courseCode: '1001', courseName: '复用号甲课', credits: 2, group: '基础选修课' },
        { courseCode: '1001', courseName: '复用号乙课', credits: 3, group: '专业选修课' },
      ],
    };
    window.__gv.setData({ attempts, program });
  });
  await page.click('[data-grade-view-tab="best"]');
  assert.equal(await page.locator('#gradeBestTable tbody tr').count(), 2);
  assert.equal(await page.locator('#gradeBestTable .gv-fail-cell').count(), 4, '只有乙课标红四格，不连累同码甲课');
  await page.click('[data-grade-view-tab="matrix"]');
  assert.equal(await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent(), '2');
  assert.match(await page.locator('#gradeMatrixTable thead').innerText(), /基础选修课/);
  const reuseHeads = await page.locator('#gradeMatrixTable thead th').allTextContents();
  const reuseFailIdx = reuseHeads.indexOf('专业选修课') - 1;
  assert.ok(reuseFailIdx > 0, '乙课未过所属专业选修课作为仅未过群列出，但不混入甲课已修');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="selected"] td').nth(reuseFailIdx).textContent(), '3');
  assert.equal(await page.locator('#gradeMatrixTable tfoot tr[data-matrix-summary="passed"] td').nth(reuseFailIdx).textContent(), '0');
  await page.click('[data-grade-view-tab="program"]');
  assert.deepEqual(await page.locator('#gradeProgramCourseTable tbody tr').evaluateAll(rows => rows.map(r => r.getAttribute('data-plan-status'))), ['已通过', '待重修']);

  // 8. 键盘切换、重复 render 清理、多视口无页面横向溢出（含历史长文本与宽二维表）
  await page.click('[data-grade-view-tab="matrix"]');
  await page.locator('[data-grade-view-tab="matrix"]').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => window.__gv.getView()), 'program', 'matrix 右侧相邻为培养方案');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => window.__gv.getView()), 'passed', '末页培养方案按 ArrowRight 循环到首项已通过学分表');

  await page.evaluate(({ attempts, program }) => {
    window.GradeViews.render(document.getElementById('host'), { attempts, program });
    window.GradeViews.render(document.getElementById('host'), { attempts, program });
  }, { attempts: sampleAttempts(), program: sampleProgram() });
  assert.equal(await page.locator('#host > .grade-views').count(), 1);
  assert.equal(await page.locator('#gradeHistoryTable').count(), 1);

  // 8b. 学校 status（已选/需重修）在第五表页内正确显示且不误写待修
  await page.evaluate(() => {
    window.__gv = window.GradeViews.render(document.getElementById('host'), {
      attempts: [],
      program: {
        programId: 'P-SCHOOL', totalCredits: 9,
        requirements: [{ id: 'g1', name: '基础必修课', match: { group: ['基础必修课'] }, minCredits: 4 }],
        courses: [
          { courseKey: 'S1', courseCode: 'S1', courseName: '学校已选未出成绩课', credits: 3, status: '已选' },
          { courseKey: 'S2', courseCode: 'S2', courseName: '学校需重修课', credits: 3, status: '需重修' },
          { courseKey: 'S3', courseCode: 'S3', courseName: '学校已通过无明细课', credits: 3, status: '已通过' },
        ],
      },
    });
  });
  await page.click('[data-grade-view-tab="program"]');
  assert.deepEqual(await page.locator('#gradeProgramCourseTable tbody tr').evaluateAll(rows => rows.map(r => r.getAttribute('data-plan-status'))), ['已选', '需重修', '已通过']);
  assert.match(await page.locator('#gradeProgramCourseTable').innerText(), /学校学业记录已选[\s\S]*学校学业记录需重修[\s\S]*学校学业记录已通过/);

  for (const [w, h] of [[380, 680], [480, 760], [980, 680], [1280, 860], [1920, 1080]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const key of ['passed', 'detail', 'best', 'matrix', 'program']) {
      await page.click(`[data-grade-view-tab="${key}"]`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `${w}x${h} ${key} 视图无页面级横向溢出（实测 ${overflow}）`);
    }
  }

  // 9. 内存与 DOM 回收核验：多轮重复 render、切五表、setData 后旧根节点可被 GC，destroy 后容器清空
  const cdp = await context.newCDPSession(page);
  await page.evaluate(() => {
    const host = document.getElementById('host');
    const attempts = [
      { courseKey: 'G1', term: '2025-2026-1', courseCode: 'G1', courseName: '虚构回收课', credits: 2, score: '80', passed: true, group: '基础必修课' },
      { courseKey: 'G1', term: '2025-2026-2', courseCode: 'G1', courseName: '虚构回收课', credits: 2, score: '90', passed: true, group: '基础必修课' },
      { courseKey: 'G2', term: '2025-2026-1', courseCode: 'G1', courseName: '虚构未过课', credits: 3, score: '40', passed: false, group: '专业选修课' },
    ];
    const program = { programId: 'GC-P', totalCredits: 10, requirements: [{ id: 'r1', name: '基础必修课', match: { group: ['基础必修课'] }, minCredits: 4 }], courses: [{ courseCode: 'G1', courseName: '虚构回收课', credits: 2 }] };
    window.__gcWeak = [];
    window.__gcRun = count => {
      let api = null;
      for (let i = 0; i < count; i++) {
        api = window.GradeViews.render(host, { attempts, program });
        for (const key of ['passed', 'detail', 'best', 'matrix', 'program']) api.showView(key);
        api.setData({ attempts });
        window.__gcWeak.push(new WeakRef(host.firstElementChild));
        api.destroy();
      }
      api = window.GradeViews.render(host, { attempts, program });
      return document.querySelectorAll('*').length;
    };
  });
  await page.evaluate(() => window.__gcRun(40));
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
  const domAfterWarm = await page.evaluate(() => document.querySelectorAll('*').length);
  await page.evaluate(() => window.__gcRun(400));
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
  const gcResult = await page.evaluate(() => ({
    domAfter: document.querySelectorAll('*').length,
    gvRoots: document.querySelectorAll('#host > .grade-views').length,
    aliveOldRoots: window.__gcWeak.filter(ref => ref.deref() !== undefined).length,
    totalRefs: window.__gcWeak.length,
  }));
  assert.equal(gcResult.gvRoots, 1);
  assert.equal(gcResult.domAfter, domAfterWarm, '预热后 400 轮 render+切五表+setData+destroy DOM 节点数零增长');
  assert.equal(gcResult.aliveOldRoots, 0, '440 轮被替换的旧 .grade-views 根节点全部可被 GC 回收（0 存活）');

  const afterDestroy = await page.evaluate(() => {
    const host = document.getElementById('host');
    const api = window.GradeViews.render(host, { attempts: [{ term: '2025-2026-1', courseCode: 'A1', courseName: '回收前筛选课', credits: 2, passed: true }], program: null });
    document.querySelector('#gradeHistoryTable .gv-filter-btn')?.click();
    const popBefore = document.querySelectorAll('.gv-filter-pop').length;
    api.destroy();
    window.__gcWeak = null;
    window.__gcRun = null;
    return { popBefore, popAfter: document.querySelectorAll('.gv-filter-pop').length, children: host.childElementCount, roots: document.querySelectorAll('.grade-views').length };
  });
  assert.deepEqual(afterDestroy, { popBefore: 1, popAfter: 0, children: 0, roots: 0 }, 'destroy 同时移除筛选弹层、清空容器且无残留根');
  await cdp.detach();

  assert.deepEqual(errors, [], '零 pageerror、零控制台错误、零 CSP 违规');
});


function foldGroupFixture() {
  const year = 2024;
  const t1 = year + '-2025-1', t2 = year + '-2025-2';
  const progress = {
    requiredCredits: 124,
    nodes: [
      { id: 'n1', parentId: '-1', name: '基础教育必修课', requiredCredits: 45, earnedCredits: 5, currentCredits: 2, courses: [
        { courseNumber: 'B1', courseName: '基础甲', credits: 3, status: '已通过' },
        { courseNumber: 'B2', courseName: '基础乙', credits: 2, status: '已通过' },
        { courseNumber: 'B3', courseName: '基础丙', credits: 2, status: '未通过' },
      ] },
      { id: 'n2', parentId: '-1', name: '基础教育选修课', requiredCredits: 12, earnedCredits: 2, currentCredits: 0 },
      { id: 'n3', parentId: '-1', name: '专业教育必修课', requiredCredits: 26 },
      { id: 'n4', parentId: '-1', name: '专业教育选修课', requiredCredits: 18, courses: [
        { courseNumber: 'Z1', courseName: '专选甲', credits: 2.5, status: '已通过' },
      ] },
      { id: 'n5', parentId: '-1', name: '通识教育必修课', requiredCredits: 40 },
      { id: 'n6', parentId: '-1', name: '通识教育选修课', requiredCredits: 9 },
    ],
  };
  const attempts = [
    { courseCode: 'B1', courseName: '基础甲', credits: 3, term: t1, score: '85', passed: true, group: '基础必修课' },
    { courseCode: 'B2', courseName: '基础乙', credits: 2, term: t1, score: '80', passed: true, group: '' },
    { courseCode: 'B4', courseName: '基础丁', credits: 1.5, term: t2, score: '90', passed: true, group: '基础教育必修课' },
    { courseCode: 'B3', courseName: '基础丙', credits: 2, term: t1, score: '45', passed: false, group: '基础教育必修课' },
    { courseCode: 'Z1', courseName: '专选甲', credits: 2.5, term: '2025-2026-1', score: '78', passed: true, group: '专业选修课' },
    { courseCode: 'G1', courseName: '通识甲', credits: 2, term: t1, score: '88', passed: true, group: '通识教育必修课' },
  ];
  return { progress, attempts };
}

test('课程群长短名重复列合并（模型层）：按历次成绩短名归一，通识不折叠，学分闭合', () => {
  const { progress, attempts } = foldGroupFixture();
  const linked = CourseRules.linkAcademicCourses({ progress, attempts });
  const model = GradeViews.buildViewModel({ ...linked, progress, creditSummary: linked.creditSummary, selectedCourses: [] });
  const cols = model.matrix.columns;
  for (const longName of ['基础教育必修课', '基础教育选修课', '专业教育必修课', '专业教育选修课']) {
    assert.equal(cols.includes(longName), false, '列头不再出现长名 ' + longName);
  }
  for (const shortName of ['基础必修课', '基础选修课', '专业必修课', '专业选修课', '通识教育必修课', '通识教育选修课']) {
    assert.equal(cols.filter(c => c === shortName).length, 1, '短名群恰一列: ' + shortName);
  }
  assert.equal(cols.includes('通识必修课'), false, '通识按历次成绩保持全称不折叠');
  const bCol = cols.indexOf('基础必修课');
  assert.ok(bCol >= 0);
  assert.equal(model.matrix.columnTotals[bCol], 6.5, '基础必修课已修 3+2+1.5=6.5 合并到一列');
  const bSummary = model.matrixSummary.rows.find(r => r.group === '基础必修课');
  assert.equal(bSummary.requiredCredits, 45, '要求 45 挂在短名列');
  assert.equal(bSummary.selectedCredits, 8.5, '已选含未过课 6.5+2=8.5');
});

test('课程群长短名合并（浏览器全链路 linkAcademicCourses → GradeViews DOM，严格 CSP）', { timeout: 60_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，跳过浏览器用例'); return; }
  const { server, base } = await startStaticServer();
  const browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
  t.after(async () => {
    await browser.close().catch(() => {});
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on('pageerror', err => errors.push('pageerror: ' + err.message));
  page.on('console', msg => {
    if (msg.type() === 'error' || /Content Security Policy|Refused to/i.test(msg.text())) errors.push('console: ' + msg.text());
  });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.evaluate(fixture => {
    const linked = window.CourseRules.linkAcademicCourses({ progress: fixture.progress, attempts: fixture.attempts });
    window.__gv = window.GradeViews.render(document.getElementById('host'), {
      ...linked, progress: fixture.progress, creditSummary: linked.creditSummary, selectedCourses: [],
    });
  }, foldGroupFixture());
  await page.click('[data-grade-view-tab="matrix"]');

  const headers = await page.locator('#gradeMatrixTable thead th').allTextContents();
  assert.equal(headers.filter(h => h === '基础必修课').length, 1);
  for (const longName of ['基础教育必修课', '基础教育选修课', '专业教育必修课', '专业教育选修课']) {
    assert.equal(headers.includes(longName), false, 'DOM 表头无重复长名列: ' + longName);
  }
  assert.ok(headers.includes('通识教育必修课'));
  assert.ok(!headers.includes('通识必修课'));

  const footRows = await page.locator('#gradeMatrixTable tfoot tr').evaluateAll(trs =>
    trs.map(tr => [...tr.querySelectorAll('th,td')].map(c => c.textContent)));
  assert.deepEqual(footRows.map(r => r[0]), ['已修学分', '已选学分', '要求学分']);
  const bIdx = headers.indexOf('基础必修课');
  assert.equal(footRows[0][bIdx], '6.5', '已修合并到基础必修课短名列');
  assert.equal(footRows[1][bIdx], '8.5', '已选含未过合并到基础必修课短名列');
  assert.equal(footRows[2][bIdx], '45', '要求取学业节点 45 并落在短名列');
  const longColIdx = headers.indexOf('基础教育必修课');
  assert.equal(longColIdx, -1);

  const numericSum = (row, start, end) => row.slice(start, end).reduce((s, v) => s + (v === '·' || v === '—' || v === '' ? 0 : Number(v)), 0);
  const lastIdx = footRows[0].length - 1;
  assert.ok(Math.abs(numericSum(footRows[0], 1, lastIdx) - Number(footRows[0][lastIdx])) < 1e-9, '已修逐列相加等于总计');
  assert.equal(footRows[0][lastIdx], await page.locator('#gradeMatrixTable [data-matrix-grand-total]').textContent());
  assert.deepEqual(errors, [], '零 pageerror / CSP 报错: ' + errors.join(' | '));
});

test('二维表行数摘要反映实际学期行数（直接初始化与切换均正确），低视口筛选弹层可滚动到确定按钮', { timeout: 60_000 }, async t => {
  const exe = findEdge();
  if (!exe) { t.skip('未找到本机 Edge/Chrome，跳过浏览器用例'); return; }
  const { server, base } = await startStaticServer();
  t.after(async () => {
    if (server.closeAllConnections) server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const browser = await chromium.launch({ executablePath: exe, headless: true, chromiumSandbox: true, args: ['--no-proxy-server'] });
  t.after(async () => {
    await browser.close().catch(() => {});
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await page.goto(base, { waitUntil: 'domcontentloaded' });

  const counts = await page.evaluate(() => {
    const attempts = [
      { courseKey: 'A', term: '2024-2025-1', courseName: '甲课', credits: 2, passed: true, group: '基础必修课' },
      { courseKey: 'B', term: '2024-2025-1', courseName: '甲课', credits: 2, passed: false, group: '基础必修课' },
      { courseKey: 'C', term: '2025-2026-1', courseName: '乙课', credits: 3, passed: true, group: '基础必修课' },
      { courseKey: 'D', term: '2025-2026-1', courseName: '丙课', credits: 1, passed: false, group: '基础必修课' },
      { courseKey: 'E', term: '2025-2026-1', courseName: '丁课', credits: 2, passed: false, group: '基础必修课' },
    ];
    const gv = window.GradeViews.render(document.getElementById('host'), { attempts, initialView: 'matrix' });
    const directSummary = document.querySelector('[data-filter-summary]').textContent;
    const directRows = document.querySelectorAll('#gradeMatrixTable tbody tr').length;
    document.querySelector('[data-grade-view-tab="detail"]').click();
    const detailSummary = document.querySelector('[data-filter-summary]').textContent;
    const detailRows = document.querySelectorAll('#gradeHistoryTable tbody tr').length;
    document.querySelector('[data-grade-view-tab="matrix"]').click();
    const switchedSummary = document.querySelector('[data-filter-summary]').textContent;
    return { directSummary, directRows, detailSummary, detailRows, switchedSummary };
  });
  assert.equal(counts.directRows, 2);
  assert.equal(counts.directSummary, '共 2 行', '直接以二维表初始化时摘要显示实际学期行数而非 0');
  assert.ok(counts.detailRows > 2, '夹具历次成绩行数与二维表学期数不同');
  assert.equal(counts.detailSummary, '共 ' + counts.detailRows + ' 行');
  assert.equal(counts.switchedSummary, '共 2 行', '切回二维表后摘要不沿用上一视图的行数');

  await page.evaluate(attempts => {
    window.GradeViews.render(document.getElementById('host'), { attempts });
  }, Array.from({ length: 30 }, (_, i) => ({
    courseKey: 'K' + i, term: '2025-2026-1', courseCode: 'C' + i, courseName: '筛选候选课' + String(i).padStart(2, '0'),
    credits: 2, score: '80', passed: true, group: '基础必修课',
  })));
  await page.setViewportSize({ width: 800, height: 320 });
  await page.locator('.gv-filter-btn').first().click();
  await page.waitForSelector('.gv-filter-pop .gv-filter-ok');
  const lowViewport = await page.evaluate(() => {
    const pop = document.querySelector('.gv-filter-pop');
    const r0 = pop.getBoundingClientRect();
    pop.scrollTop = pop.scrollHeight;
    const btn = pop.querySelector('.gv-filter-ok').getBoundingClientRect();
    return { top: r0.top, bottom: r0.bottom, height: r0.height, btnTop: btn.top, btnBottom: btn.bottom, vh: window.innerHeight };
  });
  assert.ok(lowViewport.top >= 0 && lowViewport.bottom <= 320.5 && lowViewport.height <= 305, '320px 视口下弹层完整限制在视口内: ' + JSON.stringify(lowViewport));
  assert.ok(lowViewport.btnTop >= 0 && lowViewport.btnBottom <= 320.5, '弹层内滚动后确定按钮位于视口内可点击: ' + JSON.stringify(lowViewport));
  await page.click('.gv-filter-pop .gv-filter-ok');
  await page.waitForSelector('.gv-filter-pop', { state: 'detached' });

  await page.setViewportSize({ width: 800, height: 680 });
  await page.locator('.gv-filter-btn').first().click();
  await page.waitForSelector('.gv-filter-pop .gv-filter-ok');
  const normalHeight = await page.evaluate(() => document.querySelector('.gv-filter-pop').getBoundingClientRect().height);
  assert.ok(normalHeight > 0 && normalHeight < 400, '680px 视口下弹层保持自然高度不受压缩: ' + normalHeight);
});
