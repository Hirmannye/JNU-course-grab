'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { storedTaskMode, fallbackPlanError, sameTerm, normalizeTerm } = require('../public/lib/course-rules');
const { isPlainObject, ID_RE, TYPE_RE, UUID_RE, normalizeTimeString, validateCatalog, catalogFileName } = require('./catalog-schema');

function requireValue(ok, message, statusCode = 400) {
  if (!ok) throw Object.assign(new Error(message), { statusCode });
}

function readText(value, field, optional = false) {
  if (optional && value == null) return '';
  requireValue(typeof value === 'string' && (optional || value.trim()), field + ' 必须是字符串且必填项不能为空');
  return value.trim();
}

function instant(value) {
  const text = readText(value, '时间');
  const match = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.exec(text);
  requireValue(match && Number.isFinite(Date.parse(text)) && new Date(match[1]).toISOString().startsWith(match[1]), '请提供有效的带时区 ISO 时间');
  return text;
}

function optionalTextField(source, label, key) {
  if (source[key] === undefined || source[key] === null) return '';
  return readText(source[key], label + key, true);
}

function optionalTimeField(source, label, key) {
  const value = optionalTextField(source, label, key);
  if (!value) return '';
  requireValue(Boolean(normalizeTimeString(value)), label + key + ' 必须是带时区 ISO 或北京时间字符串');
  return value;
}

