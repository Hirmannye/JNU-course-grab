'use strict';

// 学校「全部成绩查询」xlsx 导入：固定格式、含假 dimension/坏样式引用、共享与内联字符串混用。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.from(file.data, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, eocd]);
}

// 第一行标题、假 dimension（只写 A1）、样式索引指向不存在的样式、共享字符串与内联字符串混用。
function schoolXlsx() {
  const shared = '<?xml version="1.0"?><sst count="3"><si><t>学年学期</t></si><si><t>课程名</t></si><si><t>学分</t></si></sst>';
  const sheet = '<?xml version="1.0"?><worksheet><dimension ref="A1"/><sheetData>' +
    '<row r="1"><c r="A1" t="s" s="99"><v>0</v></c></row>' +
    '<row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="s"><v>1</v></c><c r="C2" t="s"><v>2</v></c>' +
    '<c r="D2" t="inlineStr"><is><t>课程群</t></is></c><c r="E2" t="inlineStr"><is><t>绩点</t></is></c>' +
    '<c r="F2" t="inlineStr"><is><t>重修重考</t></is></c><c r="G2" t="inlineStr"><is><t>是否及格</t></is></c></row>' +
    '<row r="3"><c r="A3" t="inlineStr"><is><t>2025-2026-1</t></is></c><c r="B3" t="inlineStr"><is><t>财务机器人应用</t></is></c>' +
    '<c r="C3"><v>2</v></c><c r="D3" t="inlineStr"><is><t>专业选修课</t></is></c><c r="E3"><v>3.7</v></c>' +
    '<c r="F3" t="inlineStr"><is><t>正常</t></is></c><c r="G3" t="inlineStr"><is><t>是</t></is></c></row>' +
    '<row r="4"><c r="A4" t="inlineStr"><is><t>2025-2026-1</t></is></c><c r="B4" t="inlineStr"><is><t>统计学</t></is></c>' +
    '<c r="C4"><v>3</v></c><c r="D4" t="inlineStr"><is><t>基础必修课</t></is></c><c r="E4"><v>0</v></c>' +
    '<c r="F4" t="inlineStr"><is><t>补考</t></is></c><c r="G4" t="inlineStr"><is><t>否</t></is></c></row>' +
    // 「待修」是计划课，没有成绩也没有绩点，导入时应被跳过。
    '<row r="5"><c r="A5" t="inlineStr"><is><t>2026-2027-1</t></is></c><c r="B5" t="inlineStr"><is><t>待修课程</t></is></c>' +
    '<c r="C5"><v>2</v></c><c r="D5" t="inlineStr"><is><t>专业选修课</t></is></c>' +
    '<c r="F5" t="inlineStr"><is><t>待修</t></is></c></row>' +
    '</sheetData></worksheet>';
  const workbook = '<?xml version="1.0"?><workbook><sheets><sheet name="全部成绩查询" sheetId="1" r:id="rId1"/></sheets></workbook>';
  return makeZip([
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/sharedStrings.xml', data: shared },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ]);
}

async function boot(t) {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'jnu-grade-import-'));
  process.env.JNU_RUNTIME_DIR = runtime;
  for (const rel of ['../src/server', '../src/store', '../src/profile']) {
    try { delete require.cache[require.resolve(rel)]; } catch (_) {}
  }
  const { startServer } = require('../src/server');
  const service = await startServer(0);
  t.after(() => service.shutdown().catch(() => {}));
  const base = 'http://127.0.0.1:' + service.port;
  const post = (route, body) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json() }));
  const created = await post('/api/profiles', { displayName: '导入虚构人', accountId: '007731' });
  const profileId = created.body.activeProfileId;
  const saved = path.join(runtime, 'profiles', profileId, 'grades.json');
  return { profileId, saved, post, service, accountId: '007731' };
}

test('学校成绩表导入：预览不落盘，确认后整文件替换并可按档案读取', async t => {
  const { profileId, saved, post, accountId } = await boot(t);
  const xlsxBase64 = schoolXlsx().toString('base64');
  const preview = await post('/api/grade-history/import', { profileId, xlsxBase64, confirm: false });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.attempts.length, 2);
  assert.equal(preview.body.savedAt, undefined, '预览不写存档');
  assert.equal(fs.existsSync(saved), false);
  const first = preview.body.attempts[0];
  assert.equal(first.courseName, '财务机器人应用');
  assert.equal(first.credits, 2);
  assert.equal(first.group, '专业选修课');
  assert.equal(first.gpa, '3.7');
  assert.equal(first.passed, true);
  assert.equal(preview.body.attempts[1].retake, '补考');
  assert.equal(preview.body.attempts[1].passed, false);

  const noAccount = await post('/api/grade-history/import', { profileId, xlsxBase64, confirm: true });
  assert.equal(noAccount.status, 409, '确认导入必须带当前档案学号');
  assert.equal(fs.existsSync(saved), false);
  const applied = await post('/api/grade-history/import', { profileId, accountId, xlsxBase64, confirm: true });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.ok(applied.body.savedAt);
  const disk = JSON.parse(fs.readFileSync(saved, 'utf8'));
  assert.equal(disk.profileId, profileId);
  assert.equal(disk.attempts.length, 2);
  const local = await post('/api/grade-history', { profileId, preferSaved: true });
  assert.equal(local.body.source, 'local');
  assert.equal(local.body.attempts.length, 2);
});

test('导入大小与坏文件：超限 413、坏文件 400 且不覆盖已有存档', async t => {
  const { profileId, saved, post, accountId } = await boot(t);
  const ok = await post('/api/grade-history/import', { profileId, accountId, xlsxBase64: schoolXlsx().toString('base64'), confirm: true });
  assert.equal(ok.status, 200);
  const before = fs.readFileSync(saved, 'utf8');
  const huge = await post('/api/grade-history/import', { profileId, xlsxBase64: 'A'.repeat(29 * 1024 * 1024), confirm: false });
  assert.equal(huge.status, 413);
  const broken = await post('/api/grade-history/import', { profileId, accountId, xlsxBase64: Buffer.from('not a zip').toString('base64'), confirm: true });
  assert.equal(broken.status, 400);
  assert.match(broken.body.error, /xlsx|成绩表/);
  assert.equal(fs.readFileSync(saved, 'utf8'), before, '失败不覆盖上次导入');
  const empty = await post('/api/grade-history/import', { profileId, xlsxBase64: '', confirm: false });
  assert.equal(empty.status, 400);
});
test('导入路由的 body 上限独立于全局 512kb：1MB 能到处理器，29MB 被 413 拒绝', async t => {
  const { profileId, post } = await boot(t);
  const oneMb = Buffer.alloc(1024 * 1024, 0x41).toString('base64');
  const big = await post('/api/grade-history/import', { profileId, xlsxBase64: oneMb, confirm: false });
  assert.equal(big.status, 400, '超过 512kb 但未超 28mb，应进入处理器后按文件格式拒绝：' + JSON.stringify(big.body));
  const tooBig = Buffer.alloc(29 * 1024 * 1024, 0x41).toString('base64');
  const rejected = await post('/api/grade-history/import', { profileId, xlsxBase64: tooBig, confirm: false });
  assert.equal(rejected.status, 413);
});
