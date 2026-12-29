const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store, normalizeSettings } = require('../src/store');

test('抢课动作间隔缺省为 300 ms，旧档案保留显式零和自定义值', () => {
  assert.equal(normalizeSettings({}).grabActionGapMs, 300);
  assert.equal(normalizeSettings({ grabActionGapMs: 'invalid' }).grabActionGapMs, 300);
  assert.equal(normalizeSettings({ grabActionGapMs: 0 }).grabActionGapMs, 0);
  assert.equal(normalizeSettings({ grabActionGapMs: 600 }).grabActionGapMs, 600);
});

test('falls back to copy when Windows reports EXDEV during state replacement', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-store-test-'));
  const filePath = path.join(directory, 'state.json');
  const store = new Store(filePath);
  store.state.courses.push({ id: 'saved-course', courseNumber: '08060169' });
  const originalRename = fs.renameSync;
  fs.renameSync = () => {
    const error = new Error('cross-device link not permitted');
    error.code = 'EXDEV';
    throw error;
  };
  try {
    store.save();
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'snip-tasks.json'), 'utf8'))[0].id, 'saved-course');
  assert.equal(JSON.parse(fs.readFileSync(filePath, 'utf8')).courses, undefined);
  assert.equal(fs.readdirSync(directory).some(name => name.endsWith('.tmp')), false);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('falls back to copy when Windows temporarily denies state replacement', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-store-locked-'));
  const filePath = path.join(directory, 'state.json');
  const store = new Store(filePath);
  store.state.courses.push({ id: 'locked-course', courseNumber: '08060230' });
  const originalRename = fs.renameSync;
  fs.renameSync = () => {
    const error = new Error('operation not permitted');
    error.code = 'EPERM';
    throw error;
  };
  try {
    store.save();
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'snip-tasks.json'), 'utf8'))[0].id, 'locked-course');
  assert.equal(fs.readdirSync(directory).some(name => name.endsWith('.tmp')), false);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('uses safe defaults when the state file is malformed', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-store-corrupt-'));
  const filePath = path.join(directory, 'state.json');
  fs.writeFileSync(filePath, '{not-json', 'utf8');
  const originalWarn = console.warn;
  console.warn = () => {};
  let store;
  try {
    store = new Store(filePath);
  } finally {
    console.warn = originalWarn;
  }
  assert.deepEqual(store.state.courses, []);
  assert.equal(store.state.settings.snipMinSeconds, 20);
  assert.equal(store.state.settings.portal, 'standard');
  store.save();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'snip-tasks.json'), 'utf8')), []);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('rejects a corrupted mode task file instead of silently dropping tasks', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-store-mode-corrupt-'));
  const filePath = path.join(directory, 'state.json');
  for (const mode of ['snip', 'grab']) {
    const tasks = path.join(directory, mode + '-tasks.json');
    for (const contents of ['{not-json', '[null]', '[{}]']) {
      fs.writeFileSync(tasks, contents, 'utf8');
      assert.throws(() => new Store(filePath), { code: 'CORRUPT_MODE_TASKS', mode });
      assert.equal(fs.readFileSync(tasks, 'utf8'), contents);
    }
    fs.unlinkSync(tasks);
  }
  fs.rmSync(directory, { recursive: true, force: true });
});

test('retired portals reopen in undergraduate dry run with scheduling suspended', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-store-portal-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'state.json');
  for (const portal of ['graduate', 'freshman']) {
    fs.writeFileSync(filePath, JSON.stringify({
      settings: { portal, dryRun: false, snipMinSeconds: 25 },
      appointment: { status: 'scheduled', taskIds: ['task-1'] },
    }));
    const store = new Store(filePath);
    store.save();
    const { settings, appointment } = new Store(filePath).state;
    assert.equal(settings.portal, 'standard');
    assert.equal(settings.dryRun, true);
    assert.equal(settings.snipMinSeconds, 25);
    assert.equal(appointment.status, 'expired-pending-confirm');
    assert.deepEqual(appointment.taskIds, ['task-1']);
  }
});

test('旧分模式文件、间隔、历史和预约迁移后以新文件为准，包括空任务表', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-store-modes-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'state.json');
  fs.writeFileSync(file, JSON.stringify({
    settings: { watchMinSeconds: 22, watchMaxSeconds: 45, rushActionGapMs: 0, snipMaxSeconds: 50 },
    completed: [{ mode: 'watch' }], appointment: { mode: 'rush' },
  }));
  for (const mode of ['watch', 'rush']) {
    fs.writeFileSync(path.join(directory, mode + '-tasks.json'), JSON.stringify([{ id: mode, mode }]));
  }
  const store = new Store(file);
  assert.deepEqual(store.state.courses.map(item => item.mode), ['snip', 'grab']);
  store.state.courses.shift();
  store.save();
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.completed[0].mode, 'snip');
  assert.equal(saved.appointment.mode, 'grab');
  assert.equal(saved.settings.snipMinSeconds, 22);
  assert.equal(saved.settings.snipMaxSeconds, 50);
  assert.equal(saved.settings.grabActionGapMs, 0);
  assert.doesNotMatch(JSON.stringify(saved.settings), /watch|rush/);
  assert.deepEqual(new Store(file).state.courses.map(item => item.mode), ['grab']);
});

