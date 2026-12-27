/* JNU 选课工作台 · 抢课追踪日志（2026-12-29 实战调查专用） */

/**
 * 只在北京时间 2026-12-29 00:00:00 起 24 小时内，把抢课关键事件追加成 JSONL，
 * 用来事后判断「在途重叠、丢包、重发、核验时机」是否合理；调查结束后调用方不再调用即可。
 *
 * 安全与隐私边界（硬性）：
 *   1. 任务只以 sha256(固定盐 + 任务ID) 前 12 位出现。
 *   2. event 必须命中白名单；kind/code 只接受受限格式，其他一律丢弃。
 *   3. 只落白名单字段，绝不写课程名、学号、账号、Cookie、token、原始请求或响应、自由文本。
 *   4. 文件系统异常只改变返回值。
 *
 * 测试中模拟时间：调用 __setNowForTests(() => 某个毫秒时间戳) 注入时钟，
 * 结束后 __resetForTests() 还原；窗口常量 TRACE_DAY_START_MS / TRACE_DAY_END_MS 由模块导出。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// 北京时间 2026-12-29 00:00:00 == UTC 2026-12-28T16:00:00Z
const TRACE_DAY_START_MS = Date.UTC(2026, 11, 28, 16, 0, 0, 0);
const TRACE_DAY_END_MS = TRACE_DAY_START_MS + 24 * 60 * 60 * 1000;
const TRACE_FILE_NAME = 'rush-20261229.log';

/** 单文件体积上限；超过后永久停写，已有日志原样保留。 */
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
/** 单行字节上限；超限时先丢可选字段，仍超限则整条不写。 */
const MAX_LINE_BYTES = 512;
// 同一任务在程序重启后仍使用同一别名。
const TASK_SALT = 'jnu-rush-trace-20261229';
const NUL = String.fromCharCode(0);

const ALLOWED_EVENTS = new Set([
  'start', 'preheat', 'queue', 'dequeue',
  'submit', 'submit-ack', 'submit-timeout', 'submit-reject',
  'response', 'status', 'pending', 'late',
  'verify', 'verify-hit', 'verify-miss',
  'retry', 'retry-wait', 'giveup', 'skip', 'error', 'stop', 'done',
]);

const KIND_RE = /^[a-zA-Z][a-zA-Z0-9_.:-]{0,31}$/;
const CODE_RE = /^(?:-?\d{1,5}|HTTP_\d{3}|NO_ROWS|AUTH|TIMEOUT|NETWORK|REDIRECT|BAD_JSON|SCRIPT_ERROR|CAMPUS_MISSING|FUNCTION_MISSING|UNKNOWN)$/;
const MAX_MILLISECONDS = 60 * 60 * 1000;
const MAX_SEQ = 100000;

let nowFn = () => Date.now();
let maxBytes = DEFAULT_MAX_BYTES;
let stopped = false;
const seqByTask = new Map();

function taskAlias(course) {
  const raw = course && course.id !== undefined && course.id !== null ? String(course.id) : '';
  if (!raw) return 'anon';
  return crypto.createHash('sha256').update(TASK_SALT).update(NUL).update(raw).digest('hex').slice(0, 12);
}

function pickKind(value) {
  return typeof value === 'string' && KIND_RE.test(value) ? value : undefined;
}

function pickCode(value) {
  return typeof value === 'string' && CODE_RE.test(value) ? value : undefined;
}

function pickMs(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > MAX_MILLISECONDS) return undefined;
  return Math.round(num);
}

function pickBool(value) {
  return typeof value === 'boolean' ? value : undefined;
}

function pickSeq(value) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0 || num > MAX_SEQ) return undefined;
  return num;
}

function readAttempts(course) {
  const num = Number(course ? course.attempts : undefined);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.floor(num);
}

function nextSeq(alias) {
  const next = (seqByTask.get(alias) || 0) + 1;
  seqByTask.set(alias, next);
  return next;
}

function buildRecord(course, event, details) {
  const alias = taskAlias(course);
  const record = { t: nowFn(), seq: nextSeq(alias), task: alias, event };
  const attempts = pickSeq(details?.attempt) ?? readAttempts(course);
  if (attempts !== undefined) record.attempts = attempts;
  const kind = pickKind(details ? details.kind : undefined);
  if (kind) record.kind = kind;
  const code = pickCode(details ? details.code : undefined);
  if (code) record.code = code;
  const elapsedMs = pickMs(details ? details.elapsedMs : undefined);
  if (elapsedMs !== undefined) record.elapsedMs = elapsedMs;
  const waitMs = pickMs(details ? details.waitMs : undefined);
  if (waitMs !== undefined) record.waitMs = waitMs;
  const complete = pickBool(details ? details.complete : undefined);
  if (complete !== undefined) record.complete = complete;
  const matched = pickBool(details ? details.matched : undefined);
  if (matched !== undefined) record.matched = matched;
  return record;
}

function serialize(record) {
  const full = JSON.stringify(record);
  if (Buffer.byteLength(full, 'utf8') <= MAX_LINE_BYTES) return full;
  // 超长时只保留必需字段，仍超长则视为不可写。
  const slim = JSON.stringify({ t: record.t, seq: record.seq, task: record.task, event: record.event });
  return Buffer.byteLength(slim, 'utf8') <= MAX_LINE_BYTES ? slim : null;
}

function traceRush(runtimeDir, course, event, details = {}) {
  try {
    if (stopped) return { written: false, reason: 'size-limit' };
    if (typeof runtimeDir !== 'string' || !runtimeDir.trim()) return { written: false, reason: 'invalid-runtime-dir' };
    if (!ALLOWED_EVENTS.has(event)) return { written: false, reason: 'event-not-allowed' };
    const now = nowFn();
    if (!Number.isFinite(now) || now < TRACE_DAY_START_MS || now >= TRACE_DAY_END_MS) {
      return { written: false, reason: 'outside-window' };
    }
    const dir = path.resolve(runtimeDir);
    const file = path.join(dir, TRACE_FILE_NAME);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch {
      size = 0;
    }
    if (size >= maxBytes) {
      stopped = true;
      return { written: false, reason: 'size-limit', file };
    }
    const line = serialize(buildRecord(course, event, details || {}));
    if (!line) return { written: false, reason: 'line-too-long', file };
    const bytes = Buffer.byteLength(line + '\n', 'utf8');
    if (size + bytes > maxBytes) {
      stopped = true;
      return { written: false, reason: 'size-limit', file };
    }
    fs.appendFileSync(file, line + '\n', 'utf8');
    return { written: true, file, bytes };
  } catch {
    // 追踪日志失败绝不能影响抢课主流程。
    return { written: false, reason: 'io-error' };
  }
}

module.exports = {
  traceRush,
  TRACE_FILE_NAME,
  TRACE_DAY_START_MS,
  TRACE_DAY_END_MS,
  DEFAULT_MAX_BYTES,
  MAX_LINE_BYTES,
  ALLOWED_EVENTS: Array.from(ALLOWED_EVENTS),
  // 测试专用：注入时钟（毫秒）、收窄体积上限、还原全部内部状态。
  __setNowForTests(fn) {
    nowFn = typeof fn === 'function' ? fn : () => Date.now();
  },
  __setMaxBytesForTests(bytes) {
    maxBytes = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : DEFAULT_MAX_BYTES;
  },
  __resetForTests() {
    nowFn = () => Date.now();
    maxBytes = DEFAULT_MAX_BYTES;
    stopped = false;
    seqByTask.clear();
  },
};
