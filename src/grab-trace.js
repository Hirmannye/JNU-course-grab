/* JNU 选课工作台 · 抢课追踪日志（2026-12-29 实战调查专用） */

/**
 * 只在北京时间 2026-12-29 00:00:00 起 24 小时内，把抢课关键事件追加成 JSONL，
 * 用来事后判断「在途重叠、丢包、重发、核验时机」是否合理；调查结束后调用方不再调用即可。
 *
 * 安全与隐私边界（硬性）：
 *   1. 任务只以 sha256(固定盐 + 任务ID) 前 12 位出现。
 *   2. event 必须命中白名单；kind/code 只接受受限格式，其他一律丢弃。
 *   3. 仅独立的本地回执文件允许写入学校业务消息，不记录请求、响应体或凭据。
 *   4. 文件系统异常只改变返回值。
 *
 * 测试中模拟时间：调用 __setNowForTests(() => 某个毫秒时间戳) 注入时钟，
 * 结束后 __resetForTests() 还原；窗口常量 TRACE_DAY_START_MS / TRACE_DAY_END_MS 由模块导出。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { MAX_FALLBACKS } = require('../public/lib/course-rules');

// 北京时间 2026-12-29 00:00:00 == UTC 2026-12-28T16:00:00Z
const TRACE_DAY_START_MS = Date.UTC(2026, 11, 28, 16, 0, 0, 0);
const TRACE_DAY_END_MS = TRACE_DAY_START_MS + 24 * 60 * 60 * 1000;
const TRACE_FILE_NAME = 'grab-20261229.log';
const RECEIPT_FILE_NAME = 'grab-20261229-receipts.log';
const RECEIPT_MAX_BYTES = 8 * 1024 * 1024;

/** 单文件体积上限；超过后永久停写，已有日志原样保留。 */
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
/** 单行字节上限；超限时先丢可选字段，仍超限则整条不写。 */
const MAX_LINE_BYTES = 512;
// 兼容常量：历史日志任务别名的稳定输入，必须保留原字符串，避免与本日已有日志连接断裂。
// 同一任务在程序重启后仍使用同一别名。
const TASK_SALT = 'jnu-rush-trace-20261229';
const NUL = String.fromCharCode(0);

const ALLOWED_EVENTS = new Set([
  'start', 'preheat', 'queue', 'dequeue',
  'submit', 'submit-ack', 'submit-timeout', 'submit-reject',
  'response', 'status', 'pending', 'late', 'capacity-rejected',
  'verify', 'verify-hit', 'verify-miss',
  'retry', 'retry-wait', 'giveup', 'skip', 'error', 'stop', 'done',
]);

const KIND_RE = /^[a-zA-Z][a-zA-Z0-9_.:-]{0,31}$/;
const CODE_RE = /^(?:-?\d{1,5}|HTTP_\d{3}|NO_ROWS|AUTH|TIMEOUT|NETWORK|REDIRECT|BAD_JSON|SCRIPT_ERROR|CAMPUS_MISSING|FUNCTION_MISSING|UNKNOWN)$/;
const MAX_MILLISECONDS = 60 * 60 * 1000;
const MAX_SEQ = 100000;

let nowFn = () => Date.now();
let maxBytes = DEFAULT_MAX_BYTES;
const stopped = new Set();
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

function buildRecord(course, event, details, now) {
  const alias = taskAlias(course);
  const record = { t: now, seq: nextSeq(alias), task: alias, event };
  if (course?.fallbackFor) {
    record.primary = taskAlias({ id: course.fallbackFor });
    const rank = course.fallbackRank;
    if (Number.isInteger(rank) && rank >= 1 && rank <= MAX_FALLBACKS) record.rank = rank;
  }
  if (['prepare', 'submit', 'confirm', 'status'].includes(details.stage)) record.stage = details.stage;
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

function receiptMessage(record, { msg, accountId, schoolMessage } = {}) {
  if (typeof msg !== 'string' || record.stage === 'prepare') return undefined;
  if (!schoolMessage && ['NETWORK', 'SCRIPT_ERROR', 'TIMEOUT', 'BAD_JSON', 'AUTH', 'REDIRECT', 'FUNCTION_MISSING'].includes(record.code)) return undefined;
  if (/<!doctype\b|<\/?(?:html|head|body|script|form|input|iframe)\b/i.test(msg)) return undefined;
  // 单独出现的 Session、课号和错误码都是定位问题所需的原文。
  const text = accountId ? msg.replaceAll(String(accountId), '[redacted]') : msg;
  return text
    .replace(/https?:\/\/[^\s<>"'，。；！？）】]+/gi, '[redacted]')
    .replace(/\b(?:set-cookie|cookie|authorization)\b["']?\s*[:=：][^\r\n，。；]+/gi, '[redacted]')
    .replace(/\b(?:bearer|basic)\s+[\w.+~\/=-]+|eyJ[\w-]+\.[\w.-]+/gi, '[redacted]')
    .replace(/((?:\b[\w-]{0,40}(?:token|ticket|secret|password|passwd|session(?:[_-]?id)?|api[-_]?key)|凭据|密码|令牌|验证码)["']?\s*[:=：]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,，。；;]+)/gi, '$1[redacted]')
    .replace(/((?:学号|学生编号|student(?:Code|Id|Number)|accountId|验证码)["']?\s*[:=：为]?\s*["']?)\d+/gi, '$1[redacted]')
    .replace(/(?<![\w.+-])[\w.+-]+@[\w.-]+/g, '[redacted]');
}

function appendRecord(file, line, limit) {
  if (stopped.has(file)) return { written: false, reason: 'size-limit', file };
  if (!line) return { written: false, reason: 'line-too-long', file };
  try {
    const bytes = Buffer.byteLength(line + '\n', 'utf8');
    const size = fs.statSync(file, { throwIfNoEntry: false })?.size || 0;
    if (size + bytes > limit) {
      stopped.add(file);
      return { written: false, reason: 'size-limit', file };
    }
    fs.appendFileSync(file, line + '\n', 'utf8');
    return { written: true, file, bytes };
  } catch {
    return { written: false, reason: 'io-error', file };
  }
}

function traceGrab(runtimeDir, course, event, details = {}) {
  try {
    if (typeof runtimeDir !== 'string' || !runtimeDir.trim()) return { written: false, reason: 'invalid-runtime-dir' };
    if (!ALLOWED_EVENTS.has(event)) return { written: false, reason: 'event-not-allowed' };
    const now = nowFn();
    if (!Number.isFinite(now) || now < TRACE_DAY_START_MS || now >= TRACE_DAY_END_MS) {
      return { written: false, reason: 'outside-window' };
    }
    const dir = path.resolve(runtimeDir);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const record = buildRecord(course, event, details || {}, now);
    const result = appendRecord(path.join(dir, TRACE_FILE_NAME), serialize(record), maxBytes);
    // 时间线写满或单条回执超过 512 字节时，仍能保留回执和关联信息。
    if (['response', 'status', 'late'].includes(event)) {
      const msg = receiptMessage(record, details || {});
      result.receipt = appendRecord(path.join(dir, RECEIPT_FILE_NAME), JSON.stringify({ ...record, msg }), RECEIPT_MAX_BYTES);
    }
    return result;
  } catch {
    // 追踪日志失败绝不能影响抢课主流程。
    return { written: false, reason: 'io-error' };
  }
}

module.exports = {
  traceGrab,
  TRACE_FILE_NAME,
  RECEIPT_FILE_NAME,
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
    stopped.clear();
    seqByTask.clear();
  },
};
