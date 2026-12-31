const fs = require('node:fs');
const path = require('node:path');
const profileModel = require('./profile');
const { DEFAULTS: DEFAULT_APPEARANCE, isLightColor } = require('../public/lib/appearance');
const { storedTaskMode, DEFAULT_GRAB_ACTION_GAP_MS, normalizeTerm } = require('../public/lib/course-rules');

const LEGACY_MODES = Object.freeze({ snip: 'watch', grab: 'rush' });

const DEFAULT_SETTINGS = Object.freeze({
  portal: 'standard',
  snipMinSeconds: 20,
  snipMaxSeconds: 30,
  grabActionGapMs: DEFAULT_GRAB_ACTION_GAP_MS,
  autoConfirm: true,
  autoPickExperiment: false,
  dryRun: true,
  keepAlive: false,
  disableIdentityWarning: false,
  // 允许跳过「批次开放时间」本地等待（默认关闭）：开启后即使 course.beginTime 未到也会直接提交，
  // 用于学校已实际开放但目录里的批次起始时间过期/不准的场景。
  ignoreBatchOpenTime: false,
  maxAttempts: 8,
  baseBackoffMs: 1000,
  batchDeadlineAt: null,
  creditTerm: '',
  termCreditLimit: null,
  termCredits: null,
  termCreditLimits: [],
});

