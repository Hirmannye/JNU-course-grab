'use strict';

// Direct in-page enrollment requests for the JNU selection system.
// These functions run inside the logged-in school page via Playwright page.evaluate().
// They only send the school's own official add form; token stays in sessionStorage.

async function submitVolunteerInPage(args) {
  const sstr = v => v === null || v === undefined ? '' : String(v);
  const a = args || {};
  const base = sstr(a.pathPrefix) || '/xsxkapp/sys/xsxkapp';
  let info = null;
  try { info = JSON.parse(sessionStorage.getItem('studentInfo') || 'null'); } catch (e) { info = null; }
  const token = sstr(sessionStorage.getItem('token'));
  if (!info || !info.code) return { stage: 'prepare', code: 'AUTH', auth: true, message: '未检测到选课系统登录会话，请先登录' };
  if (!token) return { stage: 'prepare', code: 'AUTH', auth: true, message: '尚未取得登录凭据，请完成登录' };
  let cc = {};
  try { cc = JSON.parse(sessionStorage.getItem('currentCampus') || '{}') || {}; } catch (e) { cc = {}; }
  const campus = sstr(a.campus).trim() || sstr(cc.code).trim() || sstr(info.campus).trim();
  if (!campus) {
    return { stage: 'prepare', code: 'CAMPUS_MISSING', manual: true, message: '缺少校区信息：任务、页面当前校区和学生信息均未提供校区，请重新读取批次上下文并确认校区后再提交' };
  }
  const data = {
    operationType: '1',
    studentCode: sstr(info.code),
    electiveBatchCode: sstr(a.batchCode),
    teachingClassId: sstr(a.teachingClassId),
    isMajor: a.isMajor === undefined || a.isMajor === null || a.isMajor === '' ? '1' : sstr(a.isMajor),
    campus,
    teachingClassType: sstr(a.teachingClassType),
  };
  if (sstr(a.needBook) === '1' || sstr(a.needBook) === '0') data.needBook = sstr(a.needBook);
  if (sstr(a.testTeachingClassId)) data.testTeachingClassID = sstr(a.testTeachingClassId);
  // 实测：XGXK 10/10 提交 chooseVolunteer="1"，TJKC 8/8 缺键；只在调用方明确给出时保留，不把目录 null 映射成空值。
  if (sstr(a.chooseVolunteer).trim()) data.chooseVolunteer = sstr(a.chooseVolunteer).trim();
  const addParam = JSON.stringify({ data });
  const timeoutMs = Math.max(200, Number(a.timeoutMs) || 1800);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(location.origin + base + '/elective/volunteer.do', {
      method: 'POST',
      headers: { token, language: sstr(sessionStorage.getItem('language')) || 'zh_cn', 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body: new URLSearchParams({ addParam }).toString(),
      credentials: 'include', cache: 'no-store', redirect: 'manual', signal: ctrl.signal,
    });
    if (res.type === 'opaqueredirect' || res.status === 0 || res.status === 302) {
      return { stage: 'submit', code: 'REDIRECT', message: '提交被重定向，等待只读核验' };
    }
    let obj;
    try { obj = JSON.parse(await res.text()); } catch (error) {
      if (error.name !== 'SyntaxError' && res.ok !== false) throw error;
    }
    const receiptMessage = obj?.msg ?? obj?.message ?? null;
    if (res.status === 401) return { stage: 'submit', code: '302', auth: true, message: '登录状态失效', receiptMessage };
    if (res.status === 429) {
      const delay = res.headers?.get('Retry-After');
      const seconds = Number(delay) || Math.ceil((Date.parse(delay) - Date.now()) / 1000);
      return { stage: 'submit', code: '429', receiptMessage, message: '请求过于频繁' + (seconds > 0 ? '，请等待 ' + seconds + ' 秒' : '') };
    }
    if (res.ok === false) return { stage: 'submit', code: 'NETWORK', message: '提交返回 HTTP ' + res.status, receiptMessage };
    if (obj === undefined) return { stage: 'submit', code: 'BAD_JSON', message: '接口返回非 JSON（HTTP ' + res.status + '）' };
    if (obj?.loginURL) return { stage: 'submit', code: '302', auth: true, message: '请重新登录', receiptMessage };
    return { stage: 'submit', code: sstr(obj?.code), message: sstr(receiptMessage) };
  } catch (e) {
    if (e && e.name === 'AbortError') return { stage: 'submit', code: 'TIMEOUT', message: '请求超时：选课服务器无响应' };
    return { stage: 'submit', code: 'NETWORK', message: '网络错误：' + ((e && e.message) || sstr(e)) };
  } finally { clearTimeout(timer); }
}

