"use strict";

const { sameTerm } = require("../public/lib/course-rules");

// course-catalog v1: one snapshot = one term + one batch + one teaching-class type + one campus.
// All identifiers are strings (leading zeros preserved); 0 people/capacity is kept distinct from unknown.

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TYPE_RE = /^[A-Za-z0-9_]{1,32}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseTimeMs(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : NaN;
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  if (typeof value !== "string") return NaN;
  const text = value.trim();
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i.exec(text);
  if (!m) return NaN;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), h = Number(m[4]), mi = Number(m[5]);
  const sec = m[6] ? Number(m[6]) : 0;
  const millis = m[7] ? Number((m[7] + "00").slice(0, 3)) : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h < 0 || h > 23 || mi < 0 || mi > 59 || sec < 0 || sec > 59) return NaN;
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return NaN;
  let offsetMinutes = 480;
  if (m[8]) {
    const tz = m[8].toUpperCase();
    if (tz === "Z") offsetMinutes = 0;
    else {
      const digits = tz.slice(1).replace(":", "");
      const oh = Number(digits.slice(0, 2)), om = Number(digits.slice(2, 4));
      if (oh > 23 || om > 59) return NaN;
      offsetMinutes = (tz[0] === "-" ? -1 : 1) * (oh * 60 + om);
    }
  }
  return Date.UTC(y, mo - 1, d, h, mi, sec, millis) - offsetMinutes * 60000;
}

function normalizeTimeString(value) {
  const ms = parseTimeMs(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}

function normalizeCourseIsMajor(value, type) {
  if (typeof value === "string") {
    const raw = value.trim();
    if (raw) return raw;
  }
  const t = typeof type === "string" ? type.trim().toUpperCase() : "";
  if (t) return t === "FXKC" ? "0" : "1";
  return "";
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeDateValue(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0 || !Number.isFinite(new Date(value).getTime())) return null;
    return { iso: new Date(value).toISOString(), ms: value };
  }
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim();
  let ms = parseTimeMs(text);
  if (!Number.isFinite(ms)) ms = Date.parse(text);
  if (!Number.isFinite(ms)) return null;
  return { iso: text, ms };
}

function optionalString(raw, key, errors, where, fallback) {
  if (raw[key] === undefined || raw[key] === null) return fallback;
  if (typeof raw[key] !== "string") { errors.push(where + "." + key + " 必须是字符串"); return fallback; }
  return raw[key].trim();
}

function optionalBoolean(raw, key, errors, where, fallback) {
  if (raw[key] === undefined) return fallback;
  if (typeof raw[key] !== "boolean") { errors.push(where + "." + key + " 必须是布尔值"); return fallback; }
  return raw[key];
}

function optionalTime(raw, key, errors, where) {
  const value = raw[key];
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") { errors.push(where + "." + key + " 必须是带时区 ISO 或北京时间字符串"); return ""; }
  const normalized = normalizeTimeString(value);
  if (!normalized) { errors.push(where + "." + key + " 不是有效的 ISO 或北京时间"); return ""; }
  return value.trim();
}

function amountField(raw, base, errors, where) {
  const knownKey = base + "Known";
  const rawKnown = raw[knownKey];
  if (rawKnown !== undefined && typeof rawKnown !== "boolean") {
    errors.push(where + "." + knownKey + " 必须是布尔值");
  }
  if (rawKnown === false) return { value: null, known: false };
  const value = raw[base];
  if (value === undefined || value === null || value === "") {
    if (rawKnown === true) errors.push(where + ": " + knownKey + " 为 true 时必须提供非负数字 " + base);
    return { value: null, known: false };
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    errors.push(where + "." + base + " 必须是非负有限数字（未知请省略或设为 null）");
    return { value: null, known: false };
  }
  return { value, known: true };
}