const DEFAULT_STATE = {
  settings: { ...DEFAULT_SETTINGS },
  courses: [],
  completed: [],
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function parseGrabActionGap(value) {
  const gap = typeof value === 'string' && value.trim() ? Number(value) : value;
  return Number.isFinite(gap) && gap >= 0 ? gap : null;
}

function validCredits(value) {
  return Number.isFinite(value) && value >= 0 && Number.isSafeInteger(Math.round(value * 100)) &&
    Number(value.toFixed(2)) === value;
}

function normalizeCreditValue(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const numeric = typeof value === 'string' ? Number(value.trim()) : value;
  return validCredits(numeric) ? numeric : null;
}

function validCreditSettings({ creditTerm, termCreditLimit, termCredits }) {
  if (creditTerm === '' && termCreditLimit === null && termCredits === null) return true;
  return typeof creditTerm === 'string' && creditTerm.trim().length > 0 && creditTerm.trim() !== '未识别学期' &&
    validCredits(termCreditLimit) && termCreditLimit > 0 && validCredits(termCredits);
}

function normalizeTermCreditLimits(input) {
  const byTerm = new Map();
  for (const item of Array.isArray(input) ? input : []) {
    if (!item || typeof item !== 'object') continue;
    const rawTerm = typeof item.term === 'string' ? item.term.trim() : '';
    const term = rawTerm ? normalizeTerm(rawTerm) : '';
    const limit = Number(item.termCreditLimit);
    if (!term || term === '未识别学期' || !validCredits(limit) || limit <= 0) continue;
    byTerm.set(term, { term, termCreditLimit: limit });
  }
  return [...byTerm.values()].sort((a, b) => b.term.localeCompare(a.term));
}

function upsertTermCreditLimit(list, termValue, limitValue) {
  const current = normalizeTermCreditLimits(list);
  const rawTerm = typeof termValue === 'string' ? termValue.trim() : '';
  const term = rawTerm ? normalizeTerm(rawTerm) : '';
  const limit = Number(limitValue);
  if (!term || term === '未识别学期' || !validCredits(limit) || limit <= 0) return current;
  const next = current.filter(item => item.term !== term);
  next.push({ term, termCreditLimit: limit });
  return next.sort((a, b) => b.term.localeCompare(a.term));
}

function normalizeSettingNames(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const settings = { ...input };
  for (const [legacy, current] of [
    ['watchMinSeconds', 'snipMinSeconds'],
    ['watchMaxSeconds', 'snipMaxSeconds'],
    ['rushActionGapMs', 'grabActionGapMs'],
  ]) {
    if (settings[current] === undefined && Object.hasOwn(settings, legacy)) settings[current] = settings[legacy];
    delete settings[legacy];
  }
  delete settings.rushRoundSeconds;
  return settings;
}

function normalizeSettings(savedSettings) {
  const source = normalizeSettingNames(savedSettings);
  const settings = { ...DEFAULT_SETTINGS, ...source };
  settings.portal = DEFAULT_SETTINGS.portal;
  const min = Number(source.snipMinSeconds);
  const max = Number(source.snipMaxSeconds);
  settings.snipMinSeconds = Number.isFinite(min) && min > 0 ? min : DEFAULT_SETTINGS.snipMinSeconds;
  settings.snipMaxSeconds = Number.isFinite(max) && max >= settings.snipMinSeconds ? max : DEFAULT_SETTINGS.snipMaxSeconds;
  settings.grabActionGapMs = parseGrabActionGap(source.grabActionGapMs) ?? DEFAULT_GRAB_ACTION_GAP_MS;
  settings.autoConfirm = typeof source.autoConfirm === 'boolean' ? source.autoConfirm : DEFAULT_SETTINGS.autoConfirm;
  settings.autoPickExperiment = typeof source.autoPickExperiment === 'boolean' ? source.autoPickExperiment : DEFAULT_SETTINGS.autoPickExperiment;
  settings.dryRun = typeof source.dryRun === 'boolean' ? source.dryRun : DEFAULT_SETTINGS.dryRun;
  if (!validCreditSettings(settings)) {
    settings.creditTerm = '';
    settings.termCreditLimit = null;
    settings.termCredits = null;
    settings.dryRun = true;
  }
  settings.termCreditLimits = normalizeTermCreditLimits(source.termCreditLimits);
  settings.keepAlive = source.keepAlive === true;
  settings.disableIdentityWarning = source.disableIdentityWarning === true;
  settings.ignoreBatchOpenTime = source.ignoreBatchOpenTime === true;
  const attempts = Number(source.maxAttempts);
  settings.maxAttempts = Number.isInteger(attempts) && attempts >= 1 && attempts <= 100 ? attempts : DEFAULT_SETTINGS.maxAttempts;
  settings.maxAttemptsExplicit = source.maxAttemptsExplicit === true || (source.maxAttemptsExplicit === undefined && settings.maxAttempts !== DEFAULT_SETTINGS.maxAttempts);
  const backoff = Number(source.baseBackoffMs);
  settings.baseBackoffMs = Number.isFinite(backoff) && backoff >= 0 ? backoff : DEFAULT_SETTINGS.baseBackoffMs;
  settings.batchDeadlineAt = source.batchDeadlineAt === undefined ? DEFAULT_SETTINGS.batchDeadlineAt : source.batchDeadlineAt;
  return settings;
}

function normalizeRecordMode(record) {
  const mode = storedTaskMode(record?.mode);
  return mode && mode !== record.mode ? { ...record, mode } : record;
}

const WITHDRAWAL_RESTART_HOLD_MESSAGE = '重启时退选结果未确认：请只读核对原课是否已退，禁止重复退选';

function normalizeCoursesForLoad(courses) {
  if (!Array.isArray(courses)) return [];
  const interrupted = new Set(courses
    .filter(item => item?.replacement?.group && item.replacement.withdrawalInFlight)
    .map(item => item.replacement.group));
  return courses.map(item => normalizeCourseForLoad(item, interrupted)).filter(Boolean);
}

function normalizeCourseForLoad(raw, interrupted = null) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const course = { ...normalizeRecordMode(raw) };
  if (course.replacement && typeof course.replacement === 'object' &&
      course.replacement.original && typeof course.replacement.original === 'object') {
    course.replacement = {
      ...course.replacement,
      original: { ...course.replacement.original, credit: normalizeCreditValue(course.replacement.original.credit) },
    };
  }
  const startMs = course.mode === 'grab' && course.startAt ? new Date(course.startAt).getTime() : NaN;
  const withdrawalInFlight = course.replacement?.withdrawalInFlight;
  if (withdrawalInFlight || interrupted?.has?.(course.replacement?.group)) {
    // 整组暂停。仅退选发起行的在途标记属于原课，其他行已有的选课核验仍须保留。
    if (withdrawalInFlight) {
      course.submissionInFlight = false;
      delete course.pendingVerification;
      delete course.pausedFromStatus;
    }
    course.replacement = { ...course.replacement, review: true };
    delete course.replacement.withdrawalInFlight;
    course.status = 'manual';
    course.nextCheckAt = 0;
    course.lastResult = { ...(course.lastResult || {}), checkedAt: new Date().toISOString(), message: WITHDRAWAL_RESTART_HOLD_MESSAGE };
  } else if (course.status === 'checking' || course.status === 'verifying' || course.submissionInFlight === true) {
    // A crash/restart during a check may have happened after a submission was sent.
    // Park it conservatively; it must be verified before any resubmission.
    if (!course.pausedFromStatus) course.pausedFromStatus = 'checking';
    course.status = 'paused';
    course.needsVerification = true;
    if (!course.needsVerificationReason) course.needsVerificationReason = '上次检查中断，需先核验结果';
    if (!course.pendingVerification) {
      course.pendingVerification = {
        reason: course.needsVerificationReason,
        updatedAt: new Date().toISOString(),
        term: course.term || '',
        batchCode: course.batchCode || '',
        teachingClassId: course.teachingClassId || '',
        testTeachingClassId: course.testTeachingClassId || '',
      };
    }
    course.nextCheckAt = 0;
  } else if (course.status === 'paused') {
    course.nextCheckAt = 0;
  } else {
    let nextCheckAt = Number.isFinite(startMs) ? Math.max(Date.now(), startMs) : 0;
    const persistedNext = Number(course.nextCheckAt);
    if (['retry-wait', 'full', 'pending-verification'].includes(course.status) && Number.isFinite(persistedNext)) {
      nextCheckAt = Math.max(nextCheckAt, persistedNext);
    }
    course.nextCheckAt = nextCheckAt;
  }
  return course;
}

