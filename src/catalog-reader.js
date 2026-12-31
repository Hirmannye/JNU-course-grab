'use strict';

const { normalizeTimeString, normalizeCourseIsMajor } = require('./catalog-schema');

// Read-only course-catalog multi-page reader for the JNU selection system.
// page functions are self-contained so they can be passed to Playwright page.evaluate().

const PAGE_SIZE = 50;
// 120 × 50 = 6000 条：覆盖实测「专业课选课轮次 / 通识选修课」total=5941，留 59 条余量。
const MAX_PAGES = 120;
const MAX_ROWS = PAGE_SIZE * MAX_PAGES;
const CONCURRENCY = 6;
const KNOWN_TYPES = ['TJKC', 'FANKC', 'FAWKC', 'XGXK', 'CXKC', 'TYKC', 'FXKC', 'QXKC'];
const TYPE_LABELS = Object.freeze({
  TJKC: '推荐班课程', XGXK: '通识选修课', FANKC: '方案内课程', QXKC: '全校课程',
  FXKC: '辅修课程', CXKC: '重修课程', FAWKC: '方案外课程', TYKC: '体育课程',
});
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

async function readContextInPage({ pathPrefix }) {
  const sstr = (v) => (v === null || v === undefined ? '' : String(v));
  const normTime = (v) => {
    const text = sstr(v).trim();
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i.exec(text);
    if (!m) return '';
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), h = Number(m[4]), mi = Number(m[5]);
    const sec = m[6] ? Number(m[6]) : 0, millis = m[7] ? Number((m[7] + '00').slice(0, 3)) : 0;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h < 0 || h > 23 || mi < 0 || mi > 59 || sec < 0 || sec > 59) return '';
    const probe = new Date(Date.UTC(y, mo - 1, d));
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return '';
    let offset = 480;
    if (m[8]) {
      const tz = m[8].toUpperCase();
      if (tz === 'Z') offset = 0;
      else {
        const digits = tz.slice(1).replace(':', '');
        const oh = Number(digits.slice(0, 2)), om = Number(digits.slice(2, 4));
        if (oh > 23 || om > 59) return '';
        offset = (tz[0] === '-' ? -1 : 1) * (oh * 60 + om);
      }
    }
    if (!Number.isFinite(Date.UTC(y, mo - 1, d, h, mi, sec, millis))) return '';
    return text;
  };
  const base = String(pathPrefix || '/xsxkapp/sys/xsxkapp');
  let info = null;
  try { info = JSON.parse(sessionStorage.getItem('studentInfo') || 'null'); } catch (e) { info = null; }
  const token = sstr(sessionStorage.getItem('token'));
  if (!info || !info.code) return { ok: false, auth: true, error: '尚未登录选课系统，请在弹出的窗口完成统一身份认证' };
  if (!token) return { ok: false, auth: true, error: '尚未取得登录凭据，请完成登录' };
  async function api(path) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const res = await fetch(location.origin + base + path, {
        headers: { token, language: sstr(sessionStorage.getItem('language')) || 'zh_cn', 'X-Requested-With': 'XMLHttpRequest' },
        credentials: 'include', cache: 'no-store', redirect: 'manual', signal: ctrl.signal,
      });
      if (res.type === 'opaqueredirect' || res.status === 0 || res.status === 302 || res.status === 401) {
        const err = new Error('登录态已失效（被重定向到统一认证），请重新登录'); err.code = 'AUTH'; throw err;
      }
      const text = await res.text();
      let obj;
      try { obj = JSON.parse(text); } catch (e) { throw new Error('接口返回非 JSON（HTTP ' + res.status + '），请稍后再试'); }
      if (sstr(obj && obj.code) === '302') { const err = new Error('登录态已失效（code 302），请重新登录'); err.code = 'AUTH'; throw err; }
      return obj;
    } finally { clearTimeout(timer); }
  }
  let r;
  try { r = await api('/student/' + encodeURIComponent(sstr(info.code)) + '.do?timestamp=' + Date.now()); }
  catch (e) { return { ok: false, auth: e && e.code === 'AUTH', error: (e && e.message) || '读取学生信息失败' }; }
  if (!r || sstr(r.code) !== '1') return { ok: false, error: '读取学生信息失败：' + sstr(r && r.msg) };
  const d = r.data || {};
  const batches = [];
  let serverTime = '';
  (Array.isArray(d.electiveBatchList) ? d.electiveBatchList : []).forEach((b) => {
    if (!b || !b.code) return;
    const batchServer = normTime(b.currentTime) || normTime(b.serverTime);
    if (!serverTime && batchServer) serverTime = batchServer;
    batches.push({ code: sstr(b.code), name: sstr(b.name), typeCode: sstr(b.typeCode), batchType: sstr(b.batchType), campus: sstr(b.campus || b.campusCode), campusName: sstr(b.campusName), isMajor: sstr(b.isMajor), beginTime: normTime(b.beginTime), endTime: normTime(b.endTime), currentTime: sstr(b.currentTime), serverTime: batchServer, canSelect: sstr(b.canSelect), needConfirm: sstr(b.needConfirm), isConfirmed: sstr(b.isConfirmed) });
  });
  const cur = d.electiveBatch || {};
  if (!serverTime) serverTime = normTime(cur.currentTime) || normTime(cur.serverTime);
  let cc = {};
  try { cc = JSON.parse(sessionStorage.getItem('currentCampus') || '{}') || {}; } catch (e) { cc = {}; }
  const campus = sstr(cc.code) || sstr(info.campus);
  let sys = {};
  try { sys = JSON.parse(sessionStorage.getItem('sysParam') || '{}') || {}; } catch (e) { sys = {}; }
  let termHint = '';
  try {
    const text = (document.body && document.body.innerText ? document.body.innerText : '').slice(0, 20000);
    const m = /(\d{4}-\d{4}\s*学年\s*第?\s*[0-9一二]\s*学期)/.exec(text);
    if (m) termHint = m[1].replace(/\s+/g, ' ').trim();
  } catch (e) {}
  let hintType = '';
  try {
    hintType = sstr(sessionStorage.getItem('teachingClassType')).toUpperCase();
    if (hintType === 'FLQXKC') hintType = 'QXKC';
  } catch (e) { hintType = ''; }
  const contextBatches = batches.map((b) => ({
    ...b,
    campus: b.campus || campus,
    campusName: b.campusName || (String(b.campus || campus) === String(campus) ? sstr(cc.name) : ''),
    isMajor: b.isMajor || (hintType === 'FXKC' ? '0' : '1'),
  }));
  return {
    ok: true,
    context: {
      batches: contextBatches, campus, campusName: sstr(cc.name), isMajor: hintType === 'FXKC' ? '0' : '1',
      currentBatchCode: sstr(cur.code), currentTypeCode: sstr(cur.typeCode), currentTypeName: sstr(cur.typeName),
      serverTime, needBook: sstr(sys.needBook), canSelectALLKC: sstr(sys.canSelectALLKC),
      termHint, hintType, url: location.origin + location.pathname,
    },
  };
}

