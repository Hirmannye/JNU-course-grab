const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { Store, LEGACY_MODES, normalizeSettingNames, parseGrabActionGap, validCreditSettings, upsertTermCreditLimit } = require('./store');
const { storedTaskMode, TERMINAL_TASK_STATUSES, MAX_FALLBACKS, fallbackPlanError, targetGroups, sameTerm, modeSwitchGroup } = require('../public/lib/course-rules');
const { CourseAgent } = require('./course-agent');
const profileModel = require('./profile');
const { createLibrary, instant, requireValue } = require('./plan-library');
const { validateCatalog } = require('./catalog-schema');
const { refreshTasksFromCatalog, inspectTasksFromCatalog } = require('./catalog-refresh');
const { parseExportedBuffer } = require('./grade-history');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 3210);
const RUNTIME_DIR = process.env.JNU_RUNTIME_DIR || path.join(ROOT, 'runtime');
const store = new Store(path.join(RUNTIME_DIR, 'state.json'));
const library = createLibrary(store);
const clients = new Set();
const MAX_SSE_BACKLOG_BYTES = 1024 * 1024;
const logs = [];

function profilePublic(profile) {
  if (!profile) return null;
  const copy = JSON.parse(JSON.stringify(profile));
  copy.maskedAccountId = profileModel.maskAccountId(profile.accountId);
  return copy;
}

function fullStatePayload() {
  return {
    ...agent.publicState(),
    ...library.state(),
    appearance: store.appearance,
    hideDefaultWorkspace: store.hideDefaultWorkspace,
    activeProfileId: store.activeProfileId,
    profile: profilePublic(store.profile),
    profiles: store.listProfiles(),
  };
}

function broadcast(event, payload) {
  if (event === 'log') {
    logs.unshift(payload);
    if (logs.length > 200) logs.length = 200;
  }
  if (!clients.size) return;
  let data = payload;
  if (event === 'state') {
    data = {
      ...payload,
      ...library.state(),
      appearance: store.appearance,
      hideDefaultWorkspace: store.hideDefaultWorkspace,
      activeProfileId: store.activeProfileId,
      profile: profilePublic(store.profile),
      profiles: store.listProfiles(),
    };
  }
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const response of clients) {
    // EventSource 重连时会拿到最新状态。允许单帧大快照先排空。
    if (response.writableLength >= MAX_SSE_BACKLOG_BYTES) {
      clients.delete(response);
      response.destroy();
      continue;
    }
    response.write(frame);
  }
}

const agent = new CourseAgent({
  store,
  profileDir: path.join(RUNTIME_DIR, 'browser-profile'),
  emit: broadcast,
});

const app = express();
app.disable('x-powered-by');
app.use((_request, response, next) => {
  response.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'");
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use('/api/catalogs', express.json({ limit: '12mb' }));
// 成绩表导入的 base64 远大于全局 512kb，必须按路径先挂更大的解析器，否则会被全局限制直接 413。
app.use('/api/grade-history/import', express.json({ limit: '28mb' }));
app.use(express.json({ limit: '512kb' }));
app.get('/icon.png', (_request, response) => {
  response.setHeader('Cache-Control', 'public, max-age=3600');
  response.sendFile(path.join(ROOT, 'build', 'icon.png'));
});
app.use(express.static(path.join(ROOT, 'public')));

app.use('/api', (request, response, next) => {
  const origin = request.get('origin');
  if (!origin) return next();
  try {
    const url = new URL(origin);
    if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.host === request.get('host')) return next();
  } catch (_) {}
  return response.status(403).json({ error: '拒绝来自外部网页的本地控制请求' });
});

function sendState(response) {
  response.json({ ...fullStatePayload(), logs });
}

function sendResultError(response, result) {
  const status = Number.isInteger(result && result.status) ? result.status : 400;
  const errors = result && Array.isArray(result.errors) && result.errors.length ? result.errors : [result && result.error || '请求失败'];
  response.status(status).json({ error: errors.join('；'), errors });
}

async function ensureStoppedForSwitch() {
  if (agent.runtime.running || agent.loopPromise || agent.launchingBrowser || agent.context || agent.page) {
    await agent.stop();
  }
  if (agent.runtime.running || agent.loopPromise || agent.launchingBrowser || agent.context || agent.page) {
    const error = new Error('旧任务尚未停止，无法切换档案');
    error.statusCode = 409;
    throw error;
  }
}

async function switchProfile(profileId) {
  const targetId = (profileId === undefined || profileId === null || profileId === 'default') ? null : profileId;
  if (targetId !== null && !profileModel.UUID_RE.test(String(targetId))) {
    const error = new Error('profileId 必须是 UUID 或 default');
    error.statusCode = 400;
    throw error;
  }
  if (targetId !== null && !store.getProfile(targetId)) {
    const error = new Error(`档案不存在: ${targetId}`);
    error.statusCode = 404;
    throw error;
  }
  const changed = targetId !== store.activeProfileId;
  if (changed) {
    await ensureStoppedForSwitch();
    store.activateProfile(targetId);
    logs.length = 0;
    agent.runtime.lastCheckAt = null;
    agent.knownSelectedRows = [];
    restoreAppointment();
  }
  return { changed };
}

function applyPause(course) {
  if (course.status !== 'paused') {
    course.pausedFromStatus = course.status;
    course.status = 'paused';
  }
  course.nextCheckAt = 0;
}

function applyResume(course) {
  if (course.status !== 'paused' && course.status !== 'manual') return;
  delete course.capacityRejected;
  delete course.fallbackConflict;
  delete course.groupCompleted;
  const startMs = course.mode === 'grab' && course.startAt ? new Date(course.startAt).getTime() : NaN;
  if (Number.isFinite(startMs) && startMs > Date.now()) {
    course.status = 'scheduled';
    course.nextCheckAt = startMs;
  } else {
    course.status = 'queued';
    course.nextCheckAt = 0;
  }
  delete course.pausedFromStatus;
}

function pendingResult(item) {
  return item.pendingVerification || item.verifyBeforeRetry || item.submissionInFlight || item.needsVerification;
}

function groupBusy(course) {
  if (course.replacement?.review) return true;
  if (!course.fallbackFor && !course.fallbackIds?.length) return false;
  const group = course.fallbackFor || course.id;
  return store.state.courses.some(item => item !== course && (item.fallbackFor || item.id) === group && pendingResult(item));
}

function includesWholeGroups(selected) {
  return store.state.courses.every(item => {
    const included = selected.has(item.id);
    if (item.fallbackFor && selected.has(item.fallbackFor) !== included) return false;
    return !item.fallbackIds?.some(id => selected.has(id) !== included);
  });
}

function mutateCourses(ids, action) {
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(id => typeof id === 'string' && id.trim())) {
    return { ok: false, status: 400, error: 'ids 必须是非空字符串数组' };
  }
  if (!['delete', 'pause', 'resume'].includes(action)) {
    return { ok: false, status: 400, error: 'action 必须为 delete / pause / resume' };
  }
  const unique = [...new Set(ids)];
  const present = new Set(store.state.courses.map(item => item.id));
  const missingIds = unique.filter(id => !present.has(id));
  if (missingIds.length) {
    return { ok: false, status: 404, error: '部分任务不存在，未修改任何任务', missingIds };
  }
  const previous = store.state.courses;
  const idSet = new Set(unique);
  if (action === 'delete' && previous.some(item => idSet.has(item.id) && item.replacement)) {
    return { ok: false, status: 409, error: '请先解除替换型蹲课再删除任务' };
  }
  if (action === 'resume' && previous.some(item => idSet.has(item.id) && groupBusy(item))) {
    return { ok: false, status: 409, error: '请先核验组内任务结果' };
  }
  const backups = new Map(previous.map(item => [item.id, JSON.parse(JSON.stringify(item))]));
  if (action === 'delete') {
    if (!includesWholeGroups(idSet)) {
      return { ok: false, status: 409, error: '请展开并勾选首选及其全部备选，或先解除分组再单独删除' };
    }
    if (previous.some(item => idSet.has(item.id) && (item.submissionInFlight ||
        ((item.creditPending || item.fallbackFor || item.fallbackIds?.length) && pendingResult(item))))) {
      return { ok: false, status: 409, error: '请先核验提交结果再删除任务' };
    }
    store.state.courses = previous.filter(item => !idSet.has(item.id));
  } else {
    for (const course of previous) {
      if (!idSet.has(course.id)) continue;
      if (action === 'pause') applyPause(course);
      else applyResume(course);
    }
  }
  try {
    store.save();
  } catch (error) {
    if (action === 'delete') store.state.courses = previous;
    else {
      for (const course of previous) {
        if (!idSet.has(course.id)) continue;
        const backup = backups.get(course.id);
        for (const key of Object.keys(course)) delete course[key];
        Object.assign(course, backup);
      }
    }
    throw error;
  }
  broadcast('state', agent.publicState());
  return { ok: true };
}

function parseModeInput(request) {
  const raw = request.query && request.query.mode !== undefined
    ? request.query.mode
    : (request.body && request.body.mode);
  if (raw === undefined || raw === null || raw === '') return null;
  const mode = storedTaskMode(raw);
  requireValue(mode, 'mode 必须是 snip 或 grab');
  return mode;
}

function applyCourseMode(course, body) {
  const mode = storedTaskMode(body.mode);
  requireValue(mode, 'mode 必须是 snip 或 grab');
  delete course.securedWatch;
  delete course.securedRank;
  delete course.securedPlan;
  delete course.capacityRejected;
  delete course.groupCompleted;
  if (mode === 'grab') {
    if (!String(course.teachingClassId || '').trim()) {
      throw Object.assign(new Error('切换为抢课必须已有具体教学班号'), { statusCode: 400 });
    }
    const rawStart = body.startAt !== undefined ? String(body.startAt || '').trim() : String(course.startAt || '').trim();
    const start = rawStart ? new Date(rawStart) : null;
    if (!start || Number.isNaN(start.getTime())) {
      throw Object.assign(new Error('切换为抢课必须提供有效的 startAt'), { statusCode: 400 });
    }
    const startMs = start.getTime();
    course.mode = 'grab';
    course.startAt = start.toISOString();
    if (course.status !== 'paused' && !course.pendingVerification && course.status !== 'pending-verification') {
      course.status = startMs > Date.now() ? 'scheduled' : 'queued';
      course.nextCheckAt = startMs;
    }
  } else {
    course.mode = 'snip';
    course.startAt = null;
    if (course.status !== 'paused' && !course.pendingVerification && course.status !== 'pending-verification') {
      course.status = 'queued';
      course.nextCheckAt = 0;
    }
  }
  return course;
}

function batchResponse(response, result) {
  if (result.ok) return sendState(response);
  response.status(result.status).json({ error: result.error, ...(result.missingIds ? { missingIds: result.missingIds } : {}) });
}

