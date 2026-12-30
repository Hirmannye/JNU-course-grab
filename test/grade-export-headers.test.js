'use strict';

// 导出文件常见形态：前面有标题行/空行，表头不在第一行；成绩列可能缺失但「是否及格」在。
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseExportedBuffer } = require('../src/grade-history');
const zlib = require('node:zlib');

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

function xlsxOf(rows) {
  const strings = rows.flat().filter(value => typeof value === 'string');
  const shared = '<?xml version="1.0"?><sst count="' + strings.length + '">' +
    strings.map(item => '<si><t>' + item + '</t></si>').join('') + '</sst>';
  const cellRef = index => String.fromCharCode(65 + index);
  const rowXml = (values, rowNumber) => '<row r="' + rowNumber + '">' + values.map((value, index) => {
    const ref = cellRef(index) + rowNumber;
    if (typeof value === 'number') return '<c r="' + ref + '"><v>' + value + '</v></c>';
    return '<c r="' + ref + '" t="s"><v>' + strings.indexOf(value) + '</v></c>';
  }).join('') + '</row>';
  const sheet = '<?xml version="1.0"?><worksheet><sheetData>' +
    rows.map((values, index) => rowXml(values, index + 1)).join('') + '</sheetData></worksheet>';
  const workbook = '<?xml version="1.0"?><workbook><sheets><sheet name="全部成绩查询" sheetId="1" r:id="rId1"/></sheets></workbook>';
  return makeZip([
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/sharedStrings.xml', data: shared },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ]);
}

test('导出表前面有标题行时，向下找到真正的表头再解析', () => {
  const buffer = xlsxOf([
    ['全部成绩查询'],
    ['导出时间 2026-12-30'],
    ['学年学期', '课程名', '课程号', '课程性质', '学分', '总成绩'],
    ['2024-2025-2', '高等数学II', '07010009', '基础必修课', 3, '88'],
    ['2025-2026-1', '大学英语（高级）', 'E1', '通识教育必修课', 3, '优秀'],
  ]);
  const result = parseExportedBuffer(buffer);
  assert.equal(result.ok, true, JSON.stringify(result.error || ''));
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0].courseName, '高等数学II');
  assert.equal(result.attempts[1].score, '优秀');
});

test('只有「是否及格」没有成绩列时也能解析', () => {
  const buffer = xlsxOf([
    ['学年学期', '课程名', '学分', '是否及格'],
    ['2024-2025-1', '军事理论', 2, '是'],
    ['2024-2025-1', '体育I', 1, '否'],
  ]);
  const result = parseExportedBuffer(buffer);
  assert.equal(result.ok, true, JSON.stringify(result.error || ''));
  assert.equal(result.attempts[0].passed, true);
  assert.equal(result.attempts[1].passed, false);
});
test('扩展名是 xls 的 HTML 表格导出（标题行 + 绩点列）也能解析', () => {
  const html = '<html><head><meta charset="utf-8"></head><body>' +
    '<table border="1"><tr><td colspan="6">全部成绩查询</td></tr>' +
    '<tr><td>学年学期</td><td>课程名</td><td>课程号</td><td>学分</td><td>绩点</td><td>重修重考</td></tr>' +
    '<tr><td>2025-2026-1</td><td>财务机器人应用</td><td>11022184</td><td>2</td><td>3.7</td><td>正常</td></tr>' +
    '<tr><td>2025-2026-1</td><td>统计学</td><td>07160666</td><td>3</td><td>0</td><td>正常</td></tr>' +
    '</table></body></html>';
  const result = parseExportedBuffer(Buffer.from(html, 'utf8'));
  assert.equal(result.ok, true, JSON.stringify(result.error || ''));
  assert.equal(result.source, 'html');
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0].passed, true);
  assert.equal(result.attempts[0].gpa, '3.7');
  assert.equal(result.attempts[1].passed, false);
});

test('HTML 表格里的 &nbsp; 与实体不会污染课程名', () => {
  const html = '<table><tr><td>学年学期</td><td>课程名</td><td>学分</td><td>总成绩</td></tr>' +
    '<tr><td>2024-2025-2</td><td>&nbsp;高等数学&amp;II&nbsp;</td><td>3</td><td>88</td></tr></table>';
  const result = parseExportedBuffer(Buffer.from(html, 'utf8'));
  assert.equal(result.ok, true, JSON.stringify(result.error || ''));
  assert.equal(result.attempts[0].courseName, '高等数学&II');
});