function inferPresetTerm(raw, declaredTerm) {
  if (declaredTerm && declaredTerm !== '未识别学期') return declaredTerm;
  const list = Array.isArray(raw && raw.targets) ? raw.targets : [];
  // 用共享 normalizeTerm 规范化后放进 Set：同义写法（2026-2027-2 与「2026-2027学年 第2学期」）算同一学期，
  // 出现第二个不同学期立刻拒绝，避免对长清单做两两比较。
  const normalized = new Set();
  for (const item of list) {
    const value = readText(item && item.term, '目标学期', true);
    if (!value || value === '未识别学期') continue;
    const code = normalizeTerm(value);
    if (!code) continue;
    normalized.add(code);
    requireValue(normalized.size === 1, '目标学期不一致，请先统一学期后再保存预设');
  }
  if (!normalized.size) return declaredTerm;
  return [...normalized][0];
}
function normalizePreset(raw) {
  requireValue(isPlainObject(raw) && [1, 2].includes(raw.schemaVersion) && raw.kind === 'selection-preset', '需要 selection-preset v1 或 v2');
  const name = readText(raw.name, '预设名称');
  // 学期以任务为准：预设没写学期时，从目标推断；目标跨学期则直接拒绝，避免把半年混进一个预设。
  const declaredTerm = readText(raw.term, '学期', true);
  const term = inferPresetTerm(raw, declaredTerm);
  requireValue(term, '请先确认预设学期（可由任务自动带出）');
  const batchCode = readText(raw.batchCode, '批次');
  const startAt = raw.startAt == null ? null : instant(raw.startAt);
  const presetCampus = optionalTextField(raw, '预设', 'campus');
  const presetIsMajor = optionalTextField(raw, '预设', 'isMajor');
  const presetBeginTime = optionalTimeField(raw, '预设', 'beginTime');
  const presetEndTime = optionalTimeField(raw, '预设', 'endTime');
  const presetServerTime = optionalTimeField(raw, '预设', 'serverTime');
  requireValue(Array.isArray(raw.targets) && raw.targets.length > 0, '请至少选择一个教学班');
  const seen = new Set();
  const targets = raw.targets.map((item, index) => {
    const label = '目标 ' + (index + 1) + ' ';
    const mode = isPlainObject(item) && storedTaskMode(item.mode);
    requireValue(mode, label + '模式无效');
    const targetTerm = readText(item.term, label + '学期', true);
    requireValue(!targetTerm || targetTerm === '未识别学期' || targetTerm === term || sameTerm(targetTerm, term), label + '学期与预设不一致');
    const courseNumber = readText(item.courseNumber, label + '课程号');
    const teachingClassId = readText(item.teachingClassId, label + '教学班号');
    const testTeachingClassId = readText(item.testTeachingClassId, label + '实验班号', true);
    requireValue(ID_RE.test(courseNumber) && ID_RE.test(teachingClassId) && (!testTeachingClassId || ID_RE.test(testTeachingClassId)), label + '编号格式无效');
    for (const flag of ['hasTest', 'dryRun']) {
      requireValue(item[flag] === undefined || typeof item[flag] === 'boolean', label + flag + ' 必须为布尔值');
    }
    requireValue(!item.hasTest || testTeachingClassId, label + '需要指定实验班');
    const key = [courseNumber, teachingClassId, testTeachingClassId].join('|');
    requireValue(!seen.has(key), label + '重复');
    seen.add(key);
    const teachingClassType = readText(item.teachingClassType, label + '课程类别');
    const queryType = readText(item.queryType, 'queryType', true) || teachingClassType;
    const submitType = readText(item.submitType, 'submitType', true) || (queryType === 'FLQXKC' ? 'QXKC' : queryType);
    requireValue([teachingClassType, queryType, submitType].every(type => TYPE_RE.test(type)), label + '类别无效');
    const credits = item.credits ?? item.credit;
    requireValue(Number.isFinite(credits) && credits > 0, label + '学分必须为正数');
    const order = item.order ?? index + 1;
    requireValue(Number.isSafeInteger(order) && order > 0, label + '顺序无效');
    const campus = optionalTextField(item, label, 'campus');
    const isMajor = optionalTextField(item, label, 'isMajor');
    const beginTime = optionalTimeField(item, label, 'beginTime');
    const endTime = optionalTimeField(item, label, 'endTime');
    const serverTime = optionalTimeField(item, label, 'serverTime');
    const flags = {};
    if (item.fallbackForOrder !== undefined) flags.fallbackForOrder = item.fallbackForOrder;
    for (const flag of ['canSelect', 'isConflict', 'catalogComplete', 'catalogConfirmed', 'alreadySelected']) {
      if (item[flag] !== undefined) {
        const nullable = flag === 'canSelect' && item[flag] === null;
        requireValue(nullable || typeof item[flag] === 'boolean', label + flag + ' 必须为布尔值');
        flags[flag] = item[flag];
      }
    }
    return {
      order, mode, courseNumber, teachingClassId, testTeachingClassId, credits,
      hasTest: Boolean(testTeachingClassId),
      ...(item.dryRun === true ? { dryRun: true } : {}),
      courseName: readText(item.courseName, label + '课程名'),
      batchCode: readText(item.batchCode, 'batchCode', true) || batchCode,
      teachingClassType, queryType, submitType,
      typeCode: readText(item.typeCode, 'typeCode', true),
      // 历史导出与任务形态数据用 teacher / place / classTime，与 public/app.js 的 taskToPresetTarget 保持一致，避免时间与教师被静默丢弃。
      teacherName: readText(item.teacherName ?? item.teacher, 'teacherName', true),
      teachingPlace: readText(item.teachingPlace ?? item.place ?? item.classTime, 'teachingPlace', true),
      campus, isMajor, beginTime, endTime, serverTime,
      ...flags,
    };
  });
  targets.sort((a, b) => a.order - b.order);
  const groupError = fallbackPlanError(targets);
  requireValue(!groupError, groupError);
  const grouped = targets.some(t => t.fallbackForOrder);
  requireValue(raw.schemaVersion !== 2 || grouped, '备选预设缺少首选关联');
  if (grouped) requireValue(term !== '未识别学期', '请先确认备选学期');
  targets.forEach((target, i) => { target.order = i + 1; });
  const preset = {
    schemaVersion: grouped ? 2 : 1, kind: 'selection-preset', name, term, batchCode, startAt,
    campus: presetCampus, isMajor: presetIsMajor, beginTime: presetBeginTime, endTime: presetEndTime, serverTime: presetServerTime,
    targets,
  };
  if (raw.presetId) {
    requireValue(typeof raw.presetId === 'string' && UUID_RE.test(raw.presetId), '预设 ID 无效');
    preset.presetId = raw.presetId;
  }
  return preset;
}

function catalogSummary(catalog, fileName) {
  const { rows, ...summary } = catalog;
  return { ...summary, fileName, rowCount: rows.length };
}

