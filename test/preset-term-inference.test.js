'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePreset } = require('../src/plan-library');

function preset(term, terms) {
  return {
    schemaVersion: 1, kind: 'selection-preset', name: '学期推断预设', term, batchCode: 'B1',
    targets: terms.map((value, index) => ({
      mode: 'snip', courseName: '虚构课程' + (index + 1), courseNumber: 'KC' + (index + 1),
      teachingClassId: 'TC' + (index + 1), teachingClassType: 'TJKC', credits: 2, order: index + 1,
      ...(value ? { term: value } : {}),
    })),
  };
}

test('预设学期：没写学期时从目标推断，跨学期拒绝，写死了就照用', () => {
  assert.equal(normalizePreset(preset('', ['2026-2027-2', '2026-2027-2'])).term, '2026-2027-2', '两个目标同学期 → 采用该学期');
  assert.equal(normalizePreset(preset('', ['2026-2027-2'])).term, '2026-2027-2', '一个目标也能推断');
  assert.equal(normalizePreset(preset('', ['2026-2027-2', '2026-2027学年 第2学期'])).term, '2026-2027-2', '同义学期写法算同一学期');
  assert.throws(() => normalizePreset(preset('', ['2026-2027-2', '2026-2027-1'])), /目标学期不一致/, '跨学期直接拒绝');
  assert.equal(normalizePreset(preset('2026-2027-1', ['2026-2027-1'])).term, '2026-2027-1', '已写学期保持不变');
  assert.throws(() => normalizePreset(preset('2026-2027-1', ['2026-2027-2'])), /学期与预设不一致/, '目标与显式学期不符仍然拒绝');
  assert.throws(() => normalizePreset(preset('', [])), /请先确认预设学期/, '既没写学期、目标也没学期时仍然要求手选');
});

test('接口回归：空 term 保存后按任务推断，跨学期 400 且不落盘', async (tt) => {
  const os = require('node:os');
  const nodeFs = require('node:fs');
  const path = require('node:path');
  const dir = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'jnu-preset-term-'));
  process.env.JNU_RUNTIME_DIR = dir;
  for (const rel of ['../src/server', '../src/plan-library', '../src/store', '../src/profile']) {
    try { delete require.cache[require.resolve(rel)]; } catch (_) {}
  }
  const { startServer } = require('../src/server');
  const service = await startServer(0);
  tt.after(async () => { await service.shutdown(); });
  const base = 'http://127.0.0.1:' + service.port;
  const call = (method, url, body) => fetch(base + url, {
    method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async response => ({ status: response.status, body: await response.json().catch(() => null) }));
  const created = await call('POST', '/api/profiles', { name: '虚构档案', accountId: '202012345678' });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const profileId = created.body.activeProfileId || (created.body.profile && created.body.profile.profileId);
  assert.ok(profileId, '建档后应有当前档案');
  const target = (term, index) => ({
    mode: 'snip', courseName: '虚构课程' + index, courseNumber: 'KC' + index, teachingClassId: 'TC' + index,
    teachingClassType: 'TJKC', credits: 2, order: index, ...(term ? { term } : {}),
  });
  const emptyTerm = await call('POST', '/api/presets', {
    profileId,
    preset: { schemaVersion: 1, kind: 'selection-preset', name: '推断预设', term: '', batchCode: 'B1', targets: [target('2026-2027-2', 1)] },
  });
  assert.equal(emptyTerm.status, 200, JSON.stringify(emptyTerm.body));
  assert.equal(emptyTerm.body.preset.term, '2026-2027-2', '空 term 保存后按任务学期推断');
  const before = await call('GET', '/api/presets?profileId=' + encodeURIComponent(profileId));
  assert.equal(before.body.items.length, 1);
  const crossTerm = await call('POST', '/api/presets', {
    profileId,
    preset: {
      schemaVersion: 1, kind: 'selection-preset', name: '跨期预设', term: '', batchCode: 'B1',
      targets: [target('2026-2027-2', 1), target('2026-2027-1', 2)],
    },
  });
  assert.equal(crossTerm.status, 400, '跨学期必须拒绝');
  assert.match(crossTerm.body.error, /目标学期不一致/);
  const after = await call('GET', '/api/presets?profileId=' + encodeURIComponent(profileId));
  assert.equal(after.body.items.length, 1, '跨期预设不落盘');
});