function normalizeState(saved) {
  const source = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  const state = {};
  for (const key of Object.keys(source)) {
    if (!['settings', 'courses', 'completed'].includes(key)) state[key] = source[key];
  }
  state.settings = normalizeSettings(source.settings);
  if (state.appointment) state.appointment = normalizeRecordMode(state.appointment);
  if (source.settings?.portal && source.settings.portal !== state.settings.portal) {
    state.settings.dryRun = true;
    if (state.appointment?.status === 'scheduled') {
      state.appointment = {
        ...state.appointment,
        status: 'expired-pending-confirm',
        note: '选课入口已切换为本科生系统，请核对任务后重新预约',
      };
    }
  }
  state.courses = normalizeCoursesForLoad(source.courses);
  state.completed = Array.isArray(source.completed) ? source.completed.slice(0, 100).map(normalizeRecordMode) : [];
  return state;
}

function pendingKey(entry) {
  return [entry.term, entry.batchCode, entry.teachingClassId, entry.testTeachingClassId || ''].join('\u0001');
}

function mergePendingVerifications(existingList, incomingList) {
  const result = (Array.isArray(existingList) ? existingList : []).map(clone);
  const seen = new Set(result.map(pendingKey));
  for (const entry of (Array.isArray(incomingList) ? incomingList : [])) {
    const key = pendingKey(entry);
    if (!seen.has(key)) {
      result.push(clone(entry));
      seen.add(key);
    }
  }
  return result;
}

function pendingSummary(existingList, incomingList) {
  const existing = Array.isArray(existingList) ? existingList : [];
  const incoming = Array.isArray(incomingList) ? incomingList : [];
  const merged = mergePendingVerifications(existing, incoming);
  return {
    existing: existing.length,
    incoming: incoming.length,
    merged: merged.length,
    addedFromIncoming: merged.length - existing.length,
    keptExisting: existing.length,
  };
}

function describeCourse(course) {
  return { name: course.name, credits: course.credits, status: course.status };
}

function diffProfiles(existing, incoming) {
  const oldCourses = existing ? existing.courses : [];
  const newCourses = incoming.courses;
  const oldMap = new Map(oldCourses.map((course) => [profileModel.courseKey(course.name, course.credits), course]));
  const newMap = new Map(newCourses.map((course) => [profileModel.courseKey(course.name, course.credits), course]));
  const added = [];
  const changed = [];
  let unchanged = 0;
  for (const course of newCourses) {
    const key = profileModel.courseKey(course.name, course.credits);
    const old = oldMap.get(key);
    if (!old) added.push(describeCourse(course));
    else if (old.category !== course.category || old.group !== course.group || old.status !== course.status) {
      changed.push(describeCourse(course));
    } else unchanged += 1;
  }
  const removed = oldCourses.filter((course) => !newMap.has(profileModel.courseKey(course.name, course.credits))).map(describeCourse);
  const identity = existing ? {
    displayName: existing.displayName !== incoming.displayName ? { before: existing.displayName, after: incoming.displayName } : null,
    school: existing.school !== incoming.school ? { before: existing.school, after: incoming.school } : null,
    accountId: existing.accountId !== incoming.accountId ? { beforeUnmasked: true, afterUnmasked: true } : null,
  } : null;
  return {
    displayName: identity ? identity.displayName : null,
    school: identity ? identity.school : null,
    accountIdChanged: identity ? identity.accountId !== null : false,
    courses: { added, removed, changed, unchanged },
    plans: { before: existing ? existing.plans.length : 0, after: incoming.plans.length },
  };
}