app.get('/api/state', (_request, response) => sendState(response));

app.put('/api/appearance', (request, response) => {
  requireValue(store.saveAppearance(request.body), '请检查外框色号及调色范围');
  response.json(store.appearance);
});

app.get('/api/events', (request, response) => {
  response.setHeader('Content-Type', 'text/event-stream');
  response.setHeader('Cache-Control', 'no-cache');
  response.setHeader('Connection', 'keep-alive');
  response.flushHeaders();
  clients.add(response);
  response.write(`event: state\ndata: ${JSON.stringify(fullStatePayload())}\n\n`);
  request.on('close', () => clients.delete(response));
});

const COURSE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function buildTask(body) {
  if (!body || typeof body !== 'object') {
    throw Object.assign(new Error('任务必须为对象'), { statusCode: 400 });
  }
  if (typeof body.courseNumber !== 'string') {
    throw Object.assign(new Error('课程号必须是 1–64 位字符串（按字符串保留前导零）'), { statusCode: 400 });
  }
  if (body.teachingClassId !== undefined && body.teachingClassId !== null && typeof body.teachingClassId !== 'string') {
    throw Object.assign(new Error('教学班号必须是字符串（按字符串保留前导零）'), { statusCode: 400 });
  }
  const courseNumber = body.courseNumber.trim();
  const teachingClassId = typeof body.teachingClassId === 'string' ? body.teachingClassId.trim() : '';
  const mode = storedTaskMode(body.mode);
  if (!mode) {
    throw Object.assign(new Error('任务模式必须是蹲课或抢课'), { statusCode: 400 });
  }
  const startAtInput = String(body.startAt || '').trim();
  const startAt = mode === 'grab' && startAtInput ? new Date(startAtInput) : null;
  if (!COURSE_ID_RE.test(courseNumber)) {
    throw Object.assign(new Error('课程号应为 1–64 位字母、数字、下划线或短横线'), { statusCode: 400 });
  }
  if (teachingClassId && !COURSE_ID_RE.test(teachingClassId)) {
    throw Object.assign(new Error('教学班号格式不正确（1–64 位字母、数字、下划线或短横线）'), { statusCode: 400 });
  }
  if (mode === 'grab' && !teachingClassId) {
    throw Object.assign(new Error('抢课任务必须同时填写课程号和教学班号'), { statusCode: 400 });
  }
  if (mode === 'grab' && (!startAt || Number.isNaN(startAt.getTime()))) {
    throw Object.assign(new Error('抢课任务必须设置有效的启动时间'), { statusCode: 400 });
  }
  if (body.testTeachingClassId !== undefined && typeof body.testTeachingClassId !== 'string') {
    throw Object.assign(new Error('实验班号必须是字符串'), { statusCode: 400 });
  }
  const testTeachingClassId = (body.testTeachingClassId || '').trim();
  if (testTeachingClassId && !COURSE_ID_RE.test(testTeachingClassId)) {
    throw Object.assign(new Error('实验班号格式不正确（1–64 位字母、数字、下划线或短横线）'), { statusCode: 400 });
  }
  const optionalStrings = ['term', 'batchCode', 'courseName', 'teacher', 'place', 'teachingClassType', 'queryType', 'submitType', 'typeCode', 'campus', 'isMajor', 'beginTime', 'endTime', 'serverTime'];
  for (const key of optionalStrings) {
    if (body[key] !== undefined && typeof body[key] !== 'string') {
      throw Object.assign(new Error(`${key} 必须是字符串`), { statusCode: 400 });
    }
  }
  const optionalBooleans = ['confirmed', 'timeUnparseable', 'dryRun', 'hasTest', 'catalogComplete', 'catalogConfirmed'];
  for (const key of optionalBooleans) {
    if (body[key] !== undefined && typeof body[key] !== 'boolean') {
      throw Object.assign(new Error(`${key} 必须是布尔值`), { statusCode: 400 });
    }
  }
  let maxAttempts;
  if (body.maxAttempts !== undefined) {
    maxAttempts = Number(body.maxAttempts);
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) {
      throw Object.assign(new Error('maxAttempts 必须是 1–100 的整数'), { statusCode: 400 });
    }
  }
  const scheduled = mode === 'grab' && startAt.getTime() > Date.now();
  const task = {
    id: crypto.randomUUID(),
    courseNumber,
    teachingClassId,
    mode,
    startAt: startAt ? startAt.toISOString() : null,
    status: scheduled ? 'scheduled' : 'queued',
    createdAt: new Date().toISOString(),
    nextCheckAt: startAt ? startAt.getTime() : 0,
    lastResult: null,
    lastError: null,
    testTeachingClassId,
  };
  for (const key of optionalStrings) {
    if (typeof body[key] === 'string') task[key] = body[key];
  }
  for (const key of optionalBooleans) {
    if (typeof body[key] === 'boolean') task[key] = body[key];
  }
  if (testTeachingClassId) task.hasTest = true;
  if (body.credit !== undefined) {
    requireValue(Number.isFinite(body.credit) && body.credit > 0, '学分必须为正数');
    task.credit = body.credit;
  }
  if (task.place) task.teachingPlace = task.place;
  if (body.order !== undefined) {
    requireValue(Number.isSafeInteger(body.order) && body.order >= 1 && body.order <= 100000, 'order 必须为 1–100000 的整数');
    task.order = body.order;
  }
  if (body.presetId !== undefined) {
    requireValue(typeof body.presetId === 'string' && profileModel.UUID_RE.test(body.presetId), 'presetId 必须是 UUID');
    task.presetId = body.presetId;
  }
  if (maxAttempts !== undefined) task.maxAttempts = maxAttempts;
  return task;
}

function addCourses(request, response) {
  const body = request.body || {};
  const batch = request.path.endsWith('/batch-add');
  if ((batch || body.profileId !== undefined) && body.profileId !== store.activeProfileId) {
    return response.status(409).json({ error: '档案已切换，请重新核对目标' });
  }
  const items = batch ? body.tasks : [body];
  if (!Array.isArray(items) || !items.length) {
    return response.status(400).json({ error: '请选择要加入的教学班' });
  }
  const tasks = items.map(buildTask);
  // 应用预设/加任务时按最新目录回填课程号与课程名（学校改号/改名后不再沿用旧值）。
  const refreshed = refreshTasksFromCatalog(tasks, path.join(store.profilesDir, String(store.activeProfileId || ''), 'catalogs'));
  if (refreshed.length) agent.log('info', '已按最新目录回填 ' + refreshed.length + ' 项课程号/课程名：' + refreshed.slice(0, 3).map(item => (item.from || '(空)') + '→' + item.to).join('、') + (refreshed.length > 3 ? ' 等' : ''));
  // 预设整组：抢课组绑定备选；蹲课组按替换型蹲课绑定顺位（需本人确认，沿用 fallbackForOrder 的顺序）。
  const replacementGroups = [];
  if (items.some(item => item.fallbackForOrder !== undefined)) {
    // 共享规则统一校验：同组同模式、首选在前、备选紧跟、不嵌套、不重复班号、替换组同批次同学期。
    const groupError = fallbackPlanError(items);
    requireValue(!groupError, groupError);
    let offset = 0;
    for (const group of targetGroups(items)) {
      const members = tasks.slice(offset, offset + group.length);
      if (members.length > 1 && members.every(item => item.mode === 'snip')) {
        requireValue(body.confirmReplacement === true && store.profile?.accountId,
          '整组替换蹲课需要本人确认替换顺序与退课范围', 409);
        replacementGroups.push(members);
      } else if (members.length > 1) {
        assignFallbacks(members[0], members.slice(1).map(item => item.id), members);
      }
      offset += group.length;
    }
  }
  // 放在写入 state 之前：任何一组不满足学期/批次/班号/冲突条件时整批失败，不留半套任务。
  for (const members of replacementGroups) {
    bindReplacement(members, null);
    for (const item of members) { delete item.fallbackForOrder; delete item.fallbackFor; }
  }
  const previous = store.state.courses;
  store.state.courses = previous.concat(tasks);
  try {
    store.save();
  } catch (error) {
    store.state.courses = previous;
    throw error;
  }
  broadcast('state', agent.publicState());
  sendState(response);
}

app.post('/api/courses', addCourses);
app.post('/api/courses/batch-add', addCourses);

app.post('/api/courses/batch-delete', (request, response) => {
  batchResponse(response, mutateCourses(request.body && request.body.ids, 'delete'));
});

app.post('/api/courses/replacement-confirm', (request, response) => {
  requireValue(agent.confirmReplacement(request.body || {}), '替换确认已失效，请核对当前档案和任务', 409);
  sendState(response);
});

app.post('/api/courses/replacement', (request, response) => {
  const { profileId, ids, original, confirm, remove } = request.body || {};
  requireValue(profileId && profileId === store.activeProfileId, '请核对当前档案', 409);
  requireValue(!agent.schedulerBusy, '请先停止任务再调整替换关系', 409);
  requireValue(Array.isArray(ids) && ids.length && new Set(ids).size === ids.length, '请按优先顺序勾选不同的任务');
  const tasks = store.state.courses;
  const members = ids.map(id => tasks.find(item => item.id === id));
  requireValue(members.every(item => item?.mode === 'snip' && !item.fallbackFor && !item.fallbackIds?.length), '请勾选独立蹲课任务');
  requireValue(!members.some(pendingResult), '请先核验提交结果', 409);
  const backups = members.map(item => ({ ...item }));
  if (remove === true) {
    const group = members[0].replacement?.group;
    requireValue(group && members.every(item => item.replacement?.group === group) &&
      tasks.filter(item => item.replacement?.group === group).length === ids.length, '请核对完整替换组', 409);
    for (const item of members) {
      delete item.replacement;
      delete item.securedWatch;
      delete item.securedRank;
    }
  } else {
    requireValue(confirm === true && store.profile?.accountId, '请本人确认替换顺序与退课范围');
    bindReplacement(members, original);
  }
  try { store.save(); } catch (error) {
    members.forEach((item, index) => restoreCourse(item, backups[index]));
    throw error;
  }
  broadcast('state', agent.publicState());
  sendState(response);
});

function bindReplacement(members, original) {
  const { term, batchCode } = members[0];
  requireValue(term && batchCode && members.every(item => !item.replacement && item.batchCode === batchCode &&
    (item.term === term || sameTerm(item.term, term)) && item.teachingClassId && (!item.hasTest || item.testTeachingClassId)),
  '请勾选同一学期、同一批次且已指定班号的未分组任务');
  const selected = agent.publicState().selectedCourses.filter(row => row.batchCode === batchCode);
  const anchor = original && agent.findExactResultRow(original, selected);
  requireValue(original ? anchor && original.batchCode === batchCode && original.courseNumber === anchor.courseNumber &&
    (anchor.term === term || sameTerm(anchor.term, term)) : members.length > 1, '请同步同批次原课，或选择至少两个候选');
  const targets = anchor ? [...members, anchor] : members;
  requireValue(new Set(targets.map(item => item.teachingClassId)).size === targets.length &&
    !members.some(item => agent.findExactResultRow(item, selected)), '候选教学班重复或已经选上');
  requireValue(!store.state.courses.some(item => item.replacement && item.batchCode === batchCode && targets.some(target =>
    target.teachingClassId === item.teachingClassId || target.teachingClassId === item.replacement.original?.teachingClassId)), '教学班已有替换关系');
  const group = crypto.randomUUID();
  members.forEach((item, index) => {
    item.replacement = { group, rank: index + 1, original: anchor || null, accountId: store.profile.accountId };
  });
}

