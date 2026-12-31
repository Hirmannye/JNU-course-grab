'use strict';

// 离线构造最小 xlsx（zip 存储方式，不压缩），验证 xlsx-lite 解析与导出成绩映射。
const test = require('node:test');
const assert = require('node:assert/strict');
const { readXlsx } = require('../src/xlsx-lite');
const { parseExportedBuffer } = require('../src/grade-history');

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
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(0, 12);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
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

function gradeXlsx(headers, rows) {
  const strings = [...headers, ...rows.flat().filter(value => typeof value === 'string')];
  const shared = '<?xml version="1.0"?><sst count="' + strings.length + '">' +
    strings.map(text => '<si><t>' + text + '</t></si>').join('') + '</sst>';
  const cellRef = index => String.fromCharCode(65 + index);
  const rowXml = (values, rowNumber) => '<row r="' + rowNumber + '">' + values.map((value, index) => {
    const ref = cellRef(index) + rowNumber;
    if (typeof value === 'number') return '<c r="' + ref + '"><v>' + value + '</v></c>';
    return '<c r="' + ref + '" t="s"><v>' + strings.indexOf(value) + '</v></c>';
  }).join('') + '</row>';
  const sheet = '<?xml version="1.0"?><worksheet><sheetData>' +
    rowXml(headers, 1) + rows.map((values, index) => rowXml(values, index + 2)).join('') +
    '</sheetData></worksheet>';
  const workbook = '<?xml version="1.0"?><workbook><sheets><sheet name="全部成绩查询" sheetId="1" r:id="rId1"/></sheets></workbook>';
  return makeZip([
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/sharedStrings.xml', data: shared },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ]);
}

test('xlsx-lite 能解析共享字符串与数字单元格', () => {
  const buffer = gradeXlsx(['学年学期', '课程名', '学分', '成绩'], [
    ['2024-2025-1', '高等数学', 3, 88],
    ['2025-2026-1', '线性代数', 2, 91],
  ]);
  const workbook = readXlsx(buffer);
  assert.equal(workbook.sheets.length, 1);
  assert.equal(workbook.sheets[0].name, '全部成绩查询');
  assert.deepEqual(workbook.sheets[0].rows[0], ['学年学期', '课程名', '学分', '成绩']);
  assert.deepEqual(workbook.sheets[0].rows[1], ['2024-2025-1', '高等数学', '3', '88']);
  assert.deepEqual(workbook.sheets[0].rows[2], ['2025-2026-1', '线性代数', '2', '91']);
});

test('导出成绩表按同一套表头映射成成绩行', () => {
  const buffer = gradeXlsx(['学年学期', '课程名', '课程号', '课程性质', '学分', '成绩'], [
    ['2024-2025-1', '高等数学', '07010009', '基础必修课', 3, '88'],
    ['2025-2026-1', '线性代数', '07010029', '基础必修课', 2.5, '优秀'],
  ]);
  const result = parseExportedBuffer(buffer);
  assert.equal(result.ok, true, JSON.stringify(result.error || ''));
  assert.equal(result.source, 'xlsx');
  assert.equal(result.termScope, 'all');
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0].courseName, '高等数学');
  assert.equal(result.attempts[0].credits, 3);
  assert.equal(result.attempts[1].credits, 2.5);
  assert.equal(result.attempts[1].score, '优秀');
});

test('导出文件不是 xlsx 或缺少必要表头时给出明确错误', () => {
  const broken = parseExportedBuffer(Buffer.from('not a zip file'));
  assert.equal(broken.ok, false);
  assert.match(broken.error, /xlsx/);
  const wrongSheet = gradeXlsx(['姓名', '备注'], [['甲', '乙']]);
  const wrong = parseExportedBuffer(wrongSheet);
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /表头/);
});

test('XLSX 列号上限和跨表单元格预算包含空白补位', () => {
  const sheet = (column, rows = 1) => Array.from({ length: rows }, (_, i) =>
    '<row><c r="' + column + (i + 1) + '"><v>1</v></c></row>').join('');
  const workbook = (...xml) => makeZip(xml.map((data, i) =>
    ({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data })));
  assert.equal(readXlsx(workbook(sheet('XFD'))).sheets[0].rows[0].length, 16_384);
  assert.throws(() => readXlsx(workbook(sheet('XFE'))), /列号/);
  const withinBudget = sheet('XFD', 31);
  assert.equal(readXlsx(workbook(withinBudget)).sheets[0].rows.length, 31);
  assert.throws(() => readXlsx(workbook(withinBudget, withinBudget)), /单元格数量/);
});

test('空单元格的两种写法都保留后续列和两条成绩', () => {
  const row = (n, name, empty) => '<row><c r="A' + n + '"><v>2025-2026-1</v></c>' + empty +
    '<c r="C' + n + '"><v>' + name + '</v></c><c r="D' + n + '"><v>2</v></c>' +
    '<c r="E' + n + '"><v>90</v></c></row>';
  const header = ['学年学期', '备注', '课程名', '学分', '成绩'].map(name => '<c><v>' + name + '</v></c>').join('');
  for (const cell of ['<c r="B2" s="1"/>', '<c r="B2" s="1"></c>']) {
    const buffer = makeZip([{ name: 'xl/worksheets/sheet1.xml',
      data: '<row>' + header + '</row>' + row(2, '虚构数学', cell) + row(3, '虚构英语', '') }]);
    assert.deepEqual(readXlsx(buffer).sheets[0].rows[1], ['2025-2026-1', '', '虚构数学', '2', '90']);
    const result = parseExportedBuffer(buffer);
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(result.attempts.map(attempt => attempt.courseName), ['虚构数学', '虚构英语']);
  }
});