function validateCatalog(raw) {
  const errors = [];
  if (!isPlainObject(raw)) return { ok: false, errors: ["课程列表必须是 JSON 对象"], catalog: null };
  if (raw.schemaVersion !== 1) errors.push("schemaVersion 必须为 1");
  if (raw.kind !== "course-catalog") errors.push("kind 必须为 course-catalog");
  if (raw.catalogId !== undefined && raw.catalogId !== null && raw.catalogId !== "") {
    if (typeof raw.catalogId !== "string" || !UUID_RE.test(raw.catalogId)) errors.push("catalogId 必须是 UUID 字符串");
  }
  const fetched = normalizeDateValue(raw.fetchedAt);
  if (!fetched) errors.push("fetchedAt 必须是有效的日期时间字符串（ISO）或毫秒时间戳");
  const requiredText = (key) => {
    if (typeof raw[key] !== "string" || !raw[key].trim()) { errors.push(key + " 必须是非空字符串"); return ""; }
    return raw[key].trim();
  };
  const term = requiredText("term");
  const batchCode = requiredText("batchCode");
  const teachingClassType = requiredText("teachingClassType");
  if (teachingClassType && !TYPE_RE.test(teachingClassType)) errors.push("teachingClassType 必须是 1–32 位字母、数字或下划线");
  const batchName = optionalString(raw, "batchName", errors, "catalog", "");
  const typeName = optionalString(raw, "typeName", errors, "catalog", "");
  const campus = optionalString(raw, "campus", errors, "catalog", "");
  const campusName = optionalString(raw, "campusName", errors, "catalog", "");
  let isMajor;
  if (raw.isMajor === undefined || raw.isMajor === null || raw.isMajor === "") isMajor = normalizeCourseIsMajor("", teachingClassType);
  else if (typeof raw.isMajor !== "string") { errors.push("catalog.isMajor 必须是字符串"); isMajor = normalizeCourseIsMajor("", teachingClassType); }
  else isMajor = normalizeCourseIsMajor(raw.isMajor, teachingClassType);
  const beginTime = optionalTime(raw, "beginTime", errors, "catalog");
  const endTime = optionalTime(raw, "endTime", errors, "catalog");
  const serverTime = optionalTime(raw, "serverTime", errors, "catalog");
  const source = optionalString(raw, "source", errors, "catalog", "import");
  if (typeof raw.complete !== "boolean") errors.push("complete 必须是布尔值");
  const complete = raw.complete === true;
  const truncated = optionalBoolean(raw, "truncated", errors, "catalog", false);
  let incompleteReasons = [];
  if (raw.incompleteReasons !== undefined) {
    if (!Array.isArray(raw.incompleteReasons) || !raw.incompleteReasons.every((item) => typeof item === "string")) {
      errors.push("incompleteReasons 必须是字符串数组");
    } else {
      incompleteReasons = raw.incompleteReasons.map((item) => item.trim()).filter(Boolean);
    }
  }
  if (complete && (truncated || incompleteReasons.length || raw.missingPages?.length || raw.duplicatePages?.length)) {
    errors.push("目录存在截断或缺页，不能标为完整");
  }
  if (!Array.isArray(raw.rows)) {
    errors.push("rows 必须是数组");
    return { ok: false, errors, catalog: null };
  }
  let total = raw.total;
  if (total === undefined || total === null) total = raw.rows.length;
  else if (typeof total !== "number" || !Number.isInteger(total) || total < 0) { errors.push("total 必须是非负整数"); total = raw.rows.length; }
  if (complete && total !== raw.rows.length) errors.push("complete=true 时 total(" + total + ") 必须等于 rows.length(" + raw.rows.length + ")");
  const rows = [];
  const seen = new Map();
  raw.rows.forEach((row, index) => {
    const where = "rows[" + index + "]";
    if (!isPlainObject(row)) { errors.push(where + " 必须是对象"); return; }
    const rowId = (key, required) => {
      const value = row[key];
      if (value === undefined || value === null || value === "") { if (required) errors.push(where + "." + key + " 不能为空"); return ""; }
      if (typeof value !== "string") { errors.push(where + "." + key + " 必须是字符串（按字符串保留前导零）"); return ""; }
      const text = value.trim();
      if (!ID_RE.test(text)) { errors.push(where + "." + key + " 必须是 1–64 位字母、数字、下划线或短横线"); return ""; }
      return text;
    };
    const courseNumber = rowId("courseNumber", true);
    const teachingClassId = rowId("teachingClassId", true);
    const testTeachingClassId = rowId("testTeachingClassId", false);
    const batch = optionalString(row, "batchCode", errors, where, batchCode);
    const rowType = optionalString(row, "teachingClassType", errors, where, teachingClassType);
    const rowTerm = optionalString(row, "term", errors, where, term);
    const rowCampus = optionalString(row, "campus", errors, where, campus);
    let rowIsMajor;
    if (row.isMajor === undefined || row.isMajor === null || row.isMajor === "") rowIsMajor = isMajor;
    else if (typeof row.isMajor !== "string") { errors.push(where + ".isMajor 必须是字符串"); rowIsMajor = isMajor; }
    else rowIsMajor = normalizeCourseIsMajor(row.isMajor, rowType);
    if (batch !== batchCode || rowType !== teachingClassType || (rowTerm && rowTerm !== term && !sameTerm(rowTerm, term)) || (row.campus && row.campus !== campus)) {
      errors.push(where + " 与目录的批次、类别、学期或校区不一致");
    }
    if (!TYPE_RE.test(rowType)) errors.push(where + ".teachingClassType 必须是 1–32 位字母、数字或下划线");
    let queryType = optionalString(row, "queryType", errors, where, rowType);
    if (!queryType) queryType = rowType;
    let submitType = optionalString(row, "submitType", errors, where, "");
    if (!submitType) submitType = queryType === "FLQXKC" ? "QXKC" : queryType;
    const typeCode = optionalString(row, "typeCode", errors, where, "");
    const courseName = typeof row.courseName === "string" ? row.courseName.trim() : "";
    if (!courseName) errors.push(where + ".courseName 不能为空");
    let credit = row.credit;
    if (credit === undefined || credit === null || credit === "") credit = null;
    else if (typeof credit !== "number" || !Number.isFinite(credit) || credit < 0) { errors.push(where + ".credit 必须是非负数字"); credit = null; }
    const teacherName = optionalString(row, "teacherName", errors, where, "");
    const teachingPlace = optionalString(row, "teachingPlace", errors, where, "");
    let testClasses = [];
    if (row.testClasses !== undefined && row.testClasses !== null) {
      if (!Array.isArray(row.testClasses)) errors.push(where + ".testClasses 必须是数组");
      else {
        row.testClasses.forEach((item, t) => {
          if (!isPlainObject(item)) { errors.push(where + ".testClasses[" + t + "] 必须是对象"); return; }
          const id = item.testTeachingClassId;
          if (typeof id !== "string" || !ID_RE.test(id.trim())) { errors.push(where + ".testClasses[" + t + "].testTeachingClassId 必须是 1–64 位字符串"); return; }
          testClasses.push({ testTeachingClassId: id.trim(), name: optionalString(item, "name", errors, where + ".testClasses[" + t + "]", "") });
        });
      }
    }
    const capacity = amountField(row, "capacity", errors, where);
    const people = amountField(row, "people", errors, where);
    const selected = optionalBoolean(row, "selected", errors, where, false);
    const hasTest = optionalBoolean(row, "hasTest", errors, where, false) || !!testTeachingClassId || testClasses.length > 0;
    const isConflict = optionalBoolean(row, "isConflict", errors, where, false);
    const isFull = optionalBoolean(row, "isFull", errors, where, false);
    let canSelect = null;
    if (row.canSelect !== undefined) {
      if (row.canSelect === null) canSelect = null;
      else if (typeof row.canSelect !== "boolean") errors.push(where + ".canSelect 必须是布尔值或 null");
      else canSelect = row.canSelect;
    }
    const conflictDesc = optionalString(row, "conflictDesc", errors, where, "");
    const limitGender = optionalString(row, "limitGender", errors, where, "");
    if (teachingClassId) {
      const key = teachingClassId + "\u0001" + testTeachingClassId;
      if (seen.has(key)) errors.push(where + " 与 rows[" + seen.get(key) + "] 的教学班+实验班重复（" + teachingClassId + " / " + (testTeachingClassId || "无实验班") + "）");
      else seen.set(key, index);
    }
    rows.push({
      courseNumber, courseName, teachingClassId, testTeachingClassId, batchCode: batch, campus: rowCampus, isMajor: rowIsMajor,
      teachingClassType: rowType, queryType, submitType, typeCode, teacherName, credit, teachingPlace, testClasses,
      capacity: capacity.value, capacityKnown: capacity.known, people: people.value, peopleKnown: people.known,
      selected, hasTest, isConflict, conflictDesc, canSelect, isFull, limitGender,
    });
  });
  if (errors.length) return { ok: false, errors, catalog: null };
  const catalog = {
    schemaVersion: 1, kind: "course-catalog",
    fetchedAt: fetched.iso, term, batchCode, batchName, teachingClassType, typeName, campus, campusName, isMajor,
    beginTime, endTime, serverTime, source,
    complete, truncated, incompleteReasons, total, rows,
  };
  if (typeof raw.catalogId === "string" && UUID_RE.test(raw.catalogId)) catalog.catalogId = raw.catalogId;
  return { ok: true, errors: [], catalog };
}