app.post('/api/courses/reorder', (request, response) => {
  const body = request.body && typeof request.body === 'object' ? request.body : {};
  requireValue(body.profileId === undefined || body.profileId === store.activeProfileId, '档案已切换，请重新核对目标', 409);
  const ids = body.ids;
  requireValue(Array.isArray(ids) && ids.length > 0 && ids.every(id => typeof id === 'string'), 'ids 必须为非空字符串数组');
  requireValue(new Set(ids).size === ids.length, 'ids 不能重复');
  const current = new Set(store.state.courses.map(task => task.id));
  requireValue(ids.every(id => current.has(id)), '任务已变化，请刷新后重试', 409);
  ids.forEach((id, index) => { const task = store.state.courses.find(item => item.id === id); if (task) task.order = index + 1; });
  // 替换组内换顺位：按提交顺序重排 replacement.rank，组与已确认原课保持不变。
  const replacementGroups = new Map();
  for (const id of ids) {
    const task = store.state.courses.find(item => item.id === id);
    if (!task || !task.replacement || !task.replacement.group) continue;
    const key = task.replacement.group;
    if (!replacementGroups.has(key)) replacementGroups.set(key, []);
    replacementGroups.get(key).push(task);
  }
  for (const members of replacementGroups.values()) {
    if (members.length < 2) continue;
    members.forEach((task, index) => { task.replacement.rank = index + 1; });
  }
  // 抢课组内换备选顺位：按提交顺序重写 fallbackIds 与 fallbackRank，只在整组齐全时生效。
  const grabGroups = new Map();
  for (const id of ids) {
    const task = store.state.courses.find(item => item.id === id);
    if (!task) continue;
    const primaryId = task.fallbackFor || ((task.fallbackIds || []).length ? task.id : null);
    if (!primaryId) continue;
    if (!grabGroups.has(primaryId)) grabGroups.set(primaryId, []);
    if (task.id !== primaryId) grabGroups.get(primaryId).push(task);
  }
  for (const [primaryId, children] of grabGroups) {
    const primary = store.state.courses.find(item => item.id === primaryId);
    const current = (primary && primary.fallbackIds) || [];
    if (!primary || !children.length || current.length !== children.length) continue;
    if (!children.every(item => current.includes(item.id))) continue;
    primary.fallbackIds = children.map(item => item.id);
    children.forEach((item, index) => { item.fallbackFor = primaryId; item.fallbackRank = index + 1; });
  }
  store.save();
  broadcast('state', agent.publicState());
  sendState(response);
});

// 任务与最新目录的课程号/课名一致性检查（只读）：旧课程号会在学校搜索/点击阶段匹配不到班级。
app.get('/api/courses/catalog-check', (request, response) => {
  const asked = request.query && request.query.profileId;
  requireValue(asked === undefined || asked === '' || asked === store.activeProfileId, '请核对当前档案', 409);
  const dir = path.join(store.profilesDir, String(store.activeProfileId || ''), 'catalogs');
  const items = inspectTasksFromCatalog(store.state.courses, dir);
  response.json({ items, staleCount: items.filter(item => item.mismatches.length).length, missingCount: items.filter(item => item.missingInCatalog).length });
});

app.post('/api/courses/batch-status', (request, response) => {
  const action = request.body && request.body.action;
  if (!['pause', 'resume'].includes(action)) {
    return response.status(400).json({ error: 'action 必须为 pause 或 resume' });
  }
  batchResponse(response, mutateCourses(request.body && request.body.ids, action));
});

app.post('/api/courses/batch', (request, response) => {
  const body = request.body && typeof request.body === 'object' ? request.body : {};
  batchResponse(response, mutateCourses(body.ids, body.action));
});

app.delete('/api/courses/:id', (request, response) => {
  batchResponse(response, mutateCourses([request.params.id], 'delete'));
});

function restoreCourse(course, backup) {
  for (const key of Object.keys(course)) delete course[key];
  Object.assign(course, backup);
}


function assignFallbacks(primary, ids, courses) {
  requireValue(!agent.schedulerBusy, '请先停止任务再调整备选', 409);
  requireValue(primary.mode === 'grab' && !primary.fallbackFor, '只能为首选抢课任务设置备选');
  requireValue(Array.isArray(ids) && ids.length <= MAX_FALLBACKS, '每个首选最多 ' + MAX_FALLBACKS + ' 个备选');
  requireValue(new Set(ids).size === ids.length && !ids.includes(primary.id), '备选不能重复或包含首选自身');
  if (ids.length) requireValue(primary.term?.trim() && primary.term.trim() !== '未识别学期', '请先确认任务学期');
  for (const id of ids) {
    const target = courses.find(item => item.id === id);
    requireValue(target && target.mode === 'grab' && (target.term === primary.term || sameTerm(target.term, primary.term)), '请选同一学期的抢课任务');
    requireValue(!target.fallbackIds?.length && (!target.fallbackFor || target.fallbackFor === primary.id), '备选不能嵌套或跨组复用');
  }
  const members = courses.filter(item => item === primary || item.fallbackFor === primary.id || ids.includes(item.id));
  requireValue(!members.some(pendingResult), '请先核验组内任务结果', 409);
  const targets = new Set(members.filter(item => item === primary || ids.includes(item.id))
    .map(item => JSON.stringify([item.batchCode, item.teachingClassId, item.testTeachingClassId])));
  requireValue(targets.size === ids.length + 1, '同组不能重复指定同一教学班和实验班');
  const backups = members.map(item => ({ ...item }));
  for (const item of members) {
    const rank = ids.indexOf(item.id) + 1;
    if (item.fallbackFor && !rank) applyPause(item);
    delete item.fallbackFor;
    delete item.fallbackRank;
    delete item.fallbackIds;
    delete item.securedWatch;
    delete item.securedRank;
    delete item.securedPlan;
    delete item.capacityRejected;
    delete item.fallbackConflict;
    delete item.groupCompleted;
    if (rank) {
      item.fallbackFor = primary.id;
      item.fallbackRank = rank;
    }
  }
  if (ids.length) primary.fallbackIds = ids;
  return { members, backups };
}

function setFallbacks(primary, ids) {
  const { members, backups } = assignFallbacks(primary, ids, store.state.courses);
  try {
    store.save();
  } catch (error) {
    members.forEach((item, index) => restoreCourse(item, backups[index]));
    throw error;
  }
}

function switchGroupMode(primary, body) {
  requireValue(body.profileId === store.activeProfileId && !agent.schedulerBusy, '请核对档案并停止任务后再转换整组', 409);
  const members = modeSwitchGroup(primary, store.state.courses);
  requireValue(members && Array.isArray(body.groupIds) && members.length === body.groupIds.length &&
    members.every((item, index) => item.id === body.groupIds[index]), '组员、顺位或执行状态已变化，请重新核对', 409);
  requireValue(body.mode === (primary.mode === 'grab' ? 'snip' : 'grab'), '请核对转换方向', 409);
  const backups = members.map(item => ({ ...item }));
  try {
    for (const item of members) {
      applyCourseMode(item, body);
      delete item.fallbackIds;
      delete item.fallbackFor;
      delete item.fallbackRank;
      delete item.fallbackConflict;
      delete item.replacement;
    }
    if (body.mode === 'snip') {
      requireValue(store.profile?.accountId, '请先设置当前档案的学号');
      bindReplacement(members, null);
    } else {
      assignFallbacks(primary, body.groupIds.slice(1), store.state.courses);
    }
    store.save();
  } catch (error) {
    members.forEach((item, index) => restoreCourse(item, backups[index]));
    throw error;
  }
}

function patchCourse(request, response) {
  const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body : {};
  const hasPaused = body.paused !== undefined;
  const hasOrder = body.order !== undefined;
  const hasMode = body.mode !== undefined;
  if (body.groupIds !== undefined) {
    requireValue(hasMode && !hasPaused && !hasOrder && body.fallbackIds === undefined, '请单独转换整组模式');
    const primary = store.state.courses.find(item => item.id === request.params.id);
    requireValue(primary, '任务不存在', 404);
    switchGroupMode(primary, body);
    broadcast('state', agent.publicState());
    return sendState(response);
  }
  if (body.fallbackIds !== undefined) {
    requireValue(body.profileId === store.activeProfileId, '请核对当前档案', 409);
    requireValue(!hasMode && !hasPaused && !hasOrder, '请单独设置备选');
    const primary = store.state.courses.find(item => item.id === request.params.id);
    requireValue(primary, '任务不存在', 404);
    setFallbacks(primary, body.fallbackIds);
    broadcast('state', agent.publicState());
    return sendState(response);
  }
  if (!hasPaused && !hasMode && !hasOrder) {
    return response.status(400).json({ error: 'paused、mode 或 order 必须提供' });
  }
  if (hasPaused && typeof body.paused !== 'boolean') {
    return response.status(400).json({ error: 'paused 必须是布尔值' });
  }
  const course = store.state.courses.find(item => item.id === request.params.id);
  if (!course) return response.status(404).json({ error: '任务不存在' });
  if (hasMode) {
    requireValue(!course.replacement, '请先解除替换关系再切换模式', 409);
    requireValue(!course.fallbackFor && !course.fallbackIds?.length, '请先解除备选分组再切换模式', 409);
    requireValue(!course.verifyBeforeRetry, '上次提交结果未确认，请先核验再切换模式', 409);
    requireValue(!course.submissionInFlight && !['checking', 'verifying'].includes(course.status), '检查或提交进行中，请稍后切换模式', 409);
  }
  if (hasPaused && !body.paused) requireValue(!groupBusy(course), '请先核验组内任务结果', 409);
  const backup = JSON.parse(JSON.stringify(course));
  try {
    if (hasPaused) {
      if (body.paused) applyPause(course);
      else applyResume(course);
    }
    if (hasMode) applyCourseMode(course, body);
  if (hasOrder) {
    requireValue(Number.isSafeInteger(body.order) && body.order >= 1 && body.order <= 100000, "order 必须为 1–100000 的整数");
    course.order = body.order;
  }
    store.save();
  } catch (error) {
    restoreCourse(course, backup);
    throw error;
  }
  broadcast('state', agent.publicState());
  sendState(response);
}
app.patch('/api/courses/:id', patchCourse);
app.patch('/api/courses/:id/mode', patchCourse);