function createLibrary(store) {
  let owner;
  let catalogs = [];
  let presets = [];
  function folder(group) {
    requireValue(store.activeProfileId && UUID_RE.test(store.activeProfileId), '请先选择个人档案', 409);
    return path.join(store.profilesDir, store.activeProfileId, group);
  }

  function refresh() {
    catalogs = [];
    presets = [];
    if (store.activeProfileId) {
      for (const group of ['catalogs', 'presets']) {
        const dir = folder(group);
        if (!fs.existsSync(dir)) continue;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
          try {
            const raw = JSON.parse(fs.readFileSync(path.join(dir, entry.name), 'utf8'));
            if (group === 'catalogs') {
              const { catalog } = validateCatalog(raw);
              if (catalog?.catalogId) catalogs.push(catalogSummary(catalog, entry.name));
            } else {
              const preset = normalizePreset(raw);
              if (entry.name !== preset.presetId + '.json') continue;
              presets.push({ ...preset, createdAt: instant(raw.createdAt), updatedAt: instant(raw.updatedAt) });
            }
          } catch (error) {
            if (!(error instanceof SyntaxError) && error.statusCode !== 400) throw error;
            console.warn('已跳过无法解析的本地目录或预设文件');
          }
        }
      }
      catalogs.sort((a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt));
      presets.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    }
    owner = store.activeProfileId;
  }

  function state() {
    if (owner !== store.activeProfileId) refresh();
    const catalogPresetId = presets.find(item => item.presetId === store.state.catalogPresetId)?.presetId || '';
    return { catalogs, presets, catalogPresetId };
  }

  function register(app, changed) {
    app.use(['/api/catalogs', '/api/presets', '/api/appointment'], (req, res, next) => {
      folder('catalogs');
      if (req.method !== 'GET') requireValue(req.body?.profileId === store.activeProfileId, '档案已切换，请重新核对', 409);
      state();
      next();
    });
    app.get('/api/catalogs', (req, res) => res.json({ items: catalogs }));
    app.get('/api/presets', (req, res) => res.json({ items: presets }));
    app.put('/api/presets/selection/current', (req, res) => {
      const { presetId } = req.body;
      if (presetId !== '') findPreset(presetId);
      const previous = store.state.catalogPresetId;
      store.state.catalogPresetId = presetId;
      try { store.save(); }
      catch (error) {
        store.state.catalogPresetId = previous;
        throw error;
      }
      res.json({ catalogPresetId: presetId });
    });

    function locateCatalog(id) {
      const entry = catalogs.find(item => item.catalogId === id);
      requireValue(entry, '目录不存在', 404);
      return entry.fileName;
    }
    app.get(['/api/catalogs/:id', '/api/catalogs/:id/export'], (req, res) => {
      const fileName = locateCatalog(req.params.id);
      const raw = JSON.parse(fs.readFileSync(path.join(folder('catalogs'), fileName), 'utf8'));
      const { catalog } = validateCatalog(raw);
      requireValue(catalog && catalog.catalogId === req.params.id, '目录已变化，请重新确认', 409);
      res.json({ fileName, catalog });
    });
    app.post(['/api/catalogs', '/api/catalogs/import', '/api/catalogs/import/preview'], (req, res) => {
      const result = validateCatalog(req.body.payload ?? req.body.catalog ?? req.body);
      if (!result.ok) return res.status(400).json({ error: result.errors.join('；'), errors: result.errors });
      const { catalog } = result;
      if (req.path.endsWith('/preview')) return res.json({ ok: true, summary: catalogSummary(catalog), payload: catalog });
      if (req.path.endsWith('/import')) requireValue(req.body.confirm === true, '请确认导入目录');
      const dir = folder('catalogs');
      const fileName = catalogFileName(catalog.fetchedAt, name => fs.existsSync(path.join(dir, name)));
      catalog.catalogId = randomUUID();
      store._writeAtomic(path.join(dir, fileName), JSON.stringify(catalog));
      catalogs.unshift(catalogSummary(catalog, fileName));
      changed();
      res.json({ catalogId: catalog.catalogId, fileName, items: catalogs });
    });

    function removeCatalogs(ids, res) {
      const dir = folder('catalogs');
      const byId = new Map(catalogs.map(item => [item.catalogId, item.fileName]));
      // 同名文件可能已被新快照复用，全部核对通过后才开始删除。
      const names = ids.map(id => {
        const name = byId.get(id);
        requireValue(name, '目录不存在', 404);
        requireValue(path.basename(name) === name, '目录文件已变化，请重新确认', 409);
        let catalog;
        try {
          catalog = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
        } catch (_) { catalog = null; }
        requireValue(catalog?.catalogId === id, '目录已变化，请重新确认', 409);
        return name;
      });
      const removed = new Set();
      for (const name of names) {
        try {
          fs.unlinkSync(path.join(dir, name));
          removed.add(name);
        } catch (_) { /* 循环结束后按实际删除数量报告失败。 */ }
      }
      const failed = names.length - removed.size;
      if (failed) refresh();
      else catalogs = catalogs.filter(item => !removed.has(item.fileName));
      changed();
      requireValue(!failed, `已删除 ${removed.size} 份，失败 ${failed} 份，请核对列表后重试`, 500);
      res.json({ items: catalogs });
    }

    app.delete('/api/catalogs/:id', (req, res) => removeCatalogs([req.params.id], res));
    app.post('/api/catalogs/batch-delete', (req, res) => {
      const { catalogIds, confirm } = req.body;
      requireValue(Array.isArray(catalogIds), 'catalogIds 必须是数组');
      const ids = catalogIds.map(id => readText(id, '目录 ID'));
      requireValue(ids.length > 0, '请选择要删除的目录');
      requireValue(new Set(ids).size === ids.length, '目录 ID 不能重复');
      requireValue(confirm === true, '请确认删除目录');
      removeCatalogs(ids, res);
    });

    function findPreset(id) {
      const preset = presets.find(item => item.presetId === id);
      requireValue(preset, '预设不存在', 404);
      return preset;
    }
    app.get(['/api/presets/:id', '/api/presets/:id/export'], (req, res) => {
      const preset = findPreset(req.params.id);
      res.json({ fileName: preset.presetId + '.json', preset });
    });
    function savePreset(req, res) {
      const preset = normalizePreset(req.body.payload ?? req.body.preset);
      const { name, term, batchCode, targets } = preset;
      if (req.path.endsWith('/preview')) {
        return res.json({ ok: true, preset, summary: { name, term, batchCode, targetCount: targets.length } });
      }
      if (req.path.endsWith('/import')) requireValue(req.body.confirm === true, '请确认导入预设');
      const previous = req.method === 'PUT' ? findPreset(req.params.id) : null;
      if (previous && req.body.expectedUpdatedAt !== undefined) {
        requireValue(previous.updatedAt === req.body.expectedUpdatedAt, '预设已更新，请重新打开后核对', 409);
      }
      if (previous && preset.presetId) requireValue(preset.presetId === previous.presetId, '预设 ID 不匹配', 409);
      preset.presetId = previous?.presetId || randomUUID();
      preset.updatedAt = new Date(Math.max(Date.now(), previous ? Date.parse(previous.updatedAt) + 1 : 0)).toISOString();
      preset.createdAt = previous?.createdAt || preset.updatedAt;
      store._writeAtomic(path.join(folder('presets'), preset.presetId + '.json'), JSON.stringify(preset));
      presets = [preset, ...presets.filter(item => item.presetId !== preset.presetId)];
      changed();
      res.json({ preset, presetId: preset.presetId, items: presets });
    }
    app.post(['/api/presets', '/api/presets/import', '/api/presets/import/preview'], savePreset);
    app.put('/api/presets/:id', savePreset);
    app.delete('/api/presets/:id', (req, res) => {
      const preset = findPreset(req.params.id);
      fs.unlinkSync(path.join(folder('presets'), preset.presetId + '.json'));
      presets = presets.filter(item => item !== preset);
      changed();
      res.json({ items: presets });
    });
  }

  function saveCatalog(rawCatalog) {
    const result = validateCatalog(rawCatalog);
    if (!result.ok) {
      const error = new Error(result.errors.join('；'));
      error.statusCode = 400;
      error.errors = result.errors;
      throw error;
    }
    const catalog = result.catalog;
    state();
    const dir = folder('catalogs');
    const fileName = catalogFileName(catalog.fetchedAt, name => fs.existsSync(path.join(dir, name)));
    catalog.catalogId = randomUUID();
    store._writeAtomic(path.join(dir, fileName), JSON.stringify(catalog));
    catalogs.unshift(catalogSummary(catalog, fileName));
    return { catalogId: catalog.catalogId, fileName, catalog, items: catalogs };
  }

  return { register, state, saveCatalog };
}

module.exports = { createLibrary, instant, requireValue, normalizePreset };