// 供 page.evaluate 序列化执行的页内实现：所有分页参数必须由调用方显式传入。
// 这里不保存任何默认值，避免出现模块常量之外的第二份业务取值。
async function fetchCatalogPagesInPage({ pathPrefix, batchCode, teachingClassType, campus, term, pageSize, maxPages, concurrency, snipQuery } = {}) {
  const PAGE = Math.floor(Number(pageSize));
  const MAXP = Math.floor(Number(maxPages));
  const WORKERS = Math.floor(Number(concurrency));
  if (![PAGE, MAXP, WORKERS].every((value) => Number.isFinite(value) && value >= 1)) {
    return { ok: false, error: '分页参数缺失或非法：页内函数要求显式传入 pageSize、maxPages、concurrency' };
  }
  const sstr = (v) => (v === null || v === undefined ? '' : String(v));
  const normTime = (v) => {
    const text = sstr(v).trim();
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i.exec(text);
    if (!m) return '';
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), h = Number(m[4]), mi = Number(m[5]);
    const sec = m[6] ? Number(m[6]) : 0, millis = m[7] ? Number((m[7] + '00').slice(0, 3)) : 0;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h < 0 || h > 23 || mi < 0 || mi > 59 || sec < 0 || sec > 59) return '';
    const probe = new Date(Date.UTC(y, mo - 1, d));
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return '';
    let offset = 480;
    if (m[8]) {
      const tz = m[8].toUpperCase();
      if (tz === 'Z') offset = 0;
      else {
        const digits = tz.slice(1).replace(':', '');
        const oh = Number(digits.slice(0, 2)), om = Number(digits.slice(2, 4));
        if (oh > 23 || om > 59) return '';
        offset = (tz[0] === '-' ? -1 : 1) * (oh * 60 + om);
      }
    }
    if (!Number.isFinite(Date.UTC(y, mo - 1, d, h, mi, sec, millis))) return '';
    return text;
  };
  const base = String(pathPrefix || '/xsxkapp/sys/xsxkapp');
  const KNOWN = ['TJKC', 'FANKC', 'FAWKC', 'XGXK', 'CXKC', 'TYKC', 'FXKC', 'QXKC'];

  let info = null;
  try { info = JSON.parse(sessionStorage.getItem('studentInfo') || 'null'); } catch (e) { info = null; }
  const token = sstr(sessionStorage.getItem('token'));
  if (!info || !info.code) return { ok: false, auth: true, error: '尚未登录选课系统，请在弹出的窗口完成统一身份认证' };
  if (!token) return { ok: false, auth: true, error: '尚未取得登录凭据，请完成登录' };
  async function api(path, opts) {
    const options = opts || {};
    const headers = { token, language: sstr(sessionStorage.getItem('language')) || 'zh_cn', 'X-Requested-With': 'XMLHttpRequest' };
    let body;
    if (options.form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      const form = new URLSearchParams();
      Object.keys(options.form).forEach((k) => form.append(k, sstr(options.form[k])));
      body = form.toString();
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(location.origin + base + path, {
        method: options.method || 'GET', headers, body, credentials: 'include', cache: 'no-store', redirect: 'manual', signal: ctrl.signal,
      });
      if (snipQuery && res.status >= 400 && res.status !== 401) throw new Error('余量查询失败 HTTP ' + res.status);
      if (res.type === 'opaqueredirect' || res.status === 0 || res.status === 302 || res.status === 401) {
        const err = new Error('登录态已失效（被重定向到统一认证），请重新登录'); err.code = 'AUTH'; throw err;
      }
      const text = await res.text();
      let obj;
      try { obj = JSON.parse(text); } catch (e) { const err = new Error('接口返回非 JSON（HTTP ' + res.status + '），登录可能已失效'); err.code = 'AUTH'; throw err; }
      if (sstr(obj && obj.code) === '302') { const err = new Error('登录态已失效（code 302），请重新登录'); err.code = 'AUTH'; throw err; }
      return obj;
    } finally { clearTimeout(timer); }
  }
  try {
    const r = await api('/student/' + encodeURIComponent(sstr(info.code)) + '.do?timestamp=' + Date.now());
    if (!r || sstr(r.code) !== '1') return { ok: false, stage: 'context', error: '读取学生信息失败：' + sstr(r && r.msg) };
    const d = r.data || {};
    const batches = [];
    let serverTime = '';
    (Array.isArray(d.electiveBatchList) ? d.electiveBatchList : []).forEach((b) => {
      if (!b || !b.code) return;
      const batchServer = normTime(b.currentTime) || normTime(b.serverTime);
      if (!serverTime && batchServer) serverTime = batchServer;
      batches.push({ code: sstr(b.code), name: sstr(b.name), typeCode: sstr(b.typeCode), batchType: sstr(b.batchType), campus: sstr(b.campus || b.campusCode), campusName: sstr(b.campusName), isMajor: sstr(b.isMajor), beginTime: normTime(b.beginTime), endTime: normTime(b.endTime), currentTime: sstr(b.currentTime), serverTime: batchServer, canSelect: sstr(b.canSelect), needConfirm: sstr(b.needConfirm), isConfirmed: sstr(b.isConfirmed) });
    });
    const cur = d.electiveBatch || {};
    if (!serverTime) serverTime = normTime(cur.currentTime) || normTime(cur.serverTime);
    let cc = {};
    try { cc = JSON.parse(sessionStorage.getItem('currentCampus') || '{}') || {}; } catch (e) { cc = {}; }
    let sys = {};
    try { sys = JSON.parse(sessionStorage.getItem('sysParam') || '{}') || {}; } catch (e) { sys = {}; }
    const type = (sstr(teachingClassType) || 'TJKC').trim().toUpperCase();
    if (KNOWN.indexOf(type) < 0) return { ok: false, error: '不支持的课程类别：' + type };
    const bc = (sstr(batchCode) || sstr(cur.code) || (batches[0] && batches[0].code) || '').trim();
    if (!bc) return { ok: false, error: '未找到可用选课批次，请先在选课页面选择批次' };
    const selectedBatch = batches.find((b) => b.code === bc);
    if (batches.length && !selectedBatch && bc !== sstr(cur.code)) {
      return { ok: false, stage: 'batch', error: '当前选课批次已变化，请刷新批次后重选' };
    }
    const currentCampus = sstr(cc.code) || sstr(info.campus);
    const campusCode = (sstr(campus) || selectedBatch?.campus || currentCampus).trim();
    if (!campusCode) return { ok: false, error: '缺少校区，请重新选择批次并读取校区' };
    if (selectedBatch?.campus && selectedBatch.campus !== campusCode) return { ok: false, error: '批次校区已变化，请刷新目录' };
    const isMajor = selectedBatch?.isMajor || (type === 'FXKC' ? '0' : '1');
    // Based on JNU-specific field tests in jnu-course-grabber v1.7.2: XGXK hits publicCourse.do,
    // QXKC hits queryCourse.do; keep a bounded dual-endpoint probe as fallback for older/newer builds.
    let endpoints;
    if (type === 'TJKC') endpoints = ['/elective/recommendedCourse.do', '/elective/queryCourse.do'];
    else if (type === 'XGXK') endpoints = ['/elective/publicCourse.do', '/elective/queryCourse.do'];
    else if (type === 'QXKC') endpoints = sstr(sys.canSelectALLKC) === '1'
      ? ['/elective/publicCourse.do', '/elective/queryCourse.do']
      : ['/elective/queryCourse.do', '/elective/publicCourse.do'];
    else endpoints = ['/elective/programCourse.do', '/elective/queryCourse.do'];
    const studentCode = sstr(d.code || info.code);
    if (snipQuery && (studentCode !== sstr(info.code) || (!selectedBatch && bc !== sstr(cur.code)) || isMajor !== snipQuery.isMajor)) {
      return { ok: false, error: '请核对登录身份、批次和主辅修标记' };
    }
    function settingFor(p) {
      const data = { studentCode, campus: campusCode, electiveBatchCode: bc, isMajor, teachingClassType: type };
      if (type !== 'QXKC') { data.checkConflict = ''; data.checkCapacity = ''; }
      data.queryContent = snipQuery?.courseNumber || '';
      return JSON.stringify({ data, pageSize: String(PAGE), pageNumber: String(p), order: '' });
    }
    let endpoint = endpoints[0];
    if (snipQuery) {
      const result = await api(endpoint, { method: 'POST', form: { querySetting: settingFor(0) } });
      if (sstr(result?.code) !== '1') return { ok: false, error: sstr(result?.msg) || '余量查询失败' };
      return { ok: true, rows: result.dataList, total: result.totalCount };
    }
    let first = null;
    let fallback = null;
    let lastError = '';
    for (const candidateEndpoint of endpoints) {
      let rr = null;
      try {
        rr = await api(candidateEndpoint, { method: 'POST', form: { querySetting: settingFor(0) } });
      } catch (e) {
        if (e?.code === 'AUTH') throw e;
        lastError = (e && e.message) || sstr(e);
        continue;
      }
      if (rr && sstr(rr.code) === '1') {
        const list = Array.isArray(rr.dataList) ? rr.dataList : [];
        const totalNumber = rr.totalCount === undefined || rr.totalCount === null || rr.totalCount === '' ? NaN : Number(rr.totalCount);
        if (!fallback) fallback = { endpoint: candidateEndpoint, rr };
        if (list.length > 0 || (Number.isFinite(totalNumber) && totalNumber > 0)) {
          endpoint = candidateEndpoint;
          first = rr;
          break;
        }
        continue;
      }
      lastError = sstr(rr && rr.msg) || ('接口返回 code=' + sstr(rr && rr.code));
    }
    if (!first && fallback) { endpoint = fallback.endpoint; first = fallback.rr; }
    if (!first) return { ok: false, error: '查询课程失败：' + (lastError || '接口返回失败') };
    const totalRaw = first.totalCount;
    const hasTotal = totalRaw !== undefined && totalRaw !== null && totalRaw !== '' && Number.isFinite(Number(totalRaw)) && Number(totalRaw) >= 0;
    const total = hasTotal ? Number(totalRaw) : 0;
    const pageCount = hasTotal ? Math.max(1, Math.min(MAXP, Math.ceil(total / PAGE) || 1)) : 1;
    const truncated = hasTotal && total > PAGE * MAXP;
    const pages = new Array(pageCount);
    const pageErrors = [];
    if (Array.isArray(first.dataList)) pages[0] = first.dataList;
    else { pages[0] = []; pageErrors.push({ page: 1, message: '返回的 dataList 不是数组' }); }
    let next = 1;
    async function worker() {
      while (next < pageCount) {
        const p = next++;
        try {
          const rr = await api(endpoint, { method: 'POST', form: { querySetting: settingFor(p) } });
          if (rr && sstr(rr.code) === '1') {
            if (Array.isArray(rr.dataList)) pages[p] = rr.dataList;
            else { pages[p] = []; pageErrors.push({ page: p + 1, message: '返回的 dataList 不是数组' }); }
          } else pageErrors.push({ page: p + 1, message: sstr(rr && rr.msg) || '接口返回失败' });
        } catch (e) { pageErrors.push({ page: p + 1, message: (e && e.message) || sstr(e) }); }
      }
    }
    const workers = [];
    for (let i = 0; i < Math.min(WORKERS, Math.max(0, pageCount - 1)); i++) workers.push(worker());
    await Promise.all(workers);
    let termHint = '';
    try {
      const text = (document.body && document.body.innerText ? document.body.innerText : '').slice(0, 20000);
      const m = /(\d{4}-\d{4}\s*学年\s*第?\s*[0-9一二]\s*学期)/.exec(text);
      if (m) termHint = m[1].replace(/\s+/g, ' ').trim();
    } catch (e) {}
    const contextBatches = batches.map((b) => ({
      ...b,
      campus: b.campus || currentCampus,
      campusName: b.campusName || ((b.campus || currentCampus) === currentCampus ? sstr(cc.name) : ''),
      isMajor: b.isMajor || (type === 'FXKC' ? '0' : '1'),
    }));
    return {
      ok: true, type, batchCode: bc, batchName: selectedBatch?.name || '',
      campus: campusCode, campusName: selectedBatch?.campusName || (campusCode === currentCampus ? sstr(cc.name) : ''),
      isMajor,
      beginTime: selectedBatch?.beginTime || '', endTime: selectedBatch?.endTime || '', serverTime,
      term: sstr(term), termHint,
      context: { batches: contextBatches, serverTime, canSelectALLKC: sstr(sys.canSelectALLKC), needBook: sstr(sys.needBook) },
      hasTotal, total, truncated, pageCount, pages, pageErrors, pageSize: PAGE, maxPages: MAXP, maxRows: PAGE * MAXP,
    };
  } catch (e) {
    return { ok: false, auth: !!(e && e.code === 'AUTH'), error: (e && e.message) || sstr(e) || '读取选课系统课程列表失败' };
  }
}