function summarizeProfile(profile, updatedAt) {
  return {
    profileId: profile.profileId,
    displayName: profile.displayName,
    school: profile.school,
    maskedAccountId: profileModel.maskAccountId(profile.accountId),
    courseCount: profile.courses.length,
    planCount: profile.plans.length,
    updatedAt: updatedAt || null,
  };
}

function parseAppearance(value) {
  const { color, unrestricted } = value || {};
  if (typeof unrestricted !== 'boolean' || typeof color !== 'string' || !/^#[a-f0-9]{6}$/i.test(color)) return null;
  if (!unrestricted && !isLightColor(color)) return null;
  return { color: color.toLowerCase(), unrestricted };
}

class Store {
  constructor(filePath, options = {}) {
    this.filePath = filePath;
    this.runtimeDir = path.dirname(filePath);
    this.profilesDir = options.profilesDir || path.join(this.runtimeDir, 'profiles');
    this.activeFile = path.join(this.runtimeDir, 'active-profile.json');
    this.activeProfileId = null;
    this.profile = null;
    this.state = normalizeState(null);
    this.load();
  }

  _safeProfileId(profileId) {
    return typeof profileId === 'string' && profileModel.UUID_RE.test(profileId);
  }

  _workspacePath(profileId) {
    if (!profileId) return this.filePath;
    return path.join(this._workspaceDir(profileId), 'state.json');
  }

  _workspaceDir(profileId) {
    if (!profileId) return path.dirname(this.filePath);
    if (!this._safeProfileId(profileId)) throw new Error('profileId 必须是 UUID');
    return path.join(this.profilesDir, profileId);
  }

  _modeTasksPath(profileId, mode) {
    if (!['snip', 'grab'].includes(mode)) throw new Error('mode 必须是 snip 或 grab');
    return path.join(this._workspaceDir(profileId), mode + '-tasks.json');
  }

  _profilePath(profileId) {
    if (!this._safeProfileId(profileId)) throw new Error('profileId 必须是 UUID');
    return path.join(this.profilesDir, profileId, 'profile.json');
  }

  _loadModeTasks(filePath, mode, allowLegacy = true) {
    let raw;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (allowLegacy) {
        const legacyPath = path.join(path.dirname(filePath), LEGACY_MODES[mode] + '-tasks.json');
        return this._loadModeTasks(legacyPath, mode, false);
      }
      return { exists: false, tasks: [] };
    }
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.tasks) ? parsed.tasks : null);
      if (!list) throw new Error('任务文件必须是数组或 {tasks: []}');
      const tasks = list.map((item, index) => {
        if (!item || typeof item.id !== 'string' || !item.id.trim() || (item.mode != null && storedTaskMode(item.mode) !== mode)) {
          throw new Error(`第 ${index + 1} 个任务缺少有效 ID 或模式与文件不符`);
        }
        return { ...item, mode };
      });
      return { exists: true, tasks: normalizeCoursesForLoad(tasks) };
    } catch (error) {
      const failure = new Error(`${mode} 任务文件损坏，请检查 ${filePath} 后重试`, { cause: error });
      failure.code = 'CORRUPT_MODE_TASKS';
      failure.mode = mode;
      failure.path = filePath;
      throw failure;
    }
  }

  _loadWorkspace(filePath, profileId = null) {
    let state;
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      state = normalizeState(raw);
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn(`无法读取状态文件，将使用默认值: ${error.message}`);
      state = normalizeState(null);
    }
    const legacy = Array.isArray(state.courses) ? state.courses : [];
    const snip = this._loadModeTasks(this._modeTasksPath(profileId, 'snip'), 'snip');
    const grab = this._loadModeTasks(this._modeTasksPath(profileId, 'grab'), 'grab');
    if (snip.exists || grab.exists) {
      const legacySnip = legacy.filter(course => course.mode !== 'grab');
      const legacyGrab = legacy.filter(course => course.mode === 'grab');
      state.courses = [
        ...(snip.exists ? snip.tasks : legacySnip),
        ...(grab.exists ? grab.tasks : legacyGrab),
      ];
    }
    return state;
  }

  _readProfile(profileId) {
    if (!this._safeProfileId(profileId)) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(this._profilePath(profileId), 'utf8'));
      const checked = profileModel.validateProfile(raw);
      if (!checked.ok) {
        console.warn(`档案文件无效，已忽略 ${profileId}: ${checked.errors.join('；')}`);
        return null;
      }
      return checked.profile;
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn(`无法读取档案 ${profileId}: ${error.message}`);
      return null;
    }
  }

  load() {
    let pointerId = null;
    this.hideDefaultWorkspace = false;
    this.appearance = DEFAULT_APPEARANCE;
    try {
      const pointer = JSON.parse(fs.readFileSync(this.activeFile, 'utf8'));
      this.appearance = parseAppearance(pointer?.appearance) || DEFAULT_APPEARANCE;
      this.hideDefaultWorkspace = pointer?.hideDefaultWorkspace === true;
      if (pointer && (pointer.profileId === null || typeof pointer.profileId === 'string')) pointerId = pointer.profileId;
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn(`无法读取当前档案指针，将使用默认工作区: ${error.message}`);
    }
    if (pointerId) {
      const profile = this._readProfile(pointerId);
      if (profile) {
        this.activeProfileId = profile.profileId;
        this.profile = profile;
        this.state = this._loadWorkspace(this._workspacePath(profile.profileId), profile.profileId);
        this.state.profileId = profile.profileId;
        return;
      }
      console.warn(`当前档案不存在或已损坏，回到默认工作区: ${pointerId}`);
    }
    this.activeProfileId = null;
    this.profile = null;
    this.state = this._loadWorkspace(this.filePath, null);
  }

  _writeAtomic(filePath, text) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, text, 'utf8');
    try {
      fs.renameSync(tempPath, filePath);
    } catch (error) {
      if (!['EXDEV', 'EPERM', 'EACCES', 'EBUSY', 'EEXIST'].includes(error.code)) throw error;
      try {
        fs.copyFileSync(tempPath, filePath);
        fs.unlinkSync(tempPath);
      } catch (fallbackError) {
        fallbackError.message = `无法保存任务状态（${fallbackError.code || 'UNKNOWN'}）：${fallbackError.message}`;
        throw fallbackError;
      }
    }
  }

  _writeAtomically(files) {
    const backups = files.map(file => {
      try {
        return { exists: true, content: fs.readFileSync(file.path) };
      } catch (error) {
        if (error.code === 'ENOENT') return { exists: false, content: null };
        throw error;
      }
    });
    const written = [];
    try {
      for (const file of files) {
        this._writeAtomic(file.path, file.text);
        written.push(file);
      }
    } catch (error) {
      for (let index = written.length - 1; index >= 0; index -= 1) {
        try {
          if (backups[index].exists) this._writeAtomic(written[index].path, backups[index].content);
          else if (fs.existsSync(written[index].path)) fs.unlinkSync(written[index].path);
        } catch (_) {}
      }
      throw error;
    }
  }

  activePointer(profileId, hideDefaultWorkspace = this.hideDefaultWorkspace, appearance = this.appearance) {
    const pointer = hideDefaultWorkspace ? { profileId, hideDefaultWorkspace } : { profileId };
    if (appearance.unrestricted || appearance.color !== DEFAULT_APPEARANCE.color) pointer.appearance = appearance;
    return JSON.stringify(pointer, null, 2) + '\n';
  }

  saveAppearance(value) {
    const appearance = parseAppearance(value);
    if (!appearance) return false;
    this._writeAtomic(this.activeFile, this.activePointer(this.activeProfileId, this.hideDefaultWorkspace, appearance));
    this.appearance = appearance;
    return true;
  }

  save(hideDefaultWorkspace = this.hideDefaultWorkspace) {
    const profileId = this.activeProfileId;
    const tasks = Array.isArray(this.state.courses) ? this.state.courses.map(normalizeRecordMode) : [];
    const snipTasks = tasks.filter(course => course.mode !== 'grab');
    const grabTasks = tasks.filter(course => course.mode === 'grab');
    const { courses: _courses, ...baseState } = this.state;
    this._writeAtomically([
      { path: this._modeTasksPath(profileId, 'snip'), text: `${JSON.stringify(snipTasks, null, 2)}\n` },
      { path: this._modeTasksPath(profileId, 'grab'), text: `${JSON.stringify(grabTasks, null, 2)}\n` },
      { path: this._workspacePath(profileId), text: `${JSON.stringify(baseState, null, 2)}\n` },
      ...(hideDefaultWorkspace === this.hideDefaultWorkspace ? [] : [
        { path: this.activeFile, text: this.activePointer(profileId, hideDefaultWorkspace) },
      ]),
    ]);
    this.hideDefaultWorkspace = hideDefaultWorkspace;
  }

  snapshot() {
    return clone(this.state);
  }

  queryTimes(profile) {
    const file = path.join(this._workspaceDir(profile.profileId), 'query-times.json');
    let record;
    try { record = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
    if (record.profileId !== profile.profileId || record.accountId !== profile.accountId) return {};
    return { academic: record.academic, grades: record.grades };
  }

  recordQueryTime(kind) {
    const { profileId, accountId } = this.profile;
    const record = { profileId, accountId, ...this.queryTimes(this.profile), [kind]: new Date().toISOString() };
    this._writeAtomic(path.join(this._workspaceDir(profileId), 'query-times.json'), JSON.stringify(record) + '\n');
  }

  listProfiles() {
    const entries = [];
    try {
      for (const name of fs.readdirSync(this.profilesDir)) {
        if (!this._safeProfileId(name)) continue;
        const profile = this._readProfile(name);
        if (!profile) continue;
        let updatedAt = null;
        try { updatedAt = fs.statSync(this._profilePath(name)).mtime.toISOString(); } catch (_) {}
        const summary = summarizeProfile(profile, updatedAt);
        try { summary.queryTimes = this.queryTimes(profile); }
        catch { summary.queryTimeError = true; }
        entries.push(summary);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn(`无法读取档案目录: ${error.message}`);
    }
    entries.sort((a, b) => (Date.parse(b.updatedAt || 0) || 0) - (Date.parse(a.updatedAt || 0) || 0) || a.displayName.localeCompare(b.displayName));
    return entries;
  }

  getProfile(profileId) {
    return this._readProfile(profileId);
  }

  _writeProfile(profile) {
    const checked = profileModel.validateProfile(profile);
    if (!checked.ok) throw new Error(`档案无法保存：${checked.errors.join('；')}`);
    const clean = checked.profile;
    this._writeAtomic(this._profilePath(clean.profileId), profileModel.serializeProfile(clean));
    return clean;
  }

  updateAccountId(profileId, previousAccountId, accountId) {
    const profile = this._readProfile(profileId);
    if (!profile || profileId !== this.activeProfileId || profile.profileId !== profileId || profile.accountId !== previousAccountId) {
      throw Object.assign(new Error('档案或学号已变化，请重新打开修改窗口'), { statusCode: 409 });
    }
    this.profile = this._writeProfile({ ...profile, accountId });
  }

  updateProfileInfo(profileId, info) {
    const opts = info && typeof info === 'object' && !Array.isArray(info) ? info : {};
    for (const key of ['previousDisplayName', 'previousSchool', 'previousAccountId', 'displayName', 'school', 'accountId']) {
      if (typeof opts[key] !== 'string') throw Object.assign(new Error(`${key} 必须是字符串`), { statusCode: 400 });
    }
    const displayName = opts.displayName.trim();
    const school = opts.school.trim();
    const accountId = opts.accountId.trim();
    if (!displayName) throw Object.assign(new Error('显示名称（昵称）不能为空'), { statusCode: 400 });
    if (!school) throw Object.assign(new Error('学校 school 不能为空'), { statusCode: 400 });
    if (!/^[0-9]{1,20}$/.test(accountId)) throw Object.assign(new Error('学号（accountId）必须是 1–20 位纯数字，请填写本人学号'), { statusCode: 400 });
    const profile = this._readProfile(profileId);
    if (!profile || profileId !== this.activeProfileId || profile.profileId !== profileId
      || profile.displayName !== opts.previousDisplayName
      || profile.school !== opts.previousSchool
      || profile.accountId !== opts.previousAccountId) {
      throw Object.assign(new Error('档案信息已变化，请重新打开修改窗口'), { statusCode: 409 });
    }
    this.profile = this._writeProfile({ ...profile, displayName, school, accountId });
    return this.profile;
  }

  createProfile(input = {}) {
    const opts = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    for (const key of ['displayName', 'school', 'accountId']) {
      if (opts[key] !== undefined && typeof opts[key] !== 'string') {
        const error = new Error(`${key} 必须是字符串`);
        error.statusCode = 400;
        throw error;
      }
    }
    let draft;
    try {
      draft = profileModel.createBlankProfile(opts);
    } catch (error) {
      error.statusCode = 400;
      throw error;
    }
    let checked = profileModel.validateProfile(draft);
    if (!checked.ok) {
      const error = new Error(checked.errors.join('；'));
      error.statusCode = 400;
      throw error;
    }
    while (fs.existsSync(path.dirname(this._profilePath(checked.profile.profileId)))) {
      checked = profileModel.validateProfile(profileModel.createBlankProfile(opts));
    }
    const saved = this._writeProfile(checked.profile);
    const emptyState = normalizeState(null);
    if (!fs.existsSync(this._workspacePath(saved.profileId))) {
      this._writeAtomic(this._workspacePath(saved.profileId), `${JSON.stringify(emptyState, null, 2)}\n`);
    }
    return saved;
  }

  activateProfile(profileId) {
    const targetId = (profileId === undefined || profileId === 'default') ? null : profileId;
    if (targetId !== null && !this._safeProfileId(targetId)) {
      const error = new Error('profileId 必须是 UUID 或 default');
      error.statusCode = 400;
      throw error;
    }
    if (targetId === this.activeProfileId) return this.profile;
    let nextProfile = null;
    if (targetId) {
      nextProfile = this._readProfile(targetId);
      if (!nextProfile) {
        const error = new Error(`档案不存在: ${targetId}`);
        error.statusCode = 404;
        throw error;
      }
    }
    this.save();
    const workspace = this._loadWorkspace(this._workspacePath(targetId), targetId);
    if (targetId) workspace.profileId = targetId;
    this._writeAtomic(this.activeFile, this.activePointer(targetId));
    this.activeProfileId = targetId;
    this.profile = nextProfile;
    this.state = workspace;
    return nextProfile;
  }

  previewProfileImport(rawProfile) {
    const checked = profileModel.validateProfile(rawProfile);
    if (!checked.ok) return { ok: false, status: 400, errors: checked.errors };
    const incoming = checked.profile;
    const existing = this._readProfile(incoming.profileId);
    const common = {
      profileId: incoming.profileId,
      profile: summarizeProfile(incoming, null),
      changes: diffProfiles(existing, incoming),
    };
    if (!existing) {
      return {
        ok: true,
        action: 'create',
        ...common,
        baseFingerprint: null,
        pending: pendingSummary([], incoming.pendingVerifications || []),
      };
    }
    if (existing.school !== incoming.school || existing.accountId !== incoming.accountId) {
      return { ok: false, status: 409, errors: ['profileId 相同但身份不一致（school/accountId 不同），拒绝覆盖；请作为新档案导入或核对文件'] };
    }
    return {
      ok: true,
      action: 'update',
      ...common,
      existing: summarizeProfile(existing, null),
      baseFingerprint: profileModel.profileFingerprint(existing),
      pending: pendingSummary(existing.pendingVerifications || [], incoming.pendingVerifications || []),
    };
  }

  applyProfileImport(rawProfile, opts = {}) {
    const preview = this.previewProfileImport(rawProfile);
    if (!preview.ok) return preview;
    if (opts.confirmed !== true) return { ok: false, status: 400, errors: ['导入档案必须经本人确认预览与身份'] };
    const checked = profileModel.validateProfile(rawProfile);
    const incoming = checked.profile;
    const existing = this._readProfile(incoming.profileId);
    let saved;
    if (existing) {
      if (!opts.baseFingerprint) return { ok: false, status: 400, errors: ['缺少预览指纹 baseFingerprint，请先预览差异'] };
      if (opts.baseFingerprint !== preview.baseFingerprint) {
        return { ok: false, status: 409, errors: ['当前档案已变化，请重新预览差异后再确认导入'] };
      }
      const merged = clone(existing);
      merged.displayName = incoming.displayName;
      merged.courses = clone(incoming.courses);
      merged.plans = clone(incoming.plans);
      const pending = mergePendingVerifications(existing.pendingVerifications || [], incoming.pendingVerifications || []);
      if (pending.length) merged.pendingVerifications = pending;
      else delete merged.pendingVerifications;
      saved = this._writeProfile(merged);
      if (this.activeProfileId === saved.profileId) this.profile = saved;
    } else {
      saved = this._writeProfile(incoming);
    }
    return { ok: true, action: existing ? 'update' : 'create', profile: saved };
  }

  resolveProfileId(value) {
    if (value === 'active') return this.activeProfileId;
    return typeof value === 'string' && this._safeProfileId(value) ? value : null;
  }

  previewCourseListImport(profileId, payload) {
    const targetId = this.resolveProfileId(profileId);
    if (!targetId) {
      return { ok: false, status: profileId === 'active' ? 409 : 404, errors: [profileId === 'active' ? '当前没有正在使用的档案；请先新建或导入档案' : '档案不存在'] };
    }
    const profile = this._readProfile(targetId);
    if (!profile) return { ok: false, status: 404, errors: ['档案不存在'] };
    return profileModel.previewCourseListImport(profile, payload);
  }

  applyCourseListImport(profileId, payload, opts = {}) {
    const targetId = this.resolveProfileId(profileId);
    if (!targetId) {
      return { ok: false, status: profileId === 'active' ? 409 : 404, errors: [profileId === 'active' ? '当前没有正在使用的档案；请先新建或导入档案' : '档案不存在'] };
    }
    const profile = this._readProfile(targetId);
    if (!profile) return { ok: false, status: 404, errors: ['档案不存在'] };
    const preview = profileModel.previewCourseListImport(profile, payload);
    if (!preview.ok) return { ok: false, status: 400, errors: preview.errors || ['清单无效'] };
    if (opts.confirmed !== true) {
      return { ok: false, status: 400, errors: ['导入课程清单必须经本人确认差异预览与当前档案'] };
    }
    if (!opts.baseFingerprint) return { ok: false, status: 400, errors: ['缺少预览指纹 baseFingerprint，请先预览差异'] };
    if (opts.baseFingerprint !== preview.baseFingerprint) {
      return { ok: false, status: 409, errors: ['当前档案已变化，请重新预览差异后再确认导入'] };
    }
    let next;
    try {
      next = profileModel.applyCourseListImport(profile, preview, { confirmed: true });
    } catch (error) {
      return { ok: false, status: 409, errors: [error.message] };
    }
    const saved = this._writeProfile(next);
    if (this.activeProfileId === saved.profileId) this.profile = saved;
    return { ok: true, profile: saved, preview };
  }

  queryCompleted(filters = {}) {
    const all = Array.isArray(this.state.completed) ? this.state.completed : [];
    const q = typeof filters.q === 'string' ? filters.q.trim().toLowerCase() : '';
    const mode = filters.mode;
    const status = filters.status;
    const fromMs = filters.fromMs;
    const toMs = filters.toMs;
    const limitRaw = Number.isFinite(filters.limit) ? Math.trunc(filters.limit) : 50;
    const limit = Math.min(200, Math.max(1, limitRaw));
    const offset = Number.isFinite(filters.offset) ? Math.max(0, Math.trunc(filters.offset)) : 0;
    const filtered = all.filter((entry) => {
      if (!entry || typeof entry !== 'object') return false;
      if (mode && mode !== 'all' && entry.mode !== mode) return false;
      const already = entry.result && entry.result.alreadySelected === true;
      if (status === 'selected' && already) return false;
      if (status === 'alreadySelected' && !already) return false;
      if (q) {
        const haystack = [entry.courseNumber, entry.courseName, entry.teachingClassId,
          entry.result && entry.result.courseName, entry.result && entry.result.teachingClassId,
          entry.result && entry.result.teacher].filter(Boolean).join(' ').toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      const at = Date.parse(entry.selectedAt || entry.createdAt || '');
      if (Number.isFinite(fromMs) && (!Number.isFinite(at) || at < fromMs)) return false;
      if (Number.isFinite(toMs) && (!Number.isFinite(at) || at > toMs)) return false;
      return true;
    });
    return { total: filtered.length, items: clone(filtered.slice(offset, offset + limit)), limit, offset };
  }
}

module.exports = {
  Store,
  DEFAULT_STATE,
  DEFAULT_SETTINGS,
  normalizeState,
  normalizeSettings,
  normalizeSettingNames,
  LEGACY_MODES,
  validCreditSettings,
  validCredits,
  normalizeCreditValue,
  parseGrabActionGap,
  normalizeTermCreditLimits,
  upsertTermCreditLimit,
  normalizeCourseForLoad,
  mergePendingVerifications,
  summarizeProfile,
};