app.post('/api/courses/:id/verify', async (request, response, next) => {
  try {
    const course = store.state.courses.find(item => item.id === request.params.id);
    if (!course) return response.status(404).json({ error: '任务不存在' });
    if (typeof agent.verifyTaskNow !== 'function') {
      return response.status(409).json({ error: '当前引擎不支持立即核验（verifyTaskNow 未实现）' });
    }
    await agent.verifyTaskNow(request.params.id);
    sendState(response);
  } catch (error) {
    next(error);
  }
});

app.post('/api/courses/:id/clear-pending', async (request, response, next) => {
  try {
    const course = store.state.courses.find(item => item.id === request.params.id);
    if (!course) return response.status(404).json({ error: '任务不存在' });
    requireValue(!course.submissionInFlight || course.pendingVerification, '正在提交，请等待结果再清标记', 409);
    requireValue(!course.verifyBeforeRetry || !agent.schedulerBusy, '请先停止任务再处理重试中的提交', 409);
    if (typeof agent.clearPendingVerification === 'function') {
      await agent.clearPendingVerification(request.params.id);
    } else {
      const backup = JSON.parse(JSON.stringify(course));
      delete course.pendingVerification;
      delete course.needsVerification;
      delete course.needsVerificationReason;
      delete course.pausedFromStatus;
      course.status = 'queued';
      course.nextCheckAt = 0;
      try {
        store.save();
      } catch (error) {
        restoreCourse(course, backup);
        throw error;
      }
      broadcast('state', agent.publicState());
    }
    sendState(response);
  } catch (error) {
    next(error);
  }
});

app.patch('/api/settings', (request, response) => {
  const body = normalizeSettingNames(request.body);
  requireValue(body.profileId === undefined || body.profileId === store.activeProfileId, '档案已切换，请重新设置', 409);
  const portal = body.portal ?? 'standard';
  const snipMinSeconds = Number(body.snipMinSeconds);
  const snipMaxSeconds = Number(body.snipMaxSeconds);
  if (portal !== 'standard') {
    return response.status(400).json({ error: '当前仅支持本科生选课系统' });
  }
  if (!Number.isFinite(snipMinSeconds) || snipMinSeconds < 15 || snipMinSeconds > 180) {
    return response.status(400).json({ error: '蹲课最短间隔必须为 15–180 秒' });
  }
  if (!Number.isFinite(snipMaxSeconds) || snipMaxSeconds < snipMinSeconds || snipMaxSeconds > 180) {
    return response.status(400).json({ error: '蹲课最长间隔必须不小于最短间隔，且不超过 180 秒' });
  }
  const previousSettings = store.state.settings;
  const requestedDryRun = body.dryRun === undefined ? previousSettings.dryRun !== false : body.dryRun;
  if (body.autoConfirm !== undefined && typeof body.autoConfirm !== 'boolean') {
    return response.status(400).json({ error: 'autoConfirm 必须是布尔值' });
  }
  if (typeof requestedDryRun !== 'boolean') {
    return response.status(400).json({ error: 'dryRun 必须是布尔值' });
  }
  if (previousSettings.dryRun !== false && requestedDryRun === false && body.realSubmissionConfirmed !== true) {
    return response.status(409).json({ error: '关闭演练前必须由本人明确确认真实提交' });
  }
  const nextSettings = {
    ...previousSettings,
    portal,
    snipMinSeconds,
    snipMaxSeconds,
    autoConfirm: body.autoConfirm ?? previousSettings.autoConfirm,
    autoPickExperiment: body.autoPickExperiment === true,
    dryRun: requestedDryRun,
  };
  const creditKeys = ['creditTerm', 'termCreditLimit', 'termCredits'];
  if (creditKeys.some(key => body[key] !== undefined)) {
    requireValue(body.profileId === store.activeProfileId, '请核对当前档案', 409);
    requireValue(validCreditSettings(body), '请填写学期、正数学分上限和非负已选学分（最多两位小数），或同时清空');
    if (creditKeys.some(key => previousSettings[key] !== body[key])) {
      requireValue(!agent.schedulerBusy, '请先停止任务再调整学分设置', 409);
      requireValue(!store.state.courses.some(pendingResult), '请先核验待确认的选课结果再校正学分', 409);
      nextSettings.creditTerm = body.creditTerm.trim();
      nextSettings.termCreditLimit = body.termCreditLimit;
      nextSettings.termCredits = body.termCredits;
    }
    if (body.creditTerm !== undefined && body.termCreditLimit !== undefined) {
      nextSettings.termCreditLimits = upsertTermCreditLimit(previousSettings.termCreditLimits, body.creditTerm, body.termCreditLimit);
    }
  }
  if (body.grabActionGapMs !== undefined) {
    const gap = parseGrabActionGap(body.grabActionGapMs);
    if (gap === null) {
      return response.status(400).json({ error: '抢课动作间隔必须是非负数字' });
    }
    nextSettings.grabActionGapMs = gap;
  }
  for (const key of ['keepAlive', 'ignoreBatchOpenTime', 'disableIdentityWarning']) {
    if (body[key] === undefined) continue;
    requireValue(typeof body[key] === 'boolean', key + ' 必须是布尔值');
    nextSettings[key] = body[key];
  }
  if (typeof nextSettings.dryRun !== 'boolean') {
    return response.status(400).json({ error: 'dryRun 必须是布尔值' });
  }
  if (body.maxAttempts !== undefined) {
    const attempts = Number(body.maxAttempts);
    if (!Number.isInteger(attempts) || attempts < 1 || attempts > 100) {
      return response.status(400).json({ error: 'maxAttempts 必须是 1–100 的整数' });
    }
    nextSettings.maxAttempts = attempts;
    nextSettings.maxAttemptsExplicit = true;
  }
  if (body.baseBackoffMs !== undefined) {
    const backoff = Number(body.baseBackoffMs);
    if (!Number.isFinite(backoff) || backoff < 0) {
      return response.status(400).json({ error: 'baseBackoffMs 必须是非负数字' });
    }
    nextSettings.baseBackoffMs = backoff;
  }
  if (body.batchDeadlineAt !== undefined) {
    const value = body.batchDeadlineAt;
    if (value === null || value === '') {
      nextSettings.batchDeadlineAt = null;
    } else if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      nextSettings.batchDeadlineAt = value;
    } else if (typeof value === 'string' && Number.isFinite(Date.parse(value))) {
      nextSettings.batchDeadlineAt = value;
    } else {
      return response.status(400).json({ error: 'batchDeadlineAt 必须是 null、毫秒时间戳或有效 ISO 时间字符串' });
    }
  }
  requireValue(body.hideDefaultWorkspace === undefined || typeof body.hideDefaultWorkspace === 'boolean', '隐藏默认工作区必须是布尔值');
  store.state.settings = nextSettings;
  try {
    store.save(body.hideDefaultWorkspace);
  } catch (error) {
    store.state.settings = previousSettings;
    throw error;
  }
  broadcast('state', agent.publicState());
  sendState(response);
});

app.get('/api/profiles', (_request, response) => {
  response.json({ activeProfileId: store.activeProfileId, profiles: store.listProfiles() });
});

function validatedAccountId(value = '') {
  requireValue(typeof value === 'string', 'accountId 必须是字符串');
  const accountId = value.trim();
  requireValue(accountId, '请填写本人学号（accountId）：用于与学校登录学号核对，仅提示，不会拦截发送');
  requireValue(/^[0-9]{1,20}$/.test(accountId), '学号（accountId）必须是 1–20 位纯数字，请填写本人学号');
  return accountId;
}

function resetAccountQueries() {
  agent.knownSelectedRows = [];
  agent.selectionSessions.delete(store.state);
  agent.closeAcademicLogin().catch(() => {});
}

app.patch('/api/profiles/:profileId/account-id', (request, response) => {
  const { accountId, previousAccountId } = request.body || {};
  store.updateAccountId(request.params.profileId, previousAccountId, validatedAccountId(accountId));
  if (previousAccountId !== store.profile.accountId) resetAccountQueries();
  broadcast('state', agent.publicState());
  sendState(response);
});

app.patch('/api/profiles/:profileId/info', (request, response) => {
  const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body : {};
  const accountId = validatedAccountId(body.accountId);
  store.updateProfileInfo(request.params.profileId, {
    previousDisplayName: body.previousDisplayName,
    previousSchool: body.previousSchool,
    previousAccountId: body.previousAccountId,
    displayName: body.displayName,
    school: body.school,
    accountId,
  });
  if (body.previousAccountId !== accountId) resetAccountQueries();
  broadcast('state', agent.publicState());
  sendState(response);
});

app.post('/api/profiles', async (request, response, next) => {
  try {
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    for (const key of ['displayName', 'school']) {
      if (body[key] !== undefined && typeof body[key] !== 'string') {
        return response.status(400).json({ error: `${key} 必须是字符串` });
      }
    }
    const created = store.createProfile({ displayName: body.displayName, school: body.school, accountId: validatedAccountId(body.accountId) });
    if (body.activate !== false) {
      await switchProfile(created.profileId);
    }
    broadcast('state', agent.publicState());
    sendState(response);
  } catch (error) {
    next(error);
  }
});

app.post('/api/profiles/import/preview', (request, response) => {
  const result = store.previewProfileImport(request.body && request.body.profile);
  if (!result.ok) return sendResultError(response, result);
  response.json(result);
});

app.post('/api/profiles/import', async (request, response, next) => {
  try {
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const result = store.applyProfileImport(body.profile, {
      baseFingerprint: body.baseFingerprint,
      confirmed: body.confirm === true || body.confirmed === true,
    });
    if (!result.ok) return sendResultError(response, result);
    if (body.activate !== false) {
      await switchProfile(result.profile.profileId);
    }
    broadcast('state', agent.publicState());
    sendState(response);
  } catch (error) {
    next(error);
  }
});

app.post('/api/profiles/activate', async (request, response, next) => {
  try {
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    const target = body.profileId === undefined ? 'default' : body.profileId;
    await switchProfile(target);
    broadcast('state', agent.publicState());
    sendState(response);
  } catch (error) {
    next(error);
  }
});

app.post('/api/profiles/:profileId/activate', async (request, response, next) => {
  try {
    await switchProfile(request.params.profileId === 'default' ? null : request.params.profileId);
    broadcast('state', agent.publicState());
    sendState(response);
  } catch (error) {
    next(error);
  }
});

app.get('/api/profiles/:profileId/export', (request, response) => {
  const id = request.params.profileId;
  if (!profileModel.UUID_RE.test(id)) return response.status(404).json({ error: '档案不存在' });
  const profile = store.getProfile(id);
  if (!profile) return response.status(404).json({ error: '档案不存在' });
  response.json({ fileName: `${profile.profileId}.json`, profile });
});