function idText(v) { return v === null || v === undefined ? '' : String(v).trim(); }
function truthy(v) { return v === true || v === 1 || v === '1' || v === 'true'; }
function boolOrNull(v) {
  if (typeof v === 'boolean') return v;
  const s = idText(v).toLowerCase();
  if (s === '1' || s === 'true') return true;
  if (s === '0' || s === 'false') return false;
  return null;
}
function amountFrom(record, keys) {
  for (const key of keys) {
    const value = record[key];
    if (value === undefined || value === null || value === '') continue;
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) return { value: n, known: true };
    return { value: null, known: false };
  }
  return { value: null, known: false };
}
function flattenItems(list, out) {
  (Array.isArray(list) ? list : []).forEach((it) => {
    if (!it || typeof it !== 'object') return;
    if (Array.isArray(it.tcList)) {
      it.tcList.forEach((tc) => {
        if (!tc || typeof tc !== 'object') return;
        const m = Object.assign({}, tc);
        ['courseNumber', 'courseName', 'teacherName', 'credit', 'courseNatureName', 'departmentName'].forEach((k) => {
          if (m[k] === undefined || m[k] === null || m[k] === '') m[k] = it[k];
        });
        out.push(m);
      });
    } else out.push(it);
  });
}

// 第一志愿人数和已选人数含义不同。只用完整结果中的唯一满员班跳过页面搜索。
function snipFullMatches(result, course) {
  if (!Array.isArray(result.rows) || !/^[0-9]+$/.test(String(result.total)) || Number(result.total) !== result.rows.length) return null;
  const rows = [];
  flattenItems(result.rows, rows);
  const matches = rows.filter(row => idText(row.teachingClassID ?? row.teachingClassId) === course.teachingClassId);
  if (matches.length !== 1) return null;
  const [row] = matches;
  if (idText(row.courseNumber) !== course.courseNumber || !idText(row.courseName) ||
      (row.campus && idText(row.campus) !== course.campus) ||
      (row.electiveBatchCode && idText(row.electiveBatchCode) !== course.batchCode) ||
      (row.batchCode && idText(row.batchCode) !== course.batchCode) ||
      (row.isMajor != null && idText(row.isMajor) !== course.isMajor) ||
      (row.term && idText(row.term) !== course.term) ||
      (row.teachingClassType && row.teachingClassType !== course.teachingClassType) ||
      truthy(row.hasTest) || row.testTeachingClassID || row.testTeachingClassId || row.testClasses?.length ||
      truthy(row.selected) || truthy(row.isChoose) || truthy(row.inQuene) || truthy(row.canSelect) ||
      !['0', 'false'].includes(idText(row.isConflict)) || !['', 'null'].includes(idText(row.conflictDesc))) return null;
  const capacity = idText(row.classCapacity);
  if (idText(row.isFull) !== '1' || !/^[1-9][0-9]*$/.test(capacity) || idText(row.numberOfSelected) !== capacity) return null;
  return [{ courseNumber: course.courseNumber, teachingClassId: course.teachingClassId, courseName: idText(row.courseName),
    capacityText: capacity + '/' + capacity, isFull: true, fullFlag: '1', choiceVisible: false, alreadySelected: false }];
}

