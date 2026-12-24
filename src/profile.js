// v1 profile / course-list validation model used by the web front-end and desktop app
// (v1 profile, five-field course-list, import preview/confirm).
// Dependency-free CommonJS; no personal data lives in this file.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.Grab = root.Grab || {};
    root.Grab.Model = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SCHEMA_VERSION = 1;
  const CANDIDATE_STATUS = ['待修', '待重修'];
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const SECRET_KEYS = new Set([
    'password', 'passwd', 'pwd', 'token', 'cookie', 'cookies', 'sessionid',
    'session_id', 'jsessionid', 'credential', 'credentials', 'idtoken', 'access_token'
  ]);

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function normalizeName(name) {
    return String(name == null ? '' : name).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  }

  function courseKey(name, credits) {
    return normalizeName(name) + '#' + Number(credits);
  }

  function isValidCredit(credits) {
    return typeof credits === 'number' && Number.isFinite(credits) && credits > 0;
  }

  function findSecretKeys(value, path, out) {
    out = out || [];
    const base = path || '';
    if (Array.isArray(value)) {
      value.forEach((v, i) => findSecretKeys(v, base + '[' + i + ']', out));
    } else if (isPlainObject(value)) {
      for (const k of Object.keys(value)) {
        const keyNorm = k.toLowerCase().replace(/[-_\s]/g, '');
        const here = base ? base + '.' + k : k;
        if (SECRET_KEYS.has(keyNorm) || SECRET_KEYS.has(k.toLowerCase())) {
          out.push(here);
        } else {
          findSecretKeys(value[k], here, out);
        }
      }
    }
    return out;
  }

  function createUuid() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (globalThis.crypto && globalThis.crypto.getRandomValues) globalThis.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  }

  function maskAccountId(accountId) {
    const s = String(accountId == null ? '' : accountId);
    if (!s) return '(未填写)';
    if (s.length <= 3) return '***';
    if (s.length <= 6) return '***' + s.slice(-2);
    return s.slice(0, 2) + '****' + s.slice(-2);
  }

  function cleanCourseItem(item) {
    const out = {
      name: item.name.trim(),
      credits: item.credits,
      category: item.category,
      group: item.group,
      status: item.status
    };
    if (typeof item.courseNumber === 'string' && item.courseNumber.trim()) {
      out.courseNumber = item.courseNumber.trim();
    }
    if (typeof item.weight === 'number' && Number.isFinite(item.weight) && item.weight >= 0) {
      out.weight = item.weight;
    }
    return out;
  }

  function validateCourseItem(item, label, opts) {
    const errors = [];
    const prefix = label || '课程';
    const options = opts || {};
    if (!isPlainObject(item)) return [prefix + ' 必须是对象'];
    if (typeof item.name !== 'string' || !item.name.trim()) errors.push(prefix + ' 课程名必须是非空字符串');
    if (!isValidCredit(item.credits)) errors.push(prefix + ' 学分必须是大于 0 的数字');
    if (typeof item.category !== 'string') errors.push(prefix + ' 课程类别必须是字符串');
    if (typeof item.group !== 'string') errors.push(prefix + ' 课程组必须是字符串');
    if (CANDIDATE_STATUS.indexOf(item.status) === -1) {
      errors.push(prefix + ' 状态须为 待修 或 待重修');
    }
    if ('courseNumber' in item && item.courseNumber !== undefined && item.courseNumber !== null && typeof item.courseNumber !== 'string') {
      errors.push(prefix + ' courseNumber 若为数字字符须写成字符串，以保留前导零');
    }
    if ('weight' in item && item.weight !== undefined && item.weight !== null &&
        (typeof item.weight !== 'number' || !Number.isFinite(item.weight) || item.weight < 0)) {
      errors.push(prefix + ' weight 必须是非负数字');
    }
    if (options.onlyFiveFields) {
      for (const k of Object.keys(item)) {
        if (['name', 'credits', 'category', 'group', 'status'].indexOf(k) === -1) {
          errors.push(prefix + ' 含非清单字段：' + k);
        }
      }
    }
    return errors;
  }

  function validateTarget(raw, label) {
    const errors = [];
    const prefix = label || '目标';
    if (!isPlainObject(raw)) return { errors: [prefix + ' 必须是对象'] };
    if (typeof raw.teachingClassId !== 'string' || !raw.teachingClassId.trim()) {
      errors.push(prefix + ' 缺少教学班 teachingClassId（字符串）');
    }
    if (raw.testTeachingClassId !== undefined && raw.testTeachingClassId !== null && typeof raw.testTeachingClassId !== 'string') {
      errors.push(prefix + ' testTeachingClassId 必须是字符串');
    }
    if (raw.courseNumber !== undefined && typeof raw.courseNumber !== 'string') {
      errors.push(prefix + ' courseNumber 必须是字符串');
    }
    for (const flag of ['confirmed', 'needsReview']) {
      if (flag in raw && typeof raw[flag] !== 'boolean') errors.push(prefix + ' ' + flag + ' 必须是布尔值');
    }
    if (errors.length) return { errors };
    const out = {
      courseNumber: typeof raw.courseNumber === 'string' ? raw.courseNumber : '',
      teachingClassId: raw.teachingClassId.trim(),
      testTeachingClassId: raw.testTeachingClassId == null ? '' : raw.testTeachingClassId
    };
    for (const k of ['courseName', 'teacherName', 'teachingPlace', 'teachingClassType', 'isMajor', 'campus', 'reviewReason']) {
      if (typeof raw[k] === 'string') out[k] = raw[k];
    }
    if (raw.hasTest !== undefined) out.hasTest = raw.hasTest;
    if (typeof raw.confirmed === 'boolean') out.confirmed = raw.confirmed;
    if (raw.needsReview === true) out.needsReview = true;
    return { errors: [], target: out };
  }

  function cleanPendingEntry(raw) {
    if (!isPlainObject(raw)) return null;
    if (typeof raw.term !== 'string' || typeof raw.batchCode !== 'string' || typeof raw.teachingClassId !== 'string') return null;
    return {
      term: raw.term,
      batchCode: raw.batchCode,
      teachingClassId: raw.teachingClassId,
      testTeachingClassId: typeof raw.testTeachingClassId === 'string' ? raw.testTeachingClassId : '',
      courseNumber: typeof raw.courseNumber === 'string' ? raw.courseNumber : '',
      courseName: typeof raw.courseName === 'string' ? raw.courseName : '',
      reason: typeof raw.reason === 'string' ? raw.reason : '结果待核验',
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
      lastMessage: typeof raw.lastMessage === 'string' ? raw.lastMessage : ''
    };
  }

  function validateProfile(raw) {
    const errors = [];
    if (!isPlainObject(raw)) return { ok: false, errors: ['档案必须是 JSON 对象'], profile: null };
    const secretPaths = findSecretKeys(raw);
    if (secretPaths.length) errors.push('档案不得包含口令或登录令牌字段：' + secretPaths.join(', '));
    if (raw.schemaVersion !== SCHEMA_VERSION) errors.push('schemaVersion 必须为 1');
    if (typeof raw.profileId !== 'string' || !UUID_RE.test(raw.profileId)) {
      errors.push('profileId 必须是合法 UUID 字符串');
    }
    if (typeof raw.displayName !== 'string') errors.push('displayName 必须是字符串');
    if (typeof raw.school !== 'string' || !raw.school.trim()) errors.push('school 必须是非空字符串');
    if (typeof raw.accountId !== 'string') errors.push('accountId 必须是字符串（保留前导零）');

    const courses = [];
    if (!Array.isArray(raw.courses)) errors.push('courses 必须是数组');
    else {
      const seen = new Map();
      raw.courses.forEach((item, i) => {
        const itemErrors = validateCourseItem(item, 'courses[' + i + ']');
        errors.push.apply(errors, itemErrors);
        if (!itemErrors.length) {
          const k = courseKey(item.name, item.credits);
          if (seen.has(k)) {
            errors.push('courses[' + i + '] 与 courses[' + seen.get(k) + '] 重复（同规范化名称与学分）');
          } else seen.set(k, i);
          courses.push(cleanCourseItem(item));
        }
      });
    }

    const plans = [];
    if (!Array.isArray(raw.plans)) errors.push('plans 必须是数组');
    else {
      raw.plans.forEach((p, i) => {
        if (!isPlainObject(p)) { errors.push('plans[' + i + '] 必须是对象'); return; }
        if (typeof p.term !== 'string' || !p.term.trim()) errors.push('plans[' + i + '].term 必须是非空字符串');
        if (typeof p.batchCode !== 'string' || !p.batchCode.trim()) errors.push('plans[' + i + '].batchCode 必须是非空字符串');
        if (!Array.isArray(p.targets)) { errors.push('plans[' + i + '].targets 必须是数组'); return; }
        const targets = [];
        p.targets.forEach((t, j) => {
          const r = validateTarget(t, 'plans[' + i + '].targets[' + j + ']');
          errors.push.apply(errors, r.errors);
          if (r.target) targets.push(r.target);
        });
        if (typeof p.term === 'string' && p.term.trim() && typeof p.batchCode === 'string' && p.batchCode.trim()) {
          plans.push({ term: p.term, batchCode: p.batchCode, targets });
        }
      });
    }

    const pending = [];
    if (raw.pendingVerifications !== undefined) {
      if (!Array.isArray(raw.pendingVerifications)) errors.push('pendingVerifications 必须是数组');
      else {
        raw.pendingVerifications.forEach((item, i) => {
          const entry = cleanPendingEntry(item);
          if (!entry) errors.push('pendingVerifications[' + i + '] 格式不正确');
          else pending.push(entry);
        });
      }
    }

    if (errors.length) return { ok: false, errors, profile: null };
    const profile = {
      schemaVersion: SCHEMA_VERSION,
      profileId: raw.profileId,
      displayName: raw.displayName,
      school: raw.school,
      accountId: raw.accountId,
      courses,
      plans
    };
    if (pending.length) profile.pendingVerifications = pending;
    return { ok: true, errors: [], profile };
  }

  function createBlankProfile(opts) {
    const o = opts || {};
    if (o.accountId !== undefined && typeof o.accountId !== 'string') {
      throw new Error('accountId 必须是字符串，以保留前导零');
    }
    return {
      schemaVersion: SCHEMA_VERSION,
      profileId: createUuid(),
      displayName: typeof o.displayName === 'string' && o.displayName.trim() ? o.displayName.trim() : '未命名档案',
      school: typeof o.school === 'string' && o.school.trim() ? o.school.trim() : 'JNU',
      accountId: o.accountId || '',
      courses: [],
      plans: []
    };
  }

  function serializeProfile(profile) {
    const v = validateProfile(profile);
    if (!v.ok) throw new Error('档案无法保存：' + v.errors.join('；'));
    return JSON.stringify(v.profile, null, 2) + '\n';
  }

  function profileFingerprint(profile) {
    const v = validateProfile(profile);
    if (!v.ok) return '';
    return JSON.stringify(v.profile);
  }

  function parseCourseListPayload(payload) {
    const errors = [];
    if (!isPlainObject(payload)) return { ok: false, errors: ['清单文件必须是 JSON 对象'], courses: [] };
    if (payload.schemaVersion !== 1) errors.push('清单 schemaVersion 必须为 1');
    if (payload.kind !== 'course-list' && payload.kind !== 'credit-plan') {
      errors.push('清单 kind 必须为 course-list（或 credit-plan），当前为：' + String(payload.kind));
    }
    if (!Array.isArray(payload.courses)) {
      errors.push('清单 courses 必须是数组');
      return { ok: false, errors, courses: [] };
    }
    const sourceKind = payload.kind;
    const clean = [];
    const seen = new Map();
    payload.courses.forEach((item, i) => {
      if (sourceKind === 'credit-plan' && isPlainObject(item) && item.status === '已通过') return;
      const itemErrors = validateCourseItem(item, 'courses[' + i + ']', { onlyFiveFields: sourceKind === 'course-list' });
      errors.push.apply(errors, itemErrors);
      if (!itemErrors.length) {
        const k = courseKey(item.name, item.credits);
        if (seen.has(k)) {
          errors.push('courses[' + i + '] 与 courses[' + seen.get(k) + '] 为重复课程（规范化名称+学分相同）');
        } else {
          seen.set(k, i);
          clean.push(sourceKind === 'course-list' ? {
            name: item.name.trim(),
            credits: item.credits,
            category: item.category,
            group: item.group,
            status: item.status
          } : cleanCourseItem(item));
        }
      }
    });
    return { ok: errors.length === 0, errors, courses: clean, sourceKind };
  }

  function previewCourseListImport(profile, payload) {
    const pv = validateProfile(profile);
    if (!pv.ok) return { ok: false, errors: ['当前档案无效，请先新建或修正档案：' + pv.errors.join('；')] };
    const parsed = parseCourseListPayload(payload);
    if (!parsed.ok) return { ok: false, errors: parsed.errors };

    const oldCourses = pv.profile.courses;
    const newCourses = parsed.courses;
    const oldMap = new Map(oldCourses.map((c) => [courseKey(c.name, c.credits), c]));
    const newMap = new Map(newCourses.map((c) => [courseKey(c.name, c.credits), c]));

    const added = [];
    const unchanged = [];
    const changed = [];
    const removed = [];

    for (const item of newCourses) {
      const k = courseKey(item.name, item.credits);
      if (!oldMap.has(k)) added.push(item);
      else {
        const o = oldMap.get(k);
        if (o.category !== item.category || o.group !== item.group || o.status !== item.status) changed.push({ before: o, after: item });
        else unchanged.push(item);
      }
    }
    for (const item of oldCourses) {
      if (!newMap.has(courseKey(item.name, item.credits))) removed.push(item);
    }

    const affected = removed.concat(changed.map((change) => change.before));
    const affectedNames = new Set(affected.map((c) => normalizeName(c.name)));
    const affectedNumbers = new Set(affected.filter((c) => c.courseNumber).map((c) => c.courseNumber));
    const affectedTargets = [];
    for (const plan of pv.profile.plans) {
      for (const t of plan.targets) {
        const byNumber = !!(t.courseNumber && affectedNumbers.has(t.courseNumber));
        const byName = !!(t.courseName && affectedNames.has(normalizeName(t.courseName)));
        if (byNumber || byName) {
          affectedTargets.push({
            term: plan.term,
            batchCode: plan.batchCode,
            teachingClassId: t.teachingClassId,
            testTeachingClassId: t.testTeachingClassId,
            courseNumber: t.courseNumber,
            courseName: t.courseName || '',
            reason: '对应课程已移除或变更，需本人重新核对'
          });
        }
      }
    }

    return {
      ok: true,
      errors: [],
      sourceKind: parsed.sourceKind,
      profileId: pv.profile.profileId,
      displayName: pv.profile.displayName,
      maskedAccountId: maskAccountId(pv.profile.accountId),
      courses: newCourses,
      added,
      unchanged,
      changed,
      removed,
      affectedTargets,
      baseFingerprint: profileFingerprint(pv.profile)
    };
  }

  function applyCourseListImport(profile, preview, opts) {
    if (!preview || !preview.ok) throw new Error('导入预览无效，不能应用');
    if (!opts || opts.confirmed !== true) {
      throw new Error('导入课程清单必须经本人确认差异预览与当前档案，禁止静默覆盖');
    }
    if (preview.profileId !== profile.profileId || preview.baseFingerprint !== profileFingerprint(profile)) {
      throw new Error('当前档案已变化，请重新预览差异后再确认导入');
    }
    const next = JSON.parse(serializeProfile(profile));
    next.courses = preview.courses.map((c) => JSON.parse(JSON.stringify(c)));
    for (const plan of next.plans) {
      for (const t of plan.targets) {
        const hit = preview.affectedTargets.some((a) =>
          a.term === plan.term && a.batchCode === plan.batchCode &&
          a.teachingClassId === t.teachingClassId && a.testTeachingClassId === t.testTeachingClassId);
        if (hit) {
          t.needsReview = true;
          t.confirmed = false;
          t.reviewReason = '导入清单后受影响，需重新核对选班';
        }
      }
    }
    return next;
  }

  function upsertPlanTarget(profile, opts) {
    if (!isPlainObject(opts) || typeof opts.term !== 'string' || !opts.term.trim() ||
        typeof opts.batchCode !== 'string' || !opts.batchCode.trim()) {
      throw new Error('加入计划必须指定非空的学期 term 与批次 batchCode');
    }
    const tv = validateTarget(opts.target || {}, '计划目标');
    if (tv.errors.length) throw new Error(tv.errors.join('；'));
    const target = tv.target;
    if (target.confirmed === undefined) target.confirmed = true;
    const next = JSON.parse(serializeProfile(profile));
    let plan = next.plans.find((p) => p.term === opts.term.trim() && p.batchCode === opts.batchCode.trim());
    if (!plan) {
      plan = { term: opts.term.trim(), batchCode: opts.batchCode.trim(), targets: [] };
      next.plans.push(plan);
    }
    const replaced = [];
    const keep = [];
    for (const existing of plan.targets) {
      const samePair = existing.teachingClassId === target.teachingClassId &&
        existing.testTeachingClassId === target.testTeachingClassId;
      const sameCourseOtherClass = opts.replaceCourse !== false && target.courseNumber &&
        existing.courseNumber && existing.courseNumber === target.courseNumber && !samePair;
      if (samePair || sameCourseOtherClass) {
        replaced.push(existing);
      } else keep.push(existing);
    }
    keep.push(target);
    plan.targets = keep;
    return { profile: next, added: replaced.length === 0, replaced };
  }

  function removePlanTarget(profile, opts) {
    const next = JSON.parse(serializeProfile(profile));
    next.plans = next.plans.map((p) => {
      if (p.term !== opts.term || p.batchCode !== opts.batchCode) return p;
      return {
        term: p.term,
        batchCode: p.batchCode,
        targets: p.targets.filter((t) => !(t.teachingClassId === opts.teachingClassId &&
          t.testTeachingClassId === (opts.testTeachingClassId || '')))
      };
    }).filter((p) => p.targets.length > 0);
    return next;
  }

  function markTargetsReviewed(profile, selector) {
    const next = JSON.parse(serializeProfile(profile));
    for (const plan of next.plans) {
      if (plan.term !== selector.term || plan.batchCode !== selector.batchCode) continue;
      for (const t of plan.targets) {
        if (selector.teachingClassId && (t.teachingClassId !== selector.teachingClassId ||
            t.testTeachingClassId !== (selector.testTeachingClassId || ''))) continue;
        delete t.needsReview;
        delete t.reviewReason;
        t.confirmed = true;
      }
    }
    return next;
  }

  function upsertPendingVerification(profile, entry) {
    const next = JSON.parse(serializeProfile(profile));
    const clean = cleanPendingEntry(Object.assign({ updatedAt: new Date().toISOString() }, entry));
    if (!clean) return next;
    const list = Array.isArray(next.pendingVerifications) ? next.pendingVerifications.slice() : [];
    const idx = list.findIndex((p) => p.term === clean.term && p.batchCode === clean.batchCode &&
      p.teachingClassId === clean.teachingClassId && p.testTeachingClassId === clean.testTeachingClassId);
    if (idx >= 0) list[idx] = clean;
    else list.push(clean);
    next.pendingVerifications = list;
    return next;
  }

  function clearPendingVerification(profile, key) {
    const next = JSON.parse(serializeProfile(profile));
    const list = (next.pendingVerifications || []).filter((p) => !(p.term === key.term &&
      p.batchCode === key.batchCode && p.teachingClassId === key.teachingClassId &&
      p.testTeachingClassId === (key.testTeachingClassId || '')));
    if (list.length) next.pendingVerifications = list;
    else delete next.pendingVerifications;
    return next;
  }

  return {
    SCHEMA_VERSION,
    CANDIDATE_STATUS,
    UUID_RE,
    isPlainObject,
    normalizeName,
    courseKey,
    createUuid,
    maskAccountId,
    validateProfile,
    createBlankProfile,
    serializeProfile,
    profileFingerprint,
    parseCourseListPayload,
    previewCourseListImport,
    applyCourseListImport,
    upsertPlanTarget,
    removePlanTarget,
    markTargetsReviewed,
    upsertPendingVerification,
    clearPendingVerification
  };
});
