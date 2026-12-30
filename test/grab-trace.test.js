/* 抢课追踪日志（src/grab-trace.js）测试：独立临时目录 + 注入时钟，不碰任何真实运行数据。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const T = require('../src/grab-trace');

const DAY_START = T.TRACE_DAY_START_MS;   // 北京时间 2026-12-29 00:00:00
const DAY_END = T.TRACE_DAY_END_MS;       // 北京时间 2026-12-30 00:00:00
const GRAB_AT = DAY_START + 10 * 60 * 60 * 1000; // 2026-12-29 10:00 北京时间，即本次抢课时间点
const NUL = String.fromCharCode(0);

const dirs = [];
test.afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grab-trace-'));
  dirs.push(dir);
  return dir;
}

// 时间模拟方式：模块导出 __setNowForTests，注入返回毫秒时间戳的函数即可冻结/跳到任意时刻。
function withClock(ms) {
  T.__setNowForTests(() => ms);
}

function reset(ms = GRAB_AT) {
  T.__resetForTests();
  withClock(ms);
}

function logPath(dir) {
  return path.join(dir, T.TRACE_FILE_NAME);
}

function readRaw(dir) {
  const file = logPath(dir);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function readRecords(dir) {
  return readRaw(dir).split('\n').filter(Boolean).map(line => JSON.parse(line));
}

test('实战回执独立保存未知措辞、顺位与迟到尝试，主时间线满后仍能记录', () => {
  reset();
  const dir = tempDir();
  const course = { id: 'backup', fallbackFor: 'primary', fallbackRank: 99, attempts: 3 };
  T.traceGrab(dir, { id: 'primary' }, 'submit');
  const msg = 'Session 失效，请重新登录。\r\n教学班  00123456<br>错误码 12345，' + '请查看详情。'.repeat(120);
  const details = { code: '-1', stage: 'submit', kind: 'temporary', msg, attempt: 2 };
  T.traceGrab(dir, course, 'late', details);
  const [primary, late] = readRecords(dir);
  assert.equal(late.primary, primary.task);
  assert.equal(late.rank, 99);
  assert.equal(late.msg, undefined);
  T.__setMaxBytesForTests(1);
  T.traceGrab(dir, course, 'status', { code: '0', stage: 'status', msg: '人数已满，但选课时间未到' });
  const rows = fs.readFileSync(path.join(dir, T.RECEIPT_FILE_NAME), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows[0], { ...late, msg });
  assert.equal(rows[0].attempts, 2);
  assert.equal(rows[1].msg, '人数已满，但选课时间未到');
  assert.equal(rows[1].attempts, 3);
  assert.equal(readRecords(dir).length, 2);
});

test('回执局部遮盖敏感字段，保留原文、业务编号与换行', () => {
  reset();
  const dir = tempDir();
  const msg = 'Session 失效，学号：00990123，课程号 12345678。\n详情 https://example.test/login?ticket=sample，请重试。';
  T.traceGrab(dir, {}, 'response', { code: '302', msg });
  T.traceGrab(dir, {}, 'late', { code: '2', msg: '00990123，回执编号 12345678', accountId: '00990123' });
  for (const sensitive of ['Authorization: Bearer sample', 'Cookie: sid=sample; other=sample',
    'access_token=sample', '{"sessionId":"sample"}', '密码：sample', '验证码 123456', '邮箱 demo@example.test']) {
    T.traceGrab(dir, {}, 'status', { code: '0', msg: '选课失败，' + sensitive + '，请重新登录' });
  }
  const raw = fs.readFileSync(path.join(dir, T.RECEIPT_FILE_NAME), 'utf8');
  const rows = raw.trim().split('\n').map(JSON.parse);
  assert.equal(rows[0].msg, 'Session 失效，学号：[redacted]，课程号 12345678。\n详情 [redacted]，请重试。');
  assert.equal(rows[1].msg, '[redacted]，回执编号 12345678');
  for (const row of rows.slice(2)) {
    assert.match(row.msg, /^选课失败，.*\[redacted\].*，请重新登录$/);
    assert.doesNotMatch(row.msg, /sample|123456|example\.test/);
  }
  assert.doesNotMatch(readRaw(dir), /选课失败|Session/);
});

test('回执限定实战日和响应事件，拒绝写入凭据、页面内容和本机异常', () => {
  const dir = tempDir();
  const file = path.join(dir, T.RECEIPT_FILE_NAME);
  for (const time of [DAY_START - 1, DAY_END]) {
    reset(time);
    T.traceGrab(dir, {}, 'response', { code: '-1', msg: '人数已满' });
  }
  reset();
  T.traceGrab(dir, {}, 'verify', { code: '1', msg: '不应记录' });
  assert.equal(fs.existsSync(file), false);
  for (const msg of ['Cookie: test', 'Bearer fake', 'access_token=fake', '<html>私有页面</html>', 'https://example.test/private']) {
    T.traceGrab(dir, {}, 'response', { code: '-1', msg });
  }
  T.traceGrab(dir, {}, 'response', { code: 'NETWORK', msg: '本机异常' });
  T.traceGrab(dir, {}, 'status', { code: '-1', msg: '学号00990123，demo@example.test，课程人数已满' });
  const raw = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(raw, /fake|test|私有|本机异常|00990123/);
  assert.match(raw, /课程人数已满/);
});

test('窗口内为抢课写一行 JSONL：毫秒时间、别名、事件、序号齐全', () => {
  reset();
  const dir = tempDir();
  const result = T.traceGrab(dir, { id: 'task-7f3a', attempts: 2 }, 'submit', { kind: 'submit', code: 'HTTP_200', elapsedMs: 312 });
  assert.equal(result.written, true);
  assert.equal(result.file, logPath(dir));
  const records = readRecords(dir);
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.t, GRAB_AT);
  assert.equal(record.seq, 1);
  assert.equal(record.event, 'submit');
  assert.equal(record.attempts, 2);
  assert.equal(record.kind, 'submit');
  assert.equal(record.code, 'HTTP_200');
  assert.equal(record.elapsedMs, 312);
  assert.equal(Object.prototype.hasOwnProperty.call(record, 'waitMs'), false);
});

test('任务ID不可逆脱敏：只出现12位hex别名，原始ID与账号不入文件', () => {
  reset();
  const dir = tempDir();
  T.traceGrab(dir, { id: 'task-7f3a-91c2', attempts: 1, studentCode: '20231234567', name: '示例课程' }, 'queue', {});
  const raw = readRaw(dir);
  assert.match(raw, /"task":"[0-9a-f]{12}"/);
  assert.equal(raw.includes('task-7f3a-91c2'), false);
  assert.equal(raw.includes('20231234567'), false);
  assert.equal(raw.includes('示例课程'), false);
});

test('同一任务ID多次调用别名稳定（可关联），不同任务别名不同', () => {
  reset();
  const dir = tempDir();
  T.traceGrab(dir, { id: 'task-A' }, 'queue');
  T.traceGrab(dir, { id: 'task-A' }, 'dequeue');
  T.traceGrab(dir, { id: 'task-B' }, 'queue');
  const [first, second, third] = readRecords(dir);
  assert.equal(first.task, second.task);
  assert.notEqual(first.task, third.task);
});

test('时间窗口边界：起点前1ms与终点不写，起点与终点前1ms可写', () => {
  const dir = tempDir();
  const cases = [
    { at: DAY_START - 1, written: false, reason: 'outside-window' },
    { at: DAY_START, written: true },
    { at: DAY_END - 1, written: true },
    { at: DAY_END, written: false, reason: 'outside-window' },
  ];
  for (const item of cases) {
    reset(item.at);
    const result = T.traceGrab(dir, { id: 'task-A' }, 'start');
    assert.equal(result.written, item.written, 'at=' + item.at);
    if (item.reason) assert.equal(result.reason, item.reason, 'at=' + item.at);
  }
  assert.equal(readRecords(dir).length, 2);
});

test('窗口外（前一天与前一年）都不写，且不创建文件', () => {
  const dir = tempDir();
  for (const at of [DAY_START - 24 * 60 * 60 * 1000, Date.UTC(2025, 5, 1, 0, 0, 0)]) {
    reset(at);
    const result = T.traceGrab(dir, { id: 'task-A' }, 'start');
    assert.equal(result.written, false);
    assert.equal(result.reason, 'outside-window');
  }
  assert.equal(fs.existsSync(logPath(dir)), false);
});

test('非白名单键一律不落盘：凭据、Cookie、自由文本、原始请求响应', () => {
  reset();
  const dir = tempDir();
  T.traceGrab(dir, { id: 'task-A', attempts: 3 }, 'submit', {
    kind: 'submit',
    password: 'p@ssw0rd',
    token: 'session-token-abc',
    cookie: 'JSESSIONID=deadbeef',
    message: '自由文本不该出现',
    rawRequest: 'POST /elective/volunteer.do',
    response: '{"code":1}',
    courseName: '示例课程名',
    detail: { nested: 'yes' },
  });
  const raw = readRaw(dir);
  for (const secret of ['p@ssw0rd', 'session-token-abc', 'deadbeef', '自由文本不该出现', 'volunteer.do', '示例课程名', 'nested']) {
    assert.equal(raw.includes(secret), false, '不该出现: ' + secret);
  }
  assert.equal(readRecords(dir).length, 1);
});

test('未知或非法 event 不写，返回 event-not-allowed', () => {
  reset();
  const dir = tempDir();
  for (const event of ['', 'unknown-event', 'SUBMIT', 'submit now', null, undefined, 42, { a: 1 }]) {
    const result = T.traceGrab(dir, { id: 'task-A' }, event);
    assert.equal(result.written, false, 'event=' + String(event));
    assert.equal(result.reason, 'event-not-allowed');
  }
  assert.equal(fs.existsSync(logPath(dir)), false);
});

test('kind/code 只接受受限格式：非法值被剔除，合法值保留', () => {
  reset();
  const dir = tempDir();
  T.traceGrab(dir, { id: 'task-A' }, 'verify', {
    kind: 'verify',
    code: 'NO_ROWS',
    elapsedMs: -5,
    waitMs: 1e9,
    complete: 'yes',
    matched: true,
  });
  T.traceGrab(dir, { id: 'task-A' }, 'verify', { kind: 'bad kind with space', code: 'ok_code.2', complete: false });
  const [first, second] = readRecords(dir);
  assert.equal(first.kind, 'verify');
  assert.equal(first.code, 'NO_ROWS');
  assert.equal(first.elapsedMs, undefined);
  assert.equal(first.waitMs, undefined);
  assert.equal(first.complete, undefined);
  assert.equal(first.matched, true);
  assert.equal(second.kind, undefined);
  assert.equal(second.code, undefined);
  assert.equal(second.complete, false);
});

test('事件序号按任务自增，迟到回包保留原尝试次数', () => {
  reset();
  const dir = tempDir();
  T.traceGrab(dir, { id: 'task-A', attempts: 8 }, 'late', { attempt: 7 });
  T.traceGrab(dir, { id: 'task-A' }, 'retry');
  T.traceGrab(dir, { id: 'task-A' }, 'retry');
  T.traceGrab(dir, { id: 'task-B' }, 'queue');
  const records = readRecords(dir);
  assert.deepEqual(records.map(item => item.seq), [1, 2, 3, 1]);
  assert.equal(records[0].attempts, 7);
});

test('attempts 字段：合法非负整数记录，缺失或非法则省略', () => {
  reset();
  const dir = tempDir();
  T.traceGrab(dir, { id: 'task-A', attempts: 0 }, 'submit');
  T.traceGrab(dir, { id: 'task-B' }, 'submit');
  T.traceGrab(dir, { id: 'task-C', attempts: 'x' }, 'submit');
  T.traceGrab(dir, { id: 'task-D', attempts: -2 }, 'submit');
  const records = readRecords(dir);
  assert.equal(records[0].attempts, 0);
  assert.equal('attempts' in records[1], false);
  assert.equal('attempts' in records[2], false);
  assert.equal('attempts' in records[3], false);
});

test('体积上限：达到上限后停写，已有日志内容原样保留', () => {
  reset();
  const dir = tempDir();
  T.__setMaxBytesForTests(200);
  const results = [];
  for (let index = 0; index < 8; index += 1) {
    results.push(T.traceGrab(dir, { id: 'task-A', attempts: index }, 'submit', { kind: 'submit', code: 'HTTP_200', elapsedMs: 1000 + index }));
  }
  const firstStop = results.findIndex(item => !item.written);
  assert.ok(firstStop > 0);
  assert.equal(results[firstStop].reason, 'size-limit');
  assert.equal(results.slice(firstStop).every(item => item.written === false && item.reason === 'size-limit'), true);
  const kept = readRecords(dir).length;
  assert.equal(kept, firstStop);
  assert.ok(fs.statSync(logPath(dir)).size <= 200);
  assert.equal(T.traceGrab(dir, { id: 'task-A' }, 'stop').reason, 'size-limit');
});

test('runtimeDir 缺失时自动创建，异常路径不抛错只返回 io-error', () => {
  reset();
  const dir = path.join(tempDir(), 'nested', 'runtime');
  const created = T.traceGrab(dir, { id: 'task-A' }, 'start');
  assert.equal(created.written, true);
  assert.equal(fs.existsSync(logPath(dir)), true);

  const broken = T.traceGrab(path.join(tempDir(), 'bad' + NUL + 'path'), { id: 'task-A' }, 'start');
  assert.equal(broken.written, false);
  assert.equal(broken.reason, 'io-error');

  assert.equal(T.traceGrab('', { id: 'task-A' }, 'start').reason, 'invalid-runtime-dir');
  assert.equal(T.traceGrab(null, { id: 'task-A' }, 'start').reason, 'invalid-runtime-dir');
});

test('course 为空对象时仍能写出（anon 别名），不因缺字段抛错', () => {
  reset();
  const dir = tempDir();
  assert.equal(T.traceGrab(dir, {}, 'error', { code: 'UNEXPECTED' }).written, true);
  assert.equal(T.traceGrab(dir, null, 'error').written, true);
  const records = readRecords(dir);
  assert.equal(records[0].task, 'anon');
  assert.equal(records[1].task, 'anon');
  assert.deepEqual(records.map(item => item.seq), [1, 2]);
});