function courseListTarget(request, response) {
  const param = request.params.profileId;
  const id = param === 'active' ? store.activeProfileId : param;
  if (!id) {
    response.status(409).json({ error: '当前没有正在使用的档案；请先新建或导入档案' });
    return null;
  }
  if (!profileModel.UUID_RE.test(id)) {
    response.status(400).json({ error: 'profileId 必须是 UUID 或 active' });
    return null;
  }
  return id;
}

app.post('/api/profiles/:profileId/course-list/preview', (request, response) => {
  const id = courseListTarget(request, response);
  if (!id) return;
  const body = request.body && typeof request.body === 'object' ? request.body : {};
  const payload = body.payload !== undefined ? body.payload : body;
  const result = store.previewCourseListImport(id, payload);
  if (!result.ok) return sendResultError(response, result);
  response.json(result);
});

app.post('/api/profiles/:profileId/course-list/apply', (request, response) => {
  const id = courseListTarget(request, response);
  if (!id) return;
  const body = request.body && typeof request.body === 'object' ? request.body : {};
  const payload = body.payload !== undefined ? body.payload : body;
  const result = store.applyCourseListImport(id, payload, {
    baseFingerprint: body.baseFingerprint,
    confirmed: body.confirm === true || body.confirmed === true,
  });
  if (!result.ok) return sendResultError(response, result);
  broadcast('state', agent.publicState());
  sendState(response);
});

function parseTimeBound(value, isEnd) {
  if (value === undefined || value === null || value === '') return { value: null };
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const [y, m, d] = text.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
      return { error: `日期无效: ${text}` };
    }
    const start = date.getTime();
    return { value: isEnd ? start + 24 * 3600 * 1000 - 1 : start };
  }
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return { error: `时间格式无效: ${text}` };
  return { value: parsed };
}

app.get('/api/completed', (request, response) => {
  const query = request.query || {};
  const first = value => (Array.isArray(value) ? value[0] : value);
  const q = first(query.q);
  const modeRaw = first(query.mode);
  const statusRaw = first(query.status);
  const allModes = modeRaw === undefined || modeRaw === '' || modeRaw === 'all';
  const mode = allModes ? undefined : storedTaskMode(modeRaw);
  requireValue(allModes || mode, 'mode 必须为 snip / grab / all');
  const status = statusRaw === undefined || statusRaw === '' || statusRaw === 'all' ? undefined : String(statusRaw);
  if (status && !['selected', 'alreadySelected'].includes(status)) return response.status(400).json({ error: 'status 必须为 selected / alreadySelected / all' });
  const from = parseTimeBound(first(query.from), false);
  if (from.error) return response.status(400).json({ error: from.error });
  const to = parseTimeBound(first(query.to), true);
  if (to.error) return response.status(400).json({ error: to.error });
  if (from.value !== null && to.value !== null && from.value > to.value) return response.status(400).json({ error: 'from 不能晚于 to' });
  let limit = 50;
  let offset = 0;
  const limitRaw = first(query.limit);
  if (limitRaw !== undefined && limitRaw !== '') {
    limit = Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1) return response.status(400).json({ error: 'limit 必须为正整数' });
  }
  const offsetRaw = first(query.offset);
  if (offsetRaw !== undefined && offsetRaw !== '') {
    offset = Number(offsetRaw);
    if (!Number.isInteger(offset) || offset < 0) return response.status(400).json({ error: 'offset 必须为非负整数' });
  }
  response.json(store.queryCompleted({ q: typeof q === 'string' ? q : '', mode, status, fromMs: from.value, toMs: to.value, limit, offset }));
});

app.delete('/api/completed', (_request, response) => {
  const previous = store.state.completed;
  store.state.completed = [];
  try {
    store.save();
  } catch (error) {
    store.state.completed = previous;
    throw error;
  }
  broadcast('state', agent.publicState());
  sendState(response);
});

app.post('/api/selected-courses/sync', async (request, response, next) => {
  try {
    const { profileId, batchCode, teachingClassType = '' } = request.body || {};
    requireValue(profileId && profileId === store.activeProfileId, '请核对当前档案', 409);
    requireValue(typeof batchCode === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(batchCode), '请选择有效批次');
    requireValue(typeof teachingClassType === 'string' && (!teachingClassType || /^[A-Za-z0-9_]{1,32}$/.test(teachingClassType)), '课程类别无效');
    const result = await agent.syncSelectedCourses(batchCode, teachingClassType);
    response.status(result.ok ? 200 : 409).json(result);
  } catch (error) { next(error); }
});

app.post('/api/term-credits', async (request, response, next) => {
  try {
    const { profileId } = request.body || {};
    requireValue(profileId && profileId === store.activeProfileId, '请核对当前档案', 409);
    const accountId = store.profile.accountId;
    const result = await agent.readTermCredits();
    requireValue(profileId === store.activeProfileId && accountId === store.profile.accountId, '档案或学号已变化，请重新查询', 409);
    response.status(result.ok ? 200 : 409).json(result);
  } catch (error) { next(error); }
});

// 学校查询的学业进度存档：只落本人档案目录，写入走原子替换，失败不动旧文件。
function academicProgressFile(profileId) {
  return path.join(store.profilesDir, profileId, 'academic-progress.json');
}

function validAcademicProgress(progress) {
  if (!profileModel.isPlainObject(progress)) return false;
  const records = items => Array.isArray(items) && items.every(profileModel.isPlainObject);
  const { nodes, categories } = progress;
  if (categories != null && !records(categories)) return false;
  if (nodes != null) return records(nodes) && nodes.every(node => node.courses == null || records(node.courses));
  return categories != null || Number.isFinite(progress.requiredCredits) || Number.isFinite(progress.earnedCredits);
}

function readSavedAcademicProgress(profileId) {
  if (!profileId) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(academicProgressFile(profileId), 'utf8'));
    // 损坏、结构不符或档案标记不符都按「没有记录」处理，绝不改写或删除文件。
    if (!raw || typeof raw !== 'object' || raw.profileId !== profileId) return null;
    if (raw.accountId && raw.accountId !== store.profile?.accountId) return null;
    if (!validAcademicProgress(raw.progress)) return null;
    const savedAt = typeof raw.savedAt === 'string' && Number.isFinite(Date.parse(raw.savedAt)) ? raw.savedAt : null;
    return { progress: raw.progress, savedAt };
  } catch (_) { return null; }
}


// 历次成绩存档：与学业进度同一套规则——只落本人档案目录、原子整文件替换、失败不动旧文件。
function gradesFile(profileId) {
  return path.join(store.profilesDir, profileId, 'grades.json');
}

function validGradeAttempts(attempts) {
  return Array.isArray(attempts) && attempts.every(item => profileModel.isPlainObject(item));
}

function readSavedGrades(profileId) {
  if (!profileId) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(gradesFile(profileId), 'utf8'));
    // 损坏、结构不符或档案/学号不符都按「没有记录」处理，绝不改写或删除文件。
    if (!raw || typeof raw !== 'object' || raw.profileId !== profileId) return null;
    if (!raw.accountId || raw.accountId !== store.profile?.accountId) return null;
    if (!validGradeAttempts(raw.attempts) || !raw.attempts.length) return null;
    const savedAt = typeof raw.savedAt === 'string' && Number.isFinite(Date.parse(raw.savedAt)) ? raw.savedAt : null;
    return { attempts: raw.attempts, savedAt, termScope: raw.termScope || 'all' };
  } catch (_) { return null; }
}
function recordQueryTime(kind) {
  try {
    store.recordQueryTime(kind);
    broadcast('state', agent.publicState());
  } catch {
    agent.log('warn', '本次查询成功，但未能更新档案查询时间');
  }
}

// 教务课表按档案保存：<档案目录>/school-timetable.json，学号字段在前用于核验；
// 每个学期一条，空课表允许清空该学期；失败、切档、迟到和并发都不覆盖上一次成功结果。
function schoolTimetableFile(profileId) {
  return path.join(store.profilesDir, profileId, 'school-timetable.json');
}

function validTimetableCourses(courses, term) {
  return Array.isArray(courses) && courses.every(row => row && typeof row === 'object' &&
    !Array.isArray(row) && typeof row.courseName === 'string' && row.courseName.trim() &&
    (row.term === undefined || row.term === term));
}

function readSchoolTimetableFile(profileId, accountId) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(schoolTimetableFile(profileId), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw Object.assign(new Error('无法读取本地课表存档，请检查文件后重试'), { statusCode: 500 });
  }
  requireValue(raw?.profileId && raw.accountId && raw.terms && typeof raw.terms === 'object' && !Array.isArray(raw.terms) &&
    Object.entries(raw.terms).every(([key, entry]) => normalizeTimetableTerm(key) === key && key && validTimetableCourses(entry?.courses, key)),
    '课表存档格式异常，请检查文件后重试', 409);
  if (raw.profileId !== profileId || raw.accountId !== accountId) return null;
  return raw;
}

function savedTimetableTerms(terms) {
  return Object.keys(terms || {}).filter(term => /^\d{4}-\d{4}-[1-3]$/.test(term)).sort().reverse();
}

function normalizeTimetableTerm(value) {
  const term = String(value === undefined || value === null ? '' : value).trim();
  return /^\d{4}-\d{4}-[1-3]$/.test(term) ? term : '';
}