function normalizeTestClasses(rawRow) {
  const list = Array.isArray(rawRow.testClasses) ? rawRow.testClasses : [];
  const out = [];
  list.forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const id = idText(item.testTeachingClassId !== undefined ? item.testTeachingClassId : (item.testTeachingClassID !== undefined ? item.testTeachingClassID : item.id));
    if (!ID_RE.test(id)) return;
    out.push({ testTeachingClassId: id, name: idText(item.name !== undefined ? item.name : item.testTeachingClassName) });
  });
  return out;
}

// 普通 Node 调用入口：用模块常量补齐分页参数，再交给可序列化的页内实现。
// 这样默认值只有模块常量这一份，页内函数里不再出现任何兜底数字。
function readCatalogInPage(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  return fetchCatalogPagesInPage({
    ...input,
    pageSize: input.pageSize || PAGE_SIZE,
    maxPages: input.maxPages || MAX_PAGES,
    concurrency: input.concurrency || CONCURRENCY,
  });
}

function buildCatalogFromPages(raw) {
  if (!raw || raw.ok !== true) return { ok: false, error: (raw && raw.error) || '读取选课系统课程列表失败' };
  const type = idText(raw.type).toUpperCase();
  const catalogCampus = idText(raw.campus);
  const catalogIsMajor = normalizeCourseIsMajor(idText(raw.isMajor), type);
  const rawBeginTime = idText(raw.beginTime);
  const rawEndTime = idText(raw.endTime);
  const rawServerTime = idText(raw.serverTime);
  const beginTime = normalizeTimeString(rawBeginTime) ? rawBeginTime : '';
  const endTime = normalizeTimeString(rawEndTime) ? rawEndTime : '';
  const serverTime = normalizeTimeString(rawServerTime) ? rawServerTime : '';
  const incomplete = [];
  // 上限以本次读取实际生效的参数为准，避免提示与实际页数口径不一致。
  const maxRows = Number(raw.maxRows) > 0 ? Number(raw.maxRows) : MAX_ROWS;
  (Array.isArray(raw.pageErrors) ? raw.pageErrors : []).forEach((e) => {
    if (e && e.page) incomplete.push('第 ' + e.page + ' 页查询失败：' + (e.message || '未知错误'));
    else if (e && e.message) incomplete.push('分页查询失败：' + e.message);
  });
  if (!raw.hasTotal) incomplete.push('服务端未返回 totalCount，无法确认分页完整性');
  if (raw.truncated) incomplete.push('结果超过单次上限 ' + maxRows + ' 条，已截断');
  const pages = Array.isArray(raw.pages) ? raw.pages : [];
  const batchCode = idText(raw.batchCode);
  const wrongBatch = row => [row?.batchCode, row?.electiveBatchCode].map(idText).some(code => code && code !== batchCode);
  const flattened = [];
  let rawItemCount = 0;
  let pagesWellFormed = pages.length > 0;
  for (const [index, page] of pages.entries()) {
    if (!Array.isArray(page)) {
      pagesWellFormed = false;
      if (page !== undefined && page !== null) incomplete.push('第 ' + (index + 1) + ' 页返回格式异常');
      continue;
    }
    if (page.some(row => wrongBatch(row) || (Array.isArray(row?.tcList) && row.tcList.some(wrongBatch)))) {
      return { ok: false, stage: 'batch', error: '课程或教学班与所选批次不符，请刷新批次后重试' };
    }
    rawItemCount += page.length;
    flattenItems(page, flattened);
  }
  const rows = [];
  const seen = new Set();
  let duplicates = 0;
  let skipped = 0;
  flattened.forEach((r) => {
    const courseNumber = idText(r.courseNumber);
    const teachingClassId = idText(r.teachingClassID !== undefined ? r.teachingClassID : (r.teachingClassId !== undefined ? r.teachingClassId : r.id));
    const testTeachingClassId = idText(r.testTeachingClassID !== undefined ? r.testTeachingClassID : r.testTeachingClassId);
    if (!ID_RE.test(courseNumber) || !ID_RE.test(teachingClassId) || (testTeachingClassId && !ID_RE.test(testTeachingClassId))) { skipped++; return; }
    const testClasses = normalizeTestClasses(r);
    const hasTest = truthy(r.hasTest) || !!testTeachingClassId || testClasses.length > 0;
    // 去重键与保存校验保持一致：课号 + 教学班 + 实验班，不含课名。
    const key = JSON.stringify([courseNumber, teachingClassId, testTeachingClassId]);
    if (seen.has(key)) { duplicates++; return; }
    seen.add(key);
    const qtype = idText(r.queryType) || type || 'TJKC';
    const submitType = qtype === 'FLQXKC' ? 'QXKC' : qtype;
    const creditValue = r.credit === undefined || r.credit === null || r.credit === '' ? null : Number(r.credit);
    const capacity = amountFrom(r, ['classCapacity', 'capacity']);
    const people = amountFrom(r, ['numberOfFirstVolunteer', 'numberOfSelected', 'selectedNumber', 'people']);
    rows.push({
      courseNumber,
      courseName: idText(r.courseName) || courseNumber,
      ...(idText(r.courseNatureName) ? { courseNatureName: idText(r.courseNatureName) } : {}),
      teachingClassId,
      testTeachingClassId,
      batchCode,
      campus: catalogCampus || idText(r.campus),
      isMajor: normalizeCourseIsMajor(idText(r.isMajor) || catalogIsMajor, type),
      teachingClassType: type || idText(r.teachingClassType) || 'TJKC',
      queryType: qtype,
      submitType,
      typeCode: idText(r.typeCode),
      teacherName: idText(r.teacherName),
      credit: Number.isFinite(creditValue) && creditValue >= 0 ? creditValue : null,
      teachingPlace: idText(r.teachingPlace),
      hasTest,
      testClasses,
      capacity: capacity.value, capacityKnown: capacity.known,
      people: people.value, peopleKnown: people.known,
      selected: truthy(r.selected) || truthy(r.isChoose),
      isConflict: truthy(r.isConflict),
      conflictDesc: idText(r.conflictDesc),
      canSelect: boolOrNull(r.canSelect),
      isFull: truthy(r.isFull),
      limitGender: idText(r.limitGender),
    });
  });
  if (duplicates > 0) incomplete.push('分页数据存在重复教学班（已去重 ' + duplicates + ' 行）');
  if (skipped > 0) incomplete.push('有 ' + skipped + ' 行缺少有效的课程号/教学班号/实验班号，已跳过');
  // Server totalCount counts the raw page entries. An entry may hold a tcList that expands
  // into several teaching classes, so rows.length alone is not comparable with totalCount.
  const rawCountMatches = raw.hasTotal === true && rawItemCount === raw.total;
  const lastPage = pages.length > 0 ? pages[pages.length - 1] : undefined;
  const endedShort = Array.isArray(lastPage) && lastPage.length < PAGE_SIZE;
  const rawItemsExceedTotal = raw.hasTotal === true && rawItemCount > raw.total;
  const rawFetchComplete = raw.hasTotal === true && pagesWellFormed
    && (rawCountMatches || (rawItemsExceedTotal && endedShort));
  if (raw.hasTotal && !raw.truncated && !rawFetchComplete) {
    incomplete.push('已读取 ' + rawItemCount + ' 条服务端记录（展开为 ' + rows.length + ' 个教学班），与服务端 totalCount ' + raw.total + ' 不一致或分页未证明结束');
  }
  const complete = incomplete.length === 0 && rawFetchComplete && raw.truncated !== true;
  const fetchedAt = raw.fetchedAt || new Date().toISOString();
  const term = idText(raw.term) || idText(raw.termHint) || '未识别学期';
  const catalog = {
    schemaVersion: 1, kind: 'course-catalog', fetchedAt,
    term, batchCode, batchName: idText(raw.batchName),
    teachingClassType: type || 'TJKC', typeName: TYPE_LABELS[type] || type || 'TJKC',
    campus: idText(raw.campus), campusName: idText(raw.campusName),
    isMajor: catalogIsMajor, beginTime, endTime, serverTime,
    source: 'live-read',
    complete, truncated: !!raw.truncated, incompleteReasons: incomplete,
    total: complete ? rows.length : (raw.hasTotal ? raw.total : rows.length),
    rows,
  };
  return { ok: true, catalog, batches: raw.context?.batches };
}

