'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isPlainObject, ID_RE, TYPE_RE, UUID_RE, validateCatalog, catalogFileName } = require('./catalog-schema');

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

function normalizePreset(raw) {
  requireValue(isPlainObject(raw) && raw.schemaVersion === 1 && raw.kind === 'selection-preset', '需要 selection-preset v1');
  const name = readText(raw.name, '预设名称');
  const term = readText(raw.term, '学期');
  const batchCode = readText(raw.batchCode, '批次');
  const startAt = raw.startAt == null ? null : instant(raw.startAt);
  requireValue(Array.isArray(raw.targets) && raw.targets.length > 0, '请至少选择一个教学班');
  const seen = new Set();
  const targets = raw.targets.map((item, index) => {
    const label = '目标 ' + (index + 1) + ' ';
    requireValue(isPlainObject(item) && ['watch', 'rush'].includes(item.mode), label + '模式无效');
    const targetTerm = readText(item.term, label + '学期', true);
    requireValue(!targetTerm || targetTerm === '未识别学期' || targetTerm === term, label + '学期与预设不一致');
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
    return {
      order, mode: item.mode, courseNumber, teachingClassId, testTeachingClassId, credits,
      hasTest: Boolean(testTeachingClassId),
      ...(item.dryRun === true ? { dryRun: true } : {}),
      courseName: readText(item.courseName, label + '课程名'),
      batchCode: readText(item.batchCode, 'batchCode', true) || batchCode,
      teachingClassType, queryType, submitType,
      typeCode: readText(item.typeCode, 'typeCode', true),
      teacherName: readText(item.teacherName, 'teacherName', true),
      teachingPlace: readText(item.teachingPlace, 'teachingPlace', true),
    };
  });
  targets.sort((a, b) => a.order - b.order);
  targets.forEach((target, i) => { target.order = i + 1; });
  const preset = { schemaVersion: 1, kind: 'selection-preset', name, term, batchCode, startAt, targets };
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
    return { catalogs, presets };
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
    app.delete('/api/catalogs/:id', (req, res) => {
      const name = locateCatalog(req.params.id);
      fs.unlinkSync(path.join(folder('catalogs'), name));
      catalogs = catalogs.filter(item => item.fileName !== name);
      changed();
      res.json({ items: catalogs });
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
      if (previous && preset.presetId) requireValue(preset.presetId === previous.presetId, '预设 ID 不匹配', 409);
      preset.presetId = previous?.presetId || randomUUID();
      preset.updatedAt = new Date().toISOString();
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

module.exports = { createLibrary, instant, requireValue };