let timetableQuerySeq = 0;
app.post('/api/school-timetable', async (request, response, next) => {
  try {
    const { profileId, accountId, term, preferSaved } = request.body || {};
    requireValue(preferSaved === undefined || typeof preferSaved === 'boolean', '请核对读取方式', 400);
    requireValue(profileId && profileId === store.activeProfileId, '请核对当前档案', 409);
    const currentAccount = store.profile?.accountId || '';
    requireValue(currentAccount, '请先填写当前档案学号', 409);
    requireValue(!accountId || accountId === currentAccount, '学号与当前档案不一致，请重新核对', 409);
    const rawTerm = term === undefined || term === null || term === '' ? '' : term;
    const wanted = normalizeTimetableTerm(rawTerm);
    requireValue(rawTerm === '' || wanted, '学期格式应为 2025-2026-1', 400);
    const saved = readSchoolTimetableFile(profileId, currentAccount);
    const terms = savedTimetableTerms(saved && saved.terms);
    if (preferSaved === true) {
      const pick = wanted || terms[0] || '';
      const entry = pick && saved ? saved.terms[pick] : null;
      if (!entry) return response.set('Cache-Control', 'no-store').json({ ok: true, source: 'empty', term: pick || null, courses: [], terms });
      return response.set('Cache-Control', 'no-store').json({ ok: true, source: 'local', term: pick, courses: Array.isArray(entry.courses) ? entry.courses : [], savedAt: entry.savedAt || null, terms });
    }
    const seq = ++timetableQuerySeq;
    const result = await agent.readSchoolTimetable(wanted || undefined, { allowLogin: true });
    requireValue(profileId === store.activeProfileId && currentAccount === (store.profile?.accountId || ''), '档案或学号已变化，请重新查询', 409);
    requireValue(seq === timetableQuerySeq, '已有更新的课表查询，请读取最新结果', 409);
    if (!result || !result.ok) {
      const body = { ok: false, error: (result && result.error) || '课表读取失败，请稍后重试' };
      if (result && result.code === 'TIMETABLE_FORBIDDEN') {
        body.code = 'TIMETABLE_FORBIDDEN';
        body.stage = String(result.stage || '');
        body.fallback = String(result.fallback || 'timetable-archive');
      }
      return response.status(409).set('Cache-Control', 'no-store').json(body);
    }
    const readTerm = normalizeTimetableTerm(result.term);
    requireValue(readTerm && (!wanted || wanted === readTerm), '学校返回的学期与请求不符，请重新查询', 409);
    const courses = result.courses;
    requireValue(validTimetableCourses(courses, readTerm), '课表读取不完整，请重新查询', 409);
    const savedAt = new Date().toISOString();
    const latest = readSchoolTimetableFile(profileId, currentAccount) || { terms: {} };
    latest.terms[readTerm] = { savedAt, courses };
    try {
      store._writeAtomic(schoolTimetableFile(profileId), JSON.stringify({ accountId: currentAccount, profileId, updatedAt: savedAt, terms: latest.terms }) + '\n');
    } catch (_) {
      return response.status(500).json({ ok: false, error: '已读取课表，但保存到本地失败，未覆盖上次存档' });
    }
    response.set('Cache-Control', 'no-store').json({ ok: true, source: 'school', term: readTerm, courses, savedAt, terms: savedTimetableTerms(latest.terms) });
  } catch (error) { next(error); }
});
// 导入学校导出的「全部成绩查询」xlsx：confirm=false 只预览；confirm=true 同一份字节重新解析后整文件替换本人存档。
const GRADE_IMPORT_MAX_BASE64 = 28 * 1024 * 1024;
const GRADE_IMPORT_MAX_BYTES = 20 * 1024 * 1024;
app.post('/api/grade-history/import', (request, response, next) => {
  try {
    const { profileId, accountId, xlsxBase64, confirm } = request.body || {};
    requireValue(profileId && profileId === store.activeProfileId, '请核对当前档案', 409);
    requireValue(accountId === undefined || accountId === store.profile?.accountId, '学号与当前档案不一致，请确认后再导入', 409);
    // 真正落盘前必须带当前学号，避免切档/改号后把别人的成绩写进当前档案。
    if (confirm === true) requireValue(accountId && accountId === store.profile?.accountId, '导入前请核对当前档案学号', 409);
    requireValue(typeof xlsxBase64 === 'string' && xlsxBase64.trim(), '请选择学校导出的成绩文件');
    requireValue(xlsxBase64.length <= GRADE_IMPORT_MAX_BASE64, '文件过大，请直接使用学校导出的原始成绩表', 413);
    const buffer = Buffer.from(xlsxBase64, 'base64');
    requireValue(buffer.length > 0 && buffer.length <= GRADE_IMPORT_MAX_BYTES, '文件为空或超过 20MB，已拒绝解析', 413);
    const parsed = parseExportedBuffer(buffer);
    requireValue(parsed.ok, parsed.error || '无法识别成绩表，请确认是从学校导出的全部成绩文件', 400);
    requireValue(parsed.attempts.length, '文件里没有成绩行，未导入', 400);
    if (confirm !== true) {
      return response.set('Cache-Control', 'no-store').json({ ok: true, attempts: parsed.attempts, termScope: 'all' });
    }
    const savedAt = new Date().toISOString();
    const targetProfileId = store.activeProfileId;
    const targetAccountId = store.profile?.accountId || '';
    try {
      store._writeAtomic(gradesFile(targetProfileId), JSON.stringify({ accountId: targetAccountId, profileId: targetProfileId,
        savedAt, termScope: 'all', attempts: parsed.attempts }) + '\n');
    } catch (_) {
      return response.status(500).json({ error: '已解析成绩表，但保存到本地失败，未覆盖上次存档' });
    }
    // 让还在路上的学校成绩读取（带着旧 seq）失效，避免它读完后覆盖刚导入的结果。
    gradesRefreshSeq += 1;
    recordQueryTime('grades');
    agent.log('info', '已导入学校成绩表：' + parsed.attempts.length + ' 条');
    response.set('Cache-Control', 'no-store').json({ ok: true, attempts: parsed.attempts, termScope: 'all', savedAt });
  } catch (error) { next(error); }
});

app.post('/api/academic-login', async (request, response, next) => {
  try {
    const profile = store.profile;
    requireValue(profile && request.body?.profileId === store.activeProfileId, '请核对当前档案', 409);
    await agent.login();
    requireValue(profile === store.profile, '档案或学号已变化，请重新查询', 409);
    response.set('Cache-Control', 'no-store').json({ ok: true });
  } catch (error) { next(error); }
});

let gradesRefreshSeq = 0;
// 历次成绩：成功读取整文件替换存档；preferSaved 只读本机存档，不碰学校；读取失败一律不动旧存档。
app.post('/api/grade-history', async (request, response, next) => {
  try {
    const profile = store.profile;
    requireValue(profile && request.body?.profileId === store.activeProfileId, '请核对当前档案', 409);
    requireValue(!request.body.accountId || request.body.accountId === profile.accountId, '学号与当前档案不一致，请重新核对', 409);
    if (request.body?.preferSaved === true) {
      const saved = readSavedGrades(store.activeProfileId);
      if (saved) return response.set('Cache-Control', 'no-store').json({ ok: true, source: 'local', ...saved });
      // 只读本地：没有可用存档时明确返回空态，不自动去学校读；前端据此决定是否按需登录后重读。
      return response.set('Cache-Control', 'no-store').json({ ok: true, source: 'empty', attempts: [], savedAt: null, termScope: 'all' });
    }
    const seq = ++gradesRefreshSeq;
    const accountId = profile.accountId;
    const result = await agent.readGradeHistory({ allowLogin: true });
    requireValue(profile === store.profile && accountId === store.profile.accountId, '档案或学号已变化，请重新查询', 409);
    requireValue(seq === gradesRefreshSeq, '已有更新的成绩查询，请读取最新结果', 409);
    if (result.ok) {
      requireValue(validGradeAttempts(result.attempts), '成绩格式异常，请重新查询', 409);
      const profileId = store.activeProfileId;
      const savedAt = new Date().toISOString();
      // 空结果不覆盖上次成功存档（可能是筛选或页面未出数据），但仍算成功读取并更新时间。
      try {
        if (!result.attempts.length) throw Object.assign(new Error('empty'), { empty: true });
        store._writeAtomic(gradesFile(profileId), JSON.stringify({ accountId, profileId, savedAt,
          termScope: result.termScope || 'all', attempts: result.attempts }) + '\n');
        result.savedAt = savedAt;
      } catch (error) {
        if (!error?.empty) result.saveError = '已读取历次成绩，但保存到本地失败，请稍后重试';
      }
      recordQueryTime('grades');
    }
    if (result && result.timings) {
      const t = result.timings;
      agent.log('info', '成绩读取耗时：' + [['表格', t.tableMs], ['导出', t.exportMs], ['接口', t.apiMs]]
        .filter(([, ms]) => typeof ms === 'number').map(([name, ms]) => name + ' ' + (ms / 1000).toFixed(2) + 's').join(' · ')
        + (typeof t.totalMs === 'number' ? ' · 合计 ' + (t.totalMs / 1000).toFixed(2) + 's' : ''));
    }
    response.set('Cache-Control', 'no-store').status(result.ok ? 200 : 409).json(result);
  } catch (error) { next(error); }
});

let academicRefreshSeq = 0;
app.post('/api/academic-progress', async (request, response, next) => {
  try {
    const { profileId, preferSaved = false, includeDetails = preferSaved } = request.body || {};
    requireValue(profileId && profileId === store.activeProfileId, '请核对当前档案', 409);
    requireValue(typeof preferSaved === 'boolean', '优先读取存档开关必须为布尔值', 400);
    requireValue(typeof includeDetails === 'boolean', '明细开关必须为布尔值', 400);
    requireValue(!preferSaved || includeDetails, '优先读取存档需要开启明细', 400);
    if (preferSaved) {
      const saved = readSavedAcademicProgress(profileId);
      if (saved) return response.json({ ok: true, source: 'local', ...saved });
    }
    const refreshSeq = includeDetails ? ++academicRefreshSeq : null;
    const accountId = store.profile.accountId;
    // 用户主动点击查询：允许在需要时自动拉起统一认证并续读一次；存档读取分支不会走到这里。
    const result = await agent.readAcademicProgress(includeDetails, { allowLogin: !preferSaved });
    requireValue(profileId === store.activeProfileId && accountId === store.profile.accountId, '档案或学号已变化，请重新查询', 409);
    requireValue(!includeDetails || refreshSeq === academicRefreshSeq, '已有更新的学业查询，请读取最新结果', 409);
    if (result.ok) requireValue(validAcademicProgress(result.progress), '学业进度格式异常，请重新查询', 409);
    agent.log(result.ok ? 'info' : 'warn', result.ok ? '已读取学业进度' : '学业进度读取失败，请查看查询面板');
    // 只有本人档案里的学校查询结果才入库；读取失败、切档或写入异常都不污染上一次的存档。
    if (result.ok && includeDetails) {
      const { shouldReplaceSavedProgress } = require('../public/lib/past-term-courses.js');
      const savedRaw = readSavedAcademicProgress(profileId);
      if (shouldReplaceSavedProgress({ saved: savedRaw, incoming: { profileId, progress: result.progress }, profileId, accountId })) {
        const savedAt = new Date().toISOString();
        try {
          store._writeAtomic(academicProgressFile(profileId), JSON.stringify({ accountId, profileId, savedAt, progress: result.progress }) + '\n');
          result.savedAt = savedAt;
        } catch (_) {
          result.saveError = '已读取学业进度，但保存到本地失败，请稍后重试';
        }
      } else if (savedRaw?.savedAt) {
        // 学校计算时间未更新或本次缺计算时间：保留明细完整的旧存档与原 savedAt，不重复写盘。
        result.savedAt = savedRaw.savedAt;
      }
    }
    if (result.ok) recordQueryTime('academic');
    if (preferSaved && result.ok) result.source = 'school';
    response.status(result.ok ? 200 : 409).json(result);
  } catch (error) { next(error); }
});

app.get('/api/academic-progress', (request, response, next) => {
  try {
    const { profileId = store.activeProfileId } = request.query;
    requireValue(profileId === store.activeProfileId, '请核对当前档案', 409);
    response.json(readSavedAcademicProgress(profileId) || { progress: null });
  } catch (error) { next(error); }
});