module.exports = { PAGE_SIZE, MAX_PAGES, MAX_ROWS, CONCURRENCY, KNOWN_TYPES, TYPE_LABELS, readContextInPage, readCatalogInPage, fetchCatalogPagesInPage, buildCatalogFromPages, snipFullMatches, readSelectionTimetableInPage, findTimetableRows, buildSelectionTimetableRows };

// 学校可将表头和课块分开渲染，按可见文字的坐标还原星期列和行。
function readSelectionTimetableInPage() {
  const clean = value => value.replace(/[\u200b\ufeff]/g, '').replace(/[－–—]/g, '-').trim();
  const body = document.body.innerText.trim();
  if (/^[{\[]/.test(body)) return { json: JSON.parse(body) };
  const text = clean(body);
  const term = text.match(/\d{4}\s*-\s*\d{4}\s*学年\s*第\s*[一二三123]\s*学期/)?.[0].replace(/\s/g, '');
  const fail = reason => ({ error: reason + '，已保留本地课表' });
  if (!term || !text.includes('课表')) return fail('未识别学校课表标题或学期');
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const headers = [];
  const parts = [];
  let bottom = Infinity;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const value = clean(node.data);
    if (!value) continue;
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (!rect.width || !rect.height || getComputedStyle(node.parentElement).visibility !== 'visible') continue;
    if (value.includes('未安排时间课程')) bottom = Math.min(bottom, rect.top);
    const day = value.match(/^(?:星期|周)\s*([一二三四五六日天])$/);
    const x = rect.left + rect.width / 2;
    if (day) {
      const cell = node.parentElement.closest('th,td');
      headers.push({ day: day[1], x, bounds: cell?.getBoundingClientRect(), y: rect.bottom });
    } else {
      parts.push({ value, x, y: rect.top + rect.height / 2, left: rect.left, element: node.parentElement });
    }
  }
  headers.sort((a, b) => a.x - b.x);
  if (!/^一二三四五六[日天]$/.test(headers.map(h => h.day).join(''))) return fail('未识别完整的周一至周日表头');
  const TIME_LINE = /^(\d[\d,，、\-\s]*周(?:[（(][单双]周?[)）])?)\s*第?(\d+)(?:\s*-\s*(\d+))?节$/;
  const mergeLines = list => {
    const lines = [];
    for (const [i, part] of list.entries()) {
      const sameLine = i && Math.abs(part.y - list[i - 1].y) < 2;
      const splitTime = /周(?:[（(][单双]周?[)）])?$/.test(lines.at(-1)) && /^第?\d+(?:\s*-\s*\d+)?节$/.test(part.value);
      if (sameLine || splitTime) lines[lines.length - 1] += part.value;
      else lines.push(part.value);
    }
    return lines;
  };
  const courses = new Map();
  for (const [column, { day, bounds, x, y }] of headers.entries()) {
    const gapBefore = column ? x - headers[column - 1].x : headers[1].x - x;
    const gapAfter = column < 6 ? headers[column + 1].x - x : gapBefore;
    const left = bounds?.left ?? x - gapBefore / 2;
    const right = bounds?.right ?? x + gapAfter / 2;
    const items = parts.filter(p => p.x >= left && p.x < right && p.y >= y && p.y < bottom);
    items.sort((a, b) => a.y - b.y || a.left - b.left);
    if (!items.length) continue;
    // 表格 td / 网格 article 本身是一个课块容器，内部可含多组完整课程；其他布局按单时段容器上溯。
    const inColumn = node => {
      const box = node?.getBoundingClientRect?.();
      return Boolean(box && box.width && box.height && box.left >= left - 2 && box.right <= right + 2);
    };
    const blockRoot = part => {
      const cell = part.element?.closest('td, article');
      if (cell && inColumn(cell)) return cell;
      let root = part.element || null;
      for (let parent = root?.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        if (!inColumn(parent)) break;
        const inside = items.filter(other => parent.contains(other.element));
        if (mergeLines(inside).filter(line => TIME_LINE.test(line)).length > 1) break;
        root = parent;
      }
      return root;
    };
    const blocks = new Map();
    for (const part of items) {
      const root = blockRoot(part);
      if (!blocks.has(root)) blocks.set(root, []);
      blocks.get(root).push(part);
    }
    for (const blockParts of blocks.values()) {
      const lines = mergeLines(blockParts);
      const times = [];
      for (const [index, line] of lines.entries()) {
        const time = line.match(TIME_LINE);
        if (time) times.push({ index, time });
      }
      if (!times.length || times[0].index !== 1) return fail('周' + day + '的课程名称或时段未识别');
      for (const [i, { index, time }] of times.entries()) {
        const label = lines[index - 1];
        const details = lines.slice(index + 1, times[i + 1] ? times[i + 1].index - 1 : lines.length);
        if (!label || details.length > 2 || (i && index - times[i - 1].index < 2)) return fail('周' + day + '的课块字段不完整');
        const row = courses.get(label) || {
          courseName: label.replace(/[-－]\d+(?:\[.*\])?$/, ''), teacherName: details[1] || '', term, places: [],
        };
        const periods = '第' + time[2] + '节' + (time[3] ? '-第' + time[3] + '节' : '');
        row.places.push([time[1], '星期' + day, periods, details[0]].filter(Boolean).join(' '));
        courses.set(label, row);
      }
    }
  }
  const pending = text.split(/未安排时间课程/)[1]?.trim();
  if (pending && !/^没有未安排时间的课表数据/.test(pending)) {
    for (const label of pending.split(/\n+/)) {
      const name = label.trim().match(/^(.+?)[-－]\d+(?:\[.*\])?$/);
      if (!name) return fail('未安排时间课程的格式未识别');
      if (!courses.has(label)) courses.set(label, { courseName: name[1], term, places: [] });
    }
  }
  if (!courses.size) return fail('学校课表中未找到课程');
  return { rows: [...courses.values()].map(({ places, ...row }) => ({ ...row, teachingPlace: places.join('；') })) };
}

const TIMETABLE_FIELDS = {
  batchCode: ['batchCode', 'electiveBatchCode'],
  courseNumber: ['courseNumber', 'courseCode', 'courseNo', 'kch', 'KCH'],
  teachingClassId: ['teachingClassId', 'teachingClassCode', 'jxbid', 'JXBID', 'classId', 'bhid'],
  testTeachingClassId: ['testTeachingClassId', 'sydbh', 'SYDBH'],
  courseName: ['courseName', 'kcm', 'KCM', 'name'],
  teacherName: ['teacherName', 'teacher', 'skjs', 'SKJS'],
  credits: ['credits', 'credit', 'xf', 'XF'],
  teachingPlace: ['teachingPlace', 'place', 'sksj', 'SKDD', 'skdd', 'classTime', 'time'],
  term: ['term', 'termCode', 'xnxq', 'XNXQ', 'xq', 'semester'],
};

function timetableField(row, keys) {
  for (const key of keys) {
    const value = row[key];
    if (value === null || value === undefined) continue;
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
}

// 只有一份完整的课程数组才能替换快照，拒绝分页残片和错误响应。
function findTimetableRows(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== 'object') return null;
  if (value.success === false || value.ok === false || value.error) return null;
  if (Array.isArray(value)) {
    return value.length && value.every(row => row && typeof row === 'object' &&
      (timetableField(row, TIMETABLE_FIELDS.courseNumber) || timetableField(row, TIMETABLE_FIELDS.teachingClassId))) ? value : null;
  }
  const metadata = [value, value.extParams].filter(Boolean);
  if (metadata.some(meta => (meta.hasMore !== undefined && meta.hasMore !== false) ||
      (meta.complete !== undefined && meta.complete !== true) ||
      (meta.truncated !== undefined && meta.truncated !== false))) return null;
  const totals = [value.total, value.totalCount, value.totalRows, value.extParams?.totalSize]
    .filter(total => total !== undefined);
  const validCount = count => (typeof count === 'string' || typeof count === 'number') &&
    /^\d+$/.test(String(count).trim()) && Number.isSafeInteger(Number(count));
  const countMatches = (count, expected) => validCount(count) && Number(count) === expected;
  let rows = null;
  for (const item of Object.values(value)) {
    const found = findTimetableRows(item, depth + 1);
    if (!found) continue;
    if (rows || totals.some(total => !countMatches(total, found.length))) return null;
    for (const { totalPages, pageNumber, pageSize } of metadata) {
      if (totalPages === undefined && pageNumber === undefined && pageSize === undefined) continue;
      if (!totals.length || (totalPages !== undefined && !countMatches(totalPages, 1)) ||
          (pageNumber !== undefined && !countMatches(pageNumber, 1)) ||
          (pageSize !== undefined && (!validCount(pageSize) || Number(pageSize) < found.length))) return null;
    }
    rows = found;
  }
  return rows;
}

function buildSelectionTimetableRows(rawRows, fallbackTerm = '') {
  const looks = (row) => Boolean(row) && typeof row === 'object' && !Array.isArray(row) &&
    Boolean(timetableField(row, TIMETABLE_FIELDS.courseNumber) || timetableField(row, TIMETABLE_FIELDS.courseName));
  return (Array.isArray(rawRows) ? rawRows : []).filter(looks).map((row) => ({
    ...(timetableField(row, TIMETABLE_FIELDS.batchCode) ? { batchCode: timetableField(row, TIMETABLE_FIELDS.batchCode) } : {}),
    courseNumber: timetableField(row, TIMETABLE_FIELDS.courseNumber),
    teachingClassId: timetableField(row, TIMETABLE_FIELDS.teachingClassId),
    testTeachingClassId: timetableField(row, TIMETABLE_FIELDS.testTeachingClassId),
    courseName: timetableField(row, TIMETABLE_FIELDS.courseName),
    teacherName: timetableField(row, TIMETABLE_FIELDS.teacherName),
    credits: timetableField(row, TIMETABLE_FIELDS.credits),
    teachingPlace: timetableField(row, TIMETABLE_FIELDS.teachingPlace),
    term: timetableField(row, TIMETABLE_FIELDS.term) || fallbackTerm || '',
  })).filter((row) => row.courseNumber || row.courseName);
}