function beijingDateParts(value) {
  const ms = value instanceof Date ? value.getTime() : (typeof value === "number" ? value : Date.parse(String(value)));
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms + 8 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return { y: d.getUTCFullYear(), M: p(d.getUTCMonth() + 1), d: p(d.getUTCDate()), h: p(d.getUTCHours()), m: p(d.getUTCMinutes()), s: p(d.getUTCSeconds()) };
}

function catalogFileName(fetchedAt, exists) {
  const parts = beijingDateParts(fetchedAt);
  if (!parts) throw new Error("fetchedAt 不是有效时间");
  const base = "catalog-" + parts.y + parts.M + parts.d + "-" + parts.h + parts.m + parts.s;
  const taken = typeof exists === "function" ? exists : (name) => Array.isArray(exists) ? exists.includes(name) : false;
  if (!taken(base + ".json")) return base + ".json";
  for (let i = 1; i < 1000; i++) {
    const candidate = base + "-" + i + ".json";
    if (!taken(candidate)) return candidate;
  }
  throw new Error("同一秒的课程列表文件过多");
}

module.exports = { ID_RE, TYPE_RE, UUID_RE, isPlainObject, parseTimeMs, normalizeTimeString, normalizeCourseIsMajor, normalizeDateValue, validateCatalog, catalogFileName, beijingDateParts, _amountField: amountField };