// 只记录阶段与耗时，不将学校原始回复、学号或链接写入日志。
function logCatalogFailure(action, result, started) {
  const stages = { task: '任务状态', page: '浏览器', frame: '选课页面', context: '学生信息', round: '轮次选择', query: '课程查询', batch: '批次核对' };
  const stage = stages[result?.stage] || action;
  const reason = result?.auth ? '登录失效' : result?.error?.includes('请先连接') ? '学校提示请先连接' : '读取失败';
  agent.log('warn', action + ' · ' + stage + ' · ' + reason + '（' + (Date.now() - started) + ' ms）');
}

app.post('/api/catalogs/context', async (request, response, next) => {
  try {
    if (!store.activeProfileId) return response.status(409).json({ error: '请先选择个人档案' });
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    if (body.profileId !== store.activeProfileId) return response.status(409).json({ error: '档案已切换，请重新核对' });
    if (typeof agent.readCatalogContext !== 'function') return response.status(409).json({ error: '当前引擎不支持读取选课系统目录' });
    const started = Date.now();
    const result = await agent.readCatalogContext();
    if (body.profileId !== store.activeProfileId) return response.status(409).json({ error: '档案已切换，请重新读取' });
    if (!result?.ok) {
      logCatalogFailure('刷新批次', result, started);
      return response.status(409).json({ error: result?.error || '读取选课系统信息失败' });
    }
    const ctx = result.context || {};
    response.json({ ok: true, context: {
      batches: Array.isArray(ctx.batches) ? ctx.batches : [], campus: ctx.campus || '', campusName: ctx.campusName || '',
      isMajor: ctx.isMajor === undefined || ctx.isMajor === null ? '' : String(ctx.isMajor),
      currentBatchCode: ctx.currentBatchCode || '', currentTypeCode: ctx.currentTypeCode || '', currentTypeName: ctx.currentTypeName || '',
      serverTime: ctx.serverTime || '', clockOffsetMs: ctx.clockOffsetMs, needBook: ctx.needBook || '', canSelectALLKC: ctx.canSelectALLKC || '',
      termHint: ctx.termHint || '', hintType: ctx.hintType || '', url: ctx.url || '',
    } });
  } catch (error) { next(error); }
});

app.post('/api/catalogs/read', async (request, response, next) => {
  try {
    const profileId = store.activeProfileId;
    if (!profileId) return response.status(409).json({ error: '请先选择个人档案' });
    const body = request.body && typeof request.body === 'object' ? request.body : {};
    if (body.profileId !== profileId) return response.status(409).json({ error: '档案已切换，请重新核对' });
    if (typeof agent.readCatalog !== 'function') return response.status(409).json({ error: '当前引擎不支持读取选课系统目录' });
    const options = {};
    for (const key of ['batchCode', 'batchName', 'teachingClassType', 'campus', 'term']) {
      if (body[key] !== undefined && body[key] !== null) {
        if (typeof body[key] !== 'string') return response.status(400).json({ error: key + ' 必须是字符串' });
        options[key] = body[key].trim();
      }
    }
    if (!options.batchCode) return response.status(400).json({ error: '请刷新批次后选择要导入的批次' });
    const started = Date.now();
    const result = await agent.readCatalog(options);
    if (store.activeProfileId !== profileId) return response.status(409).json({ error: '档案已切换，本次读取结果未保存，请重新读取' });
    if (!result?.ok) {
      logCatalogFailure('导入目录', result, started);
      return response.status(409).json({ error: result?.error || '读取选课系统课程列表失败' });
    }
    if (result.catalog?.batchCode !== options.batchCode) {
      logCatalogFailure('导入目录', { stage: 'batch' }, started);
      return response.status(409).json({ error: '返回的选课批次与所选批次不符，请刷新批次' });
    }
    const checked = validateCatalog(result.catalog);
    if (!checked.ok) return response.status(400).json({ error: checked.errors.join('；'), errors: checked.errors });
    const saved = library.saveCatalog(checked.catalog);
    const { rows, complete } = saved.catalog;
    agent.log('info', '目录已保存 · ' + rows.length + ' 个教学班 · ' + (complete ? '完整' : '不完整') + '（' + (Date.now() - started) + ' ms）');
    broadcast('state', agent.publicState());
    response.json({ ok: true, catalogId: saved.catalogId, fileName: saved.fileName, catalog: saved.catalog, items: saved.items, batches: result.batches });
  } catch (error) { next(error); }
});

library.register(app, () => broadcast('state', agent.publicState()));

// 分段重读本机时间，避免长定时器溢出，及时发现时钟变化。
const APPOINTMENT_SEGMENT_MAX_MS = 60 * 60 * 1000;
// 只容许运行中的短暂延迟。重启后已过期的预约一律待确认。
const APPOINTMENT_LATE_TOLERANCE_MS = 30 * 1000;

const appointmentClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: timer => clearTimeout(timer),
};
let appointmentTimer = null;
let appointmentGeneration = 0;

function clearAppointmentTimer() {
  if (appointmentTimer !== null) {
    appointmentClock.clearTimer(appointmentTimer);
    appointmentTimer = null;
  }
  appointmentGeneration += 1;
}

function saveAppointment(value) {
  const previous = store.state.appointment;
  store.state.appointment = value;
  try {
    store.save();
  } catch (error) {
    store.state.appointment = previous;
    throw error;
  }
  clearAppointmentTimer();
  broadcast('state', agent.publicState());
}

function appointmentSnapshot(taskIds, legacy = false) {
  // nextCheckAt is recalculated on startup, even when the task itself is unchanged.
  const tasks = store.state.courses.filter(task => taskIds.includes(task.id)).map(({ nextCheckAt, ...task }) => task);
  // Older snapshots include the original mode spelling in the hashed JSON.
  if (legacy) {
    for (const task of tasks) {
      if (Object.hasOwn(LEGACY_MODES, task.mode)) task.mode = LEGACY_MODES[task.mode];
    }
  }
  const { dryRun, portal, creditTerm, termCreditLimit, termCredits } = store.state.settings;
  const credits = creditTerm ? { creditTerm, termCreditLimit, termCredits } : undefined;
  return crypto.createHash('sha256').update(JSON.stringify({ tasks, dryRun, portal, credits })).digest('hex');
}

function matchesSnapshot(ids, snapshot) {
  return snapshot === appointmentSnapshot(ids) || snapshot === appointmentSnapshot(ids, true);
}

function hasRunnableTarget(taskIds) {
  return store.state.courses.some(task => taskIds.includes(task.id) && !TERMINAL_TASK_STATUSES.has(task.status) &&
    (!task.fallbackFor || task.pendingVerification || store.state.courses.some(primary =>
      primary.id === task.fallbackFor && primary.capacityRejected && primary.status !== 'paused')));
}

function appointmentMatches(appointment) {
  const ids = appointment.taskIds;
  if (!Array.isArray(ids) || new Set(ids).size !== ids.length) return false;
  const current = new Set(store.state.courses.map(task => task.id));
  return ids.every(id => current.has(id)) && hasRunnableTarget(ids) &&
    (appointment.autoConfirm === undefined || appointment.autoConfirm === store.state.settings.autoConfirm) &&
    matchesSnapshot(ids, appointment.snapshot);
}

async function fireAppointment(appointment) {
  if (appointment.profileId !== store.activeProfileId) {
    throw Object.assign(new Error('预约所属档案已切换，未执行'), { statusCode: 409 });
  }
  // Consume before handing off to the engine so a restart cannot fire it twice.
  saveAppointment({ ...appointment, status: 'fired' });
  try {
    const { taskIds, mode } = appointment;
    await agent.start(mode ? { taskIds, mode } : { taskIds });
  } catch (error) {
    if (store.activeProfileId === appointment.profileId && store.state.appointment?.id === appointment.id) {
      saveAppointment({ ...appointment, status: 'failed' });
    }
    throw error;
  }
}

function armAppointment(appointment) {
  clearAppointmentTimer();
  const generation = appointmentGeneration;
  const targetMs = Date.parse(appointment.scheduledAt || appointment.startAt);
  if (!Number.isFinite(targetMs)) {
    saveAppointment({ ...appointment, status: 'expired-pending-confirm', note: '预约时间无效，未自动运行（不自动补跑），请本人确认后重新预约' });
    return;
  }
  const remainingMs = targetMs - appointmentClock.now();
  const delayMs = Math.max(20, Math.min(remainingMs, APPOINTMENT_SEGMENT_MAX_MS));
  appointmentTimer = appointmentClock.setTimer(async () => {
    if (generation !== appointmentGeneration) return;
    appointmentTimer = null;
    if (store.state.appointment?.id !== appointment.id || store.state.appointment?.status !== 'scheduled') return;
    if (appointment.profileId !== store.activeProfileId) return;
    const nowMs = appointmentClock.now();
    if (nowMs < targetMs) {
      // 时钟回拨或分段定时提前回调：绝不提前触发，按当前墙钟剩余时间重新分段。
      armAppointment(appointment);
      return;
    }
    if (nowMs - targetMs > APPOINTMENT_LATE_TOLERANCE_MS) {
      try {
        const lateSeconds = Math.round((nowMs - targetMs) / 1000);
        saveAppointment({ ...appointment, status: 'expired-pending-confirm', note: `预约已过期（到点后迟到 ${lateSeconds} 秒，超过 ${APPOINTMENT_LATE_TOLERANCE_MS / 1000} 秒容差），可能因系统休眠或时钟跳变错过，不自动补跑，请本人确认后重约或立即执行` });
      } catch {
        console.warn('预约过期状态保存失败');
      }
      return;
    }
    const changed = !appointmentMatches(appointment);
    try {
      if (changed || agent.schedulerBusy) {
        saveAppointment({ ...appointment, status: 'expired-pending-confirm', note: '预约到点时任务不可执行、任务或执行设置已变化或引擎正忙，未自动运行（不自动补跑），请本人确认后重约' });
        return;
      }
      await fireAppointment(appointment);
    } catch {
      console.warn('预约触发或状态保存失败');
    }
  }, delayMs);
  appointmentTimer.unref?.();
}

function restoreAppointment() {
  clearAppointmentTimer();
  const appointment = store.state.appointment;
  if (!appointment || appointment.status !== 'scheduled') return;
  const scheduledAt = appointment.scheduledAt || appointment.startAt;
  const scheduledMs = Date.parse(scheduledAt);
  if (!store.activeProfileId || appointment.profileId !== store.activeProfileId || !Number.isFinite(scheduledMs) || scheduledMs <= appointmentClock.now()) {
    saveAppointment({ ...appointment, status: 'expired-pending-confirm', note: '预约已过期或所属档案已切换，重启后不自动补跑，请本人重新确认' });
    return;
  }
  armAppointment(appointment);
}