async function readStudentStatusInPage(args) {
  const sstr = v => v === null || v === undefined ? '' : String(v);
  const a = args || {};
  const base = sstr(a.pathPrefix) || '/xsxkapp/sys/xsxkapp';
  let info = null;
  try { info = JSON.parse(sessionStorage.getItem('studentInfo') || 'null'); } catch (e) { info = null; }
  const token = sstr(sessionStorage.getItem('token'));
  if (!info || !info.code || !token) return { ok: false, auth: true, code: '302', message: '登录会话不可用', receiptMessage: null };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(300, Number(a.timeoutMs) || 2000));
  try {
    const res = await fetch(location.origin + base + '/elective/studentstatus.do', {
      method: 'POST',
      headers: { token, language: sstr(sessionStorage.getItem('language')) || 'zh_cn', 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body: new URLSearchParams({ studentCode: sstr(info.code) }).toString(),
      credentials: 'include', cache: 'no-store', redirect: 'manual', signal: ctrl.signal,
    });
    if (res.type === 'opaqueredirect' || res.status === 0 || res.status === 302) return { ok: false, auth: true, code: '302', message: '登录状态失效', receiptMessage: null };
    let obj;
    try { obj = JSON.parse(await res.text()); } catch (error) {
      if (error.name !== 'SyntaxError' && res.ok !== false) throw error;
    }
    const receiptMessage = obj?.msg ?? obj?.message ?? null;
    if (res.status === 401) return { ok: false, auth: true, code: '302', message: '登录状态失效', receiptMessage };
    if (res.status === 429) {
      const delay = res.headers?.get('Retry-After');
      const retryAfterMs = Number(delay) * 1000 || Date.parse(delay) - Date.now();
      return { ok: false, code: '429', retryAfterMs: retryAfterMs > 0 ? retryAfterMs : 0, message: '队列查询限流', receiptMessage };
    }
    if (res.ok === false) return { ok: false, code: 'NETWORK', message: '队列查询返回 HTTP ' + res.status, receiptMessage };
    if (obj === undefined) return { ok: false, code: 'BAD_JSON', message: '接口返回非 JSON' };
    const code = sstr(obj?.code);
    return { ok: true, code, message: sstr(receiptMessage), queueState: code === '0' ? 'pending' : (code === '1' ? 'finished' : (code === '-1' ? 'failed' : 'unknown')) };
  } catch (e) {
    return { ok: false, code: e && e.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK', message: (e && e.message) || '状态查询失败' };
  } finally { clearTimeout(timer); }
}

// 退选：按脱敏样本使用 GET deleteVolunteer.do，query 仅 timestamp + deleteParam。
// deleteParam 内 data 仅 operationType='2'、studentCode、electiveBatchCode、teachingClassId、isMajor。
// 样本未证实 isMajor 的具体值：调用方必须给出可信值，缺失时返回 ISMAJOR_MISSING，不猜默认。
async function deleteVolunteerInPage(args) {
  const sstr = v => v === null || v === undefined ? '' : String(v);
  const a = args || {};
  const base = sstr(a.pathPrefix) || '/xsxkapp/sys/xsxkapp';
  let info = null;
  try { info = JSON.parse(sessionStorage.getItem('studentInfo') || 'null'); } catch (e) { info = null; }
  const token = sstr(sessionStorage.getItem('token'));
  if (!info || !info.code) return { stage: 'withdraw', ok: false, code: 'AUTH', auth: true, message: '未检测到选课系统登录会话，请先登录' };
  if (!token) return { stage: 'withdraw', ok: false, code: 'AUTH', auth: true, message: '尚未取得登录凭据，请完成登录' };
  const isMajor = sstr(a.isMajor).trim();
  if (!isMajor) {
    return { stage: 'withdraw', ok: false, code: 'ISMAJOR_MISSING', manual: true, message: '缺少主辅修标记（isMajor），样本未证实默认值，请核对原课批次后再退选' };
  }
  const data = {
    operationType: '2',
    studentCode: sstr(info.code),
    electiveBatchCode: sstr(a.batchCode),
    teachingClassId: sstr(a.teachingClassId),
    isMajor,
  };
  const deleteParam = JSON.stringify({ data });
  const qs = new URLSearchParams({ timestamp: String(Date.now()), deleteParam });
  const timeoutMs = Math.max(200, Number(a.timeoutMs) || 1800);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(location.origin + base + '/elective/deleteVolunteer.do?' + qs.toString(), {
      method: 'GET',
      headers: { token, language: sstr(sessionStorage.getItem('language')) || 'zh_cn', 'X-Requested-With': 'XMLHttpRequest' },
      credentials: 'include', cache: 'no-store', redirect: 'manual', signal: ctrl.signal,
    });
    if (res.type === 'opaqueredirect' || res.status === 0 || res.status === 302) {
      return { stage: 'withdraw', ok: false, code: 'REDIRECT', uncertain: true, message: '退选请求被重定向，需只读核验' };
    }
    let obj;
    try { obj = JSON.parse(await res.text()); } catch (error) {
      if (error.name !== 'SyntaxError' && res.ok !== false) throw error;
    }
    const receiptMessage = obj?.msg ?? obj?.message ?? null;
    if (res.status === 401) return { stage: 'withdraw', ok: false, code: '302', auth: true, message: '登录状态失效', receiptMessage };
    if (res.status === 429) {
      const delay = res.headers?.get('Retry-After');
      const seconds = Number(delay) || Math.ceil((Date.parse(delay) - Date.now()) / 1000);
      return { stage: 'withdraw', ok: false, code: '429', receiptMessage, retryAfterMs: seconds > 0 ? seconds * 1000 : 0, message: '请求过于频繁' + (seconds > 0 ? '，请等待 ' + seconds + ' 秒' : '') };
    }
    if (res.ok === false) return { stage: 'withdraw', ok: false, code: 'NETWORK', message: '退选返回 HTTP ' + res.status, receiptMessage };
    if (obj === undefined) return { stage: 'withdraw', ok: false, code: 'BAD_JSON', message: '退选接口返回非 JSON（HTTP ' + res.status + '）' };
    if (obj?.loginURL) return { stage: 'withdraw', ok: false, code: '302', auth: true, message: '请重新登录', receiptMessage };
    const code = sstr(obj?.code);
    return { stage: 'withdraw', ok: code === '1', code, message: sstr(receiptMessage), receiptMessage };
  } catch (e) {
    if (e && e.name === 'AbortError') return { stage: 'withdraw', ok: false, code: 'TIMEOUT', uncertain: true, message: '退选请求超时：结果未知，需只读核验，禁止重复退选' };
    return { stage: 'withdraw', ok: false, code: 'NETWORK', uncertain: true, message: '退选网络错误：' + ((e && e.message) || sstr(e)) };
  } finally { clearTimeout(timer); }
}

module.exports = { submitVolunteerInPage, readStudentStatusInPage, deleteVolunteerInPage };