test('migrates legacy state.json tasks into separate snip-tasks.json and grab-tasks.json files', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-store-split-'));
  const filePath = path.join(directory, 'state.json');
  fs.writeFileSync(filePath, JSON.stringify({
    settings: { portal: 'standard', dryRun: false },
    courses: [
      { id: 'legacy-snip-1', courseNumber: 'W100', mode: 'watch', status: 'queued' },
      { id: 'legacy-grab-1', courseNumber: 'R100', mode: 'rush', startAt: new Date(Date.now() + 3600000).toISOString(), status: 'scheduled' },
      { id: 'legacy-snip-2', courseNumber: 'W200', mode: 'watch', status: 'queued' },
    ],
    completed: [{ id: 'done-split', courseNumber: 'D100' }],
  }), 'utf8');
  const store = new Store(filePath);
  try {
    assert.deepEqual(store.state.courses.map(c => c.id), ['legacy-snip-1', 'legacy-grab-1', 'legacy-snip-2'], '旧 state.json 仍可迁移读取且保持聚合顺序');
    store.save();
    const snipSaved = JSON.parse(fs.readFileSync(path.join(directory, 'snip-tasks.json'), 'utf8'));
    const grabSaved = JSON.parse(fs.readFileSync(path.join(directory, 'grab-tasks.json'), 'utf8'));
    const stateSaved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.deepEqual(snipSaved.map(c => c.id), ['legacy-snip-1', 'legacy-snip-2']);
    assert.deepEqual(grabSaved.map(c => c.id), ['legacy-grab-1']);
    assert.equal(stateSaved.courses, undefined, '任务写入按 mode 分流，不再重复写进 state.json');
    assert.equal(stateSaved.settings.dryRun, false);
    assert.equal(stateSaved.completed[0].id, 'done-split');
    const reopened = new Store(filePath);
    assert.deepEqual(reopened.state.courses.map(c => c.id), ['legacy-snip-1', 'legacy-snip-2', 'legacy-grab-1']);
    reopened.state.courses.find(c => c.id === 'legacy-grab-1').mode = 'snip';
    reopened.save();
    const movedSnip = JSON.parse(fs.readFileSync(path.join(directory, 'snip-tasks.json'), 'utf8'));
    const movedGrab = JSON.parse(fs.readFileSync(path.join(directory, 'grab-tasks.json'), 'utf8'));
    assert.deepEqual(movedSnip.map(c => c.id).sort(), ['legacy-grab-1', 'legacy-snip-1', 'legacy-snip-2']);
    assert.deepEqual(movedGrab, []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('rolls back already-written mode files when atomic split save fails midway', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-store-atomic-'));
  const filePath = path.join(directory, 'state.json');
  const store = new Store(filePath);
  store.state.courses = [
    { id: 'atomic-snip', courseNumber: 'AW100', mode: 'snip', status: 'queued' },
    { id: 'atomic-grab', courseNumber: 'AR100', mode: 'grab', status: 'queued', startAt: null },
  ];
  store.save();
  const snipBefore = fs.readFileSync(path.join(directory, 'snip-tasks.json'), 'utf8');
  const grabBefore = fs.readFileSync(path.join(directory, 'grab-tasks.json'), 'utf8');
  const stateBefore = fs.readFileSync(filePath, 'utf8');
  const originalWrite = store._writeAtomic.bind(store);
  store._writeAtomic = (target, text) => {
    if (String(target).endsWith('grab-tasks.json')) throw new Error('disk full');
    return originalWrite(target, text);
  };
  try {
    store.state.courses[0].status = 'full';
    assert.throws(() => store.save(), /disk full/);
  } finally {
    store._writeAtomic = originalWrite;
  }
  assert.equal(fs.readFileSync(path.join(directory, 'snip-tasks.json'), 'utf8'), snipBefore);
  assert.equal(fs.readFileSync(path.join(directory, 'grab-tasks.json'), 'utf8'), grabBefore);
  assert.equal(fs.readFileSync(filePath, 'utf8'), stateBefore);
  fs.rmSync(directory, { recursive: true, force: true });
});