// 预约是否还能按原计划触发的自检：任务丢失、快照漂移、演练/入口设置变化都会让预约转待确认。
function appointmentProblems(appointment) {
  if (!appointment) return [];
  const problems = [];
  const ids = Array.isArray(appointment.taskIds) ? appointment.taskIds : [];
  const current = new Set(store.state.courses.map(task => task.id));
  const missing = ids.filter(id => !current.has(id));
  if (missing.length) problems.push({ code: "missing_tasks", message: "预约绑定的 " + missing.length + " 个任务已不在任务表（任务被删除或重建），到点不会执行，请取消后重新预约", count: missing.length });
  const s = store.state.settings || {};
  if (appointment.dryRun !== undefined && appointment.dryRun !== s.dryRun) problems.push({ code: "dry_run_changed", message: "演练开关与预约时不一致，到点不会执行，请重新预约" });
  if (appointment.portal !== undefined && appointment.portal !== s.portal) problems.push({ code: "portal_changed", message: "入口设置与预约时不一致，到点不会执行，请重新预约" });
  if (appointment.autoConfirm !== undefined && appointment.autoConfirm !== s.autoConfirm) problems.push({ code: "auto_confirm_changed", message: "自动确认设置与预约时不一致，到点不会执行，请重新预约" });
  if (!missing.length && appointment.snapshot && !matchesSnapshot(ids, appointment.snapshot)) problems.push({ code: "snapshot_changed", message: "预约绑定的任务已变化（增删/改班/改顺序/改模式/改学分都可能触发），到点不会执行，请重新预约" });
  return problems;
}

app.get('/api/appointment', (_req, res) => res.json({ appointment: store.state.appointment || null, problems: appointmentProblems(store.state.appointment) }));
async function createAppointment(req, res, isReconfirm = false) {
  const { profileId, confirm } = req.body;
  requireValue(profileId === store.activeProfileId, '档案已切换，请重新核对预约', 409);
  requireValue(Boolean(profileId), '请先选择个人档案', 409);
  requireValue(confirm === true, '请确认预约');
  // 旧预约和预设可省略模式，按绑定的任务启动。
  const bodyMode = storedTaskMode(req.body.mode);
  requireValue(req.body.mode === undefined || bodyMode, '预约模式必须是抢课(grab)或蹲课(snip)');
  const previous = store.state.appointment;
  if (req.body.appointmentId !== undefined || req.body.runNow === true) {
    requireValue(previous && previous.id === req.body.appointmentId, '预约已变化，请重新打开', 409);
  }
  if (isReconfirm) {
    requireValue(previous?.profileId === profileId && ['expired-pending-confirm', 'pending-confirm'].includes(previous.status), '当前没有待重新确认的预约', 409);
    requireValue(!bodyMode || bodyMode === previous.mode, '改约不能更换抢课/蹲课模式', 409);
    requireValue(Array.isArray(previous.taskIds) && previous.taskIds.length, '旧预约缺少绑定任务，请取消后重新创建', 409);
    if (req.body.taskIds !== undefined) {
      requireValue(JSON.stringify(req.body.taskIds) === JSON.stringify(previous.taskIds), '改约不能更换目标，请重新创建预约', 409);
    }
  }
  requireValue(store.state.courses.length > 0, '请先添加任务');
  requireValue(!agent.schedulerBusy, '请先停止运行中的任务', 409);
  const { dryRun, portal, autoConfirm } = store.state.settings;
  const mode = isReconfirm ? previous.mode : bodyMode;
  const modeLabel = mode === 'grab' ? '抢课' : '蹲课';
  let taskIds = store.state.courses.filter(task => !mode || storedTaskMode(task.mode || 'snip') === mode).map(task => task.id);
  if (mode && !isReconfirm) requireValue(taskIds.length > 0, '当前没有可预约的' + modeLabel + '任务', 409);
  const requestedTaskIds = isReconfirm ? previous.taskIds : req.body.taskIds;
  if (requestedTaskIds !== undefined) {
    requireValue(Array.isArray(requestedTaskIds) && requestedTaskIds.length > 0 && requestedTaskIds.every(id => typeof id === 'string'), '预约 taskIds 必须为非空字符串数组');
    requireValue(new Set(requestedTaskIds).size === requestedTaskIds.length, '预约 taskIds 不能重复');
    const found = new Set(taskIds);
    requireValue(requestedTaskIds.every(id => found.has(id)),
      mode ? '预约目标已变化，请重新选择' + modeLabel + '任务' : '预约目标已变化，请重新应用预设', 409);
    taskIds = requestedTaskIds.slice();
  }
  // 建预约前同样按最新目录回填，避免预约快照携带旧课程号/课名。
  const refreshedAppointment = refreshTasksFromCatalog(store.state.courses.filter(task => taskIds.includes(task.id)), path.join(store.profilesDir, String(store.activeProfileId || ''), 'catalogs'));
  if (refreshedAppointment.length) agent.log('info', '预约已按最新目录回填 ' + refreshedAppointment.length + ' 项课程号/课程名');
  const selected = new Set(taskIds);
  requireValue(includesWholeGroups(selected), '预约必须整组选择首选与备选', 409);
  requireValue(hasRunnableTarget(taskIds), '预约范围内没有可执行的任务，请先恢复任务或重新选择', 409);
  if (isReconfirm && req.body.runNow === true) {
    requireValue(appointmentMatches(previous), '任务或执行设置已变化，请核对后重新预约', 409);
    await fireAppointment(previous);
    return sendState(res);
  }
  const scheduledAt = instant(req.body.scheduledAt || req.body.startAt);
  requireValue(Date.parse(scheduledAt) > appointmentClock.now(), '请指定未来的预约时间');
  const appointment = { id: crypto.randomUUID(), profileId, scheduledAt, startAt: scheduledAt, status: 'scheduled', taskIds, ...(mode ? { mode } : {}), dryRun, portal, autoConfirm, snapshot: appointmentSnapshot(taskIds) };
  saveAppointment(appointment);
  armAppointment(appointment);
  sendState(res);
}
app.post(['/api/appointment', '/api/appointment/reconfirm'], (req, res) => createAppointment(req, res, req.path.endsWith('/reconfirm')));
function cancelAppointment(req, res) {
  requireValue(req.body?.profileId === store.activeProfileId, '档案已切换，请重新核对预约', 409);
  if (req.body.appointmentId !== undefined) requireValue(req.body.appointmentId === store.state.appointment?.id, '预约已变化，请重新打开', 409);
  saveAppointment(null);
  sendState(res);
}
app.delete('/api/appointment', cancelAppointment);
app.post('/api/appointment/cancel', cancelAppointment);

async function postStart(request, response, next) {
  try {
    const mode = parseModeInput(request);
    await agent.start(mode ? { mode } : {});
    sendState(response);
  } catch (error) {
    next(error);
  }
}

async function postStop(request, response, next) {
  try {
    const mode = parseModeInput(request);
    await agent.stop(mode ? { mode } : { logout: request.body?.logout === true });
    sendState(response);
  } catch (error) {
    next(error);
  }
}
async function postModeOnly(operation, request, response, next) {
  try {
    const mode = parseModeInput(request);
    if (!mode) return response.status(400).json({ error: 'mode 必须是 snip 或 grab' });
    await operation({ mode });
    sendState(response);
  } catch (error) {
    next(error);
  }
}
app.post('/api/login', async (request, response, next) => {
  try {
    if (request.body?.profileId != null) requireValue(request.body.profileId === store.activeProfileId, '档案已切换，请重新登录', 409);
    const target = request.body?.target;
    requireValue(target === undefined || ['selection', 'grades', 'academic', 'timetable'].includes(target), '登录目标无效', 400);
    await agent.login(target);
    sendState(response);
  } catch (error) {
    next(error);
  }
});
app.post('/api/start', postStart);
app.post('/api/start-mode', (request, response, next) => postModeOnly(agent.start.bind(agent), request, response, next));
app.post('/api/stop', postStop);
app.post('/api/stop-mode', (request, response, next) => postModeOnly(agent.stop.bind(agent), request, response, next));

app.use((error, _request, response, _next) => {
  if (!error.statusCode || error.statusCode >= 500) console.error(error);
  response.status(error.statusCode || 500).json({ error: error.message || '服务器错误' });
});

let server = null;

// 本机动态端口范围可能与浏览器和 fetch 禁用的端口重叠。
const blockedDynamicPorts = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

function startServer(port = PORT) {
  if (server) return Promise.resolve({ server, port: server.address().port, agent, store, shutdown });
  return new Promise((resolve, reject) => {
    const candidate = app.listen(port, '127.0.0.1');
    candidate.once('error', reject);
    let retries = 0;
    candidate.on('listening', () => {
      const actualPort = candidate.address().port;
      if (port === 0 && blockedDynamicPorts.has(actualPort)) {
        candidate.close(() => {
          if (++retries > 5) return reject(new Error('未能分配浏览器可用的本机端口'));
          candidate.listen(0, '127.0.0.1');
        });
        return;
      }
      server = candidate;
      restoreAppointment();
      console.log(`暨大选课工作台: http://127.0.0.1:${actualPort}`);
      console.log('仅监听本机。点击登录打开学校统一认证门户。');
      resolve({ server, port: actualPort, agent, store, shutdown });
    });
  });
}

async function shutdown({ exit = false } = {}) {
  clearAppointmentTimer();
  if (!server && !agent.runtime.running) return;
  console.log('\n正在停止...');
  await agent.stop().catch(() => {});
  for (const client of clients) client.end();
  clients.clear();
  if (server) {
    const closingServer = server;
    closingServer.closeIdleConnections?.();
    const closed = new Promise(resolve => closingServer.close(resolve));
    closingServer.closeAllConnections?.();
    await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 2_000))]);
    server = null;
  }
  if (exit) process.exit(0);
}

if (require.main === module) {
  startServer().catch(error => {
    console.error(error);
    process.exit(1);
  });
  process.on('SIGINT', () => shutdown({ exit: true }));
  process.on('SIGTERM', () => shutdown({ exit: true }));
}

const appointmentTestHooks = {
  policy: Object.freeze({ segmentMaxMs: APPOINTMENT_SEGMENT_MAX_MS, lateToleranceMs: APPOINTMENT_LATE_TOLERANCE_MS }),
  setClock({ now, setTimer, clearTimer } = {}) {
    clearAppointmentTimer();
    appointmentClock.now = typeof now === 'function' ? now : () => Date.now();
    appointmentClock.setTimer = typeof setTimer === 'function' ? setTimer : ((fn, ms) => setTimeout(fn, ms));
    appointmentClock.clearTimer = typeof clearTimer === 'function' ? clearTimer : (timer => clearTimeout(timer));
  },
  resetClock() { this.setClock({}); },
};

module.exports = { startServer, shutdown, appointmentTestHooks };