test('空共享字符串的两种写法都保留后续索引', () => {
  for (const empty of ['<si/>', '<si></si>']) {
    const buffer = makeZip([
      { name: 'xl/sharedStrings.xml', data: '<sst><si><t>虚构数学</t></si>' + empty +
        '<si><t>虚构代数</t></si><si><t>虚构英语</t></si></sst>' },
      { name: 'xl/worksheets/sheet1.xml', data: '<row>' + [0, 1, 2, 3]
        .map(index => '<c t="s"><v>' + index + '</v></c>').join('') + '</row>' },
    ]);
    assert.deepEqual(readXlsx(buffer).sheets[0].rows[0], ['虚构数学', '', '虚构代数', '虚构英语']);
  }
});

test('工作表和共享字符串中的 XML 注释不会被解析为节点', () => {
  const workbook = makeZip([
    { name: 'xl/sharedStrings.xml', data: '<sst><si><t>2025-2026-1</t></si><!-- <si/> -->' +
      '<si/><si><t>虚构代数</t><!-- <t>不属于课程名</t> --></si></sst>' },
    { name: 'xl/worksheets/sheet1.xml', data: '<row><c><v>学年学期</v></c><c><v>课程名</v></c>' +
      '<c><v>学分</v></c><c><v>成绩</v></c><c><v>备注</v></c></row>' +
      '<!-- <row><c><v>忽略整行</v></c></row> -->' +
      '<row><c t="s"><v>0</v></c><!-- <c><v>忽略单元格</v></c> -->' +
      '<c t="s"><v>2</v></c><c><v>2</v></c><c><v>90</v></c><c t="s"><v>1</v></c></row>' },
  ]);
  assert.deepEqual(readXlsx(workbook).sheets[0].rows.slice(1), [['2025-2026-1', '虚构代数', '2', '90', '']]);
  const result = parseExportedBuffer(workbook);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.attempts.map(({ term, courseName }) => [term, courseName]), [['2025-2026-1', '虚构代数']]);
});

test('工作簿 XML 注释未闭合时拒绝解析', () => {
  const workbook = makeZip([{ name: 'xl/sharedStrings.xml', data: '<sst><!-- 未闭合注释</sst>' }]);
  assert.throws(() => readXlsx(workbook), /XML 注释未闭合/);
});

test('工作簿处理指令和 CDATA 中的注释起始符不会吞掉成绩行', () => {
  const grade = name => '<row><c><v>2025-2026-1</v></c><c><v>' + name +
    '</v></c><c><v>2</v></c><c><v>90</v></c></row>';
  const workbook = makeZip([{ name: 'xl/worksheets/sheet1.xml', data:
    '<worksheet><sheetData><row><c><v>学年学期</v></c><c><v>课程名</v></c>' +
    '<c><v>学分</v></c><c><v>成绩</v></c></row>' + grade('虚构代数') +
    '<?note <!-- ?>' + grade('虚构几何') + '<!-- 正常注释 -->' +
    '</sheetData><ext><![CDATA[普通内容 <!--]]></ext></worksheet>' }]);
  const result = parseExportedBuffer(workbook);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.attempts.map(row => row.courseName), ['虚构代数', '虚构几何']);
});

test('共享和内联字符串中的 CDATA 保留文本，不被识别为 XML 标签', () => {
  const shared = '共享 <专题> &lt; </t></si>';
  const inline = '内联 <专题> &#65; </t></c></row>';
  const grade = cell => '<row><c><v>2025-2026-1</v></c>' + cell +
    '<c><v>2</v></c><c><v>90</v></c></row>';
  const workbook = makeZip([
    { name: 'xl/sharedStrings.xml', data: '<sst><si><t>前缀 <![CDATA[' + shared + ']]> 后缀</t></si></sst>' },
    { name: 'xl/worksheets/sheet1.xml', data:
      '<worksheet><sheetData><row><c><v>学年学期</v></c><c><v>课程名</v></c>' +
      '<c><v>学分</v></c><c><v>成绩</v></c></row>' + grade('<c t="s"><v>0</v></c>') +
      grade('<c t="inlineStr"><is><r><t>前缀 </t></r><r><t><![CDATA[' + inline +
        ']]></t></r><r><t> 后缀</t></r></is></c>') + '</sheetData></worksheet>' },
  ]);
  const expected = ['前缀 ' + shared + ' 后缀', '前缀 ' + inline + ' 后缀'];
  const rows = readXlsx(workbook).sheets[0].rows;
  assert.deepEqual(rows.slice(1).map(row => row.slice(1)), expected.map(name => [name, '2', '90']));
  const result = parseExportedBuffer(workbook);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.attempts.map(row => row.courseName), expected);
});
